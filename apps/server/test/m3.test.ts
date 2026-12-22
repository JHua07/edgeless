import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  notebookSnapshotListSchema, notebookSnapshotSchema, restoreSnapshotResponseSchema, unfurlResponseSchema,
} from '@edgeless/shared'
import { DEFAULT_INITIAL_SNAPSHOT } from '@tldraw/sync-core'
import sharp from 'sharp'
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import WebSocket from 'ws'
import { buildApp } from '../src/app.js'
import { migrate } from '../src/db/migrate.js'
import { runOrphanAssetGc } from '../src/modules/backup/index.js'
import { ingestAssetBuffer } from '../src/modules/assets/ingest.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { createCanvasSchema } from '../src/modules/sync/index.js'
import { persistRoom } from '../src/modules/sync/persist.js'
import { guardedFetch, isBlockedIp } from '../src/modules/unfurl/ssrf.js'
import { parseMetadata } from '../src/modules/unfurl/parse.js'

const host = 'app.test'
const origin = 'https://' + host
const mockHost = 'preview.test'
const password = randomUUID()
let dir: string
let hash: string
let loopback: string
let app: Awaited<ReturnType<typeof buildApp>>
let headers: { host: string, origin: string, cookie: string }
const sockets = new Set<WebSocket>()
let mock: ReturnType<typeof createServer> | undefined
let lookups: string[]

beforeAll(async () => {
  hash = await hashPassword(password)
  loopback = (await lookup('localhost', { family: 4 })).address
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edgeless-m3-'))
  lookups = []
  app = await buildApp({
    adminPasswordHash: hash, persistDelayMs: 60_000,
    env: {
      NODE_ENV: 'test', DATA_DIR: dir, WEB_DIST_DIR: join(dir, 'missing'), APP_SECRET: password,
      APP_DOMAIN: host, IMG_DOMAIN: 'images.test',
    },
    allowPrivateIpsForTest: mockHost,
    dnsLookup: async name => {
      lookups.push(name)
      if (name === 'missing.test') throw new Error('ENOTFOUND')
      return [{ address: loopback, family: 4 }]
    },
  })
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password } })
  headers = { host, origin, cookie: String(login.headers['set-cookie']).split(';')[0]! }
})

afterEach(async () => {
  for (const socket of sockets) socket.terminate()
  sockets.clear()
  if (mock) {
    mock.closeAllConnections()
    await new Promise<void>(resolve => mock!.close(() => resolve()))
    mock = undefined
  }
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

const api = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers })
const notebook = async (): Promise<string> => (await api('POST', '/api/notebooks', {})).json().id
const history = (id: string) => '/api/notebooks/' + id + '/snapshots'
const restore = (id: string, version: number) => api('POST', history(id) + '/' + version + '/restore')
const list = async (id: string) => notebookSnapshotListSchema.parse((await api('GET', history(id))).json())
const unfurl = (url: string) => api('POST', '/api/unfurl', { url })

async function exchange(socket: WebSocket, message: object) {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(2500) })
  socket.send(JSON.stringify(message))
  return JSON.parse((await response)[0].toString())
}

async function connect(url: string, lastServerClock = -1) {
  const socket = new WebSocket(url, { headers })
  sockets.add(socket)
  await once(socket, 'open')
  const { diff, serverClock, hydrationType } = await exchange(socket, {
    type: 'connect', connectRequestId: randomUUID(), lastServerClock,
    protocolVersion: 8, schema: createCanvasSchema().serialize(),
  })
  return { socket, diff, serverClock, hydrationType }
}

