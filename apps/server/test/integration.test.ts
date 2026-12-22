import { createHash, createHmac } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apiErrorSchema, apiTokenInfoSchema, createApiTokenResponseSchema,
  deviceListSchema, healthzResponseSchema, sessionInfoSchema,
} from '@edgeless/shared'
import { buildApp } from '../src/app.js'
import { loadEnv } from '../src/config/env.js'
import { apiTokens, assets, sessions, settings } from '../src/db/schema.js'
import { migrate } from '../src/db/migrate.js'
import { requireApiToken } from '../src/modules/auth/index.js'
import { hashPassword } from '../src/modules/auth/password.js'

const host = 'note.example.com'
const imageHost = 'IMG.EXAMPLE.COM:443'
const password = 'example password'
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const day = 86400000
let hash: string
let dir: string
let app: Awaited<ReturnType<typeof buildApp>>

beforeAll(async () => { hash = await hashPassword(password) })
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edgeless-test-'))
  const web = join(dir, 'web')
  await mkdir(web)
  await writeFile(join(web, 'index.html'), '<main>app</main>')
  await writeFile(join(web, 'entry.js'), 'export {}')
  app = await buildApp({
    env: {
      NODE_ENV: 'test', DATA_DIR: dir, WEB_DIST_DIR: web,
      APP_DOMAIN: host, IMG_DOMAIN: 'img.example.com',
    },
    adminPasswordHash: hash,
  })
  app.get('/api/probe', { onRequest: requireApiToken('upload:public') }, async request => request.apiToken)
  app.post('/api/probe', { onRequest: requireApiToken('upload:public') }, async request => request.apiToken)
})
afterEach(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true })
})

async function login(deviceLabel = 'Laptop', https = false) {
  const response = await app.inject({
    method: 'POST', url: '/api/auth/login', payload: { password, deviceLabel },
    headers: { host, 'x-forwarded-proto': https ? 'https' : 'http' },
  })
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json()).not.toHaveProperty('tokenHash')
  const session = sessionInfoSchema.parse(response.json())
  const header = String(response.headers['set-cookie'])
  const value = response.cookies.find(c => c.name === 'edgeless_session')!.value
  return { session, header, value, headers: { host, cookie: 'edgeless_session=' + value } }
}

it('validates startup secrets and production requirements', () => {
  expect(() => loadEnv({})).toThrow(/ADMIN_PASSWORD_HASH/)
  expect(() => loadEnv({ ADMIN_PASSWORD_HASH: '$argon2id$invalid' })).toThrow()
  const prod = { NODE_ENV: 'production', ADMIN_PASSWORD_HASH: hash }
  expect(() => loadEnv(prod)).toThrow(/APP_SECRET/)
  expect(() => loadEnv({ ...prod, APP_SECRET: 'short' })).toThrow()
  const secure = { ...prod, APP_SECRET: 's'.repeat(32) }
  expect(() => loadEnv({ ...secure, APP_DOMAIN: host })).toThrow(/IMG_DOMAIN/)
  expect(() => loadEnv({ ...secure, IMG_DOMAIN: imageHost })).toThrow(/APP_DOMAIN/)
  expect(() => loadEnv({ ...secure, APP_DOMAIN: host, IMG_DOMAIN: host.toUpperCase() + ':443' })).toThrow(/differ/)
  expect(loadEnv({ ...secure, APP_DOMAIN: host, IMG_DOMAIN: imageHost })).toMatchObject({
    PORT: 3100, DATA_DIR: './data', MAX_FILE_SIZE_BYTES: 20971520,
    TRUST_PROXY: ['loopback', 'linklocal', 'uniquelocal'],
  })
  expect(loadEnv({ ADMIN_PASSWORD_HASH: hash }).APP_SECRET.length).toBeGreaterThanOrEqual(32)
})

