type NativeBridge = {
  postMessage(message: string): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

declare global {
  interface Window {
    edgelessNative?: NativeBridge
  }
}

type NativeEvent = { event: 'share-ready' } | { event: 'back-pressed'; reqId: string }
type Pending = { resolve: (data: unknown) => void; reject: (error: Error) => void }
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
    if (message.event === 'share-ready' || (message.event === 'back-pressed' && typeof message.reqId === 'string')) {
      connection.listeners.forEach(listener => listener(message))
      return
    }
    const pending = connection.pending.get(message.reqId)
    if (!pending) return
    if (message.ok === true) pending.resolve(message.data)
    else pending.reject(new Error('Android 未能完成请求。'))
  }
  connections.set(bridge, connection)
  return connection
}

export async function requestAndroid<T>(action: string, payload: Record<string, unknown> = {}) {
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
    }, 15_000)
    pending.set(reqId, {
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
