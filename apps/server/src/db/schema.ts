import { getTableColumns } from 'drizzle-orm'
import { blob, customType, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { notebookViewportSchema } from '@edgeless/shared'
import type { ApiTokenScope, TokenDropReceipt, AssetRef, CanvasBackground, DropKind, DropStatus, NotebookViewport, Visibility } from '@edgeless/shared'

export function parseViewport(raw: string): NotebookViewport | null {
  try {
    const result = notebookViewportSchema.safeParse(JSON.parse(raw))
    if (result.success) return result.data
  } catch {
    // Never include user content or parse errors in the warning.
  }
  console.warn('Ignoring invalid notebook viewport_json')
  return null
}

const viewportColumn = customType<{ data: NotebookViewport | null, driverData: string }>({
  dataType: () => 'text',
  fromDriver: parseViewport,
  toDriver: value => JSON.stringify(value),
})

export const folders = sqliteTable('folders', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
})

export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(),
  sha256: text('sha256').notNull().unique(),
  originalName: text('original_name').notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  width: integer('width'),
  height: integer('height'),
  storageKey: text('storage_key').notNull(),
  previewKey: text('preview_key'),
  thumbKey: text('thumb_key'),
  visibility: text('visibility').$type<Visibility>().notNull().default('private'),
  publicSlug: text('public_slug').unique(),
  lastClaimedAt: integer('last_claimed_at'),
  visibilityChangedAt: integer('visibility_changed_at'),
  createdAt: integer('created_at').notNull(),
})

// GC lease timestamps are internal, including on nested assets in search and WS events.
const { lastClaimedAt, ...assetMetadata } = getTableColumns(assets)
export { assetMetadata }

export const notebooks = sqliteTable('notebooks', {
  id: text('id').primaryKey(),
  folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  tags: text('tags_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
  canvasBackground: text('canvas_background').$type<CanvasBackground>().notNull().default('plain'),
  viewport: viewportColumn('viewport_json'),
  viewportSeq: integer('viewport_seq').notNull().default(0),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  docState: blob('doc_state', { mode: 'buffer' }),
  restoreGeneration: integer('restore_generation').notNull().default(0),
  thumbAssetId: text('thumb_asset_id').references(() => assets.id, { onDelete: 'set null' }),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
})

export const notebookSnapshots = sqliteTable('notebook_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  notebookId: text('notebook_id').notNull().references(() => notebooks.id, { onDelete: 'cascade' }),
  docState: blob('doc_state', { mode: 'buffer' }).notNull(),
  reason: text('reason').notNull(),
  createdAt: integer('created_at').notNull(),
})

export const snapshotAssetRefs = sqliteTable('snapshot_asset_refs', {
  snapshotId: integer('snapshot_id').notNull().references(() => notebookSnapshots.id, { onDelete: 'cascade' }),
  assetId: text('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
}, table => [
  primaryKey({ columns: [table.snapshotId, table.assetId] }),
  index('idx_snapshot_asset_refs_asset').on(table.assetId),
])

export const assetRefs = sqliteTable('asset_refs', {
  assetId: text('asset_id').notNull().references(() => assets.id),
  refType: text('ref_type').$type<AssetRef['refType']>().notNull(),
  refId: text('ref_id').notNull(),
}, table => [primaryKey({ columns: [table.assetId, table.refType, table.refId] })])

export const drops = sqliteTable('drops', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  clientId: text('client_id').notNull().unique(),
  kind: text('kind').$type<DropKind>().notNull(),
  status: text('status').$type<DropStatus>().notNull(),
  textContent: text('text_content'),
  fileName: text('file_name'),
  fileSize: integer('file_size'),
  declaredSha256: text('declared_sha256'),
  assetId: text('asset_id').references(() => assets.id),
  deviceLabel: text('device_label'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  deletedAt: integer('deleted_at'),
})

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  deviceLabel: text('device_label').notNull(),
  userAgent: text('user_agent').notNull(),
  ip: text('ip').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
})

export const apiTokens = sqliteTable('api_tokens', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  scope: text('scope').$type<ApiTokenScope>().notNull(),
  lastUsedAt: integer('last_used_at'),
  createdAt: integer('created_at').notNull(),
  revokedAt: integer('revoked_at'),
})

export const tokenDropIdempotency = sqliteTable('token_drop_idempotency', {
  tokenId: text('token_id').notNull().references(() => apiTokens.id, { onDelete: 'cascade' }),
  key: text('idempotency_key').notNull(),
  digest: text('digest').notNull(),
  receipt: text('receipt_json', { mode: 'json' }).$type<TokenDropReceipt>().notNull(),
}, table => [primaryKey({ columns: [table.tokenId, table.key] })])

export const pendingBlobDeletions = sqliteTable('pending_blob_deletions', {
  storageKey: text('storage_key').primaryKey(),
  createdAt: integer('created_at').notNull(),
})

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

// Virtual tables are created with FTS5 in migrate.ts.
export const notebooksFts = sqliteTable('notebooks_fts', {
  notebookId: text('notebook_id'), title: text('title'), extractedText: text('extracted_text'),
})
export const dropsFts = sqliteTable('drops_fts', {
  seq: integer('seq'), textContent: text('text_content'), fileName: text('file_name'),
})
