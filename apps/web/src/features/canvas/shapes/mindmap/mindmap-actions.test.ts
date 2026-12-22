import { EDGELESS_MINDMAP_SHAPE_TYPE } from '@edgeless/shared'
import { createShapeId, createTLStore, defaultBindingUtils, Editor } from 'tldraw'
import { afterEach, expect, it, vi } from 'vitest'
import { syncedShapeUtils } from '../../shape-utils'
import { getMindmapNodes, mindmapShapeVisibility, organizeMindmap, registerMindmapEffects } from './mindmap-actions'

let editor: Editor | undefined
let unregister: (() => void) | undefined

afterEach(() => {
  unregister?.()
  editor?.dispose()
  vi.unstubAllGlobals()
})

function makeTree() {
  const browser = Object.assign(new EventTarget(), {
    devicePixelRatio: 1, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
  })
  const page = Object.assign(new EventTarget(), {
    defaultView: browser,
    body: new EventTarget(),
    createElement: () => ({ classList: { add() {} }, setAttribute() {}, style: { setProperty() {} }, remove() {} }),
  })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const container = Object.assign(new EventTarget(), {
    ownerDocument: page, appendChild() {}, classList: { add() {}, remove() {} },
  })
  const instance = editor = new Editor({
    store: createTLStore({ shapeUtils: syncedShapeUtils, bindingUtils: defaultBindingUtils }),
    shapeUtils: syncedShapeUtils, bindingUtils: defaultBindingUtils, tools: [],
    getContainer: () => container as unknown as HTMLElement,
    getShapeVisibility: mindmapShapeVisibility,
  })
  unregister = registerMindmapEffects(instance)
  const root = createShapeId('root')
  const branch = createShapeId('branch')
  const leaf = createShapeId('leaf')
  const type = EDGELESS_MINDMAP_SHAPE_TYPE
  instance.run(() => {
    instance.createShapes([
      { id: root, type, props: { treeId: root, text: 'root' } },
      { id: branch, type, props: { treeId: root, parentId: root, side: 'right', text: 'branch' } },
      { id: leaf, type, props: { treeId: root, parentId: branch, side: 'right', text: 'leaf' } },
    ])
    organizeMindmap(instance, root)
  })
  const edges = instance.getCurrentPageShapes().filter(shape => shape.type === 'arrow')
  expect(edges).toHaveLength(2)
  return { instance, root, branch, leaf, edges }
}

it('原生删除清除分支及连线，撤销和重做保留完整的树结构', () => {
  const { instance, root, branch, leaf, edges } = makeTree()
  instance.markHistoryStoppingPoint('native delete')
  instance.deleteShapes([branch])
  expect(instance.getCurrentPageShapes().map(shape => shape.id)).toEqual([root])
  instance.undo()
  expect(instance.getShape(leaf)).toBeDefined()
  for (const edge of edges) {
    expect(instance.getShape(edge.id)).toEqual(edge)
    expect(instance.getBindingsFromShape(edge.id, 'arrow')).toHaveLength(2)
  }
  instance.redo()
  expect(instance.getCurrentPageShapes().map(shape => shape.id)).toEqual([root])
})

it.each(['duplicate', 'paste'] as const)('通过 %s 复制的子树、连线和原图彼此独立', operation => {
  const { instance, root, branch, leaf, edges } = makeTree()
  const ids = [branch, leaf, ...edges.map(edge => edge.id)]
  instance.markHistoryStoppingPoint(operation)
  if (operation === 'duplicate') instance.duplicateShapes(ids)
  else instance.putContentOntoCurrentPage(instance.getContentFromCurrentPage(ids)!, { select: true, preservePosition: true })

  const copy = instance.getSelectedShapes().find(shape =>
    shape.type === EDGELESS_MINDMAP_SHAPE_TYPE && shape.props.text === 'branch')
  expect(copy).toMatchObject({ props: { parentId: null, side: 'root', treeId: copy?.id } })
  const copiedLeaf = getMindmapNodes(instance, copy!.id).find(shape => shape.props.text === 'leaf')!
  expect(copiedLeaf.props.parentId).toBe(copy!.id)
  const copiedEdges = instance.getCurrentPageShapes().filter(shape => shape.meta.edgelessMindmapEdge === copy!.id)
  expect(copiedEdges).toHaveLength(1)
  expect(copiedEdges[0]!.meta).toMatchObject({ parentId: copy!.id, childId: copiedLeaf.id })
  expect(instance.getBindingsFromShape(copiedEdges[0]!.id, 'arrow').map(binding => binding.toId))
    .toEqual(expect.arrayContaining([copy!.id, copiedLeaf.id]))

  instance.updateShape({ id: root, type: EDGELESS_MINDMAP_SHAPE_TYPE, props: { collapsed: true } })
  expect(instance.isShapeHidden(leaf)).toBe(true)
  expect(instance.isShapeHidden(copiedLeaf.id)).toBe(false)
  instance.markHistoryStoppingPoint('delete original')
  instance.deleteShapes([root])
  expect(getMindmapNodes(instance, root)).toHaveLength(0)
  expect(getMindmapNodes(instance, copy!.id)).toHaveLength(2)
  expect(instance.getShape(copiedEdges[0]!.id)).toBeDefined()
})
