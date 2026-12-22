import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import { createApiTokenRequestSchema, loginRequestSchema } from '@edgeless/shared'
import type { ApiTokenInfo, SessionInfo } from '@edgeless/shared'
import { sessions, apiTokens } from '../../db/schema.js'
import { fail, notFound } from '../../errors.js'
import { verifyPassword } from './password.js'
import type { NotebookSyncManager } from '../sync/index.js'
import {
  apiTokenDigest, generateToken, lifetimeSeconds, requireOrigin, requireSession, sessionCookie, sessionDigest,
} from './guards.js'

export { requireApiToken, requireSession } from './guards.js'

type IdRoute = { Params: { id: string } }

export function registerAuth(app: FastifyInstance, sync: NotebookSyncManager) {
  const { db } = app
  const protectedRoute = { onRequest: requireSession }
  app.decorateRequest('session', null)
  app.decorateRequest('apiToken', null)

  app.post('/api/auth/login', {
    onRequest: requireOrigin,
    config: { rateLimit: { max: 10, timeWindow: 15 * 60 * 1000 } },
  }, async (request, reply) => {
    const { password, deviceLabel } = loginRequestSchema.parse(request.body)
    if (!await verifyPassword(app.env.ADMIN_PASSWORD_HASH, password)) {
      return fail(reply, 401, 'INVALID_PASSWORD', 'Invalid password')
    }
    const token = generateToken()
    const now = Date.now()
    const session: SessionInfo = {
      id: randomUUID(), deviceLabel: deviceLabel ?? 'Browser',
      userAgent: request.headers['user-agent'] ?? '', ip: request.ip,
      createdAt: now, lastSeenAt: now, expiresAt: now + lifetimeSeconds * 1000,
    }
    db.insert(sessions).values({ ...session, tokenHash: sessionDigest(app.env.APP_SECRET, token) }).run()
    sessionCookie(request, reply, token)
    return session
  })

  app.get('/api/auth/me', protectedRoute, async request => request.session)
  app.post('/api/auth/logout', protectedRoute, async (request, reply) => {
    db.delete(sessions).where(eq(sessions.id, request.session!.id)).run()
    sync.disconnectAuthSession(request.session!.id)
    sessionCookie(request, reply, '')
    return reply.code(204).send()
  })
  app.get('/api/auth/sessions', protectedRoute, async request => {
    const rows = db.query.sessions.findMany({
      columns: { tokenHash: false }, where: gt(sessions.expiresAt, Date.now()),
      orderBy: desc(sessions.lastSeenAt),
    }).sync()
    return rows.map(row => ({ ...row, isCurrent: row.id === request.session!.id }))
  })
  app.delete<IdRoute>('/api/auth/sessions/:id', protectedRoute, async (request, reply) => {
    const { id } = request.params
    if (!db.delete(sessions).where(eq(sessions.id, id)).run().changes) return notFound(reply)
    sync.disconnectAuthSession(id)
    if (id === request.session!.id) sessionCookie(request, reply, '')
    return reply.code(204).send()
  })

  app.get('/api/tokens', protectedRoute, async () => db.query.apiTokens.findMany({
    columns: { tokenHash: false }, orderBy: desc(apiTokens.createdAt),
  }).sync())
  app.post('/api/tokens', protectedRoute, async (request, reply) => {
    const { name } = createApiTokenRequestSchema.parse(request.body)
    const token = 'edg_' + generateToken()
    const info: ApiTokenInfo = {
      id: randomUUID(), name, scope: 'upload:public',
      lastUsedAt: null, createdAt: Date.now(), revokedAt: null,
    }
    db.insert(apiTokens).values({ ...info, tokenHash: apiTokenDigest(token) }).run()
    return reply.header('Cache-Control', 'no-store').code(201).send({ ...info, token })
  })
  app.delete<IdRoute>('/api/tokens/:id', protectedRoute, async (request, reply) => {
    const result = db.update(apiTokens).set({ revokedAt: Date.now() })
      .where(and(eq(apiTokens.id, request.params.id), isNull(apiTokens.revokedAt))).run()
    return result.changes ? reply.code(204).send() : notFound(reply)
  })
}
