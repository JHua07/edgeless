import { EDGELESS_MINDMAP_SHAPE_TYPE } from '@edgeless/shared'
import type { EdgelessMindmapShapeProps } from '@edgeless/shared'
import { BaseBoxShapeUtil, HTMLContainer, T, useEditor, useIsEditing, useValue } from 'tldraw'
import type { TLShape } from 'tldraw'
import { endCardEditing, stopCanvasEvent, SvgLabel } from '../shape-content'
import { getMindmapNodes, mindmapSize, organizeMindmap, trackMindmapCopy } from './mindmap-actions'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_MINDMAP_SHAPE_TYPE]: EdgelessMindmapShapeProps
  }
}

export type MindmapShape = Extract<TLShape, { type: typeof EDGELESS_MINDMAP_SHAPE_TYPE }>

const rootColor = '#005BAB'

function nodeColor(shape: MindmapShape) {
  if (shape.props.side === 'root') return rootColor
  return /^#[\da-f]{6}$/i.test(shape.props.color) ? shape.props.color : '#0075DE'
}

export class EdgelessMindmapShapeUtil extends BaseBoxShapeUtil<MindmapShape> {
  static override type = EDGELESS_MINDMAP_SHAPE_TYPE
  static override props = {
    w: T.number, h: T.number, text: T.string, treeId: T.string, parentId: T.string.nullable(),
    side: T.literalEnum('root', 'left', 'right'), collapsed: T.boolean, order: T.number, color: T.string,
  } satisfies { [K in keyof EdgelessMindmapShapeProps]: T.Validator<EdgelessMindmapShapeProps[K]> }

  getDefaultProps(): EdgelessMindmapShapeProps {
    return { ...mindmapSize, text: '中心主题', treeId: '', parentId: null, side: 'root', collapsed: false, order: 0, color: rootColor }
  }

  override canEdit() { return true }
  override canResize() { return false }

  override onBeforeDuplicate(source: MindmapShape, copy: MindmapShape) {
    trackMindmapCopy(this.editor, source, copy)
  }

  component(shape: MindmapShape) { return <MindmapNode shape={shape} /> }

  getIndicatorPath({ props: { w, h } }: MindmapShape) {
    const path = new Path2D()
    path.roundRect(0, 0, w, h, h / 2)
    return path
  }

  override toSvg(shape: MindmapShape) {
    const { w, h, side, text, collapsed } = shape.props
    const root = side === 'root'
    const color = nodeColor(shape)
    return <g>
      <rect x={1} y={1} width={w - 2} height={h - 2} rx={h / 2} fill={root ? color : '#ffffff'} stroke={color} strokeWidth={2} />
      <SvgLabel x={12} y={h / 2 + 5} width={w - 24} text={text} size={15} centered bold color={root ? '#ffffff' : color} />
      {collapsed && <circle cx={w - 9} cy={h / 2} r={3} fill={root ? '#ffffff' : color} />}
    </g>
  }
}

function MindmapNode({ shape }: { shape: MindmapShape }) {
  const editor = useEditor()
  const editing = useIsEditing(shape.id)
  const readonly = useValue('mindmap readonly', () => editor.getIsReadonly(), [editor])
  const { w, h, text, side, treeId, collapsed } = shape.props
  const childCount = useValue('mindmap child count', () =>
    getMindmapNodes(editor, treeId).filter(node => node.props.parentId === shape.id).length, [editor, treeId, shape.id])
  const color = nodeColor(shape)
  const root = side === 'root'

  function toggleCollapse() {
    editor.markHistoryStoppingPoint('toggle mindmap branch')
    editor.run(() => {
      const current = editor.getShape(shape.id)
      if (current?.type !== EDGELESS_MINDMAP_SHAPE_TYPE) return
      editor.updateShape({ id: shape.id, type: shape.type, props: { collapsed: !current.props.collapsed } })
      if (editor.getSelectedShapes().some(selected => editor.isShapeHidden(selected))) editor.select(shape.id)
      organizeMindmap(editor, treeId)
    })
  }

  return <HTMLContainer className="mindmap-node" data-root={root} style={{ width: w, height: h, color, borderColor: color,
    backgroundColor: root ? color : '#fff' }}>
    {editing ? <input autoFocus aria-label="节点文本" value={text} onFocus={event => event.currentTarget.select()}
      onPointerDown={stopCanvasEvent} onKeyUp={stopCanvasEvent} onPaste={stopCanvasEvent}
      onKeyDown={event => {
        event.stopPropagation()
        if (!event.nativeEvent.isComposing && ['Enter', 'Escape', 'Tab'].includes(event.key)) {
          event.preventDefault()
          endCardEditing(editor)
        }
      }} onChange={event => editor.updateShape({ id: shape.id, type: shape.type, props: { text: event.target.value } })} />
      : <span title={text}>{text}</span>}
    {childCount > 0 && <button type="button" className="mindmap-collapse" disabled={readonly || shape.isLocked}
      aria-label={collapsed ? `展开 ${childCount} 个子节点` : '收起子节点'} aria-expanded={!collapsed}
      onPointerDown={stopCanvasEvent} onKeyDown={stopCanvasEvent} onClick={toggleCollapse}>
      {collapsed ? `+${childCount}` : '−'}
    </button>}
  </HTMLContainer>
}
