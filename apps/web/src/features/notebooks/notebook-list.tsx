import type { Folder, Notebook } from '@edgeless/shared'
import { BookOpen, Pin } from 'lucide-react'
import { NotebookActions } from './notebook-actions'

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

export function NotebookList({ notebooks, folders, compact = false, selected, onOpen, onRemove, confirmRemove, emptyMessage }: {
  notebooks: Notebook[]
  folders: Folder[]
  compact?: boolean
  selected?: string | null
  onOpen: (id: string) => void
  onRemove: (id: string) => void
  confirmRemove?: (id: string) => boolean
  emptyMessage: string
}) {
  if (!notebooks.length) return <p className={compact ? 'muted' : 'notebook-empty'}>{emptyMessage}</p>
  return (
    <ul className={compact ? 'quick-notebooks' : 'notebook-grid'}>
      {notebooks.map(notebook => {
        const folder = folders.find(item => item.id === notebook.folderId)
        return (
          <li key={notebook.id} className="notebook-card">
            <button className="notebook-open" aria-current={selected === notebook.id ? 'page' : undefined}
              onClick={() => onOpen(notebook.id)}>
              <span className="notebook-name">
                <BookOpen size={compact ? 15 : 19} aria-hidden="true" />
                <strong>{notebook.title}</strong>
                {notebook.pinned && <Pin size={14} aria-label="已置顶" />}
              </span>
              {(folder || notebook.tags.length > 0) && <span className="chip-list">
                {folder && <span className="badge">{folder.name}</span>}
                {notebook.tags.map(tag => <span className="badge" key={tag}>#{tag}</span>)}
              </span>}
              <time dateTime={new Date(notebook.updatedAt).toISOString()}>{dateFormat.format(notebook.updatedAt)}</time>
            </button>
            <NotebookActions notebook={notebook} folders={folders} onRemove={onRemove} confirmRemove={confirmRemove} />
          </li>
        )
      })}
    </ul>
  )
}
