import { EDGELESS_PDF_PAGE_SHAPE_TYPE } from '@edgeless/shared'
import { Box, getSvgAsImage } from 'tldraw'
import type { Editor, TLShapeId } from 'tldraw'
import type { PDFPage } from 'pdf-lib'
import { api } from '../../../../api'
import { downloadCanvasFile } from '../../canvas-export'
import type { PdfPageShape } from './pdf-shape'

class PdfExportError extends Error {
  override name = 'PdfExportError'
}

function getPdfImagePlacement(page: PDFPage) {
  const crop = page.getCropBox()
  const media = page.getMediaBox()
  const left = Math.max(crop.x, media.x)
  const bottom = Math.max(crop.y, media.y)
  const right = Math.min(crop.x + crop.width, media.x + media.width)
  const top = Math.min(crop.y + crop.height, media.y + media.height)
  const visible = right > left && top > bottom
    ? { x: left, y: bottom, width: right - left, height: top - bottom } : media
  const { x, y, width, height } = visible
  const angle = ((page.getRotation().angle % 360) + 360) % 360
  switch (angle) {
    case 90: return { x: x + width, y, width: height, height: width, angle }
    case 180: return { x: x + width, y: y + height, width, height, angle }
    case 270: return { x, y: y + height, width: height, height: width, angle }
    default: return { ...visible, angle: 0 }
  }
}

async function alignAnnotations(blob: Blob, bounds: Box, shape: PdfPageShape, editor: Editor) {
  const transform = editor.getShapePageTransform(shape)
  const rotation = transform.rotation()
  if (!rotation) return blob

  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(shape.props.w * 2)
  canvas.height = Math.ceil(shape.props.h * 2)
  try {
    const origin = transform.point()
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法处理旋转后的 PDF 页面。')
    context.scale(canvas.width / shape.props.w, canvas.height / shape.props.h)
    context.rotate(-rotation)
    context.drawImage(bitmap, bounds.x - origin.x, bounds.y - origin.y, bounds.w, bounds.h)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      image => image ? resolve(image) : reject(new Error('无法生成批注图片。')), 'image/png',
    ))
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}

async function rasterizeAnnotations(editor: Editor, ids: TLShapeId[], bounds: Box) {
  const options = { background: false, bounds, padding: 0, scale: 2, pixelRatio: 1 }
  const selected = new Set(ids)
  const descendants = editor.getShapeAndDescendantIds(ids)
  // tldraw exports a frame with its descendants, which can include another PDF page.
  if ([...descendants].some(id => !selected.has(id) && editor.getShape(id)?.type === EDGELESS_PDF_PAGE_SHAPE_TYPE)) {
    const result = await editor.getSvgElement(ids, options)
    if (!result) throw new Error('无法生成批注图层。')
    result.svg.querySelectorAll('[data-edgeless-pdf-page]').forEach(element => element.remove())
    const svg = new XMLSerializer().serializeToString(result.svg)
    const blob = await getSvgAsImage(svg, { type: 'png', width: result.width, height: result.height, pixelRatio: 1 })
    if (!blob) throw new Error('无法生成批注图片。')
    return blob
  }
  return (await editor.toImage(ids, { ...options, format: 'png' })).blob
}

async function fetchOriginalPdf(assetId: string) {
  const fetchFailure = '无法读取原 PDF，请检查网络及文件是否仍可用后重试。'
  const response = await api.fetchAuthed(api.assetContentUrl(assetId, 'raw')).catch(() => {
    throw new PdfExportError(fetchFailure)
  })
  if (response.status === 401) throw new PdfExportError('登录已失效，请重新登录后再导出批注 PDF。')
  if (!response.ok) throw new PdfExportError(fetchFailure)
  return response.arrayBuffer().catch(() => { throw new PdfExportError(fetchFailure) })
}

export async function exportAnnotatedPdf(editor: Editor, selected: PdfPageShape, warn: (message: string) => void) {
  const { groupId, pdfAssetId, fileName } = selected.props
  const [bytes, { PDFDocument, degrees }] = await Promise.all([
    fetchOriginalPdf(pdfAssetId), import('pdf-lib'),
  ])
  const pdf = await PDFDocument.load(bytes).catch(() => { throw new PdfExportError('无法解析原 PDF，请检查文件后重试。') })
  const shapes = editor.getCurrentPageShapesSorted()
  const pages: { shape: PdfPageShape; index: number }[] = []
  const annotations: { id: TLShapeId; bounds: Box; index: number }[] = []
  const pageCount = pdf.getPageCount()
  let invalidPages = 0
  shapes.forEach((shape, index) => {
    if (shape.type === EDGELESS_PDF_PAGE_SHAPE_TYPE) {
      if (shape.props.groupId !== groupId || shape.props.pdfAssetId !== pdfAssetId) return
      const { pageNumber } = shape.props
      if (Number.isInteger(pageNumber) && pageNumber >= 1 && pageNumber <= pageCount) pages.push({ shape, index })
      else invalidPages++
    } else if (shape.type !== 'group' && !editor.isShapeHidden(shape)) {
      const bounds = editor.getShapeMaskedPageBounds(shape)
      if (bounds) annotations.push({ id: shape.id, bounds, index })
    }
  })
  if (invalidPages) warn(`已跳过 ${invalidPages} 个页码无效的 PDF 页面，原文件的有效页码为 1–${pageCount}。`)

  for (const { shape, index } of pages) {
    const pageBounds = editor.getShapePageBounds(shape)
    if (!pageBounds) continue
    const ids = annotations.filter(annotation =>
      annotation.index > index && Box.Collides(annotation.bounds, pageBounds)).map(({ id }) => id)
    if (!ids.length) continue
    const blob = await rasterizeAnnotations(editor, ids, pageBounds)
    const image = await alignAnnotations(blob, pageBounds, shape, editor)
    const page = pdf.getPage(shape.props.pageNumber - 1)
    const { angle, ...placement } = getPdfImagePlacement(page)
    page.drawImage(await pdf.embedPng(await image.arrayBuffer()), { ...placement, rotate: degrees(angle) })
  }

  await downloadCanvasFile(new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' }),
    fileName.replace(/\.pdf$/i, ''), 'pdf', '-annotated')
}