it('protects V1 from GC after shape removal and fully rehydrates a peer reconnecting at the old clock', async () => {
  const id = await notebook()
  const asset = await ingestAssetBuffer(app, Buffer.from('cover'), 'cover', { defaultVisibility: 'private' })
  const url = (await app.listen({ host: loopback, port: 0 })).replace(/^http/, 'ws') + '/ws/notebooks/' + id
  const { socket } = await connect(url)
  const shape = (type: string, index: string, props: object) => ({
    id: 'shape:' + index, typeName: 'shape', type, index, parentId: 'page:page',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {}, props: { w: 200, h: 100, ...props },
  })
  const shapes = [
    shape('edgeless-mindmap', 'a1', {
      text: 'Branch', treeId: 'tree', parentId: null, side: 'root', collapsed: false, order: 0, color: 'red',
    }),
    shape('edgeless-markdown', 'a2', { title: 'Heading', content: 'Body' }),
    shape('edgeless-link', 'a3', {
      title: 'Story', description: 'Summary', siteName: 'Journal', url: origin,
      imageAssetId: asset!.id, faviconUrl: '', status: 'ready',
    }),
  ]
  const diff = Object.fromEntries(shapes.map(row => [row.id, ['put', row]]))
  const push = async (clientClock: number, delta: object) => {
    const result = await exchange(socket, { type: 'push', clientClock, diff: delta })
    expect(result.data ?? [result]).toContainEqual(expect.objectContaining({ type: 'push_result', action: 'commit' }))
  }
  await push(1, diff)
  const sql = app.db.$client
  const refs = () => sql.prepare('SELECT asset_id FROM asset_refs WHERE ref_id=?').pluck().all(id)
  const text = () => sql.prepare('SELECT extracted_text FROM notebooks_fts WHERE notebook_id=?').pluck().get(id)
  expect(refs()).toEqual([])
  const saved = await api('POST', history(id), { label: '  v1  ' })
  expect(saved.statusCode).toBe(201)
  const manual = notebookSnapshotSchema.parse(saved.json())
  expect(saved.json()).toEqual({ ...manual, reason: 'manual:v1' })
  expect(await list(id)).toEqual([manual, expect.objectContaining({ reason: 'auto' })])
  expect(refs()).toEqual([asset!.id])
  const indexed = text()
  for (const term of ['Branch', 'Heading', 'Body', 'Story', 'Summary', 'Journal', origin]) expect(indexed).toContain(term)
  await push(2, Object.fromEntries(shapes.map(row => [row.id, ['remove']])))
  const empty = notebookSnapshotSchema.parse((await api('POST', history(id))).json())
  expect(refs()).toEqual([])
  expect(text()).toBe('')
  const snapshotRefs = () => sql.prepare('SELECT snapshot_id FROM snapshot_asset_refs WHERE asset_id=? ORDER BY snapshot_id')
    .pluck().all(asset!.id)
  expect(snapshotRefs()).toEqual([manual.id - 1, manual.id])
  // Leave V1 as the only reference and exercise both deletion paths.
  sql.prepare("DELETE FROM notebook_snapshots WHERE reason='auto'").run()
  expect(snapshotRefs()).toEqual([manual.id])
  const inUse = await api('DELETE', '/api/assets/' + asset!.id)
  expect(inUse.statusCode).toBe(409)
  expect(inUse.json().error).toMatchObject({ code: 'ASSET_IN_USE', details: { refCount: 1 } })
  expect(await runOrphanAssetGc(app, undefined, 0)).toBe(0)
  expect((await api('GET', '/api/assets/' + asset!.id + '/content')).body).toBe('cover')
  const extra = shape('edgeless-markdown', 'a4', { title: 'Unsaved', content: 'Changes' })
  await push(3, { [extra.id]: ['put', extra] })
  const peerUrl = url + '?sessionId=peer'
  const peer = await connect(peerUrl)
  expect(peer.diff[extra.id]).toEqual(['put', extra])
  expect((await api('GET', '/api/notebooks/' + id)).json().restoreGeneration).toBe(0)
  const closed = [socket, peer.socket].map(ws => once(ws, 'close', { signal: AbortSignal.timeout(2500) }))
  const result = await restore(id, manual.id)
  expect(result.statusCode, result.body).toBe(200)
  const response = restoreSnapshotResponseSchema.parse(result.json())
  expect(result.json()).toEqual(response)
  expect(response.notebook.id).toBe(id)
  expect(response.notebook.restoreGeneration).toBe(1)
  expect(response.preRestoreSnapshot?.reason).toBe('pre-restore')
  const backup = sql.prepare('SELECT doc_state FROM notebook_snapshots WHERE id=?').pluck()
    .get(response.preRestoreSnapshot!.id) as Buffer
  expect(backup.toString()).toContain('Unsaved')
  for (const [code, reason] of await Promise.all(closed)) expect([code, reason.toString()]).toEqual([4099, 'snapshot_restored'])
  expect(refs()).toEqual([asset!.id])
  expect(text()).toEqual(indexed)
  const reconnected = await connect(peerUrl, peer.serverClock)
  expect(reconnected.hydrationType).toBe('wipe_all')
  expect(reconnected.serverClock).toBe(peer.serverClock + 1)
  const savedState = JSON.parse(String(sql.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id)))
  expect(savedState).toMatchObject({
    clock: reconnected.serverClock, documentClock: reconnected.serverClock,
    tombstoneHistoryStartsAtClock: reconnected.serverClock,
  })
  expect(savedState.tombstones).toEqual({})
  for (const doc of savedState.documents) expect(doc.lastChangedClock).toBe(reconnected.serverClock)
  expect(reconnected.diff).toMatchObject(diff)
  expect(reconnected.diff[extra.id]).toBeUndefined()
  expect((await api('GET', '/api/assets/' + asset!.id + '/content')).body).toBe('cover')
  const second = restoreSnapshotResponseSchema.parse((await restore(id, empty.id)).json())
  expect(second.notebook.restoreGeneration).toBe(2)
  expect(snapshotRefs()).toEqual([manual.id, second.preRestoreSnapshot!.id])
  expect(refs()).toEqual([])
  expect(text()).toBe('')
  await api('DELETE', '/api/notebooks/' + id)
  await api('DELETE', '/api/notebooks/' + id + '?permanent=1')
  expect(snapshotRefs()).toEqual([])
  expect(await runOrphanAssetGc(app, undefined, 0)).toBe(1)
})

