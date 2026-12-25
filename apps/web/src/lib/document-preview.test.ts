import { createRequire } from 'node:module'
import { strToU8, zipSync } from 'fflate'
import { FileAudio, FileCode2, FileImage, FileJson, FileSpreadsheet, FileText, FileVideo, Presentation } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cardSizeForFile, documentCardSize, fileCardSize } from '../features/canvas/edgeless-file-shape'
import {
  classifyDocument, clearDocumentPreviewCache, documentBadge, isDocumentCardKind, isGlancePreviewable,
  loadCsvPreview, loadDocxPreview, loadJsonPreview, loadPdfThumbnail, loadPptxPreview,
  loadTextPreview, loadXlsxPreview, sanitizeDocumentHtml,
} from './document-preview'
import { parseCsvPreview, parseJsonPreview, parsePptxPreview, parseXlsxPreview } from './office-preview'
import { fileIcon } from './files'

describe('document classification and thumbnail card sizing', () => {
  it.each([
    ['pdf', 'application/pdf', 'pdf', 'PDF', 'pdf', FileText],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx', 'DOCX', 'word', FileText],
    ['doc', 'application/msword', 'doc', 'DOC', 'word', FileText],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx', 'XLSX', 'excel', FileSpreadsheet],
    ['xls', 'application/vnd.ms-excel', 'xls', 'XLS', 'excel', FileSpreadsheet],
    ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx', 'PPTX', 'ppt', Presentation],
    ['ppt', 'application/vnd.ms-powerpoint', 'ppt', 'PPT', 'ppt', Presentation],
    ['csv', 'text/csv', 'csv', 'CSV', 'csv', FileSpreadsheet],
    ['tsv', 'text/tab-separated-values', 'csv', 'CSV', 'csv', FileSpreadsheet],
    ['json', 'application/json', 'json', 'JSON', 'json', FileJson],
    ['md', 'text/markdown', 'markdown', 'MD', 'md', FileCode2],
    ['txt', 'text/plain', 'text', 'TXT', 'text', FileText],
  ] as const)('identifies .%s by extension or MIME and supplies its badge and icon', (ext, mime, expected, label, tone, icon) => {
    const name = 'data.' + ext.toUpperCase()
    const kind = classifyDocument(name, 'application/octet-stream')
    expect(kind).toBe(expected)
    expect(classifyDocument('', mime.toUpperCase() + '; charset=utf-8')).toBe(expected)
    expect(documentBadge(kind)).toEqual({ label, tone })
    expect(isDocumentCardKind(kind)).toBe(true)
    expect(isGlancePreviewable(kind)).toBe(true)
    expect(fileIcon('', name)).toBe(icon)
    expect(fileIcon(mime)).toBe(icon)
  })

  it('keeps media separate from documents and handles ambiguous Windows MIME values', () => {
    expect(classifyDocument('table.csv', 'application/vnd.ms-excel')).toBe('csv')
    expect(classifyDocument('data', 'application/geo+json')).toBe('json')
    expect(fileIcon('audio/mpeg')).toBe(FileAudio)
    expect(fileIcon('video/mp4')).toBe(FileVideo)
    expect(fileIcon('image/jpeg')).toBe(FileImage)
    for (const kind of ['image', 'audio', 'video'] as const) expect(isDocumentCardKind(kind)).toBe(false)
  })

  it('classifies PDF, Word (.docx/.doc), Markdown, text, media, and binary files accurately', () => {
    expect(classifyDocument('report.pdf', 'application/pdf')).toBe('pdf')
    expect(classifyDocument('notes.PDF', 'application/octet-stream')).toBe('pdf')
    expect(classifyDocument('thesis.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx')
    expect(classifyDocument('draft.docx', '')).toBe('docx')
    expect(classifyDocument('legacy.doc', 'application/msword')).toBe('doc')
    expect(classifyDocument('readme.md', 'text/markdown')).toBe('markdown')
    expect(classifyDocument('notes.txt', 'text/plain')).toBe('text')
    expect(classifyDocument('photo.png', 'image/png')).toBe('image')
    expect(classifyDocument('archive.zip', 'application/zip')).toBe('other')
  })

  it('uses tall sticker dimensions for document cards and standard dimensions for generic files', () => {
    expect(cardSizeForFile('paper.pdf', 'application/pdf')).toEqual(documentCardSize)
    expect(cardSizeForFile('spec.docx', 'application/octet-stream')).toEqual(documentCardSize)
    expect(cardSizeForFile('legacy.doc', 'application/msword')).toEqual(documentCardSize)
    expect(cardSizeForFile('archive.zip', 'application/zip')).toEqual(fileCardSize)
    expect(isDocumentCardKind('pdf')).toBe(true)
    expect(isDocumentCardKind('docx')).toBe(true)
    expect(isDocumentCardKind('other')).toBe(false)
    expect(isGlancePreviewable('pdf')).toBe(true)
    expect(isGlancePreviewable('docx')).toBe(true)
    expect(isGlancePreviewable('other')).toBe(false)
    expect(documentBadge('pdf')).toEqual({ label: 'PDF', tone: 'pdf' })
    expect(documentBadge('docx')).toEqual({ label: 'DOCX', tone: 'word' })
  })

  it('strips markup cleanly when DOMParser is unavailable', () => {
    expect(sanitizeDocumentHtml('<h1>标题</h1><script>alert(1)</script><p>正文</p>')).toBe('标题 alert(1) 正文')
  })

  it('bounds text reads, omits a split UTF-8 character and clears the cache on session change', async () => {
    const textLimit = 512 * 1024
    const encoder = new TextEncoder()
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('a'.repeat(textLimit - 1) + '字')) },
      cancel,
    })
    const fetch = vi.fn().mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(new Response('b'.repeat(textLimit - 3) + '字'))
    vi.stubGlobal('fetch', fetch)
    try {
      const truncated = await loadTextPreview('text')
      expect(truncated.truncated).toBe(true)
      expect(truncated.text).toBe('a'.repeat(textLimit - 1))
      expect(cancel).toHaveBeenCalledOnce()
      expect(await loadTextPreview('text')).toBe(truncated)
      clearDocumentPreviewCache()
      const exact = await loadTextPreview('text')
      expect(exact.truncated).toBe(false)
      expect(exact.text.endsWith('字')).toBe(true)
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      clearDocumentPreviewCache()
      vi.unstubAllGlobals()
    }
  })
})

