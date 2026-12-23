import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import type { Asset, EdgelessFileDisplayMode, EdgelessFileShapeProps } from '@edgeless/shared'
import {
  AppWindow, AudioLines, Braces, Download, File, FileCode, FileImage, FileSpreadsheet, FileText, Film, Lock,
  Presentation,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { BaseBoxShapeUtil, HTMLContainer, resizeBox, T, useEditor, useValue } from 'tldraw'
import type { Editor, TLEditorRunOptions, TLResizeInfo, TLShape, TLShapeId } from 'tldraw'
import { api } from '../../api'
import { classifyDocument, documentBadge } from '../../lib/document-preview'
import type { DocumentKind } from '../../lib/document-preview'
import { formatBytes } from '../../lib/files'
import { GlancePreview } from '../../lib/glance-preview'
import { InlineDocumentWindow } from './inline-document-window'
import { stopCanvasEvent, SvgLabel } from './shapes/shape-content'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_FILE_SHAPE_TYPE]: EdgelessFileShapeProps
  }
}

export type EdgelessFileShape = Extract<TLShape, { type: typeof EDGELESS_FILE_SHAPE_TYPE }>

export const fileStickerSize = { w: 236, h: 66 }
export const documentWindowSize = { w: 560, h: 480 }
export const documentWindowBounds = { minWidth: 340, minHeight: 260, maxWidth: 1400, maxHeight: 1200 }
export const fileCardSize = fileStickerSize
export const documentCardSize = fileStickerSize

export function cardSizeForFile(_fileName: string, _mime: string) {
  return fileStickerSize
}

export function getFileDisplayMode(shape: Pick<EdgelessFileShape, 'props'>): EdgelessFileDisplayMode {
  return shape.props.displayMode === 'window' ? 'window' : 'sticker'
}

type DisplayModeEditor = {
  getIsReadonly(): boolean
  markHistoryStoppingPoint(name: string): void
  run(fn: () => void, options?: TLEditorRunOptions): void
  updateShape(partial: {
    id: TLShapeId
    type: typeof EDGELESS_FILE_SHAPE_TYPE
    props: Partial<EdgelessFileShapeProps>
  }): unknown
  bringToFront?(ids: TLShapeId[]): unknown
}

export function setFileDisplayMode(
  editor: DisplayModeEditor,
  shape: Pick<EdgelessFileShape, 'id' | 'isLocked' | 'props'>,
  displayMode: EdgelessFileDisplayMode,
) {
  if (editor.getIsReadonly() || shape.isLocked) return false
  if (getFileDisplayMode(shape) === displayMode) return false
  const nextSize = displayMode === 'window' ? documentWindowSize : fileStickerSize
  editor.markHistoryStoppingPoint(
    displayMode === 'window' ? 'expand document preview window' : 'collapse document to sticker',
  )
  editor.run(() => {
    editor.updateShape({
      id: shape.id,
      type: EDGELESS_FILE_SHAPE_TYPE,
      props: { displayMode, w: nextSize.w, h: nextSize.h },
    })
    if (displayMode === 'window') editor.bringToFront?.([shape.id])
  })
  return true
}

type FileCardEditor = {
  getShape(id: TLShapeId): TLShape | undefined
  run(fn: () => void, options?: TLEditorRunOptions): void
  getIsReadonly(): boolean
  deleteShape(id: TLShapeId): void
  markHistoryStoppingPoint(name: string): void
  createShape(shape: EdgelessFileShape): void
  getSelectedShapeIds(): readonly TLShapeId[]
  select(...ids: TLShapeId[]): void
}

export function completeFileCard(
  editor: FileCardEditor,
  id: TLShapeId,
  asset: Pick<Asset, 'id' | 'mime' | 'size'>,
) {
  const shape = editor.getShape(id)
  if (editor.getIsReadonly() || shape?.type !== EDGELESS_FILE_SHAPE_TYPE || shape.props.status !== 'uploading') return
  const selection = editor.getSelectedShapeIds()
  editor.run(() => {
    editor.run(() => editor.deleteShape(id), { history: 'ignore', ignoreShapeLock: true })
    editor.markHistoryStoppingPoint('add file card')
    editor.createShape({
      ...shape,
      props: { ...shape.props, status: 'ready', assetId: asset.id, mime: asset.mime, size: asset.size, progress: 100 },
    })
    if (selection.includes(id)) editor.select(...selection)
  })
}