it('backfills v4 history once, tolerating corrupt blobs and missing asset IDs', async () => {
  const id = await notebook()
  const sql = app.db.$client
  const asset = await ingestAssetBuffer(app, Buffer.from('file'), 'file', { defaultVisibility: 'private' })
  sql.exec('DROP TABLE token_drop_idempotency; DROP TABLE pending_blob_deletions; ' +
    'ALTER TABLE assets DROP COLUMN last_claimed_at; ALTER TABLE notebooks DROP COLUMN viewport_seq; ' +
    'DROP TABLE snapshot_asset_refs; ALTER TABLE notebooks DROP COLUMN restore_generation; ' +
    'ALTER TABLE notebooks DROP COLUMN canvas_background; ALTER TABLE notebooks DROP COLUMN viewport_json; ' +
    'DELETE FROM schema_migrations WHERE version>=5')
  const insert = sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'manual', 1)")
  insert.run(id, Buffer.from('{'))
  for (const state of [
    { typeName: 'shape', type: 'edgeless-file', props: { assetId: asset!.id } },
    { typeName: 'shape', type: 'edgeless-link', props: { imageAssetId: asset!.id } },
    { meta: { edgelessAssetId: asset!.id } },
    { props: { richText: [{ src: '/api/assets/' + asset!.id + '/content?variant=raw' }] } },
  ]) {
    insert.run(id, Buffer.from(JSON.stringify({ documents: [
      { state }, { state }, { state: { meta: { edgelessAssetId: 'missing' } } },
    ] })))
  }
  migrate(sql)
  migrate(sql)
  expect(sql.prepare('SELECT restore_generation FROM notebooks').pluck().get()).toBe(0)
  expect(sql.prepare('SELECT * FROM snapshot_asset_refs ORDER BY snapshot_id').all())
    .toEqual([2, 3, 4, 5].map(snapshot_id => ({ snapshot_id, asset_id: asset!.id })))
})

it('advances past a newer target clock and discards its tombstone history', async () => {
  const id = await notebook()
  const sql = app.db.$client
  const target = Buffer.from(JSON.stringify({
    ...DEFAULT_INITIAL_SNAPSHOT, documentClock: 50, tombstones: { 'shape:removed': 30 },
  }))
  const row = sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'manual', 1)").run(id, target)
  const result = await restore(id, Number(row.lastInsertRowid))
  expect(result.statusCode).toBe(200)
  const saved = JSON.parse(String(sql.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id)))
  expect(saved.documentClock).toBe(51)
  expect(saved.tombstones).toEqual({})
})

