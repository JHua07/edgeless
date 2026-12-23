import { extname } from 'node:path'
import multipart from '@fastify/multipart'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, like, notLike } from 'drizzle-orm'
import { z } from 'zod'
import {
  assetListQuerySchema, updateAssetRequestSchema, type PublicUploadResponse, type AssetListResponse,
} from '@edgeless/shared'
import { assetMetadata, assets } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { requireSession, requireApiToken } from '../auth/guards.js'
import { serveAssetContent } from '../routing/images.js'
import type { registerDrops } from '../drops/index.js'
import { admitUpload, ingestAssetBuffer, readFileField, uploadHandler, withFreshSlug } from './ingest.js'
import { removeAsset } from './remove.js'

type IdRoute = { Params: { id: string } }
type HashRoute = { Params: { sha256: string } }
const hash = z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase()
const contentQuery = z.object({ variant: z.enum(['preview', 'thumb', 'raw']).default('preview') })

export async function registerAssets(app: FastifyInstance, persist: () => void, drops: ReturnType<typeof registerDrops>) {
  await app.register(multipart, { limits: { fileSize: app.env.MAX_FILE_SIZE_BYTES, files: 1, fields: 0, parts: 1 } })
  const auth = { onRequest: requireSession }
  const byHash = (value: string) => app.db.update(assets).set({ lastClaimedAt: Date.now() })
    .where(eq(assets.sha256, value)).returning(assetMetadata).get()
  const byId = (id: string) => app.db.select(assetMetadata).from(assets).where(eq(assets.id, id)).get()

  app.head<HashRoute>('/api/assets/hash/:sha256', auth, async (request, reply) => {
    const asset = byHash(hash.parse(request.params.sha256))
    return asset ? reply.header('X-Asset-Id', asset.id).send() : notFound(reply)
  })
  app.get<HashRoute>('/api/assets/hash/:sha256', { ...auth, exposeHeadRoute: false }, async (request, reply) =>
    byHash(hash.parse(request.params.sha256)) ?? notFound(reply))

  app.post('/api/assets', { onRequest: [requireSession, admitUpload] }, uploadHandler(async (request, reply) => {
    const file = await readFileField(request)
    if (!file) return fail(reply, 400, 'INVALID_REQUEST', 'Expected a file field')
    const asset = await ingestAssetBuffer(app, file.bytes, file.filename, { defaultVisibility: 'private' })
    if (!asset) return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
    return reply.code(asset.deduplicated ? 200 : 201).send(asset)
  }))

  app.post('/api/v1/upload', { onRequest: [requireApiToken('upload:public'), admitUpload] }, uploadHandler(async (request, reply) => {
    const file = await readFileField(request)
    if (!file) return fail(reply, 400, 'INVALID_REQUEST', 'Expected a file field')
    const originalName = file.filename
    const asset = await ingestAssetBuffer(app, file.bytes, originalName, {
      defaultVisibility: 'public', onPromoted: drops.assetUpdated,
    })
    if (!asset) return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
    const { id, width, height, size, mime, deduplicated } = asset
    const publicSlug = asset.publicSlug!
    const origin = app.env.IMG_DOMAIN ? 'https://' + app.env.IMG_DOMAIN : request.protocol + '://' + request.host
    const suffix = extname(originalName)
    const ext = asset.previewKey ? '.webp' : /^\.[a-z0-9]+$/i.test(suffix) ? suffix : ''
    const url = origin + '/i/' + publicSlug + ext
    const alt = originalName.replace(/[\\[\]]/g, '\\$&')
    return reply.code(deduplicated ? 200 : 201).send({
      id, originalName, width, height, size, mime, deduplicated, publicSlug,
      url, rawUrl: url + '?raw=1', thumbUrl: url + '?variant=thumb', markdown: '![' + alt + '](' + url + ')',
    } satisfies PublicUploadResponse)
  }))

  app.get('/api/assets', auth, async request => {
    const { visibility, kind, limit, offset } = assetListQuerySchema.parse(request.query)
    const items = app.db.select(assetMetadata).from(assets).where(and(
      visibility && visibility !== 'all' ? eq(assets.visibility, visibility) : undefined,
      kind === 'image' ? like(assets.mime, 'image/%') : kind === 'file' ? notLike(assets.mime, 'image/%') : undefined,
    )).orderBy(desc(assets.createdAt), desc(assets.id)).limit(limit + 1).offset(offset).all()
    const stats = app.db.$client.prepare(
      "SELECT count(*) totalCount, count(*) FILTER (WHERE visibility='public') publicCount, " +
      "count(*) FILTER (WHERE visibility='private') privateCount, coalesce(sum(size),0) totalBytes FROM assets"
    ).get() as AssetListResponse['stats']
    const publicImageOrigin = app.env.IMG_DOMAIN ? 'https://' + app.env.IMG_DOMAIN : null
    return { items: items.slice(0, limit), hasMore: items.length > limit, stats, publicImageOrigin } satisfies AssetListResponse
  })

  app.patch<IdRoute>('/api/assets/:id', auth, async (request, reply) => {
    const { rotateSlug, ...patch } = updateAssetRequestSchema.parse(request.body)
    const asset = byId(request.params.id)
    if (!asset) return notFound(reply)
    const visibility = patch.visibility ?? asset.visibility
    const changed = visibility !== asset.visibility
    const save = (publicSlug: string | null) => app.db.update(assets).set({
      ...patch, publicSlug, visibilityChangedAt: changed ? Date.now() : asset.visibilityChangedAt,
    }).where(eq(assets.id, asset.id)).returning(assetMetadata).get()
    const updated = visibility === 'private' ? save(null)
      : changed || rotateSlug || !asset.publicSlug ? withFreshSlug(save) : save(asset.publicSlug)
    drops.assetUpdated(asset.id)
    return updated
  })

  app.delete<IdRoute>('/api/assets/:id', auth, async (request, reply) => {
    const { force } = z.object({ force: z.enum(['0', '1']).optional() }).parse(request.query)
    const result = await removeAsset(app, request.params.id, persist, {
      forceDelete: force === '1' ? drops.deleted : undefined,
    })
    if (!result) return notFound(reply)
    if (typeof result === 'number') return reply.code(409).send({
      error: { code: 'ASSET_IN_USE', message: 'Asset is still referenced', details: { refCount: result } },
    })
    return reply.code(204).send()
  })

  app.get<IdRoute>('/api/assets/:id', auth, async (request, reply) =>
    byId(request.params.id) ?? notFound(reply))

  async function content(request: FastifyRequest<IdRoute>, reply: FastifyReply) {
    const asset = byId(request.params.id)
    if (!asset) return notFound(reply)
    const { variant } = contentQuery.parse(request.query)
    reply.header('Cache-Control', 'private, no-cache')
    return serveAssetContent(request, reply, asset, variant)
  }
  app.head<IdRoute>('/api/assets/:id/content', auth, content)
  app.get<IdRoute>('/api/assets/:id/content', { ...auth, exposeHeadRoute: false }, content)
}
