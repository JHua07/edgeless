import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createTLSchema, toRichText } from '@tldraw/tlschema'
import {
  assetSchema, assetUploadResponseSchema, folderListSchema, folderSchema,
  notebookListSchema, notebookSchema,
} from '@edgeless/shared'
import sharp from 'sharp'
import WebSocket from 'ws'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { buildApp, type AppOptions } from '../src/app.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { assets } from '../src/db/schema.js'

const host = 'app.test'
const origin = 'https://' + host
const imageHost = 'images.test'
const password = randomUUID()
let hash: string
let dir: string
let app: Awaited<ReturnType<typeof buildApp>>
let headers: { host: string, cookie: string, origin: string }

beforeAll(async () => { hash = await hashPassword(password) })
async function start(options: AppOptions = {}) {
  app = await buildApp({
    adminPasswordHash: hash,
    env: {
      NODE_ENV: 'test', DATA_DIR: dir, WEB_DIST_DIR: join(dir, 'missing'), APP_SECRET: password,
      APP_DOMAIN: host, IMG_DOMAIN: imageHost, MAX_FILE_SIZE_BYTES: 20 * 1024 * 1024,
    },
    ...options,
  })
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edgeless-m1-'))
  await start()
  const login = await app.inject({
    method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password },
  })
  expect(login.statusCode).toBe(200)
  headers = { host, origin, cookie: String(login.headers['set-cookie']).split(';')[0]! }
})
afterEach(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'HEAD', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers })

async function createNotebook(payload = {}) {
  const response = await api('POST', '/api/notebooks', payload)
  expect(response.statusCode, response.body).toBe(201)
  expect(response.json()).not.toHaveProperty('docState')
  return notebookSchema.parse(response.json())
}

