import { randomBytes } from 'node:crypto'
import { z } from 'zod'

export function normalizeHostname(host: string) {
  const value = host.trim().toLowerCase()
  const ipv6 = /^\[([a-f0-9:]+)\](?::\d+)?$/.exec(value)
  if (ipv6) return ipv6[1]!
  if (value.indexOf(':') !== value.lastIndexOf(':')) return value
  return value.replace(/:\d+$/, '').replace(/\.$/, '')
}

const domain = z.string().transform(normalizeHostname).pipe(z.string().min(1)).optional()
const trustProxy = z.union([z.string(), z.boolean(), z.array(z.string())])
  .default('loopback, linklocal, uniquelocal')
  .transform(input => {
    if (typeof input !== 'string') return input
    const value = input.trim()
    if (value === 'true') return true
    if (value === 'false') return false
    return value.split(',').map(entry => entry.trim())
  })
  .pipe(z.union([z.boolean(), z.array(z.string().min(1)).min(1)]))

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  HOST: z.string().min(1).default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATA_DIR: z.string().min(1).default('./data'),
  APP_DOMAIN: domain,
  IMG_DOMAIN: domain,
  TRUST_PROXY: trustProxy,
  ADMIN_PASSWORD_HASH: z.string().regex(
    /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    'Expected an Argon2id hash from hash-password',
  ),
  APP_SECRET: z.string().optional(),
  MAX_FILE_SIZE_BYTES: z.coerce.number().int().positive().default(20971520),
  WEB_DIST_DIR: z.string().min(1).optional(),
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production') {
    if ((env.APP_SECRET?.length ?? 0) < 32) {
      ctx.addIssue({ code: 'custom', path: ['APP_SECRET'], message: 'Minimum 32 characters in production' })
    }
    for (const key of ['APP_DOMAIN', 'IMG_DOMAIN'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'Required in production' })
    }
  }
  if (env.IMG_DOMAIN && env.IMG_DOMAIN === env.APP_DOMAIN) {
    ctx.addIssue({ code: 'custom', path: ['IMG_DOMAIN'], message: 'Must differ from APP_DOMAIN' })
  }
})

export function loadEnv(input: Record<string, unknown> = process.env) {
  const env = envSchema.parse(input)
  // Host routing strips the port, but production origin validation must retain it.
  const APP_ORIGIN = env.NODE_ENV === 'production'
    ? new URL('https://' + String(input.APP_DOMAIN).trim()).origin
    : undefined
  return { ...env, APP_ORIGIN, APP_SECRET: env.APP_SECRET || randomBytes(32).toString('hex') }
}

export type Env = ReturnType<typeof loadEnv>
export type EnvInput = z.input<typeof envSchema>
