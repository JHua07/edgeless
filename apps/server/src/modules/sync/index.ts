import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { TLSocketRoom, type RoomSnapshot } from '@tldraw/sync-core'
import { createTLSchema, type TLRecord } from '@tldraw/tlschema'
import { z } from 'zod'
import type { AppOptions } from '../../app.js'
import { notFound } from '../../errors.js'
import { requireSession } from '../auth/guards.js'
import { persistRoom } from './persist.js'

interface RoomEntry {
  room: TLSocketRoom<TLRecord>
  sockets: Map<string, { socket: WebSocket, authSessionId: string }>
  dirtySince: number | null
  retryCount: number
  timer?: NodeJS.Timeout
}

export class NotebookSyncManager {
  private readonly rooms = new Map<string, RoomEntry>()
  private readonly schema = createTLSchema()

  constructor(
    private readonly app: FastifyInstance,
    private readonly persistDelayMs = 5000,
    private readonly snapshotIntervalMs = 30 * 60 * 1000,
    private readonly maxPersistIntervalMs = 30_000,
  ) {}

  private expiresAt(authSessionId: string) {
    return this.app.db.$client.prepare('SELECT expires_at FROM sessions WHERE id = ?')
      .pluck().get(authSessionId) as number | undefined
  }

  disconnectAuthSession(authSessionId: string) {
    for (const entry of this.rooms.values()) {
      for (const [sessionId, client] of entry.sockets) {
        if (client.authSessionId !== authSessionId) continue
        client.socket.close(4001, 'session_revoked')
        // Drop the sync session synchronously, before the peer acknowledges close.
        entry.room.closeSession(sessionId)
      }
    }
  }

  pruneInvalidAuthSessions() {
    const ids = new Set<string>()
    for (const entry of this.rooms.values()) {
      for (const client of entry.sockets.values()) ids.add(client.authSessionId)
    }
    for (const id of ids) {
      if ((this.expiresAt(id) ?? 0) <= Date.now()) this.disconnectAuthSession(id)
    }
  }