function upload(data: Buffer, name = 'file') {
  const boundary = randomUUID()
  const prefix = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + name +
    '"; filename="misleading.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'
  return app.inject({
    method: 'POST', url: '/api/assets',
    headers: { ...headers, 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: Buffer.concat([Buffer.from(prefix), data, Buffer.from('\r\n--' + boundary + '--\r\n')]),
  })
}

async function asset(data: Buffer) {
  const response = await upload(data)
  expect(response.statusCode, response.body).toBe(201)
  const result = assetUploadResponseSchema.parse(response.json())
  expect(result).toMatchObject({
    size: data.length, visibility: 'private', publicSlug: null, deduplicated: false,
    sha256: createHash('sha256').update(data).digest('hex'),
  })
  return result
}

it('requires authentication, restricts hosts and checks origins before mutations', async () => {
  for (const url of ['/api/folders', '/api/notebooks', '/api/assets/abc', '/api/assets/abc/content']) {
    expect((await app.inject({ url, headers: { host } })).statusCode).toBe(401)
    expect((await app.inject({ url, headers: { ...headers, host: imageHost } })).statusCode).toBe(404)
  }
  for (const method of ['POST', 'DELETE', 'PATCH'] as const) {
    const url = method === 'POST' ? '/api/assets' : '/api/notebooks/abc'
    const res = await app.inject({ method, url, headers: { ...headers, origin: 'https://other.test' } })
    expect(res.statusCode).toBe(403)
  }
})

it('orders folders, edits them and unlinks their notebooks without deleting them', async () => {
  const first = await api('POST', '/api/folders', { name: 'First' })
  expect(first.statusCode).toBe(201)
  const a = folderSchema.parse(first.json())
  const b = folderSchema.parse((await api('POST', '/api/folders', { name: 'B', sortOrder: 1 })).json())
  const path = '/api/folders/' + a.id
  const row = (await api('PATCH', path, { name: 'A', sortOrder: 2 })).json()
  expect(row).toMatchObject({ id: a.id, name: 'A', sortOrder: 2 })
  expect(folderListSchema.parse((await api('GET', '/api/folders')).json())).toEqual([b, row])
  const book = await createNotebook({ folderId: a.id })
  expect((await api('DELETE', path)).statusCode).toBe(204)
  expect((await api('GET', '/api/notebooks/' + book.id)).json().folderId).toBeNull()
  expect((await api('DELETE', path)).statusCode).toBe(404)
  expect((await api('POST', '/api/notebooks', { folderId: a.id })).statusCode).toBe(400)
})

it('bounds notebook and folder metadata and deduplicates trimmed tags', async () => {
  expect((await api('POST', '/api/folders', { name: 'x'.repeat(101) })).statusCode).toBe(400)
  for (const invalid of [{ title: 'x'.repeat(201) }, { tags: ['x'.repeat(51)] }, { tags: Array(21).fill('x') }]) {
    expect((await api('POST', '/api/notebooks', invalid)).statusCode).toBe(400)
  }
  const book = await createNotebook({ tags: ['a', ' a ', 'b'] })
  expect(book.tags).toEqual(['a', 'b'])
  expect((await api('PATCH', '/api/notebooks/' + book.id, { tags: ['c', 'c'] })).json().tags).toEqual(['c'])
})

it('filters by exact tag, folder and view, restores and permanently removes related data', async () => {
  const folderId = (await api('POST', '/api/folders', { name: 'A' })).json().id
  const thumb = await asset(Buffer.from('thumbnail'))
  const a = await createNotebook()
  expect(a.title).toBe('未命名笔记本')
  const b = await createNotebook({ title: 'B', tags: ['abc'] })
  const path = '/api/notebooks/' + a.id
  const sql = app.db.$client
  const fts = () => sql.prepare('SELECT title FROM notebooks_fts WHERE notebook_id = ?').pluck().all(a.id)
  expect(fts()).toEqual([a.title])
  for (const bad of [{ folderId: 'missing' }, { thumbAssetId: 'missing' }, { title: ' ' }]) {
    expect((await api('PATCH', path, bad)).statusCode).toBe(400)
  }
  const changes = { title: 'A', pinned: true, folderId, tags: ['ab', '书'], thumbAssetId: thumb.id }
  expect((await api('PATCH', path, changes)).json()).toMatchObject(changes)
  expect(fts()).toEqual(['A'])
  const list = async (query = '') => notebookListSchema.parse(
    (await api('GET', '/api/notebooks' + query)).json()
  ).map(row => row.id)
  expect(await list()).toEqual([a.id, b.id])
  for (const query of ['?view=pinned', '?tag=ab', '?folderId=' + folderId, '?tag=书&view=pinned']) {
    expect(await list(query)).toEqual([a.id])
  }
  expect(await list('?tag=abc&folderId=' + folderId)).toEqual([])
  expect((await api('DELETE', path)).statusCode).toBe(204)
  expect(await list('?view=all')).toEqual([b.id])
  expect(await list('?view=pinned')).toEqual([])
  expect(await list('?view=trash')).toEqual([a.id])
  const patch = await api('PATCH', path, { title: 'Lost' })
  expect(patch.statusCode).toBe(409)
  expect(patch.json().error).toEqual({ code: 'INVALID_STATE', message: 'Cannot edit a trashed notebook' })
  expect((await api('DELETE', path)).statusCode).toBe(409)
  expect((await api('POST', path + '/restore')).json()).toMatchObject({ ...changes, deletedAt: null })
  expect(await list('?view=pinned')).toEqual([a.id])
  sql.prepare("INSERT INTO asset_refs VALUES (?, 'notebook', ?), (?, 'drop', ?)").run(thumb.id, a.id, thumb.id, a.id)
  sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'auto', ?)").run(a.id, Buffer.from('{}'), Date.now())
  expect((await api('POST', path + '/restore')).statusCode).toBe(409)
  const stale = await api('DELETE', path + '?permanent=1')
  expect(stale.statusCode).toBe(409)
  expect(stale.json().error.code).toBe('INVALID_STATE')
  expect(fts()).toEqual(['A'])
  expect(sql.prepare('SELECT ref_type FROM asset_refs').all()).toHaveLength(2)
  expect(sql.prepare('SELECT id FROM notebook_snapshots').all()).toHaveLength(1)
  expect((await api('DELETE', path)).statusCode).toBe(204)
  expect((await api('DELETE', path + '?permanent=1')).statusCode).toBe(204)
  expect((await api('GET', path)).statusCode).toBe(404)
  expect((await api('DELETE', path + '?permanent=1')).statusCode).toBe(404)
  expect((await api('DELETE', path)).statusCode).toBe(404)
  expect((await api('PATCH', path, { title: 'Lost' })).statusCode).toBe(404)
  expect((await api('POST', path + '/restore')).statusCode).toBe(404)
  expect(fts()).toEqual([])
  expect(sql.prepare('SELECT ref_type FROM asset_refs').pluck().all()).toEqual(['drop'])
  expect(sql.prepare('SELECT id FROM notebook_snapshots').all()).toEqual([])
})

