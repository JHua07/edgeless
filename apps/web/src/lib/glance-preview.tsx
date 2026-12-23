import * as Dialog from '@radix-ui/react-dialog'
import { ChevronLeft, ChevronRight, Download, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { classifyDocument, documentBadge } from './document-preview'
import { DocumentContentViewer } from './document-viewers'
import { formatBytes } from './files'
import './glance-preview.css'

export function GlancePreview({ id, name, mime, size, indexLabel, onPrev, onNext, disableNavigation, footer, onClose }: {
  id: string
  name: string
  mime: string
  size?: number | null
  indexLabel?: string
  onPrev?: () => void
  onNext?: () => void
  disableNavigation?: boolean
  footer?: ReactNode
  onClose: () => void
}) {
  if (disableNavigation) {
    onPrev = undefined
    onNext = undefined
  }
  const kind = classifyDocument(name, mime)
  const badge = documentBadge(kind)
  const [expanded, setExpanded] = useState(false)
  const [pdfZoom, setPdfZoom] = useState(1)
  const [imageZoom, setImageZoom] = useState(1)
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null)
  const rawUrl = api.assetContentUrl(id, 'raw')
  const previewUrl = api.assetContentUrl(id, kind === 'image' ? 'preview' : 'raw')

  useEffect(() => {
    setImageZoom(1)
    setPdfZoom(1)
    setPdfPageCount(null)
  }, [id])

  useEffect(() => {
    if (!onPrev && !onNext) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === 'ArrowLeft' && onPrev) {
        event.preventDefault()
        onPrev()
      } else if (event.key === 'ArrowRight' && onNext) {
        event.preventDefault()
        onNext()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onPrev, onNext])

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="glance-overlay" />
        <Dialog.Content className="glance-shell" data-expanded={expanded ? 'true' : undefined}
          onPointerDown={event => event.stopPropagation()}>
          <Dialog.Description className="sr-only">小窗文档与媒体预览</Dialog.Description>
          <div className="glance-window" data-has-footer={footer ? 'true' : undefined}>
            <header className="glance-header">
              <span className="glance-badge" data-tone={badge.tone}>{badge.label}</span>
              <Dialog.Title className="glance-title" title={name}>{name}</Dialog.Title>
              {(indexLabel || onPrev || onNext) && (
                <div className="glance-pager">
                  {onPrev && (
                    <button type="button" className="glance-mini-btn glance-mobile-nav" aria-label="上一张" onClick={onPrev}>
                      <ChevronLeft size={16} aria-hidden="true" />
                    </button>
                  )}
                  {indexLabel && <span className="glance-meta glance-index">{indexLabel}</span>}
                  {onNext && (
                    <button type="button" className="glance-mini-btn glance-mobile-nav" aria-label="下一张" onClick={onNext}>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
              {typeof size === 'number' && size > 0 && <span className="glance-meta glance-size">{formatBytes(size)}</span>}
              {kind === 'image' && (
                <div className="glance-pdf-controls glance-image-controls" data-zoomed={imageZoom !== 1 ? 'true' : undefined}
                  role="group" aria-label="图片缩放控制">
                  <button type="button" className="glance-mini-btn glance-zoom-step" aria-label="缩小图片"
                    disabled={imageZoom <= 0.5} onClick={() => setImageZoom(z => Math.max(0.5, Number((z - 0.25).toFixed(2))))}>
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <button type="button" className="glance-zoom-readout" title="重置为 100%"
                    onClick={() => setImageZoom(1)}>{Math.round(imageZoom * 100)}%</button>
                  <button type="button" className="glance-mini-btn glance-zoom-step" aria-label="放大图片"
                    disabled={imageZoom >= 4} onClick={() => setImageZoom(z => Math.min(4, Number((z + 0.25).toFixed(2))))}>
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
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
                {!footer && (
                  <a className="glance-mini-btn" href={rawUrl} download={name} aria-label="下载原文件" title="下载原文件">
                    <Download size={15} aria-hidden="true" />
                  </a>
                )}
                <Dialog.Close asChild>
                  <button type="button" className="glance-mini-btn" aria-label="关闭预览" title="关闭预览">
                    <X size={18} aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </div>
            </header>
            <div className="glance-body" data-kind={kind}>
              {onPrev && (
                <button type="button" className="glance-nav-btn" data-dir="prev" aria-label="上一张" title="上一张 (←)" onClick={onPrev}>
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
              )}
              {kind === 'image'
                ? <GlanceImageViewer key={id} src={previewUrl} name={name} zoom={imageZoom} onZoomChange={setImageZoom}
                  onSwipePrev={onPrev} onSwipeNext={onNext} />
                : <DocumentContentViewer key={id} id={id} name={name} mime={mime} size={size}
                  pdfZoom={pdfZoom} onPdfLoaded={setPdfPageCount} />}
              {onNext && (
                <button type="button" className="glance-nav-btn" data-dir="next" aria-label="下一张" title="下一张 (→)" onClick={onNext}>
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              )}
            </div>
            {footer && <footer className="glance-footer">{footer}</footer>}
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

function GlanceImageViewer({ src, name, zoom, onZoomChange, onSwipePrev, onSwipeNext }: {
  src: string
  name: string
  zoom: number
  onZoomChange: (next: number) => void
  onSwipePrev?: () => void
  onSwipeNext?: () => void
}) {
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [failed, setFailed] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const dragState = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null)
  const pinchState = useRef<{ dist: number; startZoom: number } | null>(null)
  const swipeState = useRef<{ startX: number; startY: number } | null>(null)

  useEffect(() => {
    const host = stage.current
    const media = image.current
    if (!host || !media) return
    function clampCurrentPan() {
      setPan(current => {
        const next = clampPan(current.x, current.y)
        return next.x === current.x && next.y === current.y ? current : next
      })
    }
    clampCurrentPan()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(clampCurrentPan)
    observer.observe(host)
    observer.observe(media)
    return () => observer.disconnect()
  }, [zoom])

  function clampPan(x: number, y: number) {
    const host = stage.current
    const media = image.current
    if (!host || !media || zoom <= 1) return { x: 0, y: 0 }
    function limit(stageSize: number, imageSize: number) {
      const visible = Math.min(24, stageSize, imageSize)
      return Math.max(0, (stageSize + imageSize) / 2 - visible)
    }
    const maxX = limit(host.clientWidth, media.offsetWidth * zoom)
    const maxY = limit(host.clientHeight, media.offsetHeight * zoom)
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) }
  }

  useEffect(() => {
    const host = stage.current
    if (!host) return
    function wheel(event: WheelEvent) {
      if (!event.deltaY) return
      event.preventDefault()
      onZoomChange(clampImageZoom(zoom + (event.deltaY < 0 ? 0.2 : -0.2)))
    }
    host.addEventListener('wheel', wheel, { passive: false })
    return () => host.removeEventListener('wheel', wheel)
  }, [onZoomChange, zoom])

  function cancelGesture() {
    dragState.current = pinchState.current = swipeState.current = null
    setDragging(false)
  }

  return (
    <div ref={stage} className="glance-media-stage glance-image-stage"
      data-zoomed={zoom > 1 ? 'true' : undefined}
      data-dragging={dragging ? 'true' : undefined}
      onTouchStart={event => {
        if (event.touches.length === 2) {
          swipeState.current = null
          const [a, b] = [event.touches[0]!, event.touches[1]!]
          pinchState.current = { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), startZoom: zoom }
        } else if (event.touches.length === 1 && zoom <= 1) {
          const touch = event.touches[0]!
          swipeState.current = { startX: touch.clientX, startY: touch.clientY }
        }
      }}
      onTouchMove={event => {
        if (event.touches.length === 2 && pinchState.current) {
          const [a, b] = [event.touches[0]!, event.touches[1]!]
          const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
          if (pinchState.current.dist > 0) {
            onZoomChange(clampImageZoom(pinchState.current.startZoom * (dist / pinchState.current.dist)))
          }
        }
      }}
      onTouchEnd={event => {
        if (event.touches.length < 2) pinchState.current = null
        if (event.touches.length === 0 && swipeState.current && zoom <= 1 && event.changedTouches.length === 1) {
          const touch = event.changedTouches[0]!
          const dx = touch.clientX - swipeState.current.startX
          const dy = touch.clientY - swipeState.current.startY
          if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx < 0) onSwipeNext?.()
            else onSwipePrev?.()
          }
          swipeState.current = null
        }
      }}
      onTouchCancel={cancelGesture}
      onPointerDown={event => {
        if (zoom <= 1 || event.button !== 0) return
        dragState.current = {
          pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: pan.x, originY: pan.y,
        }
        setDragging(true)
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        const session = dragState.current
        if (!session || session.pointerId !== event.pointerId) return
        setPan(clampPan(session.originX + event.clientX - session.startX, session.originY + event.clientY - session.startY))
      }}
      onPointerUp={event => {
        if (dragState.current?.pointerId === event.pointerId) {
          dragState.current = null
          setDragging(false)
        }
      }}
      onPointerCancel={cancelGesture}
      onDoubleClick={() => onZoomChange(zoom > 1.1 ? 1 : 2.2)}>
      {failed
        ? <p className="glance-status error" role="alert">图片无法预览，请下载原文件查看。</p>
        : <img ref={image} src={src} alt={name} draggable={false} onError={() => setFailed(true)}
          style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }} />}
    </div>
  )
}

function clampImageZoom(value: number) {
  return Math.max(0.5, Math.min(4, Number(value.toFixed(2))))
}
