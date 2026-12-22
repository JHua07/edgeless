import type { AppSettings, Asset, AssetListResponse, BackupStatus, DropWithAsset } from '@edgeless/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { api, onUnauthorized, publicAssetUrl } from './api'

const asset: Asset = {
  id: 'asset/id', sha256: 'a'.repeat(64), originalName: 'picture.png', mime: 'image/png', size: 20,
  width: 10, height: 20, storageKey: 'original', previewKey: 'preview', thumbKey: 'thumb',
  visibility: 'public', publicSlug: 'link-slug', createdAt: 10,
}
const drop: DropWithAsset = {
  seq: 2, clientId: 'client-id', kind: 'image', status: 'ready', textContent: null, assetId: asset.id,
  deviceLabel: '浏览器', pinned: true, createdAt: 10, deletedAt: null,
  asset, fileName: asset.originalName, fileSize: asset.size,
}

afterEach(() => vi.unstubAllGlobals())

it('按序号和类型读取中转站，初始化去重文件并处理置顶、失败和删除', async () => {
  const list = { items: [drop], latestSeq: 2 }
  const initialized = { drop, deduplicated: true, uploadToken: null }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(list))
    .mockResolvedValueOnce(Response.json(initialized, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ ...drop, pinned: false }))
    .mockResolvedValueOnce(Response.json({ ...drop, status: 'failed' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)

  const body = {
    clientId: drop.clientId, kind: 'image' as const, fileName: asset.originalName,
    size: asset.size, sha256: asset.sha256, deviceLabel: '浏览器',
  }
  await expect(api.drops({ after: 0, limit: 50, kind: 'image', pinned: true })).resolves.toEqual(list)
  await expect(api.initDrop(body)).resolves.toEqual(initialized)
  await expect(api.updateDrop(2, { pinned: false })).resolves.toMatchObject({ pinned: false })
  await expect(api.failDrop(2)).resolves.toMatchObject({ status: 'failed' })
  await expect(api.deleteDrop(2)).resolves.toMatchObject({ status: 204 })
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/drops?limit=50&after=0&kind=image&pinned=1',
    expect.objectContaining({ credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/drops/init', expect.objectContaining({
    method: 'POST', body: JSON.stringify(body),
  }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/drops/2', expect.objectContaining({ method: 'PATCH' }))
  expect(fetch).toHaveBeenNthCalledWith(4, '/api/drops/2/fail', expect.objectContaining({ method: 'POST' }))
  expect(fetch).toHaveBeenNthCalledWith(5, '/api/drops/2', expect.objectContaining({ method: 'DELETE' }))
})

it('读取图库统计和外链域名，更新资产并保留 409 引用数量', async () => {
  const list: AssetListResponse = {
    items: [asset], stats: { totalCount: 1, publicCount: 1, privateCount: 0, totalBytes: 20 },
    publicImageOrigin: 'https://images.invalid',
  }
  const error = { code: 'ASSET_IN_USE', message: 'Asset is still referenced', details: { refCount: 2 } }
  const patch = { visibility: 'private' as const, originalName: 'renamed.png', rotateSlug: true }
  const updated = { ...asset, ...patch, publicSlug: 'rotated' }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(list))
    .mockResolvedValueOnce(Response.json(updated))
    .mockResolvedValueOnce(Response.json({ error }, { status: 409 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)

  await expect(api.assets({ visibility: 'public', kind: 'image', offset: 50 })).resolves.toEqual(list)
  await expect(api.updateAsset(asset.id, patch)).resolves.toMatchObject({
    visibility: 'private', originalName: 'renamed.png', publicSlug: 'rotated',
  })
  await expect(api.deleteAsset(asset.id)).rejects.toMatchObject({ status: 409, error })
  await expect(api.deleteAsset(asset.id, true)).resolves.toMatchObject({ status: 204 })
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/assets?limit=50&offset=50&visibility=public&kind=image',
    expect.objectContaining({ cache: 'no-store' }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/assets/asset%2Fid', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify(patch),
  }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/assets/asset%2Fid', expect.objectContaining({ method: 'DELETE' }))
  expect(fetch).toHaveBeenNthCalledWith(4, '/api/assets/asset%2Fid?force=1', expect.objectContaining({ method: 'DELETE' }))
})

it('读取和更新保留策略，并读取、创建和下载备份', async () => {
  const settings: AppSettings = {
    dropMaxCount: 50, dropMaxDays: 7, refererWhitelist: { allowEmpty: true, domains: ['docs.invalid'] },
  }
  const patch = { dropMaxDays: 14 }
  const backupItem = { name: 'snapshot.sqlite', createdAt: 10, size: 400 }
  const backupStatus: BackupStatus = {
    dbBytes: 400, assetBytes: 20, assetCount: 1, lastBackupAt: 10, lastGcAt: null, backups: [backupItem],
  }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(settings))
    .mockResolvedValueOnce(Response.json({ ...settings, ...patch }))
    .mockResolvedValueOnce(Response.json(backupStatus))
    .mockResolvedValueOnce(Response.json(backupItem, { status: 201 }))
  vi.stubGlobal('fetch', fetch)

  await expect(api.settings()).resolves.toEqual(settings)
  await expect(api.updateSettings(patch)).resolves.toEqual({ ...settings, ...patch })
  await expect(api.backupStatus()).resolves.toEqual(backupStatus)
  await expect(api.runBackup()).resolves.toEqual(backupItem)
  expect(api.backupDownloadUrl()).toBe('/api/backup/download')
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/settings', expect.objectContaining({ credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/settings', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(patch) }))
  expect(fetch).toHaveBeenNthCalledWith(3, '/api/backup/status', expect.objectContaining({ credentials: 'same-origin' }))
  expect(fetch).toHaveBeenNthCalledWith(4, '/api/backup/run', expect.objectContaining({ method: 'POST' }))
})

