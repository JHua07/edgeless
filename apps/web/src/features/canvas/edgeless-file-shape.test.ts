import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE,
} from '@edgeless/shared'
import { createShapeId, createTLSchema, createTLSchemaFromUtils, createTLStore, defaultShapeSchemas, Editor, HistoryManager, PageRecordType, T } from 'tldraw'
import type { TLShape, TLHistoryBatchOptions } from 'tldraw'
import { expect, it } from 'vitest'
import { completeFileCard, EdgelessFileShapeUtil, settleFileUpload } from './edgeless-file-shape'
import { syncedShapeUtils } from './shape-utils'
import { EdgelessLinkShapeUtil } from './shapes/link-card/link-shape'
import { EdgelessMarkdownShapeUtil } from './shapes/markdown/markdown-shape'
import { EdgelessMindmapShapeUtil } from './shapes/mindmap/mindmap-shape'
import { EdgelessPdfPageShapeUtil } from './shapes/pdf/pdf-shape'
import { EdgelessTableShapeUtil } from './shapes/table/table-shape'

it('画布同步保留内置形状迁移，六种自定义形状与服务端验证规则一致', () => {
  const client = createTLSchemaFromUtils({ shapeUtils: syncedShapeUtils })
  const serverProps = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
  }
  const server = createTLSchema({ shapes: {
    ...defaultShapeSchemas,
    [EDGELESS_FILE_SHAPE_TYPE]: { props: serverProps },
    [EDGELESS_MINDMAP_SHAPE_TYPE]: { props: {
      w: T.number, h: T.number, text: T.string, treeId: T.string, parentId: T.string.nullable(),
      side: T.literalEnum('root', 'left', 'right'), collapsed: T.boolean, order: T.number, color: T.string,
    } },
    [EDGELESS_MARKDOWN_SHAPE_TYPE]: { props: { w: T.number, h: T.number, title: T.string, content: T.string } },
    [EDGELESS_LINK_SHAPE_TYPE]: { props: {
      w: T.number, h: T.number, url: T.string, title: T.string, description: T.string, siteName: T.string,
      imageAssetId: T.string.nullable(), faviconUrl: T.string, status: T.literalEnum('loading', 'ready', 'fallback'),
    } },
    [EDGELESS_PDF_PAGE_SHAPE_TYPE]: { props: {
      w: T.number, h: T.number, pdfAssetId: T.string, pageAssetId: T.string,
      pageNumber: T.number, pageCount: T.number, fileName: T.string, groupId: T.string,
    } },
    [EDGELESS_TABLE_SHAPE_TYPE]: { props: {
      w: T.number, h: T.number, title: T.string,
      columns: T.arrayOf(T.object({ id: T.string, width: T.number })), rows: T.arrayOf(T.arrayOf(T.string)),
    } },
  } })
  expect(client.serialize()).toEqual(server.serialize())

  const shape = {
    id: 'shape:file', typeName: 'shape', type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: 'page:note', index: 'a1', x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { w: 265, h: 118, assetId: null, fileName: 'notes.txt', mime: 'text/plain', size: 0, status: 'failed', progress: 0 },
  }
  expect(client.types.shape.validate(shape)).toEqual(shape)
  expect(server.types.shape.validate({ ...shape, props: EdgelessFileShapeUtil.prototype.getDefaultProps() })).toBeDefined()
  expect(() => client.types.shape.validate({ ...shape, props: { ...shape.props, status: 'unknown' } })).toThrow()

  const examples = [
    [EdgelessMindmapShapeUtil, { side: 'unknown', parentId: 12 }],
    [EdgelessMarkdownShapeUtil, { content: null }],
    [EdgelessLinkShapeUtil, { status: 'unknown', imageAssetId: 12 }],
    [EdgelessPdfPageShapeUtil, { pdfAssetId: null, pageAssetId: null, pageNumber: '1', groupId: 5 }],
    [EdgelessTableShapeUtil, { columns: [{ id: 'col', width: '128' }], rows: [['a', 2]] }],
  ] as const
  for (const [util, invalid] of examples) {
    const record = { ...shape, type: util.type, props: util.prototype.getDefaultProps() }
    for (const schema of [client, server]) {
      expect(schema.types.shape.validate(record)).toEqual(record)
      for (const [field, value] of Object.entries(invalid)) {
        expect(() => schema.types.shape.validate({ ...record, props: { ...record.props, [field]: value } })).toThrow()
      }
    }
  }
})

it.each([false, true])('撤销移除已上传的文件卡片，重做恢复带资源 ID 的就绪卡片（阅读模式 %s）', readOnly => {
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
  let readonly = false
  const editor: Parameters<typeof settleFileUpload>[0] = {
    isDisposed: false,
    getShape: () => store.get(id),
    run: (fn: () => void, options?: TLHistoryBatchOptions) => history.batch(fn, options),
    getIsReadonly: () => readonly,
    updateInstanceState: function (state) {
      if (state.isReadonly !== undefined) readonly = state.isReadonly
      return this as unknown as Editor
    },
    updateShape: function (shape) {
      const existing = store.get(id)
      if (!readonly && existing && shape) store.put([{ ...existing, props: { ...existing.props, ...shape.props } } as TLShape])
      return this as unknown as Editor
    },
    deleteShape: () => { if (!readonly) store.remove([id]) },
    markHistoryStoppingPoint: (name: string) => Editor.prototype.markHistoryStoppingPoint.call({ history }, name),
    createShape: (record: TLShape) => { if (!readonly) store.put([record]) },
    getSelectedShapeIds: () => [],
    select: () => {},
  }
  try {
    editor.run(() => store.put([shape]), { history: 'ignore' })
    editor.run(() => store.put([{ ...shape, props: { ...shape.props, progress: 65 } }]), { history: 'ignore' })
    expect(history.getNumUndos()).toBe(0)
    readonly = readOnly
    const asset = { id: 'asset-1', mime: 'text/plain', size: 42 }
    if (readOnly) settleFileUpload(editor, id, asset)
    else completeFileCard(editor, id, asset)
    expect(readonly).toBe(readOnly)
    const ready = { status: 'ready', assetId: 'asset-1', progress: 100 }
    expect(store.get(id)?.props).toMatchObject(ready)
    history.undo()
    expect(store.get(id)).toBeUndefined()
    history.redo()
    expect(store.get(id)?.props).toMatchObject(ready)
    if (readOnly) {
      expect(settleFileUpload(editor, id)).toBeUndefined()
      expect(store.get(id)?.props).toMatchObject(ready)
      editor.run(() => store.put([shape]), { history: 'ignore' })
      settleFileUpload(editor, id)
      expect(store.get(id)?.props).toMatchObject({ status: 'failed' })
      expect(readonly).toBe(true)
    }
  } finally {
    history.dispose()
    store.dispose()
  }
})
