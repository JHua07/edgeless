import type { CanvasBackground, DropWithAsset, Folder, Notebook } from '@edgeless/shared'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Archive, BookOpen, ChevronDown, ChevronUp, Download, Ellipsis, History, Inbox, Pencil, Search } from 'lucide-react'
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { api, HttpError } from '../../api'
import type { CanvasExport, CanvasExportFormat } from '../canvas/canvas-export'
import type { CanvasSyncStatus } from '../canvas/notebook-canvas'
import type { InsertCanvasDrop } from '../drops/drop-actions'
import { NotebookActions } from './notebook-actions'
import { notebookKey, notebookListsKey, useNotebookCache } from './queries'
import { SnapshotHistory, SnapshotHistoryDialog, snapshotRestoreKey } from './snapshot-history'

const NotebookCanvas = lazy(() => import('../canvas/notebook-canvas'))
const backgroundOptions = [
  ['plain', { label: '纯白' }],
  ['dots', { label: '点阵' }],
  ['grid', { label: '网格' }],
  ['lines', { label: '横线' }],
] as const satisfies readonly [CanvasBackground, { label: string }][]
const syncMessages = {
  synced: '已连接 · 实时同步',
  saving: '正在同步更改…',
  waiting: '连接中…',
  offline: '已断开，未同步更改可能会丢失',
} satisfies Record<CanvasSyncStatus, string>
const syncLabels = { synced: '已同步', saving: '同步中…', waiting: '同步中…', offline: '已断开' }
const exportFormats = ['png', 'svg', 'pdf'] as const
const ribbonTabs = [
  { id: 'home', label: '开始' },
  { id: 'insert', label: '插入' },
  { id: 'page', label: '页面' },
  { id: 'file', label: '文件' },
] as const
type RibbonTab = typeof ribbonTabs[number]['id']

