import { EDGELESS_PDF_PAGE_SHAPE_TYPE } from '@edgeless/shared'
import { createShapeId } from 'tldraw'
import type { Editor, TLShapePartial, VecLike } from 'tldraw'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { findOrUploadAsset, maxAssetSize } from '../../asset-store'
import { isPdfFile, pdfRangeError } from './pdf-range'
import type { PdfPageShape } from './pdf-shape'

type PdfPage = TLShapePartial<PdfPageShape>
const maxPageShapes = 4000

export class PdfCapacityError extends Error {
  constructor() { super('画布已达到图形数量上限，无法导入所选 PDF 页面。请减少导入页数或删除部分图形。') }
}

export async function openPdf(file: File, signal: AbortSignal) {
  if (!isPdfFile(file) || file.size > maxAssetSize) throw new Error('请选择不超过 20 MiB 的 PDF 文件。')
  const [pdfjs, worker, data] = await Promise.all([
    import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'), file.arrayBuffer(),
  ])
  signal.throwIfAborted()
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const resources = new URL(import.meta.env.DEV
    ? '/node_modules/pdfjs-dist/' : `/assets/pdf-support-${pdfjs.version}/`, location.origin)
  const task = pdfjs.getDocument({
    data, cMapUrl: new URL('cmaps/', resources).href,
    standardFontDataUrl: new URL('standard_fonts/', resources).href,
    wasmUrl: new URL('wasm/', resources).href, iccUrl: new URL('iccs/', resources).href,
  })
  const abort = () => { void task.destroy().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const pdf = await task.promise
    signal.throwIfAborted()
    return { pdf, destroy: () => task.destroy() }
  } catch (error) {
    await task.destroy().catch(() => {})
    if (error instanceof Error && error.name === 'PasswordException') throw new Error('请先移除 PDF 密码再导入。')
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function encodePage(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成 PDF 页面图片。')), 'image/webp', 0.95)
  })
}

export async function importPdfPages(
  editor: Editor, file: File, pdf: PDFDocumentProxy, startPage: number, endPage: number,
  point: VecLike, signal: AbortSignal, onProgress: (current: number, total: number) => void,
) {
  const error = pdfRangeError(startPage, endPage, pdf.numPages)
  if (error) throw new Error(error)
  const parentId = editor.getCurrentPageId()
  const pageIds = Array.from({ length: endPage - startPage + 1 }, () => createShapeId())
  function checkCapacity() {
    if (editor.getCurrentPageShapeIds().size + pageIds.length > maxPageShapes || editor.canCreateShapes?.(pageIds) === false) {
      throw new PdfCapacityError()
    }
  }
  signal.throwIfAborted()
  if (editor.isDisposed || editor.getIsReadonly()) throw new Error('当前画布无法插入 PDF。')
  checkCapacity()
  const pdfFile = file.type === 'application/pdf' ? file : new File([file], file.name, { type: 'application/pdf' })
  const original = await findOrUploadAsset(pdfFile, signal)
  const groupId = crypto.randomUUID()
  const shapes: PdfPage[] = []
  let y = point.y
  for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
    signal.throwIfAborted()
    onProgress(pageNumber - startPage + 1, endPage - startPage + 1)
    const page = await pdf.getPage(pageNumber)
    const canvas = document.createElement('canvas')
    let image: File
    let w: number
    let h: number
    try {
      signal.throwIfAborted()
      const natural = page.getViewport({ scale: 1 })
      const longestSide = Math.max(natural.width, natural.height)
      const viewport = page.getViewport({ scale: 1600 / longestSide })
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const render = page.render({
        canvas, viewport, background: '#fff',
        transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
      })
      const cancel = () => render.cancel()
      signal.addEventListener('abort', cancel, { once: true })
      try { await render.promise } finally { signal.removeEventListener('abort', cancel) }
      signal.throwIfAborted()
      const blob = await encodePage(canvas)
      image = new File([blob], `pdf-page-${pageNumber}.${blob.type === 'image/webp' ? 'webp' : 'png'}`, { type: blob.type })
      const scale = 800 / longestSide
      w = Math.max(1, natural.width * scale)
      h = Math.max(1, natural.height * scale)
    } finally {
      page.cleanup()
      canvas.width = canvas.height = 0
    }

    const asset = await findOrUploadAsset(image, signal)
    shapes.push({
      id: pageIds[pageNumber - startPage]!, type: EDGELESS_PDF_PAGE_SHAPE_TYPE, parentId, x: point.x - w / 2, y, isLocked: true,
      props: { w, h, pdfAssetId: original.id, pageAssetId: asset.id, pageNumber, pageCount: pdf.numPages, fileName: file.name, groupId },
    })
    y += h + 28
  }

  signal.throwIfAborted()
  if (editor.isDisposed || editor.getIsReadonly() || editor.getCurrentPageId() !== parentId) throw new Error('当前画布无法插入 PDF。')
  checkCapacity()
  const mark = editor.markHistoryStoppingPoint('import PDF pages')
  editor.createShapes(shapes)
  const currentIds = editor.getCurrentPageShapeIds()
  if (pageIds.some(id => !currentIds.has(id))) {
    editor.bailToMark(mark)
    throw new PdfCapacityError()
  }
  editor.markHistoryStoppingPoint('finish importing PDF pages')
}
