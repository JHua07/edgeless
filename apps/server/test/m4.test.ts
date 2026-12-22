import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  EDGELESS_PDF_PAGE_SHAPE_TYPE, EDGELESS_TABLE_SHAPE_TYPE, searchQuerySchema, searchResponseSchema,
  type EdgelessPdfPageShapeProps, type EdgelessTableShapeProps,
} from '@edgeless/shared'
import { toRichText } from '@tldraw/tlschema'
import sharp from 'sharp'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { buildApp } from '../src/app.js'
import { migrate } from '../src/db/migrate.js'
import { ingestAssetBuffer } from '../src/modules/assets/ingest.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { runOrphanAssetGc } from '../src/modules/backup/index.js'
import { createCanvasSchema, NotebookSyncManager } from '../src/modules/sync/index.js'

const host = 'app.test'
const origin = 'https://' + host
const imageHost = 'images.test'
const password = randomUUID()
let hash: string
let dir: string
let app: Awaited<ReturnType<typeof buildApp>>
let headers: { host: string, origin: string, cookie: string }
const sockets = new Set<WebSocket>()
const immutable = [
  'assets/index-abc123.js', 'assets/pdf-support-6.5.438/cmaps/H.bcmap',
  'assets/pdf-support-6.5.438/wasm/test.wasm', 'assets/pdf-support-6.5.438/standard_fonts/test.ttf',
]

beforeAll(async () => { hash = await hashPassword(password) })
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edgeless-m4-'))
  const web = join(dir, 'web')
  for (const file of ['index.html', 'sw.js', 'manifest.webmanifest', ...immutable, 'assets/plain.js']) {
    await mkdir(dirname(join(web, file)), { recursive: true })
    await writeFile(join(web, file), file)
  }
  app = await buildApp({
    adminPasswordHash: hash, persistDelayMs: 60_000,
    env: {
      NODE_ENV: 'test', DATA_DIR: dir, WEB_DIST_DIR: web, APP_SECRET: password,
      APP_DOMAIN: host, IMG_DOMAIN: imageHost,
    },
  })
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password } })
  headers = { host, origin, cookie: String(login.headers['set-cookie']).split(';')[0]! }
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const socket of sockets) socket.terminate()
  sockets.clear()
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers })
const notebook = async (title: string): Promise<string> =>
  (await api('POST', '/api/notebooks', { title })).json().id
const drop = async (textContent: string): Promise<number> =>
  (await api('POST', '/api/drops/init', { kind: 'text', textContent, clientId: randomUUID() })).json().drop.seq

async function search(q: string, options: Record<string, string> = {}) {
  const res = await api('GET', '/api/search?' + new URLSearchParams({ q, ...options }))
  expect(res.statusCode, res.body).toBe(200)
  const parsed = searchResponseSchema.parse(res.json())
  expect(res.json()).toEqual(parsed)
  expect(parsed.query).toBe(q.trim())
  return parsed
}

async function exchange(socket: WebSocket, message: object) {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(2500) })
  socket.send(JSON.stringify(message))
  return JSON.parse((await response)[0].toString())
}

async function connect(url: string) {
  const socket = new WebSocket(url, { headers })
  sockets.add(socket)
  await once(socket, 'open')
  const { diff } = await exchange(socket, {
    type: 'connect', connectRequestId: randomUUID(), lastServerClock: -1,
    protocolVersion: 8, schema: createCanvasSchema().serialize(),
  })
  return { socket, diff }
}

function shape(type: string, index: string, props: object) {
  return {
    id: 'shape:' + index, typeName: 'shape', type, index, parentId: 'page:page',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {}, props,
  }
}