type UploadEditor = FileCardEditor & Pick<Editor, 'isDisposed' | 'updateInstanceState' | 'updateShape'>

export function settleFileUpload(editor: UploadEditor, id: TLShapeId, asset?: Pick<Asset, 'id' | 'mime' | 'size'>) {
  if (editor.isDisposed) return
  const shape = editor.getShape(id)
  if (shape?.type !== EDGELESS_FILE_SHAPE_TYPE || shape.props.status !== 'uploading') return
  const wasReadonly = editor.getIsReadonly()
  editor.run(() => {
    // The caller owns this upload. Restore Reading Mode within the same transaction.
    if (wasReadonly) editor.updateInstanceState({ isReadonly: false }, { history: 'ignore' })
    try {
      if (asset) completeFileCard(editor, id, asset)
      else editor.run(() => editor.updateShape({ id, type: EDGELESS_FILE_SHAPE_TYPE, props: { status: 'failed' } }), {
        history: 'ignore', ignoreShapeLock: true,
      })
    } finally {
      if (wasReadonly) editor.updateInstanceState({ isReadonly: true }, { history: 'ignore' })
    }
  })
}

function documentKindIcon(kind: DocumentKind) {
  switch (kind) {
    case 'pdf':
    case 'docx':
    case 'doc':
    case 'text':
      return FileText
    case 'xlsx':
    case 'xls':
    case 'csv':
      return FileSpreadsheet
    case 'pptx':
    case 'ppt':
      return Presentation
    case 'json':
      return Braces
    case 'markdown':
      return FileCode
    case 'image':
      return FileImage
    case 'audio':
      return AudioLines
    case 'video':
      return Film
    default:
      return File
  }
}

const svgTonePalette: Record<string, { accent: string, soft: string }> = {
  pdf: { accent: '#c53030', soft: '#fdeceb' },
  word: { accent: '#1d5ec4', soft: '#e9f2ff' },
  excel: { accent: '#16794b', soft: '#e7f7ee' },
  ppt: { accent: '#c2511b', soft: '#fff0e6' },
  md: { accent: '#4338ca', soft: '#eef2ff' },
  json: { accent: '#b45309', soft: '#fef3c7' },
  csv: { accent: '#0f766e', soft: '#e6faf7' },
  text: { accent: '#475569', soft: '#f1f5f9' },
  media: { accent: '#1b6ce5', soft: '#ebf3ff' },
  file: { accent: '#5d5a52', soft: '#eeece4' },
}

