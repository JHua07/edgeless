import type { Editor, TLShapeId } from 'tldraw'

export function stopCanvasEvent(event: { stopPropagation(): void }) {
  event.stopPropagation()
}

export function startCardEditing(editor: Editor, id: TLShapeId) {
  editor.markHistoryStoppingPoint('edit card')
  editor.select(id).setEditingShape(id).setCurrentTool('select.editing_shape')
}

export function focusCanvas(editor: Editor) {
  editor.focus({ focusContainer: false })
  editor.getContainer().focus()
}

export function endCardEditing(editor: Editor) {
  editor.setCurrentTool('select.idle')
  focusCanvas(editor)
}

export function safeHttpUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}

export function SvgLabel({ x, y, width, text, size = 14, color = '#202b35', bold = false, centered = false }: {
  x: number, y: number, width: number, text: string, size?: number, color?: string, bold?: boolean, centered?: boolean
}) {
  return <svg x={x} y={y - size} width={Math.max(0, width)} height={size * 1.4} overflow="hidden">
    <text x={centered ? width / 2 : 0} y={size} textAnchor={centered ? 'middle' : 'start'}
      fontFamily="system-ui, sans-serif" fontSize={size} fontWeight={bold ? 650 : 400} fill={color}>{text}</text>
  </svg>
}
