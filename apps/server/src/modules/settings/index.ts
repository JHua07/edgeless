import { isIP } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { appSettingsSchema, updateAppSettingsRequestSchema, type AppSettings } from '@edgeless/shared'
import { normalizeHostname } from '../../config/env.js'
import type { Db } from '../../db/index.js'
import { fail } from '../../errors.js'
import { requireSession } from '../auth/guards.js'

const keys = {
  dropMaxCount: 'drop_max_count', dropMaxDays: 'drop_max_days', refererWhitelist: 'referer_whitelist',
}

export function getSettings(db: Db): AppSettings {
  const read = db.$client.prepare('SELECT value_json FROM settings WHERE key = ?').pluck()
  function value(key: string, fallback: unknown) {
    const json = read.get(key) as string | undefined
    return json === undefined ? fallback : JSON.parse(json)
  }
  const policy = value(keys.refererWhitelist, { domains: [], allowEmpty: true })
  return appSettingsSchema.parse({
    dropMaxCount: value(keys.dropMaxCount, 500), dropMaxDays: value(keys.dropMaxDays, 30),
    refererWhitelist: Array.isArray(policy) ? { domains: policy, allowEmpty: true } : { allowEmpty: true, ...policy },
  })
}

function domain(input: string) {
  if (isIP(input)) return input.toLowerCase()
  if (/[\s\\@?#%]/.test(input)) return
  const bare = input.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  if (bare.includes('/') || bare.endsWith(':')) return
  const url = URL.parse('https://' + bare)
  if (!url) return
  const host = normalizeHostname(url.hostname)
  if (isIP(host)) return host
  if (host.length <= 253 && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return host
  }
}

export function registerSettings(app: FastifyInstance) {
  const auth = { onRequest: requireSession }
  app.get('/api/settings', auth, async () => getSettings(app.db))
  app.patch('/api/settings', auth, async (request, reply) => {
    const patch = updateAppSettingsRequestSchema.parse(request.body)
    if (patch.refererWhitelist) {
      const domains = new Set<string>()
      for (const entry of patch.refererWhitelist.domains) {
        const host = domain(entry)
        if (!host) return fail(reply, 400, 'INVALID_REQUEST', 'Invalid referer domain')
        domains.add(host)
      }
      patch.refererWhitelist.domains = [...domains]
    }
    const sql = app.db.$client
    return sql.transaction(() => {
      const write = sql.prepare('INSERT INTO settings(key,value_json,updated_at) VALUES (?,?,?) ' +
        'ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at')
      for (const name of Object.keys(patch) as (keyof AppSettings)[]) {
        write.run(keys[name], JSON.stringify(patch[name]), Date.now())
      }
      return getSettings(app.db)
    })()
  })
}