it('rejects cyclic parents, missing parents and dangling bindings, recovering only the valid graph', async () => {
  const id = await notebook()
  const sql = app.db.$client
  const insert = sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'manual', 1)")
  const shape = {
    id: 'shape:a', typeName: 'shape', type: 'group', index: 'a1', parentId: 'page:page',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {}, props: {},
  }
  const child = { ...shape, id: 'shape:b', parentId: shape.id }
  const binding = {
    id: 'binding:a', typeName: 'binding', type: 'arrow', fromId: shape.id, toId: 'shape:missing', meta: {},
    props: { terminal: 'end', normalizedAnchor: { x: 0, y: 0 }, isExact: false, isPrecise: false, snap: 'none' },
  }
  const bytes = (...records: object[]) => Buffer.from(JSON.stringify({
    ...DEFAULT_INITIAL_SNAPSHOT, documentClock: 20,
    documents: [...DEFAULT_INITIAL_SNAPSHOT.documents, ...records.map(state => ({ state, lastChangedClock: 20 }))],
  }))
  const valid = insert.run(id, bytes(child, shape))
  for (const invalid of [
    bytes({ ...shape, parentId: shape.id }), bytes({ ...shape, parentId: child.id }, child),
    bytes(child), bytes({ ...shape, parentId: 'page:missing' }), bytes(shape, binding),
  ]) {
    const row = insert.run(id, invalid)
    const res = await restore(id, Number(row.lastInsertRowid))
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('INVALID_SNAPSHOT')
  }
  sql.prepare('UPDATE notebooks SET doc_state=? WHERE id=?').run(bytes(child), id)
  const url = (await app.listen({ host: loopback, port: 0 })).replace(/^http/, 'ws') + '/ws/notebooks/' + id
  const peer = await connect(url)
  expect(peer.diff[shape.id]).toEqual(['put', shape])
  expect(peer.diff[child.id]).toEqual(['put', child])
  expect((await restore(id, Number(valid.lastInsertRowid))).statusCode).toBe(200)
  expect((await connect(url, peer.serverClock)).serverClock).toBe(21)
})

it('rolls back the safety copy and keeps the room live when restoring fails inside SQLite', async () => {
  const id = await notebook()
  const target = notebookSnapshotSchema.parse((await api('POST', history(id))).json())
  const asset = await ingestAssetBuffer(app, Buffer.from('before'), 'before', { defaultVisibility: 'private' })
  const url = (await app.listen({ host: loopback, port: 0 })).replace(/^http/, 'ws') + '/ws/notebooks/' + id
  const { socket } = await connect(url)
  const shape = {
    id: 'shape:before', typeName: 'shape', type: 'edgeless-markdown', index: 'a1', parentId: 'page:page',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: { edgelessAssetId: asset!.id },
    props: { w: 100, h: 100, title: 'Before', content: 'restore' },
  }
  await exchange(socket, { type: 'push', clientClock: 1, diff: { [shape.id]: ['put', shape] } })
  await api('POST', history(id))
  const rows = await list(id)
  const sql = app.db.$client
  const current = () => sql.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id)
  const before = current()
  sql.exec("CREATE TEMP TRIGGER reject_restore AFTER DELETE ON asset_refs BEGIN SELECT RAISE(ABORT, 'test'); END")
  expect((await restore(id, target.id)).statusCode).toBe(500)
  expect(current()).toEqual(before)
  expect((await api('GET', '/api/notebooks/' + id)).json().restoreGeneration).toBe(0)
  expect(await list(id)).toEqual(rows)
  expect(sql.prepare('SELECT asset_id FROM asset_refs WHERE ref_id=?').pluck().get(id)).toBe(asset!.id)
  expect(sql.prepare('SELECT extracted_text FROM notebooks_fts WHERE notebook_id=?').pluck().get(id)).toBe('Before restore')
  expect((await connect(url)).diff[shape.id]).toEqual(['put', shape])
  expect(socket.readyState).toBe(WebSocket.OPEN)
  sql.exec('DROP TRIGGER reject_restore')
  expect((await restore(id, target.id)).statusCode).toBe(200)
})

