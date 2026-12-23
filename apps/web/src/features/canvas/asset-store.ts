import type { TLAssetStore } from 'tldraw'
import { api } from '../../api'
import { maxAssetSize } from '../../lib/files'
import { sha256 } from '../../lib/hash'

export { maxAssetSize }

const maxConcurrentUploads = 2
let activeUploadCount = 0
const uploadWaiters: Array<() => void> = []

function withUploadSlot<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const run = async () => {
    try {
      signal?.throwIfAborted()
      return await task()
    } finally {
      activeUploadCount--
      uploadWaiters.shift()?.()
    }
  }
  if (activeUploadCount < maxConcurrentUploads) {
    activeUploadCount++
    return run()
  }
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) {
        uploadWaiters.shift()?.()
        reject(signal.reason)
        return
      }
      activeUploadCount++
      void run().then(resolve, reject)
    }
    const onAbort = () => {
      const idx = uploadWaiters.indexOf(start)
      if (idx !== -1) uploadWaiters.splice(idx, 1)
      reject(signal!.reason)
    }
    uploadWaiters.push(start)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function findOrUploadAsset(file: File, signal?: AbortSignal, onProgress?: (percent: number) => void) {
  if (file.size > maxAssetSize) throw new Error('文件大小不能超过 20 MB。')
  signal?.throwIfAborted()
  const hash = await sha256(file)
  signal?.throwIfAborted()
  const existing = hash ? await api.assetByHash(hash, signal) : null
  if (existing) return existing
  // Match the server's concurrent upload admission limit so multi-file drops never 503.
  return withUploadSlot(
    () => (onProgress ? api.uploadAsset(file, signal, onProgress) : api.uploadAsset(file, signal)),
    signal,
  )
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
