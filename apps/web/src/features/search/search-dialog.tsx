import type { SearchDropHit, SearchNotebookHit, SearchResponse, SearchScope } from '@edgeless/shared'
import { BookOpen, File, Image, Search, Text, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { formatTime } from '../../lib/files'
import { WorkspaceDialog } from '../notebooks/workspace-dialog'

const scopes: { value: SearchScope; label: string }[] = [
  { value: 'all', label: '全部' }, { value: 'notebooks', label: '笔记本' }, { value: 'drops', label: '中转站' },
]
const matchLabels = { title: '标题', content: '内容', both: '标题与内容' }
const dropKinds = { text: [Text, '文本'], image: [Image, '图片'], file: [File, '文件'] } as const

export function SearchDialog({ close, returnFocus, onNotebook, onDrop }: {
  close: () => void
  returnFocus: HTMLElement | null
  onNotebook: (hit: SearchNotebookHit) => boolean
  onDrop: (hit: SearchDropHit) => boolean
}) {
  const [input, setInput] = useState('')
  const [scope, setScope] = useState<SearchScope>('all')
  const [attempt, setAttempt] = useState(0)
  const query = input.trim()
  const key = JSON.stringify([query, scope, attempt])
  const [result, setResult] = useState<{ key: string; data?: SearchResponse }>()
  const current = result?.key === key ? result : undefined

  useEffect(() => {
    if (!query) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void api.search(query, scope, undefined, controller.signal).then(data => {
        if (!controller.signal.aborted) setResult({ key, data })
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key })
      })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [key, query, scope])

  return <WorkspaceDialog title="搜索" returnFocus={returnFocus} close={close}>
    <button type="button" className="icon-button dialog-close" aria-label="关闭搜索" onClick={close}>
      <X size={19} aria-hidden="true" />
    </button>
    <div className="search-palette">
      <label className="search-field"><Search size={18} aria-hidden="true" />
        <input autoFocus value={input} maxLength={200} onChange={event => {
          const value = event.target.value
          if (!value.trim()) {
            setResult(undefined)
            setAttempt(current => current + 1)
          }
          setInput(value)
        }}
          placeholder="搜索笔记本和中转站" aria-label="搜索关键词" />
      </label>
      <div className="chip-list" aria-label="搜索范围">
        {scopes.map(({ value, label }) => <button key={value} type="button" className="badge"
          aria-pressed={scope === value} onClick={() => setScope(value)}>{label}</button>)}
      </div>
      {query && !current && <p className="muted" role="status">正在搜索…</p>}
      {current && !current.data && <p className="error inline-status" role="alert">
        搜索失败。<button type="button" className="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
      </p>}
      {current?.data && <div className="search-results">
        {!current.data.notebooks.length && !current.data.drops.length && <p className="muted" role="status">没有匹配的结果。</p>}
        {current.data.notebooks.length > 0 && <section aria-label="笔记本结果">
          <h3>笔记本</h3>
          <ul>{current.data.notebooks.map(hit => <li key={hit.notebook.id}>
            <button className="search-hit" onClick={() => { if (onNotebook(hit)) close() }}>
              <BookOpen size={17} aria-hidden="true" />
              <span className="search-hit-copy">
                <strong>{hit.notebook.title || '未命名笔记本'}</strong>
                {hit.snippet && <span className="muted">{hit.snippet}</span>}
                <time className="muted">{formatTime(hit.notebook.updatedAt)}</time>
              </span>
              <span className="badge">{matchLabels[hit.matchedIn]}</span>
            </button>
          </li>)}</ul>
        </section>}
        {current.data.drops.length > 0 && <section aria-label="中转站结果">
          <h3>中转站</h3>
          <ul>{current.data.drops.map(hit => {
            const [Icon, label] = dropKinds[hit.drop.kind]
            return <li key={hit.drop.seq}>
              <button className="search-hit" onClick={() => { if (onDrop(hit)) close() }}>
                <Icon size={17} aria-hidden="true" />
                <span className="search-hit-copy">
                  <strong>{hit.drop.fileName ?? hit.drop.asset?.originalName ?? (label === '文本' ? hit.snippet || label : label)}</strong>
                  {hit.snippet && (hit.drop.kind !== 'text' || hit.drop.fileName) && <span className="muted">{hit.snippet}</span>}
                  <time className="muted">{formatTime(hit.drop.createdAt)}</time>
                </span>
                <span className="badge">{label}</span>
              </button>
            </li>
          })}</ul>
        </section>}
      </div>}
    </div>
  </WorkspaceDialog>
}