it('boots without a frontend and requires Secure cookies in production', async () => {
  const prod = await buildApp({
    env: {
      NODE_ENV: 'production', ADMIN_PASSWORD_HASH: hash, APP_SECRET: 's'.repeat(32),
      APP_DOMAIN: host, IMG_DOMAIN: imageHost,
      DATA_DIR: join(dir, 'production'), WEB_DIST_DIR: join(dir, 'missing'),
    },
  })
  try {
    expect((await prod.inject({ url: '/', headers: { host } })).statusCode).toBe(404)
    expect((await prod.inject({ method: 'PUT', url: '/api/drops/upload/log-secret', headers: { host } })).statusCode).toBe(401)
    const attempt = (headers: Record<string, string>) => prod.inject({
      method: 'POST', url: '/api/auth/login', headers: { host, ...headers }, payload: { password },
    })
    expect((await attempt({})).statusCode).toBe(403)
    expect((await attempt({ origin: 'http://' + host })).statusCode).toBe(403)
    expect((await attempt({ origin: 'https://' + host + ':444' })).statusCode).toBe(403)
    expect((await attempt({ origin: 'https://evil.example', referer: 'https://' + host })).statusCode).toBe(403)
    const response = await attempt({ referer: 'https://' + host + '/login' })
    expect(response.statusCode).toBe(200)
    expect(response.headers['set-cookie']).toContain('Secure')
    const cookie = 'edgeless_session=' + response.cookies[0]!.value
    const logout = { method: 'POST', url: '/api/auth/logout' } as const
    expect((await prod.inject({ ...logout, headers: { host, cookie } })).statusCode).toBe(403)
    expect((await prod.inject({ ...logout, headers: { host, cookie, origin: 'https://' + host } })).statusCode).toBe(204)
  } finally {
    await prod.close()
  }
})

it('serves health and initializes WAL, FTS5 and all metadata tables idempotently', async () => {
  const response = await app.inject('/healthz')
  expect(response.statusCode).toBe(200)
  expect(healthzResponseSchema.parse(response.json()).ok).toBe(true)
  const sqlite = app.db.$client
  migrate(sqlite)
  expect(sqlite.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all()).toEqual([
    { version: 1, name: '0001_initial' },
    { version: 2, name: '0002_indexes_and_checks' },
    { version: 3, name: '0003_m2_drop_meta' },
    { version: 4, name: '0004_m2_asset_visibility_ts' },
    { version: 5, name: '0005_m3_snapshot_refs_and_gen' },
    { version: 6, name: '0006_canvas_background_and_viewport' },
    { version: 7, name: '0007_token_scopes_and_resilience' },
  ])
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").pluck().all()
  expect(indexes).toEqual(expect.arrayContaining([
    'idx_notebook_snapshots_notebook_created', 'idx_asset_refs_target', 'idx_sessions_expires_at', 'idx_drops_created_at',
    'idx_snapshot_asset_refs_asset',
  ]))
  const drop = sqlite.prepare("INSERT INTO drops(client_id, kind, status, created_at) VALUES ('a', ?, ?, 1)")
  expect(() => drop.run('invalid', 'ready')).toThrow(/CHECK constraint failed/)
  expect(() => drop.run('text', 'invalid')).toThrow(/CHECK constraint failed/)
  expect(() => sqlite.exec("INSERT INTO asset_refs VALUES ('a','invalid','b')")).toThrow(/CHECK constraint failed/)
  for (const [key, value] of Object.entries({
    journal_mode: 'wal', synchronous: 1, foreign_keys: 1, busy_timeout: 5000,
  })) expect(sqlite.pragma(key, { simple: true })).toBe(value)
  const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all()
  expect(names).toEqual(expect.arrayContaining([
    'folders', 'notebooks', 'notebook_snapshots', 'assets', 'asset_refs', 'drops',
    'snapshot_asset_refs',
    'sessions', 'api_tokens', 'settings', 'notebooks_fts', 'drops_fts',
  ]))
  sqlite.exec("INSERT INTO notebooks_fts VALUES ('a', 'title', 'canvas')")
  expect(sqlite.prepare("SELECT notebook_id FROM notebooks_fts WHERE notebooks_fts MATCH 'canvas'").pluck().get()).toBe('a')
})

it('upgrades unversioned drops atomically and preserves deleted sequence numbers', () => {
  const sqlite = new Database(':memory:')
  try {
    sqlite.exec(`
      CREATE TABLE drops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL, status TEXT NOT NULL, text_content TEXT,
        asset_id TEXT, device_label TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, deleted_at INTEGER
      );
      INSERT INTO drops (client_id, kind, status, created_at)
        VALUES ('keep', 'invalid', 'ready', 1), ('delete', 'text', 'ready', 2);
      DELETE FROM drops WHERE seq = 2;
    `)
    expect(() => migrate(sqlite)).toThrow(/CHECK constraint failed/)
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'").get()).toBeUndefined()
    expect(sqlite.prepare('SELECT kind FROM drops').pluck().get()).toBe('invalid')
    sqlite.exec("UPDATE drops SET kind = 'text'")
    migrate(sqlite)
    sqlite.exec("INSERT INTO drops (client_id, kind, status, created_at) VALUES ('new','text','ready',3)")
    expect(sqlite.prepare('SELECT seq, client_id FROM drops ORDER BY seq').all()).toEqual([
      { seq: 1, client_id: 'keep' }, { seq: 3, client_id: 'new' },
    ])
  } finally {
    sqlite.close()
  }
})

