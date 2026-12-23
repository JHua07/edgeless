import { z } from 'zod'

const id = z.string().min(1)
const timestamp = z.number().int().nonnegative() // Unix milliseconds
const deviceLabel = z.string().trim().min(1).max(100)

export const loginRequestSchema = z.object({
  password: z.string().min(1).max(1024),
  deviceLabel: deviceLabel.optional(),
})
export const sessionInfoSchema = z.object({
  id, deviceLabel, userAgent: z.string(), ip: z.string(),
  lastSeenAt: timestamp, expiresAt: timestamp, createdAt: timestamp,
})
export const deviceListSchema = z.array(sessionInfoSchema.extend({ isCurrent: z.boolean() }))
export const apiTokenScopeSchema = z.enum(['upload:public', 'drops:write'])
export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>
export const createApiTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: apiTokenScopeSchema.default('upload:public'),
})
export const createTokenRequestSchema = createApiTokenRequestSchema
export const apiTokenInfoSchema = z.object({
  id, name: z.string(), scope: apiTokenScopeSchema,
  lastUsedAt: timestamp.nullable(), createdAt: timestamp, revokedAt: timestamp.nullable(),
})
export const createApiTokenResponseSchema = apiTokenInfoSchema.extend({
  token: z.string().startsWith('edg_'),
})

export type LoginRequest = z.infer<typeof loginRequestSchema>
export type SessionInfo = z.infer<typeof sessionInfoSchema>
export type DeviceList = z.infer<typeof deviceListSchema>
export type ApiTokenInfo = z.infer<typeof apiTokenInfoSchema>
export type CreateApiTokenRequest = z.input<typeof createApiTokenRequestSchema>
export type CreateApiTokenResponse = z.infer<typeof createApiTokenResponseSchema>

export const visibilitySchema = z.enum(['private', 'public'])
export const assetRefTypeSchema = z.enum(['notebook', 'drop'])
export const dropKindSchema = z.enum(['text', 'image', 'file'])
export const dropStatusSchema = z.enum(['uploading', 'ready', 'failed'])

const label = z.string().trim().min(1)
const folderName = label.max(100)
const notebookTitle = label.max(200)
const tag = label.max(50)
const tags = z.array(tag).max(20)

export const folderSchema = z.object({
  id, name: folderName, sortOrder: z.number().int(), createdAt: timestamp,
})
export const canvasBackgroundSchema = z.enum(['plain', 'dots', 'grid', 'lines'])
export const notebookViewportSchema = z.strictObject({
  x: z.number().finite().min(-10_000_000).max(10_000_000),
  y: z.number().finite().min(-10_000_000).max(10_000_000),
  z: z.number().finite().positive().min(0.02).max(32),
  pageId: z.string().min(1).max(200).optional(),
})
// Notebook metadata travels over REST. Binary document state belongs to canvas sync.
export const notebookSchema = z.object({
  id, folderId: id.nullable(), title: notebookTitle, tags,
  pinned: z.boolean(), thumbAssetId: id.nullable(),
  canvasBackground: canvasBackgroundSchema, viewport: notebookViewportSchema.nullable(),
  viewportSeq: z.number().int().nonnegative().optional(),
  restoreGeneration: z.number().int().nonnegative(),
  updatedAt: timestamp, deletedAt: timestamp.nullable(),
})
export const notebookSnapshotSchema = z.object({
  id: z.number().int(), notebookId: id, reason: z.string(), createdAt: timestamp,
})
export const assetSchema = z.object({
  id, sha256: z.string().regex(/^[a-f0-9]{64}$/), originalName: z.string(),
  mime: z.string(), size: z.number().int().nonnegative(),
  width: z.number().int().nullable(), height: z.number().int().nullable(),
  storageKey: id, previewKey: id.nullable(), thumbKey: id.nullable(),
  visibility: visibilitySchema, publicSlug: id.nullable(), createdAt: timestamp,
  visibilityChangedAt: timestamp.nullable().optional(),
})
export const assetRefSchema = z.object({ assetId: id, refType: assetRefTypeSchema, refId: id })
export const dropSchema = z.object({
  seq: z.number().int(), clientId: id, kind: dropKindSchema, status: dropStatusSchema,
  textContent: z.string().nullable(), assetId: id.nullable(), deviceLabel: deviceLabel.nullable(),
  pinned: z.boolean(), createdAt: timestamp, deletedAt: timestamp.nullable(),
})
export const healthzResponseSchema = z.object({
  ok: z.literal(true), version: z.string(), uptime: z.number().nonnegative(),
})
export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
})

