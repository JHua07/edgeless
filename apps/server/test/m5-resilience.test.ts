import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readdir, writeFile } from 'node:fs/promises'
import { get, request } from 'node:http'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Asset } from '@edgeless/shared'
import { toRichText } from '@tldraw/tlschema'
import Database from 'better-sqlite3'
import { extract } from 'tar-stream'
import type WebSocket from 'ws'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { migrate } from '../src/db/migrate.js'
import { runOrphanAssetGc } from '../src/modules/backup/index.js'
import { createCanvasSchema } from '../src/modules/sync/index.js'
import { fixture } from './m5-fixture.js'

const uploadUrl = '/api/v1/upload'
const bytes = Buffer.from('fixture')
const viewport = { x: -10_000_000, y: 10_000_000, z: 32 }
const day = 86_400_000

it.each([uploadUrl, '/api/v1/drops'])('B09–B12 rejects malformed parts and releases both slots on %s', async url => {
  const { upload, token, sql } = await fixture()
  const { auth } = await token(url === uploadUrl ? 'upload:public' : 'drops:write')
  const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'blue' } }).jpeg().toBuffer()
  for (const [data, options, code] of [
    [bytes, { boundary: false }, 'INVALID_REQUEST'],
    [bytes, { truncate: true }, 'INVALID_REQUEST'],
    [bytes, { field: 'other' }, 'INVALID_REQUEST'],
    [bytes, { multiple: true }, 'INVALID_REQUEST'],
    [jpeg.subarray(0, 12), {}, 'INVALID_IMAGE'],
  ] as const) {
    const failed = await Promise.all([upload(url, auth, data, options), upload(url, auth, data, options)])
    for (const response of failed) {
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().error.code).toBe(code)
    }
  }
  expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(0)
  const valid = await Promise.all([upload(url, auth, bytes), upload(url, auth, bytes)])
  expect(valid.every(r => r.statusCode === 200 || r.statusCode === 201)).toBe(true)
})

it('B10 accepts exactly 20 MiB and reports 413 one byte over the limit', async () => {
  const { token, upload } = await fixture()
  const { auth } = await token()
  const data = Buffer.alloc(20 * 1024 * 1024 + 1)
  const large = await upload(uploadUrl, auth, data)
  expect(large.statusCode).toBe(413)
  expect(large.json().error.code).toBe('PAYLOAD_TOO_LARGE')
  const below = await upload(uploadUrl, auth, data.subarray(2))
  expect(below.statusCode).toBe(201)
  expect(below.json().size).toBe(data.length - 2)
  const exact = await upload(uploadUrl, auth, data.subarray(1))
  expect(exact.statusCode).toBe(201)
  expect(exact.json().size).toBe(data.length - 1)
})

it('B12 keeps genuine storage failures internal and permits a clean retry', async () => {
  const { app, token, upload } = await fixture()
  const { auth } = await token()
  vi.spyOn(app.storage, 'put').mockRejectedValueOnce(new Error('internal disk detail'))
  const result = await upload(uploadUrl, auth, bytes)
  expect(result.statusCode).toBe(500)
  expect(result.json().error.code).toBe('INTERNAL_ERROR')
  expect(result.body).not.toContain('disk detail')
  expect((await upload(uploadUrl, auth, bytes)).statusCode).toBe(201)
})