it.each(['jpeg', 'png'] as const)('orients %s and strips EXIF from both private WebP variants', async format => {
  const bytes = await sharp({ create: { width: 1800, height: 900, channels: 3, background: 'red' } })
    .withMetadata({ orientation: 6 }).toFormat(format).toBuffer()
  expect((await sharp(bytes).metadata()).exif).toBeDefined()
  const row = await asset(bytes)
  expect(row).toMatchObject({ mime: 'image/' + format, width: 900, height: 1800 })
  const path = '/api/assets/' + row.id + '/content'
  expect((await api('GET', path + '?variant=raw')).rawPayload.equals(bytes)).toBe(true)
  for (const [url, height] of [[path, 1600], [path + '?variant=thumb', 320]] as const) {
    const res = await api('GET', url)
    expect(res.headers).toMatchObject({
      'content-type': 'image/webp', 'cache-control': 'private, no-cache',
    })
    const meta = await sharp(res.rawPayload).metadata()
    expect(meta).toMatchObject({ format: 'webp', width: height / 2, height })
    expect(meta.exif).toBeUndefined()
    const head = await api('HEAD', url)
    expect(head.body).toBe('')
    expect(head.headers.etag).toBe(res.headers.etag)
    expect(Number(head.headers['content-length'])).toBe(res.rawPayload.length)
    const conditional = { ...headers, 'if-none-match': String(head.headers.etag) }
    expect((await app.inject({ url, headers: conditional })).statusCode).toBe(304)
    expect((await app.inject({ url, headers: { ...conditional, cookie: '' } })).statusCode).toBe(401)
  }
})

it('preserves animated GIF bytes and makes a static WebP thumbnail', async () => {
  const data = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
  }).gif({ delay: [100, 100] }).toBuffer()
  expect((await sharp(data).metadata()).pages).toBe(2)
  const row = await asset(data)
  expect(row).toMatchObject({ mime: 'image/gif', previewKey: null, width: 1, height: 1 })
  const url = '/api/assets/' + row.id + '/content'
  expect((await api('GET', url)).rawPayload).toEqual(data)
  const meta = await sharp((await api('GET', url + '?variant=thumb')).rawPayload).metadata()
  expect(meta.format).toBe('webp')
  expect(meta.pages ?? 1).toBe(1)
})

it('sniffs SVG, text and binary attachments independently of client headers', async () => {
  for (const [mime, bytes] of [
    ['image/svg+xml', Buffer.from('<?xml version="1.0"?>\n<!-- ok --><svg><script/></svg>')],
    ['text/plain', Buffer.from('你好')], ['application/octet-stream', Buffer.from([0, 255, 2])],
    ['application/pdf', Buffer.from('%PDF-1.5\n')],
  ] as const) {
    const row = await asset(bytes)
    expect(row).toMatchObject({ mime, width: null, height: null, previewKey: null, thumbKey: null })
    const res = await api('GET', '/api/assets/' + row.id + '/content')
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff', 'content-disposition': 'attachment',
      'content-security-policy': "default-src 'none'; sandbox",
    })
    expect(res.rawPayload).toEqual(bytes)
  }
})

