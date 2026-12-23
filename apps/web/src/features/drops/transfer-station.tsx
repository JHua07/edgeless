import type { Asset, DropWithAsset } from '@edgeless/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Download, Eye, Move, Pin, Send, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, FormEvent } from 'react'
import { api, publicAssetUrl } from '../../api'
import { classifyDocument, documentBadge, isDocumentCardKind, isGlancePreviewable, loadPdfThumbnail } from '../../lib/document-preview'
import { assetMarkdown, fileIcon, formatBytes, formatTime, maxAssetSize } from '../../lib/files'
import { GlancePreview } from '../../lib/glance-preview'
import { assetsKey, refreshDropAssets, usePublicImageOrigin } from '../gallery/asset-queries'
import { initDeviceDrop, sendDropFile } from './drop-actions'
import type { InsertCanvasDrop } from './drop-actions'
import { dropDragType, dropFiltersKey, focusedDropKey } from './drop-state'
import type { FocusedDropState } from './drop-state'
import type { useDropsSync } from './use-drops-sync'

const filters = [
  ['all', '全部'], ['text', '文本'], ['image', '图片'], ['file', '文件'], ['pinned', '置顶'],
] as const
const progressKey = ['drop-upload-progress'] as const
const initialProgress: Record<number, number> = {}
const maxTextLength = 200_000
const uploadQueues = new WeakMap<QueryClient, { active: number; pending: (() => void)[] }>()

function enqueueUpload(client: QueryClient, upload: () => Promise<boolean>) {
  let queue = uploadQueues.get(client)
  if (!queue) {
    queue = { active: 0, pending: [] }
    uploadQueues.set(client, queue)
  }
  const sharedQueue = queue
  return new Promise<boolean>(resolve => {
    function start() {
      sharedQueue.active++
      void upload().then(resolve, () => resolve(false)).finally(() => {
        sharedQueue.active--
        sharedQueue.pending.shift()?.()
      })
    }
    if (sharedQueue.active < 2) start()
    else sharedQueue.pending.push(start)
  })
}

export type FocusedDrop = { seq: number; requestId: number }

