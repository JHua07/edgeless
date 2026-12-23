import { describe, expect, it, vi } from 'vitest'
import { cardSizeForFile, documentCardSize, fileCardSize } from '../features/canvas/edgeless-file-shape'
import {
  classifyDocument, clearDocumentPreviewCache, documentBadge, isDocumentCardKind, isGlancePreviewable,
  loadTextPreview, sanitizeDocumentHtml,
} from './document-preview'

describe('document classification and thumbnail card sizing', () => {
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
