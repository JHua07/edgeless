import type { FastifyReply } from 'fastify'
import type { ApiError } from '@edgeless/shared'

export function fail(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message } } satisfies ApiError)
}

export const notFound = (reply: FastifyReply) => fail(reply, 404, 'NOT_FOUND', 'Not found')
