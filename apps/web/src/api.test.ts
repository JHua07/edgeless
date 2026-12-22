import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, HttpError, loginErrorMessage, onUnauthorized } from './api'
import { describeDevice } from './device'

afterEach(() => vi.unstubAllGlobals())

describe('认证接口', () => {
  it('将未登录的会话检查转换成空会话', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', fetch)
    await expect(api.me()).resolves.toBeNull()
    expect(fetch).toHaveBeenCalledWith('/api/auth/me', expect.objectContaining({ credentials: 'same-origin' }))
  })

  it.each([
    [401, '密码不正确'],
    [429, '尝试过于频繁，请稍后再试'],
  ])('根据 HTTP %i 显示登录错误', async (status, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })))
    const listener = vi.fn()
    const unsubscribe = onUnauthorized(listener)
    try {
      await expect(api.login({ password: 'test-password' })).rejects.toBeInstanceOf(HttpError)
      expect(loginErrorMessage(new HttpError(status))).toBe(message)
      expect(listener).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('通知受保护接口的 401，同时保留原始错误并支持取消订阅', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const listener = vi.fn()
    const unsubscribe = onUnauthorized(listener)
    try {
      await expect(api.tokens()).rejects.toMatchObject({ status: 401 })
      await expect(api.me()).resolves.toBeNull()
      expect(listener).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
    await expect(api.logout()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('按共享 schema 读取创建时返回的一次性令牌', async () => {
    const created = {
      id: 'test-id', name: '图片', scope: 'upload:public', createdAt: 1,
      lastUsedAt: null, revokedAt: null, token: 'edg_test_example',
    }
    const fetch = vi.fn().mockResolvedValue(Response.json(created, { status: 201 }))
    vi.stubGlobal('fetch', fetch)
    await expect(api.createToken({ name: ' 图片 ' })).resolves.toEqual(created)
    expect(fetch).toHaveBeenCalledWith('/api/tokens', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ name: '图片', scope: 'upload:public' }),
      cache: 'no-store',
    }))
  })

  it('明确请求中转站投递权限', async () => {
    const created = {
      id: 'drop-token', name: '捷径', scope: 'drops:write', createdAt: 1,
      lastUsedAt: null, revokedAt: null, token: 'edg_test_drop_example',
    }
    const fetch = vi.fn().mockResolvedValue(Response.json(created, { status: 201 }))
    vi.stubGlobal('fetch', fetch)
    await expect(api.createToken({ name: '捷径', scope: 'drops:write' })).resolves.toEqual(created)
    expect(fetch).toHaveBeenCalledWith('/api/tokens', expect.objectContaining({
      body: JSON.stringify({ name: '捷径', scope: 'drops:write' }),
    }))
  })
})

describe('设备名称', () => {
  it.each([
    ['Windows NT 10.0 Chrome/120 Safari/537.36', 'Chrome · Windows'],
    ['Windows NT 10.0 Chrome/120 Safari/537.36 Edg/120', 'Edge · Windows'],
    ['iPhone Version/17.1 Mobile Safari/605.1', 'Safari · iPhone'],
    ['', '未知设备'],
  ])('解析 %s', (agent, label) => {
    expect(describeDevice(agent)).toBe(label)
  })
})
