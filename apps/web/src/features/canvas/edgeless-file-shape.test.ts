import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE,
} from '@edgeless/shared'
import { createShapeId, createTLSchema, createTLSchemaFromUtils, createTLStore, defaultShapeSchemas, Editor, HistoryManager, PageRecordType, T } from 'tldraw'
import type { TLHistoryBatchOptions, TLResizeInfo, TLShape } from 'tldraw'
import { expect, it } from 'vitest'
import {
  cardSizeForFile, completeFileCard, documentCardSize, documentWindowBounds, documentWindowSize,
  EdgelessFileShapeUtil, fileCardSize, fileStickerSize, getFileDisplayMode, setFileDisplayMode, settleFileUpload,
} from './edgeless-file-shape'
import type { EdgelessFileShape } from './edgeless-file-shape'
import { syncedShapeUtils } from './shape-utils'
import { EdgelessLinkShapeUtil } from './shapes/link-card/link-shape'
import { EdgelessMarkdownShapeUtil } from './shapes/markdown/markdown-shape'
import { EdgelessMindmapShapeUtil } from './shapes/mindmap/mindmap-shape'
import { EdgelessPdfPageShapeUtil } from './shapes/pdf/pdf-shape'
import { EdgelessTableShapeUtil } from './shapes/table/table-shape'

function makeFileShape(overrides?: {
  isLocked?: boolean
  props?: Partial<EdgelessFileShape['props']>
}): EdgelessFileShape {
  return {
    id: createShapeId('file'),
    typeName: 'shape',
    type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: PageRecordType.createId('note'),
    index: 'a1' as TLShape['index'],
    x: 0,
    y: 0,
    rotation: 0,
    isLocked: overrides?.isLocked ?? false,
    opacity: 1,
    meta: {},
    props: {
      ...EdgelessFileShapeUtil.prototype.getDefaultProps(),
      ...overrides?.props,
    },
  }
}

