import type { RoomSnapshot } from '@tldraw/sync-core'
import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import type { Db } from '../../db/index.js'
import { refreshNotebookIndex } from '../notebooks/fts.js'

const assetUrl = /^(?:https?:\/\/[^/]+)?\/api\/assets\/([\w-]+)\/content(?:[?#]|$)/
const searchable = new Set(['text', 'note', 'geo', 'arrow'])
const blockStarts = new Set(['paragraph', 'heading', 'codeBlock', 'hardBreak'])

function indexDocument(snapshot: RoomSnapshot) {
  const ids = new Set<string>()
  const text: string[] = []
  for (const { state } of snapshot.documents) {
    const record = state as typeof state & {
      meta?: { edgelessAssetId?: unknown }
      type?: string
      props?: { richText?: unknown, text?: unknown, fileName?: unknown, assetId?: unknown }
    }
    const id = record.meta?.edgelessAssetId
    if (typeof id === 'string') ids.add(id)

    // Assets can also be linked directly by a shape, including in nested rich text.
    const values: unknown[] = [state]
    while (values.length) {
      const value = values.pop()
      if (typeof value === 'string') {
        const match = assetUrl.exec(value)
        if (match) ids.add(match[1]!)
      } else if (value && typeof value === 'object') {
        for (const child of Object.values(value)) values.push(child)
      }
    }
    if (record.typeName !== 'shape') continue
    const props = record.props
    if (record.type === EDGELESS_FILE_SHAPE_TYPE) {
      if (typeof props?.assetId === 'string') ids.add(props.assetId)
      if (typeof props?.fileName === 'string') text.push(props.fileName)
    }
    if (!searchable.has(record.type ?? '')) continue
    if (typeof props?.text === 'string') text.push(props.text)
    const nodes = [props?.richText]
    const spans: string[] = []
    while (nodes.length) {
      const node = nodes.pop() as { type?: string, text?: unknown, content?: unknown } | undefined
      if (spans.length && blockStarts.has(node?.type ?? '')) spans.push(' ')
      if (typeof node?.text === 'string') spans.push(node.text)
      if (Array.isArray(node?.content)) {
        for (let i = node.content.length - 1; i >= 0; i--) nodes.push(node.content[i])
      }
    }
    if (spans.length) text.push(spans.join(''))
  }
  return { ids, extracted: text.join(' ') }
}

export function persistRoom(db: Db, id: string, snapshot: RoomSnapshot, interval: number) {
  const sql = db.$client
  const bytes = Buffer.from(JSON.stringify(snapshot))
  const { ids, extracted } = indexDocument(snapshot)
  const now = Date.now()
  sql.transaction(() => {
    const row = sql.prepare(
      'UPDATE notebooks SET doc_state = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING title, thumb_asset_id'
    ).get(bytes, now, id) as { title: string, thumb_asset_id: string | null } | undefined
    if (!row) return
    if (row.thumb_asset_id) ids.add(row.thumb_asset_id)

    sql.prepare("DELETE FROM asset_refs WHERE ref_type = 'notebook' AND ref_id = ?").run(id)
    // Stale or forged asset IDs must never roll back a valid canvas edit.
    const insert = sql.prepare(
      "INSERT OR IGNORE INTO asset_refs (asset_id, ref_type, ref_id) SELECT id, 'notebook', ? FROM assets WHERE id = ?"
    )
    for (const assetId of ids) insert.run(id, assetId)
    refreshNotebookIndex(db, id, row.title, extracted)

    const recent = sql.prepare(
      'SELECT 1 FROM notebook_snapshots WHERE notebook_id = ? AND created_at > ? LIMIT 1'
    ).get(id, now - interval)
    if (recent) return
    sql.prepare(
      "INSERT INTO notebook_snapshots (notebook_id, doc_state, reason, created_at) VALUES (?, ?, 'auto', ?)"
    ).run(id, bytes, now)
    sql.prepare(
      'DELETE FROM notebook_snapshots WHERE id IN (SELECT id FROM notebook_snapshots WHERE notebook_id = ? ' +
      'ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET 30)'
    ).run(id)
  })()
}
