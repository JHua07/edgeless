import {
  apiErrorSchema, appSettingsSchema, assetListQuerySchema, assetListResponseSchema,
  backupItemSchema, backupStatusSchema, dropInitRequestSchema, dropInitResponseSchema,
  dropListQuerySchema, dropListResponseSchema, dropWithAssetSchema,
  updateAppSettingsRequestSchema, updateAssetRequestSchema, updateDropRequestSchema,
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
  notebookSnapshotListSchema, notebookSnapshotSchema, createSnapshotRequestSchema, restoreSnapshotResponseSchema,
  unfurlRequestSchema, unfurlResponseSchema,
  sessionInfoSchema,
  searchQuerySchema, searchResponseSchema,
  updateFolderRequestSchema,
  updateNotebookRequestSchema,
} from '@edgeless/shared'
import type {
  ApiError, AppSettings, AssetListQuery, AssetListResponse, BackupItem, BackupStatus,
  DropInitRequest, DropInitResponse, DropListQuery, DropListResponse, DropWithAsset, PublicUploadResponse,
  UpdateAppSettingsRequest, UpdateAssetRequest, UpdateDropRequest,
  Asset, AssetUploadResponse, CreateApiTokenRequest, CreateFolderRequest, CreateNotebookRequest,
  Folder, LoginRequest, Notebook, NotebookListQuery, NotebookViewport, UpdateFolderRequest, UpdateNotebookRequest,
  CreateSnapshotRequest, NotebookSnapshot, RestoreSnapshotResponse, UnfurlRequest, UnfurlResponse,
  SearchScope, SearchResponse,
} from '@edgeless/shared'

export class HttpError extends Error {
  constructor(readonly status: number, readonly error?: ApiError['error']) {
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

export function notifyUnauthorized() {
  unauthorizedListeners.forEach(listener => listener())
}

function parseApiError(data: unknown) {
  return apiErrorSchema.safeParse(data).data?.error
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (response.status === 401 && path !== '/api/auth/login' && !init?.signal?.aborted) {
    notifyUnauthorized()
  }
  if (!response.ok) throw new HttpError(response.status, parseApiError(await response.json().catch(() => null)))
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

type ViewportWrite = {
  viewport: NotebookViewport
  restoreGeneration: number
  viewportSeq: number
  result: Promise<boolean>
  readonly sent: boolean
  saved?: boolean
}
const viewportWrites = new Map<string, ViewportWrite>()
const viewportSequences = new Map<string, number>()

export function assetContentUrl(id: string, variant?: 'preview' | 'thumb' | 'raw') {
  return `${resource('assets', id)}/content${variant ? `?variant=${variant}` : ''}`
}

export function publicAssetUrl(
  asset: Asset, publicImageOrigin: string | null, variant: 'preview' | 'raw' | 'thumb' = 'preview',
): PublicUploadResponse['url'] | null {
  if (asset.visibility !== 'public' || !asset.publicSlug) return null
  const filename = asset.originalName.split('/').at(-1) ?? ''
  const dot = filename.lastIndexOf('.')
  const suffix = dot > 0 ? filename.slice(dot) : ''
  const ext = asset.previewKey ? '.webp' : /^\.[a-z0-9]+$/i.test(suffix) ? suffix : ''
  const base = publicImageOrigin ?? window.location.origin
  const query = variant === 'raw' ? '?raw=1' : variant === 'thumb' ? '?variant=thumb' : ''
  return `${base}/i/${encodeURIComponent(asset.publicSlug)}${ext}${query}`
}

export function uploadDropFile(
  uploadToken: string, file: File, onProgress?: (percent: number) => void, signal?: AbortSignal,
): Promise<DropWithAsset> {
  return uploadWithProgress(resource('drops/upload', uploadToken), 'PUT', file, dropWithAssetSchema, onProgress, signal)
}

function uploadWithProgress<T>(
  path: string, method: 'POST' | 'PUT', file: File,
  schema: { parse(data: unknown): T }, onProgress?: (percent: number) => void, signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    const body = new FormData()
    body.set('file', file)
    xhr.open(method, path)
    xhr.withCredentials = true
    xhr.responseType = 'json'
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(100, Math.round(event.loaded / event.total * 100)))
      }
    }
    xhr.onload = () => {
      if (xhr.status === 401 && !signal?.aborted) notifyUnauthorized()
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new HttpError(xhr.status, parseApiError(xhr.response)))
        return
      }
      try {
        const data = schema.parse(xhr.response)
        onProgress?.(100)
        resolve(data)
      } catch (error) {
        reject(error)
      }
    }
    xhr.onerror = () => reject(new Error('上传连接失败'))
    xhr.onabort = () => reject(signal?.reason ?? new DOMException('上传已取消', 'AbortError'))
    xhr.onloadend = () => signal?.removeEventListener('abort', abort)
    onProgress?.(0)
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      xhr.send(body)
    } catch (error) {
      signal?.removeEventListener('abort', abort)
      reject(error)
    }
  })
}

