import type Database from 'better-sqlite3'
import type { RoomSnapshot } from '@tldraw/sync-core'
import { EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_PDF_PAGE_SHAPE_TYPE } from '@edgeless/shared'

const assetUrl = /^(?:https?:\/\/[^/]+)?\/api\/assets\/([\w-]+)\/content(?:[?#]|$)/

// Corrupt historical blobs must not prevent an upgrade or a restore over damaged data.
export function readSnapshot(bytes: Buffer | null): RoomSnapshot | undefined {
  if (!bytes?.length) return
  try {
    const snapshot = JSON.parse(bytes.toString())
    if (Array.isArray(snapshot?.documents)) return snapshot
  } catch {
    return
  }
}

export function documentAssetIds(snapshot?: RoomSnapshot) {
  const ids = new Set<string>()
  for (const doc of snapshot?.documents ?? []) {
    const state = doc?.state as {
      typeName?: string, type?: string, meta?: { edgelessAssetId?: unknown }, props?: Record<string, unknown>
    } | undefined
    if (!state) continue
    const id = state.meta?.edgelessAssetId
    if (typeof id === 'string') ids.add(id)
    if (state.typeName === 'shape') {
      const props = state.props
      if (state.type === EDGELESS_FILE_SHAPE_TYPE && typeof props?.assetId === 'string') ids.add(props.assetId)
      if (state.type === EDGELESS_LINK_SHAPE_TYPE && typeof props?.imageAssetId === 'string') ids.add(props.imageAssetId)
      if (state.type === EDGELESS_PDF_PAGE_SHAPE_TYPE) {
        if (typeof props?.pdfAssetId === 'string') ids.add(props.pdfAssetId)
        if (typeof props?.pageAssetId === 'string') ids.add(props.pageAssetId)
      }
    }
    // Rich text and native assets may also contain direct content URLs.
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
  }
  return ids
}

export function insertSnapshotRefs(sql: Database.Database, snapshotId: number, ids: Set<string>) {
  if (!ids.size) return
  const insert = sql.prepare(
    'INSERT INTO snapshot_asset_refs (snapshot_id, asset_id) SELECT ?, id FROM assets WHERE id = ?'
  )
  for (const id of ids) insert.run(snapshotId, id)
}
