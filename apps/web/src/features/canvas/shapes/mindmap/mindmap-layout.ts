import { hierarchy, tree } from 'd3-hierarchy'
import type { EdgelessMindmapShapeProps } from '@edgeless/shared'

type MindmapNode = { id: string, x: number, y: number, props: EdgelessMindmapShapeProps }

export function mindmapChildren<Node extends MindmapNode>(nodes: Node[]) {
  const children = new Map<string, Node[]>()
  for (const node of nodes) {
    const parentId = node.props.parentId
    if (!parentId) continue
    const siblings = children.get(parentId) ?? []
    siblings.push(node)
    children.set(parentId, siblings)
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => a.props.order - b.props.order || a.id.localeCompare(b.id))
  }
  return children
}

export function layoutMindmap(nodes: MindmapNode[], root: MindmapNode) {
  const children = mindmapChildren(nodes)
  const positions = new Map([[root.id, { x: root.x, y: root.y }]])
  const rowHeight = Math.max(root.props.h, ...nodes.map(node => node.props.h)) + 24
  const centerY = root.y + root.props.h / 2
  if (root.props.collapsed) return positions

  for (const side of ['left', 'right'] as const) {
    const branch = hierarchy(root, node => {
      if (node.props.collapsed) return []
      const next = children.get(node.id) ?? []
      return node.id === root.id ? next.filter(child => (child.props.side === 'left') === (side === 'left')) : next
    })
    const layout = tree<MindmapNode>().nodeSize([rowHeight, 1])(branch)
    const widths = new Map<number, number>()
    layout.each(({ depth, data }) => widths.set(depth, Math.max(widths.get(depth) ?? 0, data.props.w)))
    const offsets = [0]
    for (let depth = 1; depth <= layout.height; depth++) {
      offsets[depth] = offsets[depth - 1]! + widths.get(depth - 1)! + 68
    }
    layout.each(({ data, depth, x }) => {
      if (!depth) return
      const offset = offsets[depth]!
      positions.set(data.id, {
        x: side === 'right' ? root.x + offset : root.x + root.props.w - offset - data.props.w,
        y: centerY + x - data.props.h / 2,
      })
    })
  }
  return positions
}
