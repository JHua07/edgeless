import { Resolver } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'

const blocked = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16],
  ['fec0::', 10], ['100::', 64], ['2001::', 23],
] as const) blocked.addSubnet(network, prefix, 'ipv6')

export function isBlockedIp(ip: string) {
  // BlockList checks IPv4 rules against both dotted and hex IPv4-mapped IPv6.
  const family = isIP(ip)
  return !family || blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4')
}

export class UrlError extends Error {
  constructor(readonly code: 'INVALID_URL' | 'SSRF_BLOCKED') {
    super(code === 'INVALID_URL' ? 'Invalid URL' : 'Blocked address')
  }
}

export function parseUrl(value: string, base?: URL) {
  const url = URL.parse(value, base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port === '0') {
    throw new UrlError('INVALID_URL')
  }
  return url
}

export interface LookupOptions {
  dnsLookup?: (hostname: string, options: { all: true, signal: AbortSignal }) => Promise<LookupAddress[]>
  /** Exact mock hostname, never an IP literal. Only supplied by buildApp in tests. */
  allowPrivateIpsForTest?: string
}

// Use a dedicated resolver so cancelling a lookup cannot affect other requests.
async function lookupAll(hostname: string, { signal }: { signal: AbortSignal }) {
  const resolver = new Resolver()
  const cancel = () => resolver.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const results = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)])
    return results.flatMap((result, i) => result.status === 'fulfilled'
      ? result.value.map(address => ({ address, family: i === 0 ? 4 : 6 })) : [])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function resolve(hostname: string, options: LookupOptions, signal: AbortSignal) {
  signal.throwIfAborted()
  const family = isIP(hostname)
  const resolveAll = options.dnsLookup ?? lookupAll
  const addresses = family ? [{ address: hostname, family }] : await resolveAll(hostname, { all: true, signal })
  if (!addresses.length) throw new Error('No DNS results')
  if ((family || hostname !== options.allowPrivateIpsForTest) && addresses.some(a => isBlockedIp(a.address))) {
    throw new UrlError('SSRF_BLOCKED')
  }
  return addresses[0]!
}

async function open(url: URL, signal: AbortSignal, options: LookupOptions) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const { address, family } = await resolve(hostname, options, signal)
  signal.throwIfAborted()
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise<IncomingMessage>((accept, reject) => {
    // No pooled sockets or second DNS lookup. Preserve the URL's authority for Host and TLS.
    const req = request(url, {
      signal, agent: false, family,
      servername: isIP(hostname) ? undefined : hostname,
      lookup: (_name, _options, done) => done(null, address, family),
      headers: { Host: url.host, 'Accept-Encoding': 'identity' },
    }, accept)
    req.on('error', reject)
    req.end()
  })
}

const redirects = new Set([301, 302, 303, 307, 308])

async function download(url: URL, html: boolean, signal: AbortSignal, options: LookupOptions) {
  const limit = (html ? 2 : 5) * 1024 * 1024
  for (let hop = 0; ; hop++) {
    const response = await open(url, signal, options)
    try {
      const status = response.statusCode ?? 0
      if (redirects.has(status) && response.headers.location && hop < 3) {
        url = parseUrl(response.headers.location, url)
        continue
      }
      if (status < 200 || status >= 300) throw new Error('Unexpected response')
      const contentType = response.headers['content-type'] ?? ''
      const mime = contentType.split(';')[0]?.trim().toLowerCase()
      if (html && mime !== 'text/html' && mime !== 'application/xhtml+xml') throw new Error('Expected HTML')
      if (Number(response.headers['content-length']) > limit) throw new Error('Response too large')
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of response) {
        size += chunk.length
        if (size > limit) throw new Error('Response too large')
        chunks.push(chunk)
      }
      return { url, contentType, bytes: Buffer.concat(chunks, size) }
    } finally {
      response.destroy()
    }
  }
}

export async function guardedFetch(url: URL, kind: 'html' | 'image', options: LookupOptions, client?: AbortSignal) {
  // The entire redirect chain, including DNS, shares one deadline.
  const html = kind === 'html'
  const timeout = AbortSignal.timeout(html ? 5000 : 3000)
  const signal = client ? AbortSignal.any([client, timeout]) : timeout
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => { abort = () => reject(signal.reason) })
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([download(url, html, signal, options), cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
