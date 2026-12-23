import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE,
} from '@edgeless/shared'
import type { DropListResponse, DropWithAsset, EdgelessFileShapeProps } from '@edgeless/shared'
import { useQueryClient } from '@tanstack/react-query'
import { FileUp, ImagePlus, Send } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  createShapeId, defaultHandleExternalFileContent, renderPlaintextFromRichText, toRichText,
  AssetRecordType, useEditor, useToasts, useTranslation, useValue,
} from 'tldraw'
import type { Editor, TLShapeId, VecLike } from 'tldraw'
import { api } from '../../api'
import { maxAssetSize } from '../../lib/files'
import { initDeviceDrop, sendExistingAsset } from '../drops/drop-actions'
import type { InsertCanvasDrop } from '../drops/drop-actions'
import { dropDragType, dropFiltersKey, dropsKey, focusedDropKey } from '../drops/drop-state'
import type { DropsState, FocusedDropState } from '../drops/drop-state'
import { assetsKey } from '../gallery/asset-queries'
import { findOrUploadAsset } from './asset-store'
import { CanvasCommandButton, PdfUploadIcon } from './canvas-command-button'
import { cardSizeForFile, settleFileUpload } from './edgeless-file-shape'
import { PdfImportDialog } from './shapes/pdf/pdf-dialog'
import type { PdfImportRequest } from './shapes/pdf/pdf-dialog'
import { isPdfFile } from './shapes/pdf/pdf-range'
import { tableMarkdown } from './shapes/table/table-paste'

export type CanvasTransferProps = {
  transferTarget: HTMLElement | null
  onInsertChange: (insert: InsertCanvasDrop | null) => void
  onEditingCheckChange: (check: (() => boolean) | null) => void
  onDropSent: (drop: DropWithAsset) => void
}

const documentFileTypes = [
  '.pdf', '.md', '.markdown', '.mdx', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.txt', '.json', '.csv', '.tsv',
  'application/pdf', 'text/markdown', 'text/plain', 'text/csv', 'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
].join(',')

function insertDrop(editor: Editor, drop: DropWithAsset, point = editor.getViewportPageBounds().center) {
  if (drop.status !== 'ready' || editor.getIsReadonly()) throw new Error('无法插入画布')
  const id = createShapeId()
  const asset = drop.asset
  editor.markHistoryStoppingPoint('insert transfer drop')
  editor.run(() => {
    if (drop.kind === 'text' && drop.textContent) {
      editor.createShape({
        id, type: 'text', x: point.x - 120, y: point.y - 20,
        props: { richText: toRichText(drop.textContent), w: 240, autoSize: false },
      })
    } else if (drop.kind === 'image' && asset) {
      const assetId = AssetRecordType.createId(asset.id)
      const naturalWidth = asset.width || 320
      const naturalHeight = asset.height || 240
      const scale = Math.min(1, 420 / Math.max(naturalWidth, naturalHeight))
      const w = naturalWidth * scale
      const h = naturalHeight * scale
      if (!editor.getAsset(assetId)) {
        editor.createAssets([{
          id: assetId, typeName: 'asset', type: 'image',
          props: {
            src: api.assetContentUrl(asset.id, 'preview'), name: asset.originalName,
            w: naturalWidth, h: naturalHeight, mimeType: asset.previewKey ? 'image/webp' : asset.mime,
            isAnimated: asset.mime === 'image/gif',
          },
          meta: { edgelessAssetId: asset.id },
        }])
      }
      editor.createShape({ id, type: 'image', x: point.x - w / 2, y: point.y - h / 2, props: { assetId, w, h } })
    } else if (drop.kind === 'file' && asset) {
      const fileName = drop.fileName ?? asset.originalName
      const size = cardSizeForFile(fileName, asset.mime)
      editor.createShape({
        id, type: EDGELESS_FILE_SHAPE_TYPE, x: point.x - size.w / 2, y: point.y - size.h / 2,
        props: {
          ...size, assetId: asset.id, fileName,
          mime: asset.mime, size: asset.size, status: 'ready', progress: 100, displayMode: 'sticker',
        },
      })
    } else throw new Error('中转站文件已不可用')
    editor.select(id)
  })
}

