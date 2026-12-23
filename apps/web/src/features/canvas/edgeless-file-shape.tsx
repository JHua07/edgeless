import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import type { Asset, EdgelessFileShapeProps } from '@edgeless/shared'
import { Download, ExternalLink, Eye } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BaseBoxShapeUtil, HTMLContainer, T } from 'tldraw'
import type { Editor, TLEditorRunOptions, TLShape, TLShapeId } from 'tldraw'
import { api } from '../../api'
import {
  classifyDocument, documentBadge, isDocumentCardKind, isGlancePreviewable,
  loadDocxPreview, loadPdfThumbnail, loadTextPreview,
} from '../../lib/document-preview'
import type { DocumentKind } from '../../lib/document-preview'
import { fileIcon, formatBytes } from '../../lib/files'
import { GlancePreview } from '../../lib/glance-preview'
import { SvgLabel } from './shapes/shape-content'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_FILE_SHAPE_TYPE]: EdgelessFileShapeProps
  }
}

type EdgelessFileShape = Extract<TLShape, { type: typeof EDGELESS_FILE_SHAPE_TYPE }>

export const fileCardSize = { w: 265, h: 118 }
export const documentCardSize = { w: 224, h: 256 }

export function cardSizeForFile(fileName: string, mime: string) {
  return isDocumentCardKind(classifyDocument(fileName, mime)) ? documentCardSize : fileCardSize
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

export class EdgelessFileShapeUtil extends BaseBoxShapeUtil<EdgelessFileShape> {
  static override type = EDGELESS_FILE_SHAPE_TYPE
  static override props = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
  } satisfies { [K in keyof EdgelessFileShapeProps]: T.Validator<EdgelessFileShapeProps[K]> }

  getDefaultProps(): EdgelessFileShapeProps {
    return { ...fileCardSize, assetId: null, fileName: '文件', mime: 'application/octet-stream', size: 0, status: 'uploading', progress: 0 }
  }

  override canResize() { return false }

  component(shape: EdgelessFileShape) {
    return <FileCard shape={shape} />
  }

  getIndicatorPath(shape: EdgelessFileShape) {
    const path = new Path2D()
    path.roundRect(0, 0, shape.props.w, shape.props.h, 14)
    return path
  }

  override toSvg({ props: { w, h, fileName, mime, size, status, progress } }: EdgelessFileShape) {
    const kind = classifyDocument(fileName, mime)
    const badge = documentBadge(kind)
    const Icon = fileIcon(mime)
    const accent = badge.tone === 'pdf' ? '#c53030' : badge.tone === 'word' ? '#1d5ec4' : '#315442'
    const soft = badge.tone === 'pdf' ? '#fdeceb' : badge.tone === 'word' ? '#e9f2ff' : '#e9f0e7'
    return <g>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#fcfcfa" stroke="#daddd8" />
      <rect x={13} y={13} width={39} height={39} rx={10} fill={soft} />
      <Icon x={21} y={21} size={23} color={accent} />
      <SvgLabel x={62} y={30} width={w - 75} text={fileName} bold />
      <SvgLabel x={62} y={46} width={w - 75} text={`${badge.label} · ${formatBytes(size)}`} size={12} color="#5c655e" />
      <SvgLabel x={13} y={h - 18} width={w - 26} size={12} color={status === 'failed' ? '#a83838' : accent}
        text={status === 'ready' ? '文档缩略图' : status === 'failed' ? '上传失败' : `上传中 · ${progress}%`} />
    </g>
  }
}

