import { afterEach, expect, it, vi } from 'vitest'
import {
  checkAndroidAppUpdate, getAndroidAppInfo, installAndroidAppUpdate, nativeChunkSize,
  requestAndroid, subscribeAndroid, subscribeAndroidBack, subscribeAndroidUpdateProgress,
  syncAndroidSystemInsets,
} from '../../lib/android-native'
import { handleAndroidBack } from '../../shell'
import { discardShare, ingestNativeAndroidShares, loadPendingShares } from '../pwa/share-target'
import { downloadCanvasFile } from './canvas-export'
import { downloadBackup } from '../settings/backup-settings'

type Message = { action: string; reqId: string; [key: string]: unknown }

function native(handlers: Record<string, (request: Message) => unknown> = {}) {
  const requests: Message[] = []
  const emit = (message: object) => bridge.onmessage?.({ data: JSON.stringify(message) })
  const bridge = {
    onmessage: null as null | ((event: { data: string }) => void),
    postMessage: vi.fn((raw: string) => {
      const request = JSON.parse(raw) as Message
      requests.push(request)
      if (!(request.action in handlers)) return
      try {
        const data = handlers[request.action]!(request)
        emit({ reqId: request.reqId, ok: true, data })
      } catch {
        emit({ reqId: request.reqId, ok: false, error: 'Native operation failed' })
      }
    }),
  }
  vi.stubGlobal('window', { edgelessNative: bridge, setTimeout })
  return { bridge, emit, requests, actions: () => requests.map(({ action }) => action) }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('correlates out-of-order native replies and receives push events independently', async () => {
  const { bridge, emit, requests } = native()
  const receive = vi.fn()
  const unsubscribe = subscribeAndroid(receive)
  const first = requestAndroid('first')
  const second = requestAndroid('second')
  bridge.onmessage?.({ data: '{invalid' })
  emit({ event: 'share-ready' })
  emit({ reqId: requests[1]!.reqId, ok: true, data: { value: 2 } })
  emit({ reqId: requests[0]!.reqId, ok: true, data: { value: 1 } })
  await expect(Promise.all([first, second])).resolves.toEqual([{ value: 1 }, { value: 2 }])
  expect(receive).toHaveBeenCalledExactlyOnceWith({ event: 'share-ready' })
  expect(requests[0]!.reqId).not.toBe(requests[1]!.reqId)
  unsubscribe()
  emit({ event: 'share-ready' })
  expect(receive).toHaveBeenCalledTimes(1)
})

it('rejects requests when the bridge is absent, throws, or does not reply', async () => {
  vi.stubGlobal('window', {})
  await expect(requestAndroid('listPendingShares')).rejects.toThrow('不可用')
  const { bridge } = native()
  bridge.postMessage.mockImplementationOnce(() => { throw new Error('transport') })
  await expect(requestAndroid('listPendingShares')).rejects.toThrow('无法向 Android')
  vi.useFakeTimers()
  const result = expect(requestAndroid('listPendingShares')).rejects.toThrow('超时')
  await vi.advanceTimersByTimeAsync(15_000)
  await result
})

it('queues Android backups directly without fetching a blob into WebView', async () => {
  const { actions } = native({ downloadBackup: () => ({}) })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await downloadBackup()
  expect(actions()).toEqual(['downloadBackup'])
  expect(fetch).not.toHaveBeenCalled()
})

it('ignores progress from a timed-out Android install after a new request starts', async () => {
  vi.useFakeTimers()
  const { emit, requests } = native()
  const receive = vi.fn()
  const unsubscribe = subscribeAndroidUpdateProgress(receive)
  const first = expect(installAndroidAppUpdate('https://app.example.test/update.apk')).rejects.toThrow('超时')
  await vi.advanceTimersByTimeAsync(180_000)
  await first
  const second = installAndroidAppUpdate('https://app.example.test/update.apk')
  const progress = { event: 'update-progress', downloadedBytes: 32, totalBytes: -1, percent: -1 }
  emit({ ...progress, reqId: requests[0]!.reqId })
  emit({ ...progress, reqId: requests[1]!.reqId })
  expect(receive).toHaveBeenCalledExactlyOnceWith({ ...progress, reqId: requests[1]!.reqId })
  emit({ reqId: requests[1]!.reqId, ok: true, data: { started: true } })
  await expect(second).resolves.toEqual({ started: true })
  unsubscribe()
})

it('exports files in bounded chunks and waits for native finish', async () => {
  let written = 0
  const { actions, requests } = native({
    beginExport: () => ({ exportId: 'export-1' }),
    writeExportChunk: ({ chunkBase64 }) => ({ written: written += atob(String(chunkBase64)).length }),
    finishExport: () => ({ savedName: '测试笔记.png' }),
  })
  const blob = new Blob(['a'.repeat(nativeChunkSize), 'tail'], { type: 'image/png' })
  await downloadCanvasFile(blob, 'C:\\private\\测试笔记', 'png')
  expect(actions()).toEqual(['beginExport', 'writeExportChunk', 'writeExportChunk', 'finishExport'])
  expect(requests[0]).toMatchObject({ fileName: '测试笔记.png', mimeType: 'image/png', totalSize: blob.size })
  expect(atob(String(requests[1]!.chunkBase64))).toBe('a'.repeat(nativeChunkSize))
  expect(atob(String(requests[2]!.chunkBase64))).toBe('tail')
  expect(requests.slice(1)).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'finishExport', exportId: 'export-1' }),
  ]))
})

