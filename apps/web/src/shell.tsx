import type { SessionInfo } from '@edgeless/shared'
import { useQueryClient } from '@tanstack/react-query'
import {
  Archive, BookOpen, Folder, Images, Inbox, Layers2, PanelLeft, Pin, Plus, Settings2,
} from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { api } from './api'
import { Settings, tokensKey } from './settings'
import { TokenDialog } from './token-dialog'

const notebookSections = {
  all: { label: '全部笔记本', icon: BookOpen, empty: '笔记本功能将在下一阶段开放。' },
  pinned: { label: '置顶', icon: Pin, empty: '置顶笔记本将显示在这里。' },
  folders: { label: '文件夹', icon: Folder, empty: '文件夹将显示在这里。' },
  trash: { label: '回收站', icon: Archive, empty: '移入回收站的笔记本将显示在这里。' },
} as const
type NotebookSection = keyof typeof notebookSections
type View = 'notebooks' | 'gallery' | 'settings' | 'drop'

const useLayout = create<{
  sidebarOpen: boolean
  drawerOpen: boolean
  toggleSidebar: () => void
  toggleDrawer: () => void
}>()(set => ({
  sidebarOpen: true,
  drawerOpen: false,
  toggleSidebar: () => set(state => ({ sidebarOpen: !state.sidebarOpen })),
  toggleDrawer: () => set(state => ({ drawerOpen: !state.drawerOpen })),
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

function EmptyState({ icon: Icon, title, children }: {
  icon: typeof BookOpen
  title: string
  children: string
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon size={25} aria-hidden="true" /></div>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  )
}

function DropPlaceholder() {
  return (
    <EmptyState icon={Inbox} title="中转站即将开放">
      这里将支持存放文本、图片和不超过 20 MB 的文件，并拖入画布。
    </EmptyState>
  )
}

export function Shell({ session, onSignOut }: { session: SessionInfo; onSignOut: () => void }) {
  const client = useQueryClient()
  const mobile = useSyncExternalStore(subscribeMobile, isMobile)
  const { sidebarOpen, drawerOpen, toggleSidebar, toggleDrawer } = useLayout()
  const [selected, setSelected] = useState<View | null>(null)
  const [section, setSection] = useState<NotebookSection>('all')
  const [notice, setNotice] = useState(0)
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [creatingToken, setCreatingToken] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)
  const mainPane = useRef<HTMLElement>(null)
  const view = selected === 'drop' && !mobile ? 'notebooks' : selected ?? (mobile ? 'drop' : 'notebooks')
  const notebook = notebookSections[section]
  const title = { notebooks: notebook.label, gallery: '图库', settings: '设置', drop: '中转站' }[view]

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(0), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  function selectNotebook(next: NotebookSection) {
    setSection(next)
    setSelected('notebooks')
  }

  async function createToken(name: string) {
    setCreatingToken(true)
    try {
      const { token } = await api.createToken({ name })
      setCreatedToken(token)
      void client.invalidateQueries({ queryKey: tokensKey })
    } finally {
      setCreatingToken(false)
    }
  }

  return (
    <div className="workspace">
      {!mobile && sidebarOpen && (
        <aside className="sidebar" id="workspace-sidebar">
          <div className="brand"><span className="brand-icon"><Layers2 size={18} aria-hidden="true" /></span>Edgeless</div>
          <button className="button primary" onClick={() => setNotice(value => value + 1)}>
            <Plus size={17} aria-hidden="true" />新建笔记本
          </button>
          <nav className="side-nav" aria-label="工作区">
            {Object.entries(notebookSections).map(([key, { label, icon: Icon }]) => (
              <button className="nav-item" key={key} aria-current={view === 'notebooks' && key === section ? 'page' : undefined}
                onClick={() => selectNotebook(key as NotebookSection)}>
                <Icon size={17} aria-hidden="true" />{label}
              </button>
            ))}
            <div className="sidebar-footer">
              <button className="nav-item" aria-current={view === 'gallery' ? 'page' : undefined} onClick={() => setSelected('gallery')}>
                <Images size={17} aria-hidden="true" />图库
              </button>
              <button className="nav-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => setSelected('settings')}>
                <Settings2 size={17} aria-hidden="true" />设置
              </button>
            </div>
          </nav>
        </aside>
      )}
      <div className="workspace-content">
        <header className="topbar">
          {!mobile && (
            <button className="icon-button" aria-label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
              aria-expanded={sidebarOpen} aria-controls={sidebarOpen ? 'workspace-sidebar' : undefined} onClick={toggleSidebar}>
              <PanelLeft size={19} aria-hidden="true" />
            </button>
          )}
          <h1>{title}</h1>
          {mobile ? (
            <button className="icon-button" aria-label="设置" aria-pressed={view === 'settings'} onClick={() => setSelected('settings')}>
              <Settings2 size={21} aria-hidden="true" />
            </button>
          ) : (
            <button className="button drawer-toggle" aria-expanded={drawerOpen}
              aria-controls={drawerOpen ? 'drop-drawer' : undefined} onClick={toggleDrawer}>
              <Inbox size={17} aria-hidden="true" />中转站
            </button>
          )}
        </header>
        <div className="workspace-body">
          <main ref={mainPane} tabIndex={-1} className={view === 'settings' ? 'main-pane settings-pane' : 'main-pane placeholder-pane'}>
            {view === 'notebooks' && <EmptyState icon={notebook.icon} title={section === 'all' ? '画布即将开放' : notebook.label}>{notebook.empty}</EmptyState>}
            {view === 'gallery' && <EmptyState icon={Images} title="图库即将开放">这里将用于查看和管理图床中的图片。</EmptyState>}
            {view === 'drop' && <DropPlaceholder />}
            {view === 'settings' && (
              <Settings session={session} onSignOut={onSignOut} onCreateToken={createToken}
                creatingToken={creatingToken} nameInput={nameInput} />
            )}
          </main>
          {!mobile && drawerOpen && (
            <aside className="drawer" id="drop-drawer" aria-label="中转站">
              <DropPlaceholder />
            </aside>
          )}
        </div>
        {mobile && (
          <nav className="tab-bar" aria-label="工作区">
            {mobileTabs.map(({ view: tab, label, icon: Icon }) => (
              <button key={tab} aria-current={view === tab ? 'page' : undefined} onClick={() => setSelected(tab)}>
                <Icon size={21} aria-hidden="true" />{label}
              </button>
            ))}
          </nav>
        )}
      </div>
      {notice > 0 && <div className="toast" role="status">新建笔记本功能将在画布开放后可用。</div>}
      {createdToken !== null && (
        <TokenDialog token={createdToken} onClose={() => setCreatedToken(null)}
          restoreFocus={() => (nameInput.current ?? mainPane.current)?.focus()} />
      )}
    </div>
  )
}