it('deduplicates concurrent and repeated uploads and exposes hash lookups', async () => {
  const data = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'blue' } }).png().toBuffer()
  const put = vi.spyOn(app.storage, 'put')
  const results = await Promise.all([upload(data), upload(data)])
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 201])
  const row = assetSchema.parse(results[0]!.json())
  const lookup = '/api/assets/hash/' + row.sha256
  expect((await api('HEAD', lookup)).headers['x-asset-id']).toBe(row.id)
  expect((await api('GET', lookup)).json()).toEqual(row)
  expect((await api('GET', '/api/assets/' + row.id)).json()).toEqual(row)
  expect((await api('HEAD', '/api/assets/hash/' + 'a'.repeat(64))).statusCode).toBe(404)
  expect((await api('GET', '/api/assets/hash/not-a-hash')).statusCode).toBe(400)
  const duplicate = await upload(data)
  expect(duplicate.statusCode).toBe(200)
  expect(duplicate.json()).toEqual({ ...row, deduplicated: true })
  expect(put).toHaveBeenCalledTimes(3)
})

it('cleans up the losing writer when a concurrent insert wins the hash constraint', async () => {
  const bytes = Buffer.from('race')
  const winner = {
    id: randomUUID(), originalName: 'winner', sha256: createHash('sha256').update(bytes).digest('hex'),
    mime: 'text/plain', size: bytes.length, storageKey: 'winner', createdAt: Date.now(),
  }
  const put = app.storage.put.bind(app.storage)
  vi.spyOn(app.storage, 'put').mockImplementationOnce(async (key, data) => {
    await put(key, data)
    app.db.insert(assets).values(winner).run()
  })
  const response = await upload(bytes)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ ...winner, deduplicated: true })
  expect(await app.storage.getUsageBytes()).toBe(0)
})

it('rejects corrupt and oversized raster images without storing them', async () => {
  const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).jpeg().toBuffer()
  // Change only the JPEG frame dimensions to test the limit without allocating 49 MP.
  const giant = Buffer.from(jpeg)
  const frame = giant.indexOf(Buffer.from([0xff, 0xc0]))
  expect(frame).toBeGreaterThan(0)
  giant.writeUInt16BE(7000, frame + 5)
  giant.writeUInt16BE(7000, frame + 7)
  expect(await sharp(giant).metadata()).toMatchObject({ width: 7000, height: 7000 })
  for (const bytes of [jpeg.subarray(0, 12), giant]) {
    const response = await upload(bytes)
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('INVALID_IMAGE')
  }
  expect(await app.storage.getUsageBytes()).toBe(0)
})

it('rejects a wrong field and files over 20 MiB before writing to disk', async () => {
  expect((await upload(Buffer.from('abc'), 'other')).statusCode).toBe(400)
  const res = await upload(Buffer.alloc(20 * 1024 * 1024 + 1))
  expect(res.statusCode).toBe(413)
  expect(res.json().error.code).toBe('PAYLOAD_TOO_LARGE')
  expect(await app.storage.getUsageBytes()).toBe(0)
  const atLimit = await asset(Buffer.alloc(app.env.MAX_FILE_SIZE_BYTES))
  expect(atLimit.size).toBe(20 * 1024 * 1024)
})

it('rolls back partial writes and lets a failed upload be retried', async () => {
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer()
  const original = app.storage.put.bind(app.storage)
  vi.spyOn(app.storage, 'put').mockImplementationOnce(original).mockRejectedValueOnce(new Error('I/O failed'))
  expect((await upload(bytes)).statusCode).toBe(500)
  expect(await app.storage.getUsageBytes()).toBe(0)
  expect(app.db.$client.prepare('SELECT id FROM assets').all()).toEqual([])
  expect((await asset(bytes)).mime).toBe('image/png')
})

async function listen(id: string) {
  const { address } = await lookup('localhost', { family: 4 })
  const base = await app.listen({ host: address, port: 0 })
  return base.replace(/^http/, 'ws') + '/ws/notebooks/' + id
}

async function connect(url: string, extra: Partial<typeof headers> = {}) {
  const socket = new WebSocket(url, { headers: { ...headers, ...extra } })
  await once(socket, 'open')
  return socket
}

async function receive(socket: WebSocket) {
  const [message] = await once(socket, 'message', { signal: AbortSignal.timeout(2500) })
  return JSON.parse(message.toString())
}

async function handshake(socket: WebSocket) {
  const response = receive(socket)
  const connectRequestId = randomUUID()
  socket.send(JSON.stringify({
    type: 'connect', connectRequestId, lastServerClock: -1,
    protocolVersion: 8, schema: createTLSchema().serialize(),
  }))
  const msg = await response
  expect(msg).toMatchObject({ type: 'connect', connectRequestId, isReadonly: false })
  return msg.diff
}

