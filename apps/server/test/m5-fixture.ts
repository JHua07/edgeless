import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, vi } from 'vitest'
import WebSocket from 'ws'
import { buildApp, type AppOptions } from '../src/app.js'
import { hashPassword } from '../src/modules/auth/password.js'

export const host = 'app.test'
export const imageHost = 'images.test'
const password = randomUUID()
let adminPasswordHash: string
const disposers: (() => Promise<void>)[] = []

beforeAll(async () => { adminPasswordHash = await hashPassword(password) })
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

export async function fixture(apiRateLimit?: AppOptions['apiRateLimit'], options: AppOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'edgeless-m5-'))
  disposers.push(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const app = await buildApp({
    adminPasswordHash, apiRateLimit, ...options,
    env: {
      NODE_ENV: 'test', APP_DOMAIN: host, IMG_DOMAIN: imageHost, DATA_DIR: dir,
      MAX_FILE_SIZE_BYTES: 20 * 1024 * 1024, WEB_DIST_DIR: join(dir, 'missing'),
    },
  })
  disposers.push(() => app.close())
  const origin = 'https://' + host
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { host, origin }, payload: { password } })
  expect(login.statusCode).toBe(200)
  const headers = { host, origin, cookie: String(login.headers['set-cookie']).split(';')[0]! }
  const api = (method: 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers, payload })
  async function token(scope?: 'upload:public' | 'drops:write') {
    const response = await api('POST', '/api/tokens', { name: 'automation', scope })
    expect(response.json().scope).toBe(scope ?? 'upload:public')
    const { id, token } = response.json()
    return { id, auth: { host, authorization: 'Bearer ' + token } }
  }
  async function http() {
    const { address } = await lookup('localhost', { family: 4 })
    return app.listen({ host: address, port: 0 })
  }
  async function listen() {
    const base = (await http()).replace(/^http/, 'ws')
    return async (path: string) => {
      const socket = new WebSocket(base + path, { headers })
      disposers.push(async () => { socket.terminate() })
      await once(socket, 'open')
      return socket
    }
  }
  function upload(url: string, auth: Record<string, string>, bytes: Buffer, {
    filename = 'new.bin', field = 'file', boundary = true, truncate = false, multiple = false,
  } = {}) {
    const delimiter = randomUUID()
    const type = 'multipart/form-data' + (boundary ? '; boundary=' + delimiter : '')
    const prefix = '--' + delimiter + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + filename + '"\r\n\r\n'
    const suffix = truncate ? '' : '\r\n--' + delimiter + '--\r\n'
    return app.inject({
      method: 'POST', url, headers: { ...auth, 'content-type': type },
      payload: Buffer.concat([Buffer.from(prefix), bytes, ...(multiple ? [Buffer.from('\r\n' + prefix), bytes] : []), Buffer.from(suffix)]),
    })
  }
  return { app, http, dir, sql: app.db.$client, api, headers, token, listen, upload }
}
