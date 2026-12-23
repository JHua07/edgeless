import type { Notebook } from '@edgeless/shared'
import { readFileSync } from 'node:fs'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../shell'
import { CanvasBottomLeftDock } from '../canvas/canvas-bottom-left-dock'
import { FloatingCanvasPanel } from '../canvas/floating-canvas-panel'
import { CanvasActions, CanvasHistory, CanvasPages, CanvasZoom } from '../canvas/canvas-navigation'
import { CapsuleButton, CapsulePopover, CapsuleTooltip } from './editor-capsule'
import { NotebookActions } from './notebook-actions'
import { NotebookEditor } from './notebook-editor'
import { NotebookList } from './notebook-list'
import { SnapshotHistory, SnapshotHistoryDialog } from './snapshot-history'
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
  useLayoutEffect: () => {},
  useId: () => 'test-popover',
  useCallback: (callback: unknown) => callback,
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}))
const canvasEditor = vi.hoisted(() => ({
  getZoomLevel: vi.fn(() => 1.195), zoomIn: vi.fn(), zoomOut: vi.fn(), resetZoom: vi.fn(), zoomToFit: vi.fn(),
  getPages: vi.fn(() => [{ id: 'page:one', name: 'Page 1' }, { id: 'page:two', name: 'Page 2' }]),
  getCurrentPageId: vi.fn(() => 'page:one'), setCurrentPage: vi.fn(), createPage: vi.fn(),
  updatePage: vi.fn(), deletePage: vi.fn(), markHistoryStoppingPoint: vi.fn(), options: { maxPages: 12 },
  getCanUndo: vi.fn(() => false), getCanRedo: vi.fn(() => false), undo: vi.fn(), redo: vi.fn(),
  getSelectedShapeIds: vi.fn(() => ['shape:one']), duplicateShapes: vi.fn(), deleteShapes: vi.fn(),
  isIn: vi.fn(() => true), selectAll: vi.fn(), getInstanceState: vi.fn(() => ({ isGridMode: false })),
  updateInstanceState: vi.fn(),
}))
vi.mock('tldraw', () => ({
  useEditor: () => canvasEditor,
  useValue: (_: string, getValue: () => unknown) => getValue(),
  PageRecordType: { createId: () => 'page:new' },
}))
vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (element: ReactNode) => element,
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
  return <T extends ReactNode>(render: () => T): T => {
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
  if (width < 768) {
    const tabBar = byClass(renderWorkspace(), 'tab-bar')!
    const tabLabels = elements(tabBar).filter(({ type }) => type === 'button').map(({ props }) =>
      Children.toArray(props.children as ReactNode).filter(value => typeof value === 'string').join(''))
    expect(tabLabels).toEqual(['笔记本', '中转站', '图库'])
    expect(button(tabBar, '笔记本').props['aria-current']).toBe('page')
  }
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
  expect(byClass(tree, 'editor-capsule')).toBeUndefined()
  expect(byType(tree, FloatingCanvasPanel)).toBeUndefined()
  expect(byType(tree, CanvasBottomLeftDock)).toBeUndefined()
  expect(canvas(tree).props.zoomTarget).toBeNull()
  expect(canvas(tree).props).toMatchObject({
    readOnly: true, mobile: true, commandTarget: null, transferTarget: null, pagesTarget: null, historyTarget: null, actionsTarget: null,
  })
  expect(styles).toMatch(/\.editor-topbar-mobile\s*\{[^}]*flex-wrap:\s*nowrap/)
})

it('reveals one horizontally scrollable editing strip and removes it on return to reading', () => {
  const { renderEditor } = openNotebook(767)
  click(button(renderEditor(), '编辑'))
  const editing = renderEditor()
  expect(canvas(editing).props.readOnly).toBe(false)
  expect(canvas(editing).props).toMatchObject({ mobile: true, pagesTarget: null, historyTarget: null, actionsTarget: null })
  const strips = elements(editing).filter(({ props }) => props.className === 'mobile-editor-strip')
  expect(strips).toHaveLength(1)
  expect(styles).toMatch(/\.mobile-editor-strip\s*\{[^}]*flex-wrap:\s*nowrap;\s*overflow-x:\s*auto/)
  click(button(editing, '阅读'))
  const reading = renderEditor()
  expect(canvas(reading).props.readOnly).toBe(true)
  expect(byClass(reading, 'mobile-editor-strip')).toBeUndefined()
})

