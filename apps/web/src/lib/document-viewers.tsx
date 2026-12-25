import { Check, ChevronLeft, ChevronRight, Copy, Download } from 'lucide-react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'
import { api } from '../api'
import {
  classifyDocument, loadCsvPreview, loadDocxPreview, loadJsonPreview, loadPdfJs,
  loadPptxPreview, loadTextPreview, loadXlsxPreview,
} from './document-preview'
import { fileIcon } from './files'
import type { CsvPreviewData, PptxPreviewData, XlsxPreviewData } from './office-preview'
import './glance-preview.css'

export interface DocumentContentViewerProps {
  id: string
  name: string
  mime: string
  size?: number | null
  /** Pause additional PDF pages when the inline window loses focus. Defaults to true. */
  active?: boolean
  /** Compact spacing for inline canvas windows. */
  compact?: boolean
  /** PDF zoom scale (default 1). */
  pdfZoom?: number
  /** Callback when the PDF page count is known. */
  onPdfLoaded?: (pageCount: number) => void
}

export function DocumentContentViewer(props: DocumentContentViewerProps): JSX.Element {
  const { id, name, mime, compact, active = true, pdfZoom = 1, onPdfLoaded } = props
  const kind = classifyDocument(name, mime)
  const url = api.assetContentUrl(id, 'raw')
  function content() {
    switch (kind) {
      case 'pdf': return <PdfViewer id={id} active={active} zoom={pdfZoom} onLoaded={onPdfLoaded} />
      case 'xlsx': return <Loaded id={id} load={loadXlsxPreview}>{data => <Spreadsheet data={data} />}</Loaded>
      case 'csv': return <Loaded id={id} load={loadCsvPreview}>{data => <Spreadsheet data={data} />}</Loaded>
      case 'pptx': return <Loaded id={id} load={loadPptxPreview}>{data => <Slides data={data} />}</Loaded>
      case 'docx': return (
        <Loaded id={id} load={loadDocxPreview}>{({ html }) => (
          <div className="document-scroll">
            {html.trim()
              ? <article className="glance-paper-sheet glance-docx-content" dangerouslySetInnerHTML={{ __html: html }} />
              : <p className="glance-status muted">此 Word 文档暂无可展示内容。</p>}
          </div>
        )}</Loaded>
      )
      case 'json': return <Loaded id={id} load={loadJsonPreview}>{data => <TextContent {...data} json />}</Loaded>
      case 'markdown': return <Loaded id={id} load={loadMarkdown}>{data => <TextContent {...data} />}</Loaded>
      case 'text': return (
        <Loaded id={id} load={loadTextPreview}>{data => <TextContent raw={data.text} truncated={data.truncated} />}</Loaded>
      )
      case 'image': return <div className="glance-media-stage"><img src={api.assetContentUrl(id, 'preview')} alt={name} /></div>
      case 'video': return <div className="glance-media-stage"><video src={url} controls aria-label={name} /></div>
      case 'audio': return <div className="glance-media-stage"><audio src={url} controls aria-label={name} /></div>
      default: {
        const app = { doc: 'Word', xls: 'Excel', ppt: 'PowerPoint', other: '' }[kind]
        const Icon = fileIcon(mime, name)
        return (
          <div className="document-scroll">
            <div className="glance-paper-sheet glance-fallback-sheet">
              <div className="glance-fallback-icon"><Icon size={32} aria-hidden="true" /></div>
              <h3>{name}</h3>
              <p className="muted">{app
                ? `旧版 .${kind} 文件暂不支持在线预览。请下载后用 ${app} 或 WPS 打开，另存为 .${kind}x 即可在线阅读。`
                : '此文件类型暂不支持在线预览，请下载原文件查看。'}</p>
              <a className="button primary" href={url} download={name}><Download size={15} />下载原文件</a>
            </div>
          </div>
        )
      }
    }
  }
  return <div key={kind + ':' + id} className="document-viewer" data-compact={compact || undefined}>{content()}</div>
}

function isStaleChunkError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause ?? '')
  return /dynamically imported module|Loading chunk|Importing a module script failed|Failed to fetch/i.test(message)
}

