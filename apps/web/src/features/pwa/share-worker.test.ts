import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8')
const origin = 'https://edgeless.example'
type FetchHandler = (event: { request: unknown; respondWith: (response: Promise<Response>) => void }) => void

function startWorker() {
  const handlers = new Map<string, FetchHandler>()
  const openDatabase = vi.fn()
  const put = vi.fn().mockResolvedValue(undefined)
  const fetch = vi.fn()
  runInNewContext(source, {
    self: {
      location: { origin },
      addEventListener: (name: string, handler: FetchHandler) => handlers.set(name, handler),
    },
    indexedDB: { open: openDatabase },
    caches: { open: async () => ({ match: async () => undefined, put }) },
    URL, Response, fetch,
  })
  function dispatch(path: string, request: object) {
    const respondWith = vi.fn<(response: Promise<Response>) => void>()
    handlers.get('fetch')?.({ request: { method: 'GET', mode: 'same-origin', headers: new Headers(), ...request,
      url: origin + path }, respondWith })
    return respondWith.mock.calls[0]?.[0]
  }
  return { dispatch, openDatabase, put, fetch }
}

it('拒绝跨站或非导航分享，且不会读取表单或打开分享队列', async () => {
  const { dispatch, openDatabase } = startWorker()
  const formData = vi.fn()
  const request = { method: 'POST', formData }
  await expect(dispatch('/share-target', { ...request, mode: 'navigate', headers: new Headers({ 'Sec-Fetch-Site': 'cross-site' }) }))
    .resolves.toMatchObject({ status: 403 })
  await expect(dispatch('/share-target', { ...request, headers: new Headers({ 'Sec-Fetch-Site': 'same-origin' }) }))
    .resolves.toMatchObject({ status: 403 })
  expect(formData).not.toHaveBeenCalled()
  expect(openDatabase).not.toHaveBeenCalled()
})

it('验证分享的标题、正文和链接合计长度后才打开分享队列', async () => {
  const { dispatch, openDatabase } = startWorker()
  const form = new FormData()
  form.set('title', '标题')
  form.set('text', 'a'.repeat(200_000))
  form.set('url', 'https://example.com')
  await expect(dispatch('/share-target', {
    method: 'POST', mode: 'navigate', headers: new Headers({ 'Sec-Fetch-Site': 'none' }),
    formData: async () => form,
  })).resolves.toMatchObject({ status: 413 })
  expect(openDatabase).not.toHaveBeenCalled()
})

it('缓存带版本的 PDF 支持文件，跳过 private 和 no-store 响应', async () => {
  const { dispatch, fetch, put } = startWorker()
  const path = '/assets/pdf-support-6.5.438/cmaps/Roman.bcmap'
  for (const cacheControl of ['max-age=100, PRIVATE', 'No-Store', 'public, max-age=3600']) {
    fetch.mockResolvedValueOnce(new Response('data', { headers: { 'Cache-Control': cacheControl } }))
    await expect(dispatch(path, {})).resolves.toMatchObject({ status: 200 })
  }
  expect(put).toHaveBeenCalledTimes(1)
})