export function TransferStation({ sync, insertOnCanvas, focusDrop }: {
  sync: ReturnType<typeof useDropsSync>
  insertOnCanvas?: InsertCanvasDrop | null
  focusDrop?: FocusedDrop | null
}) {
  const client = useQueryClient()
  const [filter, setFilter] = useState<(typeof filters)[number][0]>('all')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [preview, setPreview] = useState<Asset | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const textInput = useRef<HTMLTextAreaElement>(null)
  const highlighted = useRef<HTMLLIElement>(null)
  const [dismissedFocus, setDismissedFocus] = useState<number>()
  const activeFocus = focusDrop?.requestId === dismissedFocus ? null : focusDrop
  const { data: focused } = useQuery<FocusedDropState>({ queryKey: focusedDropKey, enabled: false })
  const target = activeFocus?.seq === focused?.seq ? focused?.drop : null
  useEffect(() => {
    if (activeFocus) setFilter('all')
  }, [activeFocus])
  const origin = usePublicImageOrigin()
  const filtered = useQuery({
    queryKey: [...dropFiltersKey, filter],
    queryFn: ({ signal }) => api.drops(
      filter === 'pinned' ? { pinned: true } : filter === 'all' ? {} : { kind: filter }, signal,
    ),
    enabled: filter !== 'all',
  })
  const { data: progress = initialProgress } = useQuery({
    queryKey: progressKey, queryFn: () => initialProgress, enabled: false,
  })
  const visible = filter === 'all' ? sync.items
    : (filtered.data?.items ?? []).filter(drop => !sync.deletedSeqs?.includes(drop.seq))
  const items = target && filter === 'all' && !visible.some(drop => drop.seq === target.seq) ? [target, ...visible] : visible
  const targetSeq = target?.seq
  useEffect(() => {
    if (targetSeq !== undefined && filter === 'all') highlighted.current?.scrollIntoView({ block: 'nearest' })
  }, [activeFocus, filter, targetSeq])
  const textTooLong = draft.length > maxTextLength

  const report = (message: string, error = false) => setFeedback({ message, error })
  const upsert = (drop: DropWithAsset) => sync.applyEvent({ type: 'drop.upsert', drop })

  async function sendText(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim() || textTooLong || sending) return
    setSending(true)
    try {
      const { drop } = await initDeviceDrop({ kind: 'text', textContent: draft })
      upsert(drop)
      setDraft(current => current === draft ? '' : current)
      report('文本已发送')
    } catch {
      report('文本发送失败，请重试。', true)
    } finally {
      setSending(false)
    }
  }

  function setProgress(seq: number, percent: number | null) {
    client.setQueryData(progressKey, (current: Record<number, number> = {}) => {
      const next = { ...current }
      if (percent === null) delete next[seq]
      else next[seq] = percent
      return next
    })
  }

  async function uploadFile(file: File) {
    let seq: number | undefined
    try {
      return await sendDropFile(file, upsert, (uploadSeq, percent) => {
        seq = uploadSeq
        setProgress(uploadSeq, percent)
      })
    } finally {
      void client.invalidateQueries({ queryKey: assetsKey })
      if (seq !== undefined) setProgress(seq, null)
    }
  }

  async function uploadFiles(files: File[]) {
    const accepted = files.filter(file => file.size <= maxAssetSize)
    const skipped = files.length - accepted.length
    const sizeError = skipped ? `${skipped} 个文件超过 20 MiB，无法上传。` : ''
    if (skipped) report(sizeError, true)
    if (!accepted.length) return
    const results = await Promise.all(accepted.map(file => enqueueUpload(client, () => uploadFile(file))))
    const uploaded = results.filter(Boolean).length
    const failed = results.length - uploaded
    const summary = failed ? `已上传 ${uploaded} 个文件，${failed} 个上传失败。` : `已上传 ${uploaded} 个文件。`
    report(sizeError + summary, Boolean(skipped || failed))
  }

  function paste(event: ClipboardEvent<HTMLElement>) {
    const files = Array.from(event.clipboardData.files)
    if (files.length) {
      event.preventDefault()
      event.stopPropagation()
      void uploadFiles(files)
    } else if (event.target !== textInput.current) {
      const text = event.clipboardData.getData('text/plain')
      if (!text.trim()) return
      event.preventDefault()
      event.stopPropagation()
      setDraft(text)
      textInput.current?.focus()
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      report('已复制')
    } catch {
      report('复制失败，请检查浏览器的剪贴板权限。', true)
    }
  }

  async function makePublic(asset: Asset) {
    try {
      const updated = await api.updateAsset(asset.id, { visibility: 'public' })
      const currentOrigin = origin.data === undefined ? (await origin.refetch()).data : origin.data
      refreshDropAssets(client, updated.id, updated)
      void client.invalidateQueries({ queryKey: assetsKey })
      const url = currentOrigin === undefined ? null : publicAssetUrl(updated, currentOrigin)
      if (url) await copy(url)
      else report('已转公开图床，无法获取外链，请前往图库复制。', true)
    } catch {
      report('无法转公开图床，请重试。', true)
    }
  }

  return (
    <section className="transfer-station" aria-label="中转站内容" onPaste={paste} tabIndex={0}>
      <form className="drop-compose" onSubmit={event => void sendText(event)}>
        <textarea ref={textInput} rows={1} aria-label="发送文本" placeholder="输入或粘贴文本" value={draft}
          aria-invalid={textTooLong} aria-describedby={textTooLong ? 'drop-text-limit' : undefined}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }} />
        <button className="button primary" type="submit" disabled={!draft.trim() || textTooLong || sending}>
          <Send size={15} aria-hidden="true" />发送
        </button>
      </form>
      {textTooLong && <p id="drop-text-limit" className="error" role="alert">文本超过 200,000 字符，请缩短后再发送。</p>}
      <div className="file-drop-zone" data-dragging={dragging}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setDragging(true)
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={event => {
          if (!event.dataTransfer.files.length) return
          event.preventDefault()
          setDragging(false)
          void uploadFiles(Array.from(event.dataTransfer.files))
        }}>
        <input ref={picker} type="file" multiple hidden onChange={event => {
          void uploadFiles(Array.from(event.currentTarget.files ?? []))
          event.currentTarget.value = ''
        }} />
        <button className="button" onClick={() => picker.current?.click()}><Upload size={16} />选择文件（≤20 MB）</button>
        <span className="muted">也可拖放或粘贴文件</span>
      </div>
      <div className="chip-list" aria-label="筛选中转站">
        {filters.map(([id, title]) => <button key={id} className="badge" aria-pressed={filter === id}
          onClick={() => {
            setFilter(id)
            setDismissedFocus(focusDrop?.requestId)
          }}>{title}</button>)}
      </div>
      {sync.connection === 'offline' && <p className="muted" role="status">实时连接已断开，正在重连…</p>}
      {feedback && <p className={feedback.error ? 'error' : 'copy-message'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      {(filter === 'all' ? sync.failed : filtered.isError) && <div className="inline-status">
        <p className="error" role="alert">加载中转站失败。</p>
        <button className="button" onClick={() => filter === 'all' ? sync.retry() : void filtered.refetch()}>重试</button>
      </div>}
      {(filter === 'all' ? sync.loading : filtered.isPending) && <p className="muted" role="status">正在加载…</p>}
      {!items.length && !(filter === 'all' ? sync.loading || sync.failed : filtered.isPending || filtered.isError)
        && <p className="muted">暂无符合条件的内容。</p>}
      <ul className="drop-list">
        {items.map(drop => <DropCard key={drop.seq} drop={drop} progress={progress[drop.seq]} origin={origin.data}
          highlightRef={drop.seq === target?.seq ? highlighted : undefined}
          onCopy={value => void copy(value)} onPreview={setPreview} onPublic={asset => void makePublic(asset)}
          onPin={async () => {
            try { upsert(await api.updateDrop(drop.seq, { pinned: !drop.pinned })) }
            catch { report('置顶状态更新失败，请重试。', true) }
          }}
          onDelete={async () => {
            try { await api.deleteDrop(drop.seq); sync.applyEvent({ type: 'drop.deleted', seq: drop.seq }) }
            catch { report('删除失败，请重试。', true) }
          }}
          onInsert={insertOnCanvas ? () => {
            try { insertOnCanvas(drop); report('已放入画布') }
            catch { report('无法放入画布，请重试。', true) }
          } : undefined} />)}
      </ul>
      {preview && <GlancePreview id={preview.id} name={preview.originalName} mime={preview.mime} size={preview.size} onClose={() => setPreview(null)} />}
    </section>
  )
}