function officeZip(files: Record<string, string>) {
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, strToU8(xml)])))
}

describe('OOXML document extraction', () => {
  beforeEach(() => {
    // Node has no DOMParser. Use the XML parser already shipped with Mammoth for these tests.
    const require = createRequire(import.meta.url)
    const { DOMParser } = createRequire(require.resolve('mammoth'))('@xmldom/xmldom')
    vi.stubGlobal('DOMParser', DOMParser)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reads workbook relationships, rich shared strings, sparse rows, inline strings, booleans and cached formulas', async () => {
    const zip = officeZip({
      'xl/workbook.xml': '<workbook xmlns:r="urn:r"><sheets><sheet name="订单" r:id="b"/><sheet name="原表" r:id="a"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
      'xl/sharedStrings.xml': '<sst><si><r><t>World</t></r><r><t> &amp; Co</t></r></si></sst>',
      'xl/worksheets/sheet2.xml': '<worksheet xmlns="urn:x"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>项目</t></is></c><c r="AA1"><v>42</v></c></row><row r="3"><c t="b"><v>0</v></c><c t="b"><v>1</v></c><c><f>2+3</f><v>5</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet1.xml': '<worksheet><row><c><v>12</v></c></row></worksheet>',
    })
    const { sheets } = await parseXlsxPreview(zip)
    expect(sheets.map(s => s.name)).toEqual(['订单', '原表'])
    expect(sheets[0]!.rows[0]!.slice(0, 3)).toEqual(['World & Co', '', '项目'])
    expect(sheets[0]!.rows[0]![26]).toBe('42')
    expect(sheets[0]!.rows[1]).toEqual([])
    expect(sheets[0]!.rows[2]).toEqual(['FALSE', 'TRUE', '5'])
    expect(sheets[1]!.rows).toEqual([['12']])
  })

  it('bounds sparse spreadsheets and reports clipped rows and columns', async () => {
    const { sheets } = await parseXlsxPreview(officeZip({
      'xl/worksheets/sheet1.xml': '<worksheet><row r="500"><c r="AX500"><v>50</v></c><c r="AY500"><v>51</v></c></row><row r="1000000"/></worksheet>',
    }))
    expect(sheets[0]).toMatchObject({ truncatedRows: true, truncatedCols: true })
    expect(sheets[0]!.rows).toHaveLength(500)
    expect(sheets[0]!.rows[499]).toHaveLength(50)
  })

  it('uses presentation order, extracts the title placeholder, body and table separately, and ignores external media', async () => {
    const zip = officeZip({
      'ppt/presentation.xml': '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId id="42" r:id="s2"/><p:sldId id="99" r:id="s1"/></p:sldIdLst></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="s1" Target="slides/slide1.xml"/><Relationship Id="s2" Target="slides/slide2.xml"/></Relationships>',
      'ppt/slides/slide1.xml': '<sld><p><t>End</t></p></sld>',
      'ppt/slides/slide2.xml': '<p:sld xmlns:p="urn:p" xmlns:a="urn:a" xmlns:r="urn:r"><p:sp><a:p><a:r><a:t>First</a:t></a:r><a:r><a:t> item</a:t></a:r></a:p><a:p><a:t>Second</a:t></a:p></p:sp><p:sp><p:ph type="title"/><a:p><a:t>Intro</a:t></a:p></p:sp><a:tbl><a:tr><a:tc><a:p><a:t>A</a:t></a:p></a:tc><a:tc><a:p><a:t>B</a:t></a:p></a:tc></a:tr></a:tbl><a:blip r:embed="pic"/><a:blip r:embed="ext"/></p:sld>',
      'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="pic" Target="../media/pic.png"/><Relationship Id="ext" TargetMode="External" Target="../media/remote.jpg"/></Relationships>',
      'ppt/media/pic.png': 'png',
      'ppt/media/remote.jpg': 'remote',
    })
    const { slides } = await parsePptxPreview(zip)
    expect(slides[0]).toEqual({
      index: 1, title: 'Intro', paragraphs: ['First item', 'Second'], tables: [[['A', 'B']]], images: ['data:image/png;base64,cG5n'],
    })
    expect(slides[1]).toMatchObject({ index: 2, title: 'End', paragraphs: [] })
  })

  it('sorts slides numerically without relationships', async () => {
    const { slides } = await parsePptxPreview(officeZip({
      'ppt/slides/slide10.xml': '<sld><p><t>Ten</t></p></sld>',
      'ppt/slides/slide2.xml': '<sld><p><t>Two</t></p></sld>',
    }))
    expect(slides.map(s => s.title)).toEqual(['Two', 'Ten'])
  })

  it('rejects DTDs, excess entries and oversized decompressed XML before parsing', async () => {
    const path = 'xl/worksheets/sheet1.xml'
    await expect(parseXlsxPreview(officeZip({ [path]: '<!DOCTYPE x [<!ENTITY a "abc">]><x>&a;</x>' }))).rejects.toThrow('DTD')
    await expect(parseXlsxPreview(officeZip(Object.fromEntries(
      Array.from({ length: 2049 }, (_, i) => ['item' + i, '']),
    )))).rejects.toThrow('条目过多')
    await expect(parseXlsxPreview(zipSync({ [path]: new Uint8Array(8 * 1024 * 1024 + 1) }))).rejects.toThrow('解压')
  })

  it('handles case-insensitive WPS/Office entry names, UTF-8 BOM, and detects encrypted OLE2 containers', async () => {
    const encoder = new TextEncoder()
    const withBom = (text: string) => new Uint8Array([0xEF, 0xBB, 0xBF, ...encoder.encode(text)])
    const workbook = zipSync({
      'xl/Workbook.xml': withBom('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销售" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/Workbook.xml.rels': withBom('<Relationships><Relationship Id="rId1" Target="/xl/worksheets/Sheet1.xml"/></Relationships>'),
      'xl/SharedStrings.xml': withBom('<sst><si><t>季度</t></si></sst>'),
      'xl/worksheets/Sheet1.xml': withBom('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>'),
    })
    const parsed = await parseXlsxPreview(workbook)
    expect(parsed.sheets).toEqual([{ name: '销售', rows: [['季度', '42']] }])

    const ole2 = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0, 0, 0])
    await expect(parseXlsxPreview(ole2)).rejects.toThrow(/密码保护|二进制格式/)
  })
})

