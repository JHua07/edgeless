import type { Asset, DropInitRequest, DropWithAsset } from '@edgeless/shared'
import { api } from '../../api'
import { describeDevice } from '../../device'

type NewDrop = Omit<DropInitRequest, 'clientId' | 'deviceLabel'>

export function initDeviceDrop(body: NewDrop) {
  return api.initDrop({ ...body, clientId: crypto.randomUUID(), deviceLabel: describeDevice(navigator.userAgent) })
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

export type InsertCanvasDrop = (drop: DropWithAsset) => void
