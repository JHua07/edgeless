import { EDGELESS_MINDMAP_SHAPE_TYPE } from '@edgeless/shared'
import { createShapeId } from 'tldraw'
import type { Editor, TLPageId, TLShape, TLShapeId } from 'tldraw'
import type { MindmapShape } from './mindmap-shape'
import { layoutMindmap, mindmapChildren } from './mindmap-layout'

const branchColors = ['#4275c6', '#32856b', '#985ab1', '#b26833', '#a64b69', '#427f91']
export const mindmapSize = { w: 176, h: 48 }

function getMindmapNode(editor: Editor, id: string) {
  const shape = editor.getShape(id as TLShapeId)
  return shape?.type === EDGELESS_MINDMAP_SHAPE_TYPE ? shape : undefined
}

function shapesOnPage(editor: Editor, pageId: TLPageId) {
  if (pageId === editor.getCurrentPageId()) return editor.getCurrentPageShapes()
  return [...editor.getPageShapeIds(pageId)].flatMap(id => {
    const shape = editor.getShape(id)
    return shape ? [shape] : []
  })
}

export function getMindmapNodes(editor: Editor, treeId: string, pageId = editor.getCurrentPageId()) {
  return shapesOnPage(editor, pageId).filter((shape): shape is MindmapShape =>
    shape.type === EDGELESS_MINDMAP_SHAPE_TYPE && shape.props.treeId === treeId)
}

function isMindmapNodeHidden(editor: Editor, node: MindmapShape) {
  const seen = new Set<string>([node.id])
  const { treeId } = node.props
  let parentId = node.props.parentId
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = getMindmapNode(editor, parentId)
    if (!parent || parent.props.treeId !== treeId) break
    if (parent.props.collapsed) return true
    parentId = parent.props.parentId
  }
  return false
}

export function mindmapShapeVisibility(shape: TLShape, editor: Editor) {
  if (shape.type === EDGELESS_MINDMAP_SHAPE_TYPE) return isMindmapNodeHidden(editor, shape) ? 'hidden' : 'inherit'
  if (shape.type === 'arrow') {
    if (typeof shape.meta.edgelessMindmapEdge === 'string') {
      const child = typeof shape.meta.childId === 'string' && getMindmapNode(editor, shape.meta.childId)
      return !child || isMindmapNodeHidden(editor, child) ? 'hidden' : 'inherit'
    }
    // Ordinary arrows remain bound while a mindmap endpoint is collapsed.
    if (editor.getBindingsFromShape(shape.id, 'arrow').some(binding => {
      const endpoint = getMindmapNode(editor, binding.toId)
      return endpoint && isMindmapNodeHidden(editor, endpoint)
    })) return 'hidden'
  }
  return 'inherit'
}

export function organizeMindmap(editor: Editor, treeId: string, pageId = editor.getCurrentPageId()) {
  const nodes = getMindmapNodes(editor, treeId, pageId)
  const root = nodes.find(node => node.props.parentId === null)
  if (!root) return
  const pageNodes = nodes.map(node => {
    const { x, y } = editor.getShapePageTransform(node).point()
    return { ...node, x, y }
  })
  const positions = layoutMindmap(pageNodes, pageNodes.find(node => node.id === root.id)!)
  editor.updateShapes(nodes.flatMap(node => {
    const position = positions.get(node.id)
    if (!position) return []
    const pagePoint = editor.getPointInParentSpace(node, position)
    if (pagePoint.x === node.x && pagePoint.y === node.y) return []
    return [{ id: node.id, type: node.type, x: pagePoint.x, y: pagePoint.y }]
  }))

  const byId = new Map(nodes.map(node => [node.id as string, node]))
  const edges = new Map(shapesOnPage(editor, pageId).filter(shape =>
    shape.type === 'arrow' && shape.meta.edgelessMindmapEdge === treeId)
    .map(edge => [edge.meta.childId, edge]))
  for (const child of nodes) {
    const parent = child.props.parentId && byId.get(child.props.parentId)
    if (!parent || !positions.has(child.id)) continue
    const left = positions.get(child.id)!.x < positions.get(parent.id)!.x
    const start = positions.get(parent.id)!
    const end = positions.get(child.id)!
    const dy = end.y + child.props.h / 2 - start.y - parent.props.h / 2
    const bend = Math.sign(dy) * (left ? -1 : 1) * Math.min(Math.abs(dy) * 0.22, 48)
    const edge = edges.get(child.id)
    const id = edge?.id ?? createShapeId()
    if (!edge) {
      editor.createShape({
        id, type: 'arrow', parentId: pageId, x: start.x, y: start.y,
        meta: { edgelessMindmapEdge: treeId, parentId: parent.id, childId: child.id },
        props: { kind: 'arc', dash: 'solid', size: 's', color: 'grey', arrowheadEnd: 'none', bend },
      })
    } else if (edge.type === 'arrow' && edge.props.bend !== bend) {
      editor.updateShape({ id, type: 'arrow', props: { bend } })
    }
    const bindings = editor.getBindingsFromShape(id, 'arrow')
    for (const terminal of ['start', 'end'] as const) {
      const target = terminal === 'start' ? parent : child
      const x = (terminal === 'start') === left ? 0 : 1
      const existing = bindings.find(binding => binding.props.terminal === terminal)
      if (existing?.toId === target.id && existing.props.normalizedAnchor.x === x) continue
      if (existing) editor.deleteBindings([existing.id])
      editor.createBinding({ type: 'arrow', fromId: id, toId: target.id, props: {
        terminal, normalizedAnchor: { x, y: 0.5 }, isExact: true, isPrecise: true,
      } })
    }
  }
}