it('aborts an incomplete native export and rejects when a later chunk fails', async () => {
  const { actions, requests } = native({
    beginExport: () => ({ exportId: 'partial' }),
    writeExportChunk: vi.fn().mockReturnValueOnce({ written: nativeChunkSize }).mockImplementationOnce(() => { throw Error() }),
    abortExport: () => ({}),
  })
  await expect(downloadCanvasFile(new Blob([new Uint8Array(nativeChunkSize + 1)]), '笔记', 'pdf')).rejects.toThrow('Android')
  expect(actions()).toEqual(['beginExport', 'writeExportChunk', 'writeExportChunk', 'abortExport'])
  expect(requests.at(-1)).toMatchObject({ exportId: 'partial' })
})

// The database double stages writes until oncomplete and can abort after successful add requests.
function shareDatabase() {
  const records = new Map<string, { key: IDBValidKey; value: unknown }>()
  let nextKey = 0
  const state = { commits: 0, failWrite: false }
  const database = {
    close() {},
    transaction(_name: string, mode: string) {
      const staged = new Map(records)
      let outstanding = 0
      let wrote = false
      const tx = {
        error: new DOMException('Test commit failure', 'QuotaExceededError'),
        onabort: () => {},
        oncomplete: () => {},
        objectStore: () => ({
          get: (key: IDBValidKey) => request(() => staged.get(JSON.stringify(key))?.value),
          add: (value: unknown, key: IDBValidKey = ++nextKey) => request(() => {
            wrote = true
            staged.set(JSON.stringify(key), { key, value })
          }),
          delete: (key: IDBValidKey) => request(() => {
            wrote = true
            staged.delete(JSON.stringify(key))
          }),
          openCursor: () => {
            const entries = staged.values()
            const read = (): unknown => {
              const entry = entries.next().value
              return entry ? { value: entry.value, primaryKey: entry.key, continue: () => enqueue(cursor, read) } : null
            }
            const cursor = request(read)
            return cursor
          },
        }),
      }
      type Request = { result: unknown; onsuccess: () => void }
      function enqueue(result: Request, op: () => unknown) {
        outstanding++
        queueMicrotask(() => {
          result.result = op()
          result.onsuccess()
          if (--outstanding !== 0) return
          if (wrote && state.failWrite) {
            tx.onabort()
            return
          }
          if (mode === 'readwrite' && wrote) {
            for (const key of records.keys()) if (!staged.has(key)) records.delete(key)
            staged.forEach((entry, key) => records.set(key, entry))
            state.commits++
          }
          tx.oncomplete()
        })
      }
      function request(op: () => unknown) {
        const result: Request = { result: undefined, onsuccess: () => {} }
        enqueue(result, op)
        return result
      }
      return tx
    },
  }
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = { result: database, onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  })
  return state
}

function nativeShare() {
  const size = nativeChunkSize + 3
  const ackCommits: number[] = []
  const db = shareDatabase()
  const transport = native({
    listPendingShares: () => ({ shares: [{
      id: 'share-1', text: '笔记', files: [{ id: 'file-1', name: 'C:\\private\\notes.txt', mime: 'text/plain', size }],
    }] }),
    readShareChunk: ({ offset, length }) => {
      const readLength = Math.min(Number(length), size - Number(offset))
      return { chunkBase64: btoa('x'.repeat(readLength)), offset, readLength, totalSize: size, eof: offset !== 0 }
    },
    ackShare: () => { ackCommits.push(db.commits); return {} },
  })
  return { ...transport, db, ackCommits, size }
}

it('commits a chunked share before acknowledging and deduplicates redelivery after dismissal', async () => {
  const { actions, requests, ackCommits, size } = nativeShare()
  await expect(ingestNativeAndroidShares()).resolves.toBe(1)
  expect(actions()).toEqual(['listPendingShares', 'readShareChunk', 'readShareChunk', 'ackShare'])
  expect(requests[2]).toMatchObject({ fileId: 'file-1', offset: nativeChunkSize, length: nativeChunkSize })
  expect(requests[3]).toMatchObject({ shareId: 'share-1' })
  expect(ackCommits).toEqual([1])
  await expect(ingestNativeAndroidShares()).resolves.toBe(0)
  const pending = await loadPendingShares()
  expect(pending).toHaveLength(1)
  const file = pending[0]!.items[1]
  if (file?.kind !== 'file') throw new Error('Missing attachment')
  expect(file.file.name).toBe('notes.txt')
  expect(file.file.size).toBe(size)
  expect(await file.file.text()).toBe('x'.repeat(size))
  await discardShare(pending[0]!)
  await expect(ingestNativeAndroidShares()).resolves.toBe(0)
  await expect(loadPendingShares()).resolves.toEqual([])
  expect(actions().filter(action => action === 'readShareChunk')).toHaveLength(2)
})

