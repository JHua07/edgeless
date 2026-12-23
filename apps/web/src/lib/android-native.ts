type NativeBridge = {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

declare global {
  interface Window {
    edgelessNative?: NativeBridge
  }
}

export type AndroidUpdateProgress = {
  event: 'update-progress'
  reqId?: string
  percent: number
  downloadedBytes: number
  totalBytes: number
}

export type AndroidAppInfo = {
  versionName: string
  versionCode: number
  serverUrl: string
  pinned: boolean
  releasesUrl: string
}

export type AndroidUpdateInfo = {
  currentVersion: string
  currentVersionCode: number
  hasUpdate: boolean
  latestVersion?: string
  tagName?: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl?: string
  releasesUrl: string
  assetName?: string
  assetSize?: number
  downloadUrl?: string
}

type SystemInsets = { top: number; bottom: number; left: number; right: number }

type NativeEvent =
  | { event: 'share-ready' }
  | { event: 'back-pressed'; reqId: string }
  | AndroidUpdateProgress

type Pending = { action: string; resolve: (data: unknown) => void; reject: (error: Error) => void }
type Connection = {
  pending: Map<string, Pending>
  listeners: Set<(event: NativeEvent) => void>
}

export const nativeChunkSize = 512 * 1024
const connections = new WeakMap<NativeBridge, Connection>()

function getBridge() {
  const bridge = typeof window === 'undefined' ? undefined : window.edgelessNative
  return typeof bridge?.postMessage === 'function' ? bridge : undefined
}

export function isAndroidNativeBridgeAvailable() {
  return Boolean(getBridge())
}

function connect(bridge: NativeBridge) {
  const existing = connections.get(bridge)
  if (existing) return existing
  const connection: Connection = { pending: new Map(), listeners: new Set() }
  bridge.onmessage = ({ data }) => {
    let message
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.event === 'update-progress' && typeof message.reqId === 'string' &&
        connection.pending.get(message.reqId)?.action !== 'installAppUpdate') return
    if (
      message.event === 'share-ready'
      || (message.event === 'back-pressed' && typeof message.reqId === 'string')
      || (message.event === 'update-progress' && typeof message.percent === 'number')
    ) {
      connection.listeners.forEach(listener => listener(message))
      return
    }
    const pending = connection.pending.get(message.reqId)
    if (!pending) return
    if (message.ok === true) pending.resolve(message.data)
    else {
      const detail = typeof message.error === 'string' && /[\u4e00-\u9fff]/.test(message.error) ? message.error : 'Android 未能完成请求。'
      pending.reject(new Error(detail))
    }
  }
  connections.set(bridge, connection)
  return connection
}

export async function requestAndroid<T>(
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 15_000,
) {
  const bridge = getBridge()
  if (!bridge) throw new Error('Android 桥接不可用。')
  const { pending } = connect(bridge)
  const reqId = crypto.randomUUID()
  return new Promise<T>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      pending.delete(reqId)
    }
    const timer = setTimeout(() => {
      finish()
      reject(new Error('Android 请求超时。'))
    }, timeoutMs)
    pending.set(reqId, {
      action,
      resolve: data => { finish(); resolve(data as T) },
      reject: error => { finish(); reject(error) },
    })
    try {
      bridge.postMessage(JSON.stringify({ ...payload, reqId, action }))
    } catch {
      finish()
      reject(new Error('无法向 Android 发送请求。'))
    }
  })
}

export function subscribeAndroid(listener: (event: NativeEvent) => void) {
  const bridge = getBridge()
  if (!bridge) return () => {}
  let connection: Connection
  try {
    connection = connect(bridge)
  } catch {
    return () => {}
  }
  connection.listeners.add(listener)
  return () => { connection.listeners.delete(listener) }
}

export function subscribeAndroidBack(handle: () => boolean) {
  return subscribeAndroid(event => {
    if (event.event !== 'back-pressed') return
    try {
      const handled = handle()
      getBridge()?.postMessage(JSON.stringify({ reqId: event.reqId, action: 'backHandled', handled }))
    } catch {
      // Android handles an unanswered event after its own deadline.
    }
  })
}

export function subscribeAndroidUpdateProgress(listener: (progress: AndroidUpdateProgress) => void) {
  return subscribeAndroid(event => {
    if (event.event === 'update-progress') listener(event)
  })
}

export function syncAndroidSystemInsets() {
  if (!isAndroidNativeBridgeAvailable() || typeof document === 'undefined') return
  void requestAndroid<SystemInsets>('getSystemInsets').then(insets => {
    if (!insets) return
    const style = document.documentElement.style
    if (Number.isFinite(insets.top)) style.setProperty('--edgeless-inset-top', `${insets.top}px`)
    if (Number.isFinite(insets.bottom)) style.setProperty('--edgeless-inset-bottom', `${insets.bottom}px`)
    if (Number.isFinite(insets.left)) style.setProperty('--edgeless-inset-left', `${insets.left}px`)
    if (Number.isFinite(insets.right)) style.setProperty('--edgeless-inset-right', `${insets.right}px`)
  }).catch(() => {
    // Older Android shells without getSystemInsets still inset the host natively.
  })
}

export function syncAndroidTheme(dark: boolean, backgroundColor: string) {
  if (!isAndroidNativeBridgeAvailable()) return
  void requestAndroid<Record<string, never>>('setThemeAppearance', { dark, backgroundColor }).catch(() => {
    // Older Android shells ignore unknown appearance actions cleanly.
  })
}

export function getAndroidAppInfo() {
  return requestAndroid<AndroidAppInfo>('getAppInfo')
}

export function checkAndroidAppUpdate() {
  return requestAndroid<AndroidUpdateInfo>('checkAppUpdate', {}, 20_000)
}

export function installAndroidAppUpdate(downloadUrl: string) {
  return requestAndroid<{ started: boolean }>('installAppUpdate', { downloadUrl }, 180_000)
}

export function openAndroidServerSetup() {
  return requestAndroid<Record<string, never>>('openServerSetup')
}

export function openAndroidExternalUrl(url: string) {
  return requestAndroid<Record<string, never>>('openExternalUrl', { url })
}