it('使用独立图床域名并匹配预览、原图和缩略图的查询参数', () => {
  const origin = 'https://images.invalid'
  expect(publicAssetUrl(asset, origin)).toBe('https://images.invalid/i/link-slug.webp')
  expect(publicAssetUrl(asset, origin, 'raw')).toBe('https://images.invalid/i/link-slug.webp?raw=1')
  expect(publicAssetUrl(asset, origin, 'thumb')).toBe('https://images.invalid/i/link-slug.webp?variant=thumb')
})

it.each(['GIF', 'svg'])('未配置独立域名时，原样使用 %s 扩展名', ext => {
  vi.stubGlobal('window', { location: { origin: 'https://workspace.invalid' } })
  const original = { ...asset, originalName: `picture.${ext}`, mime: `image/${ext.toLowerCase()}`, previewKey: null }
  expect(publicAssetUrl(original, null)).toBe(`https://workspace.invalid/i/link-slug.${ext}`)
  expect(publicAssetUrl(original, null, 'raw')).toBe(`https://workspace.invalid/i/link-slug.${ext}?raw=1`)
})

it('省略不安全扩展名，私有资产无公开链接', () => {
  const origin = 'https://images.invalid'
  expect(publicAssetUrl({ ...asset, previewKey: null, originalName: 'picture.多' }, origin))
    .toBe('https://images.invalid/i/link-slug')
  expect(publicAssetUrl({ ...asset, previewKey: null, originalName: '.svg' }, origin))
    .toBe('https://images.invalid/i/link-slug')
  expect(publicAssetUrl({ ...asset, visibility: 'private' }, origin)).toBeNull()
})

class FakeXhr {
  static latest: FakeXhr
  open = vi.fn()
  send = vi.fn()
  abort = vi.fn(() => this.onabort?.())
  upload: { onprogress?: (event: Partial<ProgressEvent>) => void } = {}
  status = 200
  response: unknown = drop
  withCredentials = false
  onload?: () => void
  onloadend?: () => void
  onabort?: () => void

  constructor() { FakeXhr.latest = this }
}

it('用带会话的 XHR 上传 FormData 并报告字节进度', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const file = new File(['bytes'], asset.originalName)
  const progress = vi.fn()
  const result = api.uploadDropFile('one/two', file, progress)
  const xhr = FakeXhr.latest
  expect(xhr.open).toHaveBeenCalledWith('PUT', '/api/drops/upload/one%2Ftwo')
  expect(xhr.withCredentials).toBe(true)
  expect(xhr.send.mock.calls[0]![0].get('file')).toBe(file)
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 })
  xhr.onload?.()
  xhr.onloadend?.()
  await expect(result).resolves.toEqual(drop)
  expect(progress.mock.calls).toEqual([[0], [25], [100]])
})

it('XHR 401 触发退出通知，AbortSignal 取消 XHR', async () => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  const listener = vi.fn()
  const unsubscribe = onUnauthorized(listener)
  const file = new File(['bytes'], asset.originalName)
  try {
    const upload = api.uploadDropFile('token', file)
    FakeXhr.latest.status = 401
    FakeXhr.latest.onload?.()
    await expect(upload).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledOnce()

    const controller = new AbortController()
    const cancelled = api.uploadDropFile('token', file, undefined, controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(FakeXhr.latest.abort).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledOnce()
  } finally { unsubscribe() }
})
