import {
  assetSchema,
  assetUploadResponseSchema,
  apiTokenInfoSchema,
  createApiTokenRequestSchema,
  createApiTokenResponseSchema,
  deviceListSchema,
  createFolderRequestSchema,
  createNotebookRequestSchema,
  folderListSchema,
  folderSchema,
  loginRequestSchema,
  notebookListQuerySchema,
  notebookListSchema,
  notebookSchema,
  sessionInfoSchema,
  updateFolderRequestSchema,
  updateNotebookRequestSchema,
} from '@edgeless/shared'
import type {
  Asset, AssetUploadResponse, CreateApiTokenRequest, CreateFolderRequest, CreateNotebookRequest,
  Folder, LoginRequest, Notebook, NotebookListQuery, UpdateFolderRequest, UpdateNotebookRequest,
} from '@edgeless/shared'

export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

export function isUnauthorized(error: unknown) {
  return error instanceof HttpError && error.status === 401
}

export function loginErrorMessage(error: unknown) {
  if (isUnauthorized(error)) return '密码不正确'
  if (error instanceof HttpError && error.status === 429) return '尝试过于频繁，请稍后再试'
  return '登录失败，请稍后重试'
}

const unauthorizedListeners = new Set<() => void>()

export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener)
  return () => { unauthorizedListeners.delete(listener) }
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (response.status === 401 && path !== '/api/auth/login' && !init?.signal?.aborted) {
    unauthorizedListeners.forEach(listener => listener())
  }
  if (!response.ok) throw new HttpError(response.status)
  return response
}

async function read<T>(path: string, schema: { parse(data: unknown): T }, init?: RequestInit) {
  const response = await request(path, init)
  return schema.parse(await response.json())
}

function json(body: unknown, method: 'POST' | 'PATCH' = 'POST'): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

const tokenListSchema = apiTokenInfoSchema.array()
const resource = (collection: string, id: string) => `/api/${collection}/${encodeURIComponent(id)}`

export function assetContentUrl(id: string, variant?: 'preview' | 'thumb' | 'raw') {
  return `${resource('assets', id)}/content${variant ? `?variant=${variant}` : ''}`
}

export const api = {
  login: (body: LoginRequest) => read('/api/auth/login', sessionInfoSchema, json(loginRequestSchema.parse(body))),
  async me(signal?: AbortSignal) {
    try {
      return await read('/api/auth/me', sessionInfoSchema, { signal })
    } catch (error) {
      if (isUnauthorized(error)) return null
      throw error
    }
  },
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  sessions: (signal?: AbortSignal) => read('/api/auth/sessions', deviceListSchema, { signal }),
  removeSession: (id: string) => request(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  tokens: (signal?: AbortSignal) => read('/api/tokens', tokenListSchema, { signal }),
  createToken: (body: CreateApiTokenRequest) =>
    read('/api/tokens', createApiTokenResponseSchema, json(createApiTokenRequestSchema.parse(body))),
  revokeToken: (id: string) => request(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  folders: (signal?: AbortSignal): Promise<Folder[]> => read('/api/folders', folderListSchema, { signal }),
  createFolder: (body: CreateFolderRequest): Promise<Folder> =>
    read('/api/folders', folderSchema, json(createFolderRequestSchema.parse(body))),
  updateFolder: (id: string, body: UpdateFolderRequest): Promise<Folder> =>
    read(resource('folders', id), folderSchema, json(updateFolderRequestSchema.parse(body), 'PATCH')),
  deleteFolder: (id: string) => request(resource('folders', id), { method: 'DELETE' }),
  notebooks(query: NotebookListQuery = {}, signal?: AbortSignal): Promise<Notebook[]> {
    const { view, folderId, tag } = notebookListQuerySchema.parse(query)
    const params = new URLSearchParams()
    if (view !== undefined) params.set('view', view)
    if (folderId !== undefined) params.set('folderId', folderId)
    if (tag !== undefined) params.set('tag', tag)
    return read(params.size ? `/api/notebooks?${params}` : '/api/notebooks', notebookListSchema, { signal })
  },
  createNotebook: (body: CreateNotebookRequest = {}): Promise<Notebook> =>
    read('/api/notebooks', notebookSchema, json(createNotebookRequestSchema.parse(body))),
  notebook: (id: string, signal?: AbortSignal): Promise<Notebook> =>
    read(resource('notebooks', id), notebookSchema, { signal }),
  updateNotebook: (id: string, body: UpdateNotebookRequest): Promise<Notebook> =>
    read(resource('notebooks', id), notebookSchema, json(updateNotebookRequestSchema.parse(body), 'PATCH')),
  deleteNotebook: (id: string, permanent = false) =>
    request(`${resource('notebooks', id)}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' }),
  restoreNotebook: (id: string): Promise<Notebook> =>
    read(`${resource('notebooks', id)}/restore`, notebookSchema, { method: 'POST' }),
  async assetByHash(sha256: string, signal?: AbortSignal): Promise<Asset | null> {
    try {
      return await read(resource('assets/hash', sha256), assetSchema, { signal })
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null
      throw error
    }
  },
  uploadAsset(file: File, signal?: AbortSignal): Promise<AssetUploadResponse> {
    const body = new FormData()
    body.set('file', file)
    return read('/api/assets', assetUploadResponseSchema, { method: 'POST', body, signal })
  },
  assetContentUrl,
}
