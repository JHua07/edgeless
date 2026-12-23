import type { CanvasBackground, DropWithAsset, Folder, Notebook } from '@edgeless/shared'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Archive, BookOpen, ChevronDown, ChevronsLeft, ChevronsRight, Download, Ellipsis, History, Inbox, PanelLeft, Pencil, Search } from 'lucide-react'
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { api, HttpError } from '../../api'
import type { CanvasExport, CanvasExportFormat } from '../canvas/canvas-export'
import { CanvasBottomLeftDock, syncMessages } from '../canvas/canvas-bottom-left-dock'
import type { CanvasSyncStatus } from '../canvas/canvas-bottom-left-dock'
import { FloatingCanvasPanel } from '../canvas/floating-canvas-panel'
import { readPanelCollapsed, savePanelCollapsed } from '../canvas/floating-canvas-panel-position'
import type { InsertCanvasDrop } from '../drops/drop-actions'
import { CapsuleButton, CapsulePopover } from './editor-capsule'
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
const exportFormats = ['png', 'svg', 'pdf'] as const

export function NotebookEditor({
  id, folders, mobile, onBack, onRemove, confirmRemove, onUnsyncedRiskChange, onInsertChange, onEditingCheckChange, onDropSent,
  onOpenSearch, onToggleDrawer, drawerOpen, drawerToggleRef, sidebarOpen, onToggleSidebar, onSyncStatusChange,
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
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onSyncStatusChange?: (status: CanvasSyncStatus | null) => void
}) {
  const client = useQueryClient()
  const metadata = useQuery({
    queryKey: notebookKey(id),
    queryFn: ({ signal }) => api.notebook(id, signal),
    refetchInterval: 30_000,
  })
  const [mode, setMode] = useState<'read' | 'edit'>(mobile ? 'read' : 'edit')
  const [capsuleCollapsed, setCapsuleCollapsed] = useState(() => readPanelCollapsed('top-capsule'))
  const [mobileDialog, setMobileDialog] = useState<'menu' | 'history' | null>(null)
  const overflowTrigger = useRef<HTMLButtonElement>(null)
  const [transferTarget, setTransferTarget] = useState<HTMLDivElement | null>(null)
  const [fileInsertTarget, setFileInsertTarget] = useState<HTMLDivElement | null>(null)
  const [commandTarget, setCommandTarget] = useState<HTMLDivElement | null>(null)
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null)
  const [pagesTarget, setPagesTarget] = useState<HTMLDivElement | null>(null)
  const [historyTarget, setHistoryTarget] = useState<HTMLDivElement | null>(null)
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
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
    onSyncStatusChange?.(available ? syncStatus : null)
    return () => onSyncStatusChange?.(null)
  }, [available, syncStatus, onSyncStatusChange])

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
  const searchShortcut = /Mac/i.test(globalThis.navigator?.platform ?? '') ? '⌘K' : 'Ctrl+K'
  const sidebarLabel = sidebarOpen ? '收起侧栏' : '展开侧栏'
  const drawerLabel = drawerOpen ? '关闭中转站' : '打开中转站'
  const backgroundLabel = backgroundOptions.find(([value]) => value === background)?.[1].label

  function exportButtons(close?: () => void) {
    return exportFormats.map(format => <button key={format} type="button" className="button"
      disabled={!exportAction || exporting} onClick={() => {
        close?.()
        void download(format)
      }}>导出 {format.toUpperCase()}</button>)
  }

  const toggleCapsuleCollapsed = () => {
    const next = !capsuleCollapsed
    setCapsuleCollapsed(next)
    savePanelCollapsed('top-capsule', next)
  }

  const collapsedCapsule = Boolean(!mobile && available && capsuleCollapsed)
  const capsuleContents = collapsedCapsule ? <>
    <div className="capsule-group capsule-document" role="group" aria-label="笔记本导航">
      <CapsuleButton label="返回笔记本列表" onClick={onBack}><ArrowLeft size={17} aria-hidden="true" /></CapsuleButton>
      <div className="capsule-title">
        {available && !readOnly ? <NotebookTitle notebook={notebook} />
          : <h1 title={notebook?.title}>{notebook?.title ?? '笔记本'}</h1>}
      </div>
      <div className="capsule-command-host capsule-pages-host" ref={setPagesTarget} />
    </div>
    <div className="capsule-group capsule-workspace" role="group" aria-label="模式与展开">
      <CapsuleButton label={readOnly ? '切换到编辑模式' : '切换到阅读模式'} aria-pressed={readOnly}
        onClick={() => setMode(readOnly ? 'edit' : 'read')}>
        {readOnly ? <Pencil size={17} aria-hidden="true" /> : <BookOpen size={17} aria-hidden="true" />}
      </CapsuleButton>
      <CapsuleButton label="展开工具栏" aria-expanded={false} onClick={toggleCapsuleCollapsed}>
        <ChevronsRight size={17} aria-hidden="true" />
      </CapsuleButton>
    </div>
  </> : <>
    <div className="capsule-group capsule-document" role="group" aria-label="笔记本导航">
      <CapsuleButton label={sidebarLabel} aria-expanded={sidebarOpen}
        aria-controls={sidebarOpen ? 'workspace-sidebar' : undefined} onClick={onToggleSidebar}>
        <PanelLeft size={17} aria-hidden="true" />
      </CapsuleButton>
      <CapsuleButton label="返回笔记本列表" onClick={onBack}><ArrowLeft size={17} aria-hidden="true" /></CapsuleButton>
      <div className="capsule-title">
        {available && !readOnly ? <NotebookTitle notebook={notebook} />
          : <h1 title={notebook?.title}>{notebook?.title ?? '笔记本'}</h1>}
      </div>
      {available && <div className="capsule-command-host capsule-pages-host" ref={setPagesTarget} />}
    </div>
    {showCommands && <div className="capsule-group" role="group" aria-label="插入与中转">
      <div className="capsule-command-host capsule-history-host" ref={setHistoryTarget} />
      <div className="capsule-command-host canvas-file-insert-host" ref={setFileInsertTarget} />
      <div className="capsule-command-host canvas-command-bar" ref={setCommandTarget} />
      <div className="capsule-command-host" ref={setTransferTarget} />
      <div className="capsule-command-host capsule-actions-host" ref={setActionsTarget} />
    </div>}
    {available && <>
      <div className="capsule-group" role="group" aria-label="画布背景与模式">
        <CapsulePopover label={`画布背景：${backgroundLabel}`} className="capsule-paper-options"
          icon={<><span className="paper-preview background-swatch" data-background={background} aria-hidden="true" />
            <ChevronDown size={11} aria-hidden="true" /></>}>
          {close => backgroundOptions.map(([value, { label }]) => <button key={value} type="button" className="button"
            aria-pressed={background === value} disabled={saveBackground.isPending} onClick={() => {
              close()
              if (value !== background) saveBackground.mutate(value)
            }}>
            <span className="paper-preview background-swatch" data-background={value} aria-hidden="true" />{label}
          </button>)}
        </CapsulePopover>
        <CapsuleButton label={readOnly ? '切换到编辑模式' : '切换到阅读模式'} aria-pressed={readOnly}
          onClick={() => setMode(readOnly ? 'edit' : 'read')}>
          {readOnly ? <Pencil size={17} aria-hidden="true" /> : <BookOpen size={17} aria-hidden="true" />}
        </CapsuleButton>
        <div className="capsule-zoom-host" ref={setZoomTarget} />
      </div>
      <div className="capsule-group" role="group" aria-label="导出与笔记本操作">
        <CapsulePopover label="导出画布 (PNG / SVG / PDF)" className="capsule-export-options" align="end"
          icon={<Download size={17} aria-hidden="true" />}>
          {exportButtons}
        </CapsulePopover>
        <SnapshotHistory key={id} notebookId={id} synced={syncStatus === 'synced'} />
        <NotebookActions notebook={notebook} folders={folders} editor onRemove={onRemove} confirmRemove={confirmRemove} />
      </div>
    </>}
    <div className="capsule-group capsule-workspace" role="group" aria-label="全局工作区">
      <CapsuleButton label={`全局搜索 (${searchShortcut})`} aria-keyshortcuts={searchShortcut === '⌘K' ? 'Meta+K' : searchShortcut}
        onClick={event => onOpenSearch(event.currentTarget)}><Search size={17} aria-hidden="true" /></CapsuleButton>
      <CapsuleButton label={drawerLabel} ref={drawerToggleRef} aria-expanded={drawerOpen}
        aria-controls={drawerOpen ? 'drop-drawer' : undefined} onClick={onToggleDrawer}>
        <Inbox size={17} aria-hidden="true" />
      </CapsuleButton>
      {available && <CapsuleButton label="折叠工具栏" aria-expanded={true} onClick={toggleCapsuleCollapsed}>
        <ChevronsLeft size={17} aria-hidden="true" />
      </CapsuleButton>}
    </div>
  </>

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
      </header> : <header className="topbar editor-capsule-header" data-floating={Boolean(available)}>
        {available ? <FloatingCanvasPanel name="top-capsule" className="editor-capsule" collapsed={collapsedCapsule}>{capsuleContents}</FloatingCanvasPanel>
          : <div className="editor-capsule" role="group" aria-label="笔记本工具">{capsuleContents}</div>}
      </header>}
      {mobile && showCommands && <div className="mobile-editor-strip" role="group" aria-label="画布编辑工具">
        <div className="canvas-file-insert-host" ref={setFileInsertTarget} />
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
              <div className="notebook-menu-grid">{exportButtons()}</div>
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
        <CanvasBoundary key={id} fallbackDock={!mobile && <CanvasBottomLeftDock syncStatus="offline" showSyncStatus={!sidebarOpen} />}>
          <Suspense fallback={<>
            <div className="canvas-message" role="status">正在加载画布工具…</div>
            {!mobile && <CanvasBottomLeftDock syncStatus={syncStatus} showSyncStatus={!sidebarOpen} />}
          </>}>
            <NotebookCanvas notebookId={id} title={notebook.title} readOnly={readOnly} showBottomLeftSync={!sidebarOpen}
              transferTarget={showCommands && !collapsedCapsule ? transferTarget : null}
              commandTarget={showCommands && !collapsedCapsule ? commandTarget : null}
              pdfTarget={showCommands && !collapsedCapsule ? fileInsertTarget : null}
              mobile={mobile} zoomTarget={mobile || collapsedCapsule ? null : zoomTarget}
              pagesTarget={mobile ? null : pagesTarget}
              historyTarget={!mobile && showCommands && !collapsedCapsule ? historyTarget : null}
              actionsTarget={!mobile && showCommands && !collapsedCapsule ? actionsTarget : null}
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
      {!mobile && exporting && <div className="toast" role="status">正在导出…</div>}
      {exportFeedback && !(mobile && mobileDialog === 'menu') && <div className="toast" role={exportFeedback.error ? 'alert' : 'status'}>
        {exportFeedback.message}
      </div>}
    </>
  )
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

class CanvasBoundary extends Component<{ children: ReactNode, fallbackDock: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <>
      <div className="canvas-message">
        <p role="alert">画布工具加载失败，请重新加载页面。</p>
        <button className="button" onClick={() => window.location.reload()}>重新加载</button>
      </div>
      {this.props.fallbackDock}
    </>
  }
}