function renderComponent<P>(root: ReactNode, component: (props: P) => ReactElement) {
  return component(byType(root, component)!.props as P)
}

function openPopover(editor: ReactNode, name: string) {
  const props = elements(editor).find(element => element.type === CapsulePopover && element.props.label === name)!
    .props as Parameters<typeof CapsulePopover>[0]
  const render = instance()
  const view = () => render(() => CapsulePopover(props))
  const renderTrigger = () => renderComponent(view(), CapsuleButton)
  const trigger = () => button(renderTrigger(), name)
  expect(trigger().props).toMatchObject({ 'aria-expanded': false })
  click(trigger())
  expect(trigger().props).toMatchObject({ 'aria-expanded': true, 'aria-controls': 'test-popover' })
  return { view, trigger, label: name }
}

it('renders one desktop capsule with five groups, unique icon labels, and matching tooltips', () => {
  const { renderEditor, renderWorkspace } = openNotebook(768)
  const editor = renderEditor()
  const bar = byClass(editor, 'editor-capsule')!
  expect(elements(editor).filter(element => element.type === 'header')).toHaveLength(1)
  expect(elements(editor).filter(({ props }) => ['tablist', 'tab', 'tabpanel'].includes(String(props.role)))).toHaveLength(0)
  expect(elements(bar).filter(({ props }) => props.className?.toString().startsWith('capsule-group'))
    .map(({ props }) => props['aria-label'])).toEqual(['笔记本导航', '插入与中转', '画布背景与模式', '导出与笔记本操作', '全局工作区'])
  expect(byClass(renderWorkspace(), 'workspace-search')).toBeUndefined()
  expect(bar.type).toBe(FloatingCanvasPanel)
  expect(bar.props.name).toBe('top-capsule')
  expect(byClass(editor, 'editor-capsule-header')?.props['data-floating']).toBe(true)
  expect(elements(bar).some(({ props }) => props.role === 'status')).toBe(false)
  const zoomTarget = {}
  const setZoomTarget = byClass(bar, 'capsule-zoom-host')!.props.ref as (target: unknown) => void
  setZoomTarget(zoomTarget)
  expect(canvas(renderEditor()).props.zoomTarget).toBe(zoomTarget)
  expect(byType(bar, 'h1')).toBeUndefined()
  expect(canvas(editor).props.readOnly).toBe(false)
  const actions = instance()(() => renderComponent(bar, NotebookActions) as ReactElement)
  const history = instance()(() => renderComponent(bar, SnapshotHistory) as ReactElement)
  const iconButtons = [bar, actions, history].flatMap(tree => elements(tree).filter(({ type }) => type === CapsuleButton))
  expect(iconButtons.map(({ props }) => props.label)).toEqual([
    '收起侧栏', '返回笔记本列表', '切换到阅读模式', '全局搜索 (Ctrl+K)', '打开中转站', '折叠工具栏',
    '置顶笔记本', '文件夹与标签', '移入回收站', '历史版本与快照',
  ])
  for (const { props } of iconButtons) {
    const label = String(props.label)
    const anchor = CapsuleButton(props as Parameters<typeof CapsuleButton>[0])
    const icon = button(anchor, label)
    expect(icon).toBeDefined()
    expect(Children.toArray(icon.props.children as ReactNode).every(child => typeof child !== 'string')).toBe(true)
    const tooltip = instance()(() => CapsuleTooltip(anchor.props as Parameters<typeof CapsuleTooltip>[0]))
    expect(byClass(tooltip, 'capsule-tooltip')?.props).toMatchObject({ role: 'tooltip', children: label })
  }
  expect(styles).toMatch(/\.editor-capsule\s*\{[^}]*flex-wrap:\s*nowrap/)
})