it('upgrades v5 notebooks with a plain background and no saved viewport', async () => {
  const sql = app.db.$client
  sql.exec(`
    ALTER TABLE notebooks DROP COLUMN canvas_background;
    ALTER TABLE notebooks DROP COLUMN viewport_json;
    DROP TABLE token_drop_idempotency;
    DROP TABLE pending_blob_deletions;
    ALTER TABLE assets DROP COLUMN last_claimed_at;
    ALTER TABLE notebooks DROP COLUMN viewport_seq;
    DELETE FROM schema_migrations WHERE version >= 6;
    INSERT INTO notebooks(id, title, updated_at, restore_generation) VALUES ('legacy', 'Old notes', 123, 2);
  `)
  migrate(sql)
  migrate(sql)
  expect((await api('GET', '/api/notebooks/legacy')).json()).toMatchObject({
    id: 'legacy', title: 'Old notes', updatedAt: 123, restoreGeneration: 2,
    canvasBackground: 'plain', viewport: null,
  })
  expect(() => sql.exec("UPDATE notebooks SET canvas_background = 'invalid'")).toThrow(/CHECK constraint failed/)
})

it('defaults, sets and validates notebook backgrounds and counts background changes as edits', async () => {
  const created = (await api('POST', '/api/notebooks', {})).json()
  expect(created).toMatchObject({ canvasBackground: 'plain', viewport: null })
  const url = '/api/notebooks/' + created.id
  const clock = vi.spyOn(Date, 'now')
  let updatedAt = created.updatedAt
  for (const canvasBackground of ['dots', 'grid', 'lines', 'plain']) {
    clock.mockReturnValue(++updatedAt)
    expect((await api('PATCH', url, { canvasBackground })).json()).toMatchObject({ canvasBackground, updatedAt })
  }
  expect((await api('POST', '/api/notebooks', { canvasBackground: 'invalid' })).statusCode).toBe(400)
  expect((await api('PATCH', url, { canvasBackground: 'invalid' })).statusCode).toBe(400)
})

it('saves and clears a viewport without changing edit time or notebook order', async () => {
  const created = (await api('POST', '/api/notebooks', { title: 'Atlas', canvasBackground: 'dots' })).json()
  expect(created.canvasBackground).toBe('dots')
  const url = '/api/notebooks/' + created.id
  const clock = vi.spyOn(Date, 'now').mockReturnValue(created.updatedAt + 1000)
  const newer = await notebook('Newer')
  clock.mockReturnValue(created.updatedAt + 2000)
  const viewport = { x: -15.5, y: 90, z: 1.25, pageId: 'page:page' }
  const saved = { ...created, viewport }
  expect((await api('PATCH', url, { viewport })).json()).toEqual(saved)
  for (const z of [0, 0.019, 33, NaN]) {
    expect((await api('PATCH', url, { viewport: { ...viewport, z } })).statusCode).toBe(400)
  }
  expect((await api('GET', url)).json()).toEqual(saved)
  expect((await api('GET', '/api/notebooks')).json()).toMatchObject([{ id: newer, viewport: null }, saved])
  expect((await search('Atlas')).notebooks[0]?.notebook).toEqual(saved)
  expect((await api('PATCH', url, { viewport: null })).json()).toEqual(created)
  expect((await api('GET', url)).json()).toEqual(created)
  expect((await api('PATCH', url, { viewport, title: 'Map' })).json()).toMatchObject({
    viewport, title: 'Map', updatedAt: created.updatedAt + 2000,
  })
})

it('keeps current notebook background and camera through trash and snapshot restores', async () => {
  const id = await notebook('Restore')
  const url = '/api/notebooks/' + id
  const snapshot = (await api('POST', url + '/snapshots')).json()
  const settings = { canvasBackground: 'grid', viewport: { x: 0, y: 1, z: 0.02 } }
  expect((await api('PATCH', url, settings)).json()).toMatchObject(settings)
  expect((await api('DELETE', url)).statusCode).toBe(204)
  expect((await api('POST', url + '/restore')).json()).toMatchObject(settings)
  const restored = await api('POST', url + '/snapshots/' + snapshot.id + '/restore')
  expect(restored.json().notebook).toMatchObject(settings)
})