function DropCard({ drop, progress, origin, onCopy, onPreview, onPublic, onPin, onDelete, onInsert, highlightRef }: {
  drop: DropWithAsset; progress?: number; origin?: string | null
  highlightRef?: React.Ref<HTMLLIElement>
  onCopy: (value: string) => void; onPreview: (asset: Asset) => void; onPublic: (asset: Asset) => void
  onPin: () => Promise<void>; onDelete: () => Promise<void>; onInsert?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [pdfThumb, setPdfThumb] = useState<{ dataUrl: string, pageCount: number } | null>(null)
  const asset = drop.asset
  const name = drop.fileName ?? asset?.originalName ?? '文件'
  const image = drop.kind === 'image'
  const size = asset?.size ?? drop.fileSize
  const href = asset && origin !== undefined ? publicAssetUrl(asset, origin) : null
  const mime = asset?.mime ?? (image ? 'image/' : '')
  const docKind = classifyDocument(name, mime)
  const docBadge = documentBadge(docKind)
  const isDoc = !image && isDocumentCardKind(docKind)
  const canPreview = Boolean(asset && isGlancePreviewable(docKind))
  const Icon = fileIcon(mime)
  const canInsert = Boolean(onInsert && drop.status === 'ready' && (drop.textContent || asset))

  useEffect(() => {
    if (!asset || docKind !== 'pdf') return
    let cancelled = false
    void loadPdfThumbnail(asset.id).then(data => {
      if (!cancelled) setPdfThumb(data)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [asset, docKind])
  async function run(action: () => Promise<void>) {
    setBusy(true)
    try { await action() } finally { setBusy(false) }
  }
  return (
    <li className="drop-card" ref={highlightRef} data-search-hit={highlightRef ? true : undefined} draggable={canInsert} onDragStart={event => {
      if (!canInsert) return
      event.dataTransfer.setData(dropDragType, String(drop.seq))
      event.dataTransfer.effectAllowed = 'copy'
    }}>
      <div className="drop-meta muted">
        <span>{drop.deviceLabel ?? '未知设备'}</span>
        <time dateTime={new Date(drop.createdAt).toISOString()}>{formatTime(drop.createdAt)}</time>
        {drop.pinned && <Pin size={13} aria-label="已置顶" />}
      </div>
      {drop.kind === 'text' ? <p className="drop-text">{drop.textContent}</p> : <>
        {asset && image && <button className="drop-thumb" aria-label={`预览 ${name}`} onClick={() => onPreview(asset)}>
          <img loading="lazy" draggable={false} src={api.assetContentUrl(asset.id, 'thumb')} alt={name} />
        </button>}
        {asset && isDoc && (
          <button type="button" className="drop-doc-thumb" data-tone={docBadge.tone}
            aria-label={`小窗预览 ${name}`} onClick={() => onPreview(asset)}>
            <span className="drop-doc-badge" data-tone={docBadge.tone}>{docBadge.label}</span>
            {pdfThumb ? (
              <>
                <img src={pdfThumb.dataUrl} alt="" draggable={false} />
                <span className="drop-doc-pages">{pdfThumb.pageCount} 页</span>
              </>
            ) : (
              <div className="drop-doc-placeholder">
                <Icon size={20} aria-hidden="true" />
                <span>点击小窗查看文档</span>
              </div>
            )}
          </button>
        )}
        <div className="file-label">
          <Icon size={17} aria-hidden="true" />
          <div><strong>{name}</strong>{size !== null && <p className="muted">{formatBytes(size)}</p>}</div>
        </div>
      </>}
      {drop.status === 'uploading' && <div className="drop-progress">
        <span>上传中{progress === undefined ? '…' : ` ${progress}%`}</span>
        <progress className="sr-only" max={100} value={progress} aria-label="上传进度" />
        <span className="drop-progress-track" aria-hidden="true">
          <span data-indeterminate={progress === undefined} style={progress === undefined ? undefined : { width: `${progress}%` }} />
        </span>
      </div>}
      {drop.status === 'failed' && <p className="error">上传失败</p>}
      {drop.status === 'ready' && <span className="sr-only">已就绪</span>}
      <div className="item-actions">
        {drop.textContent && <button onClick={() => onCopy(drop.textContent!)}>复制文本</button>}
        {asset && <>
          {image && <button onClick={() => onCopy(href ?? new URL(api.assetContentUrl(asset.id, 'preview'), window.location.origin).href)}>
            复制图片链接
          </button>}
          {image && href && <button onClick={() => onCopy(assetMarkdown(name, href))}>复制 Markdown</button>}
          {image && asset.visibility === 'private' && <button onClick={() => onPublic(asset)}><ArrowUpRight size={13} />转公开图床</button>}
          {canPreview && !image && <button onClick={() => onPreview(asset)}><Eye size={13} />小窗预览</button>}
          <a href={api.assetContentUrl(asset.id, 'raw')} download={name}><Download size={13} />下载</a>
        </>}
        {canInsert && <button onClick={onInsert}><Move size={13} />放入画布</button>}
        <button disabled={busy} onClick={() => void run(onPin)}>{drop.pinned ? '取消置顶' : '置顶'}</button>
        <button disabled={busy} className="danger" onClick={() => void run(onDelete)}>删除</button>
      </div>
    </li>
  )
}