export type Visibility = z.infer<typeof visibilitySchema>
export type DropKind = z.infer<typeof dropKindSchema>
export type DropStatus = z.infer<typeof dropStatusSchema>
export type Folder = z.infer<typeof folderSchema>
export type CanvasBackground = z.infer<typeof canvasBackgroundSchema>
export type NotebookViewport = z.infer<typeof notebookViewportSchema>
export type Notebook = z.infer<typeof notebookSchema>
export type NotebookSnapshot = z.infer<typeof notebookSnapshotSchema>
export type Asset = z.infer<typeof assetSchema>
export type AssetRef = z.infer<typeof assetRefSchema>
export type Drop = z.infer<typeof dropSchema>
export type HealthzResponse = z.infer<typeof healthzResponseSchema>
export type ApiError = z.infer<typeof apiErrorSchema>

export const createFolderRequestSchema = z.strictObject({
  name: folderName, sortOrder: z.number().int().optional(),
})
export const updateFolderRequestSchema = createFolderRequestSchema.partial()
export const folderListSchema = z.array(folderSchema)

export const createNotebookRequestSchema = z.strictObject({
  title: notebookTitle.optional(),
  folderId: id.nullable().optional(),
  tags: tags.optional(),
  canvasBackground: canvasBackgroundSchema.optional(),
})
export const updateNotebookRequestSchema = createNotebookRequestSchema.extend({
  pinned: z.boolean().optional(),
  thumbAssetId: id.nullable().optional(),
  viewport: notebookViewportSchema.nullable().optional(),
  expectedGeneration: z.number().int().nonnegative().optional(),
  viewportSeq: z.number().int().nonnegative().optional(),
}).refine(({ expectedGeneration, viewportSeq, viewport, ...fields }) =>
  viewport !== undefined || (viewportSeq === undefined && Object.keys(fields).length > 0))
export const notebookListQuerySchema = z.object({
  view: z.enum(['all', 'pinned', 'trash']).optional(),
  folderId: id.optional(),
  tag: tag.optional(),
})
export const notebookListSchema = z.array(notebookSchema)
export const assetUploadResponseSchema = assetSchema.extend({ deduplicated: z.boolean() })

export type CreateFolderRequest = z.infer<typeof createFolderRequestSchema>
export type UpdateFolderRequest = z.infer<typeof updateFolderRequestSchema>
export type FolderList = z.infer<typeof folderListSchema>
export type CreateNotebookRequest = z.infer<typeof createNotebookRequestSchema>
export type UpdateNotebookRequest = z.infer<typeof updateNotebookRequestSchema>
export type NotebookListQuery = z.infer<typeof notebookListQuerySchema>
export type NotebookList = z.infer<typeof notebookListSchema>
export type AssetUploadResponse = z.infer<typeof assetUploadResponseSchema>

const bytes = z.number().int().nonnegative()
const fileName = label.max(1024)
const pageSize = z.coerce.number().int().min(1).max(200).default(50)
export const dropWithAssetSchema = dropSchema.extend({
  asset: assetSchema.nullable(), fileName: z.string().nullable(), fileSize: bytes.nullable(),
})
export const tokenDropReceiptSchema = z.strictObject({
  seq: z.number().int().positive(), kind: dropKindSchema, status: z.literal('ready'),
  fileName: z.string().nullable(), fileSize: bytes.nullable(),
  deduplicated: z.boolean(), createdAt: timestamp,
})
export type TokenDropReceipt = z.infer<typeof tokenDropReceiptSchema>
export const dropInitRequestSchema = z.strictObject({
  clientId: label.max(200), kind: dropKindSchema,
  textContent: z.string().max(200_000).optional(), fileName: fileName.optional(),
  size: bytes.optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase().optional(),
  deviceLabel: deviceLabel.optional(),
}).refine(data => data.kind === 'text' ? !!data.textContent?.trim()
  : !!data.fileName && data.size !== undefined)