it('collapses the desktop main toolbar down to back, title, pages, mode toggle, and expand', () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) })
  const { renderEditor } = openNotebook(1280)
  const expanded = renderEditor()
  const collapseBtn = elements(expanded).find(({ type, props }) => type === CapsuleButton && props.label === '折叠工具栏')!
  click(button(CapsuleButton(collapseBtn.props as Parameters<typeof CapsuleButton>[0]), '折叠工具栏'))
  expect(storage.get('edgeless:canvas-panel:top-capsule:collapsed')).toBe('true')

  const collapsed = renderEditor()
  const bar = byClass(collapsed, 'editor-capsule')!
  expect(bar.props.collapsed).toBe(true)
  const labels = elements(bar).filter(({ type }) => type === CapsuleButton).map(({ props }) => props.label)
  expect(labels).toEqual(['返回笔记本列表', '切换到阅读模式', '展开工具栏'])
  expect(byClass(bar, 'capsule-title')).toBeDefined()
  expect(byClass(bar, 'capsule-pages-host')).toBeDefined()
  expect(canvas(collapsed).props).toMatchObject({
    commandTarget: null, pdfTarget: null, transferTarget: null, zoomTarget: null, historyTarget: null, actionsTarget: null,
  })

  const expandBtn = elements(bar).find(({ type, props }) => type === CapsuleButton && props.label === '展开工具栏')!
  click(button(CapsuleButton(expandBtn.props as Parameters<typeof CapsuleButton>[0]), '展开工具栏'))
  expect(storage.get('edgeless:canvas-panel:top-capsule:collapsed')).toBe('false')
  expect(byClass(renderEditor(), 'editor-capsule')?.props.collapsed).toBe(false)
})

it('renders a sidebar transfer station entry and animates sidebar collapse without unmounting', () => {
  const { renderWorkspace } = openNotebook(1280)
  const workspace = renderWorkspace()
  const sidebar = elements(workspace).find(({ type }) => type === 'aside' && true)!
  expect(sidebar.props.id).toBe('workspace-sidebar')
  expect(sidebar.props['data-collapsed']).toBeUndefined()
  expect(sidebar.props.inert).toBe(false)
  const transferEntry = byClass(sidebar, 'sidebar-transfer-entry')!
  expect(transferEntry).toBeDefined()
  expect(transferEntry.props['aria-expanded']).toBe(false)
  expect(styles).toMatch(/\.sidebar\[data-collapsed=true\]/)
  expect(styles).toMatch(/\.sidebar-inner\s*\{[^}]*transition:/)
})

it('shows live zoom and sends each capsule popover action to the canvas editor', () => {
  const label = '缩放视图 (点击调整)'
  const zoom = CanvasZoom({ target: {} as HTMLElement })
  const { view, trigger } = openPopover(zoom, label)
  expect(trigger().props.children).toBe('120%')
  for (const [text, action] of [
    ['放大 (+)', canvasEditor.zoomIn], ['缩小 (−)', canvasEditor.zoomOut],
    ['重置 100%', canvasEditor.resetZoom], ['适配全部内容', canvasEditor.zoomToFit],
  ] as const) {
    if (!trigger().props['aria-expanded']) click(trigger())
    click(button(view(), text))
    expect(action).toHaveBeenCalledOnce()
    expect(trigger().props['aria-expanded']).toBe(false)
  }
})

