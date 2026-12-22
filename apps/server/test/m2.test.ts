import { randomBytes, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { gunzipSync } from 'node:zlib'
import {
  appSettingsSchema, assetListResponseSchema, assetSchema, backupItemSchema, backupStatusSchema,
  dropInitResponseSchema, dropListResponseSchema, dropWithAssetSchema, dropWsEventSchema,
  EDGELESS_FILE_SHAPE_TYPE, publicUploadResponseSchema, type Asset, type EdgelessFileShapeProps,
} from '@edgeless/shared'
import Database from 'better-sqlite3'
import sharp from 'sharp'
import { extract } from 'tar-stream'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { buildApp } from '../src/app.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { runOrphanAssetGc } from '../src/modules/backup/index.js'
import { pruneDrops } from '../src/modules/drops/index.js'
import { createCanvasSchema } from '../src/modules/sync/index.js'
import { migrate } from '../src/db/migrate.js'
import { LocalDiskStorage } from '../src/storage/index.js'

const host = 'app.test'
const imageHost = 'img.example.com'
const origin = 'https://' + host
const password = randomUUID()
let hash: string
let dir: string
let app: Awaited<ReturnType<typeof buildApp>>
let headers: { host: string, cookie: string, origin: string }
const sockets = new Set<WebSocket>()

async function login() {
  const result = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password } })
  expect(result.statusCode).toBe(200)
  return { host, origin, cookie: String(result.headers['set-cookie']).split(';')[0]! }
}

beforeAll(async () => { hash = await hashPassword(password) })
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edgeless-m2-'))
  app = await buildApp({
    adminPasswordHash: hash,
    env: { NODE_ENV: 'test', DATA_DIR: dir, APP_DOMAIN: host, IMG_DOMAIN: imageHost, MAX_FILE_SIZE_BYTES: 20 * 1024 * 1024 },
  })
  headers = await login()
})
afterEach(async () => {
  for (const socket of sockets) socket.terminate()
  sockets.clear()
  await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
})

const api = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers })
const init = (data: object) => api('POST', '/api/drops/init', { clientId: randomUUID(), ...data })
async function begin(data: object) {
  const result = await init(data)
  expect(result.statusCode, result.body).toBe(201)
  return dropInitResponseSchema.parse(result.json())
}
const pending = { kind: 'file', fileName: 'draft.txt', size: 5 }
const bytes = Buffer.from('hello')
const uploadPath = (token: string | null) => '/api/drops/upload/' + token
const raw = (token: string | null, payload = bytes, auth = headers) => app.inject({
  method: 'PUT', url: uploadPath(token), headers: { ...auth, 'content-type': 'application/octet-stream' }, payload,
})
function multipart(data: Buffer, url = '/api/assets', auth: Record<string, string> = headers) {
  const boundary = randomUUID()
  const prefix = '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="test.png"\r\n\r\n'
  return app.inject({
    method: url.startsWith('/api/drops/') ? 'PUT' : 'POST', url,
    headers: { ...auth, 'content-type': 'multipart/form-data; boundary=' + boundary },
    payload: Buffer.concat([Buffer.from(prefix), data, Buffer.from('\r\n--' + boundary + '--\r\n')]),
  })
}
async function store(data: Buffer) {
  const res = await multipart(data)
  expect(res.statusCode, res.body).toBe(201)
  return assetSchema.parse(res.json())
}
const png = () => sharp({ create: { width: 15, height: 12, channels: 3, background: 'blue' } }).png().toBuffer()
async function listen() {
  const { address } = await lookup('localhost', { family: 4 })
  return (await app.listen({ host: address, port: 0 })).replace(/^http/, 'ws')
}
async function connect(url: string, overrides = {}) {
  const socket = new WebSocket(url, { headers: { ...headers, ...overrides } })
  sockets.add(socket)
  await once(socket, 'open')
  return socket
}
async function message(socket: WebSocket) {
  const [data] = await once(socket, 'message', { signal: AbortSignal.timeout(2500) })
  return JSON.parse(data.toString())
}
const event = (socket: WebSocket) => message(socket).then(value => dropWsEventSchema.parse(value))

it('upgrades a version 2 database with drops and preserves its sequence and content', () => {
  const sql = app.db.$client
  sql.exec("DROP TABLE token_drop_idempotency; DROP TABLE pending_blob_deletions; " +
    "ALTER TABLE assets DROP COLUMN last_claimed_at; ALTER TABLE notebooks DROP COLUMN viewport_seq; " +
    "DROP TABLE snapshot_asset_refs; ALTER TABLE notebooks DROP COLUMN restore_generation; " +
    "ALTER TABLE notebooks DROP COLUMN canvas_background; ALTER TABLE notebooks DROP COLUMN viewport_json; " +
    "ALTER TABLE drops DROP COLUMN file_size; ALTER TABLE drops DROP COLUMN file_name; " +
    "ALTER TABLE assets DROP COLUMN visibility_changed_at; ALTER TABLE drops DROP COLUMN declared_sha256; " +
    "DROP INDEX idx_drops_asset; DROP INDEX idx_notebooks_thumb; DELETE FROM schema_migrations WHERE version>=3; " +
    "INSERT INTO drops(client_id,kind,status,text_content,created_at) VALUES ('legacy','text','ready','old',1)")
  migrate(sql)
  migrate(sql)
  expect(sql.prepare('SELECT seq,text_content,file_name,file_size FROM drops').get())
    .toEqual({ seq: 1, text_content: 'old', file_name: null, file_size: null })
})