export class EdgelessFileShapeUtil extends BaseBoxShapeUtil<EdgelessFileShape> {
  static override type = EDGELESS_FILE_SHAPE_TYPE
  static override props = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
    displayMode: T.literalEnum('sticker', 'window').optional(),
  } satisfies { [K in keyof EdgelessFileShapeProps]: T.Validator<EdgelessFileShapeProps[K]> }

  getDefaultProps(): EdgelessFileShapeProps {
    return {
      ...fileStickerSize,
      assetId: null,
      fileName: '文件',
      mime: 'application/octet-stream',
      size: 0,
      status: 'uploading',
      progress: 0,
      displayMode: 'sticker',
    }
  }

  override canResize(shape: EdgelessFileShape) {
    return shape.props.displayMode === 'window'
  }

  override onResize(shape: EdgelessFileShape, info: TLResizeInfo<EdgelessFileShape>) {
    return resizeBox(shape, info, documentWindowBounds)
  }

  component(shape: EdgelessFileShape) {
    return <FileCard shape={shape} />
  }

  getIndicatorPath(shape: EdgelessFileShape) {
    const path = new Path2D()
    path.roundRect(0, 0, shape.props.w, shape.props.h, 14)
    return path
  }

  override toSvg(shape: EdgelessFileShape) {
    const { w, h, fileName, mime, size, status, progress } = shape.props
    const mode = getFileDisplayMode(shape)
    const kind = classifyDocument(fileName, mime)
    const badge = documentBadge(kind)
    const Icon = documentKindIcon(kind)
    const palette = svgTonePalette[badge.tone] ?? svgTonePalette.file!
    const statusText = status === 'ready'
      ? `${badge.label} · ${formatBytes(size)}`
      : status === 'failed'
        ? '上传失败'
        : `上传中 · ${progress}%`

    if (mode === 'window') {
      const headerHeight = 40
      return (
        <g>
          <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#fcfcfa" stroke="#daddd8" />
          <path d={`M1 ${headerHeight} H${w - 1}`} stroke="#daddd8" />
          <rect x={12} y={10} width={44} height={20} rx={6} fill={palette.soft} />
          <SvgLabel x={12} y={24} width={44} text={badge.label} size={10} color={palette.accent} bold centered />
          <SvgLabel x={64} y={25} width={Math.max(0, w - 80)} text={fileName} size={13} bold />
          <rect x={w / 2 - 24} y={headerHeight + (h - headerHeight) / 2 - 44} width={48} height={48} rx={12} fill={palette.soft} />
          <Icon x={w / 2 - 12} y={headerHeight + (h - headerHeight) / 2 - 32} size={24} color={palette.accent} />
          <SvgLabel x={20} y={headerHeight + (h - headerHeight) / 2 + 24} width={Math.max(0, w - 40)} text={fileName} size={14} bold centered />
          <SvgLabel
            x={20}
            y={headerHeight + (h - headerHeight) / 2 + 44}
            width={Math.max(0, w - 40)}
            text={statusText}
            size={12}
            color={status === 'failed' ? '#c9373d' : '#5d5a52'}
            centered
          />
        </g>
      )
    }

    return (
      <g>
        <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#fcfcfa" stroke={status === 'failed' ? '#c9373d' : '#daddd8'} />
        <rect x={12} y={Math.max(8, (h - 40) / 2)} width={40} height={40} rx={10} fill={palette.soft} />
        <Icon x={21} y={Math.max(17, (h - 22) / 2)} size={22} color={palette.accent} />
        <SvgLabel x={62} y={Math.max(26, h / 2 - 4)} width={Math.max(0, w - 74)} text={fileName} size={13} bold />
        <SvgLabel
          x={62}
          y={Math.max(44, h / 2 + 14)}
          width={Math.max(0, w - 74)}
          text={statusText}
          size={11}
          color={status === 'failed' ? '#c9373d' : '#5d5a52'}
        />
      </g>
    )
  }
}

const singleClickMaxDistance = 5

