import { createHash, randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, gt, isNull } from 'drizzle-orm'
import type { ApiTokenInfo, SessionInfo } from '@edgeless/shared'
import { sessions, apiTokens } from '../../db/schema.js'
import { fail } from '../../errors.js'

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionInfo | null
    apiToken: ApiTokenInfo | null
  }
}

export const cookieName = 'edgeless_session'
export const lifetimeSeconds = 30 * 24 * 60 * 60
export const generateToken = () => randomBytes(32).toString('base64url')
export const digest = (token: string) => createHash('sha256').update(token).digest('hex')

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
  const { db, renewalIntervalMs } = request.server
  const token = request.server.parseCookie(request.headers.cookie ?? '')[cookieName]
  if (!token) return unauthorized(reply)
  const now = Date.now()
  const row = db.query.sessions.findFirst({
    columns: { tokenHash: false },
    where: and(eq(sessions.tokenHash, digest(token)), gt(sessions.expiresAt, now)),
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
    where: and(eq(apiTokens.tokenHash, digest(token)), isNull(apiTokens.revokedAt),
      eq(apiTokens.scope, 'upload:public')),
  }).sync()
  if (!row) return unauthorized(reply)
  row.lastUsedAt = Date.now()
  db.update(apiTokens).set({ lastUsedAt: row.lastUsedAt }).where(eq(apiTokens.id, row.id)).run()
  request.apiToken = row
}