  connect(id: string, sessionId: string, authSessionId: string, socket: WebSocket) {
    // Re-read on the deadline to honor renewals. A 30-day session exceeds Node's timer limit.
    let expiryTimer: NodeJS.Timeout
    const checkExpiry = () => {
      const remaining = (this.expiresAt(authSessionId) ?? 0) - Date.now()
      if (remaining <= 0) {
        socket.close(4001, 'session_revoked')
        this.disconnectAuthSession(authSessionId)
        return false
      }
      expiryTimer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647)).unref()
      return true
    }
    if (!checkExpiry()) return
    socket.once('close', () => clearTimeout(expiryTimer))
    const entry = this.rooms.get(id) ?? this.load(id)
    if (entry === null) return socket.close(1011, 'corrupt_snapshot')
    if (!entry) return socket.close()
    const previous = entry.sockets.get(sessionId)
    entry.sockets.set(sessionId, { socket, authSessionId })
    previous?.socket.close()
    entry.room.handleSocketConnect({ sessionId, socket })
    // Sync-core retains disconnected sessions for reconnection. Release the last
    // socket's room immediately instead of waiting for that grace period.
    socket.once('close', () => {
      if (entry.sockets.get(sessionId)?.socket !== socket) return
      entry.sockets.delete(sessionId)
      if (!entry.sockets.size) this.flush(id, entry)
    })
  }

  private load(id: string) {
    const data = this.app.db.$client.prepare(
      'SELECT doc_state FROM notebooks WHERE id = ? AND deleted_at IS NULL'
    ).pluck().get(id)
    if (data === undefined) return
    const create = (initialSnapshot?: RoomSnapshot) => new TLSocketRoom<TLRecord>({
      schema: this.schema, initialSnapshot,
      onDataChange: () => {
        const entry = this.rooms.get(id)
        if (entry && entry.room === room) {
          const now = Date.now()
          entry.dirtySince ??= now
          if (entry.retryCount > 0) return
          const remaining = entry.dirtySince + this.maxPersistIntervalMs - now
          if (remaining <= 0) return this.flush(id, entry)
          this.schedule(id, entry, Math.min(this.persistDelayMs, remaining))
        }
      },
      onSessionRemoved: current => {
        const entry = this.rooms.get(id)
        if (entry?.room === current && current.getNumActiveSessions() === 0) this.flush(id, entry, true)
      },
    })
    const restore = (bytes: unknown) => {
      try {
        const snapshot = JSON.parse(String(bytes))
        // null would silently select sync-core's default blank document.
        if (!Array.isArray(snapshot?.documents)) throw new Error('Invalid room snapshot')
        return create(snapshot)
      } catch (error) {
        this.app.log.warn({ err: error, id }, 'Unreadable notebook snapshot')
      }
    }
    let room = data === null || data === '' || (Buffer.isBuffer(data) && !data.length)
      ? create() : restore(data)
    if (!room) {
      const history = this.app.db.$client.prepare(
        'SELECT doc_state FROM notebook_snapshots WHERE notebook_id = ? ORDER BY created_at DESC, id DESC'
      ).pluck()
      for (const bytes of history.iterate(id)) {
        room = restore(bytes)
        if (room) break
      }
      if (!room) {
        this.app.log.error({ id }, 'No readable notebook snapshot, refusing sync')
        return null
      }
      this.app.log.warn({ id }, 'Recovered notebook from history')
    }
    const entry: RoomEntry = { room, sockets: new Map(), dirtySince: null, retryCount: 0 }
    this.rooms.set(id, entry)
    return entry
  }

  private schedule(id: string, entry: RoomEntry, delay: number) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => this.flush(id, entry), delay).unref()
  }

  // Called inside the caller's transaction. Keep dirty state and timers intact
  // until commit so a failed trash operation leaves a live, retryable room.
  persistIfDirty(id: string) {
    const entry = this.rooms.get(id)
    if (entry && entry.dirtySince !== null) {
      persistRoom(this.app.db, id, entry.room.getCurrentSnapshot(), this.snapshotIntervalMs)
    }
  }

  private flush(id: string, entry: RoomEntry, close = false) {
    if (entry !== this.rooms.get(id)) return
    clearTimeout(entry.timer)
    try {
      if (entry.dirtySince !== null) {
        this.persistIfDirty(id)
        entry.dirtySince = null
        entry.retryCount = 0
      }
    } catch (error) {
      this.app.log.error({ err: error, id }, 'Notebook persistence failed, retrying')
      entry.retryCount++
      this.schedule(id, entry, Math.min(60_000, Math.max(this.persistDelayMs, 1000) * 2 ** (entry.retryCount - 1)))
      return
    }
    if (close || !entry.sockets.size) this.closeNotebookRoom(id)
  }

  closeNotebookRoom(id: string) {
    const entry = this.rooms.get(id)
    if (!entry) return
    this.rooms.delete(id)
    clearTimeout(entry.timer)
    entry.room.close()
  }

  close() {
    const errors: unknown[] = []
    for (const id of this.rooms.keys()) {
      try {
        this.persistIfDirty(id)
      } catch (error) {
        errors.push(error)
      } finally {
        this.closeNotebookRoom(id)
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Failed to save notebooks on shutdown')
  }
}

const query = z.object({ sessionId: z.string().min(1).optional() })

export function registerSync(app: FastifyInstance, options: AppOptions) {
  const sync = new NotebookSyncManager(app, options.persistDelayMs, options.snapshotIntervalMs, options.maxPersistIntervalMs)
  app.addHook('onClose', async () => sync.close())
  const exists = app.db.$client.prepare('SELECT 1 FROM notebooks WHERE id = ? AND deleted_at IS NULL')
  app.get<{ Params: { id: string }, Querystring: z.infer<typeof query> }>('/ws/notebooks/:id', {
    websocket: true,
    onRequest: requireSession, // Includes the Origin check before any session renewal.
    preValidation: async (request, reply) => {
      if (!exists.get(request.params.id)) return notFound(reply)
      query.parse(request.query)
    },
  }, (socket, request) => {
    sync.connect(request.params.id, request.query.sessionId ?? randomUUID(), request.session!.id, socket)
  })
  return sync
}