it('honors proxy configuration and supports development without configured hosts', async () => {
  for (const [value, expected] of [['true', true], ['false', false], ['loopback, 10.0.0.0/8', ['loopback', '10.0.0.0/8']]] as const) {
    expect(loadEnv({ ADMIN_PASSWORD_HASH: hash, TRUST_PROXY: value }).TRUST_PROXY).toEqual(expected)
  }
  await app.close()
  app = await buildApp({
    env: {
      NODE_ENV: 'test', DATA_DIR: dir, WEB_DIST_DIR: join(dir, 'web'), TRUST_PROXY: 'false',
      APP_DOMAIN: undefined, IMG_DOMAIN: undefined,
    },
    adminPasswordHash: hash,
  })
  const headers = { host: 'localhost:3100', 'x-forwarded-host': imageHost }
  expect((await app.inject({ url: '/canvas', headers })).body).toBe('<main>app</main>')
  expect((await app.inject({ url: '/healthz', headers })).statusCode).toBe(200)
  await app.storage.put('test', Buffer.from('dev'))
  app.db.insert(assets).values({
    id: 'test', sha256: sha256('dev'), mime: 'image/png', storageKey: 'test', originalName: 'test',
    size: 3, visibility: 'public', publicSlug: 'test', createdAt: Date.now(),
  }).run()
  expect((await app.inject({ url: '/i/test', headers })).body).toBe('dev')
  const attempt = (origin: string) => app.inject({
    method: 'POST', url: '/api/auth/login', payload: { password }, headers: { ...headers, origin },
  })
  expect((await attempt('https://img.example.com')).statusCode).toBe(403)
  expect((await attempt('http://localhost:5173')).statusCode).toBe(200)
})