it('leaves a share unacknowledged on transaction abort and imports it on retry', async () => {
  const { db, actions, ackCommits } = nativeShare()
  db.failWrite = true
  await expect(ingestNativeAndroidShares()).rejects.toMatchObject({ name: 'QuotaExceededError' })
  expect(actions()).not.toContain('ackShare')
  await expect(loadPendingShares()).resolves.toEqual([])
  db.failWrite = false
  await expect(ingestNativeAndroidShares()).resolves.toBe(1)
  expect(ackCommits).toEqual([1])
})

it('rejects invalid share data before writing or acknowledging the share', async () => {
  const db = shareDatabase()
  const { actions } = native({
    listPendingShares: () => ({ shares: [{ id: 'bad', files: [{ id: 'file', size: 1 }] }] }),
    readShareChunk: () => ({ offset: 0, readLength: 1, totalSize: 1, eof: true, chunkBase64: '!!!!' }),
  })
  await expect(ingestNativeAndroidShares()).rejects.toThrow()
  expect(actions()).toEqual(['listPendingShares', 'readShareChunk'])
  expect(db.commits).toBe(0)
})

it('checks the top dialog, mobile drawer, editor, then Android default back', async () => {
  const { emit, requests } = native()
  const dialog = new EventTarget()
  const escape = vi.fn()
  dialog.addEventListener('keydown', escape)
  const querySelector = vi.fn().mockReturnValueOnce(dialog).mockReturnValue(null)
  vi.stubGlobal('document', { querySelector })
  vi.stubGlobal('KeyboardEvent', class extends Event {
    key: string
    constructor(type: string, options: KeyboardEventInit) {
      super(type, options)
      this.key = options.key!
    }
  })
  const dismissDrawer = vi.fn()
  const onBack = vi.fn()
  let layers: Parameters<typeof handleAndroidBack>[0] = { dismissDrawer, onBack }
  const unsubscribe = subscribeAndroidBack(() => handleAndroidBack(layers))
  emit({ event: 'back-pressed', reqId: 'dialog' })
  expect(escape).toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }))
  expect(dismissDrawer).not.toHaveBeenCalled()
  emit({ event: 'back-pressed', reqId: 'drawer' })
  expect(dismissDrawer).toHaveBeenCalledTimes(1)
  expect(onBack).not.toHaveBeenCalled()
  layers = { onBack }
  emit({ event: 'back-pressed', reqId: 'editor' })
  expect(onBack).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
  layers = {}
  emit({ event: 'back-pressed', reqId: 'home' })
  expect(requests).toEqual([
    { action: 'backHandled', reqId: 'dialog', handled: true },
    { action: 'backHandled', reqId: 'drawer', handled: true },
    { action: 'backHandled', reqId: 'editor', handled: true },
    { action: 'backHandled', reqId: 'home', handled: false },
  ])
  unsubscribe()
})

it('syncs Android system insets and handles app info, update checks, and download progress events', async () => {
  const vars = new Map<string, string>()
  vi.stubGlobal('document', {
    documentElement: { style: { setProperty: (key: string, val: string) => vars.set(key, val) } },
  })
  const { emit, actions } = native({
    getSystemInsets: () => ({ top: 32, bottom: 16, left: 0, right: 0 }),
    getAppInfo: () => ({
      versionName: '1.0.4', versionCode: 5, serverUrl: 'https://note.example.com',
      pinned: false, releasesUrl: 'https://github.com/JHua07/edgeless/releases',
    }),
    checkAppUpdate: () => ({
      currentVersion: '1.0.4', currentVersionCode: 5, hasUpdate: true, latestVersion: '1.0.5',
      downloadUrl: 'https://github.com/JHua07/edgeless/releases/download/android-v1.0.5/edgeless-v1.0.5-android.apk',
      releasesUrl: 'https://github.com/JHua07/edgeless/releases', assetSize: 3_200_000,
    }),
    installAppUpdate: () => ({ started: true }),
  })
  syncAndroidSystemInsets()
  await vi.waitFor(() => expect(vars.get('--edgeless-inset-top')).toBe('32px'))
  expect(vars.get('--edgeless-inset-bottom')).toBe('16px')

  const progress = vi.fn()
  const unsub = subscribeAndroidUpdateProgress(progress)
  emit({ event: 'update-progress', percent: 45, downloadedBytes: 1_440_000, totalBytes: 3_200_000 })
  expect(progress).toHaveBeenCalledWith({
    event: 'update-progress', percent: 45, downloadedBytes: 1_440_000, totalBytes: 3_200_000,
  })
  unsub()

  const info = await getAndroidAppInfo()
  expect(info.versionName).toBe('1.0.4')
  const update = await checkAndroidAppUpdate()
  expect(update.hasUpdate).toBe(true)
  await expect(installAndroidAppUpdate(update.downloadUrl!)).resolves.toEqual({ started: true })
  expect(actions()).toEqual(['getSystemInsets', 'getAppInfo', 'checkAppUpdate', 'installAppUpdate'])
})
