import { createRequire } from 'node:module'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import { ZodError } from 'zod'
import type { HealthzResponse } from '@edgeless/shared'
import { loadEnv, type Env, type EnvInput } from './config/env.js'
import { openDatabase, type Db } from './db/index.js'
import { LocalDiskStorage, type StorageProvider } from './storage/index.js'
import { registerAuth } from './modules/auth/index.js'
import { isolateHosts, registerWeb } from './modules/routing/index.js'
import { registerImages } from './modules/routing/images.js'
import { fail } from './errors.js'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

declare module 'fastify' {
  interface FastifyInstance {
    env: Env
    db: Db
    storage: StorageProvider
    renewalIntervalMs: number
  }
}

export interface AppOptions {
  env?: Partial<EnvInput>
  adminPasswordHash?: string
  renewalIntervalMs?: number
  storage?: StorageProvider
}

export async function buildApp(options: AppOptions = {}) {
  const input = { ...process.env, ...options.env }
  if (options.adminPasswordHash && input.NODE_ENV !== 'production') {
    input.ADMIN_PASSWORD_HASH = options.adminPasswordHash
  }
  const env = loadEnv(input)
  const app = Fastify({ trustProxy: env.TRUST_PROXY })
  const db = openDatabase(env.DATA_DIR)
  app.addHook('onClose', async () => db.$client.close())
  try {
    const prune = db.$client.prepare('DELETE FROM sessions WHERE expires_at <= ?')
    prune.run(Date.now())
    const cleanup = setInterval(() => {
      try {
        prune.run(Date.now())
      } catch (error) {
        app.log.error(error, 'Failed to prune expired sessions')
      }
    }, 60 * 60 * 1000).unref()
    app.addHook('onClose', async () => clearInterval(cleanup))

    app.decorate('env', env)
    app.decorate('db', db)
    app.decorate('storage', options.storage ?? new LocalDiskStorage(env.DATA_DIR))
    app.decorate('renewalIntervalMs', options.renewalIntervalMs ?? 24 * 60 * 60 * 1000)

    app.setErrorHandler((error, request, reply) => {
      if (error instanceof ZodError) return fail(reply, 400, 'INVALID_REQUEST', 'Invalid request')
      const status = (error as { statusCode?: number }).statusCode ?? 500
      if (status === 429) return fail(reply, 429, 'RATE_LIMITED', 'Too many requests')
      if (status >= 400 && status < 500) return fail(reply, status, 'BAD_REQUEST', 'Bad request')
      request.log.error(error)
      return fail(reply, 500, 'INTERNAL_ERROR', 'Internal server error')
    })
    await app.register(cookie, { hook: false })
    isolateHosts(app)
    await app.register(rateLimit, { global: false })
    app.get('/healthz', async (): Promise<HealthzResponse> => ({ ok: true, version, uptime: process.uptime() }))
    registerAuth(app)
    registerImages(app)
    await registerWeb(app)
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