export const api = {
  async fetchAuthed(url: string, signal?: AbortSignal) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal })
    if (response.status === 401) notifyUnauthorized()
    return response
  },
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
  async notebook(id: string, signal?: AbortSignal): Promise<Notebook> {
    const startedWith = viewportWrites.get(id)
    const notebook = await read(resource('notebooks', id), notebookSchema, { signal })
    const write = viewportWrites.get(id) ?? startedWith
    // A notebook can be reopened while its previous canvas is flushing the focus.
    if (write?.restoreGeneration === notebook.restoreGeneration && write.saved !== false
      && write.viewportSeq > (notebook.viewportSeq ?? 0)) {
      return { ...notebook, viewport: write.viewport }
    }
    return notebook
  },
  updateNotebook: (id: string, body: UpdateNotebookRequest): Promise<Notebook> =>
    read(resource('notebooks', id), notebookSchema, json(updateNotebookRequestSchema.parse(body), 'PATCH')),
  updateNotebookViewport(id: string, viewport: NotebookViewport, restoreGeneration: number,
    flushImmediately: boolean, initialViewportSeq = 0) {
    const previous = viewportWrites.get(id)
    const sameViewport = previous?.restoreGeneration === restoreGeneration && previous.viewport.x === viewport.x
      && previous.viewport.y === viewport.y && previous.viewport.z === viewport.z && previous.viewport.pageId === viewport.pageId
    if (sameViewport && (previous.sent || !flushImmediately)) {
      return previous.result
    }

    const viewportSeq = Math.max(initialViewportSeq, viewportSequences.get(id) ?? 0) + 1
    viewportSequences.set(id, viewportSeq)
    let sent = false
    const send = async () => {
      sent = true
      // Use fetch directly so a background write cannot trigger sign-out during teardown.
      let response: Response
      try {
        response = await fetch(resource('notebooks', id), {
          ...json({ viewport, expectedGeneration: restoreGeneration, viewportSeq }, 'PATCH'),
          credentials: 'same-origin', keepalive: true,
        })
      } catch {
        return false
      }
      if (response.status === 401 || response.status === 409) throw new HttpError(response.status)
      return response.ok
    }
    // Coalesce waiting saves. On page exit, start the latest write before the browser freezes scripts.
    const request = previous && !flushImmediately
      ? previous.result.catch(error => {
        if (previous.restoreGeneration === restoreGeneration) throw error
      }).then(() => viewportWrites.get(id) === write && send())
      : send()
    const result = request.then(saved => {
      write.saved = saved
      return saved
    }, error => {
      write.saved = false
      throw error
    }).finally(() => {
      if (viewportWrites.get(id) === write) viewportWrites.delete(id)
    })
    const write: ViewportWrite = { viewport, restoreGeneration, viewportSeq, result, get sent() { return sent } }
    viewportWrites.set(id, write)
    return result
  },
  deleteNotebook: (id: string, permanent = false) =>
    request(`${resource('notebooks', id)}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' }),
  restoreNotebook: (id: string): Promise<Notebook> =>
    read(`${resource('notebooks', id)}/restore`, notebookSchema, { method: 'POST' }),
  snapshots: (notebookId: string, signal?: AbortSignal): Promise<NotebookSnapshot[]> =>
    read(`${resource('notebooks', notebookId)}/snapshots`, notebookSnapshotListSchema, { signal }),
  createSnapshot: (notebookId: string, body: CreateSnapshotRequest = {}): Promise<NotebookSnapshot> =>
    read(`${resource('notebooks', notebookId)}/snapshots`, notebookSnapshotSchema, json(createSnapshotRequestSchema.parse(body))),
  restoreSnapshot: (notebookId: string, snapshotId: number): Promise<RestoreSnapshotResponse> =>
    read(`${resource('notebooks', notebookId)}/snapshots/${snapshotId}/restore`, restoreSnapshotResponseSchema, { method: 'POST' }),
  unfurl: (url: UnfurlRequest['url'], signal?: AbortSignal): Promise<UnfurlResponse> =>
    read('/api/unfurl', unfurlResponseSchema, { ...json(unfurlRequestSchema.parse({ url })), signal }),
  async assetByHash(sha256: string, signal?: AbortSignal): Promise<Asset | null> {
    try {
      return await read(resource('assets/hash', sha256), assetSchema, { signal })
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null
      throw error
    }
  },
  uploadAsset(file: File, signal?: AbortSignal, onProgress?: (percent: number) => void): Promise<AssetUploadResponse> {
    if (onProgress) return uploadWithProgress('/api/assets', 'POST', file, assetUploadResponseSchema, onProgress, signal)
    const body = new FormData()
    body.set('file', file)
    return read('/api/assets', assetUploadResponseSchema, { method: 'POST', body, signal })
  },
  asset: (id: string, signal?: AbortSignal): Promise<Asset> => read(resource('assets', id), assetSchema, { signal }),
  assets(query: AssetListQuery = {}, signal?: AbortSignal): Promise<AssetListResponse> {
    const { visibility, kind, limit, offset } = assetListQuerySchema.parse(query)
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    if (visibility !== undefined) params.set('visibility', visibility)
    if (kind !== undefined) params.set('kind', kind)
    return read(`/api/assets?${params}`, assetListResponseSchema, { signal })
  },
  updateAsset: (id: string, body: UpdateAssetRequest): Promise<Asset> =>
    read(resource('assets', id), assetSchema, json(updateAssetRequestSchema.parse(body), 'PATCH')),
  deleteAsset: (id: string, force = false) =>
    request(`${resource('assets', id)}${force ? '?force=1' : ''}`, { method: 'DELETE' }),
  async search(q: string, scope?: SearchScope, limit?: number, signal?: AbortSignal): Promise<SearchResponse> {
    const query = searchQuerySchema.parse({ q, scope, limit })
    const params = new URLSearchParams({ q: query.q, scope: query.scope, limit: String(query.limit) })
    return read(`/api/search?${params}`, searchResponseSchema, { signal })
  },
  drops(query: DropListQuery = {}, signal?: AbortSignal): Promise<DropListResponse> {
    const { after, limit, kind, pinned } = dropListQuerySchema.parse(query)
    const params = new URLSearchParams({ limit: String(limit) })
    if (after !== undefined) params.set('after', String(after))
    if (kind !== undefined) params.set('kind', kind)
    if (pinned !== undefined) params.set('pinned', pinned ? '1' : '0')
    return read(`/api/drops?${params}`, dropListResponseSchema, { signal })
  },
  initDrop: (body: DropInitRequest): Promise<DropInitResponse> =>
    read('/api/drops/init', dropInitResponseSchema, json(dropInitRequestSchema.parse(body))),
  drop: (seq: number, signal?: AbortSignal): Promise<DropWithAsset> =>
    read(`/api/drops/${seq}`, dropWithAssetSchema, { signal }),
  uploadDropFile,
  failDrop: (seq: number): Promise<DropWithAsset> =>
    read(`/api/drops/${seq}/fail`, dropWithAssetSchema, { method: 'POST' }),
  updateDrop: (seq: number, body: UpdateDropRequest): Promise<DropWithAsset> =>
    read(`/api/drops/${seq}`, dropWithAssetSchema, json(updateDropRequestSchema.parse(body), 'PATCH')),
  deleteDrop: (seq: number) => request(`/api/drops/${seq}`, { method: 'DELETE' }),
  settings: (signal?: AbortSignal): Promise<AppSettings> => read('/api/settings', appSettingsSchema, { signal }),
  updateSettings: (body: UpdateAppSettingsRequest): Promise<AppSettings> =>
    read('/api/settings', appSettingsSchema, json(updateAppSettingsRequestSchema.parse(body), 'PATCH')),
  backupStatus: (signal?: AbortSignal): Promise<BackupStatus> => read('/api/backup/status', backupStatusSchema, { signal }),
  runBackup: (): Promise<BackupItem> => read('/api/backup/run', backupItemSchema, { method: 'POST' }),
  backupDownloadUrl: () => '/api/backup/download',
  assetContentUrl,
}
