import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Editor, VecLike } from 'tldraw'
import { WorkspaceDialog } from '../../../notebooks/workspace-dialog'
import { defaultPdfRange, pdfRangeError } from './pdf-range'
import { importPdfPages, openPdf, PdfCapacityError } from './pdf-import'

export type PdfImportRequest = {
  id: string
  file: File
  point: VecLike
  asAttachment?: () => void
  returnFocus?: HTMLElement | null
}

export function PdfImportDialog({ request, editor, close, completed }: {
  request: PdfImportRequest
  editor: Editor
  close: () => void
  completed: () => void
}) {
  const [reading, setReading] = useState(!request.asAttachment)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [failure, setFailure] = useState('')
  const [progress, setProgress] = useState('')
  const controller = useRef<AbortController>(null)

  useEffect(() => {
    if (!reading) return
    const abort = new AbortController()
    controller.current = abort
    let destroy: (() => Promise<void>) | undefined
    void openPdf(request.file, abort.signal).then(loaded => {
      if (abort.signal.aborted) {
        void loaded.destroy().catch(() => {})
        return
      }
      destroy = loaded.destroy
      const range = defaultPdfRange(loaded.pdf.numPages)
      setStart(String(range.startPage))
      setEnd(String(range.endPage))
      setPdf(loaded.pdf)
    }).catch(error => {
      if (!abort.signal.aborted) setFailure(error instanceof Error && error.name === 'Error'
        ? error.message : '无法读取 PDF，请检查文件后重试。')
    })
    return () => {
      abort.abort()
      void destroy?.().catch(() => {})
    }
  }, [reading, request])

  const validation = pdf && pdfRangeError(Number(start), Number(end), pdf.numPages)

  async function runImport() {
    const signal = controller.current?.signal
    if (!pdf || !signal || validation || progress) return
    setFailure('')
    setProgress('正在上传原 PDF…')
    try {
      await importPdfPages(editor, request.file, pdf, Number(start), Number(end), request.point, signal, (current, total) => {
        setProgress(`正在导入第 ${current} / ${total} 页…`)
      })
      if (!signal.aborted) completed()
    } catch (error) {
      if (!signal.aborted) {
        setFailure(error instanceof PdfCapacityError ? error.message : '导入失败，请检查网络或 PDF 文件后重试。')
        setProgress('')
      }
    }
  }

  return <WorkspaceDialog title={reading ? '导入 PDF' : '如何添加 PDF？'} description={request.file.name}
    returnFocus={request.returnFocus ?? editor.getContainer()} close={close}>
    {!reading && <div className="dialog-actions pdf-dialog-actions">
      <button type="button" className="button" onClick={() => { request.asAttachment?.(); close() }}>仅作文件卡片</button>
      <button type="button" className="button primary" onClick={() => setReading(true)}>逐页铺开批注</button>
    </div>}
    {reading && <form className="canvas-link-dialog" onSubmit={event => { event.preventDefault(); void runImport() }}>
      {!pdf && !failure && <p role="status">正在读取 PDF…</p>}
      {pdf && <fieldset disabled={Boolean(progress)} className="pdf-range">
        <legend>导入页码（共 {pdf.numPages} 页）</legend>
        <label>起始页<input type="number" required min="1" max={pdf.numPages} value={start}
          onChange={event => setStart(event.target.value)} /></label>
        <label>结束页<input type="number" required min="1" max={pdf.numPages} value={end}
          onChange={event => setEnd(event.target.value)} /></label>
      </fieldset>}
      {validation && <p className="error" role="alert">{validation}</p>}
      {failure && <p className="error" role="alert">{failure}</p>}
      {progress && <p role="status">{progress}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={close}>取消</button>
        <button type="submit" className="button primary" disabled={!pdf || Boolean(validation || progress)}>导入所选页面</button>
      </div>
    </form>}
  </WorkspaceDialog>
}
