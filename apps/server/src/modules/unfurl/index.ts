import type { FastifyInstance } from 'fastify'
import { unfurlRequestSchema, type UnfurlResponse } from '@edgeless/shared'
import { fail } from '../../errors.js'
import { requireSession } from '../auth/guards.js'
import { ingestAssetBuffer } from '../assets/ingest.js'
import { isRasterMime, sniff } from '../assets/process.js'
import { decodeHead, parseMetadata } from './parse.js'
import { guardedFetch, parseUrl, UrlError, type LookupOptions } from './ssrf.js'

async function cover(app: FastifyInstance, image: string, options: LookupOptions, signal: AbortSignal) {
  if (!image) return null
  try {
    const { bytes } = await guardedFetch(parseUrl(image), 'image', options, signal)
    const mime = await sniff(bytes)
    signal.throwIfAborted()
    if (!isRasterMime(mime)) return null
    const asset = await ingestAssetBuffer(app, bytes, 'cover.' + mime.slice(6), { defaultVisibility: 'private' })
    return asset?.id ?? null
  } catch {
    // A blocked, missing or undecodable cover must not discard the page metadata.
    return null
  }
}

export function registerUnfurl(app: FastifyInstance, options: LookupOptions) {
  let active = 0
  app.post('/api/unfurl', {
    onRequest: requireSession,
    config: { rateLimit: {
      max: 30, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: request => request.session?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    const { url } = unfurlRequestSchema.parse(request.body)
    if (active >= 2) {
      reply.header('Retry-After', '3')
      return fail(reply, 503, 'SERVER_BUSY', 'Too many active link previews')
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    // IncomingMessage also closes on normal body completion. The response remains
    // open while fetching metadata, so watch it for subsequent disconnects.
    const onClose = () => { if (!request.raw.complete || request.raw.socket.destroyed) abort() }
    request.raw.once('close', onClose)
    reply.raw.once('close', abort)
    active++
    try {
      if (reply.raw.destroyed) abort()
      const page = await guardedFetch(parseUrl(url), 'html', options, controller.signal)
      const { image, ...metadata } = parseMetadata(decodeHead(page.bytes, page.contentType), page.url)
      return {
        status: 'ready', url: page.url.href, ...metadata, imageAssetId: await cover(app, image, options, controller.signal),
      } satisfies UnfurlResponse
    } catch (error) {
      if (error instanceof UrlError) return fail(reply, 400, error.code, error.message)
      const { hostname } = new URL(url)
      return {
        status: 'fallback', url, title: hostname, description: '', siteName: hostname,
        imageAssetId: null, faviconUrl: '',
      } satisfies UnfurlResponse
    } finally {
      active--
      request.raw.off('close', onClose)
      reply.raw.off('close', abort)
    }
  })
}
