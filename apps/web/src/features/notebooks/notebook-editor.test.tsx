import type { Notebook } from '@edgeless/shared'
import { readFileSync } from 'node:fs'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../shell'
import { NotebookActions } from './notebook-actions'
import { NotebookEditor } from './notebook-editor'
import { NotebookList } from './notebook-list'
import { SnapshotHistoryDialog } from './snapshot-history'
import { WorkspaceDialog } from './workspace-dialog'
import { SearchDialog } from '../search/search-dialog'

const styles = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8')

const notebook: Notebook = {
  id: 'notebook-1', title: '旅行笔记', folderId: null, tags: [], pinned: false, thumbAssetId: null,
  canvasBackground: 'dots', viewport: null, restoreGeneration: 0, updatedAt: 1, deletedAt: null,
}

// The project runs Vitest in Node. Instantiate each component's tree with persistent
// hook slots so the tests can invoke its rendered event handlers across rerenders.
const hooks = vi.hoisted(() => ({ nextSlot: null as null | ((init: () => unknown) => [unknown, (value: unknown) => void]) }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (value: unknown) => hooks.nextSlot!(() => typeof value === 'function' ? value() : value),
  useRef: (value: unknown) => hooks.nextSlot!(() => ({ current: value }))[0],
  useEffect: () => {},
  useCallback: (callback: unknown) => callback,
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}))
vi.mock('zustand', () => ({ create: () => (initialize: () => unknown) => () => initialize() }))
vi.mock('@tanstack/react-query', () => ({
  QueryClient: class {},
  QueryClientProvider: () => null,
  useQueryClient: () => ({}),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryKey.includes(notebook.id) ? notebook : undefined, isFetchedAfterMount: true,
  }),
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useIsMutating: () => 0,
}))
vi.mock('../drops/use-drops-sync', () => ({ useDropsSync: () => ({ applyEvent: vi.fn() }) }))

function instance() {
  const slots: unknown[] = []
  return (render: () => ReactElement) => {
    let index = 0
    hooks.nextSlot = initialize => {
      const slot = index++
      if (!(slot in slots)) slots[slot] = initialize()
      return [slots[slot], value => {
        slots[slot] = typeof value === 'function' ? value(slots[slot]) : value
      }]
    }
    try {
      return render()
    } finally {
      hooks.nextSlot = null
    }
  }
}

type Element = ReactElement<Record<string, unknown>>
const elements = (root: ReactNode): Element[] => {
  const found: Element[] = []
  function visit(node: ReactNode) {
    if (!isValidElement<Element['props']>(node)) return
    found.push(node)
    Children.forEach(node.props.children as ReactNode, visit)
  }
  Children.forEach(root, visit)
  return found
}
const byType = (root: ReactNode, type: Element['type']) => elements(root).find(element => element.type === type)
const byClass = (root: ReactNode, name: string) => elements(root).find(({ props }) => String(props.className).split(' ').includes(name))
const canvas = (root: ReactNode) => elements(root).find(({ props }) => 'readOnly' in props && props.notebookId === notebook.id)!
const button = (root: ReactNode, label: string) => elements(root).find(({ type, props }) =>
  type === 'button' && (props['aria-label'] === label || Children.toArray(props.children as ReactNode).filter(value =>
    typeof value === 'string').join('') === label))!
const click = (element: Element, target = {}) => (element.props.onClick as (event: unknown) => unknown)({ currentTarget: target })

function openNotebook(width: number) {
  const matchMedia = vi.fn((query: string) => ({ matches: query === '(width < 768px)' && width < 768 }))
  vi.stubGlobal('window', { matchMedia })
  const shell = instance()
  const workspace = instance()
  const editor = instance()
  const shellTree = shell(() => Shell({
    session: { id: 'device-1', deviceLabel: '设备', userAgent: '', ip: '', createdAt: 1, lastSeenAt: 1, expiresAt: 2 },
    onSignOut: vi.fn(),
  }))
  const workspaceElement = (shellTree as Element).props.children as ReactElement
  const renderWorkspace = () => workspace(() => (workspaceElement.type as (props: unknown) => ReactElement)(workspaceElement.props))
  if (width < 768) click(button(renderWorkspace(), '笔记本'))
  const list = byType(renderWorkspace(), NotebookList)!
  const open = list.props.onOpen as (id: string) => void
  open(notebook.id)

  const renderEditor = () => {
    const props = byType(renderWorkspace(), NotebookEditor)!.props as Parameters<typeof NotebookEditor>[0]
    return editor(() => NotebookEditor(props))
  }
  expect(matchMedia).toHaveBeenCalledWith('(width < 768px)')
  return { renderEditor, renderWorkspace }
}

afterEach(() => vi.unstubAllGlobals())

it('shows paper previews for each notebook background in the grid and keeps compact entries preview-free', () => {
  const backgrounds = ['plain', 'dots', 'grid', 'lines'] as const
  const props = {
    notebooks: backgrounds.map(canvasBackground => ({ ...notebook, id: canvasBackground, canvasBackground })),
    folders: [],
    emptyMessage: '暂无笔记本。',
    onOpen: vi.fn(),
    onRemove: vi.fn(),
  }
  const getPreviews = (tree: ReactNode) => elements(tree).filter(({ props }) => 'data-background' in props)
  expect(getPreviews(NotebookList(props)).map(({ props }) => props['data-background'])).toEqual(backgrounds)
  expect(getPreviews(NotebookList({ ...props, compact: true }))).toHaveLength(0)
})

