import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { and, desc, eq, getTableColumns, isNull, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { DEFAULT_INITIAL_SNAPSHOT, TLSocketRoom } from '@tldraw/sync-core'
import type { TLRecord } from '@tldraw/tlschema'
import {
  createSnapshotRequestSchema,
  createFolderRequestSchema, updateFolderRequestSchema, createNotebookRequestSchema,
  updateNotebookRequestSchema, notebookListQuerySchema, type UpdateNotebookRequest,
} from '@edgeless/shared'
import { assets, folders, notebooks, notebookSnapshots } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { requireSession } from '../auth/guards.js'
import { createCanvasSchema, type NotebookSyncManager } from '../sync/index.js'
import { applyRestoredSnapshot, insertSnapshot } from '../sync/persist.js'
import { documentAssetIds, readSnapshot } from '../sync/snapshot-assets.js'
import { validatedRoom } from '../sync/validate.js'
import { refreshNotebookIndex } from './fts.js'

type IdRoute = { Params: { id: string } }
const { docState, ...metadata } = getTableColumns(notebooks)
const deleteQuery = z.object({ permanent: z.enum(['0', '1']).optional() })
const { docState: snapshotState, ...snapshotMetadata } = getTableColumns(notebookSnapshots)
const canvasSchema = createCanvasSchema()

function validSnapshot(bytes: Buffer) {
  try {
    const { room, snapshot } = validatedRoom(bytes, canvasSchema, initialSnapshot =>
      new TLSocketRoom<TLRecord>({ schema: canvasSchema, initialSnapshot }))
    room.close()
    return snapshot
  } catch {
    return undefined
  }
}

export function registerNotebooks(app: FastifyInstance, sync: NotebookSyncManager) {
  const { db } = app
  const auth = { onRequest: requireSession }
  const folder = (id: string) => db.select().from(folders).where(eq(folders.id, id)).get()
  const state = db.$client.prepare('SELECT deleted_at FROM notebooks WHERE id = ?').pluck()
  const document = db.$client.prepare('SELECT doc_state FROM notebooks WHERE id = ?').pluck()
  function invalidState(reply: FastifyReply, id: string, message: string) {
    return state.get(id) === undefined ? notFound(reply) : fail(reply, 409, 'INVALID_STATE', message)
  }
  function validLinks({ folderId, thumbAssetId }: UpdateNotebookRequest) {
    return (!folderId || folder(folderId)) &&
      (!thumbAssetId || db.select({ id: assets.id }).from(assets).where(eq(assets.id, thumbAssetId)).get())
  }

  app.get('/api/folders', auth, async () =>
    db.select().from(folders).orderBy(folders.sortOrder, folders.createdAt).all())

  app.post('/api/folders', auth, async (request, reply) => {
    const data = createFolderRequestSchema.parse(request.body)
    const created = db.insert(folders).values({ ...data, id: randomUUID(), createdAt: Date.now() })
      .returning().get()
    return reply.code(201).send(created)
  })

  app.patch<IdRoute>('/api/folders/:id', auth, async (request, reply) => {
    const data = updateFolderRequestSchema.parse(request.body)
    const { id } = request.params
    if (!Object.keys(data).length) return folder(id) ?? notFound(reply)
    return db.update(folders).set(data).where(eq(folders.id, id)).returning().get() ?? notFound(reply)
  })

  app.delete<IdRoute>('/api/folders/:id', auth, async (request, reply) => {
    const result = db.delete(folders).where(eq(folders.id, request.params.id)).run()
    return result.changes ? reply.code(204).send() : notFound(reply)
  })

  app.get('/api/notebooks', auth, async request => {
    const { view, folderId, tag } = notebookListQuerySchema.parse(request.query)
    return db.select(metadata).from(notebooks).where(and(
      view === 'trash' ? isNotNull(notebooks.deletedAt) : isNull(notebooks.deletedAt),
      view === 'pinned' ? eq(notebooks.pinned, true) : undefined,
      folderId ? eq(notebooks.folderId, folderId) : undefined,
      tag ? sql`EXISTS (SELECT 1 FROM json_each(${notebooks.tags}) WHERE value = ${tag})` : undefined,
    )).orderBy(desc(notebooks.pinned), desc(notebooks.updatedAt)).all()
  })

  app.post('/api/notebooks', auth, async (request, reply) => {
    const data = createNotebookRequestSchema.parse(request.body ?? {})
    if (data.tags) data.tags = [...new Set(data.tags)]
    if (!validLinks(data)) return fail(reply, 400, 'INVALID_REQUEST', 'Invalid folder')
    const created = db.$client.transaction(() => {
      const row = db.insert(notebooks).values({
        ...data, id: randomUUID(), title: data.title ?? '未命名笔记本', updatedAt: Date.now(),
      }).returning(metadata).get()
      refreshNotebookIndex(db, row.id, row.title, '')
      return row
    })()
    return reply.code(201).send(created)
  })

  app.get<IdRoute>('/api/notebooks/:id', auth, async (request, reply) =>
    db.select(metadata).from(notebooks).where(eq(notebooks.id, request.params.id)).get() ?? notFound(reply))

  const history = '/api/notebooks/:id/snapshots'
  app.get<IdRoute>(history, auth, async (request, reply) => {
    const { id } = request.params
    if (state.get(id) === undefined) return notFound(reply)
    return db.select(snapshotMetadata).from(notebookSnapshots).where(eq(notebookSnapshots.notebookId, id))
      .orderBy(desc(notebookSnapshots.createdAt), desc(notebookSnapshots.id)).all()
  })

  app.post<IdRoute>(history, auth, async (request, reply) => {
    const { id } = request.params
    if (state.get(id) !== null) return invalidState(reply, id, 'Cannot snapshot a trashed notebook')
    const { label } = createSnapshotRequestSchema.parse(request.body === undefined ? {} : request.body)
    sync.flushNotebookRoom(id)
    const created = db.$client.transaction(() => {
      const current = document.get(id) as Buffer | null
      const bytes = current?.length ? current : Buffer.from(JSON.stringify(DEFAULT_INITIAL_SNAPSHOT))
      return insertSnapshot(db, id, bytes, label ? 'manual:' + label : 'manual')
    }).immediate()
    return reply.code(201).send(created)
  })

  app.post<{ Params: { id: string, snapshotId: string } }>(history + '/:snapshotId/restore', auth, async (request, reply) => {
    const { id, snapshotId } = request.params
    if (state.get(id) !== null) return invalidState(reply, id, 'Cannot restore a snapshot in trash')
    if (!/^[1-9]\d*$/.test(snapshotId) || !Number.isSafeInteger(Number(snapshotId))) return notFound(reply)
    const target = db.select({ docState: snapshotState }).from(notebookSnapshots).where(and(
      eq(notebookSnapshots.notebookId, id), eq(notebookSnapshots.id, Number(snapshotId)),
    )).get()
    if (!target) return notFound(reply)
    const snapshot = validSnapshot(target.docState)
    if (!snapshot) return fail(reply, 400, 'INVALID_SNAPSHOT', 'Invalid notebook snapshot')
    sync.flushNotebookRoom(id)
    const result = db.$client.transaction(() => {
      const current = document.get(id) as Buffer | null
      const previous = readSnapshot(current)
      const storedClock = previous?.documentClock ?? previous?.clock ?? 0
      const currentClock = Math.max(sync.currentDocumentClock(id) ?? 0, Number.isSafeInteger(storedClock) ? storedClock : 0)
      const nextClock = Math.max(currentClock, snapshot.documentClock ?? snapshot.clock ?? 0) + 1
      if (!Number.isSafeInteger(nextClock)) return null
      const preRestoreSnapshot = current?.length
        ? insertSnapshot(db, id, current, 'pre-restore', Date.now(), documentAssetIds(previous)) : null
      applyRestoredSnapshot(db, id, snapshot, nextClock)
      db.$client.prepare('UPDATE notebooks SET restore_generation = restore_generation + 1 WHERE id = ?').run(id)
      const notebook = db.select(metadata).from(notebooks).where(eq(notebooks.id, id)).get()!
      return { notebook, preRestoreSnapshot }
    }).immediate()
    if (!result) return fail(reply, 400, 'INVALID_SNAPSHOT', 'Invalid snapshot clock')
    sync.reloadNotebookRoom(id)
    return result
  })

  app.patch<IdRoute>('/api/notebooks/:id', auth, async (request, reply) => {
    const { expectedGeneration, viewportSeq, viewport, ...fields } = updateNotebookRequestSchema.parse(request.body)
    if (fields.tags) fields.tags = [...new Set(fields.tags)]
    const { id } = request.params
    const updated = db.$client.transaction(() => {
      const current = db.select(metadata).from(notebooks).where(eq(notebooks.id, id)).get()
      if (!current || current.deletedAt !== null) return
      if (expectedGeneration !== undefined && expectedGeneration !== current.restoreGeneration) return 'stale'
      if (!validLinks(fields)) return 'invalid'
      const saveViewport = viewport !== undefined && (viewportSeq === undefined || viewportSeq > current.viewportSeq)
      const editing = Object.keys(fields).length > 0
      if (!editing && !saveViewport) return current
      // Camera movement alone must not reorder notebooks by edit time.
      const row = db.update(notebooks).set({
        ...fields, ...(editing && { updatedAt: Date.now() }),
        ...(saveViewport && { viewport, viewportSeq }),
      }).where(eq(notebooks.id, id)).returning(metadata).get()
      if (fields.title !== undefined) refreshNotebookIndex(db, row.id, row.title)
      return row
    }).immediate()
    if (updated === 'stale') return fail(reply, 409, 'STALE_GENERATION', 'Notebook has been restored')
    if (updated === 'invalid') return fail(reply, 400, 'INVALID_REQUEST', 'Invalid folder or thumbnail')
    return updated ?? invalidState(reply, id, 'Cannot edit a trashed notebook')
  })

  app.delete<IdRoute>('/api/notebooks/:id', auth, async (request, reply) => {
    const { id } = request.params
    const { permanent } = deleteQuery.parse(request.query)
    const result = db.$client.transaction(() => {
      const deletedAt = state.get(id)
      if (deletedAt === undefined) return 'missing'
      if (permanent === '1') {
        if (deletedAt === null) return 'Cannot permanently delete an active notebook'
        db.$client.prepare("DELETE FROM asset_refs WHERE ref_type = 'notebook' AND ref_id = ?").run(id)
        db.$client.prepare('DELETE FROM notebooks_fts WHERE notebook_id = ?').run(id)
        db.delete(notebooks).where(and(eq(notebooks.id, id), isNotNull(notebooks.deletedAt))).run()
      } else {
        if (deletedAt !== null) return 'Notebook is already trashed'
        sync.persistIfDirty(id)
        const now = Date.now()
        db.update(notebooks).set({ deletedAt: now, updatedAt: now })
          .where(and(eq(notebooks.id, id), isNull(notebooks.deletedAt))).run()
      }
    }).immediate()
    if (result === 'missing') return notFound(reply)
    if (result) return fail(reply, 409, 'INVALID_STATE', result)
    sync.closeNotebookRoom(id)
    return reply.code(204).send()
  })

  app.post<IdRoute>('/api/notebooks/:id/restore', auth, async (request, reply) => {
    const { id } = request.params
    const restored = db.update(notebooks).set({ deletedAt: null, updatedAt: Date.now() })
      .where(and(eq(notebooks.id, id), isNotNull(notebooks.deletedAt))).returning(metadata).get()
    return restored ?? invalidState(reply, id, 'Cannot restore an active notebook')
  })
}
