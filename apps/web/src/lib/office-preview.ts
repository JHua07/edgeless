export interface SheetPreview {
  name: string
  rows: string[][]
  truncatedRows?: boolean
  truncatedCols?: boolean
}

export interface SlidePreview {
  index: number
  title: string
  paragraphs: string[]
  tables: string[][][]
  images: string[]
}

export type XlsxPreviewData = { sheets: SheetPreview[], truncated: boolean }
export type PptxPreviewData = { slides: SlidePreview[], truncated: boolean }
export type CsvPreviewData = { rows: string[][], truncated: boolean }
export type JsonPreviewData = { formatted: string, raw: string, valid: boolean, errorMessage?: string, truncated: boolean }

const MiB = 1024 * 1024
const maxColumns = 50
const sheetPattern = /^xl\/worksheets\/[^/]+\.xml$/i
const slidePattern = /^ppt\/slides\/slide\d+\.xml$/i
const slideRelPattern = /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/i
const mediaPattern = /^ppt\/media\/[^/\\]+\.(png|jpe?g|webp|gif)$/i

function normalizeEntryPath(name: string) {
  return name.replace(/\\/g, '/').replace(/^\/+/, '')
}

function isOle2Container(bytes: Uint8Array) {
  return bytes.length >= 8
    && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0
    && bytes[4] === 0xA1 && bytes[5] === 0xB1 && bytes[6] === 0x1A && bytes[7] === 0xE1
}

function isZipContainer(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B
    && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
}

async function openArchive(input: Uint8Array | ArrayBuffer, kind: 'xlsx' | 'pptx') {
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (raw.byteLength > 20 * MiB) throw new Error('Office 文件超过 20 MiB 预览上限')
  if (isOle2Container(raw)) {
    throw new Error('此文档可能受密码保护或实际为旧版二进制格式，请下载后查看')
  }
  if (!isZipContainer(raw)) {
    throw new Error('文件格式异常（不是有效的 Office 压缩包），请下载后查看')
  }
  const { unzipSync } = await import('fflate')
  let count = 0
  let bytes = 0
  let images = 0
  let truncated = false
  const extracted = unzipSync(raw, {
    filter({ name, originalSize, size, compression }) {
      if (++count > 2048) throw new Error('Office 文件内部条目过多，请下载后查看')
      const normalized = normalizeEntryPath(name)
      const lower = normalized.toLowerCase()
      const media = kind === 'pptx' && mediaPattern.test(normalized)
      const xml = kind === 'xlsx'
        ? sheetPattern.test(normalized)
          || lower === 'xl/workbook.xml'
          || lower === 'xl/_rels/workbook.xml.rels'
          || lower === 'xl/sharedstrings.xml'
        : slidePattern.test(normalized)
          || slideRelPattern.test(normalized)
          || lower === 'ppt/presentation.xml'
          || lower === 'ppt/_rels/presentation.xml.rels'
      if (!xml && !media) return false
      if (!Number.isSafeInteger(originalSize) || originalSize < 0 || (compression === 0 && originalSize > 0 && size !== originalSize)) {
        throw new Error('Office 文件条目大小异常')
      }
      if (media) {
        if (originalSize > 3 * MiB || images + originalSize > 8 * MiB) {
          truncated = true
          return false
        }
        images += originalSize
      }
      bytes += originalSize
      if (originalSize > 8 * MiB || bytes > 32 * MiB) throw new Error('Office 文档解压后超过预览上限，请下载查看')
      return true
    },
  })
  const files: Files = {}
  for (const [entryName, data] of Object.entries(extracted)) {
    files[normalizeEntryPath(entryName)] = data
  }
  return { files, truncated }
}

type Files = Record<string, Uint8Array>

