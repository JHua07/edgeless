import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { Settings, tokensKey } from './settings'

const hooks = vi.hoisted(() => ({ slot: 0, values: [] as unknown[] }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const slot = hooks.slot++
    if (!(slot in hooks.values)) hooks.values[slot] = initial
    return [hooks.values[slot], (value: unknown) => { hooks.values[slot] = value }]
  },
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey === tokensKey ? [
      { id: 'public', name: 'PicGo', scope: 'upload:public', createdAt: 1, lastUsedAt: null, revokedAt: null },
      { id: 'drop', name: 'iOS', scope: 'drops:write', createdAt: 1, lastUsedAt: null, revokedAt: null },
    ] : [],
  }),
  useQueryClient: () => ({}),
}))
vi.mock('./features/settings/backup-settings', () => ({ BackupSettings: () => null }))
vi.mock('./features/settings/policy-settings', () => ({ PolicySettings: () => null }))

type Node = ReactElement<{ children?: ReactNode; onChange?: (event: unknown) => void; onSubmit?: (event: unknown) => void }>
function find(root: ReactNode, type: string): Node | undefined {
  for (const child of Children.toArray(root)) {
    if (!isValidElement<Node['props']>(child)) continue
    if (child.type === type) return child
    const match = find(child.props.children, type)
    if (match) return match
  }
}

afterEach(() => {
  hooks.values = []
  vi.unstubAllGlobals()
})

it.each(['upload:public', 'drops:write'] as const)('creates a %s token and shows scopes on existing tokens', async scope => {
  vi.stubGlobal('window', { location: { origin: 'https://edgeless.example' } })
  const onCreateToken = vi.fn().mockResolvedValue(undefined)
  const render = () => {
    hooks.slot = 0
    return Settings({
      session: { id: 'test-session', deviceLabel: '设备', userAgent: '', ip: '', createdAt: 0, lastSeenAt: 0, expiresAt: 1 },
      onSignOut: vi.fn(), onCreateToken, creatingToken: false, nameInput: null,
    })
  }
  const tree = render()
  find(tree, 'input')!.props.onChange!({ target: { value: ' test-token ' } })
  find(tree, 'select')!.props.onChange!({ currentTarget: { value: scope } })
  find(render(), 'form')!.props.onSubmit!({ preventDefault: vi.fn() })
  expect(onCreateToken).toHaveBeenCalledExactlyOnceWith('test-token', scope)
  await Promise.resolve()
  const output = renderToStaticMarkup(render())
  expect(output).toContain('class="badge">图床上传</span>')
  expect(output).toContain('class="badge">中转站投递</span>')
  expect(output).toContain('Idempotency-Key')
})
