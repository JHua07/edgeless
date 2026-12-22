import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { assets, pendingBlobDeletions } from '../../db/schema.js'
import { deleteDrop } from '../drops/retention.js'

// A download reads the blob keys from its own SQLite snapshot. Keep those files
// alive until all exports that predate a deletion have finished or disconnected.
const readers = new WeakMap<FastifyInstance, Set<Promise<void>>>()
export function holdAssetFiles(app: FastifyInstance) {
  const active = readers.get(app) ?? new Set<Promise<void>>()
  readers.set(app, active)
  let release!: () => void
  const done = new Promise<void>(resolve => { release = resolve })
  active.add(done)
  return () => {
    active.delete(done)
    release()
  }
}

async function deleteBlobs(app: FastifyInstance, keys: string[]) {
  await Promise.all(readers.get(app) ?? [])
  for (const key of keys) {
    try {
      // Storage deletes are idempotent, including after a crash before the acknowledgement.
      await app.storage.delete(key)
    } catch {
      app.log.warn('Blob deletion deferred until the next maintenance sweep')
      continue
    }
    app.db.delete(pendingBlobDeletions).where(eq(pendingBlobDeletions.storageKey, key)).run()
  }
}

export async function retryBlobDeletions(app: FastifyInstance) {
  const pending = app.db.select().from(pendingBlobDeletions).all()
  if (pending.length) await deleteBlobs(app, pending.map(row => row.storageKey))
}

// Deduplicate references that are recorded both in asset_refs and on their owners.
export async function removeAsset(
  app: FastifyInstance, id: string, persist: () => void,
  { forceDelete, gcCutoff }: { forceDelete?: (seq: number) => void, gcCutoff?: number } = {},
) {
  const sql = app.db.$client
  const deleted: number[] = []
  const remove = sql.transaction(() => {
    const asset = app.db.select().from(assets).where(eq(assets.id, id)).get()
    if (!asset || (gcCutoff !== undefined && (asset.visibility !== 'private' ||
      Math.max(asset.createdAt, asset.visibilityChangedAt ?? 0, asset.lastClaimedAt ?? 0) > gcCutoff))) return
    const refCount = sql.prepare(`
      SELECT count(*) FROM (
        SELECT ref_type, ref_id FROM asset_refs WHERE asset_id = ?
        UNION SELECT 'snapshot', cast(snapshot_id AS TEXT) FROM snapshot_asset_refs WHERE asset_id = ?
        UNION SELECT 'notebook', id FROM notebooks WHERE thumb_asset_id = ?
        UNION SELECT 'drop', cast(seq AS TEXT) FROM drops WHERE asset_id = ? AND deleted_at IS NULL
      )`).pluck().get(id, id, id, id) as number
    if (refCount && !forceDelete) return refCount
    if (forceDelete) {
      const seqs = sql.prepare('SELECT seq FROM drops WHERE asset_id = ? AND deleted_at IS NULL').pluck().all(id) as number[]
      for (const seq of seqs) if (deleteDrop(app.db, seq)) deleted.push(seq)
    }
    sql.prepare('DELETE FROM asset_refs WHERE asset_id = ?').run(id)
    const keys = [asset.storageKey, asset.previewKey, asset.thumbKey].filter((key): key is string => key !== null)
    app.db.insert(pendingBlobDeletions).values(keys.map(storageKey => ({ storageKey, createdAt: Date.now() })))
      .onConflictDoNothing().run()
    app.db.delete(assets).where(eq(assets.id, id)).run()
    return { asset, keys }
  })
  // A WS push may have arrived while the previous candidate's files were being removed.
  // Keep the flush and BEGIN IMMEDIATE in the same synchronous turn.
  persist()
  const result = remove.immediate()
  if (!result || typeof result === 'number') return result
  for (const seq of deleted) forceDelete!(seq)
  await deleteBlobs(app, result.keys)
  return result.asset
}