function textShape(text: string, meta: Record<string, string> = {}) {
  return {
    id: 'shape:sample', typeName: 'shape', type: 'text', index: 'a1', parentId: 'page:page',
    x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta,
    props: {
      color: 'black', size: 'm', font: 'draw', textAlign: 'start', w: 200,
      richText: toRichText(text), scale: 1, autoSize: true,
    },
  }
}

async function push(socket: WebSocket, shape: ReturnType<typeof textShape>, replacing = false) {
  const clientClock = 1
  const result = receive(socket)
  socket.send(JSON.stringify({ type: 'push', clientClock, diff: { [shape.id]: ['put', shape] } }))
  const msg = await result
  // Replacing an existing record with a put produces a canonical patch for the sender.
  const action = replacing ? { rebaseWithDiff: { [shape.id]: ['patch', expect.any(Object)] } } : 'commit'
  expect(msg.data ?? [msg]).toContainEqual(expect.objectContaining({ type: 'push_result', action, clientClock }))
}

async function disconnect(socket: WebSocket) {
  const closed = once(socket, 'close')
  socket.close()
  await closed
}

it('rejects unauthorized, foreign, isolated, missing and deleted WS upgrades before switching protocols', async () => {
  const { id } = await createNotebook()
  const url = await listen(id)
  await expect(connect(url, { cookie: '' })).rejects.toThrow('401')
  await expect(connect(url, { origin: 'https://other.test' })).rejects.toThrow('403')
  await expect(connect(url, { host: imageHost })).rejects.toThrow('404')
  await expect(connect(url + '-absent')).rejects.toThrow('404')
  await api('DELETE', '/api/notebooks/' + id)
  await expect(connect(url)).rejects.toThrow('404')
})

it('syncs two clients, saves on last disconnect, rehydrates after restart and reconciles references', async () => {
  const { id } = await createNotebook({ title: 'Canvas' })
  const a = await asset(Buffer.from('A'))
  const b = await asset(Buffer.from('B'))
  const thumb = await asset(Buffer.from('thumb'))
  await api('PATCH', '/api/notebooks/' + id, { thumbAssetId: thumb.id })
  const url = await listen(id)
  const first = await connect(url + '?sessionId=first&storeId=one')
  const second = await connect(url + '?sessionId=second')
  await handshake(first)
  await handshake(second)
  const shape = textShape('Hello\nWorld', {
    edgelessAssetId: a.id, url: '/api/assets/' + b.id + '/content?variant=thumb',
    stale: '/api/assets/missing/content',
  })
  shape.props.richText.content[0] = {
    type: 'paragraph', content: [{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo', marks: [{ type: 'bold' }] }],
  }
  const received = receive(second)
  await push(first, shape)
  const patch = await received
  expect(patch.data ?? [patch]).toContainEqual(expect.objectContaining({
    type: 'patch', diff: { [shape.id]: ['put', shape] },
  }))
  const refs = () => app.db.$client.prepare("SELECT asset_id FROM asset_refs WHERE ref_type='notebook' AND ref_id=?")
    .pluck().all(id).sort()
  const index = () => app.db.$client.prepare('SELECT title, extracted_text FROM notebooks_fts WHERE notebook_id=?').get(id)
  const snapshots = () => app.db.$client.prepare('SELECT reason, doc_state FROM notebook_snapshots WHERE notebook_id=?').all(id)
  await disconnect(first)
  expect(refs()).toEqual([])
  await disconnect(second)
  await vi.waitFor(() => expect(refs()).toEqual([a.id, b.id, thumb.id].sort()))
  const saved = app.db.$client.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id) as Buffer
  expect(JSON.parse(saved.toString()).documents).toContainEqual(expect.objectContaining({ state: shape }))
  expect(snapshots()).toEqual([{ reason: 'auto', doc_state: saved }])
  expect(index()).toEqual({ title: 'Canvas', extracted_text: 'Hello World' })
  await api('PATCH', '/api/notebooks/' + id, { title: 'Renamed' })
  expect(index()).toEqual({ title: 'Renamed', extracted_text: 'Hello World' })
  await app.close()
  await start({ persistDelayMs: 20 })
  const third = await connect(await listen(id))
  const diff = await handshake(third)
  expect(diff[shape.id]).toEqual(['put', shape])
  await push(third, textShape('Edited'), true)
  await vi.waitFor(() => expect(refs()).toEqual([thumb.id]))
  expect(index()).toEqual({ title: 'Renamed', extracted_text: 'Edited' })
  expect(snapshots()).toHaveLength(1)
  await disconnect(third)
})

it.each(['logout', 'revoke'] as const)('closes every socket of the affected DB session on %s', async action => {
  const { id } = await createNotebook()
  const other = await createNotebook()
  const url = await listen(id)
  const login = await api('POST', '/api/auth/login', { password })
  const cookie = String(login.headers['set-cookie']).split(';')[0]!
  const session = (await api('GET', '/api/auth/me')).json()
  const socket = await connect(url + '?sessionId=client')
  const second = await connect(url.replace(id, other.id) + '?sessionId=client')
  await handshake(socket)
  await handshake(second)
  const shape = textShape('Before revocation')
  await push(socket, shape)
  const closed = [socket, second].map(ws => once(ws, 'close', { signal: AbortSignal.timeout(2000) }))
  const response = action === 'logout' ? await api('POST', '/api/auth/logout') : await app.inject({
    method: 'DELETE', url: '/api/auth/sessions/' + session.id, headers: { ...headers, cookie },
  })
  expect(response.statusCode).toBe(204)
  // Try an in-flight write before the client has processed the server close frame.
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'push', clientClock: 2, diff: { [shape.id]: ['put', textShape('Late')] } }))
  }
  for (const [code, reason] of await Promise.all(closed)) {
    expect([code, reason.toString()]).toEqual([4001, 'session_revoked'])
  }
  await expect(connect(url)).rejects.toThrow('401')
  const valid = await connect(url, { cookie })
  expect((await handshake(valid))[shape.id]).toEqual(['put', shape])
  await disconnect(valid)
})