it('B14 rejects stale WebSockets before sync, accepts current peers and protects post-restore metadata', async () => {
  const { api, listen, app, sql } = await fixture()
  const { id } = (await api('POST', '/api/notebooks', {})).json()
  const url = '/api/notebooks/' + id
  const history = url + '/snapshots'
  const snapshot = (await api('POST', history, {})).json()
  const restored = await api('POST', history + '/' + snapshot.id + '/restore')
  expect(restored.json().notebook.restoreGeneration).toBe(1)
  const connect = await listen()
  const ws = '/ws/notebooks/' + id + '?generation='
  const stale = await connect(ws + '0')
  const messages = vi.fn()
  stale.on('message', messages)
  const [code, reason] = await once(stale, 'close', { signal: AbortSignal.timeout(2500) })
  expect([code, reason.toString()]).toEqual([4099, 'snapshot_restored'])
  expect(messages).not.toHaveBeenCalled()
  const current = await connect(ws + '1')
  const ready = once(current, 'message', { signal: AbortSignal.timeout(2500) })
  current.send(JSON.stringify({
    type: 'connect', connectRequestId: randomUUID(), lastServerClock: -1,
    protocolVersion: 8, schema: createCanvasSchema().serialize(),
  }))
  expect(JSON.parse((await ready)[0].toString()).type).toBe('connect')
  for (const expectedGeneration of [0, 2]) {
    const rejected = await api('PATCH', url, { expectedGeneration, canvasBackground: 'grid', viewportSeq: 8, viewport })
    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().error.code).toBe('STALE_GENERATION')
  }
  expect((await api('GET', url)).json()).toEqual(restored.json().notebook)
  expect((await api('PATCH', url, { expectedGeneration: 1, canvasBackground: 'grid' })).statusCode).toBe(200)
  // Simulate the generation change precisely between HTTP validation and WS admission.
  app.websocketServer.once('headers', () => sql.prepare(
    'UPDATE notebooks SET restore_generation = restore_generation + 1 WHERE id = ?'
  ).run(id))
  const raced = await connect(ws + '1')
  const [raceCode, raceReason] = await once(raced, 'close', { signal: AbortSignal.timeout(2500) })
  expect([raceCode, raceReason.toString()]).toEqual([4099, 'snapshot_restored'])
})

it('B15/B19 ignores stale cameras, keeps independent changes, rejects no-op and overflow PATCHes', async () => {
  const { api } = await fixture()
  const created = (await api('POST', '/api/notebooks', {})).json()
  const url = '/api/notebooks/' + created.id
  const patch = (payload: object) => api('PATCH', url, payload)
  const saved = { ...created, viewportSeq: 10, viewport }
  expect((await patch({ viewport, viewportSeq: 10, expectedGeneration: 0 })).json()).toEqual(saved)
  for (const viewportSeq of [9, 10]) {
    const response = await patch({ viewport: null, viewportSeq })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(saved)
  }
  for (const invalid of [
    {}, { expectedGeneration: 0 }, { viewportSeq: 20 }, { viewport: null, viewportSeq: -1 }, { unknown: true },
    ...[{ x: -10_000_001 }, { y: 10_000_001 }, { z: 0.019 }, { z: 32.001 }].map(v => ({ viewport: { ...viewport, ...v } })),
  ]) {
    const result = await patch(invalid)
    expect(result.statusCode).toBe(400)
    expect(result.json().error.code).toBe('INVALID_REQUEST')
  }
  expect((await api('GET', url)).json()).toEqual(saved)
  expect((await patch({ title: 'rename', viewport: null, viewportSeq: 8 })).json())
    .toMatchObject({ title: 'rename', viewport, viewportSeq: 10 })
  expect((await patch({ viewport: null, viewportSeq: 11 })).json()).toMatchObject({ viewport: null, viewportSeq: 11 })
})

it('B16/B17 upgrades v6 tokens and viewports once and enforces the new CHECK', async () => {
  const { sql, token, upload } = await fixture()
  const active = await token()
  const revoked = await token()
  sql.prepare('UPDATE api_tokens SET revoked_at = 123 WHERE id = ?').run(revoked.id)
  const before = sql.prepare('SELECT * FROM api_tokens ORDER BY id').all()
  sql.exec(`
    DROP TABLE token_drop_idempotency;
    DROP TABLE pending_blob_deletions;
    ALTER TABLE notebooks DROP COLUMN viewport_seq;
    ALTER TABLE assets DROP COLUMN last_claimed_at;
    CREATE TABLE legacy_tokens (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL, last_used_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER
    );
    INSERT INTO legacy_tokens SELECT * FROM api_tokens;
    DROP TABLE api_tokens;
    ALTER TABLE legacy_tokens RENAME TO api_tokens;
    UPDATE api_tokens SET scope = 'drops:write' WHERE revoked_at IS NULL;
    INSERT INTO notebooks(id,title,updated_at,viewport_json)
      VALUES ('a','bad',1,'{'), ('b','invalid',1,'{}'), ('c','valid',1,'{"x":0,"y":1,"z":1}');
    DELETE FROM schema_migrations WHERE version = 7;
  `)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  migrate(sql)
  expect(warn).toHaveBeenCalledTimes(2)
  expect(sql.prepare('SELECT * FROM api_tokens ORDER BY id').all()).toEqual(before)
  expect(sql.prepare('SELECT viewport_json FROM notebooks ORDER BY id').pluck().all())
    .toEqual([null, null, '{"x":0,"y":1,"z":1}'])
  expect(() => sql.exec("UPDATE api_tokens SET scope='admin'")).toThrow(/CHECK/)
  expect((await upload('/api/v1/drops', active.auth, bytes)).statusCode).toBe(403)
  expect((await upload(uploadUrl, active.auth, bytes)).statusCode).toBe(201)
  expect((await upload(uploadUrl, revoked.auth, bytes)).statusCode).toBe(401)
  const writer = await token('drops:write')
  migrate(sql)
  migrate(sql)
  expect((await upload('/api/v1/drops', writer.auth, bytes)).statusCode).toBe(201)
  expect(sql.prepare('SELECT count(*) FROM schema_migrations').pluck().get()).toBe(7)
  expect(sql.pragma('foreign_key_check')).toEqual([])
  expect(sql.pragma('foreign_keys', { simple: true })).toBe(1)
})

