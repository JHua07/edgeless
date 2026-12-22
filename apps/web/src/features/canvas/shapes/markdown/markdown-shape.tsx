import { EDGELESS_MARKDOWN_SHAPE_TYPE } from '@edgeless/shared'
import type { EdgelessMarkdownShapeProps } from '@edgeless/shared'
import { useMemo } from 'react'
import { BaseBoxShapeUtil, HTMLContainer, T, useEditor, useIsEditing, useToasts, useValue } from 'tldraw'
import type { TLShape } from 'tldraw'
import { endCardEditing, startCardEditing, stopCanvasEvent, SvgLabel } from '../shape-content'
import { renderMarkdown } from './markdown-render'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_MARKDOWN_SHAPE_TYPE]: EdgelessMarkdownShapeProps
  }
}

type MarkdownShape = Extract<TLShape, { type: typeof EDGELESS_MARKDOWN_SHAPE_TYPE }>

export const markdownSize = { w: 410, h: 330 }

export class EdgelessMarkdownShapeUtil extends BaseBoxShapeUtil<MarkdownShape> {
  static override type = EDGELESS_MARKDOWN_SHAPE_TYPE
  static override props = {
    w: T.number, h: T.number, title: T.string, content: T.string,
  } satisfies { [K in keyof EdgelessMarkdownShapeProps]: T.Validator<EdgelessMarkdownShapeProps[K]> }

  getDefaultProps(): EdgelessMarkdownShapeProps {
    return { ...markdownSize, title: 'Markdown', content: '# 新笔记\n\n用 Markdown 记录想法，或粘贴一段代码。\n\n```javascript\nconst note = "你好，Edgeless"\n```' }
  }

  override canEdit() { return true }
  override canResize() { return true }

  component(shape: MarkdownShape) { return <MarkdownCard shape={shape} /> }

  getIndicatorPath({ props: { w, h } }: MarkdownShape) {
    const path = new Path2D()
    path.roundRect(0, 0, w, h, 14)
    return path
  }

  override toSvg({ props: { w, h, title, content } }: MarkdownShape) {
    return <g>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={14} fill="#ffffff" stroke="#d9e0e7" />
      <SvgLabel x={14} y={25} width={w - 28} text={title} bold />
      <path d={`M1 38 H${w - 1}`} stroke="#d9e0e7" />
      <foreignObject className="tl-export-embed-styles" x={1} y={39} width={Math.max(0, w - 2)} height={Math.max(0, h - 41)}>
        <div className="markdown-preview markdown-export" dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }} />
      </foreignObject>
    </g>
  }
}

function MarkdownCard({ shape }: { shape: MarkdownShape }) {
  const editor = useEditor()
  const editing = useIsEditing(shape.id)
  const readonly = useValue('markdown readonly', () => editor.getIsReadonly(), [editor])
  const { addToast } = useToasts()
  const { w, h, title, content } = shape.props
  const preview = useMemo(() => editing ? '' : renderMarkdown(content, true), [content, editing])

  function update(props: Partial<EdgelessMarkdownShapeProps>) {
    editor.updateShape({ id: shape.id, type: shape.type, props })
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      addToast({ title: '已复制代码', severity: 'success' })
    } catch {
      addToast({ title: '无法访问剪贴板，请选中代码后复制。', severity: 'error' })
    }
  }

  return <HTMLContainer className="canvas-content-card markdown-card" style={{ width: w, height: h }}>
    <header className="canvas-card-header">
      {editing ? <input aria-label="Markdown 标题" value={title} onChange={event => update({ title: event.target.value })}
        onPointerDown={stopCanvasEvent} onPaste={stopCanvasEvent} onKeyUp={stopCanvasEvent} onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) endCardEditing(editor)
        }} /> : <strong title={title}>{title || 'Markdown'}</strong>}
      <button type="button" className="canvas-card-action" disabled={readonly || shape.isLocked}
        onPointerDown={stopCanvasEvent} onKeyDown={stopCanvasEvent}
        onClick={() => editing ? endCardEditing(editor) : startCardEditing(editor, shape.id)}>{editing ? '预览' : '编辑'}</button>
    </header>
    {editing ? <textarea className="markdown-input" autoFocus aria-label="Markdown 内容" spellCheck={false} value={content}
      onChange={event => update({ content: event.target.value })} onPointerDown={stopCanvasEvent}
      onKeyUp={stopCanvasEvent} onPaste={stopCanvasEvent} onWheel={stopCanvasEvent} onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) endCardEditing(editor)
      }} /> : <div className="markdown-preview" onWheel={stopCanvasEvent}
      onPointerDown={event => {
        if ((event.target as Element).closest('a, button')) event.stopPropagation()
      }}
      onKeyDown={event => {
        if ((event.target as Element).closest('a, button')) event.stopPropagation()
      }}
      onClick={event => {
        const button = (event.target as Element).closest('[data-copy-code]')
        const code = button?.parentElement?.querySelector('pre code')?.textContent
        if (code !== undefined && code !== null) void copyCode(code)
      }} dangerouslySetInnerHTML={{ __html: preview }} />}
  </HTMLContainer>
}
