import {
  apiTokenInfoSchema,
  createApiTokenRequestSchema,
  createApiTokenResponseSchema,
  deviceListSchema,
  loginRequestSchema,
  sessionInfoSchema,
} from '@edgeless/shared'
import type { CreateApiTokenRequest, LoginRequest } from '@edgeless/shared'

export class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

export function isUnauthorized(error: unknown) {
  return error instanceof HttpError && error.status === 401
}

export function loginErrorMessage(error: unknown) {
  if (isUnauthorized(error)) return '密码不正确'
  if (error instanceof HttpError && error.status === 429) return '尝试过于频繁，请稍后再试'
  return '登录失败，请稍后重试'
}

const unauthorizedListeners = new Set<() => void>()

export function onUnauthorized(listener: () => void) {
  unauthorizedListeners.add(listener)
  return () => { unauthorizedListeners.delete(listener) }
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, credentials: 'same-origin', cache: 'no-store' })
  if (response.status === 401 && path !== '/api/auth/login' && !init?.signal?.aborted) {
    unauthorizedListeners.forEach(listener => listener())
  }
  if (!response.ok) throw new HttpError(response.status)
  return response
}

async function read<T>(path: string, schema: { parse(data: unknown): T }, init?: RequestInit) {
  const response = await request(path, init)
  return schema.parse(await response.json())
}

function post(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

const tokenListSchema = apiTokenInfoSchema.array()

export const api = {
  login: (body: LoginRequest) => read('/api/auth/login', sessionInfoSchema, post(loginRequestSchema.parse(body))),
  async me(signal?: AbortSignal) {
    try {
      return await read('/api/auth/me', sessionInfoSchema, { signal })
    } catch (error) {
      if (isUnauthorized(error)) return null
      throw error
    }
  },
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  sessions: (signal?: AbortSignal) => read('/api/auth/sessions', deviceListSchema, { signal }),
  removeSession: (id: string) => request(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  tokens: (signal?: AbortSignal) => read('/api/tokens', tokenListSchema, { signal }),
  createToken: (body: CreateApiTokenRequest) =>
    read('/api/tokens', createApiTokenResponseSchema, post(createApiTokenRequestSchema.parse(body))),
  revokeToken: (id: string) => request(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}