it('supports empty notebooks, scopes versions and rejects invalid state or corrupt history without overwriting', async () => {
  const id = await notebook()
  const path = history(id)
  expect((await api('GET', history('missing'))).statusCode).toBe(404)
  expect((await api('POST', history('missing'))).statusCode).toBe(404)
  for (const payload of [{ label: ' ' }, { label: 'x'.repeat(81) }, { reason: 'auto' }]) {
    expect((await api('POST', path, payload)).statusCode).toBe(400)
  }
  const row = notebookSnapshotSchema.parse((await api('POST', path)).json())
  expect(row.reason).toBe('manual')
  expect((await restore(await notebook(), row.id)).statusCode).toBe(404)
  expect((await restore(id, row.id)).json()).toMatchObject({ notebook: { id }, preRestoreSnapshot: null })
  const sql = app.db.$client
  const current = () => sql.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id)
  const original = current()
  for (const invalid of ['{', 'null', '{"documents":[]}', JSON.stringify({
    ...DEFAULT_INITIAL_SNAPSHOT, documents: [...DEFAULT_INITIAL_SNAPSHOT.documents,
      { lastChangedClock: 1, state: { id: 'shape:bad', typeName: 'shape', type: 'edgeless-link', props: {} } }],
  })]) {
    sql.prepare('UPDATE notebook_snapshots SET doc_state=? WHERE id=?').run(Buffer.from(invalid), row.id)
    const res = await restore(id, row.id)
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('INVALID_SNAPSHOT')
    expect(current()).toEqual(original)
    expect(await list(id)).toEqual([row])
  }
  await api('DELETE', '/api/notebooks/' + id)
  for (const res of [await api('POST', path), await restore(id, row.id)]) {
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('INVALID_STATE')
  }
  expect((await api('GET', path)).json()).toEqual([row])
})

it('retains the latest 30 automatic and 30 user checkpoints independently including safety copies', async () => {
  const id = await notebook()
  for (let n = 0; n < 32; n++) {
    await api('POST', history(id), { label: String(n) })
    persistRoom(app.db, id, DEFAULT_INITIAL_SNAPSHOT, 0)
  }
  const rows = await list(id)
  expect(rows).toHaveLength(60)
  expect(rows.map(row => row.id)).toEqual(Array.from({ length: 60 }, (_, i) => 64 - i))
  expect((await restore(id, rows.at(-1)!.id)).statusCode).toBe(200)
  const after = await list(id)
  expect(after[0]?.reason).toBe('pre-restore')
  expect(after.filter(row => row.reason === 'auto')).toEqual(rows.filter(row => row.reason === 'auto'))
  expect(after).toHaveLength(60)
})

it('requires a session and same-origin mutations on history and unfurl routes', async () => {
  for (const url of [history('id'), history('id') + '/1/restore', '/api/unfurl']) {
    expect((await app.inject({ method: 'POST', url, headers: { host } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url, headers: { ...headers, origin: 'https://foreign.test' } })).statusCode).toBe(403)
  }
  expect((await app.inject({ url: history('id'), headers: { host } })).statusCode).toBe(401)
})

it('blocks non-public networks, including both forms of mapped addresses, before any connection', async () => {
  for (const ip of [
    '0.0.0.0', '127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.5.5', '192.168.1.1', '100.64.0.1',
    '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1',
    '240.0.0.1', '::', '::1', 'fc00::1', 'fe80::1', 'ff00::1', '2001:db8::1', '64:ff9b::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1',
  ]) {
    expect(isBlockedIp(ip), ip).toBe(true)
    const res = await unfurl('http://' + (ip.includes(':') ? '[' + ip + ']' : ip))
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('SSRF_BLOCKED')
  }
  expect(lookups).toEqual([])
  expect((await unfurl('http://private.test')).json().error.code).toBe('SSRF_BLOCKED')
  expect((await unfurl('http://0x7f000001')).json().error.code).toBe('SSRF_BLOCKED')
  expect(lookups).toEqual(['private.test'])
})

it('blocks site-local, discard-only and IETF protocol assignment IPv6 ranges', async () => {
  for (const ip of ['fec0::1', 'feff::1', '100::abcd', '2001::1', '2001:2::1', '2001:1ff::1']) {
    expect(isBlockedIp(ip), ip).toBe(true)
    expect((await unfurl('https://[' + ip + ']')).json().error.code).toBe('SSRF_BLOCKED')
  }
  expect(isBlockedIp('2001:4860:4860::8888')).toBe(false)
})

