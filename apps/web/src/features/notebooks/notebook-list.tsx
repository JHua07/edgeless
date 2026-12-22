import type { Folder, Notebook } from '@edgeless/shared'
import { ArrowUpRight, BookOpen, Pin } from 'lucide-react'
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
              {!compact && <span className="notebook-preview paper-preview" data-background={notebook.canvasBackground ?? 'plain'}>
                {notebook.pinned && <span className="notebook-pin"><Pin size={12} aria-label="已置顶" /></span>}
              </span>}
              <span className="notebook-card-details">
                <span className="notebook-name">
                  <BookOpen size={compact ? 15 : 18} aria-hidden="true" />
                  <strong>{notebook.title}</strong>
                  {compact && notebook.pinned && <Pin size={14} aria-label="已置顶" />}
                </span>
                {(folder || notebook.tags.length > 0) && <span className="chip-list">
                  {folder && <span className="badge">{folder.name}</span>}
                  {notebook.tags.map(tag => <span className="badge" key={tag}>#{tag}</span>)}
                </span>}
                <span className="notebook-card-footer">
                  <time dateTime={new Date(notebook.updatedAt).toISOString()}>{dateFormat.format(notebook.updatedAt)}</time>
                  {!compact && <ArrowUpRight className="notebook-open-cue" size={15} aria-hidden="true" />}
                </span>
              </span>
            </button>
            <NotebookActions notebook={notebook} folders={folders} onRemove={onRemove} confirmRemove={confirmRemove} />
          </li>
        )
      })}
    </ul>
  )
}