it('disconnects a live session at expiry without waiting for another HTTP request', async () => {
  const { id } = await createNotebook()
  const url = await listen(id)
  app.db.$client.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() + 500)
  const socket = await connect(url)
  await handshake(socket)
  const [code, reason] = await once(socket, 'close', { signal: AbortSignal.timeout(2000) })
  expect([code, reason.toString()]).toEqual([4001, 'session_revoked'])
})

it('persists during continuous edits even when the trailing debounce never elapses', async () => {
  const { id } = await createNotebook()
  await app.close()
  await start({ persistDelayMs: 1500, maxPersistIntervalMs: 200 })
  const socket = await connect(await listen(id))
  await handshake(socket)
  const saved = app.db.$client.prepare('SELECT doc_state FROM notebooks WHERE id = ?').pluck()
  const startTime = Date.now()
  let count = 0
  do {
    await push(socket, textShape('Edit ' + count), count > 0)
    count++
    await delay(25)
  } while (!saved.get(id) && Date.now() - startTime < 800)
  expect(count).toBeGreaterThan(1)
  expect(saved.get(id)?.toString()).toContain('Edit ')
  await disconnect(socket)
})

it('keeps the persistence retry deadline independent of new edits', async () => {
  const { id } = await createNotebook()
  await app.close()
  await start({ persistDelayMs: 50, maxPersistIntervalMs: 150 })
  const socket = await connect(await listen(id))
  await handshake(socket)
  const sql = app.db.$client
  const attempts: number[] = []
  sql.function('attempt', () => attempts.push(Date.now()))
  sql.exec('CREATE TRIGGER fail_first BEFORE UPDATE OF doc_state ON notebooks WHEN attempt() = 1 ' +
    "BEGIN SELECT RAISE(ABORT, 'disk full'); END")
  await push(socket, textShape('First'))
  await vi.waitFor(() => expect(attempts).toHaveLength(1))
  for (let i = 0; i < 20 && attempts.length === 1; i++) {
    await push(socket, textShape('More ' + i), true)
    await delay(75)
  }
  expect(attempts.length).toBeGreaterThanOrEqual(2)
  expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(950)
  expect(sql.prepare('SELECT doc_state FROM notebooks').pluck().get()?.toString()).toContain('More ')
  await disconnect(socket)
})

