import { createHash, randomUUID } from 'node:crypto'
import { win32 } from 'node:path'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { and, asc, desc, eq, gt, isNull, max } from 'drizzle-orm'
import { z } from 'zod'
import {
  dropInitRequestSchema, dropListQuerySchema, updateDropRequestSchema,
  type DropWithAsset, type DropWsEvent, type DropInitResponse,
} from '@edgeless/shared'
import { assets, drops, assetRefs, dropsFts } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { generateToken, requireApiToken, requireSession } from '../auth/guards.js'
import type { SessionSockets } from '../auth/sockets.js'
import { admitUpload, ingestAssetBuffer, readFileField } from '../assets/ingest.js'
import { sniff } from '../assets/process.js'
import { getSettings } from '../settings/index.js'
import { deleteDrop, pruneDrops } from './retention.js'

export { pruneDrops } from './retention.js'

interface Ticket {
  seq: number
  authSessionId: string
  fileName: string
  maxSize: number
  sha256?: string
  expiresAt: number
}

type SeqRoute = { Params: { seq: string } }
const seqParam = z.coerce.number().int().positive()
const tokenDropTextSchema = z.object({
  text: z.string().trim().min(1).max(200_000),
  deviceLabel: z.string().trim().min(1).max(100).optional(),
})
const auth = { onRequest: requireSession }

export function hydrateDrop({ drop, asset }: { drop: typeof drops.$inferSelect, asset: typeof assets.$inferSelect | null }): DropWithAsset {
  const { declaredSha256, ...fields } = drop
  return { ...fields, asset, fileName: drop.fileName ?? asset?.originalName ?? null, fileSize: drop.fileSize ?? asset?.size ?? null }
}

