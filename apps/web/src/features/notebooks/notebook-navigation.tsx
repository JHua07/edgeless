import type { Folder, NotebookListQuery } from '@edgeless/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Archive, BookOpen, Ellipsis, Folder as FolderIcon, Pin, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '../../api'
import { foldersKey, useNotebookList } from './queries'
import { WorkspaceDialog } from './workspace-dialog'

export const notebookSections = [
  { view: 'all', label: '全部笔记本', icon: BookOpen },
  { view: 'pinned', label: '置顶', icon: Pin },
  { view: 'trash', label: '回收站', icon: Archive },
] as const

export function NotebookNavigation({ filters, folders, active, setFilters, onCreate, creating, createFailed, foldersFailed, retryFolders }: {
  filters: NotebookListQuery
  folders: Folder[]
  active: boolean
  setFilters: (filters: NotebookListQuery) => void
  onCreate: () => void
  creating: boolean
  createFailed: boolean
  foldersFailed: boolean
  retryFolders: () => void
}) {
  const client = useQueryClient()
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [name, setName] = useState('')
  const createButton = useRef<HTMLButtonElement>(null)
  const tagView = filters.view === 'trash' ? 'trash' : 'all'
  const tagSource = useNotebookList({ view: tagView }, active)
  const tags = [...new Set(tagSource.data?.flatMap(notebook => notebook.tags))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  if (filters.tag && !tags.includes(filters.tag)) tags.unshift(filters.tag)

  const createFolder = useMutation({
    mutationFn: () => api.createFolder({ name }),
    onSuccess: folder => {
      setName('')
      setCreatingFolder(false)
      client.setQueryData<Folder[]>(foldersKey, previous => [...(previous ?? []), folder])
      void client.invalidateQueries({ queryKey: foldersKey })
      setFilters({ view: 'all', folderId: folder.id })
      createButton.current?.focus()
    },
  })

  return (
    <nav className="notebook-navigation" aria-label="笔记本筛选">
      <button className="button primary" disabled={creating} onClick={onCreate}>
        <Plus size={17} aria-hidden="true" />{creating ? '正在新建…' : '新建笔记本'}
      </button>
      {createFailed && <p className="action-error" role="alert">新建失败，请重试。</p>}
      <div className="section-filters">
        {notebookSections.map(({ view, label, icon: Icon }) => (
          <button className="nav-item" key={view}
            aria-current={active && view === filters.view && !filters.folderId && !filters.tag ? 'page' : undefined}
            onClick={() => setFilters({ view })}><Icon size={17} aria-hidden="true" />{label}</button>
        ))}
      </div>
      <div className="navigation-heading">
        <h2>文件夹</h2>
        <button ref={createButton} className="icon-button" aria-label="新建文件夹" title="新建文件夹"
          aria-expanded={creatingFolder} onClick={() => {
            createFolder.reset()
            setCreatingFolder(value => !value)
          }} disabled={createFolder.isPending}><Plus size={16} /></button>
      </div>
      {creatingFolder && (
        <form className="folder-create" onSubmit={event => {
          event.preventDefault()
          if (name.trim()) createFolder.mutate()
        }}>
          <input aria-label="文件夹名称" placeholder="文件夹名称" value={name} autoFocus
            onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && !createFolder.isPending) {
                setCreatingFolder(false)
                createButton.current?.focus()
              }
            }} />
          <button className="button" disabled={!name.trim() || createFolder.isPending}>添加</button>
          {createFolder.isError && <p className="action-error" role="alert">新建文件夹失败，请重试。</p>}
        </form>
      )}
      {foldersFailed && <button className="button" onClick={retryFolders}>重新加载文件夹</button>}
      {folders.map(folder => (
        <FolderRow key={folder.id} folder={folder} selected={active && folder.id === filters.folderId}
          onSelect={() => setFilters({ view: 'all', folderId: folder.id })}
          onDelete={() => {
            if (folder.id === filters.folderId) setFilters({ view: 'all' })
          }} />
      ))}
      {tags.length > 0 && (
        <>
          <div className="navigation-heading"><h2>标签</h2></div>
          <div className="chip-list">
            {tags.map(tag => (
              <button key={tag} className="badge" aria-pressed={active && filters.tag === tag}
                onClick={() => setFilters({ ...filters, tag: active && filters.tag === tag ? undefined : tag })}>
                {tag}
              </button>
            ))}
          </div>
        </>
      )}
    </nav>
  )
}

function FolderRow({ folder, selected, onSelect, onDelete }: {
  folder: Folder
  selected: boolean
  onSelect: () => void
  onDelete: () => void
}) {
  const client = useQueryClient()
  const [mode, setMode] = useState<'menu' | 'rename' | 'delete' | null>(null)
  const [name, setName] = useState(folder.name)
  const trigger = useRef<HTMLButtonElement>(null)
  const mutation = useMutation({
    mutationFn: async () => {
      if (mode === 'delete') await api.deleteFolder(folder.id)
      else await api.updateFolder(folder.id, { name })
    },
    onSuccess: () => {
      setMode(null)
      if (mode === 'delete') {
        onDelete()
        void client.invalidateQueries({ queryKey: ['notebooks'] })
      }
      void client.invalidateQueries({ queryKey: foldersKey })
    },
  })
  return (
    <div className="folder-row">
      <button className="nav-item" aria-current={selected ? 'page' : undefined} onClick={onSelect}>
        <FolderIcon size={16} aria-hidden="true" /><span>{folder.name}</span>
      </button>
      <button ref={trigger} className="icon-button" aria-label={`${folder.name}的操作`} onClick={() => {
        mutation.reset()
        setName(folder.name)
        setMode('menu')
      }}><Ellipsis size={16} /></button>
      {mode && (
        <WorkspaceDialog title={mode === 'delete' ? '删除文件夹' : mode === 'rename' ? '重命名文件夹' : folder.name}
          description={mode === 'delete' ? `删除「${folder.name}」后，其中的笔记本将移至「全部笔记本」。` : undefined}
          busy={mutation.isPending} returnFocus={trigger.current} close={() => setMode(null)}>
          {mode === 'menu' ? (
            <div className="action-list">
              <button className="nav-item" onClick={() => setMode('rename')}>重命名</button>
              <button className="nav-item danger" onClick={() => setMode('delete')}>删除文件夹</button>
            </div>
          ) : (
            <form className="form-stack" onSubmit={event => { event.preventDefault(); mutation.mutate() }}>
              {mode === 'rename' && <label>文件夹名称<input value={name} onChange={event => setName(event.target.value)} required /></label>}
              <div className="dialog-actions">
                <button type="button" className="button" disabled={mutation.isPending} onClick={() => setMode(null)}>取消</button>
                <button className={mode === 'delete' ? 'button danger' : 'button primary'}
                  disabled={mutation.isPending || (mode === 'rename' && !name.trim())}>
                  {mode === 'delete' ? '删除文件夹' : '保存'}
                </button>
              </div>
            </form>
          )}
          {mutation.isError && <p className="action-error" role="alert">操作失败，请重试。</p>}
        </WorkspaceDialog>
      )}
    </div>
  )
}