export function insertMindmap(editor: Editor) {
  const id = createShapeId()
  const point = editor.getViewportPageBounds().center
  editor.setCurrentTool('select.idle')
  editor.markHistoryStoppingPoint('insert mindmap')
  editor.createShape({ id, type: EDGELESS_MINDMAP_SHAPE_TYPE, parentId: editor.getCurrentPageId(),
    x: point.x - mindmapSize.w / 2, y: point.y - mindmapSize.h / 2, props: { treeId: id } })
  editor.select(id)
}

export function addMindmapNode(editor: Editor, selected: MindmapShape, sibling: boolean) {
  const parent = sibling && selected.props.parentId ? getMindmapNode(editor, selected.props.parentId) : selected
  if (!parent) return
  const id = createShapeId()
  const { treeId } = parent.props
  const siblings = mindmapChildren(getMindmapNodes(editor, treeId)).get(parent.id) ?? []
  const order = siblings.length ? siblings[siblings.length - 1]!.props.order + 1 : 0
  const rightCount = siblings.filter(node => node.props.side === 'right').length
  const side = parent.props.side !== 'root' ? parent.props.side : rightCount * 2 <= siblings.length ? 'right' : 'left'
  const color = parent.props.side === 'root' ? branchColors[siblings.length % branchColors.length]! : parent.props.color
  editor.markHistoryStoppingPoint('insert mindmap node')
  editor.run(() => {
    editor.updateShape({ id: parent.id, type: parent.type, props: { collapsed: false } })
    editor.createShape({ id, type: EDGELESS_MINDMAP_SHAPE_TYPE, parentId: editor.getCurrentPageId(),
      x: parent.x, y: parent.y, props: { treeId, parentId: parent.id, side, order, color, text: '新节点' } })
    organizeMindmap(editor, treeId)
    editor.select(id).setEditingShape(id).setCurrentTool('select.editing_shape')
  })
}

function deleteMindmapDescendants(editor: Editor, deleted: MindmapShape[], treeId: string, pageId: TLPageId) {
  const nodes = getMindmapNodes(editor, treeId, pageId)
  const children = mindmapChildren(nodes)
  const ids = new Set(deleted.map(node => node.id))
  const visited = new Set<TLShapeId>()
  const pending = [...deleted]
  while (pending.length) {
    const node = pending.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    if (editor.getShape(node.id) && !editor.isShapeOrAncestorLocked(node)) ids.add(node.id)
    pending.push(...(children.get(node.id) ?? []))
  }
  const edges = shapesOnPage(editor, pageId).filter(shape =>
    shape.type === 'arrow' && shape.meta.edgelessMindmapEdge === treeId)
  const removedEdges = edges.filter(shape =>
    (ids.has(shape.meta.parentId as TLShapeId) || ids.has(shape.meta.childId as TLShapeId)))
  editor.deleteShapes([...ids].filter(id => editor.getShape(id)))
  editor.run(() => {
    editor.deleteShapes(removedEdges)
    // Locked descendants survive. Promote each component whose parent was deleted.
    for (const node of nodes) {
      if (!ids.has(node.id) && ids.has(node.props.parentId as TLShapeId)) {
        remapMindmapTree(editor, node, children, ids, pageId, edges.filter(edge => editor.getShape(edge.id)))
      }
    }
  }, { ignoreShapeLock: true })
  organizeMindmap(editor, treeId, pageId)
}

function remapMindmapTree(editor: Editor, root: MindmapShape, children: Map<string, MindmapShape[]>,
  excluded: Set<TLShapeId>, pageId: TLPageId, copiedEdges: TLShape[] = []) {
  const treeId = root.id
  const updates: { id: TLShapeId, type: MindmapShape['type'], props: Partial<MindmapShape['props']> }[] = []
  const pending = [{ node: root, parentId: null as TLShapeId | null }]
  while (pending.length) {
    const { node, parentId } = pending.pop()!
    if (excluded.has(node.id)) continue
    excluded.add(node.id)
    updates.push({ id: node.id, type: node.type,
      props: { treeId, parentId, side: parentId ? node.props.side : 'root' } })
    for (const child of children.get(node.id) ?? []) pending.push({ node: child, parentId: node.id })
  }
  editor.updateShapes(updates)
  const parents = new Map(updates.map(({ id, props }) => [id, props.parentId]))
  for (const edge of copiedEdges) {
    const bindings = editor.getBindingsFromShape(edge.id, 'arrow')
    const parentId = bindings.find(binding => binding.props.terminal === 'start')?.toId
    const childId = bindings.find(binding => binding.props.terminal === 'end')?.toId
    if (parentId && childId && parents.get(childId) === parentId) {
      editor.updateShape({ id: edge.id, type: 'arrow', meta: { edgelessMindmapEdge: treeId, parentId, childId } })
    }
  }
  organizeMindmap(editor, treeId, pageId)
}

