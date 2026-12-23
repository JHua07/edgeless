import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, Download, FileText, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import {
  classifyDocument, documentBadge, loadDocxPreview, loadPdfJs, loadTextPreview,
} from './document-preview'
import type { DocumentKind } from './document-preview'
import { formatBytes } from './files'
import './glance-preview.css'

export function GlancePreview({ id, name, mime, size, onClose }: {
  id: string
  name: string
  mime: string
  size?: number | null
  onClose: () => void
}) {
  const kind = classifyDocument(name, mime)
  const badge = documentBadge(kind)
  const [expanded, setExpanded] = useState(false)
  const [pdfZoom, setPdfZoom] = useState(1)
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null)
  const rawUrl = api.assetContentUrl(id, 'raw')
  const previewUrl = api.assetContentUrl(id, kind === 'image' ? 'preview' : 'raw')

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="glance-overlay" />
        <Dialog.Content className="glance-shell" data-expanded={expanded ? 'true' : undefined}
          onPointerDown={event => event.stopPropagation()}>
          <Dialog.Description className="sr-only">小窗文档与媒体预览</Dialog.Description>
          <div className="glance-window">
            <header className="glance-header">
              <span className="glance-badge" data-tone={badge.tone}>{badge.label}</span>
              <Dialog.Title className="glance-title" title={name}>{name}</Dialog.Title>
              {typeof size === 'number' && size > 0 && <span className="glance-meta">{formatBytes(size)}</span>}
              {kind === 'pdf' && pdfPageCount !== null && (
                <div className="glance-pdf-controls" role="group" aria-label="PDF 缩放控制">
                  <span className="glance-meta">共 {pdfPageCount} 页</span>
                  <button type="button" className="glance-mini-btn" aria-label="缩小"
                    disabled={pdfZoom <= 0.6} onClick={() => setPdfZoom(z => Math.max(0.6, Number((z - 0.15).toFixed(2))))}>
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <button type="button" className="glance-zoom-readout" title="重置缩放"
                    onClick={() => setPdfZoom(1)}>{Math.round(pdfZoom * 100)}%</button>
                  <button type="button" className="glance-mini-btn" aria-label="放大"
                    disabled={pdfZoom >= 2.2} onClick={() => setPdfZoom(z => Math.min(2.2, Number((z + 0.15).toFixed(2))))}>
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              <div className="glance-mobile-actions">
                <a className="glance-mini-btn" href={rawUrl} download={name} aria-label="下载原文件" title="下载原文件">
                  <Download size={15} aria-hidden="true" />
                </a>
                <Dialog.Close asChild>
                  <button type="button" className="glance-mini-btn" aria-label="关闭预览" title="关闭预览">
                    <X size={16} aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </div>
            </header>
            <div className="glance-body" data-kind={kind}>
              <GlanceBody id={id} name={name} kind={kind} previewUrl={previewUrl} rawUrl={rawUrl}
                pdfZoom={pdfZoom} onPdfLoaded={setPdfPageCount} />
            </div>
          </div>
          {/* Zen Browser Glance style floating circular action rail on the top-right edge */}
          <aside className="glance-rail" aria-label="小窗操作">
            <Dialog.Close asChild>
              <button type="button" className="glance-rail-btn" aria-label="关闭预览" title="关闭预览 (Esc)">
                <X size={17} aria-hidden="true" />
              </button>
            </Dialog.Close>
            <button type="button" className="glance-rail-btn"
              aria-label={expanded ? '还原小窗大小' : '放大预览窗口'}
              title={expanded ? '还原小窗大小' : '放大预览窗口'}
              aria-pressed={expanded}
              onClick={() => setExpanded(value => !value)}>
              {expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
            </button>
            <a className="glance-rail-btn" href={rawUrl} download={name} aria-label="下载原文件" title="下载原文件">
              <Download size={15} aria-hidden="true" />
            </a>
          </aside>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function GlanceBody({ id, name, kind, previewUrl, rawUrl, pdfZoom, onPdfLoaded }: {
  id: string
  name: string
  kind: DocumentKind
  previewUrl: string
  rawUrl: string
  pdfZoom: number
  onPdfLoaded: (count: number) => void
}) {
  if (kind === 'image') return <div className="glance-media-stage"><img src={previewUrl} alt={name} /></div>
  if (kind === 'video') return <div className="glance-media-stage"><video src={previewUrl} controls aria-label={name} /></div>
  if (kind === 'audio') return <div className="glance-media-stage"><audio src={previewUrl} controls aria-label={name} /></div>
  if (kind === 'pdf') return <GlancePdfViewer assetId={id} zoom={pdfZoom} onLoaded={onPdfLoaded} />
  if (kind === 'docx') return <GlanceDocxViewer assetId={id} />
  if (kind === 'markdown' || kind === 'text') return <GlanceTextViewer assetId={id} isMarkdown={kind === 'markdown'} />
  return (
    <div className="glance-paper-sheet glance-fallback-sheet">
      <div className="glance-fallback-icon"><FileText size={32} aria-hidden="true" /></div>
      <h3>{name}</h3>
      <p className="muted">
        {kind === 'doc'
          ? '旧版二进制 .doc 格式暂不支持浏览器内直接排版预览，请下载后使用 Word / WPS 打开（.docx 文档支持完整小窗阅读）。'
          : '此文件类型暂不支持在线预览，请下载原文件查看。'}
      </p>
      <a className="button primary" href={rawUrl} download={name}>
        <Download size={15} aria-hidden="true" />下载原文件
      </a>
    </div>
  )
}

function GlancePdfViewer({ assetId, zoom, onLoaded }: {
  assetId: string
  zoom: number
  onLoaded: (pageCount: number) => void
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let destroy: (() => Promise<void>) | undefined
    setPdf(null)
    setError(null)
    void (async () => {
      try {
        const response = await fetch(api.assetContentUrl(assetId, 'raw'), {
          credentials: 'include', signal: controller.signal,
        })
        if (!response.ok) throw new Error('无法加载 PDF 文件')
        const data = await response.arrayBuffer()
        controller.signal.throwIfAborted()
        const { pdfjs, documentOptions } = await loadPdfJs()
        const task = pdfjs.getDocument({ data, ...documentOptions })
        destroy = () => task.destroy()
        const loaded = await task.promise
        if (controller.signal.aborted) {
          await task.destroy().catch(() => {})
          return
        }
        setPdf(loaded)
        onLoaded(loaded.numPages)
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error && err.name === 'PasswordException'
            ? '此 PDF 受密码保护，暂无法在线预览，请下载查看。'
            : 'PDF 预览加载失败，请下载原文件查看。')
        }
      }
    })()
    return () => {
      controller.abort()
      void destroy?.().catch(() => {})
    }
  }, [assetId, onLoaded])

  if (error) return <div className="glance-status error" role="alert">{error}</div>
  if (!pdf) return <div className="glance-status muted" role="status">正在渲染 PDF 文档…</div>

  return (
    <div className="glance-pdf-pages">
      {Array.from({ length: pdf.numPages }, (_, index) => (
        <GlancePdfPage key={index + 1} pdf={pdf} pageNumber={index + 1} zoom={zoom} />
      ))}
    </div>
  )
}