function Loaded<T>({ id, load, children }: { id: string, load: (id: string) => Promise<T>, children: (data: T) => ReactNode }) {
  const [data, setData] = useState<T>()
  const [failure, setFailure] = useState<{ message: string; staleChunk?: boolean } | null>(null)
  useEffect(() => {
    let cancelled = false
    setData(undefined)
    setFailure(null)
    void load(id).then(result => {
      if (!cancelled) setData(result)
    }).catch(cause => {
      if (cancelled) return
      if (isStaleChunkError(cause)) {
        setFailure({ message: '页面版本刚更新，预览组件已失效，请刷新页面后再打开。', staleChunk: true })
        return
      }
      const detail = cause instanceof Error && /[\u4e00-\u9fff]/.test(cause.message) ? cause.message : ''
      setFailure({ message: detail || '文档无法解析或超过预览限制，请下载原文件查看。' })
    })
    return () => { cancelled = true }
  }, [id, load])
  if (failure) {
    return (
      <div className="glance-status" role="alert">
        <p className="error">{failure.message}</p>
        {failure.staleChunk && (
          <button type="button" className="button primary" onClick={() => window.location.reload()}>
            刷新页面
          </button>
        )}
      </div>
    )
  }
  if (!data) return <p className="glance-status muted" role="status">正在加载文档内容…</p>
  return children(data)
}

function Pager({ current, count, unit, jump, paused }: {
  current: number, count: number, unit: '页' | '张', jump: (n: number) => void, paused?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <div className="document-controls" data-render-paused={paused ? 'true' : undefined}>
      <button type="button" aria-label="上一页" title="上一页" disabled={current === 1} onClick={() => jump(current - 1)}>
        <ChevronLeft size={16} /><span>上一页</span>
      </button>
      <label>第 <input aria-label="跳转页码" inputMode="numeric" value={draft ?? current}
        onFocus={event => event.target.select()}
        onChange={event => setDraft(event.target.value.replace(/\D/g, ''))}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.stopPropagation()
            setDraft(null)
          }
        }}
        onBlur={() => {
          if (draft) jump(Math.max(1, Math.min(count, Number(draft))))
          setDraft(null)
        }} /> / {count} {unit}</label>
      <button type="button" aria-label="下一页" title="下一页" disabled={current === count} onClick={() => jump(current + 1)}>
        <span>下一页</span><ChevronRight size={16} />
      </button>
    </div>
  )
}

function PdfViewer({ id, zoom, active, onLoaded }: {
  id: string, zoom: number, active: boolean, onLoaded?: (count: number) => void
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [error, setError] = useState('')
  const notify = useEffectEvent((count: number) => onLoaded?.(count))
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let destroy: (() => Promise<void>) | undefined
    void (async () => {
      try {
        const response = await fetch(api.assetContentUrl(id, 'raw'), { credentials: 'include', signal })
        if (!response.ok) throw new Error('无法加载 PDF')
        const data = await response.arrayBuffer()
        signal.throwIfAborted()
        const { pdfjs, documentOptions } = await loadPdfJs()
        signal.throwIfAborted()
        const task = pdfjs.getDocument({ data, ...documentOptions })
        destroy = () => task.destroy()
        const loaded = await task.promise
        if (signal.aborted) return
        setPdf(loaded)
        notify(loaded.numPages)
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error && err.name === 'PasswordException'
          ? '此 PDF 受密码保护，暂无法在线预览，请下载查看。'
          : 'PDF 预览加载失败，请下载原文件查看。')
      }
    })()
    return () => {
      controller.abort()
      void destroy?.().catch(() => {})
    }
  }, [id])
  if (error) return <p className="glance-status error" role="alert">{error}</p>
  if (!pdf) return <p className="glance-status muted" role="status">正在渲染 PDF 文档…</p>
  return <PdfPages pdf={pdf} active={active} zoom={zoom} />
}

