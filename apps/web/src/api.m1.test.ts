import type { Asset, Folder, Notebook } from '@edgeless/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { api, onUnauthorized } from './api'

const folder: Folder = { id: 'folder-id', name: '研究', sortOrder: 2, createdAt: 1000 }
const notebook: Notebook = {
  id: 'note-id', title: '笔记', folderId: folder.id, tags: ['日记 & 工作'],
  pinned: false, thumbAssetId: null, restoreGeneration: 0, updatedAt: 1000, deletedAt: null,
  canvasBackground: 'plain', viewport: null,
}
const asset: Asset = {
  id: 'asset-id', sha256: 'a'.repeat(64), originalName: 'demo.png',
  mime: 'image/png', size: 3, width: 1, height: 1, storageKey: 'original',
  previewKey: 'preview', thumbKey: null, visibility: 'private', publicSlug: null, createdAt: 1000,
}

afterEach(() => vi.unstubAllGlobals())

it('读取、新建、重命名和删除文件夹', async () => {
  const renamed = { ...folder, name: '归档' }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([folder]))
    .mockResolvedValueOnce(Response.json(folder, { status: 201 }))
    .mockResolvedValueOnce(Response.json(renamed))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)

  await expect(api.folders()).resolves.toEqual([folder])
  await expect(api.createFolder({ name: ' 研究 ', sortOrder: 2 })).resolves.toEqual(folder)
  await expect(api.updateFolder(folder.id, { name: '归档' })).resolves.toEqual(renamed)
  await expect(api.deleteFolder(folder.id)).resolves.toMatchObject({ status: 204 })
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/folders', expect.objectContaining({ credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/folders', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ name: '研究', sortOrder: 2 }),
  }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/folders/folder-id', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ name: '归档' }),
  }))
  expect(fetch).toHaveBeenNthCalledWith(4, '/api/folders/folder-id', expect.objectContaining({ method: 'DELETE' }))
})

it('筛选、读取、新建、更新、回收、恢复和彻底删除笔记本', async () => {
  const updated = { ...notebook, folderId: null, pinned: true }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([notebook]))
    .mockResolvedValueOnce(Response.json(notebook))
    .mockResolvedValueOnce(Response.json(notebook, { status: 201 }))
    .mockResolvedValueOnce(Response.json(updated))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(updated))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)
  const params = { view: 'pinned', folderId: folder.id, tag: '日记 & 工作' } as const
  const changes = { folderId: null, pinned: true, thumbAssetId: null }

  await expect(api.notebooks(params)).resolves.toEqual([notebook])
  await expect(api.notebook(notebook.id)).resolves.toEqual(notebook)
  await expect(api.createNotebook({ folderId: folder.id })).resolves.toEqual(notebook)
  await expect(api.updateNotebook(notebook.id, changes)).resolves.toEqual(updated)
  await expect(api.deleteNotebook(notebook.id)).resolves.toMatchObject({ status: 204 })
  await expect(api.restoreNotebook(notebook.id)).resolves.toEqual(updated)
  await expect(api.deleteNotebook(notebook.id, true)).resolves.toMatchObject({ status: 204 })

  expect(fetch).toHaveBeenNthCalledWith(1,
    `/api/notebooks?${new URLSearchParams(params)}`, expect.objectContaining({ cache: 'no-store' }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/notebooks/note-id', expect.objectContaining({ credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/notebooks', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ folderId: folder.id }),
  }))
  const [path, patch] = fetch.mock.calls[3]!
  expect(path).toBe('/api/notebooks/note-id')
  expect(patch.method).toBe('PATCH')
  expect(JSON.parse(patch.body)).toEqual(changes)
  expect(fetch).toHaveBeenNthCalledWith(5, '/api/notebooks/note-id', expect.objectContaining({ method: 'DELETE' }))
  expect(fetch).toHaveBeenNthCalledWith(6, '/api/notebooks/note-id/restore', expect.objectContaining({ method: 'POST' }))
  expect(fetch).toHaveBeenNthCalledWith(7, '/api/notebooks/note-id?permanent=1', expect.objectContaining({ method: 'DELETE' }))
})

