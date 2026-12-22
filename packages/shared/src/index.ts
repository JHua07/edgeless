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
export const apiTokenScopeSchema = z.literal('upload:public')
export const createApiTokenRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: apiTokenScopeSchema.optional(),
})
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
export type CreateApiTokenRequest = z.infer<typeof createApiTokenRequestSchema>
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
// Notebook metadata travels over REST. Binary document state belongs to canvas sync.
export const notebookSchema = z.object({
  id, folderId: id.nullable(), title: notebookTitle, tags,
  pinned: z.boolean(), thumbAssetId: id.nullable(),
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
})
export const updateNotebookRequestSchema = createNotebookRequestSchema.extend({
  pinned: z.boolean().optional(),
  thumbAssetId: id.nullable().optional(),
})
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
