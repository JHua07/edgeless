import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { TLSocketRoom, type RoomSnapshot } from '@tldraw/sync-core'
import { createTLSchema, defaultShapeSchemas, type TLRecord } from '@tldraw/tlschema'
import { T } from '@tldraw/validate'
import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE, EDGELESS_TABLE_LIMITS,
  type EdgelessFileShapeProps, type EdgelessLinkShapeProps, type EdgelessMarkdownShapeProps, type EdgelessMindmapShapeProps,
  type EdgelessPdfPageShapeProps, type EdgelessTableShapeProps,
} from '@edgeless/shared'
import { z } from 'zod'
import type { AppOptions } from '../../app.js'
import { notFound } from '../../errors.js'
import type { SessionSockets } from '../auth/sockets.js'
import { requireSession } from '../auth/guards.js'
import { persistRoom } from './persist.js'
import { validatedRoom } from './validate.js'

interface RoomEntry {
  room: TLSocketRoom<TLRecord>
  sockets: Map<string, WebSocket>
  dirtySince: number | null
  retryCount: number
  timer?: NodeJS.Timeout
}

type Validators<Props> = { [K in keyof Props]: T.Validator<Props[K]> }

export function createCanvasSchema() {
  const props = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
    displayMode: T.literalEnum('sticker', 'window').optional(),
  } satisfies Validators<EdgelessFileShapeProps>
  const mindmap = {
    w: T.number, h: T.number, text: T.string, treeId: T.string, parentId: T.string.nullable(),
    side: T.literalEnum('root', 'left', 'right'), collapsed: T.boolean, order: T.number, color: T.string,
  } satisfies Validators<EdgelessMindmapShapeProps>
  const markdown = {
    w: T.number, h: T.number, title: T.string, content: T.string,
  } satisfies Validators<EdgelessMarkdownShapeProps>
  const link = {
    w: T.number, h: T.number, url: T.string, title: T.string, description: T.string, siteName: T.string,
    imageAssetId: T.string.nullable(), faviconUrl: T.string, status: T.literalEnum('loading', 'ready', 'fallback'),
  } satisfies Validators<EdgelessLinkShapeProps>
  const dimension = T.number.refine(value => {
    if (value <= 0) throw new T.ValidationError('Expected a positive dimension')
    return value
  })
  const pageIndex = T.number.refine(value => {
    if (!Number.isSafeInteger(value) || value < 1) throw new T.ValidationError('Expected a positive page number')
    return value
  })
  const pdfPage = {
    w: dimension, h: dimension, pdfAssetId: T.string, pageAssetId: T.string,
    pageNumber: pageIndex, pageCount: pageIndex, fileName: T.string, groupId: T.string,
  } satisfies Validators<EdgelessPdfPageShapeProps>
  const limits = EDGELESS_TABLE_LIMITS
  const cell = T.string.check(value => {
    if (value.length > limits.maxCellLength) throw new T.ValidationError('Table cell too long')
  })
  const table = {
    w: dimension, h: dimension, title: T.string,
    columns: T.arrayOf(T.object({ id: T.string, width: T.number })).check(columns => {
      if (!columns.length || columns.length > limits.maxColumns) throw new T.ValidationError('Invalid column count')
      const ids = new Set<string>()
      for (const { id, width } of columns) {
        if (!id.trim() || ids.has(id)) throw new T.ValidationError('Expected unique non-empty column IDs')
        if (width < limits.minColumnWidth || width > limits.maxColumnWidth) throw new T.ValidationError('Invalid column width')
        ids.add(id)
      }
    }),
    rows: T.arrayOf(T.arrayOf(cell)).check(rows => {
      if (!rows.length || rows.length > limits.maxRows) throw new T.ValidationError('Invalid row count')
      if (rows.some(row => row.length > limits.maxColumns)) throw new T.ValidationError('Too many cells in row')
    }),
  } satisfies Validators<EdgelessTableShapeProps>
  const schema = createTLSchema({ shapes: {
    ...defaultShapeSchemas, [EDGELESS_FILE_SHAPE_TYPE]: { props },
    [EDGELESS_MINDMAP_SHAPE_TYPE]: { props: mindmap },
    [EDGELESS_MARKDOWN_SHAPE_TYPE]: { props: markdown },
    [EDGELESS_LINK_SHAPE_TYPE]: { props: link },
    [EDGELESS_PDF_PAGE_SHAPE_TYPE]: { props: pdfPage },
    [EDGELESS_TABLE_SHAPE_TYPE]: { props: table },
  } })
  // createTLSchema only accepts individual prop validators. Sync writes and
  // snapshot loads both call RecordType.validate with the complete shape.
  const shapeType = schema.types.shape
  const validate = shapeType.validate.bind(shapeType)
  shapeType.validate = (record, before) => {
    const shape = validate(record, before)
    if (shape.typeName !== 'shape') return shape
    const { type, props }: { type: string, props: unknown } = shape
    if (type === EDGELESS_PDF_PAGE_SHAPE_TYPE) {
      const { pageNumber, pageCount } = props as EdgelessPdfPageShapeProps
      if (pageNumber > pageCount) throw new T.ValidationError('Page number exceeds page count')
    } else if (type === EDGELESS_TABLE_SHAPE_TYPE) {
      const { title, rows } = props as EdgelessTableShapeProps
      let length = title.length
      for (const row of rows) for (const cell of row) length += cell.length
      if (length > limits.maxTextLength) throw new T.ValidationError('Table text too long')
    }
    return shape
  }
  return schema
}

