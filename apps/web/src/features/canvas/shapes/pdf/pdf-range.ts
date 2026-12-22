export const maxPdfBatchPages = 30

export function defaultPdfRange(pageCount: number) {
  return { startPage: 1, endPage: Math.min(pageCount, 15) }
}

export function pdfRangeError(startPage: number, endPage: number, pageCount: number) {
  if (!Number.isInteger(startPage) || !Number.isInteger(endPage) || startPage < 1 || endPage > pageCount || startPage > endPage) {
    return `请输入 1 到 ${pageCount} 之间的有效页码范围。`
  }
  if (endPage - startPage + 1 > maxPdfBatchPages) return `每次最多导入 ${maxPdfBatchPages} 页。`
}

export function isPdfFile(file: File) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}
