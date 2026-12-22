import { existsSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type { FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import { normalizeHostname } from '../../config/env.js'
import { notFound } from '../../errors.js'

const loopback = new Set(['127.0.0.1', 'localhost', '::1'])
const imageRoute = '/i/:slug'

export function isolateHosts(app: FastifyInstance) {
  const { APP_DOMAIN, IMG_DOMAIN } = app.env
  app.addHook('onRequest', async (request, reply) => {
    if (!APP_DOMAIN && !IMG_DOMAIN) return
    const host = normalizeHostname(request.host)
    // A trusted proxy must preserve Host across the application/image boundary.
    if (host !== normalizeHostname(request.headers.host ?? '')) return notFound(reply)
    const route = request.routeOptions.url
    if (host === IMG_DOMAIN) {
      if (route === imageRoute && (request.method === 'GET' || request.method === 'HEAD')) return
      return notFound(reply)
    }
    if (host === APP_DOMAIN && (!IMG_DOMAIN || route !== imageRoute)) return
    if (loopback.has(host) && route === '/healthz' && request.method === 'GET') return
    return notFound(reply)
  })
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.routeOptions.url === imageRoute || normalizeHostname(request.headers.host ?? '') === IMG_DOMAIN) {
      reply.removeHeader('set-cookie')
    }
    return payload
  })
}

const serverRoute = /^\/(api|ws|i)(\/|$)/
const reserved = /^\/(api|ws|i|assets)(\/|$)/

export async function registerWeb(app: FastifyInstance) {
  const root = app.env.WEB_DIST_DIR
    ? resolve(app.env.WEB_DIST_DIR)
    : resolve(import.meta.dirname, '../../../../web/dist')
  const hasWeb = existsSync(resolve(root, 'index.html'))
  app.setNotFoundHandler((request, reply) => {
    if (hasWeb && request.method === 'GET' &&
        !reserved.test(request.url.split('?')[0]!)) {
      reply.sendFile('index.html')
      return
    }
    return notFound(reply)
  })
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root,
      allowedPath: path => !serverRoute.test(path),
      setHeaders(reply, file) {
        const path = relative(root, file).split(sep).join('/')
        if (path === 'index.html' || path === 'sw.js' || path === 'manifest.webmanifest') {
          reply.header('Cache-Control', 'no-cache')
        } else if (/^assets\/(?:pdf-support-[^/]+\/|.*-[\w-]{6,}\.[^/]+$)/.test(path)) {
          reply.header('Cache-Control', 'public, max-age=31536000, immutable')
        }
      },
    })
  }
}