it('rejects credentials, protocols and invalid ports and limits requests per session', async () => {
  const invalid = ['file:///etc/passwd', 'http://user:pass@site.test', 'http://site.test:65536', 'http://site.test:0']
  for (let i = 0; i < 30; i++) {
    const res = await unfurl(invalid[i % invalid.length]!)
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('INVALID_URL')
  }
  expect((await unfurl(origin)).statusCode).toBe(429)
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password } })
  headers.cookie = String(login.headers['set-cookie']).split(';')[0]!
  expect((await unfurl(invalid[0]!)).statusCode).toBe(400)
})

async function serve(handler: RequestListener) {
  mock = createServer(handler)
  mock.listen(0, loopback)
  await once(mock, 'listening')
  const address = mock.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP')
  return 'http://' + mockHost + ':' + address.port
}

it('propagates client cancellation while DNS is still pending', async () => {
  const client = new AbortController()
  let lookupSignal: AbortSignal | undefined
  const pending = guardedFetch(new URL(origin), 'html', {
    dnsLookup: (_name, { signal }) => {
      lookupSignal = signal
      return new Promise(() => {})
    },
  }, client.signal)
  client.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(lookupSignal?.aborted).toBe(true)
})

it('limits concurrent previews and cancels stalled upstream requests when callers disconnect', async () => {
  const base = await serve((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.write('<title>Waiting</title>')
  })
  const endpoint = await app.listen({ host: loopback, port: 0 }) + '/api/unfurl'
  const start = async () => {
    const upstream = once(mock!, 'request', { signal: AbortSignal.timeout(2000) })
    const req = request(endpoint, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' } })
    req.on('error', () => {})
    req.end(JSON.stringify({ url: base }))
    const [, res] = await upstream
    return { req, res }
  }
  const first = await start()
  const second = await start()
  const busy = await unfurl(base)
  expect(busy.statusCode).toBe(503)
  expect(busy.headers['retry-after']).toBe('3')
  expect(busy.json().error.code).toBe('SERVER_BUSY')
  const closed = once(first.res, 'close', { signal: AbortSignal.timeout(1500) })
  first.req.destroy()
  await closed
  expect((await unfurl('http://missing.test')).json().status).toBe('fallback')
  second.req.destroy()
})

it('decodes GBK and GB18030 metadata, prefers HTTP charset and falls back to UTF-8', async () => {
  const base = await serve((req, res) => {
    const charset = req.url === '/header' ? '; charset="GBK"' : req.url === '/unknown' ? '; charset=bad-label' : ''
    res.writeHead(200, { 'Content-Type': 'text/html' + charset })
    if (req.url === '/unknown') return res.end('<title>中文</title>')
    res.write('<meta charset="' + (charset ? 'utf-8' : 'gb18030') + '"><title>')
    res.write(Buffer.from('d6d0cec4', 'hex'))
    res.end('</title><link rel=icon href="http://127.0.0.1/private">')
  })
  for (const path of ['/header', '/meta', '/unknown']) {
    expect((await unfurl(base + path)).json()).toMatchObject({ title: '中文', faviconUrl: '' })
  }
})

it('bounds metadata scanning by head size and tag count', () => {
  const url = new URL(origin)
  const late = '<title>Too late</title>'
  for (const prefix of ['<meta>'.repeat(200), ' '.repeat(256 * 1024), '<div>'.repeat(420000)]) {
    expect(parseMetadata(prefix + late, url).title).toBe(host)
  }
})

it('revalidates redirect targets and limits recursive redirects', async () => {
  const base = await serve((req, res) => {
    const location = req.url === '/loop' ? '/loop' : req.url === '/dns' ? 'http://private.test' :
      req.url === '/auth' ? 'https://user:pass@site.test/' : 'http://' + loopback + '/'
    res.writeHead(302, { location }).end()
  })
  for (const path of ['/literal', '/dns', '/auth']) {
    const res = await unfurl(base + path)
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe(path === '/auth' ? 'INVALID_URL' : 'SSRF_BLOCKED')
  }
  lookups = []
  expect((await unfurl(base + '/loop')).json().status).toBe('fallback')
  expect(lookups).toEqual(Array(4).fill(mockHost))
})

it('pins DNS, retains Host and resolves decoded OG metadata and private covers against the final URL', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()
  const hosts: (string | undefined)[] = []
  const base = await serve((req, res) => {
    hosts.push(req.headers.host)
    if (req.url === '/') return res.writeHead(302, { location: '/posts/story' }).end()
    if (req.url === '/posts/image') return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png)
    res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' }).end(
      '<head><!-- <meta property="og:title" content="fake"> --><title>Original</title>' +
      '<script>"<meta property=og:title content=bad>"</script><meta name=twitter:title content=second>' +
      '<meta content="A &amp; B &#x21;" property="og:title"><meta property="og:description" content="&lt;ok&gt; &#39;&quot;">' +
      '<meta property=og:site_name content="Site"><meta property=og:image content="image">' +
      '<link href="/icon" rel="shortcut icon"></head>')
  })
  const result = await unfurl(base)
  expect(result.statusCode).toBe(200)
  const data = unfurlResponseSchema.parse(result.json())
  expect(data).toEqual({
    status: 'ready', title: 'A & B !', description: '<ok> \'"', siteName: 'Site', url: base + '/posts/story',
    faviconUrl: '', imageAssetId: expect.any(String),
  })
  expect(app.db.$client.prepare('SELECT mime, visibility FROM assets WHERE id=?').get(data.imageAssetId))
    .toEqual({ mime: 'image/png', visibility: 'private' })
  expect(lookups).toEqual(Array(3).fill(mockHost))
  expect(hosts).toEqual(Array(3).fill(new URL(base).host))
})