function FileCard({ shape }: { shape: EdgelessFileShape }) {
  const editor = useEditor()
  const readonly = useValue('file sticker readonly', () => editor.getIsReadonly(), [editor])
  const selected = useValue(
    'file sticker selected',
    () => editor.getSelectedShapeIds?.().includes(shape.id) ?? false,
    [editor, shape.id],
  )
  const [preview, setPreview] = useState(false)
  const cleanupPointerRef = useRef<(() => void) | null>(null)

  useEffect(() => () => {
    cleanupPointerRef.current?.()
    cleanupPointerRef.current = null
  }, [])

  const mode = getFileDisplayMode(shape)
  const { w, h, fileName, mime, size, status, assetId, progress } = shape.props
  const kind = classifyDocument(fileName, mime)
  const badge = documentBadge(kind)
  const Icon = documentKindIcon(kind)
  const ready = status === 'ready' && Boolean(assetId)
  const locked = useValue(
    'file sticker locked',
    () => Boolean(editor.getShape?.(shape.id)?.isLocked ?? shape.isLocked),
    [editor, shape.id, shape.isLocked],
  )

  if (mode === 'window') {
    return (
      <>
        <InlineDocumentWindow
          shape={shape}
          onOpenGlance={() => { if (ready) setPreview(true) }}
          onCollapseToSticker={() => setFileDisplayMode(editor, shape, 'sticker')}
        />
        {preview && assetId && (
          <GlancePreview id={assetId} name={fileName} mime={mime} size={size} onClose={() => setPreview(false)} />
        )}
      </>
    )
  }

  function handleStickerPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!ready || !assetId || event.button !== 0) return
    if ((event.target as Element | null)?.closest('[data-sticker-action]')) return

    cleanupPointerRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const pointerId = event.pointerId

    const cleanup = () => {
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      if (cleanupPointerRef.current === cleanup) cleanupPointerRef.current = null
    }

    const onPointerUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      cleanup()
      if (upEvent.shiftKey || upEvent.metaKey || upEvent.ctrlKey || upEvent.altKey) return
      const distance = Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY)
      if (distance >= singleClickMaxDistance) return
      const toolId = editor.getCurrentToolId?.() ?? 'select'
      if (toolId !== 'select' && toolId !== 'hand') return
      setPreview(true)
    }

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return
      cleanup()
    }

    cleanupPointerRef.current = cleanup
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
  }

  function handleStickerKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!ready || !assetId) return
    if ((event.target as Element | null)?.closest('[data-sticker-action]')) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      setPreview(true)
    }
  }

  return (
    <HTMLContainer
      className="canvas-file-sticker"
      data-tone={badge.tone}
      data-status={status}
      data-selected={selected ? 'true' : undefined}
      data-locked={locked ? 'true' : undefined}
      style={{ width: w, height: h }}
      role={ready ? 'button' : undefined}
      tabIndex={ready ? 0 : undefined}
      aria-label={ready ? `点击预览 ${fileName}` : status === 'failed' ? `${fileName} 上传失败` : `${fileName} 正在上传`}
      title={ready ? `${fileName}（单击悬浮预览，拖动移动位置）` : fileName}
      onPointerDown={handleStickerPointerDown}
      onKeyDown={handleStickerKeyDown}
    >
      <div className="canvas-file-sticker-icon" data-tone={badge.tone} aria-hidden="true">
        <Icon size={20} strokeWidth={1.9} />
      </div>

      <div className="canvas-file-sticker-info">
        <strong className="canvas-file-sticker-name" title={fileName}>{fileName}</strong>
        {status === 'uploading' && (
          <div className="canvas-file-progress">
            <span>上传中 · {progress}%</span>
            <progress value={progress} max={100} aria-label="文件上传进度" />
          </div>
        )}
        {status === 'failed' && <span className="canvas-file-error">上传失败</span>}
        {ready && (
          <small className="canvas-file-sticker-meta">
            <span>{badge.label}</span>
            <span className="canvas-file-sticker-dot" aria-hidden="true">·</span>
            <span>{formatBytes(size)}</span>
            {locked && <Lock size={10} className="canvas-file-sticker-lock-icon" aria-label="已锁定" />}
          </small>
        )}
      </div>

      {ready && assetId && (
        <div
          className="canvas-file-sticker-actions"
          data-sticker-action="true"
          onPointerDown={stopCanvasEvent}
          onDoubleClick={stopCanvasEvent}
          onKeyDown={stopCanvasEvent}
          onKeyUp={stopCanvasEvent}
        >
          <button
            type="button"
            className="canvas-file-sticker-action-btn"
            aria-label="在画布中以窗口展开预览"
            title={locked ? '已锁定，无法展开为窗口' : '在画布中以窗口展开预览'}
            disabled={readonly || locked}
            onClick={() => setFileDisplayMode(editor, shape, 'window')}
          >
            <AppWindow size={13} aria-hidden="true" />
          </button>
          <a
            href={api.assetContentUrl(assetId, 'raw')}
            download={fileName}
            className="canvas-file-sticker-action-btn"
            aria-label={`下载 ${fileName}`}
            title={`下载 ${fileName}`}
          >
            <Download size={13} aria-hidden="true" />
          </a>
        </div>
      )}

      {preview && assetId && (
        <GlancePreview id={assetId} name={fileName} mime={mime} size={size} onClose={() => setPreview(false)} />
      )}
    </HTMLContainer>
  )
}
