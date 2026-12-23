import { EDGELESS_FILE_SHAPE_TYPE, EDGELESS_PDF_PAGE_SHAPE_TYPE } from '@edgeless/shared'
import type { Asset, DropWithAsset, Notebook } from '@edgeless/shared'
import { readFileSync } from 'node:fs'
import { Children, isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { createShapeId, HTMLContainer, PageRecordType } from 'tldraw'
import type { TLShape } from 'tldraw'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { maxAssetSize } from '../../lib/files'
import { Shell } from '../../shell'
import { findOrUploadAsset } from '../canvas/asset-store'
import { CanvasBottomLeftDock } from '../canvas/canvas-bottom-left-dock'
import { CanvasCommandButton } from '../canvas/canvas-command-button'
import { CanvasTransfer } from '../canvas/canvas-transfer'
import { FloatingCanvasPanel } from '../canvas/floating-canvas-panel'
import { CanvasActions, CanvasHistory, CanvasPages, CanvasZoom } from '../canvas/canvas-navigation'
import { settleFileUpload } from '../canvas/edgeless-file-shape'
import { PdfImportDialog } from '../canvas/shapes/pdf/pdf-dialog'
import { EdgelessPdfPageShapeUtil } from '../canvas/shapes/pdf/pdf-shape'
import { sendExistingAsset } from '../drops/drop-actions'
import { assetsKey } from '../gallery/asset-queries'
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
const hooks = vi.hoisted(() => ({
  nextSlot: null as null | ((init: () => unknown) => [unknown, (value: unknown) => void]),
  effects: null as null | Array<() => void | (() => void)>,
}))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (value: unknown) => hooks.nextSlot!(() => typeof value === 'function' ? value() : value),
  useRef: (value: unknown) => hooks.nextSlot!(() => ({ current: value }))[0],
  useEffect: (effect: () => void | (() => void)) => { hooks.effects?.push(effect) },
  useEffectEvent: (callback: unknown) => callback,
  useLayoutEffect: () => {},
  useId: () => 'test-popover',
  useCallback: (callback: unknown) => callback,
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}))
const canvasEditor = vi.hoisted(() => ({
  getZoomLevel: vi.fn(() => 1.195), zoomIn: vi.fn(), zoomOut: vi.fn(), resetZoom: vi.fn(), zoomToFit: vi.fn(),
  getPages: vi.fn(() => [{ id: 'page:one', name: 'Page 1' }, { id: 'page:two', name: 'Page 2' }]),
  getCurrentPageId: vi.fn(() => 'page:one'), setCurrentPage: vi.fn(), createPage: vi.fn(),
  updatePage: vi.fn(), deletePage: vi.fn(), markHistoryStoppingPoint: vi.fn(), options: { maxPages: 12, maxFilesAtOnce: 8 },
  getCanUndo: vi.fn(() => false), getCanRedo: vi.fn(() => false), undo: vi.fn(), redo: vi.fn(),
  getSelectedShapeIds: vi.fn(() => ['shape:one']), duplicateShapes: vi.fn(), deleteShapes: vi.fn(),
  isIn: vi.fn(() => true), selectAll: vi.fn(), getInstanceState: vi.fn(() => ({ isGridMode: false })),
  updateInstanceState: vi.fn(),
  getIsReadonly: vi.fn(() => false), getEditingShapeId: vi.fn(),
  getContainer: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  getViewportPageBounds: () => ({ center: { x: 500, y: 400 } }),
  getShape: vi.fn<() => TLShape | undefined>(), toggleLock: vi.fn(), updateShape: vi.fn(),
  run: vi.fn((fn: () => void, _options?: object) => fn()),
  createShape: vi.fn(), createShapes: vi.fn(), select: vi.fn(), putExternalContent: vi.fn(),
  registerExternalContentHandler: vi.fn<(type: string, handler: null | ((content: { files: File[], point: { x: number, y: number } }) => Promise<void>)) => void>(),
  sideEffects: { registerAfterChangeHandler: vi.fn<(type: string, handler: (prev: object, next: object, source: string) => void) => () => void>(() => () => {}) },
}))
const feedback = vi.hoisted(() => ({ toasts: { addToast: vi.fn() }, client: { invalidateQueries: vi.fn() }, insertImages: vi.fn() }))
vi.mock('tldraw', async importOriginal => ({
  ...await importOriginal<typeof import('tldraw')>(),
  useEditor: () => canvasEditor,
  useValue: (_: string, getValue: () => unknown) => getValue(),
  PageRecordType: { createId: () => 'page:new' },
  useToasts: () => feedback.toasts,
  useTranslation: () => (key: string) => key,
  defaultHandleExternalFileContent: feedback.insertImages,
}))
vi.mock('../canvas/asset-store', () => ({ findOrUploadAsset: vi.fn() }))
vi.mock('../canvas/edgeless-file-shape', () => ({ cardSizeForFile: () => ({ w: 210, h: 78 }), settleFileUpload: vi.fn() }))
vi.mock('../canvas/shapes/pdf/pdf-dialog', () => ({ PdfImportDialog: () => null }))
vi.mock('../drops/drop-actions', async importOriginal => ({
  ...await importOriginal<typeof import('../drops/drop-actions')>(), sendExistingAsset: vi.fn(),
}))
vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (element: ReactNode) => element,
}))
vi.mock('zustand', () => ({ create: () => (initialize: () => unknown) => () => initialize() }))
vi.mock('@tanstack/react-query', () => ({
  QueryClient: class {},
  QueryClientProvider: () => null,
  useQueryClient: () => feedback.client,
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

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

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
  vi.stubGlobal('localStorage', { getItem: () => 'true' })
  const { renderEditor } = openNotebook(767)
  click(button(renderEditor(), '编辑'))
  const editing = renderEditor()
  expect(canvas(editing).props.readOnly).toBe(false)
  expect(canvas(editing).props).toMatchObject({ mobile: true, pagesTarget: null, historyTarget: null, actionsTarget: null })
  const strips = elements(editing).filter(({ props }) => props.className === 'mobile-editor-strip')
  expect(strips).toHaveLength(1)
  const fileHost = byClass(strips[0], 'canvas-file-insert-host')!
  const setTarget = fileHost.props.ref as (target: unknown) => void
  const target = {}
  setTarget(target)
  expect(canvas(renderEditor()).props.pdfTarget).toBe(target)
  expect(styles).toMatch(/\.mobile-editor-strip\s*\{[^}]*flex-wrap:\s*nowrap;\s*overflow-x:\s*auto/)
  click(button(editing, '阅读'))
  const reading = renderEditor()
  expect(canvas(reading).props.readOnly).toBe(true)
  expect(byClass(reading, 'mobile-editor-strip')).toBeUndefined()
})

function renderComponent<P>(root: ReactNode, component: (props: P) => ReactElement) {
  return component(byType(root, component)!.props as P)
}

function mountFileCommands(width: number) {
  const mobile = width < 768
  const { renderEditor } = openNotebook(width)
  if (mobile) click(button(renderEditor(), '编辑'))
  const target = {} as HTMLElement
  const host = byClass(renderEditor(), 'canvas-file-insert-host')!
  const setTarget = host.props.ref as (target: HTMLElement) => void
  setTarget(target)
  expect(canvas(renderEditor()).props.pdfTarget).toBe(target)

  const onInsertChange = vi.fn()
  const onDropSent = vi.fn()
  const render = instance()
  const view = () => render(() => CanvasTransfer({
    mobile, pdfTarget: target, transferTarget: null, onInsertChange, onDropSent, onEditingCheckChange: vi.fn(),
  }))
  hooks.effects = []
  try {
    view()
    for (const effect of hooks.effects) {
      const dispose = effect()
      if (dispose) onTestFinished(dispose)
    }
  } finally {
    hooks.effects = null
  }
  const fileHandler = canvasEditor.registerExternalContentHandler.mock.lastCall![1]!
  canvasEditor.putExternalContent.mockImplementation(fileHandler)
  return { view, onInsertChange, onDropSent }
}

function chooseFiles(input: Element, ...files: File[]) {
  const currentTarget = { files, value: files[0]?.name }
  const change = input.props.onChange as (event: { currentTarget: typeof currentTarget }) => Promise<void> | void
  const result = change({ currentTarget })
  expect(currentTarget.value).toBe('')
  return result
}

it.each([375, 1280])('opens the standalone image picker beside the document picker at %i px', async width => {
  const { view } = mountFileCommands(width)
  const commands = elements(view()).filter(({ type }) => type === CanvasCommandButton)
  expect(commands.map(({ props }) => props.label)).toEqual(['插入文档 / PDF（贴纸与窗口预览）', '插入图片', '拆分 PDF 逐页批注'])
  const imageInput = elements(view()).find(({ type, props }) => type === 'input' && props.accept === 'image/*')!
  expect(imageInput.props).toMatchObject({ type: 'file', multiple: true, hidden: true, disabled: false })
  const openPicker = vi.fn()
  const inputRef = imageInput.props.ref as { current: { click: typeof openPicker } }
  inputRef.current = { click: openPicker }
  function imageButton() {
    const command = elements(view()).find(({ type, props }) => type === CanvasCommandButton && props.label === '插入图片')!
    const rendered = renderComponent(command, CanvasCommandButton)
    return button(width < 768 ? rendered : renderComponent(rendered, CapsuleButton), '插入图片')
  }
  click(imageButton())
  expect(openPicker).toHaveBeenCalledOnce()
  const image = new File(['image'], 'photo.png', { type: 'image/png' })
  const oversized = new File([], 'large.png', { type: 'image/png' })
  Object.defineProperty(oversized, 'size', { value: maxAssetSize + 1 })
  const text = new File([], 'notes.txt', { type: 'text/plain' })
  await chooseFiles(imageInput, image, oversized, text)
  expect(feedback.toasts.addToast).toHaveBeenCalledWith({ title: '「notes.txt」不是图片文件。', severity: 'error' })
  expect(feedback.toasts.addToast).toHaveBeenCalledWith({ title: '「large.png」超过 20 MiB。', severity: 'error' })
  expect(feedback.insertImages).toHaveBeenCalledWith(canvasEditor, { files: [image], point: { x: 500, y: 400 } }, expect.any(Object))
  expect(canvasEditor.createShapes).not.toHaveBeenCalled()
  expect(feedback.client.invalidateQueries).not.toHaveBeenCalled()
  const [type, onAssetChange] = canvasEditor.sideEffects.registerAfterChangeHandler.mock.lastCall!
  expect(type).toBe('asset')
  onAssetChange({ type: 'image', meta: {} }, { type: 'image', meta: { edgelessAssetId: 'image-1' } }, 'user')
  expect(feedback.client.invalidateQueries).toHaveBeenCalledWith({ queryKey: assetsKey })

  canvasEditor.getIsReadonly.mockReturnValueOnce(true)
  expect(imageButton().props).toMatchObject(width < 768 ? { disabled: true } : { 'aria-disabled': true, onClick: undefined })
  canvasEditor.getIsReadonly.mockReturnValueOnce(true)
  await chooseFiles(imageInput, image)
  expect(feedback.insertImages).toHaveBeenCalledOnce()
})

it('inserts PDFs and other documents as stickers and opens the page splitter only from its own picker', async () => {
  const { view, onInsertChange, onDropSent } = mountFileCommands(1280)
  const pdf = new File(['%PDF-'], 'notes.pdf', { type: 'application/pdf' })
  const docx = new File(['document'], 'notes.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  function asset(file: File): Asset {
    return {
      id: file.name, sha256: '0'.repeat(64), originalName: file.name, mime: file.type, size: file.size,
      width: null, height: null, storageKey: file.name, previewKey: null, thumbKey: null, visibility: 'private',
      publicSlug: null, createdAt: 1,
    }
  }
  const pdfAsset = asset(pdf)
  const docxAsset = asset(docx)
  function drop(asset: Asset, seq: number): DropWithAsset {
    return {
      seq, clientId: 'device', kind: 'file', status: 'ready', textContent: null, assetId: asset.id, deviceLabel: null,
      pinned: false, createdAt: 1, deletedAt: null, asset, fileName: asset.originalName, fileSize: asset.size,
    }
  }
  const pdfDrop = drop(pdfAsset, 1)
  const docxDrop = drop(docxAsset, 2)
  vi.mocked(findOrUploadAsset).mockResolvedValueOnce(pdfAsset).mockResolvedValueOnce(docxAsset)
  vi.mocked(sendExistingAsset).mockResolvedValueOnce(pdfDrop).mockResolvedValueOnce(docxDrop)
  const documentPicker = elements(view()).find(({ type, props }) => type === 'input' && String(props.accept).includes('.docx'))!
  expect(documentPicker.props).toMatchObject({ multiple: true, hidden: true })
  expect(String(documentPicker.props.accept).split(',')).toEqual(expect.arrayContaining(['.pdf', '.md', '.xlsx', '.pptx', '.json', '.tsv']))
  await chooseFiles(documentPicker, pdf, docx)
  expect(byType(view(), PdfImportDialog)).toBeUndefined()
  expect(canvasEditor.createShapes).toHaveBeenCalledOnce()
  const [shapes] = canvasEditor.createShapes.mock.lastCall!
  expect(shapes).toEqual([pdf, docx].map(file => expect.objectContaining({
    type: EDGELESS_FILE_SHAPE_TYPE, props: expect.objectContaining({ fileName: file.name, displayMode: 'sticker' }),
  })))
  expect(canvasEditor.select).toHaveBeenCalledWith(shapes[0].id, shapes[1].id)
  expect(settleFileUpload).toHaveBeenCalledWith(canvasEditor, shapes[0].id, pdfAsset)
  expect(settleFileUpload).toHaveBeenCalledWith(canvasEditor, shapes[1].id, docxAsset)
  for (const item of [pdfDrop, docxDrop]) {
    expect(sendExistingAsset).toHaveBeenCalledWith(item.asset, 'file')
    expect(onDropSent).toHaveBeenCalledWith(item)
  }
  const [insert] = onInsertChange.mock.lastCall!
  insert(pdfDrop)
  expect(canvasEditor.createShape).toHaveBeenCalledWith(expect.objectContaining({
    type: EDGELESS_FILE_SHAPE_TYPE, x: 395, y: 361,
    props: expect.objectContaining({ w: 210, h: 78, status: 'ready', assetId: pdfAsset.id, displayMode: 'sticker' }),
  }))

  const splitPicker = elements(view()).find(({ type, props }) => type === 'input' && props.accept === '.pdf,application/pdf')!
  await chooseFiles(splitPicker, pdf)
  expect(byType(view(), PdfImportDialog)?.props.request).toMatchObject({ file: pdf })
  expect(findOrUploadAsset).toHaveBeenCalledTimes(2)
})

it('shows the PDF lock state and confirms lock and unlock, including when unlocking needs to bypass the shape lock', () => {
  const util = EdgelessPdfPageShapeUtil.prototype
  const id = createShapeId('pdf')
  let shape: Extract<TLShape, { type: typeof EDGELESS_PDF_PAGE_SHAPE_TYPE }> = {
    id, typeName: 'shape', type: EDGELESS_PDF_PAGE_SHAPE_TYPE, parentId: PageRecordType.createId('notebook'),
    index: 'a1' as TLShape['index'], x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { ...util.getDefaultProps(), fileName: 'notes.pdf' },
  }
  canvasEditor.getShape.mockImplementation(() => shape)
  onTestFinished(() => { canvasEditor.getShape.mockReset() })
  canvasEditor.toggleLock.mockImplementationOnce(() => { shape = { ...shape, isLocked: true } })
  canvasEditor.updateShape.mockImplementationOnce(({ isLocked }) => { shape = { ...shape, isLocked } })
  const render = instance()
  const view = () => {
    const card = util.component(shape) as Element
    return render(() => (card.type as (props: Element['props']) => ReactElement)(card.props))
  }
  expect(button(view(), '锁定').props['aria-pressed']).toBe(false)
  click(button(view(), '锁定'))
  expect(canvasEditor.markHistoryStoppingPoint).toHaveBeenLastCalledWith('lock PDF page')
  expect(canvasEditor.toggleLock).toHaveBeenLastCalledWith([id])
  expect(byType(view(), HTMLContainer)?.props['data-locked']).toBe('true')
  expect(byClass(view(), 'pdf-lock-badge')).toBeDefined()
  expect(button(view(), '解锁').props['aria-pressed']).toBe(true)
  expect(feedback.toasts.addToast).toHaveBeenLastCalledWith({ title: '已锁定 PDF 页面（可直接在上方批注）', severity: 'info' })

  click(button(view(), '解锁'))
  expect(canvasEditor.markHistoryStoppingPoint).toHaveBeenLastCalledWith('unlock PDF page')
  expect(canvasEditor.toggleLock).toHaveBeenCalledTimes(2)
  expect(canvasEditor.run).toHaveBeenCalledWith(expect.any(Function), { ignoreShapeLock: true })
  expect(canvasEditor.updateShape).toHaveBeenCalledWith({ id, type: EDGELESS_PDF_PAGE_SHAPE_TYPE, isLocked: false })
  expect(byType(view(), HTMLContainer)?.props['data-locked']).toBeUndefined()
  expect(byClass(view(), 'pdf-lock-badge')).toBeUndefined()
  expect(feedback.toasts.addToast).toHaveBeenLastCalledWith({ title: '已解锁 PDF 页面（可自由拖动位置）', severity: 'info' })
  const canvasStyles = readFileSync(new URL('../canvas/canvas-shapes.css', import.meta.url), 'utf8')
  expect(canvasStyles).toMatch(/\.canvas-pdf-page \.pdf-page-bar,\s*\.canvas-pdf-page \.pdf-page-actions,\s*\.canvas-pdf-page \.pdf-page-actions \.canvas-card-action\s*\{\s*pointer-events: all !important;/)
})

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
