import { isIP } from 'node:net'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq } from 'drizzle-orm'
import type { Asset } from '@edgeless/shared'
import { z } from 'zod'
import { assets, settings } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { normalizeHostname } from '../../config/env.js'

const querySchema = z.object({
  raw: z.string().optional(),
  variant: z.enum(['raw', 'preview', 'thumb']).default('preview'),
})
const hosts = z.array(z.string())
const refererPolicy = z.union([
  hosts.transform(domains => ({ domains, allowEmpty: true })),
  z.object({ domains: hosts, allowEmpty: z.boolean().default(true) }),
])

function httpHostname(value: string) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return
  return normalizeHostname(url.hostname)
}

function allowedHostname(entry: string) {
  const value = entry.trim()
  if (isIP(value)) return value
  if (/^https?:\/\//i.test(value)) return httpHostname(value)
  if (/[\\/?#@\s]/.test(value)) return
  return httpHostname('https://' + value)
}

function allowsReferer(app: FastifyInstance, reply: FastifyReply, referer?: string) {
  const row = app.db.query.settings.findFirst({
    where: eq(settings.key, 'referer_whitelist'),
  }).sync()
  if (!row) return true
  let policy
  try {
    policy = refererPolicy.parse(JSON.parse(row.valueJson))
  } catch {
    // Malformed policy must fail closed.
  }
  if (policy?.domains.length === 0 && policy.allowEmpty) return true
  reply.header('Vary', 'Referer').header('Cache-Control', 'private, no-cache')
  if (!policy) return false
  if (!referer) return policy.allowEmpty
  if (!policy.domains.length) return true
  const host = httpHostname(referer)
  return !!host && policy.domains.some(entry => allowedHostname(entry) === host)
}

export function registerImages(app: FastifyInstance) {
  type AssetRequest = FastifyRequest<{ Params: { slug: string } }>
  async function serve(request: AssetRequest, reply: FastifyReply) {
    const slug = request.params.slug.replace(/\.[a-z0-9]+$/i, '')
    const asset = app.db.query.assets.findFirst({
      where: and(eq(assets.publicSlug, slug), eq(assets.visibility, 'public')),
    }).sync()
    if (!asset) return notFound(reply)
    if (!allowsReferer(app, reply, request.headers.referer)) {
      return fail(reply, 403, 'FORBIDDEN', 'Referer denied')
    }

    const { raw, variant } = querySchema.parse(request.query)
    return serveAssetContent(request, reply, asset, raw === '1' ? 'raw' : variant)
  }
  app.head('/i/:slug', serve)
  app.get('/i/:slug', { exposeHeadRoute: false }, serve)
}

export async function serveAssetContent(
  request: FastifyRequest, reply: FastifyReply, asset: Asset, variant: 'raw' | 'preview' | 'thumb',
) {
  const app = request.server
  const preview = asset.previewKey || asset.storageKey
  const key = variant === 'raw' ? asset.storageKey
    : variant === 'thumb' ? asset.thumbKey || preview : preview
  const file = await app.storage.head(key)
  if (!file) return notFound(reply)

  const resolved = key === asset.storageKey ? 'raw' : key === asset.previewKey ? 'preview' : 'thumb'
  const etag = '"' + asset.sha256 + ':' + resolved + '"'
  reply.header('ETag', etag)
  if (!reply.hasHeader('Cache-Control')) {
    reply.header('Cache-Control', 'public, max-age=300, must-revalidate')
  }
  reply.header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
  const tags = request.headers['if-none-match']?.split(',').map(tag => tag.trim().replace(/^W\//, ''))
  if (tags?.includes('*') || tags?.includes(etag)) return reply.code(304).send()

  // Derived previews and thumbnails are WebP. Never trust the URL suffix for MIME.
  const mime = key === asset.storageKey ? asset.mime : 'image/webp'
  const originalType = asset.mime.split(';')[0]!.trim().toLowerCase()
  if (!originalType.startsWith('image/') || originalType === 'image/svg+xml') {
    reply.header('Content-Disposition', 'attachment')
  }
  reply.type(mime).header('Content-Length', file.size)
  if (request.method === 'HEAD') return reply.send()
  return app.storage.getStream(key)
}
