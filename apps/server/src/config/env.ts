import { randomBytes } from 'node:crypto'
import { z } from 'zod'

export function normalizeHostname(host: string) {
  return host.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
}

const domain = z.string().trim().min(1).transform(normalizeHostname).optional()
const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  HOST: z.string().min(1).default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATA_DIR: z.string().min(1).default('./data'),
  APP_DOMAIN: domain,
  IMG_DOMAIN: domain,
  ADMIN_PASSWORD_HASH: z.string().regex(
    /^\$argon2id\$v=\d+\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    'Expected an Argon2id hash from hash-password',
  ),
  APP_SECRET: z.string().optional(),
  MAX_FILE_SIZE_BYTES: z.coerce.number().int().positive().default(20971520),
  WEB_DIST_DIR: z.string().min(1).optional(),
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production' && (env.APP_SECRET?.length ?? 0) < 32) {
    ctx.addIssue({ code: 'custom', path: ['APP_SECRET'], message: 'Minimum 32 characters in production' })
  }
  if (env.IMG_DOMAIN && env.IMG_DOMAIN === env.APP_DOMAIN) {
    ctx.addIssue({ code: 'custom', path: ['IMG_DOMAIN'], message: 'Must differ from APP_DOMAIN' })
  }
})

export function loadEnv(input: Record<string, unknown> = process.env) {
  const env = envSchema.parse(input)
  return { ...env, APP_SECRET: env.APP_SECRET || randomBytes(32).toString('hex') }
}

export type Env = ReturnType<typeof loadEnv>