function PdfPages({ pdf, zoom, active }: { pdf: PDFDocumentProxy, zoom: number, active: boolean }) {
  const viewport = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ first: 1, last: 1, width: 0, current: 1 })
  useLayoutEffect(() => {
    const root = viewport.current!
    const pages = list.current!
    // Find the visible range in local layout coordinates, even under canvas transforms.
    function pageAt(y: number) {
      let low = 0
      let high = pages.children.length
      while (low + 1 < high) {
        const mid = (low + high) >>> 1
        if ((pages.children[mid] as HTMLElement).offsetTop <= y) low = mid
        else high = mid
      }
      return low + 1
    }
    function measure() {
      const top = root.scrollTop
      const bottom = top + root.clientHeight
      const width = Math.min(820, Math.max(0, root.clientWidth - 24))
      const first = pageAt(top)
      const last = active ? pageAt(bottom - 12) : 1
      const current = pageAt(top + Math.min(80, root.clientHeight * 0.2))
      setView(old => old.first === first && old.last === last && old.width === width && old.current === current
        ? old : { first, last, width, current })
    }
    measure()
    if (active) root.addEventListener('scroll', measure)
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    if (active) observer.observe(pages)
    return () => {
      root.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [active, pdf, zoom])
  const width = Math.round(view.width * zoom)
  function jump(n: number) {
    const page = list.current!.children[n - 1] as HTMLElement
    viewport.current!.scrollTo({ top: page.offsetTop, behavior: 'smooth' })
  }
  return (
    <>
      <Pager current={view.current} count={pdf.numPages} unit="页" jump={jump} paused={!active && pdf.numPages > 1} />
      <div className="document-scroll document-pdf-scroll" ref={viewport}>
        <div className="glance-pdf-pages" ref={list} style={{ width: width || '100%' }}>
          {Array.from({ length: pdf.numPages }, (_, i) => (
            <PdfPage key={i} pdf={pdf} number={i + 1} width={width}
              render={i === 0 || (active && i + 1 >= view.first && i + 1 <= view.last)} />
          ))}
        </div>
      </div>
    </>
  )
}

const PdfPage = memo(function PdfPage({ pdf, number, width, render }: {
  pdf: PDFDocumentProxy, number: number, width: number, render: boolean
}) {
  const surface = useRef<HTMLDivElement>(null)
  const renderedWidth = useRef(0)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    if (!render || !width || renderedWidth.current === width) return
    let cancelled = false
    let task: RenderTask | undefined
    setFailed(false)
    void pdf.getPage(number).then(async page => {
      if (cancelled) {
        page.cleanup()
        return
      }
      try {
        const base = page.getViewport({ scale: 1 })
        const ratio = base.height / base.width
        // Render offscreen so cancellation (including during zoom) never clears a completed page.
        const canvas = document.createElement('canvas')
        const pixels = Math.min(width * Math.min(window.devicePixelRatio || 1, 2), Math.sqrt(8_000_000 / ratio), 8192 / ratio)
        const viewport = page.getViewport({ scale: pixels / base.width })
        canvas.width = Math.max(1, Math.round(viewport.width))
        canvas.height = Math.max(1, Math.round(viewport.height))
        canvas.setAttribute('aria-label', `第 ${number} 页`)
        task = page.render({ canvas, viewport, background: '#ffffff' })
        await task.promise
        task = undefined
        if (!cancelled && surface.current) {
          surface.current.style.aspectRatio = String(1 / ratio)
          surface.current.replaceChildren(canvas)
          renderedWidth.current = width
        }
      } finally {
        page.cleanup()
      }
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [pdf, number, width, render])
  return (
    <div className="glance-pdf-page">
      <div className="document-pdf-surface" ref={surface} />
      {failed && <p className="error" role="alert">第 {number} 页无法预览。</p>}
      <span className="glance-pdf-page-num">{number}</span>
    </div>
  )
})

function DataTable({ rows }: { rows: string[][] }) {
  if (!rows.length) return <p className="glance-status muted">暂无数据</p>
  const columns = Math.max(...rows.map(row => row.length))
  const cells = (row: string[], Tag: 'th' | 'td') =>
    Array.from({ length: columns }, (_, i) => <Tag key={i}>{row[i]}</Tag>)
  return (
    <table className="document-table">
      <thead><tr>{cells(rows[0]!, 'th')}</tr></thead>
      <tbody>{rows.slice(1).map((row, i) => <tr key={i}>{cells(row, 'td')}</tr>)}</tbody>
    </table>
  )
}

function Spreadsheet({ data }: { data: XlsxPreviewData | CsvPreviewData }) {
  const [index, setIndex] = useState(0)
  const sheets = 'sheets' in data ? data.sheets : null
  const sheet = sheets?.[index]
  return (
    <>
      {sheets && (
        <div className="document-controls document-sheets" role="group" aria-label="工作表">
          {sheets.map(({ name }, i) => (
            <button key={i} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>{name}</button>
          ))}
        </div>
      )}
      {(data.truncated || sheet?.truncatedRows || sheet?.truncatedCols) && (
        <p className="document-notice" role="status">已达到预览上限，仅显示部分数据。下载原文件可查看全部内容。</p>
      )}
      <div className="document-scroll document-grid" key={index}>
        <DataTable rows={'rows' in data ? data.rows : sheet!.rows} />
      </div>
    </>
  )
}

function Slides({ data }: { data: PptxPreviewData }) {
  const [current, setCurrent] = useState(1)
  const slide = data.slides[current - 1]!
  return (
    <>
      <Pager current={current} count={data.slides.length} unit="张" jump={setCurrent} />
      {data.truncated && <p className="document-notice" role="status">预览已省略部分内容，请下载原文件查看完整演示文稿。</p>}
      <div key={current} className="document-scroll">
        <article className="glance-paper-sheet document-slide">
          <h2>{slide.title}</h2>
          {!!slide.paragraphs.length && <ul>{slide.paragraphs.map((text, i) => <li key={i}>{text}</li>)}</ul>}
          {slide.tables.map((rows, i) => <div key={i} className="document-grid"><DataTable rows={rows} /></div>)}
          <div className="document-images">
            {slide.images.map((src, i) => <img key={i} src={src} alt={`第 ${current} 张幻灯片插图 ${i + 1}`} />)}
          </div>
        </article>
      </div>
    </>
  )
}

async function loadMarkdown(id: string) {
  const [{ text, truncated }, { renderMarkdown }] = await Promise.all([
    loadTextPreview(id), import('../features/canvas/shapes/markdown/markdown-render'),
  ])
  return { raw: text, truncated, html: renderMarkdown(text) }
}

function JsonCode({ text }: { text: string }) {
  const [markup, setMarkup] = useState<string>()
  useEffect(() => {
    let cancelled = false
    void Promise.all([import('highlight.js/lib/core'), import('highlight.js/lib/languages/json')])
      .then(([{ default: hljs }, { default: json }]) => {
        if (cancelled) return
        if (!hljs.getLanguage('json')) hljs.registerLanguage('json', json)
        setMarkup(hljs.highlight(text, { language: 'json', ignoreIllegals: true }).value)
      }).catch(() => {})
    return () => { cancelled = true }
  }, [text])
  return markup ? <code dangerouslySetInnerHTML={{ __html: markup }} /> : <code>{text}</code>
}

function TextContent({ raw, truncated, html, json, formatted, errorMessage }: {
  raw: string, truncated: boolean, html?: string, json?: boolean, formatted?: string, errorMessage?: string
}) {
  const [showRaw, setShowRaw] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const text = showRaw ? raw : formatted ?? raw
  useEffect(() => {
    if (!copyStatus) return
    const timer = window.setTimeout(() => setCopyStatus(''), 1800)
    return () => window.clearTimeout(timer)
  }, [copyStatus])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('已复制')
    } catch {
      setCopyStatus('复制失败')
    }
  }
  return (
    <>
      <div className="document-controls document-text-actions">
        {truncated && <span className="muted">仅预览前 512 KiB</span>}
        {json && !errorMessage && (
          <button type="button" onClick={() => { setShowRaw(!showRaw); setCopyStatus('') }}>
            {showRaw ? '格式化' : '查看原文'}
          </button>
        )}
        <button type="button" onClick={copy}>
          {copyStatus === '已复制' ? <Check size={14} /> : <Copy size={14} />}
          {copyStatus || (truncated ? '复制预览内容' : '复制全文')}
        </button>
      </div>
      {errorMessage && <p className="document-notice" role="status">{errorMessage}</p>}
      <div className="document-scroll">
        <div className="glance-paper-sheet">
          {html !== undefined
            ? <article className="glance-docx-content" dangerouslySetInnerHTML={{ __html: html }} />
            : <pre className="glance-code-content">{json
              ? <JsonCode key={String(showRaw)} text={text} />
              : <code>{text}</code>}</pre>}
        </div>
      </div>
    </>
  )
}
