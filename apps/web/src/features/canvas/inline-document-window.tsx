import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import { Download, ExternalLink, Lock, Minimize2, Minus, Plus, Unlock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FocusEvent } from 'react'
import { HTMLContainer, useEditor, useToasts, useValue } from 'tldraw'
import { api } from '../../api'
import { classifyDocument, documentBadge } from '../../lib/document-preview'
import { DocumentContentViewer } from '../../lib/document-viewers'
import type { EdgelessFileShape } from './edgeless-file-shape'
import { stopCanvasEvent } from './shapes/shape-content'

export interface InlineDocumentWindowProps {
  shape: EdgelessFileShape
  onOpenGlance: () => void
  onCollapseToSticker: () => void
}

const minPdfZoom = 0.6
const maxPdfZoom = 2.2
const pdfZoomStep = 0.15

export function InlineDocumentWindow({ shape, onOpenGlance, onCollapseToSticker }: InlineDocumentWindowProps) {
  const editor = useEditor()
  const readonly = useValue('document window readonly', () => editor.getIsReadonly(), [editor])
  const { addToast } = useToasts()
  const { w, h, assetId, fileName, mime, size, status, progress } = shape.props
  const kind = classifyDocument(fileName, mime)
  const badge = documentBadge(kind)
  const ready = status === 'ready' && Boolean(assetId)
  const locked = useValue(
    'document window locked',
    () => Boolean(editor.getShape(shape.id)?.isLocked ?? shape.isLocked),
    [editor, shape.id, shape.isLocked],
  )
  const rawUrl = assetId ? api.assetContentUrl(assetId, 'raw') : null

  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const hoveredRef = useRef(false)
  const focusedRef = useRef(false)
  const [pdfZoom, setPdfZoom] = useState(1)
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null)

  const isWindowActive = hovered || focused
  hoveredRef.current = hovered
  focusedRef.current = focused

  useEffect(() => {
    setPdfZoom(1)
    setPdfPageCount(null)
  }, [assetId])

  function isInteractiveNow() {
    return hoveredRef.current || focusedRef.current
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const nextTarget = event.relatedTarget as Node | null
    if (nextTarget && event.currentTarget.contains(nextTarget)) return
    focusedRef.current = false
    setFocused(false)
  }

  function toggleWindowLock() {
    if (readonly) return
    const currentLocked = Boolean(editor.getShape(shape.id)?.isLocked ?? shape.isLocked)
    const nextLocked = !currentLocked
    editor.markHistoryStoppingPoint(nextLocked ? 'lock document window' : 'unlock document window')
    editor.toggleLock([shape.id])
    if (editor.getShape(shape.id)?.isLocked !== nextLocked) {
      editor.run(() => editor.updateShape({ id: shape.id, type: EDGELESS_FILE_SHAPE_TYPE, isLocked: nextLocked }), {
        ignoreShapeLock: true,
      })
    }
    if (editor.getShape(shape.id)?.isLocked === nextLocked) {
      addToast({ title: nextLocked ? '已锁定文档窗口' : '已解锁文档窗口', severity: 'info' })
    }
  }

  return (
    <HTMLContainer
      className="canvas-doc-window"
      data-tone={badge.tone}
      data-locked={locked ? 'true' : undefined}
      data-active={isWindowActive ? 'true' : undefined}
      style={{ width: w, height: h }}
      onPointerEnter={() => {
        hoveredRef.current = true
        setHovered(true)
      }}
      onPointerLeave={() => {
        hoveredRef.current = false
        setHovered(false)
      }}
      onFocus={() => {
        focusedRef.current = true
        setFocused(true)
      }}
      onBlur={handleBlur}
    >
      <header className="canvas-doc-win-header">
        <div className="canvas-doc-win-drag" data-locked={locked ? 'true' : undefined}>
          <span className="canvas-doc-win-badge" data-tone={badge.tone}>{badge.label}</span>
          <strong className="canvas-doc-win-title" title={fileName}>{fileName}</strong>
          {kind === 'pdf' && pdfPageCount !== null && (
            <span className="canvas-doc-win-meta">{pdfPageCount} 页</span>
          )}
          {kind === 'pdf' && ready && (
            <span
              className="canvas-doc-win-focus-pill"
              data-paused={isWindowActive ? undefined : 'true'}
              title={isWindowActive ? '窗口已激活，实时高清渲染中' : '移入鼠标或点击窗口恢复渲染'}
            >
              <span className="canvas-doc-win-focus-dot" aria-hidden="true" />
              {isWindowActive ? '渲染中' : '失焦已暂停渲染'}
            </span>
          )}
          {locked && (
            <span className="canvas-doc-win-lock-pill" title="窗口位置与尺寸已锁定">已锁定</span>
          )}
        </div>

        <div
          className="canvas-doc-win-actions"
          onPointerDown={stopCanvasEvent}
          onDoubleClick={stopCanvasEvent}
          onKeyDown={stopCanvasEvent}
          onKeyUp={stopCanvasEvent}
        >
          {kind === 'pdf' && ready && isWindowActive && (
            <div className="canvas-doc-win-zoom" role="group" aria-label="PDF 缩放控制">
              <button
                type="button"
                className="canvas-doc-win-btn"
                aria-label="缩小 PDF"
                title="缩小"
                disabled={pdfZoom <= minPdfZoom}
                onClick={() => setPdfZoom(z => Math.max(minPdfZoom, Number((z - pdfZoomStep).toFixed(2))))}
              >
                <Minus size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="canvas-doc-win-zoom-readout"
                title="重置为 100%"
                onClick={() => setPdfZoom(1)}
              >
                {Math.round(pdfZoom * 100)}%
              </button>
              <button
                type="button"
                className="canvas-doc-win-btn"
                aria-label="放大 PDF"
                title="放大"
                disabled={pdfZoom >= maxPdfZoom}
                onClick={() => setPdfZoom(z => Math.min(maxPdfZoom, Number((z + pdfZoomStep).toFixed(2))))}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          <button
            type="button"
            className="canvas-doc-win-btn"
            aria-label="切换为图标贴纸"
            title={locked ? '请先解锁窗口再切换为贴纸' : '切换为图标贴纸'}
            disabled={readonly || locked}
            onClick={onCollapseToSticker}
          >
            <Minimize2 size={14} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="canvas-doc-win-btn"
            data-active={locked ? 'true' : undefined}
            aria-label={locked ? '解锁窗口' : '锁定窗口'}
            title={locked ? '解锁窗口' : '锁定窗口'}
            aria-pressed={locked}
            disabled={readonly}
            onClick={toggleWindowLock}
          >
            {locked ? <Lock size={14} aria-hidden="true" /> : <Unlock size={14} aria-hidden="true" />}
          </button>

          <button
            type="button"
            className="canvas-doc-win-btn"
            aria-label="在悬浮大窗中查看"
            title="在悬浮大窗中查看"
            disabled={!ready}
            onClick={onOpenGlance}
          >
            <ExternalLink size={14} aria-hidden="true" />
          </button>

          {ready && rawUrl && (
            <a
              href={rawUrl}
              download={fileName}
              className="canvas-doc-win-btn"
              aria-label={`下载 ${fileName}`}
              title={`下载 ${fileName}`}
            >
              <Download size={14} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      <div
        className="canvas-doc-win-body"
        data-kind={kind}
        tabIndex={ready ? 0 : undefined}
        onPointerDown={event => {
          if (isInteractiveNow()) event.stopPropagation()
        }}
        onWheel={event => {
          if (isInteractiveNow()) event.stopPropagation()
        }}
        onTouchMove={event => {
          if (isInteractiveNow()) event.stopPropagation()
        }}
        onKeyDown={event => {
          if (isInteractiveNow()) event.stopPropagation()
        }}
        onKeyUp={event => {
          if (isInteractiveNow()) event.stopPropagation()
        }}
      >
        {status === 'uploading' && (
          <div className="canvas-doc-win-state">
            <div className="canvas-file-progress">
              <span>上传中 · {progress}%</span>
              <progress value={progress} max={100} aria-label="文件上传进度" />
            </div>
          </div>
        )}
        {status === 'failed' && (
          <div className="canvas-doc-win-state">
            <span className="canvas-file-error" role="alert">上传失败，请重新上传此文件。</span>
          </div>
        )}
        {ready && assetId && (
          <DocumentContentViewer
            id={assetId}
            name={fileName}
            mime={mime}
            size={size}
            active={isWindowActive}
            compact
            pdfZoom={pdfZoom}
            onPdfLoaded={setPdfPageCount}
          />
        )}
      </div>
    </HTMLContainer>
  )
}