const pendingCopies = new WeakMap<Editor, Map<TLShapeId, TLShapeId>>()

export function trackMindmapCopy(editor: Editor, source: MindmapShape, copy: MindmapShape) {
  const pending = pendingCopies.get(editor)
  if (!pending) return
  pending.set(copy.id, source.id)
  // The native copier can reject the batch, for example at the page shape limit.
  queueMicrotask(() => pending.delete(copy.id))
}

export function registerMindmapEffects(editor: Editor) {
  // tldraw 5.7 exposes history replay at runtime but omits the internal method from its declarations.
  const history = editor as Editor & { isReplayingHistory?: () => boolean }
  const store = editor.store as Editor['store'] & { atomic<T>(operation: () => T): T }
  const pending = new Map<TLShapeId, TLShapeId>()
  pendingCopies.set(editor, pending)
  let copying = false
  const duplicateShapes = editor.duplicateShapes
  const putContent = editor.putContentOntoCurrentPage
  function copyAtomically<T>(copy: () => T) {
    copying = true
    try {
      // Native copying creates shapes and bindings in separate store operations.
      return store.atomic(copy)
    } finally {
      copying = false
    }
  }
  editor.duplicateShapes = (...args) => copyAtomically(() => duplicateShapes.apply(editor, args))
  editor.putContentOntoCurrentPage = (...args) => copyAtomically(() => putContent.apply(editor, args))
  let copies = new Map<TLShapeId, MindmapShape>()
  let createdEdges: TLShape[] = []
  let deleted = new Map<string, MindmapShape[]>()
  const removeCreate = editor.sideEffects.registerAfterCreateHandler('shape', (shape, source) => {
    if (source !== 'user' || history.isReplayingHistory?.()) return
    if (shape.type === EDGELESS_MINDMAP_SHAPE_TYPE) {
      const original = pending.get(shape.id)
      if (original) {
        copies.set(original, shape)
        pending.delete(shape.id)
      }
    } else if (copying && shape.type === 'arrow' && typeof shape.meta.edgelessMindmapEdge === 'string') {
      createdEdges.push(shape)
    }
  })
  const removeDelete = editor.sideEffects.registerAfterDeleteHandler('shape', (shape, source) => {
    if (source !== 'user' || history.isReplayingHistory?.() || shape.type !== EDGELESS_MINDMAP_SHAPE_TYPE) return
    const nodes = deleted.get(shape.props.treeId) ?? []
    nodes.push(shape)
    deleted.set(shape.props.treeId, nodes)
  })
  const removeComplete = editor.sideEffects.registerOperationCompleteHandler(() => {
    const deletedTrees = deleted
    deleted = new Map()
    for (const [treeId, nodes] of deletedTrees) {
      for (const page of editor.getPages()) deleteMindmapDescendants(editor, nodes, treeId, page.id)
    }

    const copiedNodes = copies
    const edges = createdEdges
    copies = new Map()
    createdEdges = []
    if (!copiedNodes.size && !edges.length) return
    const children = mindmapChildren([...copiedNodes.values()].map(node => ({
      ...node, props: { ...node.props,
        parentId: (node.props.parentId && copiedNodes.get(node.props.parentId as TLShapeId)?.id) || null },
    })))
    const visited = new Set<TLShapeId>()
    editor.run(() => {
      for (const node of copiedNodes.values()) {
        const pageId = editor.getAncestorPageId(node)
        if (pageId && !copiedNodes.has(node.props.parentId as TLShapeId)) {
          remapMindmapTree(editor, node, children, visited, pageId, edges)
        }
      }
      // Native duplication preserves arrow bindings only when both endpoints were included.
      for (const edge of edges) {
        const current = editor.getShape(edge.id)
        if (!current) continue
        const bindings = editor.getBindingsFromShape(edge.id, 'arrow')
        if (!bindings.some(binding => binding.props.terminal === 'start' && binding.toId === current.meta.parentId) ||
          !bindings.some(binding => binding.props.terminal === 'end' && binding.toId === current.meta.childId)) {
          editor.deleteShape(edge.id)
        }
      }
    }, { ignoreShapeLock: true })
  })
  return () => {
    editor.duplicateShapes = duplicateShapes
    editor.putContentOntoCurrentPage = putContent
    pendingCopies.delete(editor)
    removeCreate()
    removeDelete()
    removeComplete()
  }
}
