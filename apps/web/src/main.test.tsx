import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { App } from './main'

const current = vi.hoisted(() => ({ result: {} }))
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-query')>(),
  useQuery: () => current.result,
}))
vi.mock('./shell', () => ({ Shell: () => <div data-canvas="present">画布</div> }))
vi.mock('./login', () => ({ Login: () => <div>登录</div> }))

const authKey = ['auth', 'me']
const session = { id: 'test-session', deviceLabel: '设备', userAgent: '', ip: '', createdAt: 1, lastSeenAt: 1, expiresAt: 2 }

it.each([true, false])('shows the right retry surface after a failed session fetch (cached session %s)', async cached => {
  const client = new QueryClient()
  if (cached) client.setQueryData(authKey, session)
  const observer = new QueryObserver(client, {
    queryKey: authKey, queryFn: () => Promise.reject(new TypeError('offline')), retry: false,
  })
  current.result = observer.getCurrentResult()
  const render = async () => {
    const { QueryClientProvider } = await import('@tanstack/react-query')
    return renderToStaticMarkup(<QueryClientProvider client={client}><App /></QueryClientProvider>)
  }
  if (cached) expect(await render()).toContain('data-canvas="present"')
  current.result = await observer.refetch()
  const output = await render()
  expect(output).toContain('重试')
  if (cached) {
    expect(observer.getCurrentResult().isRefetchError).toBe(true)
    expect(output).toContain('data-canvas="present"')
    expect(output).toContain('正在保留当前编辑内容')
    expect(output).not.toContain('无法连接到 Edgeless')
  } else {
    expect(output).toContain('无法连接到 Edgeless')
    expect(output).not.toContain('data-canvas')
  }
  client.clear()
})
