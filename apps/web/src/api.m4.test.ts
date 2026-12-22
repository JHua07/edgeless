import type { SearchResponse } from '@edgeless/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { api, onUnauthorized } from './api'

afterEach(() => vi.unstubAllGlobals())

it('二进制资源请求携带同源会话，并将 401 交给统一登录处理', async () => {
  const response = new Response(null, { status: 401 })
  const fetch = vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  const unauthorized = vi.fn()
  const unsubscribe = onUnauthorized(unauthorized)
  const { signal } = new AbortController()
  try {
    await expect(api.fetchAuthed('/api/assets/pdf/content?variant=raw', signal)).resolves.toBe(response)
    expect(fetch).toHaveBeenCalledWith('/api/assets/pdf/content?variant=raw', {
      credentials: 'same-origin', cache: 'no-store', signal,
    })
    expect(unauthorized).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('发送经过校验和编码的搜索查询，支持终止请求', async () => {
  const result: SearchResponse = {
    query: '边缘 & 笔记', drops: [],
    notebooks: [{
      notebook: {
        id: 'note', title: '笔记', folderId: null, tags: [], updatedAt: 10,
        deletedAt: null, thumbAssetId: null, pinned: false, restoreGeneration: 0,
        canvasBackground: 'plain', viewport: null,
      },
      snippet: '边缘 & 笔记', matchedIn: 'content',
    }],
  }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json(result))
  vi.stubGlobal('fetch', fetch)
  const { signal } = new AbortController()
  await expect(api.search(' 边缘 & 笔记 ', 'notebooks', 50, signal)).resolves.toEqual(result)
  expect(fetch).toHaveBeenNthCalledWith(1,
    '/api/search?q=%E8%BE%B9%E7%BC%98+%26+%E7%AC%94%E8%AE%B0&scope=notebooks&limit=50',
    { credentials: 'same-origin', cache: 'no-store', signal })
  await api.search('x')
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/search?q=x&scope=all&limit=20', expect.anything())
})

it('拒绝空查询、超过 200 字符的查询、超范围的 limit 和不符合契约的响应', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ query: 'x', notebooks: [], drops: null }))
  vi.stubGlobal('fetch', fetch)
  for (const [query, scope, limit] of [[' '], ['x'.repeat(201)], ['x', 'all', 0], ['x', 'drops', 51]] as const) {
    await expect(api.search(query, scope, limit)).rejects.toThrow()
  }
  expect(fetch).not.toHaveBeenCalled()
  await expect(api.search('x')).rejects.toThrow()
})
