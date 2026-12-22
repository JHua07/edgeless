import type { Notebook, NotebookSnapshot, UnfurlResponse } from '@edgeless/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './api'

afterEach(() => vi.unstubAllGlobals())

it('读取、保存和恢复笔记本快照，保留版本 ID 及回滚前备份', async () => {
  const notebook: Notebook = {
    id: 'notebook/id', title: '笔记本', folderId: null, tags: [], updatedAt: 20,
    deletedAt: null, thumbAssetId: null, pinned: false, restoreGeneration: 0,
    canvasBackground: 'plain', viewport: null,
  }
  const snapshot: NotebookSnapshot = { id: 42, notebookId: notebook.id, reason: 'manual:草稿', createdAt: 20 }
  const restored = { notebook: { ...notebook, restoreGeneration: 1 },
    preRestoreSnapshot: { ...snapshot, id: 43, reason: 'pre-restore' } }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([snapshot]))
    .mockResolvedValueOnce(Response.json(snapshot, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, reason: 'manual' }, { status: 201 }))
    .mockResolvedValueOnce(Response.json(restored))
  vi.stubGlobal('fetch', fetch)
  const { signal } = new AbortController()
  const path = '/api/notebooks/notebook%2Fid/snapshots'

  await expect(api.snapshots(notebook.id, signal)).resolves.toEqual([snapshot])
  await expect(api.createSnapshot(notebook.id, { label: ' 草稿 ' })).resolves.toEqual(snapshot)
  await expect(api.createSnapshot(notebook.id)).resolves.toMatchObject({ reason: 'manual' })
  await expect(api.restoreSnapshot(notebook.id, snapshot.id)).resolves.toEqual(restored)
  expect(fetch).toHaveBeenNthCalledWith(1, path, expect.objectContaining({ signal, credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(2, path, expect.objectContaining({ method: 'POST', body: '{"label":"草稿"}' }))
  expect(fetch).toHaveBeenNthCalledWith(3, path, expect.objectContaining({ method: 'POST', body: '{}' }))
  expect(fetch).toHaveBeenNthCalledWith(4, `${path}/42/restore`, expect.objectContaining({ method: 'POST' }))
})

it('提交链接并保留预览回退和受限链接的错误码', async () => {
  const url = 'https://site.invalid/article'
  const fallback: UnfurlResponse = { status: 'fallback', url, title: url, siteName: '', description: '', imageAssetId: null, faviconUrl: '' }
  const ready = { ...fallback, status: 'ready', title: '标题', imageAssetId: 'cover' }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(ready))
    .mockResolvedValueOnce(Response.json(fallback))
    .mockResolvedValueOnce(Response.json({ error: { code: 'SSRF_BLOCKED', message: 'Blocked' } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'INVALID_URL', message: 'Invalid' } }, { status: 400 }))
  vi.stubGlobal('fetch', fetch)
  const { signal } = new AbortController()

  await expect(api.unfurl(` ${url} `, signal)).resolves.toEqual(ready)
  await expect(api.unfurl(url)).resolves.toEqual(fallback)
  await expect(api.unfurl(url)).rejects.toMatchObject({ status: 400, error: { code: 'SSRF_BLOCKED' } })
  await expect(api.unfurl('invalid')).rejects.toMatchObject({ status: 400, error: { code: 'INVALID_URL' } })
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/unfurl', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ url }), signal, credentials: 'same-origin',
  }))
})
