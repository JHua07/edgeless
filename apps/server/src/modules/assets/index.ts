import { createHash, randomUUID } from 'node:crypto'
import multipart from '@fastify/multipart'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Asset, AssetUploadResponse } from '@edgeless/shared'
import { assets } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { requireSession } from '../auth/guards.js'
import { serveAssetContent } from '../routing/images.js'
import { processAsset } from './process.js'

type IdRoute = { Params: { id: string } }
type HashRoute = { Params: { sha256: string } }
const hash = z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase()
const contentQuery = z.object({ variant: z.enum(['preview', 'thumb', 'raw']).default('preview') })

// sharp.concurrency controls threads per image, not the number of live decoders.
let processing = Promise.resolve()
function enqueueDecode(bytes: Buffer) {
  const job = processing.then(() => processAsset(bytes)).catch(() => null)
  processing = job.then(() => {})
  return job
}

async function storeUpload(app: FastifyInstance, bytes: Buffer, originalName: string, sha256: string) {
  const id = randomUUID()
  const result = await enqueueDecode(bytes)
  if (!result) return null
  const { mime, width, height, preview, thumb } = result
  const asset: Asset = {
    id, originalName, sha256, mime, width, height, size: bytes.length,
    storageKey: 'orig_' + id, previewKey: preview ? 'prev_' + id : null,
    thumbKey: thumb ? 'thumb_' + id : null, visibility: 'private', publicSlug: null, createdAt: Date.now(),
  }
  // Raw downloads retain the exact bytes (including EXIF) matching the client's SHA-256.
  // Default raster responses, including /i/:slug, use the stripped WebP instead.
  const keys: string[] = []
  async function write(key: string, data: Buffer) {
    await app.storage.put(key, data)
    keys.push(key)
  }
  try {
    await write(asset.storageKey, bytes)
    if (preview && asset.previewKey) await write(asset.previewKey, preview)
    if (thumb && asset.thumbKey) await write(asset.thumbKey, thumb)
    const inserted = app.db.insert(assets).values(asset).onConflictDoNothing({ target: assets.sha256 }).run()
    if (inserted.changes) {
      keys.length = 0
      return { ...asset, deduplicated: false }
    }
    const existing = app.db.select().from(assets).where(eq(assets.sha256, sha256)).get()
    if (!existing) throw new Error('Concurrent asset disappeared')
    return { ...existing, deduplicated: true }
  } finally {
    await Promise.allSettled(keys.map(key => app.storage.delete(key)))
  }
}

export async function registerAssets(app: FastifyInstance) {
  await app.register(multipart, { limits: { fileSize: app.env.MAX_FILE_SIZE_BYTES, files: 1, fields: 0, parts: 1 } })
  const auth = { onRequest: requireSession }
  const byHash = (value: string) => app.db.select().from(assets).where(eq(assets.sha256, value)).get()
  const byId = (id: string) => app.db.select().from(assets).where(eq(assets.id, id)).get()
  const pending = new Map<string, Promise<AssetUploadResponse | null>>()

  app.head<HashRoute>('/api/assets/hash/:sha256', auth, async (request, reply) => {
    const asset = byHash(hash.parse(request.params.sha256))
    return asset ? reply.header('X-Asset-Id', asset.id).send() : notFound(reply)
  })
  app.get<HashRoute>('/api/assets/hash/:sha256', { ...auth, exposeHeadRoute: false }, async (request, reply) =>
    byHash(hash.parse(request.params.sha256)) ?? notFound(reply))

  app.post('/api/assets', auth, async (request, reply) => {
    let bytes: Buffer | undefined
    let filename = ''
    for await (const part of request.parts()) {
      if (part.type !== 'file') continue
      const data = await part.toBuffer()
      if (part.file.truncated) return fail(reply, 413, 'PAYLOAD_TOO_LARGE', 'File too large')
      if (part.fieldname === 'file') {
        bytes = data
        filename = part.filename
      }
    }
    if (!bytes) return fail(reply, 400, 'INVALID_REQUEST', 'Expected a file field')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const existing = byHash(sha256)
    if (existing) return { ...existing, deduplicated: true }

    // Simultaneous uploads of the same bytes share the first decode and write.
    const active = pending.get(sha256)
    const operation = active ?? storeUpload(app, bytes, filename, sha256)
      .finally(() => pending.delete(sha256))
    if (!active) pending.set(sha256, operation)
    const asset = await operation
    if (!asset) return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
    const deduplicated = !!active || asset.deduplicated
    return reply.code(deduplicated ? 200 : 201).send({ ...asset, deduplicated })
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