it('broadcasts optimistic metadata, ready, pin and deletion to connected devices and supports catch-up', async () => {
  const url = await listen() + '/ws/drops'
  const a = await connect(url)
  const b = await connect(url, await login())
  const both = () => Promise.all([event(a), event(b)])
  const first = both()
  const text = await begin({ kind: 'text', textContent: '  example text  ' })
  for (const e of await first) expect(e).toEqual({ type: 'drop.upsert', drop: text.drop })
  expect(text.drop).toMatchObject({ status: 'ready', textContent: '  example text  ', asset: null })
  const clientId = randomUUID()
  const uploads = both()
  const file = await begin({ ...pending, clientId })
  expect(file.drop).toMatchObject({ fileName: pending.fileName, fileSize: 5, asset: null, status: 'uploading' })
  for (const e of await uploads) expect(e).toEqual({ type: 'drop.upsert', drop: file.drop })
  const again = await init({ ...pending, clientId })
  expect(again.statusCode).toBe(200)
  expect(again.json()).toEqual(file)
  const ready = both()
  const result = await multipart(bytes, uploadPath(file.uploadToken))
  expect(result.statusCode, result.body).toBe(200)
  const drop = dropWithAssetSchema.parse(result.json())
  expect((await init({ ...pending, clientId })).statusCode).toBe(200)
  expect((await init({ ...pending, clientId, sha256: drop.asset!.sha256 })).statusCode).toBe(409)
  expect(drop).toMatchObject({ status: 'ready', asset: { originalName: pending.fileName, visibility: 'private' } })
  for (const e of await ready) expect(e).toEqual({ type: 'drop.upsert', drop })
  const copies = both()
  const instant = await begin({ ...pending, sha256: drop.asset!.sha256, fileName: 'copy.txt' })
  expect(instant).toMatchObject({ deduplicated: true, uploadToken: null, drop: { status: 'ready', assetId: drop.assetId } })
  for (const e of await copies) expect(e).toEqual({ type: 'drop.upsert', drop: instant.drop })
  const list = async (query = '') => dropListResponseSchema.parse((await api('GET', '/api/drops' + query)).json())
  expect((await list()).items).toEqual([instant.drop, drop, text.drop])
  expect(await list('?after=' + text.drop.seq)).toEqual({ items: [drop, instant.drop], latestSeq: instant.drop.seq })
  const pin = both()
  const path = '/api/drops/' + drop.seq
  expect((await api('PATCH', path, { pinned: true })).statusCode).toBe(200)
  for (const e of await pin) expect(e).toEqual({ type: 'drop.upsert', drop: { ...drop, pinned: true } })
  expect((await list('?pinned=1&kind=file')).items).toEqual([{ ...drop, pinned: true }])
  const deleted = event(b)
  expect((await api('DELETE', path)).statusCode).toBe(204)
  expect(await deleted).toEqual({ type: 'drop.deleted', seq: drop.seq })
  expect((await list('?after=' + text.drop.seq)).items).toEqual([instant.drop])
  expect(app.db.$client.prepare('SELECT seq FROM drops_fts ORDER BY seq').pluck().all()).toEqual([text.drop.seq, instant.drop.seq])
  expect(app.db.$client.prepare('SELECT ref_id FROM asset_refs').pluck().all()).toEqual([String(instant.drop.seq)])
})

it('rejects mismatched and deleted clientId replays, including pending and completed file hashes', async () => {
  const conflict = async (data: object, message = 'Conflicting payload for clientId') => {
    const res = await init(data)
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: { code: 'IDEMPOTENCY_CONFLICT', message } })
  }
  const text = { clientId: randomUUID(), kind: 'text', textContent: 'sensitive' }
  const { drop } = await begin(text)
  expect((await init(text)).statusCode).toBe(200)
  await conflict({ ...text, textContent: 'changed' })
  await conflict({ ...pending, clientId: text.clientId })
  await api('DELETE', '/api/drops/' + drop.seq)
  await conflict(text, 'Drop already deleted')
  expect(app.db.$client.prepare('SELECT text_content FROM drops WHERE seq=?').pluck().get(drop.seq)).toBeNull()

  const file = { ...pending, clientId: randomUUID(), sha256: 'a'.repeat(64) }
  await begin(file)
  expect((await init(file)).statusCode).toBe(200)
  for (const patch of [{ fileName: 'new' }, { size: 7 }, { sha256: 'b'.repeat(64) }, { sha256: undefined }]) {
    await conflict({ ...file, ...patch })
  }
  const asset = await store(bytes)
  const ready = { ...pending, clientId: randomUUID(), sha256: asset.sha256 }
  await begin(ready)
  expect((await init(ready)).statusCode).toBe(200)
  await conflict({ ...ready, sha256: file.sha256 })
  await conflict({ ...ready, sha256: undefined })
})

