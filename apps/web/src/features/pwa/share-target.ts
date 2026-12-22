import { findOrUploadAsset } from '../canvas/asset-store'
import { initDeviceDrop } from '../drops/drop-actions'
import { isAndroidNativeBridgeAvailable, nativeChunkSize, requestAndroid } from '../../lib/android-native'
import { maxAssetSize } from '../../lib/files'

export type ShareItem = { clientId: string } & ({ kind: 'text'; text: string } | { kind: 'file'; file: File })
type StoredShare = { id: string; createdAt: number; items: ShareItem[]; rejectedFiles: string[]; skippedFiles: number }
export type PendingShare = StoredShare & { key: IDBValidKey }
type LegacyShare = { title: string; text: string; url: string; files: File[] }
type NativeShareFile = { id: string; name: string; mime: string; size: number }
type NativeSharePayload = { id: string; text?: string; files: NativeShareFile[]; rejectedFiles?: string[]; skippedFiles?: number }
type NativeShareChunk = {
  chunkBase64: string
  offset: number
  readLength: number
  totalSize: number
  eof: boolean
}
const shareDatabase = 'edgeless-share-target'
const pendingShares = 'pending'
let ingestion: Promise<number> | undefined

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
      const record: StoredShare | LegacyShare | true = cursor.value
      if (record === true) {
        cursor.continue()
        return
      }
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

// Keep the receipt when the user removes an inbox entry, in case Android did
// not receive the acknowledgment or another tab already listed the share.
const receiptKey = (id: string) => ['native-receipt', id]

function hasNativeReceipt(id: string) {
  return withShareStore<boolean>('readonly', (store, result) => {
    const request = store.get(receiptKey(id))
    request.onsuccess = () => result(request.result === true)
  })
}

function storeNativeShare(share: StoredShare) {
  return withShareStore<boolean>('readwrite', (store, result) => {
    const key = receiptKey(share.id)
    const request = store.get(key)
    request.onsuccess = () => {
      if (request.result === true) {
        result(false)
        return
      }
      const visible = Boolean(share.items.length || share.rejectedFiles.length || share.skippedFiles)
      if (visible) store.add(share)
      store.add(true, key)
      result(visible)
    }
  })
}

function safeSharedName(value: unknown) {
  return typeof value === 'string'
    ? Array.from((value.split(/[/\\]/).pop() ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim())
      .slice(0, 200).join('').replace(/[. ]+$/, '')
    : ''
}

async function readNativeFile(meta: NativeShareFile, index: number) {
  const parts: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  do {
    const chunk = await requestAndroid<NativeShareChunk>('readShareChunk', {
      fileId: meta.id, offset, length: nativeChunkSize,
    })
    const expected = Math.min(nativeChunkSize, meta.size - offset)
    const end = offset + expected
    if (chunk?.offset !== offset || chunk.totalSize !== meta.size || chunk.readLength !== expected
      || chunk.eof !== (end === meta.size) || typeof chunk.chunkBase64 !== 'string'
      || chunk.chunkBase64.length !== 4 * Math.ceil(expected / 3)) {
      throw new Error('分享文件的分块数据不完整。')
    }
    const bytes = decodeBase64(chunk.chunkBase64)
    if (bytes.length !== expected) throw new Error('分享文件的分块数据无效。')
    parts.push(bytes)
    offset = end
  } while (offset < meta.size)
  return new File(parts, safeSharedName(meta.name) || `shared-${index + 1}`, {
    type: typeof meta.mime === 'string' && meta.mime ? meta.mime : 'application/octet-stream',
  })
}

async function importNativeShare(entry: NativeSharePayload) {
  const { id } = entry
  if (await hasNativeReceipt(id)) return false
  const items: ShareItem[] = []
  if (typeof entry.text === 'string' && entry.text.trim()) {
    items.push({ kind: 'text', text: entry.text.trim(), clientId: `${id}:text` })
  }
  if (!Array.isArray(entry.files) || entry.files.length > 10 || entry.files.some(meta =>
    !meta || typeof meta.id !== 'string' || !meta.id || !Number.isSafeInteger(meta.size) || meta.size < 0 || meta.size > maxAssetSize)
    || entry.files.reduce((sum, meta) => sum + meta.size, 0) > 50 * 1024 * 1024) {
    throw new Error('分享文件信息无效。')
  }
  try {
    for (const [index, meta] of entry.files.entries()) {
      const file = await readNativeFile(meta, index)
      items.push({ kind: 'file', file, clientId: `${id}:file:${index}` })
    }
  } catch (error) {
    if (await hasNativeReceipt(id)) return false
    throw error
  }
  const rejectedFiles = Array.isArray(entry.rejectedFiles) ? entry.rejectedFiles.map(safeSharedName).filter(Boolean) : []
  const skippedFiles = Number.isSafeInteger(entry.skippedFiles) ? Math.max(0, entry.skippedFiles!) : 0
  return storeNativeShare({ id, createdAt: Date.now(), items, rejectedFiles, skippedFiles })
}

async function ingestShares() {
  const response = await requestAndroid<{ shares: NativeSharePayload[] }>('listPendingShares')
  if (!Array.isArray(response?.shares)) throw new Error('分享列表无效。')
  let added = 0
  let failure: unknown
  for (const entry of response.shares) {
    try {
      if (typeof entry?.id !== 'string' || !entry.id || entry.id.length > 128) throw new Error('分享编号无效。')
      if (await importNativeShare(entry)) added++
      await requestAndroid('ackShare', { shareId: entry.id })
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
  return added
}

export function ingestNativeAndroidShares() {
  if (!isAndroidNativeBridgeAvailable()) return Promise.resolve(0)
  const turn = (ingestion ?? Promise.resolve()).then(ingestShares, ingestShares).finally(() => {
    if (ingestion === turn) ingestion = undefined
  })
  ingestion = turn
  return turn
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
