import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { applyTheme, defaultThemeId, getCurrentThemeId, themePresets, themeStorageKey } from './lib/theme'
import { Settings, tokensKey } from './settings'
import type { SettingsCategory } from './settings'

const hooks = vi.hoisted(() => ({ slot: 0, values: [] as unknown[] }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const slot = hooks.slot++
    if (!(slot in hooks.values)) hooks.values[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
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

type Node = ReactElement<{
  children?: ReactNode
  onChange?: (event: unknown) => void
  onSubmit?: (event: unknown) => void
  onClick?: () => void
  role?: string
  'data-active'?: string
}>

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
  applyTheme(defaultThemeId, false)
  vi.unstubAllGlobals()
})

it.each(['upload:public', 'drops:write'] as const)('creates a %s token and shows scopes on existing tokens', async scope => {
  vi.stubGlobal('window', { location: { origin: 'https://edgeless.example' } })
  const onCreateToken = vi.fn().mockResolvedValue(undefined)
  const render = (initialCategory: SettingsCategory = 'tokens') => {
    hooks.slot = 0
    return Settings({
      session: { id: 'test-session', deviceLabel: '设备', userAgent: '', ip: '', createdAt: 0, lastSeenAt: 0, expiresAt: 1 },
      onSignOut: vi.fn(), onCreateToken, creatingToken: false, nameInput: null, initialCategory,
    })
  }
  const tree = render('tokens')
  find(tree, 'input')!.props.onChange!({ target: { value: ' test-token ' } })
  find(tree, 'select')!.props.onChange!({ currentTarget: { value: scope } })
  find(render('tokens'), 'form')!.props.onSubmit!({ preventDefault: vi.fn() })
  expect(onCreateToken).toHaveBeenCalledExactlyOnceWith('test-token', scope)
  await Promise.resolve()
  const output = renderToStaticMarkup(render('tokens'))
  expect(output).toContain('class="badge">图床上传</span>')
  expect(output).toContain('class="badge">中转站投递</span>')
  expect(output).toContain('Idempotency-Key')
})

it('renders categorized settings navigation and applies theme presets including Apple, Claude, Figma, and Linear', () => {
  const store = new Map<string, string>()
  const metaTheme = { content: '#F7F7F4' }
  const metaApple = { content: 'default' }
  const rootEl = { dataset: {} as Record<string, string>, style: { colorScheme: '' } }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  })
  vi.stubGlobal('document', {
    documentElement: rootEl,
    querySelector: (selector: string) => selector.includes('theme-color') ? metaTheme : metaApple,
  })
  vi.stubGlobal('window', { location: { origin: 'https://edgeless.example' } })

  hooks.slot = 0
  const markup = renderToStaticMarkup(Settings({
    session: { id: 'test-session', deviceLabel: '设备', userAgent: '', ip: '', createdAt: 0, lastSeenAt: 0, expiresAt: 1 },
    onSignOut: vi.fn(), onCreateToken: vi.fn(), creatingToken: false, nameInput: null,
  }))
  expect(markup).toContain('外观与主题')
  expect(markup).toContain('设备与会话')
  expect(markup).toContain('API 令牌与对接')
  expect(markup).toContain('策略与数据备份')
  expect(markup).toContain('Apple 晴空')
  expect(markup).toContain('Claude 书房')
  expect(markup).toContain('Figma 画板')
  expect(markup).toContain('Linear 暗夜')
  expect(themePresets.length).toBeGreaterThanOrEqual(7)

  applyTheme('linear')
  expect(getCurrentThemeId()).toBe('linear')
  expect(store.get(themeStorageKey)).toBe('linear')
  expect(rootEl.dataset.theme).toBe('linear')
  expect(rootEl.dataset.colorScheme).toBe('dark')
  expect(metaTheme.content).toBe('#0B0C0E')
  expect(metaApple.content).toBe('black-translucent')

  applyTheme('claude')
  expect(getCurrentThemeId()).toBe('claude')
  expect(rootEl.dataset.theme).toBe('claude')
  expect(rootEl.dataset.colorScheme).toBe('light')
  expect(metaTheme.content).toBe('#FAF9F5')
})
