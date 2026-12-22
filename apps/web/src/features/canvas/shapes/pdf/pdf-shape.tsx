import { EDGELESS_PDF_PAGE_SHAPE_TYPE } from '@edgeless/shared'
import type { EdgelessPdfPageShapeProps } from '@edgeless/shared'
import { useState } from 'react'
import { BaseBoxShapeUtil, FileHelpers, HTMLContainer, T, useEditor, useToasts, useValue } from 'tldraw'
import type { TLShape } from 'tldraw'
import { api } from '../../../../api'
import { stopCanvasEvent, SvgLabel } from '../shape-content'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_PDF_PAGE_SHAPE_TYPE]: EdgelessPdfPageShapeProps
  }
}

export type PdfPageShape = Extract<TLShape, { type: typeof EDGELESS_PDF_PAGE_SHAPE_TYPE }>

export class EdgelessPdfPageShapeUtil extends BaseBoxShapeUtil<PdfPageShape> {
  static override type = EDGELESS_PDF_PAGE_SHAPE_TYPE
  static override props = {
    w: T.nonZeroNumber, h: T.nonZeroNumber, pdfAssetId: T.string, pageAssetId: T.string,
    pageNumber: T.nonZeroInteger, pageCount: T.nonZeroInteger, fileName: T.string, groupId: T.string,
  } satisfies { [K in keyof EdgelessPdfPageShapeProps]: T.Validator<EdgelessPdfPageShapeProps[K]> }

  getDefaultProps(): EdgelessPdfPageShapeProps {
    return { w: 595, h: 842, pdfAssetId: '', pageAssetId: '', pageNumber: 1, pageCount: 1, fileName: '', groupId: '' }
  }

  override canResize() { return false }

  component(shape: PdfPageShape) { return <PdfPageCard shape={shape} /> }

  getIndicatorPath({ props: { w, h } }: PdfPageShape) {
    const path = new Path2D()
    path.rect(0, 0, w, h)
    return path
  }

  override async toSvg({ props: { w, h, pageAssetId, fileName, pageNumber, pageCount } }: PdfPageShape) {
    let image: string | undefined
    if (pageAssetId) {
      const signal = AbortSignal.timeout(2000)
      try {
        const response = await api.fetchAuthed(api.assetContentUrl(pageAssetId, 'preview'), signal)
        if (response.ok && /^image\/(?:png|webp|jpeg)(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
          const blob = await response.blob()
          signal.throwIfAborted()
          image = await new Promise<string>((resolve, reject) => {
            const abort = () => reject(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            void FileHelpers.blobToDataUrl(blob).then(resolve, reject)
              .finally(() => signal.removeEventListener('abort', abort))
          })
        }
      } catch {
        // Keep the page outline when its image is unavailable.
      }
    }
    return <g data-edgeless-pdf-page="">
      {image ? <image width={w} height={h} href={image} preserveAspectRatio="none" /> : <>
        <rect width={w} height={h} fill="#fff" stroke="#d9e0e7" />
        <SvgLabel x={10} y={25} width={w - 20} text={`${fileName} · 第 ${pageNumber} / ${pageCount} 页`} />
      </>}
    </g>
  }
}

function PdfPageCard({ shape }: { shape: PdfPageShape }) {
  const editor = useEditor()
  const readonly = useValue('PDF readonly', () => editor.getIsReadonly(), [editor])
  const { addToast } = useToasts()
  const [exporting, setExporting] = useState(false)
  const { w, h, pageAssetId, pdfAssetId, pageNumber, pageCount, fileName } = shape.props
  const title = `${fileName} · 第 ${pageNumber} / ${pageCount} 页`

  async function downloadAnnotations() {
    setExporting(true)
    try {
      const { exportAnnotatedPdf } = await import('./pdf-export')
      await exportAnnotatedPdf(editor, shape, title => addToast({ title, severity: 'warning' }))
    } catch (error) {
      addToast({ title: error instanceof Error && error.name === 'PdfExportError'
        ? error.message : '批注 PDF 导出失败，请检查原文件后重试。', severity: 'error' })
    } finally {
      setExporting(false)
    }
  }

  return <HTMLContainer className="canvas-pdf-page" style={{ width: w, height: h }}>
    <img src={api.assetContentUrl(pageAssetId, 'preview')} alt={title} draggable={false} />
    <header className="pdf-page-bar">
      <strong title={title}>{title}</strong>
      <div className="pdf-page-actions" onPointerDown={stopCanvasEvent} onDoubleClick={stopCanvasEvent}
        onKeyDown={stopCanvasEvent} onKeyUp={stopCanvasEvent}>
        <a className="canvas-card-action" href={api.assetContentUrl(pdfAssetId, 'raw')} download={fileName}>下载原 PDF</a>
        <button type="button" className="canvas-card-action" disabled={readonly}
          onClick={() => {
            editor.markHistoryStoppingPoint('toggle PDF page lock')
            editor.toggleLock([shape.id])
          }}>{shape.isLocked ? '解锁' : '锁定'}</button>
        <button type="button" className="canvas-card-action" disabled={exporting}
          onClick={() => void downloadAnnotations()}>{exporting ? '正在导出…' : '导出批注 PDF'}</button>
      </div>
    </header>
  </HTMLContainer>
}
