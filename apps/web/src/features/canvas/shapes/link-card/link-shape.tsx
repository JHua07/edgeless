import { EDGELESS_LINK_SHAPE_TYPE } from '@edgeless/shared'
import type { EdgelessLinkShapeProps } from '@edgeless/shared'
import { ExternalLink, Link2 } from 'lucide-react'
import { BaseBoxShapeUtil, FileHelpers, HTMLContainer, T, useEditor, useIsEditing, useValue } from 'tldraw'
import type { TLShape } from 'tldraw'
import { api } from '../../../../api'
import { endCardEditing, safeHttpUrl, startCardEditing, stopCanvasEvent, SvgLabel } from '../shape-content'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_LINK_SHAPE_TYPE]: EdgelessLinkShapeProps
  }
}

type LinkShape = Extract<TLShape, { type: typeof EDGELESS_LINK_SHAPE_TYPE }>

export const linkCardSize = { w: 320, h: 170 }

export class EdgelessLinkShapeUtil extends BaseBoxShapeUtil<LinkShape> {
  static override type = EDGELESS_LINK_SHAPE_TYPE
  static override props = {
    w: T.number, h: T.number, url: T.string, title: T.string, description: T.string,
    siteName: T.string, imageAssetId: T.string.nullable(), faviconUrl: T.string,
    status: T.literalEnum('loading', 'ready', 'fallback'),
  } satisfies { [K in keyof EdgelessLinkShapeProps]: T.Validator<EdgelessLinkShapeProps[K]> }

  getDefaultProps(): EdgelessLinkShapeProps {
    return { ...linkCardSize, url: '', title: '', description: '', siteName: '', imageAssetId: null, faviconUrl: '', status: 'loading' }
  }

  override canEdit(shape: LinkShape) { return shape.props.status !== 'loading' }
  override canResize() { return true }

  component(shape: LinkShape) { return <LinkCard shape={shape} /> }

  getIndicatorPath({ props: { w, h } }: LinkShape) {
    const path = new Path2D()
    path.roundRect(0, 0, w, h, 14)
    return path
  }

  override async toSvg({ props: { w, h, imageAssetId, title, url, siteName, description, status } }: LinkShape) {
    let cover: string | undefined
    if (imageAssetId) {
      try {
        const signal = AbortSignal.timeout(2000)
        const response = await fetch(api.assetContentUrl(imageAssetId, 'preview'), { signal })
        const mime = response.headers.get('content-type') ?? ''
        if (response.ok && /^image\/(png|jpe?g|webp|gif|avif)(?:;|$)/i.test(mime)) {
          const blob = await response.blob()
          signal.throwIfAborted()
          cover = await new Promise<string>((resolve, reject) => {
            const abort = () => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            void FileHelpers.blobToDataUrl(blob).then(resolve, reject)
              .finally(() => signal.removeEventListener('abort', abort))
          })
        }
      } catch {
        // A missing cover leaves the bookmark text available in the export.
      }
    }
    const textTop = cover ? Math.round(h * 0.43) + 12 : 12
    const href = safeHttpUrl(url)
    return <g>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#ffffff" stroke="#d9e0e7" />
      {cover && <image x={10} y={10} width={Math.max(0, w - 20)} height={Math.max(0, textTop - 12)} href={cover}
        preserveAspectRatio="xMidYMid slice" />}
      <svg x={12} y={textTop} width={Math.max(0, w - 24)} height={Math.max(0, h - textTop - 8)} overflow="hidden">
        <SvgLabel x={0} y={13} width={w - 24} text={siteName || '链接卡片'} size={12} color="#586b7a" />
        <SvgLabel x={0} y={35} width={w - 24} text={status === 'loading' ? '正在读取链接…' : title || url} size={16} bold />
        {description && <SvgLabel x={0} y={55} width={w - 24} text={description} size={13} color="#586b7a" />}
        {href && <a href={href} target="_blank" rel="noopener noreferrer">
          <SvgLabel x={0} y={description ? 76 : 55} width={w - 24} text={url} size={12} color="#285d94" />
        </a>}
      </svg>
    </g>
  }
}

function LinkCard({ shape }: { shape: LinkShape }) {
  const editor = useEditor()
  const editing = useIsEditing(shape.id)
  const readonly = useValue('link card readonly', () => editor.getIsReadonly(), [editor])
  const { w, h, url, title, description, siteName, imageAssetId, status } = shape.props
  const href = safeHttpUrl(url)

  function update(props: Partial<EdgelessLinkShapeProps>) {
    editor.updateShape({ id: shape.id, type: shape.type, props })
  }

  return <HTMLContainer className="canvas-content-card link-card" style={{ width: w, height: h }}>
    {imageAssetId && !editing && <img className="link-cover" src={api.assetContentUrl(imageAssetId, 'preview')} alt="" draggable={false} />}
    <header className="canvas-card-header">
      <Link2 size={15} aria-hidden="true" />
      <strong title={siteName}>{siteName || '链接卡片'}</strong>
      {status !== 'loading' && <button type="button" className="canvas-card-action" disabled={readonly || shape.isLocked}
        onPointerDown={stopCanvasEvent} onKeyDown={stopCanvasEvent}
        onClick={() => editing ? endCardEditing(editor) : startCardEditing(editor, shape.id)}>{editing ? '完成' : '编辑'}</button>}
    </header>
    {editing ? <div className="link-form" onPointerDown={stopCanvasEvent} onPaste={stopCanvasEvent}
      onKeyUp={stopCanvasEvent} onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) endCardEditing(editor)
      }}>
      <input autoFocus aria-label="链接标题" placeholder="链接标题" value={title} onChange={event => update({ title: event.target.value })} />
      <textarea aria-label="链接描述" placeholder="链接描述" value={description} onChange={event => update({ description: event.target.value })} />
    </div> : <div className="link-body">
      {status === 'loading' ? <span role="status">正在读取链接…</span> : <>
        <strong className="link-title" title={title || url}>{title || url}</strong>
        {description && <p title={description}>{description}</p>}
        {href && <a href={href} target="_blank" rel="noopener noreferrer" title={url}
          onPointerDown={stopCanvasEvent} onKeyDown={stopCanvasEvent}><ExternalLink size={12} aria-hidden="true" /><span>{url}</span></a>}
      </>}
    </div>}
  </HTMLContainer>
}
