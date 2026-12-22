import type { Editor } from 'tldraw'

export type CanvasExportFormat = 'png' | 'svg' | 'pdf'
export type CanvasExport = (format: CanvasExportFormat) => Promise<boolean>

export async function exportCanvas(editor: Editor, title: string, format: CanvasExportFormat) {
  const ids = editor.getCurrentPageShapes().filter(shape => !editor.isShapeHidden(shape)).map(shape => shape.id)
  if (!ids.length) return false

  const { blob, width, height } = await editor.toImage(ids, format === 'svg'
    ? { format: 'svg', background: true }
    : { format: 'png', background: true, scale: 2, pixelRatio: 1 })
  let download = blob
  if (format === 'pdf') {
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.create()
    const image = await pdf.embedPng(await blob.arrayBuffer())
    // PDF pages use points. Keep the canvas aspect ratio for large drawings as well.
    const ratio = Math.min(0.75, 14_400 / Math.max(width, height))
    const page = pdf.addPage([width * ratio, height * ratio])
    page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() })
    download = new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' })
  }

  downloadCanvasFile(download, title, format)
  return true
}

export function downloadCanvasFile(blob: Blob, title: string, extension: string, suffix = '') {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  const stem = title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]) *(?:\.|$)/i.test(stem)
  const safeStem = Array.from(reserved ? '_' + stem : stem)
    .slice(0, 99 - extension.length - suffix.length).join('').replace(/[. ]+$/g, '')
  anchor.download = `${safeStem || '笔记本'}${suffix}.${extension}`
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
