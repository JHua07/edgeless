import type { TLAssetStore } from 'tldraw'
import { api } from '../../api'
import { sha256 } from '../../lib/hash'

export const maxAssetSize = 20 * 1024 * 1024

export function createEdgelessAssetStore(): TLAssetStore {
  return {
    async upload(_asset, file, signal) {
      if (file.size > maxAssetSize) throw new Error('文件大小不能超过 20 MB。')
      signal?.throwIfAborted()
      const hash = await sha256(file)
      signal?.throwIfAborted()
      const existing = hash ? await api.assetByHash(hash, signal) : null
      const record = existing ?? await api.uploadAsset(file, signal)
      return {
        src: api.assetContentUrl(record.id, 'preview'),
        meta: { edgelessAssetId: record.id },
      }
    },
    resolve(asset, ctx) {
      const id = asset.meta.edgelessAssetId
      return typeof id === 'string'
        ? api.assetContentUrl(id, ctx?.shouldResolveToOriginal ? 'raw' : 'preview')
        : asset.props.src
    },
  }
}
