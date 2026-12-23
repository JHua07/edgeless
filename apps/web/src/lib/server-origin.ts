import { isAndroidNativeBridgeAvailable } from './android-native'

const serverOriginStorageKey = 'edgeless:login:server-origin'

function isLocalHost(hostname: string) {
  const lower = hostname.toLowerCase()
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(lower)) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(lower)) return true
  return false
}

export type ServerOriginResult =
  | { ok: true; origin: string }
  | { ok: false; error: string }

export function normalizeServerOrigin(raw: string, currentOrigin?: string): ServerOriginResult {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: '请输入服务器地址' }
  if (/\s/.test(trimmed)) return { ok: false, error: '服务器地址不能包含空格' }

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
  const looksLikeOtherScheme = !hasScheme && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[^/:]+:\d+/.test(trimmed)
  if (looksLikeOtherScheme) return { ok: false, error: '仅支持 https:// 或本地 http:// 地址' }

  let candidate = trimmed
  if (!hasScheme) {
    const bareHost = trimmed.split('/')[0] ?? ''
    const hostWithoutPort = bareHost.startsWith('[')
      ? bareHost.slice(0, bareHost.indexOf(']') + 1)
      : bareHost.split(':')[0] ?? ''
    candidate = `${isLocalHost(hostWithoutPort) ? 'http://' : 'https://'}${trimmed}`
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, error: '服务器地址格式不正确，请输入如 https://notes.example.com' }
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅支持 https:// 或本地 http:// 地址' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '服务器地址请勿包含账号或密码' }
  }
  if (!parsed.hostname) {
    return { ok: false, error: '服务器地址缺少域名或主机名' }
  }
  if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname) && parsed.origin !== currentOrigin) {
    return { ok: false, error: '远程服务器请使用 https:// 安全连接' }
  }

  return { ok: true, origin: parsed.origin }
}

export function readInitialServerOrigin(): string {
  const current = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : ''
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const params = new URLSearchParams(window.location.search)
      if (params.get('switched') === '1' && current) {
        params.delete('switched')
        const query = params.toString()
        const cleanUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
        window.history?.replaceState?.(null, '', cleanUrl)
        saveServerOrigin(current)
        return current
      }
    }
  } catch {
    // Ignore history restrictions.
  }

  if (isAndroidNativeBridgeAvailable() && current) return current

  try {
    const saved = globalThis.localStorage?.getItem(serverOriginStorageKey)
    if (saved) {
      const normalized = normalizeServerOrigin(saved, current || undefined)
      if (normalized.ok) return normalized.origin
    }
  } catch {
    // Storage unavailable.
  }
  return ''
}

export function saveServerOrigin(origin: string) {
  try {
    globalThis.localStorage?.setItem(serverOriginStorageKey, origin)
  } catch {
    // Optional preference.
  }
}

export type ServerProbeResult =
  | { status: 'ok'; version?: string }
  | { status: 'invalid' }
  | { status: 'unreachable' }

export async function probeServerHealth(origin: string, timeoutMs = 6000): Promise<ServerProbeResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${origin}/healthz`, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) return { status: 'invalid' }
    const data = await response.json().catch(() => null) as { ok?: unknown; version?: unknown } | null
    if (!data || data.ok !== true) return { status: 'invalid' }
    return { status: 'ok', version: typeof data.version === 'string' ? data.version : undefined }
  } catch {
    return { status: 'unreachable' }
  } finally {
    clearTimeout(timer)
  }
}