it('opens a mobile notebook in reading mode with one compact row and no editing strip', () => {
  const { renderEditor } = openNotebook(375)
  const tree = renderEditor()
  const topbar = byClass(tree, 'editor-topbar-mobile')!
  expect(elements(tree).filter(element => element.type === 'header')).toEqual([topbar])
  expect(button(topbar, '编辑')).toBeDefined()
  expect(button(topbar, '更多操作')).toBeDefined()
  expect(button(topbar, '中转站').props['aria-expanded']).toBe(false)
  expect(byClass(topbar, 'sync-status-dot')?.props).toMatchObject({ role: 'status', 'aria-label': '连接中…', title: '连接中…' })
  expect(byType(topbar, 'h1')?.props.children).toBe(notebook.title)
  expect(byType(topbar, 'input')).toBeUndefined()
  expect(byClass(tree, 'mobile-editor-strip')).toBeUndefined()
  expect(canvas(tree).props).toMatchObject({ readOnly: true, commandTarget: null, transferTarget: null })
  expect(styles).toMatch(/\.editor-topbar-mobile\s*\{[^}]*flex-wrap:\s*nowrap/)
})

it('reveals one horizontally scrollable editing strip and removes it on return to reading', () => {
  const { renderEditor } = openNotebook(767)
  click(button(renderEditor(), '编辑'))
  const editing = renderEditor()
  expect(canvas(editing).props.readOnly).toBe(false)
  const strips = elements(editing).filter(({ props }) => props.className === 'mobile-editor-strip')
  expect(strips).toHaveLength(1)
  expect(styles).toMatch(/\.mobile-editor-strip\s*\{[^}]*flex-wrap:\s*nowrap;\s*overflow-x:\s*auto/)
  click(button(editing, '阅读'))
  const reading = renderEditor()
  expect(canvas(reading).props.readOnly).toBe(true)
  expect(byClass(reading, 'mobile-editor-strip')).toBeUndefined()
})

it('keeps desktop background and functional export controls when switching to reading', async () => {
  const { renderEditor } = openNotebook(768)
  const editing = renderEditor()
  expect(canvas(editing).props.readOnly).toBe(false)
  expect(byClass(editing, 'canvas-command-bar')).toBeDefined()
  expect(byType(editing, 'h1')).toBeUndefined()
  click(button(editing, '阅读'))
  const reading = renderEditor()
  expect(canvas(reading).props.readOnly).toBe(true)
  expect(byClass(reading, 'canvas-command-bar')).toBeUndefined()
  expect(byType(reading, 'h1')?.props.children).toBe(notebook.title)
  expect(byClass(reading, 'canvas-background-picker')).toBeDefined()
  const exportCanvas = vi.fn(async (_format: string) => true)
  const registerExport = canvas(reading).props.onExportReady as (action: typeof exportCanvas) => void
  registerExport(exportCanvas)
  const exportMenu = byClass(renderEditor(), 'canvas-export-menu')
  for (const format of ['PNG', 'SVG', 'PDF']) {
    const option = button(exportMenu, `导出 ${format}`)
    expect(option.props.disabled).toBe(false)
    click(option, { closest: () => null })
    await Promise.resolve()
  }
  expect(exportCanvas.mock.calls).toEqual([['png'], ['svg'], ['pdf']])
})

it('offers mobile export in both modes and hands the overflow dialog off to history and search', async () => {
  const { renderEditor, renderWorkspace } = openNotebook(375)
  const exportCanvas = vi.fn(async (_format: string) => true)
  const registerExport = canvas(renderEditor()).props.onExportReady as (action: typeof exportCanvas) => void
  registerExport(exportCanvas)
  const findMenu = () => byType(renderEditor(), NotebookActions)!
  const menu = () => {
    const props = findMenu().props as Parameters<typeof NotebookActions>[0]
    return instance()(() => NotebookActions(props))
  }
  for (const toggle of ['编辑', '阅读']) {
    click(button(renderEditor(), '更多操作'))
    const dialog = byType(menu(), WorkspaceDialog)!
    expect(dialog.props.title).toBe('笔记本操作')
    expect(button(dialog, '点阵').props['aria-pressed']).toBe(true)
    expect(button(dialog, '重命名')).toBeDefined()
    expect(button(dialog, '文件夹与标签')).toBeDefined()
    click(button(dialog, '导出 PNG'), { closest: () => null })
    await Promise.resolve()
    click(button(dialog, '关闭'))
    click(button(renderEditor(), toggle))
  }
  expect(exportCanvas.mock.calls).toEqual([['png'], ['png']])

  click(button(renderEditor(), '更多操作'))
  click(button(menu(), '历史版本'))
  expect(byType(renderEditor(), NotebookActions)).toBeUndefined()
  const history = byType(renderEditor(), SnapshotHistoryDialog)!
  const closeHistory = history.props.close as () => void
  closeHistory()
  click(button(renderEditor(), '更多操作'))
  click(button(menu(), '搜索'))
  expect(byType(renderEditor(), NotebookActions)).toBeUndefined()
  expect(byType(renderWorkspace(), SearchDialog)).toBeDefined()
})