it('rejects invalid PDF page dimensions, counts and page ranges on puts and updates', () => {
  const type = createCanvasSchema().types.shape
  const page = {
    w: 200, h: 300, pdfAssetId: 'pdf', pageAssetId: 'page',
    fileName: 'Book.pdf', groupId: 'bundle', pageNumber: 2, pageCount: 2,
  } satisfies EdgelessPdfPageShapeProps
  const record = shape(EDGELESS_PDF_PAGE_SHAPE_TYPE, 'a1', page)
  const valid = type.validate(record)
  for (const change of [
    { pageNumber: -1 }, { pageNumber: 0 }, { pageNumber: 1.5 }, { pageNumber: 3 },
    { pageCount: 0 }, { pageCount: 1 }, { pageCount: 2.5 }, { w: 0 }, { h: -1 }, { w: Infinity },
  ]) {
    const bad = { ...record, props: { ...page, ...change } }
    expect(() => type.validate(bad)).toThrow()
    expect(() => type.validate(bad, valid)).toThrow()
  }
})

it('bounds table dimensions, column IDs, widths, cell length and combined text', () => {
  const type = createCanvasSchema().types.shape
  const columns = Array.from({ length: 21 }, (_, i) => ({ id: String(i), width: i ? 40 : 1000 }))
  const rows = Array.from({ length: 51 }, () => Array<string>(21).fill(''))
  const table = {
    w: 200, h: 100, title: '', columns: columns.slice(0, 20), rows: rows.slice(0, 50).map(row => row.slice(0, 20)),
  } satisfies EdgelessTableShapeProps
  const validate = (change: Partial<EdgelessTableShapeProps>) =>
    type.validate(shape(EDGELESS_TABLE_SHAPE_TYPE, 'a2', { ...table, ...change }))
  validate({})
  const full = Array<string>(20).fill('x'.repeat(10_000))
  validate({ rows: [full] })
  for (const change of [
    { columns, rows }, { columns }, { columns: [] }, { rows: [] }, { rows: [rows[0]!] },
    { rows: rows.map(() => ['']) }, { columns: [columns[0]!, columns[0]!] },
    { columns: [{ id: ' ', width: 80 }] }, { columns: [{ id: 'A', width: 39 }] },
    { columns: [{ id: 'A', width: 1001 }] }, { rows: [['x'.repeat(10_001)]] },
    { rows: [full, ['x']] }, { title: 'x', rows: [full] },
  ]) expect(() => validate(change)).toThrow()
})