it('shows sync in the bottom-left dock while connecting and persists the standalone minimap toggle', () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) })
  const render = instance()
  const Minimap = () => null
  const waiting = render(() => CanvasBottomLeftDock({ syncStatus: 'waiting' }))
  const status = (tree: ReactNode) => elements(tree).find(({ props }) => props.role === 'status')
  expect(status(waiting)?.props).toMatchObject({ title: '连接中…', children: '同步中…' })
  expect(byType(waiting, 'button')).toBeUndefined()
  const dock = () => render(() => CanvasBottomLeftDock({ syncStatus: 'synced', Minimap }))
  expect(status(dock())?.props).toMatchObject({ 'aria-label': '已连接 · 实时同步', children: '已同步' })
  expect(elements(dock()).filter(({ type }) => type === 'button')).toHaveLength(1)
  expect(button(dock(), '显示鹰眼').props['aria-pressed']).toBe(false)
  expect(byType(dock(), Minimap)).toBeUndefined()
  click(button(dock(), '显示鹰眼'))
  expect(byClass(dock(), 'canvas-minimap-card')?.props.id).toBe(button(dock(), '隐藏鹰眼').props['aria-controls'])
  expect(byType(dock(), Minimap)).toBeDefined()
  expect(storage.get('edgeless:canvas:minimap')).toBe('true')
  const reopened = instance()(() => CanvasBottomLeftDock({ syncStatus: 'offline', Minimap }))
  expect(status(reopened)?.props.children).toBe('已断开')
  expect(button(reopened, '隐藏鹰眼').props['aria-pressed']).toBe(true)
  click(button(dock(), '隐藏鹰眼'))
  expect(byType(dock(), Minimap)).toBeUndefined()
  expect(storage.get('edgeless:canvas:minimap')).toBe('false')

  const minimapOnly = instance()(() => CanvasBottomLeftDock({ syncStatus: 'synced', Minimap, showSyncStatus: false }))
  expect(status(minimapOnly)).toBeUndefined()
  expect(button(minimapOnly, '显示鹰眼')).toBeDefined()
  expect(instance()(() => CanvasBottomLeftDock({ syncStatus: 'waiting', showSyncStatus: false }))).toBeNull()
})

it('opens the live paper swatch picker and closes after choosing one of its four backgrounds', () => {
  const { renderEditor } = openNotebook(1024)
  const { view, trigger, label } = openPopover(renderEditor(), '画布背景：点阵')
  expect(byClass(trigger(), 'background-swatch')?.props['data-background']).toBe('dots')
  const menu = view()
  const focus = vi.fn()
  const setTrigger = trigger().props.ref as { current: { focus: typeof focus } }
  setTrigger.current = { focus }
  for (const [label, mode] of [['纯白', 'plain'], ['点阵', 'dots'], ['网格', 'grid'], ['横线', 'lines']] as const) {
    const swatch = button(menu, label)
    expect(swatch.props['aria-pressed']).toBe(mode === notebook.canvasBackground)
    expect(byClass(swatch, 'paper-preview')?.props['data-background']).toBe(mode)
  }
  click(button(menu, '网格'))
  expect(trigger().props).toMatchObject({ 'aria-label': label, 'aria-expanded': false })
  expect(focus).toHaveBeenCalledOnce()
})

