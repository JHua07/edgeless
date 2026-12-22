import type { DropWithAsset, Folder, Notebook } from '@edgeless/shared'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, Archive } from 'lucide-react'
import { Component, lazy, Suspense, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api, HttpError } from '../../api'
import type { InsertCanvasDrop } from '../drops/drop-actions'
import { NotebookActions } from './notebook-actions'
import { notebookKey, useNotebookCache } from './queries'

const NotebookCanvas = lazy(() => import('../canvas/notebook-canvas'))

export function NotebookEditor({
  id, folders, onBack, onRemove, confirmRemove, onUnsyncedRiskChange, onInsertChange, onDropSent, leading, trailing,
}: {
  id: string
  folders: Folder[]
  onBack: () => void
  onRemove: (id: string) => void
  confirmRemove: (id: string) => boolean
  onUnsyncedRiskChange: (hasRisk: boolean) => void
  onInsertChange: (insert: InsertCanvasDrop | null) => void
  onDropSent: (drop: DropWithAsset) => void
  leading?: ReactNode
  trailing?: ReactNode
}) {
  const metadata = useQuery({
    queryKey: notebookKey(id),
    queryFn: ({ signal }) => api.notebook(id, signal),
    refetchInterval: 30_000,
  })
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null)
  const [transferTarget, setTransferTarget] = useState<HTMLDivElement | null>(null)
  const missing = metadata.error instanceof HttpError && metadata.error.status === 404
  const notebook = metadata.isFetchedAfterMount && !missing ? metadata.data : undefined
  const trashed = notebook && notebook.deletedAt !== null

  return (
    <>
      <header className="topbar editor-topbar">
        {leading}
        <button className="button back-button" onClick={onBack}><ArrowLeft size={17} />返回列表</button>
        {notebook && !trashed ? <NotebookTitle notebook={notebook} /> : <h1>{notebook?.title ?? '笔记本'}</h1>}
        {notebook && !trashed && <div className="editor-tools">
          <div ref={setStatusTarget} />
          <div ref={setTransferTarget} />
          <NotebookActions notebook={notebook} folders={folders} editor onRemove={onRemove} confirmRemove={confirmRemove} />
        </div>}
        {trailing}
      </header>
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
        <CanvasBoundary>
          <Suspense fallback={<div className="canvas-message" role="status">正在加载画布工具…</div>}>
            <NotebookCanvas notebookId={id} statusTarget={statusTarget} transferTarget={transferTarget}
              onUnsyncedRiskChange={onUnsyncedRiskChange} onInsertChange={onInsertChange} onDropSent={onDropSent} />
          </Suspense>
        </CanvasBoundary>
      )}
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