describe('session authentication', () => {
  it('blocks cross-origin mutations before renewal or revocation', async () => {
    const { headers, session } = await login()
    app.db.update(sessions).set({ lastSeenAt: 0 }).run()
    const forged = { ...headers, origin: 'https://badnote.example.com', authorization: 'Bearer edg_fake' }
    for (const response of [
      await app.inject({ method: 'POST', url: '/api/tokens', headers: forged, payload: { name: 'test' } }),
      await app.inject({ method: 'DELETE', url: '/api/auth/sessions/' + session.id, headers: forged }),
      await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...headers, origin: 'null' } }),
    ]) {
      expect(response.statusCode).toBe(403)
      expect(response.json()).toEqual({ error: { code: 'FORBIDDEN_ORIGIN', message: 'Invalid request origin' } })
      expect(response.cookies).toHaveLength(0)
    }
    expect(app.db.select().from(sessions).get()?.lastSeenAt).toBe(0)
    expect(app.db.select().from(apiTokens).all()).toHaveLength(0)
  })

  it('prunes expired sessions on startup and hourly, and invalidates cookies on secret rotation', async () => {
    const active = await login()
    const expired = await login('Expired')
    app.db.update(sessions).set({ expiresAt: 0 }).where(eq(sessions.id, expired.session.id)).run()
    await app.close()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      app = await buildApp({
        env: { NODE_ENV: 'test', DATA_DIR: dir, APP_DOMAIN: host, IMG_DOMAIN: imageHost, APP_SECRET: 'rotated' },
        adminPasswordHash: hash,
      })
      expect(app.db.select({ id: sessions.id }).from(sessions).all()).toEqual([{ id: active.session.id }])
      expect((await app.inject({ url: '/api/auth/me', headers: active.headers })).statusCode).toBe(401)
      app.db.update(sessions).set({ expiresAt: Date.now() }).run()
      vi.advanceTimersByTime(3600000)
      expect(app.db.select().from(sessions).all()).toHaveLength(0)
      await app.close()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects wrong passwords and limits the eleventh login per IP', async () => {
    const attempt = () => app.inject({
      method: 'POST', url: '/api/auth/login', headers: { host }, payload: { password: 'wrong' },
    })
    for (let i = 0; i < 10; i++) {
      const denied = await attempt()
      expect(denied.statusCode).toBe(401)
      expect(denied.cookies).toHaveLength(0)
    }
    const limited = await attempt()
    expect(limited.statusCode).toBe(429)
    expect(apiErrorSchema.parse(limited.json()).error.code).toBe('RATE_LIMITED')
    expect(app.db.select().from(sessions).all()).toHaveLength(0)
  })

  it('stores a hashed 32-byte token and slides sessions only after a day', async () => {
    expect((await app.inject({ url: '/api/auth/me', headers: { host } })).statusCode).toBe(401)
    const { session, value, header, headers } = await login('Desktop', true)
    expect(header).toMatch(/HttpOnly/)
    expect(header).toMatch(/SameSite=Lax/i)
    expect(header).toMatch(/Max-Age=2592000/)
    expect(header).toMatch(/Secure/)
    expect(Buffer.from(value, 'base64url')).toHaveLength(32)
    expect(app.db.select().from(sessions).get()?.tokenHash)
      .toBe(createHmac('sha256', app.env.APP_SECRET).update(value).digest('hex'))
    const me = () => app.inject({ url: '/api/auth/me', headers })
    const first = await me()
    expect(first.json()).toEqual(session)
    expect(first.cookies).toHaveLength(0)
    const now = Date.now()
    app.db.update(sessions).set({ lastSeenAt: now - day - 1, expiresAt: now + day }).run()
    const refreshed = await me()
    expect(refreshed.cookies[0]?.value).toBe(value)
    expect(refreshed.json().expiresAt).toBeGreaterThanOrEqual(now + 30 * day)
    expect((await me()).cookies).toHaveLength(0)
    app.db.update(sessions).set({ expiresAt: now - 1 }).run()
    expect((await me()).statusCode).toBe(401)
  })

  it('lists active devices, revokes a remote device and logs out locally', async () => {
    const { headers, session } = await login()
    const phone = await login('Phone')
    const old = await login('Expired')
    app.db.update(sessions).set({ expiresAt: 0 }).where(eq(sessions.id, old.session.id)).run()
    const response = await app.inject({ url: '/api/auth/sessions', headers })
    const list = deviceListSchema.parse(response.json())
    expect(list).toHaveLength(2)
    expect(list.find(d => d.isCurrent)?.id).toBe(session.id)
    expect(response.body).not.toContain('tokenHash')
    expect((await app.inject({
      method: 'DELETE', url: '/api/auth/sessions/' + phone.session.id, headers,
    })).statusCode).toBe(204)
    expect((await app.inject({ url: '/api/auth/me', headers: phone.headers })).statusCode).toBe(401)
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers })
    expect(logout.statusCode).toBe(204)
    expect(logout.headers['set-cookie']).toContain('Max-Age=0')
    expect((await app.inject({ url: '/api/auth/me', headers })).statusCode).toBe(401)
  })
})

it('creates a one-time API token, authorizes only its bearer, then revokes it', async () => {
  const { headers } = await login()
  const url = '/api/tokens'
  expect((await app.inject({ url, headers: { host } })).statusCode).toBe(401)
  const created = await app.inject({ method: 'POST', url, headers, payload: { name: 'Upload' } })
  expect(created.statusCode).toBe(201)
  const { token, id } = createApiTokenResponseSchema.parse(created.json())
  expect(app.db.select().from(apiTokens).get()?.tokenHash).toBe(sha256(token))
  const bearer = { host, authorization: 'Bearer ' + token }
  expect((await app.inject({
    method: 'POST', url: '/api/probe', headers: { ...bearer, origin: 'https://external.example' },
  })).statusCode).toBe(200)
  const probe = () => app.inject({ url: '/api/probe', headers: bearer })
  expect((await app.inject({ url: '/api/probe', headers })).statusCode).toBe(401)
  expect((await app.inject({ url, headers: bearer })).statusCode).toBe(401)
  expect((await probe()).json()).toMatchObject({ id, scope: 'upload:public' })
  const list = await app.inject({ url, headers })
  expect(list.body).not.toContain(token)
  expect(list.body).not.toContain('tokenHash')
  expect(apiTokenInfoSchema.parse(list.json()[0]).lastUsedAt).toBeTypeOf('number')
  expect((await app.inject({ method: 'DELETE', url: url + '/' + id, headers })).statusCode).toBe(204)
  expect((await probe()).statusCode).toBe(401)
  expect(app.db.select().from(apiTokens).get()?.revokedAt).toBeTypeOf('number')
})

