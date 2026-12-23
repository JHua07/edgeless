import type { ApiTokenInfo, DropWithAsset, NotebookListQuery, SessionInfo } from '@edgeless/shared'
import { QueryClient, QueryClientProvider, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen, Images, Inbox, PanelLeft, Search, Settings2, X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { api } from './api'
import { syncLabels, syncMessages } from './features/canvas/canvas-bottom-left-dock'
import type { CanvasSyncStatus } from './features/canvas/canvas-bottom-left-dock'
import { BrandMark } from './brand-mark'
import type { InsertCanvasDrop } from './features/drops/drop-actions'
import { dropsKey, focusedDropKey } from './features/drops/drop-state'
import type { DropsState, FocusedDropState } from './features/drops/drop-state'
import { TransferStation } from './features/drops/transfer-station'
import type { FocusedDrop } from './features/drops/transfer-station'
import { useDropsSync } from './features/drops/use-drops-sync'
import { Gallery } from './features/gallery/gallery'
import { assetsKey } from './features/gallery/asset-queries'
import { NotebookEditor } from './features/notebooks/notebook-editor'
import { NotebookList } from './features/notebooks/notebook-list'
import { NotebookNavigation, notebookSections } from './features/notebooks/notebook-navigation'
import { useFolders, useNotebookCache, useNotebookList } from './features/notebooks/queries'
import { ShareTargetInbox } from './features/pwa/share-target-inbox'
import { SearchDialog } from './features/search/search-dialog'
import { Settings, tokensKey } from './settings'
import { TokenDialog } from './token-dialog'
import { subscribeAndroidBack } from './lib/android-native'

type View = 'notebooks' | 'gallery' | 'settings' | 'drop'
type ShellProps = { session: SessionInfo; onSignOut: () => void }

const useLayout = create<{
  sidebarOpen: boolean
  drawerOpen: boolean
  toggleSidebar: () => void
  toggleDrawer: () => void
  openDrawer: () => void
  closeDrawer: () => void
}>()(set => ({
  sidebarOpen: true,
  drawerOpen: false,
  toggleSidebar: () => set(state => ({ sidebarOpen: !state.sidebarOpen })),
  toggleDrawer: () => set(state => ({ drawerOpen: !state.drawerOpen })),
  openDrawer: () => set({ drawerOpen: true }),
  closeDrawer: () => set({ drawerOpen: false }),
}))

const mobileQuery = '(width < 768px)'
function subscribeMobile(callback: () => void) {
  const media = window.matchMedia(mobileQuery)
  media.addEventListener('change', callback)
  return () => media.removeEventListener('change', callback)
}
function isMobile() {
  return window.matchMedia(mobileQuery).matches
}

const mobileTabs = [
  { view: 'drop', label: '中转站', icon: Inbox },
  { view: 'notebooks', label: '笔记本', icon: BookOpen },
  { view: 'gallery', label: '图库', icon: Images },
] as const

const openDialog = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

export function handleAndroidBack({ dismissDrawer, onBack }: {
  dismissDrawer?: () => void
  onBack?: () => void
}) {
  const dialog = document.querySelector(openDialog)
  if (dialog) {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return true
  }
  if (dismissDrawer) {
    dismissDrawer()
    return true
  }
  if (!onBack) return false
  // Reply before a possible native confirmation dialog blocks JavaScript.
  window.setTimeout(onBack, 0)
  return true
}

export function Shell(props: ShellProps) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={client}><Workspace {...props} /></QueryClientProvider>
}

