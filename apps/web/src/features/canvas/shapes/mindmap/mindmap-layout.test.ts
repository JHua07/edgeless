import type { EdgelessMindmapShapeProps } from '@edgeless/shared'
import { expect, it } from 'vitest'
import { layoutMindmap } from './mindmap-layout'

function node(id: string, parentId: string | null, side: EdgelessMindmapShapeProps['side'], order = 0) {
  return { id, x: 100, y: 200, props: {
    w: 176, h: 48, text: id, treeId: 'root', parentId, side, order, collapsed: false, color: '#254c80',
  } }
}

it('以中心节点为锚点，左右排布分支并按顺序错开同层节点', () => {
  const root = node('root', null, 'root')
  const nodes = [root, node('left', 'root', 'left'), node('upper', 'root', 'right'), node('lower', 'root', 'right', 1),
    node('leaf', 'lower', 'right')]
  const result = layoutMindmap(nodes, root)
  expect(result.get('root')).toEqual({ x: 100, y: 200 })
  expect(result.get('left')).toEqual({ x: -144, y: 200 })
  expect(result.get('upper')).toEqual({ x: 344, y: 164 })
  expect(result.get('lower')).toEqual({ x: 344, y: 236 })
  expect(result.get('leaf')).toEqual({ x: 588, y: 236 })
})

it('折叠子树只隐藏后代，展开后恢复布局', () => {
  const root = node('root', null, 'root')
  const branch = node('branch', 'root', 'left')
  const nodes = [root, branch, node('child', 'branch', 'left'), node('leaf', 'child', 'left'), node('right', 'root', 'right')]
  const expanded = layoutMindmap(nodes, root)
  branch.props.collapsed = true
  expect([...layoutMindmap(nodes, root).keys()]).toEqual(['root', 'branch', 'right'])
  branch.props.collapsed = false
  expect(layoutMindmap(nodes, root)).toEqual(expanded)
  root.props.collapsed = true
  expect([...layoutMindmap(nodes, root).keys()]).toEqual(['root'])
})