it('bounds text and file uploads, consumes tokens once and publishes failures', async () => {
  expect((await init({ kind: 'text', textContent: ' ' })).statusCode).toBe(400)
  expect((await init({ kind: 'text', textContent: 'x'.repeat(200001) })).statusCode).toBe(400)
  expect((await init({ ...pending, size: app.env.MAX_FILE_SIZE_BYTES + 1 })).statusCode).toBe(413)
  const other = await login()
  const { uploadToken } = await begin(pending)
  expect((await raw(uploadToken, bytes, other)).statusCode).toBe(403)
  expect((await raw(uploadToken)).statusCode).toBe(200)
  expect((await raw(uploadToken)).statusCode).toBe(403)
  const image = await begin({ ...pending, kind: 'image' })
  const socket = await connect(await listen() + '/ws/drops')
  const failure = event(socket)
  expect((await raw(image.uploadToken)).statusCode).toBe(400)
  expect(await failure).toMatchObject({ type: 'drop.upsert', drop: { seq: image.drop.seq, status: 'failed' } })
  const large = await begin(pending)
  expect((await raw(large.uploadToken, Buffer.alloc(6))).statusCode).toBe(413)
  const short = await begin(pending)
  const incomplete = await raw(short.uploadToken, Buffer.alloc(4))
  expect(incomplete.statusCode).toBe(400)
  expect(incomplete.json()).toEqual({
    error: { code: 'INCOMPLETE_UPLOAD', message: 'Uploaded size does not match declared size' },
  })
  expect(app.db.$client.prepare('SELECT status FROM drops WHERE seq IN (?,?)').pluck().all(large.drop.seq, short.drop.seq))
    .toEqual(['failed', 'failed'])
  const abort = await begin(pending)
  expect((await api('POST', '/api/drops/' + abort.drop.seq + '/fail')).json().status).toBe('failed')
  expect((await raw(abort.uploadToken)).statusCode).toBe(403)
  const deleted = await begin(pending)
  await api('DELETE', '/api/drops/' + deleted.drop.seq)
  expect((await raw(deleted.uploadToken)).statusCode).toBe(403)
})

it.each(['logout', 'revoke', 'expire'])('protects WS upgrades, REST mutations and closes sockets on %s', async mode => {
  const url = await listen() + '/ws/drops'
  await expect(connect(url, { cookie: '' })).rejects.toThrow('401')
  await expect(connect(url, { origin: 'https://foreign.test' })).rejects.toThrow('403')
  for (const host of [imageHost, 'unknown.test']) await expect(connect(url, { host })).rejects.toThrow('404')
  expect((await app.inject({ method: 'POST', url: '/api/drops/init', headers: { ...headers, origin: 'https://foreign.test' } })).statusCode).toBe(403)
  const { id } = (await api('GET', '/api/auth/me')).json()
  if (mode === 'expire') app.db.$client.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(Date.now() + 350, id)
  const socket = await connect(url)
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(2000) })
  if (mode === 'logout') await api('POST', '/api/auth/logout')
  if (mode === 'revoke') {
    headers = await login()
    await api('DELETE', '/api/auth/sessions/' + id)
  }
  expect((await closed)[0]).toBe(4001)
})

it('prunes by age and count, fails stale uploads, retains pinned drops and leaves blobs to GC', async () => {
  const asset = await store(bytes)
  const file = { ...pending, sha256: asset.sha256 }
  const pinned = await begin(file)
  await api('PATCH', '/api/drops/' + pinned.drop.seq, { pinned: true })
  const old = await begin(file)
  const stale = await begin(pending)
  const sql = app.db.$client
  sql.prepare('UPDATE drops SET created_at = ? WHERE seq <= ?').run(Date.now() - 2 * 86_400_000, old.drop.seq)
  sql.prepare('UPDATE drops SET created_at = ? WHERE seq = ?').run(Date.now() - 16 * 60_000, stale.drop.seq)
  expect(pruneDrops(app.db, { dropMaxDays: 1, dropMaxCount: 10 })).toEqual({ deleted: [old.drop.seq], failed: [stale.drop.seq] })
  expect(sql.prepare('SELECT status FROM drops WHERE seq=?').pluck().get(stale.drop.seq)).toBe('failed')
  await api('PATCH', '/api/settings', { dropMaxCount: 10 })
  for (let i = 0; i < 11; i++) await begin({ kind: 'text', textContent: String(i) })
  const { items } = dropListResponseSchema.parse((await api('GET', '/api/drops')).json())
  expect(items).toHaveLength(11)
  expect(items.at(-1)).toMatchObject({ seq: pinned.drop.seq, assetId: asset.id, pinned: true })
  expect(sql.prepare('SELECT ref_id FROM asset_refs').pluck().all()).toEqual([String(pinned.drop.seq)])
  expect(sql.prepare('SELECT count(*) FROM drops_fts').pluck().get()).toBe(11)
  expect(await app.storage.head(asset.storageKey)).toEqual({ size: bytes.length })
})