export function NotebookEditor({
  id, folders, mobile, onBack, onRemove, confirmRemove, onUnsyncedRiskChange, onInsertChange, onEditingCheckChange, onDropSent,
  onOpenSearch, onToggleDrawer, drawerOpen, drawerToggleRef, leading, trailing,
}: {
  id: string
  folders: Folder[]
  mobile: boolean
  onBack: () => void
  onRemove: (id: string) => void
  confirmRemove: (id: string) => boolean
  onUnsyncedRiskChange: (hasRisk: boolean) => void
  onInsertChange: (insert: InsertCanvasDrop | null) => void
  onEditingCheckChange: (check: (() => boolean) | null) => void
  onDropSent: (drop: DropWithAsset) => void
  onOpenSearch: (target: HTMLElement | null) => void
  onToggleDrawer: () => void
  drawerOpen: boolean
  drawerToggleRef: Ref<HTMLButtonElement>
  leading?: ReactNode
  trailing?: ReactNode
}) {
  const client = useQueryClient()
  const metadata = useQuery({
    queryKey: notebookKey(id),
    queryFn: ({ signal }) => api.notebook(id, signal),
    refetchInterval: 30_000,
  })
  const [mode, setMode] = useState<'read' | 'edit'>(mobile ? 'read' : 'edit')
  const [activeTab, setActiveTab] = useState<RibbonTab>('home')
  const [ribbonCollapsed, setRibbonCollapsed] = useState(false)
  const exportMenuRef = useRef<HTMLDetailsElement>(null)
  const [mobileDialog, setMobileDialog] = useState<'menu' | 'history' | null>(null)
  const overflowTrigger = useRef<HTMLButtonElement>(null)
  const [transferTarget, setTransferTarget] = useState<HTMLDivElement | null>(null)
  const [commandTarget, setCommandTarget] = useState<HTMLDivElement | null>(null)
  const [syncStatus, setSyncStatus] = useState<CanvasSyncStatus>('waiting')
  const [exportAction, setExportAction] = useState<CanvasExport | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportFeedback, setExportFeedback] = useState<{ message: string, error?: boolean } | null>(null)
  const onExportReady = useCallback((action: CanvasExport | null) => setExportAction(() => action), [])
  const [restoreNotice, setRestoreNotice] = useState(false)
  const localRestore = useIsMutating({ mutationKey: snapshotRestoreKey(id) }) > 0
  const lastGeneration = useRef<{ id: string, value: number }>(null)
  const missing = metadata.error instanceof HttpError && metadata.error.status === 404
  const notebook = metadata.isFetchedAfterMount && !missing ? metadata.data : undefined
  const trashed = notebook && notebook.deletedAt !== null
  const available = notebook && !trashed
  const readOnly = mode === 'read'
  const showCommands = available && !readOnly
  const ribbonId = `notebook-ribbon-${id}`
  const ribbonVisible = Boolean(available) && !ribbonCollapsed
  const showCommandTargets = showCommands && (mobile || (ribbonVisible && (activeTab === 'home' || activeTab === 'insert')))
  const syncMessage = syncMessages[syncStatus]
  const generation = notebook?.restoreGeneration
  const saveBackground = useMutation({
    mutationFn: (canvasBackground: CanvasBackground) => api.updateNotebook(id, { canvasBackground }),
    onSuccess: async updated => {
      const queryKey = notebookKey(id)
      await client.cancelQueries({ queryKey, exact: true }, { revert: false })
      client.setQueryData<Notebook>(queryKey, current => current && {
        ...current, canvasBackground: updated.canvasBackground, updatedAt: Math.max(current.updatedAt, updated.updatedAt),
      })
      void client.invalidateQueries({ queryKey: notebookListsKey })
    },
  })
  const background = saveBackground.isPending ? saveBackground.variables : notebook?.canvasBackground ?? 'plain'
  const { isError: backgroundError, reset: resetBackground } = saveBackground

  useEffect(() => {
    if (generation === undefined) return
    const previous = lastGeneration.current
    lastGeneration.current = { id, value: generation }
    if (previous?.id === id && generation > previous.value && !localRestore) setRestoreNotice(true)
  }, [id, generation, localRestore])

  useEffect(() => {
    if (!restoreNotice) return
    const timer = window.setTimeout(() => setRestoreNotice(false), 5_000)
    return () => window.clearTimeout(timer)
  }, [restoreNotice])

  useEffect(() => {
    if (!backgroundError) return
    const timer = window.setTimeout(resetBackground, 4_000)
    return () => window.clearTimeout(timer)
  }, [backgroundError, resetBackground])

  useEffect(() => {
    if (!exportFeedback) return
    const timer = window.setTimeout(() => setExportFeedback(null), 5_000)
    return () => window.clearTimeout(timer)
  }, [exportFeedback])

  useEffect(() => {
    if (mobile) return
    function closeExportMenu() {
      if (exportMenuRef.current?.open) exportMenuRef.current.open = false
    }
    window.addEventListener('resize', closeExportMenu)
    return () => window.removeEventListener('resize', closeExportMenu)
  }, [mobile])

  function changeRibbonMode(next: 'edit' | 'read') {
    setMode(next)
    if (next === 'read' && activeTab === 'insert') setActiveTab('page')
  }

  function selectRibbonTab(tab: RibbonTab) {
    setActiveTab(tab)
    setRibbonCollapsed(false)
  }

  async function download(format: CanvasExportFormat) {
    if (!exportAction || exporting) return
    setExportFeedback(null)
    setExporting(true)
    try {
      if (!await exportAction(format)) setExportFeedback({ message: '画布还是空的，添加内容后即可导出。' })
    } catch {
      setExportFeedback({ message: '导出失败，请稍后重试。', error: true })
    } finally {
      setExporting(false)
    }
  }

  const modeToggle = <button type="button" className={`button editor-mode-toggle${readOnly ? ' editor-mode-enter' : ''}`}
    title={readOnly ? '切换到编辑模式' : '切换到阅读模式'} onClick={() => setMode(readOnly ? 'edit' : 'read')}>
    {readOnly ? <Pencil size={15} aria-hidden="true" /> : <BookOpen size={15} aria-hidden="true" />}
    {readOnly ? '编辑' : '阅读'}
  </button>
  const exportButtons = exportFormats.map(format => <button key={format} type="button" className={mobile ? 'button' : 'ribbon-btn'}
    disabled={!exportAction || exporting} onClick={event => {
      const menu = event.currentTarget.closest('details')
      if (menu) {
        menu.open = false
        menu.querySelector('summary')?.focus()
      }
      void download(format)
    }}>导出 {format.toUpperCase()}</button>)
  const history = <SnapshotHistory key={id} notebookId={id} synced={syncStatus === 'synced'} />
  const ribbonToggleLabel = ribbonCollapsed ? '展开功能区' : '收起功能区'

  return (
    <>
      {mobile ? <header className="topbar editor-topbar editor-topbar-mobile">
        <button type="button" className="icon-button" onClick={onBack} aria-label="返回列表" title="返回列表">
          <ArrowLeft size={19} aria-hidden="true" />
        </button>
        <div className="mobile-editor-identity">
          {available && <span className="sync-status sync-status-dot" data-status={syncStatus}
            role="status" aria-label={syncMessage} title={syncMessage} />}
          <h1 title={notebook?.title}>{notebook?.title ?? '笔记本'}</h1>
        </div>
        <div className="mobile-editor-controls">
          {available && modeToggle}
          <button type="button" className="icon-button drawer-toggle" ref={drawerToggleRef} onClick={onToggleDrawer}
            aria-label="中转站" title="中转站" aria-expanded={drawerOpen} aria-controls={drawerOpen ? 'drop-drawer' : undefined}>
            <Inbox size={18} aria-hidden="true" />
          </button>
          {available && <button type="button" className="icon-button" ref={overflowTrigger} onClick={() => setMobileDialog('menu')}
            aria-label="更多操作" title="更多操作" aria-haspopup="dialog">
            <Ellipsis size={19} aria-hidden="true" />
          </button>}
        </div>
      </header> : <header className="topbar editor-topbar editor-ribbon">
        <div className="ribbon-chrome-wrap">
          <div className="ribbon-chrome" data-expanded={ribbonVisible}>
            <div className="ribbon-doc">
              {leading}
              <button type="button" className="icon-button" aria-label="返回列表" title="返回列表" onClick={onBack}>
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <span className="ribbon-sep" aria-hidden="true" />
              <div className="ribbon-title">
                {available && !readOnly ? <NotebookTitle notebook={notebook} />
                  : <h1 title={notebook?.title}>{notebook?.title ?? '笔记本'}</h1>}
              </div>
              {available && <span className="ribbon-sync sync-status" data-status={syncStatus} role="status"
                aria-label={syncMessage} title={syncMessage}>
                <span className="ribbon-sync-label" aria-hidden="true">{syncLabels[syncStatus]}</span>
                <span className="sr-only">{syncMessage}</span>
              </span>}
            </div>
            {available && <div className="ribbon-tabs" role="tablist" aria-label="功能区">
              {ribbonTabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`${ribbonId}-${tab.id}`}
                aria-selected={activeTab === tab.id} aria-controls={ribbonId} tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => selectRibbonTab(tab.id)} onKeyDown={event => {
                  const count = ribbonTabs.length
                  const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }
                  if (!Object.hasOwn(next, event.key)) return
                  const tab = ribbonTabs[next[event.key as keyof typeof next]]
                  if (!tab) return
                  event.preventDefault()
                  selectRibbonTab(tab.id)
                  event.currentTarget.ownerDocument.getElementById(`${ribbonId}-${tab.id}`)?.focus()
                }}>{tab.label}</button>)}
            </div>}
            <div className="ribbon-quick">
              {available && <div className="ribbon-mode-switch" role="group" aria-label="画布模式">
                <button type="button" aria-pressed={!readOnly} onClick={() => changeRibbonMode('edit')}>编辑</button>
                <button type="button" aria-pressed={readOnly} onClick={() => changeRibbonMode('read')}>阅读</button>
              </div>}
              {trailing}
              {available && <button type="button" className="icon-button" aria-label={ribbonToggleLabel} title={ribbonToggleLabel}
                aria-expanded={ribbonVisible} aria-controls={ribbonId} onClick={() => setRibbonCollapsed(!ribbonCollapsed)}>
                {ribbonCollapsed ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronUp size={15} aria-hidden="true" />}
              </button>}
            </div>
          </div>
        </div>
        {available && <div className="ribbon-panel" id={ribbonId} role="tabpanel" aria-labelledby={`${ribbonId}-${activeTab}`}
          aria-hidden={!ribbonVisible} data-expanded={ribbonVisible}>
          {ribbonVisible && <div className="ribbon-bar" data-tab={activeTab} onScroll={() => {
            if (exportMenuRef.current?.open) exportMenuRef.current.open = false
          }}>
            {showCommandTargets && <div className="ribbon-group canvas-command-bar" ref={setCommandTarget} role="group" aria-label="插入" />}
            {showCommandTargets && <div className="ribbon-group" ref={setTransferTarget} role="group" aria-label="中转" />}
            {activeTab === 'insert' && readOnly && <div className="ribbon-group">
              <span className="muted">编辑模式下可插入内容</span>
              <button type="button" className="ribbon-btn" onClick={event => {
                changeRibbonMode('edit')
                event.currentTarget.ownerDocument.getElementById(`${ribbonId}-insert`)?.focus()
              }}>切换到编辑模式</button>
            </div>}
            {activeTab === 'home' && <div className="ribbon-group">
              <label className="canvas-background-picker ribbon-btn">
                <span className="paper-preview background-swatch" data-background={background} aria-hidden="true" />
                <span>背景</span>
                <select aria-label="背景" value={background} disabled={saveBackground.isPending} onChange={event => {
                  saveBackground.mutate(event.currentTarget.value as CanvasBackground)
                }}>
                  {backgroundOptions.map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <ChevronDown size={12} aria-hidden="true" />
              </label>
            </div>}
            {activeTab === 'page' && <>
              <div className="ribbon-group" role="group" aria-label="画布背景">
                {backgroundOptions.map(([value, { label }]) => <button key={value} type="button" className="ribbon-btn"
                  aria-pressed={background === value} disabled={saveBackground.isPending} onClick={() => saveBackground.mutate(value)}>
                  <span className="paper-preview background-swatch" data-background={value} aria-hidden="true" />{label}
                </button>)}
              </div>
              <div className="ribbon-group" role="group" aria-label="查看模式">
                <button type="button" className="ribbon-btn" aria-pressed={!readOnly} onClick={() => changeRibbonMode('edit')}>编辑模式</button>
                <button type="button" className="ribbon-btn" aria-pressed={readOnly} onClick={() => changeRibbonMode('read')}>阅读模式</button>
              </div>
              <div className="ribbon-group">
                <span className="sync-status" data-status={syncStatus}>{syncMessage}</span>
                {history}
              </div>
            </>}
            {activeTab === 'home' && <div className="ribbon-group" role="group" aria-label="文件">
              <details className="canvas-export-menu" ref={exportMenuRef} onToggle={event => positionExportOptions(event.currentTarget)}
                onBlur={event => {
                  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
                }} onKeyDown={event => {
                  if (event.key === 'Escape' && event.currentTarget.open) {
                    event.preventDefault()
                    event.currentTarget.open = false
                    event.currentTarget.querySelector('summary')?.focus()
                  }
                }}>
                <summary className="ribbon-btn"><Download size={15} aria-hidden="true" />
                  {exporting ? '正在导出…' : '导出'}<ChevronDown size={12} aria-hidden="true" /></summary>
                <div className="canvas-export-options">{exportButtons}</div>
              </details>
              {history}
            </div>}
            {activeTab === 'file' && <>
              <div className="ribbon-group" role="group" aria-label="导出">{exportButtons}</div>
              <div className="ribbon-group" role="group" aria-label="版本">{history}</div>
            </>}
            {(activeTab === 'home' || activeTab === 'file') && <div className="ribbon-group" role="group" aria-label="文档管理">
              <NotebookActions notebook={notebook} folders={folders} editor onRemove={onRemove} confirmRemove={confirmRemove} />
            </div>}
          </div>}
        </div>}
      </header>}
      {mobile && showCommands && <div className="mobile-editor-strip" role="group" aria-label="画布编辑工具">
        <div ref={setCommandTarget} />
        <div ref={setTransferTarget} />
      </div>}
      {mobile && available && mobileDialog === 'menu' && <NotebookActions notebook={notebook} folders={folders}
        onRemove={onRemove} confirmRemove={confirmRemove} menu={{
          returnFocus: overflowTrigger.current,
          close: () => setMobileDialog(null),
          children: <>
            <div className="sync-status" data-status={syncStatus} role="status">{syncMessage}</div>
            <section className="notebook-menu-section">
              <h3 className="notebook-menu-heading">画布背景</h3>
              <div className="notebook-menu-grid notebook-background-grid">
                {backgroundOptions.map(([value, { label }]) => <button key={value} type="button" className="button"
                  aria-pressed={background === value} disabled={saveBackground.isPending} onClick={() => saveBackground.mutate(value)}>
                  <span className="paper-preview background-swatch" data-background={value} aria-hidden="true" />{label}
                </button>)}
              </div>
            </section>
            <section className="notebook-menu-section">
              <h3 className="notebook-menu-heading">导出画布</h3>
              <div className="notebook-menu-grid">{exportButtons}</div>
              {exporting && <p role="status">正在导出…</p>}
              {exportFeedback && <p role={exportFeedback.error ? 'alert' : 'status'}
                className={exportFeedback.error ? 'action-error' : undefined}>{exportFeedback.message}</p>}
            </section>
            <div className="action-list notebook-menu-section">
              <button type="button" className="nav-item" onClick={() => setMobileDialog('history')}>
                <History size={16} aria-hidden="true" />历史版本
              </button>
              <button type="button" className="nav-item" onClick={() => {
                setMobileDialog(null)
                onOpenSearch(overflowTrigger.current)
              }}><Search size={16} aria-hidden="true" />搜索</button>
            </div>
          </>,
        }} />}
      {mobile && available && mobileDialog === 'history' && <SnapshotHistoryDialog notebookId={id}
        trigger={overflowTrigger.current} close={() => setMobileDialog(null)} synced={syncStatus === 'synced'} />}
      {!notebook ? (
        <div className="canvas-message">
          {metadata.isError ? (
            <>
              <p role="alert">{missing ? '找不到此笔记本。' : '无法加载笔记本。'}</p>
              {!missing && <button className="button" onClick={() => void metadata.refetch()}>重试</button>}
            </>
          ) : <p role="status">正在加载笔记本…</p>}
        </div>
      ) : trashed ? (
        <div className="canvas-message">
          <span className="empty-icon"><Archive size={24} aria-hidden="true" /></span>
          <h2>笔记本已移入回收站</h2>
          <p className="muted">恢复后即可继续编辑画布。</p>
          <div className="dialog-actions">
            <NotebookActions notebook={notebook} folders={folders} editor onRemove={onRemove} />
          </div>
        </div>
      ) : (
        <CanvasBoundary key={id}>
          <Suspense fallback={<div className="canvas-message" role="status">正在加载画布工具…</div>}>
            <NotebookCanvas notebookId={id} title={notebook.title} readOnly={readOnly}
              transferTarget={showCommandTargets ? transferTarget : null} commandTarget={showCommandTargets ? commandTarget : null}
              restoreGeneration={notebook.restoreGeneration} initialViewport={notebook.viewport}
              initialViewportSeq={notebook.viewportSeq ?? 0} canvasBackground={background}
              onSyncStatusChange={setSyncStatus} onExportReady={onExportReady}
              onUnsyncedRiskChange={onUnsyncedRiskChange} onInsertChange={onInsertChange}
              onEditingCheckChange={onEditingCheckChange} onDropSent={onDropSent} />
          </Suspense>
        </CanvasBoundary>
      )}
      {restoreNotice && <div className="toast" role="status">其他设备已回滚历史版本，画布已刷新</div>}
      {backgroundError && <div className="toast" role="alert">背景保存失败，请重试。</div>}
      {exportFeedback && !(mobile && mobileDialog === 'menu') && <div className="toast" role={exportFeedback.error ? 'alert' : 'status'}>
        {exportFeedback.message}
      </div>}
    </>
  )
}