export function CanvasTransfer({ transferTarget, onInsertChange, onEditingCheckChange, onDropSent, pdfTarget: fileInsertTarget, mobile }: CanvasTransferProps & {
  pdfTarget: HTMLElement | null
  mobile: boolean
}) {
  const editor = useEditor()
  const toasts = useToasts()
  const { addToast } = toasts
  const translate = useTranslation()
  const msg = useEffectEvent(translate)
  const client = useQueryClient()
  const [sending, setSending] = useState(false)
  const [pdfQueue, setPdfQueue] = useState<PdfImportRequest[]>([])
  const documentPicker = useRef<HTMLInputElement>(null)
  const imagePicker = useRef<HTMLInputElement>(null)
  const pdfPicker = useRef<HTMLInputElement>(null)
  const pdfTrigger = useRef<HTMLButtonElement>(null)
  const readonly = useValue('canvas readonly', () => editor.getIsReadonly(), [editor])
  const hasSelection = useValue('canvas selection', () => editor.getSelectedShapeIds().length > 0, [editor])

  useEffect(() => {
    onEditingCheckChange(() => Boolean(editor.getEditingShapeId()))
    return () => onEditingCheckChange(null)
  }, [editor, onEditingCheckChange])

  useEffect(() => {
    if (readonly) return
    onInsertChange(drop => insertDrop(editor, drop))
    const container = editor.getContainer()
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(dropDragType)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
    }
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(dropDragType)) return
      event.preventDefault()
      event.stopPropagation()
      const seq = Number(event.dataTransfer.getData(dropDragType))
      const main = client.getQueryData<DropsState>(dropsKey)
      const focused = client.getQueryData<FocusedDropState>(focusedDropKey)
      const filtered = client.getQueriesData<DropListResponse>({ queryKey: dropFiltersKey })
      const drop = main?.deletedSeqs?.includes(seq) ? undefined : (
        main?.items.find(item => item.seq === seq)
        ?? (focused?.seq === seq ? focused.drop : filtered.flatMap(([, data]) => data?.items ?? []).find(item => item.seq === seq))
      )
      if (drop) {
        try {
          insertDrop(editor, drop, editor.screenToPage({ x: event.clientX, y: event.clientY }))
          return
        } catch {
          // The item may have been deleted while it was being dragged.
        }
      }
      addToast({ title: '无法放入画布，中转内容已不可用。', severity: 'error' })
    }
    container.addEventListener('dragover', onDragOver, true)
    container.addEventListener('drop', onDrop, true)
    return () => {
      onInsertChange(null)
      container.removeEventListener('dragover', onDragOver, true)
      container.removeEventListener('drop', onDrop, true)
    }
  }, [addToast, client, editor, onInsertChange, readonly])

  useEffect(() => {
    const controller = new AbortController()
    const pending = new Set<TLShapeId>()
    function updateFile(id: TLShapeId, props: Partial<EdgelessFileShapeProps>) {
      const shape = editor.isDisposed ? null : editor.getShape(id)
      if (shape?.type === EDGELESS_FILE_SHAPE_TYPE && shape.props.status === 'uploading') {
        editor.run(() => editor.updateShape({ id, type: EDGELESS_FILE_SHAPE_TYPE, props }), {
          history: 'ignore', ignoreShapeLock: true,
        })
      }
    }

    async function handleFiles(files: File[], point?: VecLike) {
      if (controller.signal.aborted || editor.getIsReadonly()) return
      if (files.length > editor.options.maxFilesAtOnce) {
        addToast({ title: `每次最多可添加 ${editor.options.maxFilesAtOnce} 个文件。`, severity: 'error' })
        return
      }
      const images: File[] = []
      const attachments: File[] = []
      for (const file of files) {
        if (file.size > maxAssetSize) {
          addToast({ title: `「${file.name}」超过 20 MiB。`, severity: 'error' })
        } else if (file.type.startsWith('image/')) images.push(file)
        else attachments.push(file)
      }
      const center = point ?? (editor.inputs.getShiftKey()
        ? editor.inputs.getCurrentPagePoint()
        : editor.getViewportPageBounds().center)
      let offsetY = 0
      const uploads = attachments.map((file, index) => {
        const id = createShapeId()
        const size = cardSizeForFile(file.name, file.type)
        const y = center.y - size.h / 2 + offsetY + (index === 0 && images.length > 0 ? 130 : 0)
        offsetY += size.h + 16
        return {
          id, file, type: EDGELESS_FILE_SHAPE_TYPE, x: center.x - size.w / 2, y,
          props: {
            ...size, assetId: null, fileName: file.name, mime: file.type, size: file.size,
            status: 'uploading' as const, progress: 0, displayMode: 'sticker' as const,
          },
        }
      })
      if (uploads.length) {
        editor.run(() => {
          editor.createShapes(uploads.map(({ file: _file, ...shape }) => shape))
          if (!images.length) editor.select(...uploads.map(({ id }) => id))
        }, { history: 'ignore' })
      }
      const transfers = uploads.map(async ({ file, id }) => {
        pending.add(id)
        try {
          let lastProgress = 0
          let lastUpdate = performance.now()
          const asset = await findOrUploadAsset(file, controller.signal, progress => {
            const now = performance.now()
            if (progress === lastProgress || (progress - lastProgress < 15 && now - lastUpdate < 400)) return
            updateFile(id, { progress })
            lastProgress = progress
            lastUpdate = now
          })
          if (!controller.signal.aborted && pending.has(id)) {
            settleFileUpload(editor, id, asset)
            // Reuse the uploaded asset when adding documents to the Transfer Station.
            void sendExistingAsset(asset, 'file').then(onDropSent).catch(() => {})
          }
          void client.invalidateQueries({ queryKey: assetsKey })
        } catch {
          if (pending.has(id)) settleFileUpload(editor, id)
          if (!controller.signal.aborted) addToast({ title: `「${file.name}」上传失败。`, severity: 'error' })
        } finally {
          pending.delete(id)
        }
      })
      if (images.length) await defaultHandleExternalFileContent(editor, { point, files: images }, { toasts, msg, maxAssetSize })
      await Promise.all(transfers)
    }
    editor.registerExternalContentHandler('files', ({ files, point }) => handleFiles(files, point))
    // tldraw returns after creating the image shapes and updates their assets after upload.
    const stopWatchingAssets = editor.sideEffects.registerAfterChangeHandler('asset', (previous, next, source) => {
      if (source === 'user' && next.type === 'image' && typeof next.meta.edgelessAssetId === 'string'
        && next.meta.edgelessAssetId !== previous.meta.edgelessAssetId) {
        void client.invalidateQueries({ queryKey: assetsKey })
      }
    })
    return () => {
      editor.registerExternalContentHandler('files', null)
      stopWatchingAssets()
      for (const id of pending) settleFileUpload(editor, id)
      controller.abort()
    }
  }, [addToast, client, editor, onDropSent, toasts])

  async function insertPickedFiles(input: HTMLInputElement, imagesOnly = false) {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (editor.getIsReadonly()) return
    const picked = imagesOnly ? files.filter(file => {
      if (file.type.startsWith('image/')) return true
      addToast({ title: `「${file.name}」不是图片文件。`, severity: 'error' })
      return false
    }) : files
    if (picked.length) {
      await editor.putExternalContent({ type: 'files', files: picked, point: editor.getViewportPageBounds().center })
    }
  }

  async function sendSelection() {
    const shapes = editor.getSelectedShapes()
    setSending(true)
    let sent = 0
    let skipped = 0
    let failed = 0
    const sentPdfs = new Set<string>()
    try {
      for (const shape of shapes) {
        try {
          const text = shape.type === 'text' || shape.type === 'note' ? renderPlaintextFromRichText(editor, shape.props.richText)
            : shape.type === EDGELESS_MINDMAP_SHAPE_TYPE ? shape.props.text
            : shape.type === EDGELESS_MARKDOWN_SHAPE_TYPE ? shape.props.content
            : shape.type === EDGELESS_TABLE_SHAPE_TYPE ? tableMarkdown(shape.props)
            : shape.type === EDGELESS_LINK_SHAPE_TYPE ? [shape.props.title, shape.props.url].filter(Boolean).join('\n') : null
          if (text !== null) {
            if (!text.trim()) { skipped++; continue }
            const { drop } = await initDeviceDrop({ kind: 'text', textContent: text })
            onDropSent(drop)
          } else {
            const id = shape.type === EDGELESS_FILE_SHAPE_TYPE && shape.props.status === 'ready' ? shape.props.assetId
              : shape.type === EDGELESS_PDF_PAGE_SHAPE_TYPE ? shape.props.pdfAssetId
              : shape.type === 'image' && shape.props.assetId ? editor.getAsset(shape.props.assetId)?.meta.edgelessAssetId : null
            if (typeof id !== 'string') { skipped++; continue }
            if (shape.type === EDGELESS_PDF_PAGE_SHAPE_TYPE && sentPdfs.has(id)) continue
            const asset = await api.asset(id)
            onDropSent(await sendExistingAsset(asset, shape.type === 'image' ? 'image' : 'file'))
            if (shape.type === EDGELESS_PDF_PAGE_SHAPE_TYPE) sentPdfs.add(id)
          }
          sent++
        } catch {
          failed++
        }
      }
      const parts = [`已发送 ${sent} 项到中转站`]
      if (skipped) parts.push(`${skipped} 项无可发送内容`)
      if (failed) parts.push(`${failed} 项发送失败`)
      addToast({ title: parts.join('，'), severity: failed || !sent ? 'warning' : 'success' })
    } finally {
      setSending(false)
    }
  }

  const closePdf = () => setPdfQueue(queue => queue.slice(1))
  return <>
    {fileInsertTarget && createPortal(<>
      <input ref={documentPicker} type="file" accept={documentFileTypes} multiple hidden disabled={readonly}
        onChange={event => insertPickedFiles(event.currentTarget)} />
      <CanvasCommandButton mobile={mobile} label="插入文档 / PDF（贴纸与窗口预览）" mobileLabel="插入文档" disabled={readonly}
        icon={<FileUp size={mobile ? 15 : 17} aria-hidden="true" />} onClick={() => documentPicker.current?.click()} />
      <input ref={imagePicker} type="file" accept="image/*" multiple hidden disabled={readonly}
        onChange={event => insertPickedFiles(event.currentTarget, true)} />
      <CanvasCommandButton mobile={mobile} label="插入图片" mobileLabel="插入图片" disabled={readonly}
        icon={<ImagePlus size={mobile ? 15 : 17} aria-hidden="true" />} onClick={() => imagePicker.current?.click()} />
      <input ref={pdfPicker} type="file" accept=".pdf,application/pdf" hidden disabled={readonly} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (!file || editor.getIsReadonly()) return
        if (!isPdfFile(file) || file.size > maxAssetSize) {
          addToast({ title: '请选择不超过 20 MiB 的 PDF 文件。', severity: 'error' })
          return
        }
        const center = editor.getViewportPageBounds().center
        setPdfQueue(queue => [...queue, { id: crypto.randomUUID(), file,
          point: { x: center.x, y: center.y - 150 }, returnFocus: pdfTrigger.current }])
      }} />
      <CanvasCommandButton mobile={mobile} label="拆分 PDF 逐页批注" mobileLabel="拆分 PDF" ref={pdfTrigger} disabled={readonly}
        icon={<PdfUploadIcon />} mobileIcon={<FileUp size={15} aria-hidden="true" />} onClick={() => pdfPicker.current?.click()} />
    </>, fileInsertTarget)}
    {pdfQueue[0] && <PdfImportDialog key={pdfQueue[0].id} request={pdfQueue[0]} editor={editor} close={closePdf} completed={() => {
      closePdf()
      void client.invalidateQueries({ queryKey: assetsKey })
      addToast({ title: 'PDF 页面已导入画布。', severity: 'success' })
    }} />}
    {transferTarget && createPortal(
      <CanvasCommandButton mobile={mobile} label="发送选中项到中转站" mobileLabel={sending ? '正在发送…' : '发送到中转站'}
        icon={<Send size={mobile ? 15 : 17} aria-hidden="true" />} disabled={readonly || !hasSelection || sending}
        aria-busy={sending || undefined} onClick={() => void sendSelection()} />, transferTarget,
    )}
  </>
}
