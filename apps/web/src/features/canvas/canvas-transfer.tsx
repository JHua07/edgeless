import {
  EDGELESS_FILE_SHAPE_TYPE, EDGELESS_LINK_SHAPE_TYPE, EDGELESS_MARKDOWN_SHAPE_TYPE, EDGELESS_MINDMAP_SHAPE_TYPE,
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE,
} from '@edgeless/shared'
import type { DropListResponse, DropWithAsset, EdgelessFileShapeProps } from '@edgeless/shared'
import { useQueryClient } from '@tanstack/react-query'
import { FileUp, Send } from 'lucide-react'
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
import { fileCardSize, settleFileUpload } from './edgeless-file-shape'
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
      editor.createShape({
        id, type: EDGELESS_FILE_SHAPE_TYPE, x: point.x - fileCardSize.w / 2, y: point.y - fileCardSize.h / 2,
        props: {
          ...fileCardSize, assetId: asset.id, fileName: drop.fileName ?? asset.originalName,
          mime: asset.mime, size: asset.size, status: 'ready', progress: 100,
        },
      })
    } else throw new Error('中转站文件已不可用')
    editor.select(id)
  })
}

export function CanvasTransfer({ transferTarget, onInsertChange, onEditingCheckChange, onDropSent, pdfTarget, mobile }: CanvasTransferProps & {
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

    async function handleFiles(files: File[], point?: VecLike, attachPdfs = false) {
      if (controller.signal.aborted || editor.getIsReadonly()) return
      if (files.length > editor.options.maxFilesAtOnce) {
        addToast({ title: `每次最多可添加 ${editor.options.maxFilesAtOnce} 个文件。`, severity: 'error' })
        return
      }
      const images: File[] = []
      const attachments: File[] = []
      const pdfs: File[] = []
      for (const file of files) {
        if (file.size > maxAssetSize) {
          addToast({ title: `「${file.name}」超过 20 MiB。`, severity: 'error' })
        } else if (!attachPdfs && isPdfFile(file)) pdfs.push(file)
        else if (file.type.startsWith('image/')) images.push(file)
        else attachments.push(file)
      }
      const center = point ?? (editor.inputs.getShiftKey()
        ? editor.inputs.getCurrentPagePoint()
        : editor.getViewportPageBounds().center)
      if (pdfs.length) setPdfQueue(queue => [...queue, ...pdfs.map((file, index) => {
        const pdfPoint = { x: center.x + (index + Number(images.length + attachments.length > 0)) * 840, y: center.y }
        return { id: crypto.randomUUID(), file, point: pdfPoint, asAttachment: () => void handleFiles([file], pdfPoint, true) }
      })])
      const uploads = attachments.map((file, index) => {
        const id = createShapeId()
        return { id, file, type: EDGELESS_FILE_SHAPE_TYPE, x: center.x - fileCardSize.w / 2,
          y: center.y - fileCardSize.h / 2 + (index + Number(images.length > 0)) * (fileCardSize.h + 12),
          props: { ...fileCardSize, assetId: null, fileName: file.name, mime: file.type, size: file.size,
            status: 'uploading' as const, progress: 0 },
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
          if (!controller.signal.aborted && pending.has(id)) settleFileUpload(editor, id, asset)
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
    return () => {
      editor.registerExternalContentHandler('files', null)
      for (const id of pending) settleFileUpload(editor, id)
      controller.abort()
    }
  }, [addToast, client, editor, toasts])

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
    {pdfTarget && createPortal(<>
      <input ref={pdfPicker} type="file" accept=".pdf,application/pdf" hidden onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (!file || readonly) return
        if (!isPdfFile(file) || file.size > maxAssetSize) {
          addToast({ title: '请选择不超过 20 MiB 的 PDF 文件。', severity: 'error' })
          return
        }
        const center = editor.getViewportPageBounds().center
        setPdfQueue(queue => [...queue, { id: crypto.randomUUID(), file,
          point: { x: center.x, y: center.y - 150 }, returnFocus: pdfTrigger.current }])
      }} />
      <CanvasCommandButton mobile={mobile} label="导入 PDF" mobileLabel="导入 PDF" ref={pdfTrigger} disabled={readonly}
        icon={<PdfUploadIcon />} mobileIcon={<FileUp size={15} aria-hidden="true" />} onClick={() => pdfPicker.current?.click()} />
    </>, pdfTarget)}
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