it('离开时立即提交排队的焦点，重新打开时使用正在提交的焦点', async () => {
  const initial = { x: 20, y: 30, z: 1, pageId: 'page:one' }
  const latest = { ...initial, x: 90 }
  let finishFirst!: (response: Response) => void
  let finishFlush!: (response: Response) => void
  const first = new Promise<Response>(resolve => { finishFirst = resolve })
  const flush = new Promise<Response>(resolve => { finishFlush = resolve })
  const fetch = vi.fn()
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(flush)
    .mockResolvedValueOnce(Response.json(notebook))
    .mockResolvedValueOnce(Response.json({ ...notebook, restoreGeneration: 1 }))
  vi.stubGlobal('fetch', fetch)

  const saving = api.updateNotebookViewport(notebook.id, initial, 0, false)
  const queued = api.updateNotebookViewport(notebook.id, latest, 0, false)
  expect(fetch).toHaveBeenCalledTimes(1)
  const flushing = api.updateNotebookViewport(notebook.id, latest, 0, true)
  expect(api.updateNotebookViewport(notebook.id, latest, 0, true)).toBe(flushing)
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/notebooks/note-id', expect.objectContaining({
    method: 'PATCH', credentials: 'same-origin', keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ viewport: latest, expectedGeneration: 0, viewportSeq: 3 }),
  }))
  await expect(api.notebook(notebook.id)).resolves.toMatchObject({ viewport: latest })
  await expect(api.notebook(notebook.id)).resolves.toMatchObject({ restoreGeneration: 1, viewport: null })

  finishFirst(new Response(null, { status: 204 }))
  finishFlush(new Response(null, { status: 204 }))
  await expect(saving).resolves.toBe(true)
  await expect(queued).resolves.toBe(false)
  await expect(flushing).resolves.toBe(true)
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('静默处理后台焦点写入失败，普通笔记本更新仍报告未授权', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockRejectedValueOnce(new TypeError('Network error'))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 })))
  const listener = vi.fn()
  const unsubscribe = onUnauthorized(listener)
  try {
    const viewport = { x: 20, y: 30, z: 1 }
    await expect(api.updateNotebookViewport(notebook.id, viewport, 0, false)).resolves.toBe(false)
    await expect(api.updateNotebookViewport(notebook.id, viewport, 0, true)).rejects.toMatchObject({ status: 401 })
    expect(listener).not.toHaveBeenCalled()
    await expect(api.updateNotebook(notebook.id, { canvasBackground: 'dots' })).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('哈希未命中返回空结果，未授权仍通知会话监听器', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(asset))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', fetch)
  const listener = vi.fn()
  const unsubscribe = onUnauthorized(listener)
  try {
    await expect(api.assetByHash(asset.sha256)).resolves.toEqual(asset)
    await expect(api.assetByHash(asset.sha256)).resolves.toBeNull()
    expect(listener).not.toHaveBeenCalled()
    await expect(api.assetByHash(asset.sha256)).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith(`/api/assets/hash/${asset.sha256}`,
      expect.objectContaining({ credentials: 'same-origin' }))
  } finally {
    unsubscribe()
  }
})

it.each([200, 201])('使用 FormData 上传并解析 HTTP %i 的资产响应', async status => {
  const uploaded = { ...asset, deduplicated: status === 200 }
  const file = new File(['123'], asset.originalName, { type: asset.mime })
  const fetch = vi.fn().mockResolvedValue(Response.json(uploaded, { status }))
  vi.stubGlobal('fetch', fetch)
  await expect(api.uploadAsset(file)).resolves.toEqual(uploaded)
  const [path, init] = fetch.mock.calls[0]!
  expect(path).toBe('/api/assets')
  expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
  expect(init.headers).toBeUndefined()
  expect(init.body).toBeInstanceOf(FormData)
  expect(init.body.get('file')).toBe(file)
  expect(api.assetContentUrl('a/b', 'thumb')).toBe('/api/assets/a%2Fb/content?variant=thumb')
})
