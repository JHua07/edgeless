import { createRequire } from 'node:module'
import Fastify, { type FastifyRequest } from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import rateLimit from '@fastify/rate-limit'
import { ZodError } from 'zod'
import type { HealthzResponse } from '@edgeless/shared'
import { loadEnv, type Env, type EnvInput } from './config/env.js'
import { openDatabase, type Db } from './db/index.js'
import { LocalDiskStorage, type StorageProvider } from './storage/index.js'
import { SessionSockets } from './modules/auth/sockets.js'
import { apiLimiter, type ApiRateLimit } from './modules/auth/guards.js'
import { isMultipartSyntaxError } from './modules/assets/ingest.js'
import { registerAuth } from './modules/auth/index.js'
import { isolateHosts, registerWeb } from './modules/routing/index.js'
import { registerImages } from './modules/routing/images.js'
import { registerAssets } from './modules/assets/index.js'
import { registerDrops } from './modules/drops/index.js'
import { registerBackup } from './modules/backup/index.js'
import { registerSettings } from './modules/settings/index.js'
import { registerNotebooks } from './modules/notebooks/index.js'
import { registerSearch } from './modules/search/index.js'
import { registerSync } from './modules/sync/index.js'
import { registerUnfurl } from './modules/unfurl/index.js'
import type { LookupOptions } from './modules/unfurl/ssrf.js'
import { fail } from './errors.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

declare module 'fastify' {
  interface FastifyInstance {
    env: Env
    db: Db
    storage: StorageProvider
    checkApiLimit: ReturnType<typeof apiLimiter>
    renewalIntervalMs: number
    persistDirtyRooms: () => void
  }
}

export interface AppOptions extends LookupOptions {
  env?: Partial<EnvInput>
  adminPasswordHash?: string
  apiRateLimit?: ApiRateLimit
  renewalIntervalMs?: number
  persistDelayMs?: number
  searchPersistIntervalMs?: number
  maxPersistIntervalMs?: number
  snapshotIntervalMs?: number
  maintenanceIntervalMs?: number
  storage?: StorageProvider
}

export async function buildApp(options: AppOptions = {}) {
  const input = { ...process.env, ...options.env }
  if (options.adminPasswordHash && input.NODE_ENV !== 'production') {
    input.ADMIN_PASSWORD_HASH = options.adminPasswordHash
  }
  const env = loadEnv(input)
  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    logger: env.NODE_ENV !== 'test' && {
      serializers: {
        req: (req: FastifyRequest) => ({
          method: req.method, host: req.host, version: req.headers['accept-version']?.toString(),
          remoteAddress: req.ip, remotePort: req.socket?.remotePort,
          url: req.url.replace(/(\/api\/drops\/upload\/|\/api\/search\?).*/, '$1[redacted]'),
        }),
      },
    },
  })
  const db = openDatabase(env.DATA_DIR)
  app.addHook('onClose', async () => db.$client.close())
  try {
    const prune = db.$client.prepare('DELETE FROM sessions WHERE expires_at <= ?')
    prune.run(Date.now())

    app.decorate('env', env)
    app.decorate('checkApiLimit', apiLimiter(app, options.apiRateLimit))
    app.decorate('db', db)
    app.decorate('storage', options.storage ?? new LocalDiskStorage(env.DATA_DIR))
    app.decorate('renewalIntervalMs', options.renewalIntervalMs ?? 24 * 60 * 60 * 1000)

    app.setErrorHandler((error, request, reply) => {
      if (error instanceof ZodError || isMultipartSyntaxError(error)) return fail(reply, 400, 'INVALID_REQUEST', 'Invalid request')
      const status = (error as { statusCode?: number }).statusCode ?? 500
      if (status === 413) return fail(reply, 413, 'PAYLOAD_TOO_LARGE', 'Payload too large')
      if (status === 429) return fail(reply, 429, 'RATE_LIMITED', 'Too many requests')
      if (status >= 400 && status < 500) return fail(reply, status, 'BAD_REQUEST', 'Bad request')
      request.log.error(error)
      return fail(reply, 500, 'INTERNAL_ERROR', 'Internal server error')
    })
    await app.register(cookie, { hook: false })
    // Mark upgrades before host isolation so rejected requests also close their raw socket.
    await app.register(websocket, { options: { maxPayload: 4 * 1024 * 1024 } })
    isolateHosts(app)
    await app.register(rateLimit, { global: false })
    const sockets = new SessionSockets(db)
    const sync = registerSync(app, options, sockets)
    const cleanup = setInterval(() => {
      try {
        prune.run(Date.now())
        sockets.pruneInvalidAuthSessions()
      } catch (error) {
        app.log.error(error, 'Failed to prune expired sessions')
      }
    }, 60 * 60 * 1000).unref()
    app.addHook('onClose', async () => clearInterval(cleanup))
    app.get('/healthz', async (_request, reply): Promise<HealthzResponse> => {
      reply.header('Access-Control-Allow-Origin', '*')
      reply.header('Cache-Control', 'no-store')
      return { ok: true, version, uptime: process.uptime() }
    })
    registerAuth(app, sockets)
    registerImages(app)
    app.decorate('persistDirtyRooms', () => sync.persistAllDirty())
    const drops = registerDrops(app, sockets)
    await registerAssets(app, app.persistDirtyRooms, drops)
    registerSettings(app)
    registerBackup(app, drops.prune, app.persistDirtyRooms, options.maintenanceIntervalMs)
    registerNotebooks(app, sync)
    registerSearch(app, app.persistDirtyRooms, options.searchPersistIntervalMs)
    registerUnfurl(app, env.NODE_ENV === 'test' ? options : {})
    await registerWeb(app)
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
