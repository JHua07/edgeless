import type { Folder, Notebook, UpdateNotebookRequest } from '@edgeless/shared'
import { useMutation } from '@tanstack/react-query'
import { Archive, ChevronRight, Ellipsis, FolderInput, Pencil, Pin, RotateCcw, Tags, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../../api'
import { CapsuleButton } from './editor-capsule'
import { useNotebookCache } from './queries'
import { WorkspaceDialog } from './workspace-dialog'

type Action = 'menu' | 'rename' | 'move' | 'tags' | 'organize' | 'trash' | 'delete'
const actionTitles: Record<Action, string> = {
  menu: '笔记本操作',
  rename: '重命名笔记本',
  move: '移动到文件夹',
  tags: '管理标签',
  organize: '文件夹与标签',
  trash: '移入回收站',
  delete: '彻底删除',
}

export function NotebookActions({ notebook, folders, editor = false, menu, onRemove, confirmRemove }: {
  notebook: Notebook
  folders: Folder[]
  editor?: boolean
  menu?: { children: ReactNode, returnFocus: HTMLElement | null, close: () => void }
  onRemove: (id: string) => void
  confirmRemove?: (id: string) => boolean
}) {
  const [action, setAction] = useState<Action | null>(menu ? 'menu' : null)
  const trigger = useRef<HTMLElement | null>(null)
  const cache = useNotebookCache()
  const trashed = notebook.deletedAt !== null
  const mutation = useMutation({
    mutationFn: async (operation: UpdateNotebookRequest | 'restore' | 'trash' | 'delete') => {
      if (operation === 'trash' || operation === 'delete') {
        await api.deleteNotebook(notebook.id, operation === 'delete')
        onRemove(notebook.id)
        await cache.remove(notebook.id)
      } else {
        await cache.save(operation === 'restore'
          ? await api.restoreNotebook(notebook.id)
          : await api.updateNotebook(notebook.id, operation))
      }
    },
    onSuccess: finishAction,
  })

  function finishAction() {
    setAction(menu ? 'menu' : null)
  }

  function open(next: Action, source: HTMLElement) {
    trigger.current = source
    mutation.reset()
    setAction(next)
  }

  const togglePin = () => mutation.mutate({ pinned: !notebook.pinned })
  const restore = () => mutation.mutate('restore')
  const pinLabel = notebook.pinned ? '取消置顶' : '置顶'
  const busy = mutation.isPending
  const error = mutation.isError && <p className="action-error" role="alert">操作失败，请重试。</p>

  return (
    <>
      {editor && !trashed && (
        <>
          <CapsuleButton label={notebook.pinned ? '取消置顶' : '置顶笔记本'}
            aria-pressed={notebook.pinned} disabled={busy} onClick={togglePin}><Pin size={17} aria-hidden="true" /></CapsuleButton>
          <CapsuleButton label={actionTitles.organize} disabled={busy} aria-haspopup="dialog"
            onClick={event => open('organize', event.currentTarget)}><Tags size={17} aria-hidden="true" /></CapsuleButton>
          <CapsuleButton label={actionTitles.trash} className="capsule-danger" disabled={busy} aria-haspopup="dialog"
            onClick={event => open('trash', event.currentTarget)}><Trash2 size={17} aria-hidden="true" /></CapsuleButton>
        </>
      )}
      {editor && trashed && (
        <>
          <button type="button" className="button primary" disabled={busy} onClick={restore}>恢复笔记本</button>
          <button type="button" className="button danger" disabled={busy}
            onClick={event => open('delete', event.currentTarget)}>彻底删除</button>
        </>
      )}
      {!editor && !menu && (
        <button type="button" className="icon-button notebook-more" aria-label={`${notebook.title}的操作`}
          title={actionTitles.menu} disabled={busy} onClick={event => open('menu', event.currentTarget)}>
          <Ellipsis size={18} />
        </button>
      )}
      {!action && (editor && !trashed && error ? <div className="capsule-action-error">{error}</div> : error)}
      {action && (
        <WorkspaceDialog title={actionTitles[action]} returnFocus={menu?.returnFocus ?? trigger.current} busy={busy}
          close={action === 'menu' && menu ? menu.close : finishAction} description={
            action === 'delete' ? `将永久删除「${notebook.title}」及其中的画布内容。此操作无法撤销。`
              : action === 'trash' ? `将「${notebook.title}」移入回收站后，可在回收站恢复。` : undefined
          }>
          {action === 'menu' && (
            <>
              {menu?.children}
              {menu && <h3 className="notebook-menu-heading">笔记本管理</h3>}
              <div className="action-list">
                {trashed ? (
                  <>
                    <button className="nav-item" disabled={busy} onClick={restore}><RotateCcw size={16} />恢复</button>
                    <button className="nav-item danger" disabled={busy} onClick={() => setAction('delete')}><Trash2 size={16} />彻底删除</button>
                  </>
                ) : (
                  <>
                    <button className="nav-item" disabled={busy} onClick={togglePin}><Pin size={16} />{pinLabel}</button>
                    <button className="nav-item" disabled={busy} onClick={() => setAction('rename')}><Pencil size={16} />重命名<ChevronRight size={15} /></button>
                    {menu ? <button className="nav-item" disabled={busy} onClick={() => setAction('organize')}>
                      <Tags size={16} />文件夹与标签<ChevronRight size={15} />
                    </button> : <>
                      <button className="nav-item" disabled={busy} onClick={() => setAction('move')}><FolderInput size={16} />移动到文件夹<ChevronRight size={15} /></button>
                      <button className="nav-item" disabled={busy} onClick={() => setAction('tags')}><Tags size={16} />管理标签<ChevronRight size={15} /></button>
                    </>}
                    <button className="nav-item danger" disabled={busy} onClick={() => setAction('trash')}><Archive size={16} />移入回收站</button>
                  </>
                )}
              </div>
              {menu && <div className="dialog-actions notebook-menu-close">
                <button type="button" className="button" disabled={busy} onClick={menu.close}>关闭</button>
              </div>}
            </>
          )}
          {(action === 'trash' || action === 'delete') && (
            <div className="dialog-actions">
              <button className="button" disabled={busy} onClick={finishAction}>取消</button>
              <button className="button danger" disabled={busy} onClick={() => {
                if (confirmRemove?.(notebook.id) !== false) mutation.mutate(action)
              }}>{actionTitles[action]}</button>
            </div>
          )}
          {action !== 'menu' && action !== 'trash' && action !== 'delete' && (
            <NotebookFields key={action} action={action} notebook={notebook} folders={folders} busy={busy}
              save={changes => mutation.mutate(changes)} cancel={finishAction} />
          )}
          {error}
        </WorkspaceDialog>
      )}
    </>
  )
}

function NotebookFields({ action, notebook, folders, busy, save, cancel }: {
  action: 'rename' | 'move' | 'tags' | 'organize'
  notebook: Notebook
  folders: Folder[]
  busy: boolean
  save: (changes: UpdateNotebookRequest) => void
  cancel: () => void
}) {
  const [title, setTitle] = useState(notebook.title)
  const [folder, setFolder] = useState(notebook.folderId ?? '')
  const [tags, setTags] = useState(notebook.tags)
  const [tagInput, setTagInput] = useState('')
  const showFolder = action === 'move' || action === 'organize'
  const showTags = action === 'tags' || action === 'organize'

  return (
    <form className="form-stack" onSubmit={event => {
      event.preventDefault()
      const changes: UpdateNotebookRequest = {}
      if (action === 'rename') changes.title = title.trim()
      if (showFolder && folder !== (notebook.folderId ?? '')) changes.folderId = folder || null
      if (showTags) {
        const next = [...new Set([...tags, tagInput.trim()].filter(Boolean))]
        if (next.length !== notebook.tags.length || next.some((tag, index) => tag !== notebook.tags[index])) {
          changes.tags = next
        }
      }
      if (Object.keys(changes).length) save(changes)
      else cancel()
    }}>
      {action === 'rename' && <label>笔记本名称<input value={title} onChange={event => setTitle(event.target.value)} required /></label>}
      {showFolder && (
        <label>文件夹
          <select value={folder} onChange={event => setFolder(event.target.value)}>
            <option value="">无文件夹</option>
            {folder && !folders.some(item => item.id === folder) && <option value={folder}>当前文件夹</option>}
            {folders.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      )}
      {showTags && (
        <div className="tag-editor">
          <label>添加标签<input value={tagInput} onChange={event => setTagInput(event.target.value)} /></label>
          <button type="button" className="button" disabled={!tagInput.trim() || busy} onClick={() => {
            setTags(current => [...new Set([...current, tagInput.trim()])])
            setTagInput('')
          }}>添加</button>
          {tags.length > 0 && <div className="chip-list">
            {tags.map(tag => <button type="button" className="badge" key={tag} aria-label={`移除标签 ${tag}`}
              onClick={() => setTags(current => current.filter(value => value !== tag))}>{tag} ×</button>)}
          </div>}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={cancel} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy || (action === 'rename' && !title.trim())}>保存</button>
      </div>
    </form>
  )
}