function useDocumentThumbnail(assetId: string | null, kind: DocumentKind, ready: boolean) {
  const [thumb, setThumb] = useState<{ imageUrl?: string, pageCount?: number, excerpt?: string } | null>(null)

  useEffect(() => {
    if (!ready || !assetId) return
    let cancelled = false
    if (kind === 'pdf') {
      void loadPdfThumbnail(assetId).then(data => {
        if (!cancelled) setThumb({ imageUrl: data.dataUrl, pageCount: data.pageCount })
      }).catch(() => {})
    } else if (kind === 'docx') {
      void loadDocxPreview(assetId).then(data => {
        if (!cancelled) setThumb({ excerpt: data.excerpt })
      }).catch(() => {})
    } else if (kind === 'markdown' || kind === 'text') {
      void loadTextPreview(assetId).then(data => {
        if (!cancelled) setThumb({ excerpt: data.excerpt })
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [assetId, kind, ready])

  return thumb
}

function FileCard({ shape }: { shape: EdgelessFileShape }) {
  const { w, h, fileName, mime, size, status, assetId, progress } = shape.props
  const [preview, setPreview] = useState(false)
  const kind = classifyDocument(fileName, mime)
  const badge = documentBadge(kind)
  const isDocCard = isDocumentCardKind(kind)
  const canPreview = isGlancePreviewable(kind)
  const Icon = fileIcon(mime)
  const ready = status === 'ready' && Boolean(assetId)
  const thumb = useDocumentThumbnail(assetId, kind, ready && isDocCard)
  const tallSticker = isDocCard && h >= 180

  if (tallSticker) {
    return (
      <HTMLContainer className="canvas-file-card canvas-doc-sticker" data-tone={badge.tone} style={{ width: w, height: h }}>
        <button type="button" className="canvas-doc-thumb"
          disabled={!ready}
          aria-label={ready ? `小窗预览 ${fileName}` : `${fileName} 正在上传`}
          title={ready ? `点击小窗预览 ${fileName}` : fileName}
          onPointerDown={event => { if (ready) event.stopPropagation() }}
          onClick={() => { if (ready) setPreview(true) }}>
          <span className="canvas-doc-badge" data-tone={badge.tone}>{badge.label}</span>
          {thumb?.pageCount && <span className="canvas-doc-pages">{thumb.pageCount} 页</span>}
          {thumb?.imageUrl ? (
            <img className="canvas-doc-pdf-img" src={thumb.imageUrl} alt="" draggable={false} />
          ) : (
            <div className="canvas-doc-sheet" data-tone={badge.tone}>
              <div className="canvas-doc-sheet-head">
                <Icon size={15} aria-hidden="true" />
                <span>{fileName}</span>
              </div>
              {thumb?.excerpt ? (
                <p className="canvas-doc-sheet-excerpt">{thumb.excerpt}</p>
              ) : (
                <div className="canvas-doc-sheet-lines" aria-hidden="true">
                  <span /><span /><span /><span />
                </div>
              )}
            </div>
          )}
          {ready && (
            <span className="canvas-doc-hover-pill" aria-hidden="true">
              <Eye size={13} />小窗查看
            </span>
          )}
        </button>

        <div className="canvas-doc-footer">
          {status === 'uploading' && (
            <div className="canvas-file-progress">
              <span>上传中 · {progress}%</span>
              <progress value={progress} max={100} aria-label="文件上传进度" />
            </div>
          )}
          {status === 'failed' && <span className="canvas-file-error">上传失败</span>}
          {ready && assetId && (
            <>
              <div className="canvas-doc-meta">
                <button type="button" className="canvas-doc-link" title={fileName}
                  onPointerDown={event => event.stopPropagation()}
                  onClick={() => setPreview(true)}>
                  <span>{fileName}</span>
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
                <small>{badge.label} · {formatBytes(size)}</small>
              </div>
              <a className="canvas-doc-download" href={api.assetContentUrl(assetId, 'raw')} download={fileName}
                aria-label={`下载 ${fileName}`} title={`下载 ${fileName}`}
                onPointerDown={event => event.stopPropagation()}>
                <Download size={14} aria-hidden="true" />
              </a>
            </>
          )}
        </div>
        {preview && assetId && <GlancePreview id={assetId} name={fileName} mime={mime} size={size} onClose={() => setPreview(false)} />}
      </HTMLContainer>
    )
  }

  return (
    <HTMLContainer className="canvas-file-card" style={{ width: w, height: h }}>
      <div className="canvas-file-title">
        <span data-tone={badge.tone}>
          {thumb?.imageUrl ? <img className="canvas-file-mini-thumb" src={thumb.imageUrl} alt="" draggable={false} />
            : <Icon size={23} aria-hidden="true" />}
        </span>
        <div><strong title={fileName}>{fileName}</strong><small>{formatBytes(size)}</small></div>
      </div>
      {status === 'uploading' && <div className="canvas-file-progress">
        <span>上传中 · {progress}%</span><progress value={progress} max={100} aria-label="文件上传进度" />
      </div>}
      {status === 'failed' && <span className="canvas-file-error">上传失败</span>}
      {ready && assetId && <div className="canvas-file-actions" onPointerDown={event => event.stopPropagation()}>
        {canPreview && <button type="button" onClick={() => setPreview(true)}><Eye size={14} />小窗预览</button>}
        <a href={api.assetContentUrl(assetId, 'raw')} download={fileName}><Download size={14} />下载</a>
      </div>}
      {preview && assetId && <GlancePreview id={assetId} name={fileName} mime={mime} size={size} onClose={() => setPreview(false)} />}
    </HTMLContainer>
  )
}