function findEntryBytes(files: Files, path: string): Uint8Array | undefined {
  const direct = files[path]
  if (direct) return direct
  const lower = path.toLowerCase()
  for (const [key, value] of Object.entries(files)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  const text = new TextDecoder('utf-8').decode(bytes)
  return text.replace(/^\uFEFF/, '')
}

function xml(files: Files, path: string) {
  const bytes = findEntryBytes(files, path)
  if (!bytes) return null
  const source = decodeXmlBytes(bytes)
  // Only read text and attributes from an inert XML document. Never resolve DTDs or embed XML nodes.
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('不支持带 DTD 的 Office 文档')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (!doc.documentElement || doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('Office XML 解析失败')
  return doc
}

function elements(parent: Document | Element | null, tag: string) {
  return parent ? Array.from(parent.getElementsByTagNameNS('*', tag)) : []
}

function runs(parent: Element) {
  return elements(parent, 't').map(node => node.textContent ?? '').join('')
}

function relationshipId(node: Element, name: string) {
  const prefixed = Array.from(node.attributes).find(attr => attr.prefix && attr.localName === name)?.value
  return prefixed ?? node.getAttribute(name) ?? ''
}

function relationships(files: Files, path: string) {
  const result = new Map<string, string>()
  const parts = path.split('/')
  const base = parts.pop()!
  const rels = xml(files, [...parts, '_rels', base + '.rels'].join('/'))
  for (const rel of elements(rels, 'Relationship')) {
    const target = rel.getAttribute('Target')
    if (!target || rel.getAttribute('TargetMode') === 'External' || /[:\\?#]|^\/\//.test(target)) continue
    const resolved = target.startsWith('/') ? [] : [...parts]
    for (const part of target.split('/')) {
      if (part === '..') resolved.pop()
      else if (part && part !== '.') resolved.push(part)
    }
    result.set(rel.getAttribute('Id') ?? '', resolved.join('/'))
  }
  return result
}

function orderedParts(files: Files, path: string, tag: string, pattern: RegExp) {
  const rels = relationships(files, path)
  const sorted = Object.keys(files).filter(name => pattern.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  const byLower = new Map(Object.keys(files).map(key => [key.toLowerCase(), key]))
  const declarations = elements(xml(files, path), tag)
  if (!declarations.length) return sorted.map(path => ({ path, name: '' }))
  const seen = new Set<string>()
  const resolved = declarations.flatMap((node, index) => {
    const id = relationshipId(node, 'id')
    const rawPart = id && rels.size ? rels.get(id) : sorted[index]
    const part = rawPart ? byLower.get(rawPart.toLowerCase()) : undefined
    if (!part || !pattern.test(part) || !files[part] || seen.has(part)) return []
    seen.add(part)
    return [{ path: part, name: node.getAttribute('name') ?? '' }]
  })
  return resolved.length ? resolved : sorted.map(path => ({ path, name: '' }))
}

function columnIndex(ref: string, fallback: number) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0]?.toUpperCase()
  if (!letters) return fallback
  let value = 0
  for (const letter of letters) value = value * 26 + letter.charCodeAt(0) - 64
  return value - 1
}

export async function parseXlsxPreview(input: Uint8Array | ArrayBuffer): Promise<XlsxPreviewData> {
  const { files } = await openArchive(input, 'xlsx')
  const parts = orderedParts(files, 'xl/workbook.xml', 'sheet', sheetPattern)
  if (!parts.length) throw new Error('未找到工作表')
  const shared = elements(xml(files, 'xl/sharedStrings.xml'), 'si').map(runs)
  const sheets: SheetPreview[] = []
  let truncated = parts.length > 32
  // Bound the expanded text too, since many cells can refer to a single large shared string.
  let remaining = 4 * MiB
  for (const { path, name } of parts.slice(0, 32)) {
    const sheet: SheetPreview = { name: name || 'Sheet' + (sheets.length + 1), rows: [] }
    sheets.push(sheet)
    for (const row of elements(xml(files, path), 'row')) {
      const index = Number(row.getAttribute('r')) - 1
      const rowIndex = Number.isInteger(index) && index >= 0 ? index : sheet.rows.length
      if (rowIndex >= 500 || remaining <= 0) {
        sheet.truncatedRows = true
        break
      }
      while (sheet.rows.length <= rowIndex) sheet.rows.push([])
      const values = sheet.rows[rowIndex]!
      for (const cell of elements(row, 'c')) {
        const col = columnIndex(cell.getAttribute('r') ?? '', values.length)
        if (col >= maxColumns) {
          sheet.truncatedCols = true
          continue
        }
        const type = cell.getAttribute('t')
        const raw = elements(cell, 'v')[0]?.textContent ?? ''
        let value = raw
        if (type === 'inlineStr') value = runs(cell)
        if (type === 's') value = raw ? shared[Number(raw)] ?? '' : ''
        if (type === 'b' && raw) value = raw === '1' || raw === 'true' ? 'TRUE' : 'FALSE'
        while (values.length <= col) values.push('')
        values[col] = value.slice(0, remaining)
        remaining -= value.length
        if (remaining <= 0) {
          truncated = true
          break
        }
      }
    }
    if (remaining <= 0) break
  }
  return { sheets, truncated }
}

function imageUrl(path: string, data: Uint8Array) {
  const format = path.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
  return 'data:image/' + format + ';base64,' + btoa(binary)
}

export async function parsePptxPreview(input: Uint8Array | ArrayBuffer): Promise<PptxPreviewData> {
  const archive = await openArchive(input, 'pptx')
  const { files } = archive
  const parts = orderedParts(files, 'ppt/presentation.xml', 'sldId', slidePattern)
  if (!parts.length) throw new Error('未找到幻灯片')
  const urls = new Map<string, string>()
  let truncated = archive.truncated || parts.length > 200
  const slides = parts.slice(0, 200).map(({ path }, i) => {
    const doc = xml(files, path)
    const tables: string[][][] = []
    const tableParagraphs = new Set<Element>()
    for (const table of elements(doc, 'tbl')) {
      for (const p of elements(table, 'p')) tableParagraphs.add(p)
      const rows = elements(table, 'tr')
      if (rows.length > 100 || tables.length >= 10) truncated = true
      if (tables.length >= 10) continue
      tables.push(rows.slice(0, 100).map(row => {
        const cells = elements(row, 'tc')
        if (cells.length > maxColumns) truncated = true
        return cells.slice(0, maxColumns).map(runs)
      }))
    }
    const titleShape = elements(doc, 'sp').find(shape =>
      ['title', 'ctrTitle'].includes(elements(shape, 'ph')[0]?.getAttribute('type') ?? ''))
    const titleNodes = new Set(elements(titleShape ?? null, 'p'))
    const paragraphs: string[] = []
    const titles: string[] = []
    for (const p of elements(doc, 'p')) {
      if (tableParagraphs.has(p)) continue
      const text = runs(p).trim()
      if (!text) continue
      if (titleNodes.has(p)) titles.push(text)
      else paragraphs.push(text)
      if (titles.length + paragraphs.length >= 500) {
        truncated = true
        break
      }
    }
    const title = titles.join(' ') || paragraphs.shift() || '幻灯片 ' + (i + 1)
    const rels = relationships(files, path)
    const byLower = new Map(Object.keys(files).map(key => [key.toLowerCase(), key]))
    const images = new Set<string>()
    for (const blip of elements(doc, 'blip')) {
      const rawSrc = rels.get(relationshipId(blip, 'embed'))
      const src = rawSrc ? byLower.get(rawSrc.toLowerCase()) : undefined
      if (!src || !mediaPattern.test(src) || !files[src]) continue
      if (images.size >= 12) {
        truncated = true
        break
      }
      if (!urls.has(src)) urls.set(src, imageUrl(src, files[src]))
      images.add(urls.get(src)!)
    }
    return { index: i + 1, title, paragraphs, tables, images: [...images] }
  })
  return { slides, truncated }
}

function delimiter(text: string) {
  let quoted = false
  let tabs = 0
  let commas = 0
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    if (quoted) continue
    if (ch === '\r' || ch === '\n') break
    if (ch === '\t') tabs++
    if (ch === ',') commas++
  }
  return tabs && tabs >= commas ? '\t' : ','
}

export function parseCsvPreview(input: string, truncated = false): CsvPreviewData {
  const text = input.replace(/^\uFEFF/, '')
  const separator = delimiter(text)
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  function finishCell() {
    if (row.length < maxColumns) row.push(value)
    else truncated = true
    value = ''
  }
  for (let i = 0; i < text.length; i++) {
    if (rows.length >= 1000) return { rows, truncated: true }
    const ch = text[i]!
    if (quoted) {
      if (ch !== '"') value += ch
      else if (text[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = false
    } else if (ch === '"' && !value) quoted = true
    else if (ch === separator) finishCell()
    else if (ch === '\n' || ch === '\r') {
      finishCell()
      rows.push(row)
      row = []
      if (ch === '\r' && text[i + 1] === '\n') i++
    } else value += ch
  }
  if ((text && !/[\r\n]$/.test(text)) || quoted) {
    finishCell()
    rows.push(row)
  }
  return { rows, truncated }
}

// Indentation can amplify even a small, deeply nested JSON input into gigabytes.
function canFormat(value: unknown, depth = 0, budget = { remaining: 2 * MiB }): boolean {
  if (depth > 128 || (budget.remaining -= depth * 2 + 2) < 0) return false
  return !value || typeof value !== 'object'
    || Object.values(value).every(child => canFormat(child, depth + 1, budget))
}

export function parseJsonPreview(raw: string, truncated = false): JsonPreviewData {
  if (truncated) return { raw, formatted: raw, valid: false, truncated, errorMessage: '内容已截断，无法校验完整 JSON。' }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!canFormat(parsed)) {
      return { raw, formatted: raw, valid: true, truncated, errorMessage: '格式化内容过大，仅显示原文。' }
    }
    return { raw, formatted: JSON.stringify(parsed, null, 2), valid: true, truncated }
  } catch (error) {
    return { raw, formatted: raw, valid: false, truncated, errorMessage: error instanceof Error ? error.message : 'JSON 格式错误' }
  }
}