it('hides every insert and transfer host in reading mode and keeps export available', async () => {
  const { renderEditor } = openNotebook(1024)
  const editing = renderEditor()
  const documentGroup = elements(editing).find(({ props }) => props['aria-label'] === '笔记本导航')!
  const editingGroup = elements(editing).find(({ props }) => props['aria-label'] === '插入与中转')!
  expect((Children.toArray(documentGroup.props.children as ReactNode).at(-1) as Element).props.className).toContain('capsule-pages-host')
  const editHosts = Children.toArray(editingGroup.props.children as ReactNode) as Element[]
  expect(editHosts[0]?.props.className).toContain('capsule-history-host')
  expect(editHosts.at(-1)?.props.className).toContain('capsule-actions-host')
  for (const [name, host] of [['pagesTarget', byClass(documentGroup, 'capsule-pages-host')!],
    ['historyTarget', editHosts[0]!], ['actionsTarget', editHosts.at(-1)!]] as const) {
    const target = {}
    const setTarget = host.props.ref as (target: unknown) => void
    setTarget(target)
    expect(canvas(renderEditor()).props[name]).toBe(target)
  }
  const pagesTarget = canvas(renderEditor()).props.pagesTarget
  const commandHost = byClass(editing, 'canvas-command-bar')!
  const setCommandTarget = commandHost.props.ref as (target: unknown) => void
  const commandTarget = {}
  setCommandTarget(commandTarget)
  expect(canvas(renderEditor()).props.commandTarget).toBe(commandTarget)

  const mode = elements(editing).find(({ type, props }) => type === CapsuleButton && props.label === '切换到阅读模式')!
  click(button(CapsuleButton(mode.props as Parameters<typeof CapsuleButton>[0]), '切换到阅读模式'))
  const reading = renderEditor()
  expect(canvas(reading).props).toMatchObject({
    readOnly: true, commandTarget: null, pdfTarget: null, transferTarget: null, historyTarget: null, actionsTarget: null,
    pagesTarget,
  })
  expect(byType(reading, 'h1')?.props.children).toBe(notebook.title)
  expect(byClass(reading, 'capsule-pages-host')).toBeDefined()
  expect(elements(reading).find(({ props }) => props['aria-label'] === '插入与中转')).toBeUndefined()
  expect(byClass(reading, 'capsule-zoom-host')).toBeDefined()
  expect(elements(reading).find(({ type, props }) => type === CapsuleButton && props.label === '切换到编辑模式')?.props['aria-pressed']).toBe(true)
  expect(elements(reading).find(({ type, props }) => type === CapsulePopover && props.label === '画布背景：点阵')).toBeDefined()

  const exportCanvas = vi.fn(async (_format: string) => true)
  const registerExport = canvas(reading).props.onExportReady as (action: typeof exportCanvas) => void
  registerExport(exportCanvas)
  for (const format of ['PNG', 'SVG', 'PDF']) {
    const { view, trigger } = openPopover(renderEditor(), '导出画布 (PNG / SVG / PDF)')
    const option = button(view(), `导出 ${format}`)
    expect(option.props.disabled).toBe(false)
    click(option)
    expect(trigger().props['aria-expanded']).toBe(false)
    await Promise.resolve()
  }
  expect(exportCanvas.mock.calls).toEqual([['png'], ['svg'], ['pdf']])
})

it.each([false, true])('shows the active page and switches pages in the capsule (readOnly=%s)', readOnly => {
  const { view, trigger } = openPopover(CanvasPages({ target: {} as HTMLElement, readOnly }), '页面：Page 1')
  const render = instance()
  const list = () => {
    const content = byClass(view(), 'canvas-popover')!.props.children as Element
    return render(() => (content.type as (props: Element['props']) => ReactElement)(content.props))
  }
  const page = (name: string) => elements(list()).find(({ type, props }) => type === 'button' && props.title === name)!
  expect(page('Page 1').props['aria-current']).toBe('page')
  expect(page('Page 2').props['aria-current']).toBeUndefined()
  expect(Boolean(button(list(), '新建页面'))).toBe(!readOnly)
  expect(Boolean(button(list(), '删除页面：Page 2'))).toBe(!readOnly)
  click(page('Page 2'))
  expect(canvasEditor.setCurrentPage).toHaveBeenLastCalledWith('page:two')
  expect(trigger().props['aria-expanded']).toBe(false)
  if (readOnly) return

  click(trigger())
  click(button(list(), '删除页面：Page 2'))
  expect(canvasEditor.deletePage).toHaveBeenCalledWith('page:two')
  expect(trigger().props['aria-expanded']).toBe(false)

  click(trigger())
  click(button(list(), '重命名页面：Page 2'))
  const form = byType(list(), 'form')!
  const input = byType(form, 'input')!
  const change = input.props.onChange as (event: unknown) => void
  change({ target: { value: '  讲义  ' } })
  const submit = byType(list(), 'form')!.props.onSubmit as (event: unknown) => void
  submit({ preventDefault: vi.fn() })
  expect(canvasEditor.updatePage).toHaveBeenCalledWith({ id: 'page:two', name: '讲义' })
  expect(trigger().props['aria-expanded']).toBe(false)

  click(trigger())
  click(button(list(), '新建页面'))
  expect(canvasEditor.createPage).toHaveBeenCalledWith({ id: 'page:new', name: 'Page 3' })
  expect(canvasEditor.setCurrentPage).toHaveBeenLastCalledWith('page:new')
})