function Workspace({ session, onSignOut }: ShellProps) {
  const client = useQueryClient()
  const mobile = useSyncExternalStore(subscribeMobile, isMobile)
  const { sidebarOpen, drawerOpen, toggleSidebar, toggleDrawer, openDrawer, closeDrawer } = useLayout()
  const [selected, setSelected] = useState<View | null>(null)
  const [filters, setFilters] = useState<NotebookListQuery>({ view: 'all' })
  const [notebookId, setNotebookId] = useState<string | null>(null)
  const [insertOnCanvas, setInsertOnCanvas] = useState<InsertCanvasDrop | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [mainScrolled, setMainScrolled] = useState(false)
  const [focusDrop, setFocusDrop] = useState<FocusedDrop | null>(null)
  const [editorSyncStatus, setEditorSyncStatus] = useState<CanvasSyncStatus | null>(null)
  const searchReturn = useRef<HTMLElement>(null)
  const canvasEditing = useRef<(() => boolean) | null>(null)
  const drops = useDropsSync()
  const { applyEvent } = drops
  const onInsertChange = useCallback((insert: InsertCanvasDrop | null) => setInsertOnCanvas(() => insert), [])
  const onEditingCheckChange = useCallback((check: (() => boolean) | null) => { canvasEditing.current = check }, [])
  const onDropSent = useCallback((drop: DropWithAsset) => applyEvent({ type: 'drop.upsert', drop }), [applyEvent])
  const onShareSent = useCallback((drop: DropWithAsset) => {
    onDropSent(drop)
    if (drop.asset) void client.invalidateQueries({ queryKey: assetsKey })
  }, [client, onDropSent])
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [creatingToken, setCreatingToken] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)
  const mainPane = useRef<HTMLElement>(null)
  const drawerToggleRef = useRef<HTMLButtonElement>(null)
  const drawerCloseRef = useRef<HTMLButtonElement>(null)
  const hasUnsyncedRisk = useRef(false)
  const onUnsyncedRiskChange = useCallback((hasRisk: boolean) => {
    hasUnsyncedRisk.current = hasRisk
  }, [])
  const confirmLeavingCanvas = useCallback(() => !hasUnsyncedRisk.current
    || window.confirm('当前画布可能有未同步的更改，确定离开吗？'), [])
  const dismissDrawer = useCallback(() => {
    closeDrawer()
    setFocusDrop(null)
    drawerToggleRef.current?.focus()
  }, [closeDrawer])

  const openSearch = useCallback((target: HTMLElement | null) => {
    searchReturn.current = target
    setSearchOpen(true)
  }, [])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      if (event.defaultPrevented || event.isComposing || event.repeat || searchOpen || canvasEditing.current?.()) return
      const blocked = 'input, textarea, [contenteditable], [role="dialog"]'
      if (document.activeElement?.closest(blocked) || (event.target instanceof Element && event.target.closest(blocked))) return
      event.preventDefault()
      openSearch(document.activeElement instanceof HTMLElement ? document.activeElement : null)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [openSearch, searchOpen])

  useEffect(() => {
    if (!drawerOpen || searchOpen || (mobile && !notebookId)) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector(openDialog)) dismissDrawer()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobile, notebookId, drawerOpen, dismissDrawer, searchOpen])
  const view = selected === 'drop' && !mobile ? 'notebooks' : selected ?? (mobile ? 'drop' : 'notebooks')
  const showNotebooks = view === 'notebooks'
  const editorId = showNotebooks ? notebookId : null
  const mobileDrawerOpen = mobile && editorId !== null && drawerOpen
  useEffect(() => {
    if (mobileDrawerOpen) drawerCloseRef.current?.focus()
  }, [mobileDrawerOpen])

  const closeEditor = useCallback(() => {
    if (!confirmLeavingCanvas()) return
    setNotebookId(null)
    if (mobile) closeDrawer()
  }, [mobile, closeDrawer, confirmLeavingCanvas])
  useEffect(() => subscribeAndroidBack(() => handleAndroidBack({
    dismissDrawer: mobileDrawerOpen ? dismissDrawer : undefined,
    onBack: editorId ? closeEditor : undefined,
  })), [mobileDrawerOpen, dismissDrawer, editorId, closeEditor])
  const foldersQuery = useFolders(showNotebooks || (!mobile && sidebarOpen))
  const folders = foldersQuery.data ?? []
  const list = useNotebookList(filters, showNotebooks)
  const cache = useNotebookCache()
  const activeFolder = folders.find(folder => folder.id === filters.folderId)
  const section = notebookSections.find(item => item.view === filters.view)
  const listTitle = activeFolder?.name ?? section?.label ?? '笔记本'
  const title = { notebooks: listTitle, gallery: '图库', settings: '设置', drop: '中转站' }[view]
  const createNotebook = useMutation({
    mutationFn: () => api.createNotebook({ folderId: filters.folderId, tags: filters.tag ? [filters.tag] : undefined }),
    onSuccess: async notebook => {
      await cache.save(notebook)
      if (openNotebook(notebook.id)) setFilters(current => ({ ...current, view: 'all' }))
    },
  })

  function confirmRemove(id: string) {
    return id !== editorId || confirmLeavingCanvas()
  }

  function selectView(next: View) {
    if (next === view || !confirmLeavingCanvas()) return
    if (mobile) setNotebookId(null)
    setFocusDrop(null)
    setSelected(next)
  }

  function selectFilters(next: NotebookListQuery) {
    if (!confirmLeavingCanvas()) return
    setFilters(next)
    setNotebookId(null)
    setSelected('notebooks')
  }

  function openNotebook(id: string) {
    if (id === editorId || !confirmLeavingCanvas()) return false
    setNotebookId(id)
    setSelected('notebooks')
    return true
  }

  function closeRemovedNotebook(id: string) {
    setNotebookId(current => current === id ? null : current)
  }

  async function createToken(name: string, scope: ApiTokenInfo['scope']) {
    setCreatingToken(true)
    try {
      const { token } = await api.createToken({ name, scope })
      setCreatedToken(token)
      void client.invalidateQueries({ queryKey: tokensKey })
    } finally {
      setCreatingToken(false)
    }
  }

  const filtersNav = <NotebookNavigation filters={filters} folders={folders} active={showNotebooks}
    setFilters={selectFilters} onCreate={() => createNotebook.mutate()} creating={createNotebook.isPending}
    createFailed={createNotebook.isError} foldersFailed={foldersQuery.isError}
    retryFolders={() => void foldersQuery.refetch()} />
  const sidebarToggle = !mobile && (
    <button className="icon-button" aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
      aria-expanded={sidebarOpen} aria-controls={sidebarOpen ? 'workspace-sidebar' : undefined} onClick={toggleSidebar}>
      <PanelLeft size={19} aria-hidden="true" />
    </button>
  )
  const drawerToggle = !mobile && (
    <button ref={drawerToggleRef} className="button drawer-toggle" aria-expanded={drawerOpen}
      aria-controls={drawerOpen ? 'drop-drawer' : undefined} onClick={toggleDrawer}>
      <Inbox size={17} aria-hidden="true" />中转站
    </button>
  )
  const searchButton = <button className="button workspace-search" type="button" onClick={event => openSearch(event.currentTarget)}>
    <Search size={17} aria-hidden="true" />搜索 <kbd>{/Mac/i.test(navigator.platform) ? '⌘K' : 'Ctrl+K'}</kbd>
  </button>
  const emptyMessage = filters.view === 'trash' ? '回收站为空。'
    : filters.view === 'pinned' ? '暂无符合条件的置顶笔记本。' : '暂无符合条件的笔记本。'
  const listFeedback = list.isPending ? <p className="muted" role="status">正在加载笔记本…</p>
    : list.isError ? <button className="button" onClick={() => void list.refetch()}>重新加载笔记本</button> : null

  return (
    <div className="workspace">
      {!mobile && (
        <aside className="sidebar" id="workspace-sidebar"
          data-collapsed={!sidebarOpen ? 'true' : undefined}
          aria-hidden={!sidebarOpen || undefined}
          inert={!sidebarOpen}>
          <div className="sidebar-inner">
            <div className="brand"><span className="brand-icon"><BrandMark size={22} /></span>Edgeless</div>
            {!editorId && searchButton}
            {filtersNav}
            {showNotebooks && <section className="sidebar-notebooks" aria-label="笔记本列表">
              {listFeedback ?? <NotebookList notebooks={list.data ?? []} folders={folders} compact selected={editorId}
                onOpen={openNotebook} onRemove={closeRemovedNotebook} confirmRemove={confirmRemove} emptyMessage={emptyMessage} />}
            </section>}
            <nav className="side-nav" aria-label="工作区">
              <div className="sidebar-footer">
                <button className="nav-item sidebar-transfer-entry" aria-expanded={drawerOpen}
                  aria-controls={drawerOpen ? 'drop-drawer' : undefined}
                  data-active={drawerOpen ? 'true' : undefined}
                  onClick={toggleDrawer}>
                  <Inbox size={17} aria-hidden="true" />中转站
                </button>
                <button className="nav-item" aria-current={view === 'gallery' ? 'page' : undefined} onClick={() => selectView('gallery')}>
                  <Images size={17} aria-hidden="true" />图库
                </button>
                <button className="nav-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => selectView('settings')}>
                  <Settings2 size={17} aria-hidden="true" />设置
                </button>
                {editorId && editorSyncStatus && (
                  <div className="sidebar-sync-status">
                    <span className="sync-status" data-status={editorSyncStatus} role="status"
                      aria-label={syncMessages[editorSyncStatus]} title={syncMessages[editorSyncStatus]}>
                      {syncLabels[editorSyncStatus]}
                    </span>
                  </div>
                )}
              </div>
            </nav>
          </div>
        </aside>
      )}
      <div className="workspace-content">
        {!editorId && <header className="topbar" data-scrolled={mainScrolled || undefined}>
          {sidebarToggle}
          <h1>{title}{showNotebooks && filters.tag && <span className="badge active">#{filters.tag}</span>}</h1>
          {searchButton}
          {mobile ? <button className="icon-button" aria-label="设置" aria-pressed={view === 'settings'} onClick={() => selectView('settings')}>
            <Settings2 size={21} aria-hidden="true" />
          </button> : drawerToggle}
        </header>}
        <div className="workspace-body">
          <main ref={mainPane} tabIndex={-1} onScroll={event => setMainScrolled(event.currentTarget.scrollTop > 0)}
            className={`main-pane ${editorId ? 'editor-pane' : showNotebooks ? 'notebooks-pane'
            : view === 'settings' ? 'settings-pane' : ''}`}>
            {editorId && <NotebookEditor key={editorId} id={editorId} folders={folders} mobile={mobile} sidebarOpen={sidebarOpen}
              onToggleSidebar={toggleSidebar} onSyncStatusChange={setEditorSyncStatus}
              onOpenSearch={openSearch} onToggleDrawer={toggleDrawer} drawerOpen={drawerOpen} drawerToggleRef={drawerToggleRef}
              onBack={closeEditor} onRemove={closeRemovedNotebook}
              confirmRemove={confirmRemove} onUnsyncedRiskChange={onUnsyncedRiskChange}
              onInsertChange={onInsertChange} onEditingCheckChange={onEditingCheckChange} onDropSent={onDropSent} />}
            {showNotebooks && !editorId && <>
              {(mobile || !sidebarOpen) && filtersNav}
              {listFeedback ?? <NotebookList notebooks={list.data ?? []} folders={folders} onOpen={openNotebook}
                onRemove={closeRemovedNotebook} emptyMessage={emptyMessage} />}
            </>}
            {view === 'gallery' && <Gallery />}
            {view === 'drop' && <TransferStation sync={drops} focusDrop={focusDrop} />}
            {view === 'settings' && (
              <Settings session={session} onSignOut={onSignOut} onCreateToken={createToken}
                creatingToken={creatingToken} nameInput={nameInput} />
            )}
          </main>
          {drawerOpen && (!mobile || editorId !== null) && (
            <aside className={`drawer${editorId && !mobile ? ' drawer-editor' : ''}`} id="drop-drawer" aria-label="中转站">
              <header className="drawer-header">
                <h2>中转站</h2>
                {(mobile || !editorId) && <button type="button" className="icon-button" ref={drawerCloseRef} aria-label="关闭中转站" onClick={dismissDrawer}>
                  <X size={19} aria-hidden="true" />
                </button>}
              </header>
              <TransferStation sync={drops} insertOnCanvas={editorId ? insertOnCanvas : null} focusDrop={focusDrop} />
            </aside>
          )}
        </div>
        {mobile && !editorId && (
          <nav className="tab-bar" aria-label="工作区">
            {mobileTabs.map(({ view: tab, label, icon: Icon }) => (
              <button key={tab} aria-current={view === tab ? 'page' : undefined} onClick={() => selectView(tab)}>
                <Icon size={19} aria-hidden="true" />{label}
              </button>
            ))}
          </nav>
        )}
      </div>
      {createdToken !== null && (
        <TokenDialog token={createdToken} onClose={() => setCreatedToken(null)}
          restoreFocus={() => (nameInput.current ?? mainPane.current)?.focus()} />
      )}
      {searchOpen && <SearchDialog close={() => setSearchOpen(false)} returnFocus={searchReturn.current}
        onNotebook={({ notebook }) => notebook.id === editorId || openNotebook(notebook.id)}
        onDrop={({ drop }) => {
          if (mobile && view !== 'drop') {
            if (!confirmLeavingCanvas()) return false
            setNotebookId(null)
            closeDrawer()
            setSelected('drop')
          } else if (!mobile) openDrawer()
          const state = client.getQueryData<DropsState>(dropsKey)
          client.setQueryData<FocusedDropState>(focusedDropKey, current => ({
            seq: drop.seq,
            drop: state?.deletedSeqs?.includes(drop.seq) ? null
              : state?.items.find(item => item.seq === drop.seq) ?? (current?.seq === drop.seq ? current.drop : drop),
          }))
          setFocusDrop(current => ({ seq: drop.seq, requestId: (current?.requestId ?? 0) + 1 }))
          return true
        }} />}
      <ShareTargetInbox onDropSent={onShareSent} />
    </div>
  )
}
