import { findOrUploadAsset } from '../canvas/asset-store'
import { initDeviceDrop } from '../drops/drop-actions'

export type ShareItem = { clientId: string } & ({ kind: 'text'; text: string } | { kind: 'file'; file: File })
type StoredShare = { id: string; createdAt: number; items: ShareItem[]; rejectedFiles: string[]; skippedFiles: number }
export type PendingShare = StoredShare & { key: IDBValidKey }
type LegacyShare = { title: string; text: string; url: string; files: File[] }
type NativeShareFile = { id: string; name: string; mime: string; size: number }
type NativeSharePayload = { id: string; text?: string; files?: NativeShareFile[]; rejectedFiles?: string[]; skippedFiles?: number }
export type EdgelessAndroidBridge = {
  consumePendingShares?: () => string
  readSharedFileBase64?: (fileId: string) => string
  discardSharedFile?: (fileId: string) => void
  saveBase64File?: (fileName: string, mimeType: string, base64Data: string) => boolean
}
declare global {
  interface Window {
    EdgelessAndroid?: EdgelessAndroidBridge
  }
}
const shareDatabase = 'edgeless-share-target'
const pendingShares = 'pending'

export function registerShareTarget() {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(error => console.warn('无法注册 Edgeless Service Worker', error))
  }
}

async function withShareStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, result: (value: T) => void) => void) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(shareDatabase, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(pendingShares, { autoIncrement: true })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(pendingShares, mode)
      let result: T
      transaction.onabort = () => reject(transaction.error)
      transaction.oncomplete = () => resolve(result)
      run(transaction.objectStore(pendingShares), value => { result = value })
    })
  } finally {
    database.close()
  }
}

export function loadPendingShares() {
  return withShareStore<PendingShare[]>('readwrite', (store, result) => {
    const shares: PendingShare[] = []
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        result(shares.sort((a, b) => a.createdAt - b.createdAt))
        return
      }
      const record: StoredShare | LegacyShare = cursor.value
      if ('items' in record) shares.push({ key: cursor.primaryKey, ...record })
      else {
        // Existing shares used numeric keys and had no delivery IDs.
        const id = crypto.randomUUID()
        const text = [record.title, record.text, record.url].filter(Boolean).join('\n')
        const items: ShareItem[] = record.files.map((file, index) => ({ kind: 'file', file, clientId: id + ':file:' + index }))
        if (text.trim()) items.unshift({ kind: 'text', text, clientId: id + ':text' })
        const share = { id, createdAt: Date.now(), items, rejectedFiles: [], skippedFiles: 0 }
        cursor.update(share)
        shares.push({ key: cursor.primaryKey, ...share })
      }
      cursor.continue()
    }
  })
}

export function discardShare(share: PendingShare) {
  return withShareStore<void>('readwrite', store => { store.delete(share.key) })
}

export function isShareItemPending(share: PendingShare, clientId: string) {
  return withShareStore<boolean>('readonly', (store, result) => {
    const request = store.get(share.key)
    request.onsuccess = () => {
      const current: StoredShare | undefined = request.result
      result(current?.items.some(item => item.clientId === clientId) ?? false)
    }
  })
}

export function removeShareItem(share: PendingShare, clientId: string) {
  return withShareStore<void>('readwrite', store => {
    const request = store.get(share.key)
    request.onsuccess = () => {
      const current: StoredShare | undefined = request.result
      if (!current) return
      const items = current.items.filter(item => item.clientId !== clientId)
      if (items.length) store.put({ ...current, items }, share.key)
      else store.delete(share.key)
    }
  })
}

export function hasPendingShare() {
  return new URL(window.location.href).searchParams.get('shared') === '1'
}

function decodeBase64(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function ingestNativeAndroidShares() {
  const bridge = window.EdgelessAndroid
  if (!bridge?.consumePendingShares) return 0
  const raw = bridge.consumePendingShares()
  if (!raw) return 0
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 0
  }
  if (!Array.isArray(parsed) || !parsed.length) return 0

  let added = 0
  for (const entry of parsed as NativeSharePayload[]) {
    const id = typeof entry?.id === 'string' && entry.id ? entry.id : crypto.randomUUID()
    const items: ShareItem[] = []
    if (typeof entry?.text === 'string' && entry.text.trim()) {
      items.push({ kind: 'text', text: entry.text.trim(), clientId: `${id}:text` })
    }
    const rejectedFiles = Array.isArray(entry?.rejectedFiles) ? entry.rejectedFiles.filter(name => typeof name === 'string') : []
    const skippedFiles = typeof entry?.skippedFiles === 'number' && entry.skippedFiles > 0 ? entry.skippedFiles : 0
    if (Array.isArray(entry?.files) && bridge.readSharedFileBase64) {
      entry.files.forEach((meta, index) => {
        const base64 = bridge.readSharedFileBase64?.(meta.id)
        if (!base64) return
        const file = new File([decodeBase64(base64)], meta.name || `shared-${index + 1}`, {
          type: meta.mime || 'application/octet-stream',
        })
        items.push({ kind: 'file', file, clientId: `${id}:file:${index}` })
      })
    }
    if (!items.length && !rejectedFiles.length && !skippedFiles) continue
    const stored: StoredShare = { id, createdAt: Date.now(), items, rejectedFiles, skippedFiles }
    await withShareStore<void>('readwrite', store => { store.add(stored) })
    added++
  }
  return added
}

export function clearPendingShareMarker() {
  const url = new URL(window.location.href)
  if (url.searchParams.get('shared') !== '1') return
  url.searchParams.delete('shared')
  window.history.replaceState(window.history.state, '', url)
}

export async function sendShareItem(item: ShareItem, signal: AbortSignal) {
  signal.throwIfAborted()
  const { drop } = item.kind === 'text'
    ? await initDeviceDrop({ kind: 'text', textContent: item.text }, item.clientId)
    : await sendShareFile(item.file, item.clientId, signal)
  if (drop.status !== 'ready' || (item.kind === 'file' && !drop.asset)) throw new Error('分享内容尚未送达。')
  return drop
}

async function sendShareFile(file: File, clientId: string, signal: AbortSignal) {
  // Store the asset first so retries never depend on a single-use upload ticket.
  const asset = await findOrUploadAsset(file, signal)
  signal.throwIfAborted()
  return initDeviceDrop({
    kind: asset.mime.startsWith('image/') ? 'image' : 'file',
    fileName: file.name, size: asset.size, sha256: asset.sha256,
  }, clientId)
}
