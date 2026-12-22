import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import type { Asset, EdgelessFileShapeProps } from '@edgeless/shared'
import { Download, Eye } from 'lucide-react'
import { useState } from 'react'
import { BaseBoxShapeUtil, HTMLContainer, T } from 'tldraw'
import type { Editor, TLEditorRunOptions, TLShape, TLShapeId } from 'tldraw'
import { api } from '../../api'
import { fileIcon, formatBytes } from '../../lib/files'
import { MediaPreview } from '../../lib/media-preview'
import { SvgLabel } from './shapes/shape-content'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_FILE_SHAPE_TYPE]: EdgelessFileShapeProps
  }
}

type EdgelessFileShape = Extract<TLShape, { type: typeof EDGELESS_FILE_SHAPE_TYPE }>

export const fileCardSize = { w: 265, h: 118 }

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
    const Icon = fileIcon(mime)
    return <g>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#fcfcfa" stroke="#daddd8" />
      <rect x={13} y={13} width={39} height={39} rx={10} fill="#e9f0e7" />
      <Icon x={21} y={21} size={23} color="#315442" />
      <SvgLabel x={62} y={30} width={w - 75} text={fileName} bold />
      <SvgLabel x={62} y={46} width={w - 75} text={formatBytes(size)} size={12} color="#5c655e" />
      <SvgLabel x={13} y={h - 18} width={w - 26} size={12} color={status === 'failed' ? '#a83838' : '#315442'}
        text={status === 'ready' ? '附件' : status === 'failed' ? '上传失败' : `上传中 · ${progress}%`} />
    </g>
  }
}

function FileCard({ shape }: { shape: EdgelessFileShape }) {
  const { w, h, fileName, mime, size, status, assetId, progress } = shape.props
  const [preview, setPreview] = useState(false)
  const Icon = fileIcon(mime)
  const isMedia = /^(image|audio|video)\//.test(mime)
  const ready = status === 'ready' && assetId
  return (
    <HTMLContainer className="canvas-file-card" style={{ width: w, height: h }}>
      <div className="canvas-file-title">
        <span><Icon size={23} aria-hidden="true" /></span>
        <div><strong title={fileName}>{fileName}</strong><small>{formatBytes(size)}</small></div>
      </div>
      {status === 'uploading' && <div className="canvas-file-progress">
        <span>上传中 · {progress}%</span><progress value={progress} max={100} aria-label="文件上传进度" />
      </div>}
      {status === 'failed' && <span className="canvas-file-error">上传失败</span>}
      {ready && <div className="canvas-file-actions" onPointerDown={event => event.stopPropagation()}>
        <a href={api.assetContentUrl(assetId, 'raw')} download={fileName}><Download size={14} />下载</a>
        {isMedia && <button type="button" onClick={() => setPreview(true)}><Eye size={14} />预览</button>}
      </div>}
      {preview && assetId && <MediaPreview id={assetId} name={fileName} mime={mime} onClose={() => setPreview(false)} />}
    </HTMLContainer>
  )
}