async function pushFileCard(id: string, asset: Asset) {
  const url = await listen() + '/ws/notebooks/' + id
  const first = await connect(url)
  const second = await connect(url)
  for (const socket of [first, second]) {
    const connected = message(socket)
    socket.send(JSON.stringify({
      type: 'connect', lastServerClock: -1, protocolVersion: 8,
      connectRequestId: randomUUID(), schema: createCanvasSchema().serialize(),
    }))
    expect(await connected).toMatchObject({ type: 'connect' })
  }
  const shape = {
    id: 'shape:file', typeName: 'shape', type: EDGELESS_FILE_SHAPE_TYPE,
    parentId: 'page:page', index: 'a1', x: 0, y: 0, rotation: 0, opacity: 1, isLocked: false, meta: {},
    props: {
      w: 300, h: 90, assetId: asset.id, fileName: 'archive.txt', size: asset.size,
      mime: asset.mime, status: 'ready', progress: 1,
    } satisfies EdgelessFileShapeProps,
  }
  const diff = { [shape.id]: ['put', shape] }
  const patch = message(second)
  first.send(JSON.stringify({ type: 'push', clientClock: 1, diff }))
  const msg = await patch
  expect(msg.data ?? [msg]).toContainEqual(expect.objectContaining({ type: 'patch', diff }))
  return shape
}

it('flushes a dirty WS file reference to B created while GC awaits storage deletion of A', async () => {
  const { id } = (await api('POST', '/api/notebooks', {})).json()
  const a = await store(Buffer.from('orphan A'))
  const b = await store(Buffer.from('orphan B'))
  const sql = app.db.$client
  sql.exec('UPDATE assets SET created_at = 1')
  const remove = app.storage.delete.bind(app.storage)
  vi.spyOn(app.storage, 'delete').mockImplementationOnce(async key => {
    expect(key).toBe(a.storageKey)
    await pushFileCard(id, b)
    expect(sql.prepare('SELECT * FROM asset_refs').all()).toEqual([])
    await remove(key)
  })
  expect(await runOrphanAssetGc(app)).toBe(1)
  expect(sql.prepare('SELECT id FROM assets').pluck().all()).toEqual([b.id])
  expect(sql.prepare('SELECT * FROM asset_refs').all()).toEqual([{ ref_type: 'notebook', ref_id: id, asset_id: b.id }])
  expect(await app.storage.head(a.storageKey)).toBeNull()
  expect(await app.storage.head(b.storageKey)).toEqual({ size: b.size })
})

it('syncs a file card across a room and persists its content, reference and searchable name', async () => {
  const { id } = (await api('POST', '/api/notebooks', {})).json()
  const asset = await store(bytes)
  const shape = await pushFileCard(id, asset)
  const result = await api('DELETE', '/api/assets/' + asset.id)
  expect(result.statusCode).toBe(409)
  const sql = app.db.$client
  expect(sql.prepare('SELECT * FROM asset_refs').all()).toEqual([{ ref_type: 'notebook', ref_id: id, asset_id: asset.id }])
  expect(sql.prepare("SELECT extracted_text FROM notebooks_fts WHERE notebooks_fts MATCH 'archive'").pluck().get())
    .toBe(shape.props.fileName)
  const saved = sql.prepare('SELECT doc_state FROM notebooks WHERE id=?').pluck().get(id) as Buffer
  expect(JSON.parse(saved.toString()).documents).toContainEqual(expect.objectContaining({ state: shape }))
})

async function bearer(scope = 'upload:public') {
  const { token } = (await api('POST', '/api/tokens', { name: 'desktop', scope })).json()
  return { host, authorization: 'Bearer ' + token }
}
function publicGet(publicUrl: string, referer?: string) {
  const { pathname, search, host } = new URL(publicUrl)
  return app.inject({ method: 'GET', url: pathname + search, headers: { host, ...(referer && { referer }) } })
}

