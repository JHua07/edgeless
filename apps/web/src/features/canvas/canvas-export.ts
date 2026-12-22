import type { Editor } from 'tldraw'
import { isAndroidNativeBridgeAvailable, nativeChunkSize, requestAndroid } from '../../lib/android-native'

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

  await downloadCanvasFile(download, title, format)
  return true
}

export async function downloadCanvasFile(blob: Blob, title: string, extension: string, suffix = ''): Promise<void> {
  const basename = title.split(/[/\\]/).pop() ?? ''
  const stem = basename.trim().replace(/[<>:"|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '_')
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]) *(?:\.|$)/i.test(stem)
  const safeStem = Array.from(reserved ? '_' + stem : stem)
    .slice(0, 99 - extension.length - suffix.length).join('').replace(/[. ]+$/g, '')
  const fileName = `${safeStem || '笔记本'}${suffix}.${extension}`

  if (isAndroidNativeBridgeAvailable()) {
    let exportId: string | undefined
    try {
      const started = await requestAndroid<{ exportId: string }>('beginExport', {
        fileName, mimeType: blob.type || 'application/octet-stream', totalSize: blob.size,
      })
      if (typeof started?.exportId !== 'string' || !started.exportId) throw new Error('无法开始导出。')
      exportId = started.exportId
      for (let offset = 0; offset < blob.size; offset += nativeChunkSize) {
        const bytes = new Uint8Array(await blob.slice(offset, offset + nativeChunkSize).arrayBuffer())
        let binary = ''
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        }
        const result = await requestAndroid<{ written: number }>('writeExportChunk', { exportId, chunkBase64: btoa(binary) })
        if (result?.written !== offset + bytes.length) throw new Error('导出数据写入不完整。')
      }
      const result = await requestAndroid<{ savedName: string }>('finishExport', { exportId })
      if (typeof result?.savedName !== 'string' || !result.savedName) throw new Error('无法确认导出完成。')
    } catch (error) {
      if (exportId) await requestAndroid('abortExport', { exportId }).catch(() => {})
      throw error
    }
    return
  }

  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