export const dropInitResponseSchema = z.object({
  drop: dropWithAssetSchema, deduplicated: z.boolean(), uploadToken: id.nullable(),
})
export const dropListQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().optional(), limit: pageSize,
  kind: dropKindSchema.optional(),
  pinned: z.union([z.boolean(), z.stringbool({ truthy: ['1', 'true'], falsy: ['0', 'false'] })]).optional(),
})
export const dropListResponseSchema = z.object({
  items: z.array(dropWithAssetSchema), latestSeq: z.number().int().nonnegative(),
})
export const updateDropRequestSchema = z.strictObject({ pinned: z.boolean().optional() })
export const dropWsEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('drop.upsert'), drop: dropWithAssetSchema }),
  z.object({ type: z.literal('drop.deleted'), seq: z.number().int() }),
])

export const publicUploadResponseSchema = assetSchema.pick({
  id: true, width: true, height: true, size: true, mime: true, originalName: true,
}).extend({
  url: z.url(), rawUrl: z.url(), thumbUrl: z.url(), markdown: z.string(),
  publicSlug: id, deduplicated: z.boolean(),
})
export const assetListQuerySchema = z.object({
  visibility: z.enum(['all', 'public', 'private']).optional(),
  kind: z.enum(['all', 'image', 'file']).optional(),
  limit: pageSize, offset: z.coerce.number().int().nonnegative().default(0),
})
const count = z.number().int().nonnegative()
export const assetListResponseSchema = z.object({
  items: z.array(assetSchema),
  hasMore: z.boolean().optional(),
  stats: z.object({ totalCount: count, publicCount: count, privateCount: count, totalBytes: bytes }),
  publicImageOrigin: z.string().nullable(),
})
export const updateAssetRequestSchema = z.strictObject({
  visibility: visibilitySchema.optional(), originalName: fileName.optional(), rotateSlug: z.boolean().optional(),
})

export const refererWhitelistSchema = z.strictObject({ domains: z.array(label), allowEmpty: z.boolean() })
export const appSettingsSchema = z.strictObject({
  dropMaxCount: z.number().int().min(10).max(10000),
  dropMaxDays: z.number().int().min(1).max(3650),
  refererWhitelist: refererWhitelistSchema,
})
export const updateAppSettingsRequestSchema = appSettingsSchema.partial()
export const backupItemSchema = z.object({ name: id, size: bytes, createdAt: timestamp })
export const backupStatusSchema = z.object({
  backups: z.array(backupItemSchema), assetBytes: bytes, assetCount: count, dbBytes: bytes,
  lastBackupAt: timestamp.nullable(), lastGcAt: timestamp.nullable(),
})

export const EDGELESS_FILE_SHAPE_TYPE = 'edgeless-file' as const
export type EdgelessFileDisplayMode = 'sticker' | 'window'
export type EdgelessFileShapeProps = {
  w: number, h: number, assetId: string | null, fileName: string, mime: string, size: number,
  status: DropStatus, progress: number, displayMode?: EdgelessFileDisplayMode,
}
export type DropWithAsset = z.infer<typeof dropWithAssetSchema>
export type DropInitRequest = z.infer<typeof dropInitRequestSchema>
export type DropInitResponse = z.infer<typeof dropInitResponseSchema>
export type DropListQuery = Partial<z.infer<typeof dropListQuerySchema>>
export type DropListResponse = z.infer<typeof dropListResponseSchema>
export type UpdateDropRequest = z.infer<typeof updateDropRequestSchema>
export type DropWsEvent = z.infer<typeof dropWsEventSchema>
export type PublicUploadResponse = z.infer<typeof publicUploadResponseSchema>
export type AssetListQuery = Partial<z.infer<typeof assetListQuerySchema>>
export type AssetListResponse = z.infer<typeof assetListResponseSchema>
export type UpdateAssetRequest = z.infer<typeof updateAssetRequestSchema>
export type RefererWhitelist = z.infer<typeof refererWhitelistSchema>
export type AppSettings = z.infer<typeof appSettingsSchema>
export type UpdateAppSettingsRequest = z.infer<typeof updateAppSettingsRequestSchema>
export type BackupItem = z.infer<typeof backupItemSchema>
export type BackupStatus = z.infer<typeof backupStatusSchema>