it('画布同步保留内置形状迁移，六种自定义形状与服务端验证规则一致', () => {
  const client = createTLSchemaFromUtils({ shapeUtils: syncedShapeUtils })
  const serverProps = {
    w: T.number, h: T.number, assetId: T.string.nullable(), fileName: T.string, mime: T.string,
    size: T.number, status: T.literalEnum('uploading', 'ready', 'failed'), progress: T.number,
    displayMode: T.literalEnum('sticker', 'window').optional(),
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
    props: { w: 236, h: 66, assetId: null, fileName: 'notes.txt', mime: 'text/plain', size: 0, status: 'failed', progress: 0 },
  }
  expect(client.types.shape.validate(shape)).toEqual(shape)
  expect(client.types.shape.validate({ ...shape, props: { ...shape.props, displayMode: 'window' } })).toBeDefined()
  expect(server.types.shape.validate({ ...shape, props: EdgelessFileShapeUtil.prototype.getDefaultProps() })).toBeDefined()
  expect(() => client.types.shape.validate({ ...shape, props: { ...shape.props, status: 'unknown' } })).toThrow()
  expect(() => client.types.shape.validate({ ...shape, props: { ...shape.props, displayMode: 'fullscreen' } })).toThrow()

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

it('所有文档与附件默认采用紧凑贴纸尺寸', () => {
  expect(fileStickerSize).toEqual({ w: 236, h: 66 })
  expect(documentWindowSize).toEqual({ w: 560, h: 480 })
  expect(fileCardSize).toEqual(fileStickerSize)
  expect(documentCardSize).toEqual(fileStickerSize)

  const samples: Array<[string, string]> = [
    ['paper.pdf', 'application/pdf'],
    ['notes.md', 'text/markdown'],
    ['spec.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['legacy.doc', 'application/msword'],
    ['budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['metrics.csv', 'text/csv'],
    ['config.json', 'application/json'],
    ['readme.txt', 'text/plain'],
    ['archive.zip', 'application/zip'],
  ]
  for (const [name, mime] of samples) {
    expect(cardSizeForFile(name, mime)).toEqual(fileStickerSize)
  }
})

it('仅窗口模式允许缩放并限制最小与最大尺寸', () => {
  const sticker = makeFileShape({ props: { displayMode: 'sticker' } })
  const legacy = makeFileShape({ props: { displayMode: undefined } })
  const win = makeFileShape({ props: { displayMode: 'window', ...documentWindowSize } })

  expect(getFileDisplayMode(sticker)).toBe('sticker')
  expect(getFileDisplayMode(legacy)).toBe('sticker')
  expect(getFileDisplayMode(win)).toBe('window')

  expect(EdgelessFileShapeUtil.prototype.canResize(sticker)).toBe(false)
  expect(EdgelessFileShapeUtil.prototype.canResize(legacy)).toBe(false)
  expect(EdgelessFileShapeUtil.prototype.canResize(win)).toBe(true)

  const shrinkInfo = {
    newPoint: { x: 0, y: 0 },
    handle: 'bottom_right',
    mode: 'resize_bounds',
    scaleX: 0.2,
    scaleY: 0.2,
    initialBounds: { x: 0, y: 0, w: documentWindowSize.w, h: documentWindowSize.h },
    initialShape: win,
  } as unknown as TLResizeInfo<EdgelessFileShape>
  const shrunk = EdgelessFileShapeUtil.prototype.onResize(win, shrinkInfo)
  expect(shrunk.props.w).toBeGreaterThanOrEqual(documentWindowBounds.minWidth)
  expect(shrunk.props.h).toBeGreaterThanOrEqual(documentWindowBounds.minHeight)

  const growInfo = {
    ...shrinkInfo,
    scaleX: 5,
    scaleY: 5,
  } as unknown as TLResizeInfo<EdgelessFileShape>
  const grown = EdgelessFileShapeUtil.prototype.onResize(win, growInfo)
  expect(grown.props.w).toBeLessThanOrEqual(documentWindowBounds.maxWidth)
  expect(grown.props.h).toBeLessThanOrEqual(documentWindowBounds.maxHeight)
})

it('贴纸与画布窗口模式切换时同步更新尺寸并支持撤销重做', () => {
  const store = createTLStore({ shapeUtils: syncedShapeUtils })
  const index = 'a1' as TLShape['index']
  const page = PageRecordType.create({ name: 'Test page', index })
  store.put([page])
  const history = new HistoryManager({ store })
  const id = createShapeId('doc')
  const initial = makeFileShape({
    props: {
      ...fileStickerSize,
      assetId: 'asset-pdf',
      fileName: 'report.pdf',
      mime: 'application/pdf',
      size: 2048,
      status: 'ready',
      progress: 100,
      displayMode: 'sticker',
    },
  })
  const seeded: EdgelessFileShape = { ...initial, id, parentId: page.id, index }
  let readonly = false
  const editor = {
    getIsReadonly: () => readonly,
    markHistoryStoppingPoint: (name: string) => Editor.prototype.markHistoryStoppingPoint.call({ history }, name),
    run: (fn: () => void, options?: TLHistoryBatchOptions) => history.batch(fn, options),
    updateShape: (partial: { id: typeof id, type: typeof EDGELESS_FILE_SHAPE_TYPE, props: Partial<EdgelessFileShape['props']> }) => {
      const existing = store.get(partial.id)
      if (!readonly && existing?.type === EDGELESS_FILE_SHAPE_TYPE) {
        store.put([{ ...existing, props: { ...existing.props, ...partial.props } }])
      }
    },
  }
  try {
    editor.run(() => store.put([seeded]), { history: 'ignore' })

    // Readonly blocks switching
    readonly = true
    expect(setFileDisplayMode(editor, store.get(id) as EdgelessFileShape, 'window')).toBe(false)
    readonly = false

    // Locked blocks switching
    expect(setFileDisplayMode(editor, { ...(store.get(id) as EdgelessFileShape), isLocked: true }, 'window')).toBe(false)

    // Sticker -> Window
    expect(setFileDisplayMode(editor, store.get(id) as EdgelessFileShape, 'window')).toBe(true)
    expect((store.get(id) as EdgelessFileShape).props).toMatchObject({
      displayMode: 'window',
      w: documentWindowSize.w,
      h: documentWindowSize.h,
    })

    // Window -> Sticker
    expect(setFileDisplayMode(editor, store.get(id) as EdgelessFileShape, 'sticker')).toBe(true)
    expect((store.get(id) as EdgelessFileShape).props).toMatchObject({
      displayMode: 'sticker',
      w: fileStickerSize.w,
      h: fileStickerSize.h,
    })

    // Undo restores window mode & dimensions
    history.undo()
    expect((store.get(id) as EdgelessFileShape).props).toMatchObject({
      displayMode: 'window',
      w: documentWindowSize.w,
      h: documentWindowSize.h,
    })

    // Redo collapses back to sticker
    history.redo()
    expect((store.get(id) as EdgelessFileShape).props).toMatchObject({
      displayMode: 'sticker',
      w: fileStickerSize.w,
      h: fileStickerSize.h,
    })
  } finally {
    history.dispose()
    store.dispose()
  }
})

it.each([false, true])('撤销移除已上传的文件卡片，重做恢复带资源 ID 的就绪卡片并保留 displayMode（阅读模式 %s）', readOnly => {
  const store = createTLStore({ shapeUtils: syncedShapeUtils })
  const index = 'a1' as TLShape['index']
  const page = PageRecordType.create({ name: 'Test page', index })
  store.put([page])
  const history = new HistoryManager({ store })
  const id = createShapeId('file')
  const shape: EdgelessFileShape = {
    id, typeName: 'shape', type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: page.id, index,
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
    props: { ...EdgelessFileShapeUtil.prototype.getDefaultProps(), fileName: 'notes.txt', displayMode: 'window', ...documentWindowSize },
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
    const ready = { status: 'ready', assetId: 'asset-1', progress: 100, displayMode: 'window', ...documentWindowSize }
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
      expect(store.get(id)?.props).toMatchObject({ status: 'failed', displayMode: 'window' })
      expect(readonly).toBe(true)
    }
  } finally {
    history.dispose()
    store.dispose()
  }
})

it('toSvg 支持贴纸模式与窗口模式导出', () => {
  const stickerSvg = EdgelessFileShapeUtil.prototype.toSvg(makeFileShape({
    props: { fileName: 'slides.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', status: 'ready', assetId: 'a1', size: 4096, displayMode: 'sticker' },
  }))
  const windowSvg = EdgelessFileShapeUtil.prototype.toSvg(makeFileShape({
    props: { ...documentWindowSize, fileName: 'sheet.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', status: 'ready', assetId: 'a2', size: 8192, displayMode: 'window' },
  }))
  expect(stickerSvg).toBeTruthy()
  expect(windowSvg).toBeTruthy()
})
