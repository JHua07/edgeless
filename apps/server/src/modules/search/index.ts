import type { FastifyInstance } from 'fastify'
import { and, desc, eq, getTableColumns, isNull, sql, type SQLWrapper } from 'drizzle-orm'
import { searchQuerySchema, type SearchDropHit, type SearchNotebookHit, type SearchResponse } from '@edgeless/shared'
import { assetMetadata, assets, drops, dropsFts, notebooks, notebooksFts } from '../../db/schema.js'
import { requireSession } from '../auth/guards.js'
import { hydrateDrop } from '../drops/index.js'

const { docState, ...metadata } = getTableColumns(notebooks)

function searchPasses(q: string) {
  // Keep operators and punctuation inside quoted phrases. Only the final * is syntax.
  const terms = q.split(/\s+/).filter(term => /[\p{L}\p{N}\p{Co}]/u.test(term))
    .map(term => '"' + term.replaceAll('"', '""') + '"*').join(' ')
  const pattern = '%' + q.replace(/[%_\\]/g, '\\$&') + '%'
  // unicode61 treats a run of CJK characters as one token. Fill remaining slots
  // with literal substring hits, keeping the ranked hit on overlap.
  return (terms ? [terms, null] : [null]).map(match => ({
    where: (table: SQLWrapper, a: SQLWrapper, b: SQLWrapper) => match
      ? sql`${table} MATCH ${match}`
      : sql`(${a} LIKE ${pattern} ESCAPE '\\' OR ${b} LIKE ${pattern} ESCAPE '\\')`,
    order: match ? [sql`rank`] : [],
  }))
}

// Scan at most one maximum-sized text drop, even for a much larger notebook.
const scanLimit = 200_000

function excerpt(value: string | null, needles: string[]) {
  if (!value) return
  const text = value.slice(0, scanLimit).toLowerCase()
  let offset = -1
  for (const needle of needles) {
    offset = text.indexOf(needle)
    if (offset >= 0) break
  }
  // unicode61 also matches unaccented queries against accented words.
  if (offset < 0 && /[^\x00-\x7f]/.test(text)) {
    const folded = text.normalize('NFD').replace(/\p{M}/gu, '')
    for (const needle of needles) {
      offset = folded.indexOf(needle)
      if (offset >= 0) break
    }
  }
  if (offset < 0) return
  const clean = (s: string) => s.replace(/\s+/g, ' ')
  const before = clean(value.slice(Math.max(0, offset - 280), offset)).trimStart()
  const after = clean(value.slice(offset, offset + 280)).trimEnd()
  if (before.length + after.length <= 140) return before + after
  // Leave space for the ellipses, without splitting supplementary characters.
  const start = Math.max(0, before.length - Math.max(40, 139 - after.length))
  const leading = start ? '…' + before.slice(start).replace(/^[\uDC00-\uDFFF]/, '').trimStart() : before
  const snippet = leading + after
  return snippet.length <= 140 ? snippet : snippet.slice(0, 139).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…'
}

export function registerSearch(app: FastifyInstance, persist: () => void, persistIntervalMs = 1000) {
  const { db } = app
  let nextPersistAt = 0
  app.get('/api/search', {
    onRequest: requireSession,
    config: { rateLimit: {
      max: 60, timeWindow: 60_000, hook: 'preHandler',
      keyGenerator: request => request.session?.id ?? request.ip,
    } },
  }, async (request, reply): Promise<SearchResponse> => {
    const { q, scope, limit } = searchQuerySchema.parse(request.query)
    reply.header('Cache-Control', 'no-store')
    // SQLite truncates LIKE and MATCH expressions at an embedded NUL.
    if (q.includes('\0')) return { query: q, notebooks: [], drops: [] }
    const now = Date.now()
    if (scope !== 'drops' && now >= nextPersistAt) {
      nextPersistAt = now + persistIntervalMs
      persist()
    }
    const books = new Map<string, SearchNotebookHit>()
    const items = new Map<number, SearchDropHit>()
    const query = q.toLowerCase()
    const needles = [...new Set([query, ...query.match(/[\p{L}\p{N}\p{Co}]+/gu) ?? []])]
    for (const pass of searchPasses(q)) {
      if (scope !== 'drops' && books.size < limit) {
        const rows = db.select({
          notebook: metadata,
          title: notebooksFts.title, content: notebooksFts.extractedText,
        }).from(notebooksFts).innerJoin(notebooks, eq(notebooks.id, notebooksFts.notebookId))
          .where(and(isNull(notebooks.deletedAt), pass.where(notebooksFts, notebooksFts.title, notebooksFts.extractedText)))
          .orderBy(...pass.order, desc(notebooks.updatedAt), notebooks.id).limit(limit).all()
        for (const row of rows) {
          if (books.has(row.notebook.id)) continue
          const title = excerpt(row.title, needles)
          const content = excerpt(row.content, needles)
          books.set(row.notebook.id, {
            notebook: row.notebook, snippet: content ?? title ?? '',
            matchedIn: title ? content ? 'both' : 'title' : 'content',
          })
          if (books.size === limit) break
        }
      }
      if (scope !== 'notebooks' && items.size < limit) {
        const rows = db.select({
          drop: drops, asset: assetMetadata,
          text: dropsFts.textContent, file: dropsFts.fileName,
        }).from(dropsFts).innerJoin(drops, eq(drops.seq, dropsFts.seq))
          .leftJoin(assets, eq(assets.id, drops.assetId))
          .where(and(isNull(drops.deletedAt), pass.where(dropsFts, dropsFts.textContent, dropsFts.fileName)))
          .orderBy(...pass.order, desc(drops.seq)).limit(limit).all()
        for (const row of rows) {
          if (items.has(row.drop.seq)) continue
          items.set(row.drop.seq, {
            drop: hydrateDrop(row), snippet: excerpt(row.text, needles) ?? excerpt(row.file, needles) ?? '',
          })
          if (items.size === limit) break
        }
      }
    }
    return { query: q, notebooks: [...books.values()], drops: [...items.values()] }
  })
}