it('rolls back trashing on persistence failure and preserves acknowledged edits after restore', async () => {
  const { id } = await createNotebook()
  const url = await listen(id)
  const socket = await connect(url)
  await handshake(socket)
  await push(socket, textShape('First edit'))
  const path = '/api/notebooks/' + id
  app.db.$client.exec("CREATE TRIGGER reject_save BEFORE UPDATE OF doc_state ON notebooks BEGIN SELECT RAISE(ABORT, 'full'); END")
  expect((await api('DELETE', path)).statusCode).toBe(500)
  expect((await api('GET', path)).json().deletedAt).toBeNull()
  app.db.$client.exec('DROP TRIGGER reject_save')
  const shape = textShape('Preserve this edit')
  await push(socket, shape, true)
  const closed = once(socket, 'close')
  expect((await api('DELETE', path)).statusCode).toBe(204)
  expect((await api('POST', path + '/restore')).statusCode).toBe(200)
  await closed
  const next = await connect(url)
  expect((await handshake(next))[shape.id]).toEqual(['put', shape])
  expect(app.db.$client.prepare('SELECT doc_state FROM notebooks').pluck().get()?.toString()).toContain('Preserve this edit')
  await disconnect(next)
})

it.each(['{broken', 'null', '{"documents":[{}]}'])('refuses writable sync without usable history for %s', async data => {
  const { id } = await createNotebook()
  const sql = app.db.$client
  const original = Buffer.from(data)
  sql.prepare('UPDATE notebooks SET doc_state = ?').run(original)
  sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'auto', ?)").run(id, Buffer.from('{}'), 1)
  const socket = await connect(await listen(id))
  const [code, reason] = await once(socket, 'close', { signal: AbortSignal.timeout(2000) })
  expect([code, reason.toString()]).toEqual([1011, 'corrupt_snapshot'])
  expect(sql.prepare('SELECT doc_state FROM notebooks').pluck().get()).toEqual(original)
})

it('recovers the newest valid snapshot, flushes on shutdown and retains only 30 history entries', async () => {
  const { id } = await createNotebook()
  const sql = app.db.$client
  const url = await listen(id)
  const first = await connect(url)
  await handshake(first)
  const previous = textShape('Newest')
  await push(first, previous)
  await disconnect(first)
  const read = sql.prepare('SELECT doc_state FROM notebooks').pluck()
  await vi.waitFor(() => expect(read.get()).toBeTruthy())
  const valid = read.get() as Buffer
  sql.exec('DELETE FROM notebook_snapshots')
  sql.prepare('UPDATE notebooks SET doc_state = ?').run(Buffer.from('{broken'))
  const seed = sql.prepare("INSERT INTO notebook_snapshots VALUES (NULL, ?, ?, 'auto', ?)")
  for (let i = 0; i < 28; i++) seed.run(id, Buffer.from(valid.toString().replace('Newest', 'Older')), i)
  seed.run(id, valid, 28)
  seed.run(id, Buffer.from('{"documents":[{}]}'), 29)
  const socket = await connect(url)
  expect((await handshake(socket))[previous.id]).toEqual(['put', previous])
  const shape = textShape('Shutdown')
  await push(socket, shape, true)
  await app.close()
  await start({ snapshotIntervalMs: 0 })
  const rows = app.db.$client.prepare('SELECT created_at FROM notebook_snapshots ORDER BY created_at').pluck().all()
  expect(rows).toHaveLength(30)
  expect(rows[0]).toBe(1)
  const reloaded = await connect(await listen(id))
  expect((await handshake(reloaded))[shape.id]).toEqual(['put', shape])
  await push(reloaded, textShape('Another save'), true)
  await disconnect(reloaded)
  await vi.waitFor(() => expect(app.db.$client.prepare('SELECT min(created_at) FROM notebook_snapshots').pluck().get()).toBe(2))
})