function GlancePdfPage({ pdf, pageNumber, zoom }: { pdf: PDFDocumentProxy, pageNumber: number, zoom: number }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(pageNumber <= 3)

  useEffect(() => {
    if (visible) return
    const node = hostRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '400px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    let cancelled = false
    let renderTask: { cancel: () => void, promise: Promise<void> } | null = null
    void pdf.getPage(pageNumber).then(async page => {
      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas) return
      const base = page.getViewport({ scale: 1 })
      const cssWidth = Math.min(820, base.width * 1.15) * zoom
      const scale = cssWidth / Math.max(1, base.width)
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const viewport = page.getViewport({ scale: scale * dpr })
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      canvas.style.width = `${Math.round(cssWidth)}px`
      canvas.style.height = `${Math.round((base.height / base.width) * cssWidth)}px`
      renderTask = page.render({ canvas, viewport, background: '#ffffff' })
      try {
        await renderTask.promise
      } catch {
        // Cancellation on zoom change or unmount.
      } finally {
        page.cleanup()
      }
    })
    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [pdf, pageNumber, zoom, visible])

  return (
    <div className="glance-pdf-page" ref={hostRef}>
      <canvas ref={canvasRef} aria-label={`第 ${pageNumber} 页`} />
      <span className="glance-pdf-page-num">{pageNumber}</span>
    </div>
  )
}

function GlanceDocxViewer({ assetId }: { assetId: string }) {
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setHtml(null)
    setError(null)
    void loadDocxPreview(assetId).then(result => {
      if (!cancelled) setHtml(result.html)
    }).catch(() => {
      if (!cancelled) setError('Word 文档解析失败，请下载原文件查看。')
    })
    return () => { cancelled = true }
  }, [assetId])

  if (error) return <div className="glance-status error" role="alert">{error}</div>
  if (html === null) return <div className="glance-status muted" role="status">正在解析 Word 文档…</div>
  if (!html.trim()) return <div className="glance-paper-sheet"><p className="muted">此 Word 文档暂无可展示文本内容。</p></div>

  return <article className="glance-paper-sheet glance-docx-content" dangerouslySetInnerHTML={{ __html: html }} />
}

function GlanceTextViewer({ assetId, isMarkdown }: { assetId: string, isMarkdown: boolean }) {
  const [data, setData] = useState<{ text: string, truncated: boolean, renderedHtml?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    setData(null)
    setError(null)
    void loadTextPreview(assetId).then(async loaded => {
      if (cancelled) return
      let renderedHtml: string | undefined
      if (isMarkdown) {
        const { renderMarkdown } = await import('../features/canvas/shapes/markdown/markdown-render')
        if (!cancelled) renderedHtml = renderMarkdown(loaded.text)
      }
      if (!cancelled) setData({ text: loaded.text, truncated: loaded.truncated, renderedHtml })
    }).catch(() => {
      if (!cancelled) setError('文本内容读取失败，请下载原文件查看。')
    })
    return () => { cancelled = true }
  }, [assetId, isMarkdown])

  if (error) return <div className="glance-status error" role="alert">{error}</div>
  if (!data) return <div className="glance-status muted" role="status">正在加载文档内容…</div>

  return (
    <div className="glance-paper-sheet">
      <div className="glance-text-toolbar">
        {data.truncated && <span className="muted">文件较大，已截取前 512 KiB 预览</span>}
        <button type="button" className="button" onClick={() => {
          void navigator.clipboard?.writeText(data.text).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1800)
          }).catch(() => {})
        }}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? '已复制' : '复制全文'}
        </button>
      </div>
      {data.renderedHtml
        ? <article className="glance-docx-content" dangerouslySetInnerHTML={{ __html: data.renderedHtml }} />
        : <pre className="glance-code-content"><code>{data.text}</code></pre>}
    </div>
  )
}
