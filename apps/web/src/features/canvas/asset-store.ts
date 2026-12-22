import type { TLAssetStore } from 'tldraw'
import { api } from '../../api'
import { maxAssetSize } from '../../lib/files'
import { sha256 } from '../../lib/hash'

export { maxAssetSize }

export async function findOrUploadAsset(file: File, signal?: AbortSignal, onProgress?: (percent: number) => void) {
  if (file.size > maxAssetSize) throw new Error('文件大小不能超过 20 MB。')
  signal?.throwIfAborted()
  const hash = await sha256(file)
  signal?.throwIfAborted()
  const existing = hash ? await api.assetByHash(hash, signal) : null
  if (existing) return existing
  return onProgress ? api.uploadAsset(file, signal, onProgress) : api.uploadAsset(file, signal)
}

export function createEdgelessAssetStore(): TLAssetStore {
  return {
    async upload(_asset, file, signal) {
      const record = await findOrUploadAsset(file, signal)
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
