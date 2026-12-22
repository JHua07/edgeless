import type { AppSettings } from '@edgeless/shared'
import type { Db } from '../../db/index.js'

export function deleteDrop(db: Db, seq: number) {
  const sql = db.$client
  return sql.transaction(() => {
    if (!sql.prepare(`UPDATE drops SET deleted_at = ?, text_content = NULL, file_name = NULL, asset_id = NULL, declared_sha256 = NULL
      WHERE seq = ? AND deleted_at IS NULL`)
      .run(Date.now(), seq).changes) return false
    sql.prepare("DELETE FROM asset_refs WHERE ref_type = 'drop' AND ref_id = ?").run(String(seq))
    sql.prepare('DELETE FROM drops_fts WHERE seq = ?').run(seq)
    return true
  })()
}

export function pruneDrops(db: Db, settings: Pick<AppSettings, 'dropMaxCount' | 'dropMaxDays'>) {
  const sql = db.$client
  const now = Date.now()
  return sql.transaction(() => {
    const deleted = sql.prepare(`
      SELECT seq FROM drops WHERE deleted_at IS NULL AND pinned = 0 AND created_at < ?
      UNION SELECT seq FROM (
        SELECT seq FROM drops WHERE deleted_at IS NULL AND pinned = 0 ORDER BY seq DESC LIMIT -1 OFFSET ?
      )`).pluck().all(now - settings.dropMaxDays * 86_400_000, settings.dropMaxCount) as number[]
    for (const seq of deleted) deleteDrop(db, seq)
    const failed = sql.prepare(`
      UPDATE drops SET status = 'failed'
      WHERE status = 'uploading' AND deleted_at IS NULL AND created_at < ? RETURNING seq
    `).pluck().all(now - 15 * 60_000) as number[]
    return { deleted, failed }
  })()
}
