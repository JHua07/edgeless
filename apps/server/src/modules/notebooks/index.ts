import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { and, desc, eq, getTableColumns, isNull, isNotNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  createFolderRequestSchema, updateFolderRequestSchema, createNotebookRequestSchema,
  updateNotebookRequestSchema, notebookListQuerySchema, type UpdateNotebookRequest,
} from '@edgeless/shared'
import { assets, folders, notebooks } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { requireSession } from '../auth/guards.js'
import type { NotebookSyncManager } from '../sync/index.js'
import { refreshNotebookIndex } from './fts.js'

type IdRoute = { Params: { id: string } }
const { docState, ...metadata } = getTableColumns(notebooks)
const deleteQuery = z.object({ permanent: z.enum(['0', '1']).optional() })

export function registerNotebooks(app: FastifyInstance, sync: NotebookSyncManager) {
  const { db } = app
  const auth = { onRequest: requireSession }
  const folder = (id: string) => db.select().from(folders).where(eq(folders.id, id)).get()
  const state = db.$client.prepare('SELECT deleted_at FROM notebooks WHERE id = ?').pluck()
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

  app.patch<IdRoute>('/api/notebooks/:id', auth, async (request, reply) => {
    const data = updateNotebookRequestSchema.parse(request.body)
    if (data.tags) data.tags = [...new Set(data.tags)]
    const { id } = request.params
    if (state.get(id) !== null) return invalidState(reply, id, 'Cannot edit a trashed notebook')
    if (!validLinks(data)) return fail(reply, 400, 'INVALID_REQUEST', 'Invalid folder or thumbnail')
    const updated = db.$client.transaction(() => {
      const row = db.update(notebooks).set({ ...data, updatedAt: Date.now() })
        .where(and(eq(notebooks.id, id), isNull(notebooks.deletedAt))).returning(metadata).get()
      if (row && data.title !== undefined) refreshNotebookIndex(db, row.id, row.title)
      return row
    })()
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
