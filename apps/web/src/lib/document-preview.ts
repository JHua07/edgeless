import { api } from '../api'
import type { CsvPreviewData, JsonPreviewData, PptxPreviewData, XlsxPreviewData } from './office-preview'

export type DocumentKind = 'pdf' | 'docx' | 'doc' | 'xlsx' | 'xls' | 'pptx' | 'ppt' | 'csv' | 'json'
  | 'markdown' | 'text' | 'image' | 'audio' | 'video' | 'other'

const textExtensions = /\.(txt|ya?ml|xml|log|ini|conf|env|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|h|hpp|css|scss|html|sql|sh)$/i
const mimeKinds = new Map<string, DocumentKind>([
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/msword', 'doc'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.ms-powerpoint', 'ppt'],
  ['text/csv', 'csv'], ['application/csv', 'csv'], ['text/tab-separated-values', 'csv'],
  ['application/json', 'json'], ['text/json', 'json'],
  ['text/markdown', 'markdown'], ['text/x-markdown', 'markdown'],
])

export function classifyDocument(fileName: string, mime: string): DocumentKind {
  const normalizedMime = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  const lowerName = fileName.toLowerCase()
  // Windows often reports CSV files as application/vnd.ms-excel.
  const ext = lowerName.match(/\.(pdf|docx?|xlsx?|pptx?|csv|json)$/)?.[1]
  if (ext) return ext as DocumentKind
  if (lowerName.endsWith('.tsv')) return 'csv'
  if (/\.(md|markdown|mdx)$/.test(lowerName)) return 'markdown'
  const known = mimeKinds.get(normalizedMime)
  if (known) return known
  if (normalizedMime.endsWith('+json')) return 'json'
  if (normalizedMime.startsWith('image/')) return 'image'
  if (normalizedMime.startsWith('audio/')) return 'audio'
  if (normalizedMime.startsWith('video/')) return 'video'
  if (normalizedMime.startsWith('text/') || textExtensions.test(lowerName)) return 'text'
  return 'other'
}

export function isDocumentCardKind(kind: DocumentKind): boolean {
  return kind !== 'other' && kind !== 'image' && kind !== 'video' && kind !== 'audio'
}

export function isGlancePreviewable(kind: DocumentKind): boolean {
  return kind !== 'other'
}

export function documentBadge(kind: DocumentKind): { label: string, tone: 'pdf' | 'word' | 'excel' | 'ppt' | 'md' | 'json' | 'csv' | 'text' | 'media' | 'file' } {
  switch (kind) {
    case 'pdf': return { label: 'PDF', tone: 'pdf' }
    case 'docx': return { label: 'DOCX', tone: 'word' }
    case 'doc': return { label: 'DOC', tone: 'word' }
    case 'xlsx': return { label: 'XLSX', tone: 'excel' }
    case 'xls': return { label: 'XLS', tone: 'excel' }
    case 'pptx': return { label: 'PPTX', tone: 'ppt' }
    case 'ppt': return { label: 'PPT', tone: 'ppt' }
    case 'csv': return { label: 'CSV', tone: 'csv' }
    case 'json': return { label: 'JSON', tone: 'json' }
    case 'markdown': return { label: 'MD', tone: 'md' }
    case 'text': return { label: 'TXT', tone: 'text' }
    case 'image': return { label: '图片', tone: 'media' }
    case 'audio': return { label: '音频', tone: 'media' }
    case 'video': return { label: '视频', tone: 'media' }
    default: return { label: '文件', tone: 'file' }
  }
}

export type PdfThumbData = { dataUrl: string, pageCount: number }
export type DocxPreviewData = { html: string, excerpt: string }
export type TextPreviewData = { text: string, excerpt: string, truncated: boolean }

const pdfThumbCache = new Map<string, Promise<PdfThumbData>>()
const docxCache = new Map<string, Promise<DocxPreviewData>>()
const textCache = new Map<string, Promise<TextPreviewData>>()
const xlsxCache = new Map<string, Promise<XlsxPreviewData>>()
const pptxCache = new Map<string, Promise<PptxPreviewData>>()
const csvCache = new Map<string, Promise<CsvPreviewData>>()
const jsonCache = new Map<string, Promise<JsonPreviewData>>()
const maxCacheEntries = 64