it('B18 handles malformed and out-of-range viewports in detail, list and search without logging their contents', async () => {
  const { api, sql } = await fixture()
  const created = (await api('POST', '/api/notebooks', { title: 'needle' })).json()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const raw of ['{private', '[]', '{}', '{"x":0,"y":0,"z":500}']) {
    sql.prepare('UPDATE notebooks SET viewport_json = ? WHERE id = ?').run(raw, created.id)
    expect((await api('GET', '/api/notebooks/' + created.id)).json()).toEqual(created)
    expect((await api('GET', '/api/notebooks')).json()).toEqual([created])
    expect((await api('GET', '/api/search?q=needle')).json().notebooks[0].notebook).toEqual(created)
  }
  expect(warn).toHaveBeenCalled()
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private')
})

it.each(['HEAD', 'GET'] as const)('B20 renews the full GC grace period on a %s hash hit', async method => {
  const { app, api, headers, upload, sql } = await fixture()
  const asset = (await upload('/api/assets', headers, bytes)).json()
  const now = Date.now()
  sql.prepare('UPDATE assets SET created_at = ?').run(now - 2 * day)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const lookup = await api(method, '/api/assets/hash/' + asset.sha256)
  expect(lookup.statusCode).toBe(200)
  expect(sql.prepare('SELECT last_claimed_at FROM assets').pluck().get()).toBe(now)
  vi.mocked(Date.now).mockReturnValue(now + day - 1)
  expect(await runOrphanAssetGc(app)).toBe(0)
  vi.mocked(Date.now).mockReturnValue(now + day + 1)
  expect(await runOrphanAssetGc(app)).toBe(1)
  expect(await app.storage.head(asset.storageKey)).toBeNull()
})

it('B21 commits all blob keys before unlink, keeps only failures and drains them on the next GC', async () => {
  const { app, api, sql, upload, headers } = await fixture()
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  const asset = (await upload('/api/assets', headers, png)).json()
  const queued = () => sql.prepare('SELECT storage_key FROM pending_blob_deletions').pluck().all()
  let initial: unknown[] = []
  vi.spyOn(app.storage, 'delete').mockImplementationOnce(async () => {
    initial = queued()
    throw new Error('simulated unlink failure')
  })
  expect((await api('DELETE', '/api/assets/' + asset.id)).statusCode).toBe(204)
  expect(initial.sort()).toEqual([asset.storageKey, asset.thumbKey, asset.previewKey].sort())
  expect(queued()).toEqual([asset.storageKey])
  expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(0)
  expect(await app.storage.head(asset.storageKey)).not.toBeNull()
  await app.close()
  const restarted = await buildApp({ env: app.env })
  try {
    expect(await runOrphanAssetGc(restarted)).toBe(0)
    expect(restarted.db.$client.prepare('SELECT * FROM pending_blob_deletions').all()).toEqual([])
    expect(await restarted.storage.getUsageBytes()).toBe(0)
  } finally {
    await restarted.close()
  }
})

