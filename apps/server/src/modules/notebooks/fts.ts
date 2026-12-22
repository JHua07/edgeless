import type { Db } from '../../db/index.js'

// Called inside the same transaction as the corresponding metadata or canvas write.
// A title-only update must preserve the text last extracted from the canvas.
export function refreshNotebookIndex(db: Db, id: string, title: string, text?: string) {
  const sql = db.$client
  const extracted = text ?? sql.prepare(
    'SELECT extracted_text FROM notebooks_fts WHERE notebook_id = ?'
  ).pluck().get(id) ?? ''
  sql.prepare('DELETE FROM notebooks_fts WHERE notebook_id = ?').run(id)
  sql.prepare('INSERT INTO notebooks_fts (notebook_id, title, extracted_text) VALUES (?, ?, ?)')
    .run(id, title, extracted)
}