it('authenticates desktop clients by bearer only, promotes private duplicates and supports gallery edits', async () => {
  const data = await png()
  const url = '/api/v1/upload'
  const auth = await bearer()
  expect((await multipart(data, url)).statusCode).toBe(401)
  const original = await store(data)
  await api('PATCH', '/api/assets/' + original.id, { originalName: 'private-name.jpg' })
  const res = await multipart(data, url, auth)
  expect(res.statusCode).toBe(200)
  const asset = publicUploadResponseSchema.parse(res.json())
  expect(asset.originalName).toBe('test.png')
  expect(res.body).not.toContain('private-name')
  expect(asset).toMatchObject({ id: original.id, deduplicated: true, width: 15, height: 12, mime: 'image/png' })
  expect(asset.publicSlug).toMatch(/^[\w-]{12}$/)
  expect(asset.url).toBe('https://' + imageHost + '/i/' + asset.publicSlug + '.webp')
  expect(asset.markdown).toBe('![test.png](' + asset.url + ')')
  expect((await publicGet(asset.url)).headers['content-type']).toBe('image/webp')
  expect((await publicGet(asset.rawUrl)).rawPayload).toEqual(data)
  expect((await publicGet(asset.thumbUrl)).headers['content-type']).toBe('image/webp')
  const text = await multipart(bytes, url, auth)
  expect(text.statusCode).toBe(201)
  expect(publicUploadResponseSchema.parse(text.json()).deduplicated).toBe(false)
  const path = '/api/assets/' + asset.id
  const hidden = await api('PATCH', path, { visibility: 'private', originalName: 'renamed.png' })
  expect(hidden.json()).toMatchObject({ visibility: 'private', publicSlug: null, originalName: 'renamed.png' })
  expect((await publicGet(asset.url)).statusCode).toBe(404)
  const list = assetListResponseSchema.parse((await api('GET', '/api/assets?kind=image&visibility=private&limit=1')).json())
  expect(list.items).toEqual([hidden.json()])
  expect(list.stats).toEqual({ totalCount: 2, privateCount: 1, publicCount: 1, totalBytes: data.length + bytes.length })
  const promoted = publicUploadResponseSchema.parse((await multipart(data, url, auth)).json())
  expect(promoted.publicSlug).not.toBe(asset.publicSlug)
  const rotated = assetSchema.parse((await api('PATCH', path, { visibility: 'public', rotateSlug: true })).json())
  expect(rotated.publicSlug).not.toBe(promoted.publicSlug)
  expect((await publicGet(promoted.url)).statusCode).toBe(404)
  expect((await publicGet(promoted.url.replace(promoted.publicSlug, rotated.publicSlug!))).statusCode).toBe(200)
  const drop = await begin({ kind: 'image', sha256: original.sha256, fileName: 'photo.png', size: original.size })
  const inUse = await api('DELETE', path)
  expect(inUse.statusCode).toBe(409)
  expect(inUse.json()).toEqual({ error: { code: 'ASSET_IN_USE', message: 'Asset is still referenced', details: { refCount: 1 } } })
  const socket = await connect(await listen() + '/ws/drops')
  const updated = event(socket)
  const edit = await api('PATCH', path, { visibility: 'private', originalName: 'latest.png' })
  expect(await updated).toEqual({ type: 'drop.upsert', drop: { ...drop.drop, asset: edit.json() } })
  const deleted = event(socket)
  expect((await api('DELETE', path + '?force=1')).statusCode).toBe(204)
  expect(await deleted).toEqual({ type: 'drop.deleted', seq: drop.drop.seq })
  expect((await api('GET', '/api/drops')).json().items).toEqual([])
  const sql = app.db.$client
  expect(sql.prepare('SELECT file_name,asset_id,deleted_at FROM drops').get())
    .toEqual({ file_name: null, asset_id: null, deleted_at: expect.any(Number) })
  expect(sql.prepare('SELECT * FROM drops_fts').all()).toEqual([])
  expect(sql.prepare('SELECT * FROM asset_refs').all()).toEqual([])
  for (const key of [original.storageKey, original.previewKey!, original.thumbKey!]) expect(await app.storage.head(key)).toBeNull()
})

it('uses the public caller filename and extension for a duplicate without a preview', async () => {
  const asset = await store(bytes)
  const path = '/api/assets/' + asset.id
  await api('PATCH', path, { originalName: 'sensitive.docx' })
  const res = await multipart(bytes, '/api/v1/upload', await bearer())
  expect(res.statusCode).toBe(200)
  const data = publicUploadResponseSchema.parse(res.json())
  expect(data.originalName).toBe('test.png')
  expect(data.url).toMatch(/\.png$/)
  expect(data.markdown).toBe('![test.png](' + data.url + ')')
  expect((await api('GET', path)).json().originalName).toBe('sensitive.docx')
})

it('retries a conflicting public slug without losing the gallery edit', async () => {
  const asset = await store(bytes)
  const sql = app.db.$client
  let attempts = 0
  sql.function('attempt', () => ++attempts)
  sql.exec(`CREATE TRIGGER collision BEFORE UPDATE OF public_slug ON assets
    WHEN attempt() = 1 BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: assets.public_slug'); END`)
  const res = await api('PATCH', '/api/assets/' + asset.id, { visibility: 'public', originalName: 'new.txt' })
  expect(res.statusCode).toBe(200)
  expect(res.json()).toMatchObject({ originalName: 'new.txt', visibility: 'public', publicSlug: expect.any(String) })
  expect(attempts).toBe(2)
})