it('B11 rejects damaged PNG and oversized JPEG and preserves SVG and unknown binaries as attachments', async () => {
  const { api, upload, headers } = await fixture()
  const pixel = sharp({ create: { width: 1, height: 1, channels: 3, background: 'blue' } })
  const jpeg = await pixel.jpeg().toBuffer()
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]))
  jpeg.writeUInt16BE(7000, frame + 5)
  jpeg.writeUInt16BE(7000, frame + 7)
  for (const bytes of [jpeg, (await pixel.png().toBuffer()).subarray(0, 40)]) {
    const result = await upload('/api/assets', headers, bytes)
    expect(result.statusCode).toBe(400)
    expect(result.json().error.code).toBe('INVALID_IMAGE')
  }
  for (const [bytes, mime] of [
    [Buffer.from('<svg><script>test</script></svg>'), 'image/svg+xml'],
    [Buffer.from([0, 0xff, 0, 1]), 'application/octet-stream'],
  ] as const) {
    const asset = (await upload('/api/assets', headers, bytes)).json()
    expect(asset).toMatchObject({ mime, previewKey: null, thumbKey: null })
    const content = await api('GET', '/api/assets/' + asset.id + '/content')
    expect(content.headers['content-disposition']).toBe('attachment')
    expect(content.rawPayload).toEqual(bytes)
  }
})

it('B13 bounds in-flight work even after both uploading clients disconnect', async () => {
  const { http, app, upload, headers, sql } = await fixture()
  const url = await http() + '/api/assets'
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const put = app.storage.put.bind(app.storage)
  const writes = vi.spyOn(app.storage, 'put').mockImplementation(async (key, data) => {
    await blocked
    await put(key, data)
  })
  let closed = 0
  app.server.on('request', (_, res) => res.once('close', () => closed++))
  const clients = ['a', 'b'].map(data => {
    const req = request(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'multipart/form-data; boundary=test' },
    })
    req.on('error', () => {}) // Expected client-side connection reset.
    req.end('--test\r\nContent-Disposition: form-data; name="file"; filename="x"\r\n\r\n' + data + '\r\n--test--\r\n')
    return req
  })
  try {
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(2))
    for (const client of clients) client.destroy()
    await vi.waitFor(() => expect(closed).toBe(2))
    expect((await upload('/api/assets', headers, bytes)).statusCode).toBe(503)
    expect(writes).toHaveBeenCalledTimes(2)
  } finally {
    release()
    for (const client of clients) client.destroy()
  }
  await vi.waitFor(() => expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(2))
  expect((await upload('/api/assets', headers, bytes)).statusCode).toBe(201)
})

it('B20 rechecks a lease renewed while GC unlinks another old asset', async () => {
  const { api, app, headers, upload, sql } = await fixture()
  const assets: Asset[] = []
  for (const text of ['one', 'two']) assets.push((await upload('/api/assets', headers, Buffer.from(text))).json())
  sql.exec('UPDATE assets SET created_at = 1')
  const remove = app.storage.delete.bind(app.storage)
  let claimed: string | undefined
  vi.spyOn(app.storage, 'delete').mockImplementationOnce(async key => {
    const other = assets.find(asset => asset.storageKey !== key)!
    claimed = (await api('HEAD', '/api/assets/hash/' + other.sha256)).headers['x-asset-id'] as string
    await remove(key)
  })
  expect(await runOrphanAssetGc(app)).toBe(1)
  expect(sql.prepare('SELECT id FROM assets').pluck().all()).toEqual([claimed])
})

it('B22 keeps exported bytes consistent with the SQLite snapshot during concurrent deletion', async () => {
  const { app, api, dir, upload, headers, sql } = await fixture()
  const asset = (await upload('/api/assets', headers, bytes)).json()
  const open = app.storage.getStream.bind(app.storage)
  let deletion: Promise<number> | undefined
  vi.spyOn(app.storage, 'getStream').mockImplementationOnce(async key => {
    deletion = api('DELETE', '/api/assets/' + asset.id).then(res => res.statusCode)
    await vi.waitFor(() => expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(0))
    return open(key)
  })
  const response = await api('GET', '/api/backup/download')
  expect(response.statusCode).toBe(200)
  expect(await deletion).toBe(204)
  const tar = extract()
  const entries = tar[Symbol.asyncIterator]()
  tar.end(gunzipSync(response.rawPayload))
  const files = new Map<string, Buffer>()
  for await (const entry of entries) {
    const chunks = []
    for await (const chunk of entry) chunks.push(chunk)
    files.set(entry.header.name.split('/').at(-1)!, Buffer.concat(chunks))
  }
  const path = join(dir, 'copy.sqlite')
  await writeFile(path, files.get('edgeless.sqlite')!)
  const db = new Database(path, { readonly: true })
  try {
    expect(db.prepare('SELECT storage_key FROM assets').pluck().all()).toEqual([asset.storageKey])
    expect(files.get(asset.storageKey)).toEqual(bytes)
    expect(await app.storage.head(asset.storageKey)).toBeNull()
  } finally {
    db.close()
  }
})