it('reacts to available undo and redo and dispatches only enabled history actions', () => {
  vi.stubGlobal('navigator', { platform: 'Win32' })
  const controls = () => elements(CanvasHistory({ target: {} as HTMLElement }))
    .filter(element => element.type === CapsuleButton)
    .map(({ props }) => byType(CapsuleButton(props as Parameters<typeof CapsuleButton>[0]), 'button')!)
  const [disabledUndo, disabledRedo] = controls()
  expect(disabledUndo?.props).toMatchObject({ 'aria-label': '撤销 (Ctrl+Z)', 'aria-disabled': true, onClick: undefined })
  expect(disabledRedo?.props).toMatchObject({ 'aria-label': '重做 (Ctrl+Shift+Z)', 'aria-disabled': true, onClick: undefined })
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  canvasEditor.getCanUndo.mockReturnValueOnce(true)
  canvasEditor.getCanRedo.mockReturnValueOnce(true)
  const [undo, redo] = controls()
  expect(undo?.props).toMatchObject({ 'aria-label': '撤销 (⌘Z)', 'aria-disabled': undefined })
  expect(redo?.props).toMatchObject({ 'aria-label': '重做 (⌘⇧Z)', 'aria-disabled': undefined })
  click(undo!)
  click(redo!)
  expect(canvasEditor.undo).toHaveBeenCalledOnce()
  expect(canvasEditor.redo).toHaveBeenCalledOnce()
})

it('tracks selection and grid snap, executes canvas actions and closes their popover', () => {
  const target = {} as HTMLElement
  const label = '画布操作（复制 / 删除 / 全选 / 网格吸附）'
  canvasEditor.getSelectedShapeIds.mockReturnValueOnce([])
  const empty = openPopover(CanvasActions({ target }), label)
  expect(button(empty.view(), '复制副本').props.disabled).toBe(true)
  expect(button(empty.view(), '删除选中').props.disabled).toBe(true)
  const { view, trigger } = openPopover(CanvasActions({ target }), label)
  expect(button(view(), '网格吸附').props['aria-pressed']).toBe(false)
  for (const text of ['复制副本', '删除选中', '全选本页', '网格吸附']) {
    if (!trigger().props['aria-expanded']) click(trigger())
    click(button(view(), text))
    expect(trigger().props['aria-expanded']).toBe(false)
  }
  expect(canvasEditor.duplicateShapes).toHaveBeenCalledWith(['shape:one'])
  expect(canvasEditor.deleteShapes).toHaveBeenCalledWith(['shape:one'])
  expect(canvasEditor.selectAll).toHaveBeenCalledOnce()
  expect(canvasEditor.updateInstanceState).toHaveBeenLastCalledWith({ isGridMode: true })
  canvasEditor.getInstanceState.mockReturnValueOnce({ isGridMode: true })
  const snapped = openPopover(CanvasActions({ target }), label)
  expect(button(snapped.view(), '网格吸附').props['aria-pressed']).toBe(true)
})

it('dismisses a capsule popover with Escape and restores trigger focus', () => {
  const { renderEditor } = openNotebook(1024)
  const { view, trigger } = openPopover(renderEditor(), '导出画布 (PNG / SVG / PDF)')
  const focus = vi.fn()
  const triggerRef = trigger().props.ref as { current: { focus: typeof focus } }
  triggerRef.current = { focus }
  const keydown = (view() as Element).props.onKeyDown as (event: unknown) => void
  const event = { key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() }
  keydown(event)
  expect(focus).toHaveBeenCalledOnce()
  expect(event.stopPropagation).toHaveBeenCalledOnce()
  expect(trigger().props['aria-expanded']).toBe(false)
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