export const EDGELESS_MINDMAP_SHAPE_TYPE = 'edgeless-mindmap' as const
export type EdgelessMindmapShapeProps = {
  w: number, h: number, text: string, treeId: string, parentId: string | null,
  side: 'root' | 'left' | 'right', collapsed: boolean, order: number, color: string,
}
export const EDGELESS_MARKDOWN_SHAPE_TYPE = 'edgeless-markdown' as const
export type EdgelessMarkdownShapeProps = { w: number, h: number, title: string, content: string }
export const EDGELESS_LINK_SHAPE_TYPE = 'edgeless-link' as const
export type EdgelessLinkShapeProps = {
  w: number, h: number, url: string, title: string, description: string, siteName: string,
  imageAssetId: string | null, faviconUrl: string, status: 'loading' | 'ready' | 'fallback',
}

export const createSnapshotRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(80).optional(),
})
export const notebookSnapshotListSchema = z.array(notebookSnapshotSchema)
export const restoreSnapshotResponseSchema = z.object({
  notebook: notebookSchema, preRestoreSnapshot: notebookSnapshotSchema.nullable(),
})
export const unfurlRequestSchema = z.strictObject({ url: z.string().trim().min(1).max(2048) })
export const unfurlResponseSchema = z.object({
  status: z.enum(['ready', 'fallback']), url: z.string(), title: z.string(), description: z.string(),
  siteName: z.string(), imageAssetId: z.string().nullable(), faviconUrl: z.string(),
})
export type CreateSnapshotRequest = z.infer<typeof createSnapshotRequestSchema>
export type NotebookSnapshotList = z.infer<typeof notebookSnapshotListSchema>
export type RestoreSnapshotResponse = z.infer<typeof restoreSnapshotResponseSchema>
export type UnfurlRequest = z.infer<typeof unfurlRequestSchema>
export type UnfurlResponse = z.infer<typeof unfurlResponseSchema>

export const EDGELESS_PDF_PAGE_SHAPE_TYPE = 'edgeless-pdf-page' as const
export type EdgelessPdfPageShapeProps = {
  w: number, h: number, pdfAssetId: string, pageAssetId: string,
  pageNumber: number, pageCount: number, fileName: string, groupId: string,
}
export const EDGELESS_TABLE_SHAPE_TYPE = 'edgeless-table' as const
export const EDGELESS_TABLE_LIMITS = {
  maxColumns: 20, maxRows: 50, minColumnWidth: 40, maxColumnWidth: 1000,
  maxCellLength: 10_000, maxTextLength: 200_000,
} as const
export type EdgelessTableColumn = { id: string, width: number }
export type EdgelessTableShapeProps = {
  w: number, h: number, title: string, columns: EdgelessTableColumn[], rows: string[][],
}

export const searchScopeSchema = z.enum(['all', 'notebooks', 'drops'])
export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  scope: searchScopeSchema.default('all'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export const searchNotebookHitSchema = z.object({
  notebook: notebookSchema, snippet: z.string(), matchedIn: z.enum(['title', 'content', 'both']),
})
export const searchDropHitSchema = z.object({ drop: dropWithAssetSchema, snippet: z.string() })
export const searchResponseSchema = z.object({
  query: z.string(), notebooks: z.array(searchNotebookHitSchema), drops: z.array(searchDropHitSchema),
})
export type SearchScope = z.infer<typeof searchScopeSchema>
export type SearchQuery = z.infer<typeof searchQuerySchema>
export type SearchNotebookHit = z.infer<typeof searchNotebookHitSchema>
export type SearchDropHit = z.infer<typeof searchDropHitSchema>
export type SearchResponse = z.infer<typeof searchResponseSchema>
