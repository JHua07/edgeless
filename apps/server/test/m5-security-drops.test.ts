import { once } from 'node:events'
import { tokenDropReceiptSchema } from '@edgeless/shared'
import { expect, it, vi } from 'vitest'
import { fixture, host, imageHost } from './m5-fixture.js'

const drops = '/api/v1/drops'
const publicUpload = '/api/v1/upload'
const bytes = Buffer.from('same bytes')
const key = { 'idempotency-key': 'automation-1' }

it('B01–B04 isolates scopes, sessions, revoked credentials and image hosts before body parsing', async () => {
  const { app, api, token, headers, sql } = await fixture()
  const publicToken = await token()
  const dropToken = await token('drops:write')
  for (const [url, valid, wrong] of [[drops, dropToken, publicToken], [publicUpload, publicToken, dropToken]] as const) {
    const post = (auth: Record<string, string | undefined>) => app.inject({ method: 'POST', url, headers: auth, payload: { text: 'test' } })
    const forbidden = await post(wrong.auth)
    expect(forbidden.statusCode).toBe(403)
    expect(forbidden.json().error.code).toBe('FORBIDDEN_SCOPE')
    const isolated = await post({ ...valid.auth, host: imageHost })
    expect(isolated.statusCode).toBe(404)
    expect(isolated.headers['set-cookie']).toBeUndefined()
    for (const auth of [{ host }, headers, { host, authorization: 'Bearer edg_bogus' }]) {
      const result = await post(auth)
      expect(result.statusCode).toBe(401)
      expect(result.json().error.code).toBe('UNAUTHORIZED')
    }
  }
  for (const [url, valid] of [[drops, dropToken], [publicUpload, publicToken]] as const) {
    expect((await api('DELETE', '/api/tokens/' + valid.id)).statusCode).toBe(204)
    const revoked = await app.inject({ method: 'POST', url, headers: valid.auth })
    expect(revoked.statusCode).toBe(401)
    expect(revoked.json().error.code).toBe('UNAUTHORIZED')
  }
  expect(sql.prepare('SELECT count(last_used_at) FROM api_tokens').pluck().get()).toBe(0)
})

it('B05 returns only the caller’s receipt when private bytes already exist', async () => {
  const { upload, token, headers, sql } = await fixture()
  const original = await upload('/api/assets', headers, bytes, { filename: 'confidential.bin' })
  expect(original.statusCode).toBe(201)
  const { auth } = await token('drops:write')
  const response = await upload(drops, auth, bytes, { filename: '../new.bin' })
  expect(response.statusCode).toBe(201)
  expect(response.json()).toEqual({
    seq: 1, kind: 'file', status: 'ready', fileName: 'new.bin', fileSize: bytes.length,
    deduplicated: true, createdAt: expect.any(Number),
  })
  expect((await upload(publicUpload, auth, bytes)).statusCode).toBe(403)
  expect(sql.prepare('SELECT original_name, visibility FROM assets').all())
    .toEqual([{ original_name: 'confidential.bin', visibility: 'private' }])
})

it('B06–B07 replays normalized text once per token without rebroadcasting or accepting conflicts', async () => {
  const { app, token, listen, sql } = await fixture()
  const { auth } = await token('drops:write')
  const socket = await (await listen())('/ws/drops')
  const events: number[] = []
  socket.on('message', data => events.push(JSON.parse(data.toString()).drop.seq))
  const post = (text: string, identity = auth, id = 'automation-1') => app.inject({
    method: 'POST', url: drops, headers: { ...identity, 'idempotency-key': id }, payload: { text },
  })
  const first = await post('  hello  ')
  expect(first.statusCode).toBe(201)
  const receipt = tokenDropReceiptSchema.parse(first.json())
  expect(receipt).toMatchObject({ kind: 'text', fileName: null, fileSize: null, deduplicated: false })
  const retry = await post('hello')
  expect(retry.statusCode).toBe(200)
  expect(retry.json()).toEqual(receipt)
  const conflict = await post('different')
  expect(conflict.statusCode).toBe(409)
  expect(conflict.json().error.code).toBe('IDEMPOTENCY_CONFLICT')
  expect(sql.prepare('SELECT text_content FROM drops').all()).toEqual([{ text_content: 'hello' }])
  const second = await post('different', (await token('drops:write')).auth)
  expect(second.statusCode).toBe(201)
  // A pong is ordered after all preceding server messages.
  const pong = once(socket, 'pong')
  socket.ping()
  await pong
  expect(events).toEqual([receipt.seq, second.json().seq])
  for (const id of ['', 'x'.repeat(129)]) expect((await post('x', auth, id)).statusCode).toBe(400)
  expect((await post('x', auth, 'x'.repeat(128))).statusCode).toBe(201)
})

it('serializes racing file retries, preserving the first dedup flag and binding both name and bytes', async () => {
  const { upload, token, sql } = await fixture()
  const headers = { ...(await token('drops:write')).auth, ...key }
  const post = () => upload(drops, headers, bytes)
  const pair = await Promise.all([post(), post()])
  expect(pair.map(r => r.statusCode).sort()).toEqual([200, 201])
  expect(pair[0]!.json()).toEqual(pair[1]!.json())
  expect(pair[0]!.json().deduplicated).toBe(false)
  expect((await post()).json()).toEqual(pair[0]!.json())
  expect((await upload(drops, headers, bytes, { filename: 'rename' })).statusCode).toBe(409)
  expect((await upload(drops, headers, Buffer.from('other'))).statusCode).toBe(409)
  for (const table of ['assets', 'drops', 'asset_refs', 'drops_fts', 'token_drop_idempotency']) {
    expect(sql.prepare('SELECT count(*) FROM ' + table).pluck().get()).toBe(1)
  }
})

it.each([drops, publicUpload])('B08 limits %s per token over a sliding window', async url => {
  const { upload, token } = await fixture({ perToken: 2, windowMs: 60_000 })
  const { auth } = await token(url === drops ? 'drops:write' : 'upload:public')
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const post = () => upload(url, auth, bytes)
  expect((await post()).statusCode).toBe(201)
  now += 30_000
  expect((await post()).statusCode).toBeLessThan(300)
  const denial = await post()
  expect(denial.statusCode).toBe(429)
  expect(denial.json().error.code).toBe('RATE_LIMITED')
  expect(denial.headers['retry-after']).toBe('30')
  now += 30_000
  expect((await post()).statusCode).toBeLessThan(300)
  expect((await post()).statusCode).toBe(429)
})

it('B08 shares the IP budget across both routes and distinct tokens', async () => {
  const { upload, token } = await fixture({ perIp: 1 })
  expect((await upload(publicUpload, (await token()).auth, bytes)).statusCode).toBe(201)
  const response = await upload(drops, (await token('drops:write')).auth, bytes)
  expect(response.statusCode).toBe(429)
  expect(response.json().error.code).toBe('RATE_LIMITED')
  expect(Number(response.headers['retry-after'])).toBeGreaterThan(0)
})

it('rejects a conflicting concurrent file before writing a second private asset', async () => {
  const { token, upload, sql } = await fixture()
  const headers = { ...(await token('drops:write')).auth, ...key }
  const responses = await Promise.all([bytes, Buffer.from('conflict')].map(data => upload(drops, headers, data)))
  expect(responses.map(r => r.statusCode).sort()).toEqual([201, 409])
  expect(sql.prepare('SELECT count(*) FROM drops').pluck().get()).toBe(1)
  expect(sql.prepare('SELECT count(*) FROM assets').pluck().get()).toBe(1)
})