it('flushes live shapes on search, syncs peers, and protects both PDF assets in live state and history', async () => {
  const id = await notebook('Project 架构')
  const options = { defaultVisibility: 'private' } as const
  const pdf = await ingestAssetBuffer(app, Buffer.from('%PDF-1.7\n%%EOF'), 'source.pdf', options)
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer()
  const page = await ingestAssetBuffer(app, png, 'page.png', options)
  const ids = [pdf!.id, page!.id].sort()
  const loopback = (await lookup('localhost', { family: 4 })).address
  const url = (await app.listen({ host: loopback, port: 0 })).replace(/^http/, 'ws') + '/ws/notebooks/' + id
  const { socket } = await connect(url)
  const shapes = [
    shape(EDGELESS_PDF_PAGE_SHAPE_TYPE, 'a1', {
      w: 200, h: 300, pdfAssetId: pdf!.id, pageAssetId: page!.id,
      fileName: 'Blueprint.pdf', groupId: 'bundle', pageNumber: 1, pageCount: 2,
    } satisfies EdgelessPdfPageShapeProps),
    shape(EDGELESS_TABLE_SHAPE_TYPE, 'a2', {
      w: 200, h: 100, title: 'Schedule', columns: [{ id: 'A', width: 80 }, { id: 'B', width: 120 }],
      rows: [['量子架构总览', 'Milestone'], ['', 'Deadline']],
    } satisfies EdgelessTableShapeProps),
    shape('edgeless-mindmap', 'a3', {
      w: 200, h: 100, text: 'Branch', treeId: 'tree', parentId: null, side: 'root', collapsed: false, order: 0, color: 'red',
    }),
    shape('edgeless-markdown', 'a4', { w: 200, h: 100, title: 'Heading', content: 'Checklist' }),
    shape('text', 'a5', {
      color: 'black', size: 'm', font: 'draw', textAlign: 'start', w: 200,
      richText: toRichText('Canvas annotation'), scale: 1, autoSize: true,
    }),
  ]
  const push = async (clientClock: number, diff: object) => {
    const result = await exchange(socket, { type: 'push', clientClock, diff })
    expect(result.data ?? [result]).toContainEqual(expect.objectContaining({ type: 'push_result', action: 'commit' }))
  }
  const puts = Object.fromEntries(shapes.map(row => [row.id, ['put', row]]))
  await push(1, puts)
  const sql = app.db.$client
  const refs = () => sql.prepare("SELECT asset_id FROM asset_refs WHERE ref_type='notebook' AND ref_id=? ORDER BY asset_id").pluck().all(id)
  const indexed = () => sql.prepare('SELECT extracted_text FROM notebooks_fts WHERE notebook_id=?').pluck().get(id)
  expect(refs()).toEqual([])
  expect(indexed()).toBe('')
  expect((await search('架构')).notebooks).toMatchObject([
    { notebook: { id }, matchedIn: 'both', snippet: expect.stringContaining('量子架构总览') },
  ])
  expect(refs()).toEqual(ids)
  expect((await connect(url)).diff).toMatchObject(puts)
  for (const q of ['Blueprint.pdf', 'Schedule', 'Milestone', 'Deadline', 'Branch', 'Heading', 'Checklist', 'Canvas annotation']) {
    expect(indexed()).toContain(q)
    expect((await search(q)).notebooks).toMatchObject([{ notebook: { id }, matchedIn: 'content', snippet: expect.stringContaining(q) }])
  }
  const protectedAssets = async () => {
    expect(await runOrphanAssetGc(app, undefined, 0)).toBe(0)
    for (const assetId of ids) {
      const result = await api('DELETE', '/api/assets/' + assetId)
      expect(result.statusCode).toBe(409)
      expect(result.json().error.code).toBe('ASSET_IN_USE')
    }
  }
  const snapshotRefs = sql.prepare('SELECT asset_id FROM snapshot_asset_refs WHERE snapshot_id=? ORDER BY asset_id').pluck()
  const auto = sql.prepare("SELECT id FROM notebook_snapshots WHERE reason='auto'").pluck().get()
  expect(snapshotRefs.all(auto)).toEqual(ids)
  // Isolate the live references, then leave only the manual snapshot.
  sql.prepare('DELETE FROM notebook_snapshots WHERE id=?').run(auto)
  await protectedAssets()
  const saved = (await api('POST', '/api/notebooks/' + id + '/snapshots')).json()
  expect(snapshotRefs.all(saved.id)).toEqual(ids)
  await push(2, Object.fromEntries(shapes.map(row => [row.id, ['remove']])))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000)
  expect((await search('Milestone')).notebooks).toEqual([])
  expect(indexed()).toBe('')
  expect(refs()).toEqual([])
  await protectedAssets()
  const restored = await api('POST', '/api/notebooks/' + id + '/snapshots/' + saved.id + '/restore')
  expect(restored.statusCode).toBe(200)
  expect(refs()).toEqual(ids)
  expect((await connect(url)).diff).toMatchObject(puts)
  expect((await search('Blueprint')).notebooks).toHaveLength(1)
})

it('searches 20,000 repeated matches in under 500ms', async () => {
  const seq = await drop('word '.repeat(20_000))
  const start = performance.now()
  const response = await api('GET', '/api/search?q=word')
  const elapsed = performance.now() - start
  expect(response.statusCode).toBe(200)
  expect(elapsed).toBeLessThan(500)
  expect(response.json().drops).toMatchObject([{ drop: { seq }, snippet: expect.stringMatching(/^word .*…$/) }])
}, 15_000)

