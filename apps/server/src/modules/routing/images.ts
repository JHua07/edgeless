import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq } from 'drizzle-orm'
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

function allowsReferer(app: FastifyInstance, referer?: string) {
  const row = app.db.query.settings.findFirst({
    where: eq(settings.key, 'referer_whitelist'),
  }).sync()
  if (!row) return true
  try {
    const { domains, allowEmpty } = refererPolicy.parse(JSON.parse(row.valueJson))
    if (!referer) return allowEmpty
    if (!domains.length) return true
    const url = new URL(referer)
    return ['http:', 'https:'].includes(url.protocol) &&
      domains.some(domain => normalizeHostname(domain) === normalizeHostname(url.hostname))
  } catch {
    return false
  }
}

export function registerImages(app: FastifyInstance) {
  type AssetRequest = FastifyRequest<{ Params: { slug: string } }>
  async function serve(request: AssetRequest, reply: FastifyReply) {
    const slug = request.params.slug.replace(/\.[a-z0-9]+$/i, '')
    const asset = app.db.query.assets.findFirst({
      where: and(eq(assets.publicSlug, slug), eq(assets.visibility, 'public')),
    }).sync()
    if (!asset) return notFound(reply)
    if (!allowsReferer(app, request.headers.referer)) {
      return fail(reply, 403, 'FORBIDDEN', 'Referer denied')
    }

    const { raw, variant } = querySchema.parse(request.query)
    const preview = asset.previewKey || asset.storageKey
    const key = raw === '1' || variant === 'raw' ? asset.storageKey
      : variant === 'thumb' ? asset.thumbKey || preview : preview
    const file = await app.storage.head(key)
    if (!file) return notFound(reply)

    // Derived previews and thumbnails are WebP. Never trust the URL suffix for MIME.
    const mime = key === asset.storageKey ? asset.mime : 'image/webp'
    const originalType = asset.mime.split(';')[0]!.trim().toLowerCase()
    if (!originalType.startsWith('image/') || originalType === 'image/svg+xml') {
      reply.header('Content-Disposition', 'attachment')
    }
    reply.type(mime)
      .header('Content-Length', file.size)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
    if (request.method === 'HEAD') return reply.send()
    return reply.send(await app.storage.getStream(key))
  }
  app.head('/i/:slug', serve)
  app.get('/i/:slug', { exposeHeadRoute: false }, serve)
}