export class NotebookSyncManager {
  private readonly rooms = new Map<string, RoomEntry>()
  private readonly schema = createCanvasSchema()

  constructor(
    private readonly app: FastifyInstance,
    private readonly sessions: SessionSockets,
    private readonly persistDelayMs = 5000,
    private readonly snapshotIntervalMs = 30 * 60 * 1000,
    private readonly maxPersistIntervalMs = 30_000,
  ) {}

  connect(id: string, sessionId: string, authSessionId: string, socket: WebSocket) {
    const entry = this.rooms.get(id) ?? this.load(id)
    if (entry === null) return socket.close(1011, 'corrupt_snapshot')
    if (!entry) return socket.close()
    if (!this.sessions.track(authSessionId, socket, () => {
      // Drop sync state before the peer acknowledges close, unless a new socket took over.
      if (entry.sockets.get(sessionId) === socket) entry.room.closeSession(sessionId)
    })) {
      if (!entry.sockets.size) this.flush(id, entry)
      return
    }
    const previous = entry.sockets.get(sessionId)
    entry.sockets.set(sessionId, socket)
    previous?.close()
    entry.room.handleSocketConnect({ sessionId, socket })
    // Sync-core retains disconnected sessions for reconnection. Release the last
    // socket's room immediately instead of waiting for that grace period.
    socket.once('close', () => {
      if (entry.sockets.get(sessionId) !== socket) return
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
        return validatedRoom(bytes as Buffer, this.schema, create).room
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

  flushNotebookRoom(id: string) {
    const entry = this.rooms.get(id)
    if (!entry || entry.dirtySince === null) return
    this.persistIfDirty(id)
    clearTimeout(entry.timer)
    entry.dirtySince = null
    entry.retryCount = 0
  }

  currentDocumentClock(id: string) {
    return this.rooms.get(id)?.room.getCurrentDocumentClock()
  }

  reloadNotebookRoom(id: string) {
    const entry = this.rooms.get(id)
    if (!entry) return
    this.rooms.delete(id)
    clearTimeout(entry.timer)
    for (const socket of entry.sockets.values()) socket.close(4099, 'snapshot_restored')
    entry.room.close()
  }

  persistAllDirty() {
    // Backup and GC call this outside a transaction. A successful flush can
    // clear the dirty flag so each GC candidate only saves intervening edits.
    for (const [id, entry] of this.rooms) {
      if (entry.dirtySince === null) continue
      this.flushNotebookRoom(id)
      if (!entry.sockets.size) this.closeNotebookRoom(id)
    }
  }

  private flush(id: string, entry: RoomEntry, close = false) {
    if (entry !== this.rooms.get(id)) return
    clearTimeout(entry.timer)
    try {
      this.flushNotebookRoom(id)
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

const query = z.object({
  sessionId: z.string().min(1).optional(),
  generation: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative()).optional(),
})

export function registerSync(app: FastifyInstance, options: AppOptions, sessions: SessionSockets) {
  const sync = new NotebookSyncManager(app, sessions, options.persistDelayMs, options.snapshotIntervalMs, options.maxPersistIntervalMs)
  app.addHook('onClose', async () => sync.close())
  const generation = app.db.$client.prepare(
    'SELECT restore_generation FROM notebooks WHERE id = ? AND deleted_at IS NULL'
  ).pluck()
  app.get<{ Params: { id: string }, Querystring: z.infer<typeof query> }>('/ws/notebooks/:id', {
    websocket: true,
    onRequest: requireSession, // Includes the Origin check before any session renewal.
    preValidation: async (request, reply) => {
      if (generation.get(request.params.id) === undefined) return notFound(reply)
      request.query = query.parse(request.query)
    },
  }, (socket, request) => {
    // Re-read after upgrade. No await between this check and synchronous room admission.
    const current = generation.get(request.params.id) as number | undefined
    if (current === undefined) return socket.close()
    if (request.query.generation !== undefined && current > request.query.generation) {
      return socket.close(4099, 'snapshot_restored')
    }
    sync.connect(request.params.id, request.query.sessionId ?? randomUUID(), request.session!.id, socket)
  })
  return sync
}
