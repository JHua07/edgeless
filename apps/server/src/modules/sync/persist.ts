import type { RoomSnapshot } from '@tldraw/sync-core'
import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE, type NotebookSnapshot,
} from '@edgeless/shared'
import type { Db } from '../../db/index.js'
import { refreshNotebookIndex } from '../notebooks/fts.js'
import { documentAssetIds, insertSnapshotRefs, readSnapshot } from './snapshot-assets.js'

const searchable = new Set(['text', 'note', 'geo', 'arrow'])
const blockStarts = new Set(['paragraph', 'heading', 'codeBlock', 'hardBreak'])

function extractText(snapshot: RoomSnapshot) {
  const text: string[] = []
  for (const { state } of snapshot.documents) {
    const record = state as typeof state & {
      type?: string
      props?: Record<string, unknown>
    }
    if (record.typeName !== 'shape') continue
    const props = record.props
    if (record.type === EDGELESS_FILE_SHAPE_TYPE || record.type === EDGELESS_PDF_PAGE_SHAPE_TYPE) {
      if (typeof props?.fileName === 'string') text.push(props.fileName)
    }
    if (record.type === EDGELESS_TABLE_SHAPE_TYPE) {
      if (typeof props?.title === 'string') text.push(props.title)
      if (Array.isArray(props?.rows)) {
        for (const row of props.rows) {
          if (!Array.isArray(row)) continue
          for (const cell of row) if (typeof cell === 'string' && cell.trim()) text.push(cell)
        }
      }
    }
    if (record.type === EDGELESS_MINDMAP_SHAPE_TYPE && typeof props?.text === 'string') text.push(props.text)
    if (record.type === EDGELESS_MARKDOWN_SHAPE_TYPE || record.type === EDGELESS_LINK_SHAPE_TYPE) {
      const link = record.type === EDGELESS_LINK_SHAPE_TYPE
      for (const key of link ? ['title', 'description', 'siteName', 'url'] : ['title', 'content']) {
        if (typeof props?.[key] === 'string') text.push(props[key])
      }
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
  return text.join(' ')
}

// Called inside the caller's transaction. Autosaves and user history have independent budgets.
export function insertSnapshot(db: Db, id: string, bytes: Buffer, reason: string, now = Date.now(),
  ids = documentAssetIds(readSnapshot(bytes))) {
  const sql = db.$client
  const row = sql.prepare(
    'INSERT INTO notebook_snapshots (notebook_id, doc_state, reason, created_at) VALUES (?, ?, ?, ?) ' +
    'RETURNING id, notebook_id AS notebookId, reason, created_at AS createdAt'
  ).get(id, bytes, reason, now) as NotebookSnapshot
  insertSnapshotRefs(sql, row.id, ids)
  sql.prepare(
    "DELETE FROM notebook_snapshots WHERE id IN (SELECT id FROM notebook_snapshots WHERE notebook_id = ? " +
    "AND (reason = 'auto') = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET 30)"
  ).run(id, Number(reason === 'auto'))
  return row
}

function writeDocument(db: Db, id: string, snapshot: RoomSnapshot, bytes: Buffer, interval?: number) {
  const sql = db.$client
  const ids = documentAssetIds(snapshot)
  const extracted = extractText(snapshot)
  const now = Date.now()
  sql.transaction(() => {
    const row = sql.prepare(
      'UPDATE notebooks SET doc_state = ?, updated_at = max(updated_at + 1, ?) ' +
      'WHERE id = ? AND deleted_at IS NULL RETURNING title, thumb_asset_id'
    ).get(bytes, now, id) as { title: string, thumb_asset_id: string | null } | undefined
    if (!row) return

    sql.prepare("DELETE FROM asset_refs WHERE ref_type = 'notebook' AND ref_id = ?").run(id)
    // Stale or forged asset IDs must never roll back a valid canvas edit.
    const insert = sql.prepare(
      "INSERT OR IGNORE INTO asset_refs (asset_id, ref_type, ref_id) SELECT id, 'notebook', ? FROM assets WHERE id = ?"
    )
    for (const assetId of ids) insert.run(id, assetId)
    if (row.thumb_asset_id) insert.run(id, row.thumb_asset_id)
    refreshNotebookIndex(db, id, row.title, extracted)

    if (interval === undefined) return
    const recent = sql.prepare(
      "SELECT 1 FROM notebook_snapshots WHERE notebook_id = ? AND reason = 'auto' AND created_at > ? LIMIT 1"
    ).get(id, now - interval)
    if (!recent) insertSnapshot(db, id, bytes, 'auto', now, ids)
  })()
}

export function persistRoom(db: Db, id: string, snapshot: RoomSnapshot, interval: number) {
  writeDocument(db, id, snapshot, Buffer.from(JSON.stringify(snapshot)), interval)
}

export function applyRestoredSnapshot(db: Db, notebookId: string, target: RoomSnapshot, clock: number) {
  const restored: RoomSnapshot = {
    ...target, clock, documentClock: clock, tombstoneHistoryStartsAtClock: clock, tombstones: {},
    documents: target.documents.map(({ state }) => ({ state, lastChangedClock: clock })),
  }
  writeDocument(db, notebookId, restored, Buffer.from(JSON.stringify(restored)))
}