it('uses Twitter and HTML fallbacks, bounds text and ignores invalid schemes and body metadata', () => {
  const url = new URL(origin)
  expect(parseMetadata('<title>   A &amp; B </title><meta name=description content=Hello>' +
    '<link rel=icon href="data:,bad"><meta property=og:image content="javascript:bad"></head>' +
    '<meta property=og:title content=ignored>', url)).toMatchObject({ title: 'A & B', description: 'Hello', image: '', faviconUrl: '' })
  const long = 'x'.repeat(600)
  const data = parseMetadata('<title>Fallback</title><meta name=twitter:title content=' + long +
    '><meta name=twitter:description content=' + long + '><meta property=og:site_name content=' + long +
    '><meta name=twitter:image content=/cover>', url)
  expect([data.title.length, data.description.length, data.siteName.length]).toEqual([200, 500, 100])
  expect(data.image).toBe(origin + '/cover')
})

it('keeps metadata when a cover is blocked, invalid or oversized without storing attachments', async () => {
  const base = await serve((req, res) => {
    if (req.url === '/bad') return res.end('not an image')
    if (req.url === '/big') return res.end(Buffer.alloc(5 * 1024 * 1024 + 1))
    const image = req.url === '/private' ? 'http://' + loopback + '/' : req.url!.slice(1)
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Ready</title><meta property=og:image content="' + image + '">')
  })
  for (const path of ['/private', '//bad', '//big']) {
    expect((await unfurl(base + path)).json()).toMatchObject({ status: 'ready', title: 'Ready', imageAssetId: null })
  }
  expect(app.db.$client.prepare('SELECT id FROM assets').all()).toHaveLength(0)
})

it('falls back on failed DNS, 502, non-HTML, streamed HTML over 2 MiB and a stalled stream', async () => {
  const base = await serve((req, res) => {
    if (req.url === '/error') return res.writeHead(502).end()
    if (req.url === '/other') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('text')
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.write('<head><title>Ignore</title>')
    if (req.url === '/large') res.end(Buffer.alloc(2 * 1024 * 1024))
  })
  for (const url of ['http://missing.test', base + '/error', base + '/other', base + '/large', base + '/stall']) {
    const result = await unfurl(url)
    const { hostname } = new URL(url)
    expect(result.statusCode).toBe(200)
    expect(result.json()).toEqual({
      status: 'fallback', url, title: hostname, description: '', siteName: hostname, imageAssetId: null, faviconUrl: '',
    })
  }
}, 12_000)
