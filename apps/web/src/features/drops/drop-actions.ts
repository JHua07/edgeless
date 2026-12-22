import type { Asset, DropInitRequest, DropWithAsset } from '@edgeless/shared'
import { api } from '../../api'
import { describeDevice } from '../../device'
import { sha256 } from '../../lib/hash'

type NewDrop = Omit<DropInitRequest, 'clientId' | 'deviceLabel'>

export function initDeviceDrop(body: NewDrop, clientId: string = crypto.randomUUID()) {
  return api.initDrop({ ...body, clientId, deviceLabel: describeDevice(navigator.userAgent) })
}

export async function sendExistingAsset(asset: Asset, kind: 'image' | 'file') {
  const { drop, deduplicated, uploadToken } = await initDeviceDrop({
    kind, fileName: asset.originalName, size: asset.size, sha256: asset.sha256,
  })
  if (!deduplicated) {
    if (uploadToken) await api.failDrop(drop.seq)
    throw new Error('资源已不可用')
  }
  return drop
}

export async function sendDropFile(
  file: File, upsert: (drop: DropWithAsset) => void, onProgress?: (seq: number, percent: number) => void,
) {
  let seq: number | undefined
  try {
    const hash = await sha256(file)
    const { drop, deduplicated, uploadToken } = await initDeviceDrop({
      kind: file.type.startsWith('image/') ? 'image' : 'file',
      fileName: file.name, size: file.size, sha256: hash ?? undefined,
    })
    upsert(drop)
    if (!deduplicated && uploadToken) {
      seq = drop.seq
      upsert(await api.uploadDropFile(uploadToken, file, percent => onProgress?.(drop.seq, percent)))
    }
    return true
  } catch {
    if (seq !== undefined) await api.failDrop(seq).then(upsert).catch(() => {})
    return false
  }
}

export type InsertCanvasDrop = (drop: DropWithAsset) => void
