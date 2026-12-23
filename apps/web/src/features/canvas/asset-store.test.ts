import type { TLAsset, TLAssetContext } from 'tldraw'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../../api'
import { createEdgelessAssetStore, findOrUploadAsset, maxAssetSize } from './asset-store'

const record = {
  id: 'stored-image', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  originalName: 'image.png', mime: 'image/png', size: 3, width: 1, height: 1,
  storageKey: 'raw', previewKey: 'preview', thumbKey: 'thumb',
  visibility: 'private', publicSlug: null, createdAt: 1,
} as const
const asset: TLAsset = {
  id: 'asset:test' as TLAsset['id'], typeName: 'asset', type: 'image',
  props: { name: 'image', src: '/old-image.png', w: 1, h: 1, mimeType: 'image/png', isAnimated: false },
  meta: {},
}
const file = new File(['abc'], 'image.png', { type: 'image/png' })
const expected = {
  src: '/api/assets/stored-image/content?variant=preview',
  meta: { edgelessAssetId: 'stored-image' },
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('使用小写 SHA-256 命中已有资产并跳过上传', async () => {
  const lookup = vi.spyOn(api, 'assetByHash').mockResolvedValue(record)
  const upload = vi.spyOn(api, 'uploadAsset')
  await expect(createEdgelessAssetStore().upload(asset, file)).resolves.toEqual(expected)
  expect(lookup).toHaveBeenCalledWith(record.sha256, undefined)
  expect(upload).not.toHaveBeenCalled()
})

it('哈希未命中时上传并保存资产引用', async () => {
  vi.spyOn(api, 'assetByHash').mockResolvedValue(null)
  const upload = vi.spyOn(api, 'uploadAsset').mockResolvedValue({ ...record, deduplicated: false })
  await expect(createEdgelessAssetStore().upload(asset, file)).resolves.toEqual(expected)
  expect(upload).toHaveBeenCalledWith(file, undefined)
})

it('Web Crypto 不可用时仍可直接上传', async () => {
  vi.stubGlobal('crypto', {})
  const lookup = vi.spyOn(api, 'assetByHash')
  const upload = vi.spyOn(api, 'uploadAsset').mockResolvedValue({ ...record, deduplicated: true })
  await expect(createEdgelessAssetStore().upload(asset, file)).resolves.toEqual(expected)
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).toHaveBeenCalledWith(file, undefined)
})

it('拒绝大于 20 MB 的文件并跳过网络请求', async () => {
  const oversized = new File([], 'large.png')
  Object.defineProperty(oversized, 'size', { value: maxAssetSize + 1 })
  const lookup = vi.spyOn(api, 'assetByHash')
  const upload = vi.spyOn(api, 'uploadAsset')
  await expect(createEdgelessAssetStore().upload(asset, oversized)).rejects.toThrow('文件大小不能超过 20 MB。')
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('优先使用元数据中的资产标识，兼容旧资产的 src', () => {
  const store = createEdgelessAssetStore()
  const context: TLAssetContext = {
    steppedScreenScale: 1, screenScale: 1, dpr: 1, networkEffectiveType: null, shouldResolveToOriginal: false,
  }
  expect(store.resolve?.({ ...asset, meta: expected.meta }, context)).toBe(expected.src)
  expect(store.resolve?.({ ...asset, meta: expected.meta }, { ...context, shouldResolveToOriginal: true }))
    .toBe('/api/assets/stored-image/content?variant=raw')
  expect(store.resolve?.(asset, context)).toBe(asset.props.src)
})

it('并发上传队列最多同时执行 2 个上传并支持排队期间取消', async () => {
  vi.spyOn(api, 'assetByHash').mockResolvedValue(null)
  let inFlight = 0
  let peak = 0
  const resolvers: Array<() => void> = []
  vi.spyOn(api, 'uploadAsset').mockImplementation(async () => {
    inFlight++
    peak = Math.max(peak, inFlight)
    await new Promise<void>(resolve => { resolvers.push(resolve) })
    inFlight--
    return { ...record, deduplicated: false }
  })

  const cancelled = new AbortController()
  const p1 = findOrUploadAsset(new File(['1'], 'a.txt'))
  const p2 = findOrUploadAsset(new File(['2'], 'b.txt'))
  const p3 = findOrUploadAsset(new File(['3'], 'c.txt'), cancelled.signal)
  const p4 = findOrUploadAsset(new File(['4'], 'd.txt'))

  await vi.waitFor(() => expect(resolvers).toHaveLength(2))
  expect(peak).toBe(2)

  cancelled.abort(new DOMException('aborted', 'AbortError'))
  await expect(p3).rejects.toThrow()

  resolvers.shift()!()
  await vi.waitFor(() => expect(resolvers).toHaveLength(2))
  expect(peak).toBe(2)

  resolvers.shift()!()
  resolvers.shift()!()
  await Promise.all([p1, p2, p4])
  expect(peak).toBe(2)
})