it('revokes old slugs and gives privatized assets a full new day before GC', async () => {
  const asset = await store(bytes)
  const path = '/api/assets/' + asset.id
  const visibility = async (visibility: string) => (await api('PATCH', path, { visibility })).json()
  app.db.$client.exec('UPDATE assets SET created_at=1')
  const first = await visibility('public')
  expect((await visibility('private')).publicSlug).toBeNull()
  const second = await visibility('public')
  expect(second.publicSlug).not.toBe(first.publicSlug)
  expect((await publicGet('https://' + imageHost + '/i/' + first.publicSlug)).statusCode).toBe(404)
  const before = Date.now()
  const hidden = await visibility('private')
  expect(hidden.visibilityChangedAt).toBeGreaterThanOrEqual(before)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(hidden.visibilityChangedAt + 86_400_000 - 1)
  try {
    expect(await runOrphanAssetGc(app)).toBe(0)
    clock.mockReturnValue(hidden.visibilityChangedAt + 86_400_000)
    expect(await runOrphanAssetGc(app)).toBe(1)
  } finally {
    clock.mockRestore()
  }
})

it('normalizes settings, rejects invalid policies atomically and enforces referer updates immediately', async () => {
  const initial = appSettingsSchema.parse((await api('GET', '/api/settings')).json())
  expect(initial).toEqual({ dropMaxCount: 500, dropMaxDays: 30, refererWhitelist: { domains: [], allowEmpty: true } })
  const { url } = (await multipart(await png(), '/api/v1/upload', await bearer())).json()
  expect((await publicGet(url)).statusCode).toBe(200)
  const patch = (domains: string[]) => api('PATCH', '/api/settings', {
    dropMaxCount: 42, dropMaxDays: 7, refererWhitelist: { domains, allowEmpty: false },
  })
  for (const input of ['bad domain', 'a..b', 'https://bad.test/path', 'user@bad.test', 'x:99999']) {
    expect((await patch([input])).statusCode).toBe(400)
  }
  for (const data of [{ dropMaxDays: 0 }, { dropMaxCount: 9 }, { dropMaxDays: 3651 }, { dropMaxCount: 10001 }]) {
    expect((await api('PATCH', '/api/settings', data)).statusCode).toBe(400)
  }
  expect((await api('GET', '/api/settings')).json()).toEqual(initial)
  const updated = await patch([' BLOG.Test.:443 ', 'https://blog.test'])
  expect(updated.json()).toEqual({ dropMaxCount: 42, dropMaxDays: 7, refererWhitelist: { domains: ['blog.test'], allowEmpty: false } })
  expect((await api('GET', '/api/settings')).json()).toEqual(updated.json())
  expect((await publicGet(url)).statusCode).toBe(403)
  expect((await publicGet(url, 'https://blog.test.evil.test/')).statusCode).toBe(403)
  expect((await publicGet(url, 'https://blog.test/article')).statusCode).toBe(200)
})

it('streams a self-contained tar.gz from a fresh online snapshot and retains 30 scheduled snapshots', async () => {
  const asset = await store(await png())
  const path = join(dir, 'backups')
  const status = async () => backupStatusSchema.parse((await api('GET', '/api/backup/status')).json())
  expect(await status()).toMatchObject({ backups: [], lastBackupAt: null, lastGcAt: null, assetCount: 1 })
  for (let i = 0; i < 30; i++) await writeFile(join(path, 'edgeless-20000101-0000' + String(i).padStart(2, '0') + '.sqlite'), '')
  const res = await api('POST', '/api/backup/run')
  expect(res.statusCode, res.body).toBe(201)
  const item = backupItemSchema.parse(res.json())
  expect(item.name).toMatch(/^edgeless-\d{8}-\d{6}\.sqlite$/)
  const db = new Database(join(path, item.name), { readonly: true })
  try {
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(db.prepare('SELECT id FROM assets').pluck().get()).toBe(asset.id)
  } finally {
    db.close()
  }
  const state = await status()
  expect(state.backups).toHaveLength(30)
  expect(state.backups[0]).toEqual(item)
  expect(state.lastBackupAt).toBe(item.createdAt)
  expect(state.assetBytes).toBe(await app.storage.getUsageBytes())
  const sizes = await Promise.all(['', '-wal', '-shm'].map(suffix => stat(app.db.$client.name + suffix)))
  expect(state.dbBytes).toBe(sizes.reduce((sum, file) => sum + file.size, 0))
  await begin({ kind: 'text', textContent: 'fresh snapshot' })
  const open = app.storage.getStream.bind(app.storage)
  vi.spyOn(app.storage, 'getStream').mockImplementationOnce(async key => {
    expect((await api('GET', '/api/backup/download')).statusCode).toBe(429)
    return open(key)
  })
  const download = await api('GET', '/api/backup/download')
  expect(download.statusCode).toBe(200)
  expect(download.headers['content-type']).toBe('application/gzip')
  expect(download.headers['content-disposition']).toMatch(/^attachment; filename="edgeless-backup-\d{8}-\d{6}\.tar\.gz"$/)
  const restored = await mkdtemp(join(dir, 'restore-'))
  const tar = extract()
  const entries = tar[Symbol.asyncIterator]()
  tar.end(gunzipSync(download.rawPayload))
  for await (const entry of entries) {
    expect(entry.header.name).toMatch(/^(db\/edgeless\.sqlite|assets\/\w{2}\/\w{2}\/[\w-]+)$/)
    const chunks = []
    for await (const chunk of entry) chunks.push(chunk)
    const dest = join(restored, entry.header.name)
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(dest, Buffer.concat(chunks))
  }
  const copy = new Database(join(restored, 'db', 'edgeless.sqlite'), { readonly: true })
  try {
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(copy.prepare('SELECT text_content FROM drops').pluck().get()).toBe('fresh snapshot')
    const storage = new LocalDiskStorage(restored)
    for (const key of [asset.storageKey, asset.previewKey!, asset.thumbKey!]) {
      expect(await storage.head(key)).toEqual(await app.storage.head(key))
    }
  } finally {
    copy.close()
  }
  await vi.waitFor(async () => expect((await readdir(dir)).some(name => name.startsWith('.export-'))).toBe(false))
})