export function registerDrops(app: FastifyInstance, sessions: SessionSockets) {
  const { db } = app
  const clients = new Set<WebSocket>()
  const tokens = new Map<string, Ticket>()
  const uploads = new WeakMap<FastifyRequest, Ticket>()
  const joined = () => db.select({ drop: drops, asset: assets }).from(drops).leftJoin(assets, eq(drops.assetId, assets.id))
  function read(seq: number) {
    const row = joined().where(eq(drops.seq, seq)).get()
    if (row) return hydrateDrop(row)
  }
  function index(seq: number) {
    const drop = read(seq)!
    if (drop.assetId) db.insert(assetRefs).values({ assetId: drop.assetId, refType: 'drop', refId: String(seq) }).run()
    db.insert(dropsFts).values({ seq, textContent: drop.textContent, fileName: drop.fileName }).run()
    return drop
  }
  function broadcast(event: DropWsEvent) {
    if (!clients.size) return
    const message = JSON.stringify(event)
    for (const socket of clients) {
      if (socket.readyState !== socket.OPEN) continue
      if (socket.bufferedAmount > 4 * 1024 * 1024) socket.close(1013, 'slow_consumer')
      else socket.send(message)
    }
  }
  function forget(seq: number) {
    for (const [token, ticket] of tokens) if (ticket.seq === seq) tokens.delete(token)
  }
  function deleted(seq: number) {
    forget(seq)
    broadcast({ type: 'drop.deleted', seq })
  }
  function upsert(drop: DropWithAsset) {
    if (drop.status !== 'uploading') forget(drop.seq)
    broadcast({ type: 'drop.upsert', drop })
    return drop
  }
  function assetUpdated(id: string) {
    if (!clients.size) return
    const rows = joined().where(and(eq(drops.assetId, id), isNull(drops.deletedAt))).all()
    for (const row of rows) broadcast({ type: 'drop.upsert', drop: hydrateDrop(row) })
  }
  function markFailed(seq: number) {
    const changed = db.update(drops).set({ status: 'failed' }).where(
      and(eq(drops.seq, seq), isNull(drops.deletedAt), eq(drops.status, 'uploading'))
    ).run().changes
    if (changed) return upsert(read(seq)!)
  }
  function prune() {
    const changes = pruneDrops(db, getSettings(db))
    for (const seq of changes.deleted) deleted(seq)
    for (const seq of changes.failed) upsert(read(seq)!)
  }
  // Keep the optimistic state bounded even on a quiet server or after a restart.
  const sweep = setInterval(() => {
    try {
      for (const [token, ticket] of tokens) if (ticket.expiresAt <= Date.now()) tokens.delete(token)
      prune()
    } catch (error) {
      app.log.error(error, 'Drop cleanup failed')
    }
  }, 60_000).unref()
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    tokens.clear()
  })

  app.get('/ws/drops', { ...auth, websocket: true }, (socket, request) => {
    const remove = () => clients.delete(socket)
    if (!sessions.track(request.session!.id, socket, remove)) return
    clients.add(socket)
    socket.once('close', remove)
  })

  app.get('/api/drops', auth, async request => {
    const { after, limit, kind, pinned } = dropListQuerySchema.parse(request.query)
    const items = joined().where(and(
      isNull(drops.deletedAt), after === undefined ? undefined : gt(drops.seq, after),
      kind && eq(drops.kind, kind), pinned === undefined ? undefined : eq(drops.pinned, pinned),
    )).orderBy(after === undefined ? desc(drops.seq) : asc(drops.seq)).limit(limit).all().map(hydrateDrop)
    const latestSeq = db.select({ seq: max(drops.seq) }).from(drops).get()?.seq ?? 0
    return { items, latestSeq }
  })

  app.get<SeqRoute>('/api/drops/:seq', auth, async (request, reply) => {
    const current = read(seqParam.parse(request.params.seq))
    if (!current || current.deletedAt !== null) return notFound(reply)
    reply.header('Cache-Control', 'no-store')
    return current
  })

  app.post('/api/drops/init', { ...auth, bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    const data = dropInitRequestSchema.parse(request.body)
    reply.header('Cache-Control', 'no-store')
    const authSessionId = request.session!.id
    const existing = joined().where(eq(drops.clientId, data.clientId)).get()
    if (existing) {
      const { drop: original } = existing
      if (original.deletedAt !== null) return fail(reply, 409, 'IDEMPOTENCY_CONFLICT', 'Drop already deleted')
      // The server computes a hash even when the original init omitted one.
      // Compare against the declaration so that exact retries still work after PUT.
      if (original.kind !== data.kind || original.textContent !== (data.textContent ?? null) ||
          original.fileName !== (data.fileName ?? null) || original.fileSize !== (data.size ?? null) ||
          original.declaredSha256 !== (data.sha256 ?? null)) {
        return fail(reply, 409, 'IDEMPOTENCY_CONFLICT', 'Conflicting payload for clientId')
      }
      const drop = hydrateDrop(existing)
      const uploadToken = [...tokens].find(([, t]) =>
        t.seq === drop.seq && t.authSessionId === authSessionId && t.expiresAt > Date.now())?.[0] ?? null
      return { drop, deduplicated: !!drop.assetId, uploadToken } satisfies DropInitResponse
    }
    const text = data.kind === 'text'
    if (!text && data.size! > app.env.MAX_FILE_SIZE_BYTES) {
      return fail(reply, 413, 'PAYLOAD_TOO_LARGE', 'File too large')
    }
    const asset = !text && data.sha256
      ? db.select().from(assets).where(eq(assets.sha256, data.sha256)).get() : undefined
    if (asset && (asset.size !== data.size || (data.kind === 'image' && !asset.mime.startsWith('image/')))) {
      return fail(reply, 400, 'INVALID_REQUEST', 'File metadata mismatch')
    }
    const ready = text || !!asset
    const drop = db.$client.transaction(() => {
      const row = db.insert(drops).values({
        clientId: data.clientId, kind: data.kind, createdAt: Date.now(), deviceLabel: data.deviceLabel,
        status: ready ? 'ready' : 'uploading', assetId: asset?.id, textContent: text ? data.textContent : null,
        fileName: text ? null : data.fileName, fileSize: text ? null : data.size,
        declaredSha256: data.sha256,
      }).returning().get()
      return ready ? index(row.seq) : hydrateDrop({ drop: row, asset: null })
    })()
    const uploadToken = ready ? null : generateToken()
    if (uploadToken) tokens.set(uploadToken, {
      seq: drop.seq, authSessionId, fileName: data.fileName!, maxSize: data.size!,
      expiresAt: Date.now() + 10 * 60_000, sha256: data.sha256,
    })
    upsert(drop)
    prune()
    return reply.code(201).send({ drop, deduplicated: !!asset, uploadToken } satisfies DropInitResponse)
  })

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body))
  app.put<{ Params: { uploadToken: string } }>('/api/drops/upload/:uploadToken', {
    bodyLimit: app.env.MAX_FILE_SIZE_BYTES,
    onRequest: [requireSession, admitUpload, async (request, reply) => {
      const token = request.params.uploadToken
      const ticket = tokens.get(token)
      if (!ticket || ticket.authSessionId !== request.session!.id || ticket.expiresAt <= Date.now()) {
        return fail(reply, 403, 'INVALID_UPLOAD_TOKEN', 'Invalid or expired upload token')
      }
      tokens.delete(token)
      uploads.set(request, ticket)
    }],
    // Parsing may fail before the handler (including Fastify's raw body limit).
    onError: async request => {
      const ticket = uploads.get(request)
      if (ticket) markFailed(ticket.seq)
    },
  }, async (request, reply) => {
    const { seq, fileName, maxSize, sha256 } = uploads.get(request)!
    try {
      const bytes = request.isMultipart() ? (await readFileField(request))?.bytes : request.body
      if (!Buffer.isBuffer(bytes)) return fail(reply, 400, 'INVALID_REQUEST', 'Expected a file')
      if (bytes.length > maxSize) return fail(reply, 413, 'PAYLOAD_TOO_LARGE', 'File too large')
      if (bytes.length < maxSize) return fail(reply, 400, 'INCOMPLETE_UPLOAD', 'Uploaded size does not match declared size')
      if (sha256 && createHash('sha256').update(bytes).digest('hex') !== sha256) {
        return fail(reply, 400, 'INVALID_REQUEST', 'File hash mismatch')
      }
      const current = read(seq)
      if (!current || current.deletedAt !== null || current.status !== 'uploading') return notFound(reply)
      if (current.kind === 'image' && !(await sniff(bytes)).startsWith('image/')) {
        return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
      }
      const asset = await ingestAssetBuffer(app, bytes, fileName, { defaultVisibility: 'private' })
      if (!asset) return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
      const drop = db.$client.transaction(() => {
        // A concurrent delete, explicit failure or retention sweep must win over slow decoding.
        const updated = db.update(drops).set({ status: 'ready', assetId: asset.id, fileSize: asset.size })
          .where(and(eq(drops.seq, seq), isNull(drops.deletedAt), eq(drops.status, 'uploading'))).run()
        if (updated.changes) return index(seq)
      })()
      if (!drop) return fail(reply, 409, 'INVALID_STATE', 'Drop is no longer uploading')
      uploads.delete(request)
      upsert(drop)
      prune()
      return drop
    } finally {
      if (uploads.delete(request)) markFailed(seq)
    }
  })

  app.post('/api/v1/drops', { onRequest: [requireApiToken, admitUpload], bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const defaultLabel = request.apiToken!.name.slice(0, 100) || 'API 客户端'
    if (request.isMultipart()) {
      const file = await readFileField(request)
      if (!file) return fail(reply, 400, 'INVALID_REQUEST', 'Expected a file field')
      const originalName = win32.basename(file.filename).replace(/[\x00-\x1f\x7f]/g, ' ').trim() || 'file'
      const asset = await ingestAssetBuffer(app, file.bytes, originalName, { defaultVisibility: 'private' })
      if (!asset) return fail(reply, 400, 'INVALID_IMAGE', 'Invalid image data')
      const kind = asset.mime.startsWith('image/') ? 'image' : 'file'
      const drop = db.$client.transaction(() => {
        const row = db.insert(drops).values({
          clientId: randomUUID(), kind, createdAt: Date.now(), deviceLabel: defaultLabel,
          status: 'ready', assetId: asset.id, textContent: null,
          fileName: originalName, fileSize: asset.size, declaredSha256: asset.sha256,
        }).returning().get()
        return index(row.seq)
      })()
      upsert(drop)
      prune()
      return reply.code(201).send(drop)
    }
    const { text, deviceLabel } = tokenDropTextSchema.parse(request.body)
    const drop = db.$client.transaction(() => {
      const row = db.insert(drops).values({
        clientId: randomUUID(), kind: 'text', createdAt: Date.now(), deviceLabel: deviceLabel ?? defaultLabel,
        status: 'ready', assetId: null, textContent: text, fileName: null, fileSize: null,
      }).returning().get()
      return index(row.seq)
    })()
    upsert(drop)
    prune()
    return reply.code(201).send(drop)
  })

  app.post<SeqRoute>('/api/drops/:seq/fail', auth, async (request, reply) => {
    const seq = seqParam.parse(request.params.seq)
    const current = read(seq)
    if (!current || current.deletedAt !== null) return notFound(reply)
    return markFailed(seq) ?? fail(reply, 409, 'INVALID_STATE', 'Drop is not uploading')
  })
  app.patch<SeqRoute>('/api/drops/:seq', auth, async (request, reply) => {
    const seq = seqParam.parse(request.params.seq)
    const { pinned } = updateDropRequestSchema.parse(request.body)
    const current = read(seq)
    if (!current || current.deletedAt !== null) return notFound(reply)
    if (pinned === undefined) return current
    db.update(drops).set({ pinned }).where(eq(drops.seq, seq)).run()
    return upsert({ ...current, pinned })
  })
  app.delete<SeqRoute>('/api/drops/:seq', auth, async (request, reply) => {
    const seq = seqParam.parse(request.params.seq)
    if (!deleteDrop(db, seq)) return notFound(reply)
    deleted(seq)
    return reply.code(204).send()
  })
  return { prune, deleted, assetUpdated }
}
