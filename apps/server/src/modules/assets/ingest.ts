import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { win32 } from 'node:path'
import { finished } from 'node:stream'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import type { Asset, AssetUploadResponse, Visibility } from '@edgeless/shared'
import { assetMetadata, assets } from '../../db/schema.js'
import { fail } from '../../errors.js'
import { processAsset } from './process.js'

export function withFreshSlug<T>(save: (slug: string) => T): T {
  for (let retries = 0; ; retries++) {
    try {
      return save(randomBytes(9).toString('base64url'))
    } catch (error) {
      if (retries >= 5 || !(error instanceof Error) || !error.message.includes('UNIQUE constraint failed: assets.public_slug')) {
        throw error
      }
    }
  }
}

// Reserve before Fastify parses any body. Keep buffered uploads bounded while
// they wait for the decoder, and release on parser errors and disconnects too.
const reservations = new WeakMap<FastifyRequest, () => void>()
const activeUploads = new WeakMap<FastifyInstance, number>()
export async function admitUpload(request: FastifyRequest, reply: FastifyReply) {
  const app = request.server
  const count = activeUploads.get(app) ?? 0
  if (count >= 2) {
    reply.header('Retry-After', '5')
    return fail(reply, 503, 'SERVER_BUSY', 'Too many concurrent uploads')
  }
  activeUploads.set(app, count + 1)
  const release = () => { activeUploads.set(app, activeUploads.get(app)! - 1) }
  const cleanup = finished(reply.raw, () => {
    cleanup()
    if (reservations.delete(request)) release()
  })
  reservations.set(request, release)
}

// Before dispatch, parser failures and disconnects release via finished().
// Once dispatched, even a disconnected upload holds its slot until work settles.
export function uploadHandler(handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const release = reservations.get(request)
    if (!release) return
    reservations.delete(request)
    try {
      return await handler(request, reply)
    } finally {
      release()
    }
  }
}

const malformedPartCodes = new Set([
  'FST_INVALID_MULTIPART_CONTENT_TYPE', 'FST_MP_PREMATURE_CLOSE', 'FST_PROTO_VIOLATION',
  'FST_INVALID_JSON_FIELD_ERROR', 'FST_FIELDS_LIMIT', 'FST_FILES_LIMIT', 'FST_PARTS_LIMIT',
])

export function isMultipartSyntaxError(error: unknown) {
  return error instanceof Error && (
    malformedPartCodes.has((error as NodeJS.ErrnoException).code ?? '') ||
    /^(?:Multipart: Boundary not found|Unexpected end of (?:multipart data|form)|Part terminated early|Malformed part header)/i.test(error.message)
  )
}

export async function readFileField(request: FastifyRequest) {
  let file
  for await (const part of request.parts()) {
    if (part.type !== 'file') continue
    const bytes = await part.toBuffer()
    if (part.file.truncated) throw Object.assign(new Error('File too large'), { statusCode: 413 })
    if (part.fieldname === 'file' && typeof part.filename === 'string') {
      const filename = win32.basename(part.filename).replace(/[\x00-\x1f\x7f]/g, ' ').trim() || 'file'
      file = { bytes, filename }
    }
  }
  return file
}

// sharp.concurrency controls threads per image, not the number of live decoders.
let processing = Promise.resolve()
function enqueueDecode(bytes: Buffer) {
  const job = processing.then(() => processAsset(bytes)).catch(() => null)
  processing = job.then(() => {})
  return job
}

async function storeUpload(app: FastifyInstance, bytes: Buffer, originalName: string, sha256: string, visibility: Visibility) {
  const id = randomUUID()
  const result = await enqueueDecode(bytes)
  if (!result) return null
  const { mime, width, height, preview, thumb } = result
  const asset: Asset = {
    id, originalName, sha256, mime, width, height, size: bytes.length,
    storageKey: 'orig_' + id, previewKey: preview ? 'prev_' + id : null,
    thumbKey: thumb ? 'thumb_' + id : null, visibility,
    publicSlug: null, visibilityChangedAt: null, createdAt: Date.now(),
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
    const insert = (slug: string | null) => {
      asset.publicSlug = slug
      return app.db.insert(assets).values(asset).onConflictDoNothing({ target: assets.sha256 }).run()
    }
    const inserted = visibility === 'public' ? withFreshSlug(insert) : insert(null)
    if (inserted.changes) {
      keys.length = 0
      return { ...asset, deduplicated: false }
    }
    const existing = app.db.select(assetMetadata).from(assets).where(eq(assets.sha256, sha256)).get()
    if (!existing) throw new Error('Concurrent asset disappeared')
    return { ...existing, deduplicated: true }
  } finally {
    await Promise.allSettled(keys.map(key => app.storage.delete(key)))
  }
}

const jobs = new WeakMap<FastifyInstance, Map<string, Promise<AssetUploadResponse | null>>>()

export async function ingestAssetBuffer(
  app: FastifyInstance, bytes: Buffer, originalName: string,
  { defaultVisibility, onPromoted }: { defaultVisibility: Visibility; onPromoted?: (assetId: string) => void },
): Promise<AssetUploadResponse | null> {
  if (bytes.length > app.env.MAX_FILE_SIZE_BYTES) {
    throw Object.assign(new Error('File too large'), { statusCode: 413 })
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const existing = app.db.select(assetMetadata).from(assets).where(eq(assets.sha256, sha256)).get()
  let result: AssetUploadResponse | null
  if (existing) {
    result = { ...existing, deduplicated: true }
  } else {
    // Coalesce identical bytes across all three routes, isolated by server instance.
    const pending = jobs.get(app) ?? new Map<string, Promise<AssetUploadResponse | null>>()
    jobs.set(app, pending)
    const active = pending.get(sha256)
    const operation = active ?? storeUpload(app, bytes, originalName, sha256, defaultVisibility)
      .finally(() => pending.delete(sha256))
    if (!active) pending.set(sha256, operation)
    result = await operation
    if (!result) return null
    if (active) result = { ...result, deduplicated: true }
  }
  if (defaultVisibility === 'public' && (!result.publicSlug || result.visibility !== 'public')) {
    // Concurrent public uploads must return the same live slug.
    const current = app.db.select(assetMetadata).from(assets).where(eq(assets.id, result.id)).get()
    if (!current) throw new Error('Concurrent asset disappeared')
    if (current.visibility === 'public' && current.publicSlug) return { ...current, deduplicated: true }
    const promoted = withFreshSlug(publicSlug => app.db.update(assets)
      .set({ visibility: 'public', publicSlug, visibilityChangedAt: Date.now() })
      .where(eq(assets.id, current.id)).returning(assetMetadata).get())
    onPromoted?.(promoted.id)
    return { ...promoted, deduplicated: true }
  }
  return result
}