it('collects old private orphans including soft-deleted drops, protecting all active reference sources', async () => {
  const orphan = await store(await png())
  const file = await begin({ kind: 'image', sha256: orphan.sha256, fileName: 'image.png', size: orphan.size })
  await api('DELETE', '/api/drops/' + file.drop.seq)
  const thumb = await store(Buffer.from('thumbnail'))
  const notebook = (await api('POST', '/api/notebooks', {})).json()
  await api('PATCH', '/api/notebooks/' + notebook.id, { thumbAssetId: thumb.id })
  const canvas = await store(Buffer.from('canvas'))
  const sql = app.db.$client
  sql.prepare("INSERT INTO asset_refs VALUES (?,'notebook',?)").run(canvas.id, notebook.id)
  const published = await store(Buffer.from('public'))
  await api('PATCH', '/api/assets/' + published.id, { visibility: 'public' })
  const pinned = await store(bytes)
  const { drop } = await begin({ ...pending, sha256: pinned.sha256 })
  await api('PATCH', '/api/drops/' + drop.seq, { pinned: true })
  sql.exec("DELETE FROM asset_refs WHERE ref_type='drop'; UPDATE assets SET created_at=1")
  const young = await store(Buffer.from('young'))
  expect(await runOrphanAssetGc(app)).toBe(1)
  for (const key of [orphan.storageKey, orphan.previewKey!, orphan.thumbKey!]) expect(await app.storage.head(key)).toBeNull()
  for (const asset of [thumb, canvas, published, pinned, young]) {
    expect(await app.storage.head(asset.storageKey)).toEqual({ size: asset.size })
    expect((await api('GET', '/api/assets/' + asset.id)).statusCode).toBe(200)
  }
  expect((await api('GET', '/api/backup/status')).json().lastGcAt).toBeGreaterThan(0)
  expect(sql.pragma('foreign_key_check')).toEqual([])
})

it('shares two pre-parser upload slots and preserves tickets on overload', async () => {
  const auth = await bearer()
  const uploads = await Promise.all([begin(pending), begin(pending), begin(pending)])
  const bodies = [new PassThrough(), new PassThrough()]
  const reads = Promise.all(bodies.map((payload, index) => app.inject({
    method: 'PUT', url: uploadPath(uploads[index]!.uploadToken),
    headers: { ...headers, 'content-type': 'application/octet-stream' }, payload,
  })))
  const token = uploads[2]!.uploadToken
  try {
    await vi.waitFor(() => expect(bodies.every(body => body.listenerCount('readable') > 0)).toBe(true))
    for (const res of [await raw(token), await multipart(bytes), await multipart(bytes, '/api/v1/upload', auth)]) {
      expect(res.statusCode).toBe(503)
      expect(res.headers['retry-after']).toBe('5')
      expect(res.json()).toEqual({ error: { code: 'SERVER_BUSY', message: 'Too many concurrent uploads' } })
    }
  } finally {
    for (const body of bodies) body.end(bytes)
    expect((await reads).map(res => res.statusCode)).toEqual([200, 200])
  }
  expect((await raw(token)).statusCode).toBe(200)
})

it('accepts exactly 20 MiB and reports parser failures to peers even before entering the upload handler', async () => {
  const size = app.env.MAX_FILE_SIZE_BYTES
  const atLimit = await begin({ ...pending, size })
  const response = await raw(atLimit.uploadToken, Buffer.alloc(size))
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json().asset.size).toBe(size)
  const over = await begin({ ...pending, size })
  const socket = await connect(await listen() + '/ws/drops')
  const failed = event(socket)
  const result = await raw(over.uploadToken, Buffer.alloc(size + 1))
  expect(result.statusCode).toBe(413)
  expect(result.json().error.code).toBe('PAYLOAD_TOO_LARGE')
  expect(await failed).toMatchObject({ type: 'drop.upsert', drop: { seq: over.drop.seq, status: 'failed' } })
})