it('skips unnecessary flushes and coalesces notebook searches for one second', async () => {
  const flush = vi.spyOn(NotebookSyncManager.prototype, 'persistAllDirty')
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  await search('word', { scope: 'drops' })
  await search('a\0b')
  expect(flush).not.toHaveBeenCalled()
  await search('word')
  clock.mockReturnValue(now + 999)
  await search('another', { scope: 'notebooks' })
  expect(flush).toHaveBeenCalledTimes(1)
  clock.mockReturnValue(now + 1000)
  await search('another')
  expect(flush).toHaveBeenCalledTimes(2)
})

it('allows 60 searches per minute per session', async () => {
  const url = '/api/search?q=word&scope=drops'
  for (let i = 0; i < 60; i++) expect((await api('GET', url)).statusCode).toBe(200)
  expect((await api('GET', url)).statusCode).toBe(429)
  const login = await api('POST', '/api/auth/login', { password })
  const cookie = String(login.headers['set-cookie']).split(';')[0]!
  expect((await app.inject({ url, headers: { host, origin, cookie } })).statusCode).toBe(200)
})

it('resolves a searched drop by sequence only for an authenticated session and active row', async () => {
  const seq = await drop('resolve me')
  const url = '/api/drops/' + seq
  expect((await app.inject({ url, headers: { host } })).statusCode).toBe(401)
  const result = await api('GET', url)
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual((await search('resolve')).drops[0]!.drop)
  expect((await api('GET', '/api/drops/' + (seq + 1))).statusCode).toBe(404)
  expect((await api('DELETE', url)).statusCode).toBe(204)
  expect((await api('GET', url)).statusCode).toBe(404)
})

it('ranks prefix hits before substring hits, deduplicates, limits each scope and excludes deleted rows', async () => {
  const ranked = await notebook('Architecture notes')
  const other = await notebook('Microarchitecture notes')
  const seq = await drop('Architecture notes')
  const otherSeq = await drop('Microarchitecture notes')
  const result = await search('  ARCH  ')
  expect(result.notebooks.map(hit => hit.notebook.id)).toEqual([ranked, other])
  expect(result.notebooks.map(hit => hit.matchedIn)).toEqual(['title', 'title'])
  expect(result.drops.map(hit => hit.drop.seq)).toEqual([seq, otherSeq])
  const limited = await search('arch', { limit: '1' })
  expect(limited.notebooks.map(hit => hit.notebook.id)).toEqual([ranked])
  expect(limited.drops.map(hit => hit.drop.seq)).toEqual([seq])
  expect(await search('ARCH', { scope: 'notebooks' })).toEqual({ ...result, drops: [] })
  expect(await search('ARCH', { scope: 'drops' })).toEqual({ ...result, notebooks: [] })
  expect((await api('DELETE', '/api/notebooks/' + ranked)).statusCode).toBe(204)
  expect((await api('DELETE', '/api/drops/' + seq)).statusCode).toBe(204)
  // Even a stale index entry must not resurrect a deleted drop.
  app.db.$client.prepare('INSERT INTO drops_fts(seq, text_content) VALUES (?, ?)').run(seq, 'Architecture notes')
  const active = await search('arch')
  expect(active.notebooks.map(hit => hit.notebook.id)).toEqual([other])
  expect(active.drops.map(hit => hit.drop.seq)).toEqual([otherSeq])
})