it('B23 releases export locks and temp files after an HTTP abort with a pending delete', async () => {
  const { app, api, upload, dir, headers, http } = await fixture()
  const asset = (await upload('/api/assets', headers, randomBytes(2 * 1024 * 1024))).json()
  const [res] = await once(get(await http() + '/api/backup/download', { headers }), 'response')
  expect(res.statusCode).toBe(200)
  const deletion = api('DELETE', '/api/assets/' + asset.id).then(result => result.statusCode)
  res.destroy()
  expect(await deletion).toBe(204)
  await vi.waitFor(async () => expect((await readdir(dir)).some(name => name.startsWith('.export-'))).toBe(false))
  expect(await app.storage.head(asset.storageKey)).toBeNull()
  expect((await api('GET', '/api/backup/download')).statusCode).toBe(200)
})

async function exchange(socket: WebSocket, data: object) {
  const response = once(socket, 'message', { signal: AbortSignal.timeout(2500) })
  socket.send(JSON.stringify(data))
  return JSON.parse((await response)[0].toString())
}

async function liveNotebook() {
  const { api, sql, listen } = await fixture(undefined, { persistDelayMs: 60, searchPersistIntervalMs: 20 })
  const { id } = (await api('POST', '/api/notebooks', {})).json()
  const socket = await (await listen())('/ws/notebooks/' + id)
  await exchange(socket, {
    type: 'connect', connectRequestId: randomUUID(), lastServerClock: -1,
    protocolVersion: 8, schema: createCanvasSchema().serialize(),
  })
  let clientClock = 0
  async function edit(text: string) {
    const shape = {
      id: 'shape:sample', typeName: 'shape', type: 'text', index: 'a1', parentId: 'page:page',
      x: 0, y: 0, rotation: 0, isLocked: false, opacity: 1, meta: {},
      props: {
        color: 'black', size: 'm', font: 'draw', textAlign: 'start', w: 200,
        richText: toRichText(text), scale: 1, autoSize: true,
      },
    }
    const msg = await exchange(socket, { type: 'push', clientClock: ++clientClock, diff: { [shape.id]: ['put', shape] } })
    expect(msg.data ?? [msg]).toContainEqual(expect.objectContaining({ type: 'push_result', clientClock }))
  }
  return { api, sql, id, edit }
}

it('B24 persists acknowledged edits after temporary SQLite write failures', async () => {
  const { sql, edit } = await liveNotebook()
  const saved = sql.prepare('SELECT doc_state FROM notebooks').pluck()
  let attempts = 0
  sql.function('attempt', () => ++attempts)
  sql.exec(`CREATE TRIGGER blocked BEFORE UPDATE OF doc_state ON notebooks WHEN attempt() > 0
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  await edit('recoverable')
  await vi.waitFor(() => expect(attempts).toBeGreaterThan(0))
  expect(saved.get()).toBeNull()
  sql.exec('DROP TRIGGER blocked')
  await vi.waitFor(() => expect(saved.get()?.toString()).toContain('recoverable'), { timeout: 3000 })
  expect(sql.prepare('SELECT extracted_text FROM notebooks_fts').pluck().get()).toContain('recoverable')
})

it('B25 converges on the last live edit and excludes deleted notebooks and drops', async () => {
  const { api, edit, id } = await liveNotebook()
  const search = async (q: string) => (await api('GET', '/api/search?q=' + q)).json()
  const drop = (await api('POST', '/api/drops/init', {
    clientId: randomUUID(), kind: 'text', textContent: 'searchable',
  })).json().drop
  expect((await search('searchable')).drops).toHaveLength(1)
  await api('DELETE', '/api/drops/' + drop.seq)
  for (const text of ['searchableFirst', 'searchableNext', 'searchableFinal']) {
    const [, hits] = await Promise.all([edit(text), search('searchable')])
    expect(hits.drops).toEqual([])
  }
  await vi.waitFor(async () => expect((await search('searchableFinal')).notebooks[0]?.notebook.id).toBe(id))
  expect((await search('searchableFirst')).notebooks).toEqual([])
  expect((await api('DELETE', '/api/notebooks/' + id)).statusCode).toBe(204)
  expect(await search('searchable')).toMatchObject({ notebooks: [], drops: [] })
})