it('isolates the image host even with stale cookies and a forwarded hostname', async () => {
  const { headers } = await login()
  app.db.update(sessions).set({ lastSeenAt: 0 }).run()
  for (const url of ['/api/auth/me', '/', '/entry.js', '/nested', '/api/tokens']) {
    const response = await app.inject({ url, headers: { ...headers, host: imageHost } })
    expect(response.statusCode).toBe(404)
    expect(response.json().error.code).toBe('NOT_FOUND')
    expect(response.headers['set-cookie']).toBeUndefined()
  }
  const forwarded = await app.inject({ url: '/api/auth/me', headers: { ...headers, 'x-forwarded-host': imageHost } })
  expect(forwarded.statusCode).toBe(404)
  expect(app.db.select().from(sessions).get()?.lastSeenAt).toBe(0)
  const img = { host: imageHost }
  expect((await app.inject({ url: '/healthz', headers: img })).statusCode).toBe(404)
  expect((await app.inject({ method: 'HEAD', url: '/healthz', headers: img })).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: '/api/auth/login', headers: img, payload: { password } })).statusCode).toBe(404)
})

it('limits unknown and loopback hosts to the loopback GET health exception', async () => {
  for (const name of [host, '127.0.0.1:3100', 'localhost', '[::1]:3100', '::1']) {
    expect((await app.inject({ url: '/healthz', headers: { host: name } })).statusCode).toBe(200)
  }
  for (const name of ['unknown.example.com', 'localhost']) {
    const headers = { host: name }
    for (const url of ['/api/auth/me', '/api/tokens', '/entry.js', '/', '/i/photo']) {
      expect((await app.inject({ url, headers })).statusCode).toBe(404)
    }
    expect((await app.inject({ method: 'HEAD', url: '/healthz', headers })).statusCode).toBe(404)
  }
  expect((await app.inject({ url: '/healthz', headers: { host: 'unknown.example.com' } })).statusCode).toBe(404)
  for (const name of [imageHost, 'unknown.example.com']) {
    const headers = { host: name, 'x-forwarded-host': host }
    expect((await app.inject({ url: '/api/auth/me', headers })).statusCode).toBe(404)
  }
})

it('serves frontend files and falls back to the SPA only for frontend routes', async () => {
  const get = (url: string) => app.inject({ url, headers: { host } })
  expect((await get('/entry.js')).body).toBe('export {}')
  for (const path of ['/', '/canvas/123']) expect((await get(path)).body).toBe('<main>app</main>')
  for (const path of ['/api/missing', '/ws/missing', '/i/a/b']) expect((await get(path)).statusCode).toBe(404)
  expect((await app.inject({ url: '/', headers: { host: 'unknown.example.com' } })).statusCode).toBe(404)
})

