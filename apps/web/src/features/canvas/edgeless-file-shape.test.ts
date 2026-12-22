import { EDGELESS_FILE_SHAPE_TYPE } from '@edgeless/shared'
import { createShapeId, createTLSchema, createTLSchemaFromUtils, createTLStore, defaultShapeSchemas, Editor, HistoryManager, PageRecordType, T } from 'tldraw'
import type { TLShape, TLHistoryBatchOptions } from 'tldraw'
import { expect, it } from 'vitest'
import { completeFileCard, EdgelessFileShapeUtil, syncedShapeUtils } from './edgeless-file-shape'

it('画布同步保留内置形状迁移并接受服务端文件卡片属性', () => {
  const client = createTLSchemaFromUtils({ shapeUtils: syncedShapeUtils })
  const serverProps = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
  }
  const server = createTLSchema({ shapes: { ...defaultShapeSchemas, [EDGELESS_FILE_SHAPE_TYPE]: { props: serverProps } } })
  expect(client.serialize()).toEqual(server.serialize())

  const shape = {
    id: 'shape:file', typeName: 'shape', type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: 'page:note', index: 'a1', x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { w: 265, h: 118, assetId: null, fileName: 'notes.txt', mime: 'text/plain', size: 0, status: 'failed', progress: 0 },
  }
  expect(client.types.shape.validate(shape)).toEqual(shape)
  expect(server.types.shape.validate({ ...shape, props: EdgelessFileShapeUtil.prototype.getDefaultProps() })).toBeDefined()
  expect(() => client.types.shape.validate({ ...shape, props: { ...shape.props, status: 'unknown' } })).toThrow()
})

it('撤销移除已上传的文件卡片，重做恢复带资源 ID 的就绪卡片', () => {
  const store = createTLStore({ shapeUtils: syncedShapeUtils })
  const index = 'a1' as TLShape['index']
  const page = PageRecordType.create({ name: 'Test page', index })
  store.put([page])
  const history = new HistoryManager({ store })
  const id = createShapeId('file')
  const shape: Extract<TLShape, { type: typeof EDGELESS_FILE_SHAPE_TYPE }> = {
    id, typeName: 'shape', type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: page.id, index,
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { ...EdgelessFileShapeUtil.prototype.getDefaultProps(), fileName: 'notes.txt' },
  }
  const editor = {
    getShape: () => store.get(id),
    run: (fn: () => void, options?: TLHistoryBatchOptions) => history.batch(fn, options),
    getIsReadonly: () => false,
    deleteShape: () => store.remove([id]),
    markHistoryStoppingPoint: (name: string) => Editor.prototype.markHistoryStoppingPoint.call({ history }, name),
    createShape: (record: TLShape) => store.put([record]),
    getSelectedShapeIds: () => [],
    select: () => {},
  }
  try {
    editor.run(() => store.put([shape]), { history: 'ignore' })
    editor.run(() => store.put([{ ...shape, props: { ...shape.props, progress: 65 } }]), { history: 'ignore' })
    expect(history.getNumUndos()).toBe(0)
    completeFileCard(editor, id, { id: 'asset-1', mime: 'text/plain', size: 42 })
    const ready = { status: 'ready', assetId: 'asset-1', progress: 100 }
    expect(store.get(id)?.props).toMatchObject(ready)
    history.undo()
    expect(store.get(id)).toBeUndefined()
    history.redo()
    expect(store.get(id)?.props).toMatchObject(ready)
  } finally {
    history.dispose()
    store.dispose()
  }
})
