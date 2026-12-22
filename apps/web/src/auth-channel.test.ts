import { afterEach, expect, it, vi } from 'vitest'
import { openAuthChannel } from './auth-channel'

afterEach(() => vi.unstubAllGlobals())

it('向其他标签页广播退出，仅处理退出消息，并关闭频道', () => {
  const channel = {
    postMessage: vi.fn(),
    close: vi.fn(),
    onmessage: (_event: MessageEvent) => {},
  }
  const BroadcastChannel = vi.fn(function () { return channel })
  vi.stubGlobal('BroadcastChannel', BroadcastChannel)
  const onSignOut = vi.fn()
  const auth = openAuthChannel(onSignOut)!

  expect(BroadcastChannel).toHaveBeenCalledWith('edgeless-auth')
  auth.signOut()
  expect(channel.postMessage).toHaveBeenCalledWith('sign-out')
  channel.onmessage(new MessageEvent('message', { data: 'other' }))
  expect(onSignOut).not.toHaveBeenCalled()
  channel.onmessage(new MessageEvent('message', { data: 'sign-out' }))
  expect(onSignOut).toHaveBeenCalledOnce()
  auth.close()
  expect(channel.close).toHaveBeenCalledOnce()
})

it('在不支持 BroadcastChannel 的环境中仍允许应用运行', () => {
  vi.stubGlobal('BroadcastChannel', undefined)
  expect(openAuthChannel(vi.fn())).toBeUndefined()
})
