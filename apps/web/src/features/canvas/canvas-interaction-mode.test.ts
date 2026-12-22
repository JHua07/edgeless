import { EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE } from '@edgeless/shared'
import { isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createShapeId, DefaultPageMenu, PageRecordType } from 'tldraw'
import type { TLShape } from 'tldraw'
import { beforeEach, expect, it, vi } from 'vitest'
import { CanvasInteractionMode, ReadonlyPageMenu } from './canvas-interaction-mode'
import { EdgelessFileShapeUtil } from './edgeless-file-shape'
import { EdgelessLinkShapeUtil } from './shapes/link-card/link-shape'

const editor = vi.hoisted(() => ({
  complete: vi.fn(),
  selectNone: vi.fn(),
  updateInstanceState: vi.fn(),
  setCurrentTool: vi.fn(),
  getCurrentToolId: vi.fn(() => 'hand'),
  getIsReadonly: () => true,
  on: vi.fn(),
  off: vi.fn(),
  getPages: vi.fn(),
}))
const layoutEffect = vi.hoisted(() => vi.fn<(effect: () => void | (() => void), deps: unknown[]) => void>())

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useLayoutEffect: layoutEffect,
}))
vi.mock('tldraw', async importOriginal => ({
  ...await importOriginal<typeof import('tldraw')>(),
  useEditor: () => editor,
  useIsEditing: () => false,
  useValue: (_: string, read: () => unknown) => read(),
  DefaultPageMenu: () => null,
}))

beforeEach(() => vi.clearAllMocks())

it('completes editing, clears selection and picks the hand tool before switching back to select', () => {
  const calls: string[] = []
  editor.complete.mockImplementation(() => calls.push('complete'))
  editor.selectNone.mockImplementation(() => calls.push('clear'))
  editor.updateInstanceState.mockImplementation(({ isReadonly }) => calls.push(`readonly:${isReadonly}`))
  editor.setCurrentTool.mockImplementation(tool => calls.push(tool))

  CanvasInteractionMode({ readOnly: true })
  const [enterReading, readDeps] = layoutEffect.mock.calls[0]!
  expect(readDeps).toEqual([editor, true])
  const cleanup = enterReading()
  expect(calls).toEqual(['complete', 'clear', 'readonly:true', 'hand'])
  expect(editor.updateInstanceState).toHaveBeenCalledWith({ isReadonly: true })
  expect(editor.setCurrentTool).toHaveBeenCalledWith('hand')

  const [, keepHandTool] = editor.on.mock.lastCall!
  editor.getCurrentToolId.mockReturnValueOnce('select')
  keepHandTool()
  expect(calls.slice(4)).toEqual(['clear', 'hand'])

  cleanup?.()
  expect(editor.off).toHaveBeenCalledWith('event', keepHandTool)
  CanvasInteractionMode({ readOnly: false })
  const [enterEditing, editDeps] = layoutEffect.mock.calls[1]!
  expect(editDeps).toEqual([editor, false])
  enterEditing()
  expect(calls.slice(6)).toEqual(['readonly:false', 'select'])
  expect(editor.updateInstanceState).toHaveBeenLastCalledWith({ isReadonly: false })
  expect(editor.setCurrentTool).toHaveBeenLastCalledWith('select')
})

it.each([0, 1])('hides the page menu when the notebook has %i pages', pageCount => {
  editor.getPages.mockReturnValue(Array.from({ length: pageCount }))
  expect(ReadonlyPageMenu()).toBeNull()
})

it('keeps the default page switcher in a multipage notebook', () => {
  editor.getPages.mockReturnValue([{ id: 'page:one' }, { id: 'page:two' }])
  const menu = ReadonlyPageMenu()
  expect(isValidElement(menu) && menu.type).toBe(DefaultPageMenu)
})

it('keeps link and file anchors usable in reading mode while disabling card editing', () => {
  const shape = {
    id: createShapeId('card'), typeName: 'shape' as const, parentId: PageRecordType.createId('note'),
    index: 'a1' as TLShape['index'], x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
  }
  const link = EdgelessLinkShapeUtil.prototype.component({
    ...shape, type: EDGELESS_LINK_SHAPE_TYPE,
    props: { ...EdgelessLinkShapeUtil.prototype.getDefaultProps(), url: 'https://example.com/', status: 'ready' },
  })
  const file = EdgelessFileShapeUtil.prototype.component({
    ...shape, type: EDGELESS_FILE_SHAPE_TYPE,
    props: { ...EdgelessFileShapeUtil.prototype.getDefaultProps(), assetId: 'asset-1', fileName: 'notes.txt', status: 'ready' },
  })
  expect(renderToStaticMarkup(link)).toMatch(/<a href="https:\/\/example\.com\/" target="_blank"/)
  expect(renderToStaticMarkup(link)).toMatch(/<button[^>]*disabled=""[^>]*>编辑<\/button>/)
  expect(renderToStaticMarkup(file)).toMatch(/<a href="[^"]*asset-1[^"]*" download="notes\.txt"/)
})