function positionExportOptions(menu: HTMLDetailsElement) {
  if (!menu.open) return
  const summary = menu.querySelector('summary')
  const options = menu.querySelector<HTMLElement>('.canvas-export-options')
  if (!summary || !options) return
  // A fixed panel escapes the scrollable ribbon while staying in the details focus order.
  const { left, bottom } = summary.getBoundingClientRect()
  const barBottom = menu.closest('.ribbon-bar')?.getBoundingClientRect().bottom ?? bottom
  options.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - options.offsetWidth - 8))}px`
  options.style.top = `${barBottom + 4}px`
}

function NotebookTitle({ notebook }: { notebook: Notebook }) {
  const cache = useNotebookCache()
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const save = useMutation({
    mutationFn: (title: string) => api.updateNotebook(notebook.id, { title }),
    onSuccess: async updated => {
      await cache.save(updated)
      setDraft(null)
    },
  })
  return (
    <div className="editor-title">
      <input aria-label="笔记本标题" title={notebook.title} readOnly={save.isPending}
        value={draft ?? notebook.title} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            cancelled.current = true
            event.currentTarget.blur()
          }
        }}
        onBlur={() => {
          if (save.isPending) return
          const title = draft?.trim()
          if (!cancelled.current && title && title !== notebook.title) save.mutate(title)
          else {
            save.reset()
            setDraft(null)
          }
          cancelled.current = false
        }} />
      {save.isError && <p className="action-error" role="alert">标题保存失败，请重试。</p>}
    </div>
  )
}

class CanvasBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="canvas-message">
        <p role="alert">画布工具加载失败，请重新加载页面。</p>
        <button className="button" onClick={() => window.location.reload()}>重新加载</button>
      </div>
    )
  }
}