it('rejects expired tickets and does not resurrect a drop deleted while its file is being written', async () => {
  const expired = await begin(pending)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000)
  try {
    expect((await raw(expired.uploadToken)).statusCode).toBe(403)
  } finally {
    clock.mockRestore()
  }
  const { drop, uploadToken } = await begin(pending)
  const write = app.storage.put.bind(app.storage)
  vi.spyOn(app.storage, 'put').mockImplementationOnce(async (key, data) => {
    await write(key, data)
    expect((await raw(uploadToken)).statusCode).toBe(403)
    expect((await api('DELETE', '/api/drops/' + drop.seq)).statusCode).toBe(204)
  })
  expect((await raw(uploadToken)).statusCode).toBe(409)
  expect(app.db.$client.prepare('SELECT * FROM asset_refs').all()).toEqual([])
  expect(app.db.$client.prepare('SELECT * FROM drops_fts').all()).toEqual([])
})

it('removes temporary snapshots and releases blobs when a streaming client aborts', async () => {
  const asset = await store(randomBytes(2 * 1024 * 1024))
  const url = (await listen()).replace('ws:', 'http:') + '/api/backup/download'
  const [response] = await once(get(url, { headers }), 'response')
  expect(response.statusCode).toBe(200)
  response.destroy()
  await vi.waitFor(async () => expect((await readdir(dir)).some(name => name.startsWith('.export-'))).toBe(false))
  expect((await api('DELETE', '/api/assets/' + asset.id)).statusCode).toBe(204)
  expect((await api('GET', '/api/backup/download')).statusCode).toBe(200)
})

it('runs online backup, retention and GC on the maintenance timer and serves dev links without an image domain', async () => {
  const asset = await store(bytes)
  const { drop } = await begin({ ...pending, sha256: asset.sha256 })
  app.db.$client.exec('UPDATE assets SET created_at=1; UPDATE drops SET created_at=1')
  await app.close()
  app = await buildApp({
    adminPasswordHash: hash, maintenanceIntervalMs: 150,
    env: { NODE_ENV: 'test', DATA_DIR: dir, APP_DOMAIN: host, IMG_DOMAIN: undefined },
  })
  await vi.waitFor(() => {
    const sql = app.db.$client
    expect(sql.prepare("SELECT updated_at FROM settings WHERE key='last_gc_at'").pluck().get()).toBeTruthy()
    expect(sql.prepare('SELECT deleted_at FROM drops WHERE seq=?').pluck().get(drop.seq)).toBeTruthy()
    expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(0)
  }, { timeout: 3000 })
  expect((await readdir(join(dir, 'backups'))).some(name => name.endsWith('.sqlite'))).toBe(true)
  expect(await app.storage.head(asset.storageKey)).toBeNull()
  headers = await login()
  const result = await multipart(await png(), '/api/v1/upload', await bearer())
  const { url } = publicUploadResponseSchema.parse(result.json())
  expect(new URL(url).origin).toBe('http://' + host)
  expect((await publicGet(url)).statusCode).toBe(200)
})

it('accepts Bearer token text and file drops via /api/v1/drops for iOS Shortcuts and broadcasts live', async () => {
  expect((await app.inject({
    method: 'POST', url: '/api/v1/drops', headers: { host }, payload: { text: 'unauth' },
  })).statusCode).toBe(401)
  const tokenAuth = await bearer('drops:write')
  const socket = await connect(await listen() + '/ws/drops')
  const firstEvent = event(socket)
  const textRes = await app.inject({
    method: 'POST', url: '/api/v1/drops',
    headers: tokenAuth,
    payload: { text: '来自 iOS 快捷指令的文本', deviceLabel: 'iPhone 快捷指令' },
  })
  expect(textRes.statusCode, textRes.body).toBe(201)
  const textDrop = textRes.json()
  expect(textDrop).toMatchObject({ kind: 'text', status: 'ready', deduplicated: false })
  expect(await firstEvent).toMatchObject({ type: 'drop.upsert', drop: { seq: textDrop.seq, textContent: '来自 iOS 快捷指令的文本', deviceLabel: 'iPhone 快捷指令' } })

  const secondEvent = event(socket)
  const imageRes = await multipart(await png(), '/api/v1/drops', tokenAuth)
  expect(imageRes.statusCode, imageRes.body).toBe(201)
  const imageDrop = imageRes.json()
  expect(imageDrop).toMatchObject({ kind: 'image', status: 'ready', fileName: 'test.png' })
  expect(await secondEvent).toMatchObject({ type: 'drop.upsert', drop: { seq: imageDrop.seq, asset: { visibility: 'private' } } })
  socket.close()
})