it('finds Chinese substrings and drop filenames and returns bounded plain text around the hit', async () => {
  const id = await notebook('量子架构总览')
  const seq = await drop('before \n'.repeat(60) + '量子架构总览' + '\t after'.repeat(60))
  const file = await ingestAssetBuffer(app, Buffer.from('document'), 'original.bin', { defaultVisibility: 'private' })
  const upload = await api('POST', '/api/drops/init', {
    clientId: randomUUID(), kind: 'file', fileName: '系统架构图.pdf', sha256: file!.sha256, size: file!.size,
  })
  expect(upload.statusCode).toBe(201)
  const result = await search('架构')
  expect(result.notebooks).toMatchObject([{ notebook: { id }, matchedIn: 'title', snippet: '量子架构总览' }])
  expect(result.drops).toMatchObject([
    { drop: { asset: { id: file!.id }, fileName: '系统架构图.pdf' }, snippet: '系统架构图.pdf' },
    { drop: { seq, asset: null } },
  ])
  const snippet = result.drops[1]!.snippet
  expect(snippet.length).toBeLessThanOrEqual(140)
  expect(snippet).toMatch(/^….*量子架构总览.*…$/)
  expect(snippet).not.toMatch(/[\r\n\t]|\s\s/)
  await drop('😀'.repeat(100) + 'xFinder' + '😀'.repeat(100))
  const unicode = (await search('xFinder')).drops[0]!.snippet
  expect(unicode).toMatch(/^…😀+xFinder😀+…$/u)
  expect(unicode.length).toBeLessThanOrEqual(140)
})

it('quotes FTS syntax, escapes LIKE wildcards and preserves prefix matching across multiple tokens', async () => {
  const id = await notebook('Café system design foo-bar OR NEAR')
  await notebook('unrelated')
  const seq = await drop('100% a_b x\\y')
  await drop('unrelated')
  for (const q of ['"unclosed OR foo-bar* (1)', '"unclosed', 'foo-bar', 'a*b', 'OR', 'NEAR', '(test)', '"', 'a"b', '*', '😀', 'a\0b']) {
    await search(q)
  }
  for (const q of ['%', '_', '\\']) {
    const found = await search(q)
    expect(found.notebooks).toEqual([])
    expect(found.drops.map(hit => hit.drop.seq)).toEqual([seq])
  }
  for (const q of ['cafe', 'cafe des', 'foo-bar', 'OR', 'NEAR']) {
    expect((await search(q)).notebooks).toMatchObject([{ notebook: { id }, matchedIn: 'title', snippet: 'Café system design foo-bar OR NEAR' }])
  }
})

it('requires an app session and validates search parameters', async () => {
  const url = '/api/search?q=test'
  expect((await app.inject({ url, headers: { host } })).statusCode).toBe(401)
  expect((await app.inject({ url, headers: { ...headers, host: imageHost } })).statusCode).toBe(404)
  expect(searchQuerySchema.parse({ q: ' test ' })).toEqual({ q: 'test', scope: 'all', limit: 20 })
  for (const query of ['', 'q=%20', 'q=' + 'x'.repeat(201), 'q=a&scope=files', 'q=a&limit=0', 'q=a&limit=51', 'q=a&limit=1.5']) {
    expect((await api('GET', '/api/search?' + query)).statusCode).toBe(400)
  }
})

it('caches hashed assets immutably and revalidates PWA entry points including the SPA fallback', async () => {
  for (const file of immutable) {
    const asset = await api('GET', '/' + file)
    expect(asset.body).toBe(file)
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable')
  }
  const missing = await api('GET', '/assets/does-not-exist.mjs')
  expect(missing.statusCode).toBe(404)
  expect(missing.headers['content-type']).toContain('application/json')
  expect((await api('GET', '/assets/plain.js')).headers['cache-control']).not.toContain('immutable')
  for (const url of ['/sw.js', '/manifest.webmanifest', '/index.html', '/', '/notebooks/example']) {
    const result = await api('GET', url)
    expect(result.statusCode).toBe(200)
    expect(result.headers['cache-control']).toBe('no-cache')
    expect(result.body).toBe(['/sw.js', '/manifest.webmanifest'].includes(url) ? url.slice(1) : 'index.html')
  }
})