describe('structured text', () => {
  it('handles CSV quoting, escaped quotes, CRLF, embedded newlines and trailing empty fields', () => {
    expect(parseCsvPreview('\uFEFFname,note,\r\n"A,B","say ""hi""\r\nagain",\r\n')).toEqual({
      rows: [['name', 'note', ''], ['A,B', 'say "hi"\r\nagain', '']], truncated: false,
    })
    expect(parseCsvPreview('"a,b"\tc\nx\t"y\tz"').rows).toEqual([['a,b', 'c'], ['x', 'y\tz']])
    expect(parseCsvPreview('a,b,').rows).toEqual([['a', 'b', '']])
    expect(parseCsvPreview('')).toEqual({ rows: [], truncated: false })
  })

  it('reports clipping at row, column and stream limits', () => {
    expect(parseCsvPreview('a\n'.repeat(1000)).truncated).toBe(false)
    const rows = parseCsvPreview('a\n'.repeat(1001))
    expect(rows.rows).toHaveLength(1000)
    expect(rows.truncated).toBe(true)
    const cols = parseCsvPreview('x,'.repeat(50) + 'extra\nnext')
    expect(cols.rows[0]).toHaveLength(50)
    expect(cols.rows[1]).toEqual(['next'])
    expect(cols.truncated).toBe(true)
    expect(parseCsvPreview('a,b', true).truncated).toBe(true)
  })

  it('formats JSON, preserves invalid and truncated input, and bounds indentation expansion', () => {
    const raw = '{"a":1}'
    expect(parseJsonPreview(raw)).toEqual({ raw, formatted: '{\n  "a": 1\n}', valid: true, truncated: false })
    expect(parseJsonPreview('{')).toMatchObject({ formatted: '{', valid: false, errorMessage: expect.any(String) })
    expect(parseJsonPreview(raw, true)).toMatchObject({ formatted: raw, valid: false, truncated: true })
    const nested = '['.repeat(300) + ']'.repeat(300)
    expect(parseJsonPreview(nested)).toMatchObject({ formatted: nested, valid: true, errorMessage: expect.any(String) })
  })

  it('shares bounded text reads across data loaders and evicts all preview promises at session end', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('1'.repeat(512 * 1024 + 1)))
      .mockResolvedValue(new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetch)
    try {
      const [json, csv] = await Promise.all([loadJsonPreview('same'), loadCsvPreview('same')])
      expect(json.truncated && csv.truncated).toBe(true)
      expect(fetch).toHaveBeenCalledOnce()
      const loaders = [loadPdfThumbnail, loadDocxPreview, loadXlsxPreview, loadPptxPreview, loadTextPreview, loadJsonPreview, loadCsvPreview]
      const promises = loaders.map((load, i) => load(String(i)))
      loaders.forEach((load, i) => expect(load(String(i))).toBe(promises[i]))
      clearDocumentPreviewCache()
      const refreshed = loaders.map((load, i) => load(String(i)))
      refreshed.forEach((promise, i) => expect(promise).not.toBe(promises[i]))
      await Promise.allSettled([...promises, ...refreshed])
    } finally {
      clearDocumentPreviewCache()
      vi.unstubAllGlobals()
    }
  })
})