export function clearDocumentPreviewCache() {
  pdfThumbCache.clear()
  docxCache.clear()
  textCache.clear()
  xlsxCache.clear()
  pptxCache.clear()
  csvCache.clear()
  jsonCache.clear()
}

function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>, limit = maxCacheEntries): Promise<T> {
  const cached = cache.get(key)
  if (cached) return cached
  if (cache.size >= limit) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  const promise = load().catch(error => {
    if (cache.get(key) === promise) cache.delete(key)
    throw error
  })
  cache.set(key, promise)
  return promise
}

export async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const resources = new URL(
    import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : `/assets/pdf-support-${pdfjs.version}/`,
    location.origin,
  )
  return {
    pdfjs,
    documentOptions: {
      cMapUrl: new URL('cmaps/', resources).href,
      standardFontDataUrl: new URL('standard_fonts/', resources).href,
      wasmUrl: new URL('wasm/', resources).href,
      iccUrl: new URL('iccs/', resources).href,
    },
  }
}

export function loadPdfThumbnail(assetId: string): Promise<PdfThumbData> {
  return remember(pdfThumbCache, assetId, async () => {
    const response = await fetch(api.assetContentUrl(assetId, 'raw'), { credentials: 'include' })
    if (!response.ok) throw new Error('无法读取 PDF')
    const data = await response.arrayBuffer()
    const { pdfjs, documentOptions } = await loadPdfJs()
    const task = pdfjs.getDocument({ data, ...documentOptions })
    try {
      const pdf = await task.promise
      const page = await pdf.getPage(1)
      const canvas = document.createElement('canvas')
      try {
        const natural = page.getViewport({ scale: 1 })
        const scale = Math.min(2, 360 / Math.max(1, natural.width))
        const viewport = page.getViewport({ scale })
        canvas.width = Math.max(1, Math.round(viewport.width))
        canvas.height = Math.max(1, Math.round(viewport.height))
        await page.render({ canvas, viewport, background: '#ffffff' }).promise
        const dataUrl = canvas.toDataURL('image/webp', 0.85) || canvas.toDataURL('image/png')
        return { dataUrl, pageCount: pdf.numPages }
      } finally {
        page.cleanup()
        canvas.width = canvas.height = 0
      }
    } finally {
      await task.destroy().catch(() => {})
    }
  })
}

const allowedTags = new Set([
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'SUP', 'SUB',
  'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD',
  'A', 'IMG', 'HR', 'SPAN', 'DIV',
])

function safeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw, 'https://example.invalid')
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:' ? raw : null
  } catch {
    return null
  }
}

function safeImageSrc(raw: string): string | null {
  return /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(raw) ? raw : null
}

export function sanitizeDocumentHtml(rawHtml: string): string {
  if (typeof DOMParser === 'undefined') {
    return rawHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html')
  const out = document.implementation.createHTMLDocument('')

  function cleanNode(node: Node): Node | null {
    if (node.nodeType === Node.TEXT_NODE) return out.createTextNode(node.textContent ?? '')
    if (node.nodeType !== Node.ELEMENT_NODE) return null
    const el = node as Element
    const tag = el.tagName.toUpperCase()
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'SVG') {
      return null
    }
    if (!allowedTags.has(tag)) {
      const fragment = out.createDocumentFragment()
      for (const child of Array.from(el.childNodes)) {
        const cleaned = cleanNode(child)
        if (cleaned) fragment.appendChild(cleaned)
      }
      return fragment
    }
    const clone = out.createElement(tag.toLowerCase())
    if (tag === 'A') {
      const href = safeHref(el.getAttribute('href') ?? '')
      if (href) {
        clone.setAttribute('href', href)
        clone.setAttribute('target', '_blank')
        clone.setAttribute('rel', 'noopener noreferrer')
      }
    } else if (tag === 'IMG') {
      const src = safeImageSrc(el.getAttribute('src') ?? '')
      if (!src) return null
      clone.setAttribute('src', src)
      clone.setAttribute('alt', el.getAttribute('alt') ?? '')
    } else if (tag === 'TD' || tag === 'TH') {
      const colspan = el.getAttribute('colspan')
      const rowspan = el.getAttribute('rowspan')
      if (colspan && /^\d+$/.test(colspan)) clone.setAttribute('colspan', colspan)
      if (rowspan && /^\d+$/.test(rowspan)) clone.setAttribute('rowspan', rowspan)
    }
    for (const child of Array.from(el.childNodes)) {
      const cleaned = cleanNode(child)
      if (cleaned) clone.appendChild(cleaned)
    }
    return clone
  }

  const container = out.createElement('div')
  for (const child of Array.from(doc.body.childNodes)) {
    const cleaned = cleanNode(child)
    if (cleaned) container.appendChild(cleaned)
  }
  return container.innerHTML
}

