import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import { normalizeHostname } from '../../config/env.js'
import { notFound } from '../../errors.js'

function imageHost(request: FastifyRequest) {
  const image = request.server.env.IMG_DOMAIN
  return image && (normalizeHostname(request.host) === image ||
    normalizeHostname(request.headers.host ?? '') === image)
}

export function isolateHosts(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (!imageHost(request)) return
    const route = request.routeOptions.url
    if (route === '/healthz' && request.method === 'GET') return
    if (route === '/i/:slug' && ['GET', 'HEAD'].includes(request.method)) return
    return notFound(reply)
  })
  app.addHook('onSend', async (request, reply, payload) => {
    if (imageHost(request)) reply.removeHeader('set-cookie')
    return payload
  })
}

const reserved = /^\/(api|ws|i)(\/|$)/

export async function registerWeb(app: FastifyInstance) {
  const root = app.env.WEB_DIST_DIR
    ? resolve(app.env.WEB_DIST_DIR)
    : resolve(import.meta.dirname, '../../../../web/dist')
  const hasWeb = existsSync(resolve(root, 'index.html'))
  const allowedHost = (request: FastifyRequest) =>
    !imageHost(request) && (!app.env.APP_DOMAIN || normalizeHostname(request.host) === app.env.APP_DOMAIN)

  app.setNotFoundHandler((request, reply) => {
    if (hasWeb && request.method === 'GET' && allowedHost(request) &&
        !reserved.test(request.url.split('?')[0]!)) {
      return reply.sendFile('index.html')
    }
    return notFound(reply)
  })
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root,
      allowedPath: (path, _root, request) => allowedHost(request) && !reserved.test(path),
    })
  }
}
