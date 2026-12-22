import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { ApiTokenInfo, SessionInfo } from '@edgeless/shared'
import { sessions, apiTokens } from '../../db/schema.js'
import { fail } from '../../errors.js'
import { normalizeHostname } from '../../config/env.js'

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionInfo | null
    apiToken: ApiTokenInfo | null
  }
}

export const cookieName = 'edgeless_session'
export const lifetimeSeconds = 30 * 24 * 60 * 60
export const generateToken = () => randomBytes(32).toString('base64url')
export const sessionDigest = (secret: string, token: string) =>
  createHmac('sha256', secret).update(token).digest('hex')
// Independently revocable API tokens survive session secret rotation.
export const apiTokenDigest = (token: string) => createHash('sha256').update(token).digest('hex')

const mutations = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function validOrigin(request: FastifyRequest) {
  const { APP_DOMAIN, NODE_ENV } = request.server.env
  const { origin, referer } = request.headers
  const source = origin ?? referer
  if (source === undefined) return NODE_ENV !== 'production'
  const url = URL.parse(source)
  if (!url || url.username || url.password) return false
  if (origin !== undefined && (url.pathname !== '/' || url.search || url.hash)) return false
  if (NODE_ENV === 'production') return url.origin === request.server.env.APP_ORIGIN && url.protocol === 'https:'
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  return normalizeHostname(url.hostname) === (APP_DOMAIN ?? normalizeHostname(request.host))
}

export async function requireOrigin(request: FastifyRequest, reply: FastifyReply) {
  if ((request.ws || mutations.has(request.method)) && !validOrigin(request)) {
    return fail(reply, 403, 'FORBIDDEN_ORIGIN', 'Invalid request origin')
  }
}

export function sessionCookie(request: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(cookieName, token, {
    path: '/', httpOnly: true, sameSite: 'lax',
    secure: request.server.env.NODE_ENV === 'production' || request.protocol === 'https',
    maxAge: token ? lifetimeSeconds : 0,
  })
}

const unauthorized = (reply: FastifyReply) =>
  fail(reply, 401, 'UNAUTHORIZED', 'Authentication required')

export async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const { db, env, renewalIntervalMs } = request.server
  const token = request.server.parseCookie(request.headers.cookie ?? '')[cookieName]
  if (!token) return unauthorized(reply)
  await requireOrigin(request, reply)
  if (reply.sent) return
  const now = Date.now()
  const row = db.query.sessions.findFirst({
    columns: { tokenHash: false },
    where: and(eq(sessions.tokenHash, sessionDigest(env.APP_SECRET, token)), gt(sessions.expiresAt, now)),
  }).sync()
  if (!row) return unauthorized(reply)
  if (now - row.lastSeenAt >= renewalIntervalMs) {
    const renewal = { lastSeenAt: now, expiresAt: now + lifetimeSeconds * 1000 }
    db.update(sessions).set(renewal).where(eq(sessions.id, row.id)).run()
    Object.assign(row, renewal)
    sessionCookie(request, reply, token)
  }
  request.session = row
}

export async function requireApiToken(request: FastifyRequest, reply: FastifyReply) {
  const token = /^Bearer (edg_[\w-]+)$/i.exec(request.headers.authorization ?? '')?.[1]
  if (!token) return unauthorized(reply)
  const { db } = request.server
  const row = db.query.apiTokens.findFirst({
    columns: { tokenHash: false },
    where: and(eq(apiTokens.tokenHash, apiTokenDigest(token)), isNull(apiTokens.revokedAt),
      eq(apiTokens.scope, 'upload:public')),
  }).sync()
  if (!row) return unauthorized(reply)
  row.lastUsedAt = Date.now()
  db.update(apiTokens).set({ lastUsedAt: row.lastUsedAt }).where(eq(apiTokens.id, row.id)).run()
  request.apiToken = row
}