function makeExcerpt(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 260)
}

export function loadDocxPreview(assetId: string): Promise<DocxPreviewData> {
  return remember(docxCache, assetId, async () => {
    const response = await fetch(api.assetContentUrl(assetId, 'raw'), { credentials: 'include' })
    if (!response.ok) throw new Error('无法读取 Word 文档')
    const arrayBuffer = await response.arrayBuffer()
    const bytes = new Uint8Array(arrayBuffer)
    if (bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
      throw new Error('此 Word 文档受密码保护或实际为旧版 .doc 二进制格式，请下载后查看')
    }
    const mod = await import('mammoth/mammoth.browser')
    const mammothApi = mod.default ?? (mod as unknown as { convertToHtml?: typeof mod.default.convertToHtml })
    if (typeof mammothApi?.convertToHtml !== 'function') {
      throw new Error('Word 预览组件加载失败，请刷新页面后重试')
    }
    const result = await mammothApi.convertToHtml({ arrayBuffer })
    const html = sanitizeDocumentHtml(result.value)
    let plain = ''
    if (typeof DOMParser !== 'undefined') {
      plain = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''
    } else {
      plain = html.replace(/<[^>]+>/g, ' ')
    }
    return { html, excerpt: makeExcerpt(plain) }
  })
}

const maxPreviewTextBytes = 512 * 1024

export function loadTextPreview(assetId: string): Promise<TextPreviewData> {
  return remember(textCache, assetId, async () => {
    const response = await fetch(api.assetContentUrl(assetId, 'raw'), { credentials: 'include' })
    if (!response.ok) throw new Error('无法读取文件内容')
    const reader = response.body?.getReader()
    if (!reader) return { text: '', excerpt: '', truncated: false }
    const decoder = new TextDecoder()
    let text = ''
    let remaining = maxPreviewTextBytes
    let truncated = false
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value.subarray(0, remaining), { stream: true })
        if (value.byteLength > remaining) {
          truncated = true
          await reader.cancel().catch(() => {})
          break
        }
        remaining -= value.byteLength
      }
      if (!truncated) text += decoder.decode()
    } finally {
      reader.releaseLock()
    }
    return { text, excerpt: makeExcerpt(text), truncated }
  })
}

async function loadOfficeBytes(assetId: string) {
  const response = await fetch(api.assetContentUrl(assetId, 'raw'), { credentials: 'include' })
  if (!response.ok) throw new Error('无法读取 Office 文档')
  return new Uint8Array(await response.arrayBuffer())
}

export function loadXlsxPreview(assetId: string) {
  return remember(xlsxCache, assetId, async () => {
    const { parseXlsxPreview } = await import('./office-preview')
    return parseXlsxPreview(await loadOfficeBytes(assetId))
  }, 6)
}

export function loadPptxPreview(assetId: string) {
  return remember(pptxCache, assetId, async () => {
    const { parsePptxPreview } = await import('./office-preview')
    return parsePptxPreview(await loadOfficeBytes(assetId))
  }, 6)
}

export function loadCsvPreview(assetId: string) {
  return remember(csvCache, assetId, async () => {
    const [mod, { text, truncated }] = await Promise.all([import('./office-preview'), loadTextPreview(assetId)])
    return mod.parseCsvPreview(text, truncated)
  }, 12)
}

export function loadJsonPreview(assetId: string) {
  return remember(jsonCache, assetId, async () => {
    const [mod, { text, truncated }] = await Promise.all([import('./office-preview'), loadTextPreview(assetId)])
    return mod.parseJsonPreview(text, truncated)
  }, 12)
}