describe('public assets', () => {
  const headers = { host: imageHost, cookie: 'edgeless_session=unused' }
  beforeEach(async () => {
    const files = ['original', 'preview', 'thumb']
    for (const key of files) await app.storage.put(key, Buffer.from(key))
    for (const [id, mime] of Object.entries({
      svg: 'image/svg+xml', doc: 'application/pdf', photo: 'image/jpeg', hidden: 'image/png',
    })) {
      app.db.insert(assets).values({
        id, sha256: sha256(id), mime, storageKey: 'original', originalName: id,
        size: 8, visibility: id === 'hidden' ? 'private' : 'public', publicSlug: id, createdAt: Date.now(),
        ...(id === 'photo' && { previewKey: 'preview', thumbKey: 'thumb' }),
      }).run()
    }
  })

  it('streams public variants with safe headers and no cookies, and hides private assets', async () => {
    const get = (url: string) => app.inject({ url, headers })
    const response = await get('/i/photo.webp')
    expect(response.body).toBe('preview')
    expect(response.headers).toMatchObject({
      'content-type': 'image/webp', 'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=300, must-revalidate',
      'content-security-policy': "default-src 'none'; sandbox",
    })
    expect(response.headers['set-cookie']).toBeUndefined()
    expect((await get('/i/photo?variant=thumb')).body).toBe('thumb')
    expect((await get('/i/photo?variant=preview')).body).toBe('preview')
    for (const query of ['raw=1', 'variant=raw']) {
      const raw = await get('/i/photo.webp?' + query)
      expect(raw.body).toBe('original')
      expect(raw.headers['content-type']).toBe('image/jpeg')
    }
    const head = await app.inject({ method: 'HEAD', url: '/i/photo.webp', headers })
    expect(head.body).toBe('')
    expect(head.statusCode).toBe(200)
    expect(Number(head.headers['content-length'])).toBe(7)
    for (const slug of ['svg.png', 'doc']) {
      expect((await get('/i/' + slug)).headers['content-disposition']).toBe('attachment')
    }
    for (const slug of ['hidden', 'absent']) expect((await get('/i/' + slug)).statusCode).toBe(404)
    await app.storage.delete('original')
    expect((await get('/i/svg')).statusCode).toBe(404)
  })

  it('serves images only on the image host and revalidates the resolved variant after access checks', async () => {
    const url = '/i/photo'
    for (const method of ['GET', 'HEAD'] as const) {
      for (const name of [host, 'unknown.example.com']) {
        expect((await app.inject({ method, url, headers: { host: name } })).statusCode).toBe(404)
      }
    }
    expect((await app.inject({ method: 'POST', url, headers })).statusCode).toBe(404)
    const etag = '"' + sha256('photo') + ':preview"'
    expect((await app.inject({ url, headers })).headers.etag).toBe(etag)
    const conditional = { ...headers, 'if-none-match': '"other", W/' + etag }
    for (const method of ['GET', 'HEAD'] as const) {
      const hit = await app.inject({ method, url, headers: conditional })
      expect(hit.statusCode).toBe(304)
      expect(hit.body).toBe('')
      expect(hit.headers).toMatchObject({ etag, 'cache-control': 'public, max-age=300, must-revalidate' })
    }
    const raw = await app.inject({ url: url + '?raw=1', headers: conditional })
    expect(raw.statusCode).toBe(200)
    expect(raw.headers.etag).toBe('"' + sha256('photo') + ':raw"')
    app.db.update(assets).set({ thumbKey: null }).run()
    expect((await app.inject({ url: url + '?variant=thumb', headers: conditional })).statusCode).toBe(304)
    app.db.update(assets).set({ visibility: 'private' }).run()
    expect((await app.inject({ url, headers: conditional })).statusCode).toBe(404)
  })

  it('enforces exact referer host matches and configurable empty referers', async () => {
    app.db.insert(settings).values({
      key: 'referer_whitelist', valueJson: JSON.stringify([host, ' https://BLOG.example.com/post ']), updatedAt: Date.now(),
    }).run()
    const get = (referer: string) => app.inject({ url: '/i/photo', headers: { ...headers, referer } })
    expect((await get('')).statusCode).toBe(200)
    expect((await get('https://note.example.com/page')).statusCode).toBe(200)
    const allowed = await get('https://blog.example.com/other')
    expect(allowed.statusCode).toBe(200)
    const restricted = { vary: 'Referer', 'cache-control': 'private, no-cache' }
    expect(allowed.headers).toMatchObject(restricted)
    const revalidate = (referer: string) => app.inject({
      url: '/i/photo', headers: { ...headers, referer, 'if-none-match': String(allowed.headers.etag) },
    })
    const hit = await revalidate('https://blog.example.com')
    expect(hit.statusCode).toBe(304)
    expect(hit.headers).toMatchObject(restricted)
    expect((await revalidate('https://evil.example.com')).statusCode).toBe(403)
    expect((await get('https://badnote.example.com')).statusCode).toBe(403)
    app.db.update(settings).set({ valueJson: JSON.stringify({ domains: [host], allowEmpty: false }) }).run()
    expect((await get('')).statusCode).toBe(403)
  })
})

it('shards disk objects, reports usage and rejects unsafe keys', async () => {
  const storage = app.storage
  expect(await storage.getUsageBytes()).toBe(0)
  await storage.put('abcd.png', Readable.from(['test']))
  expect(await readFile(join(dir, 'assets', 'ab', 'cd', 'abcd.png'), 'utf8')).toBe('test')
  expect(await storage.getUsageBytes()).toBe(4)
  await storage.delete('abcd.png')
  expect(await storage.head('abcd.png')).toBeNull()
  for (const key of ['../secret', '..\\secret', '..', 'a:b', 'CON', 'a/b']) {
    await expect(storage.put(key, Buffer.from(''))).rejects.toThrow()
  }
})
