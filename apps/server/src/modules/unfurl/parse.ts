import { parseUrl } from './ssrf.js'

const headLimit = 256 * 1024

export function decodeHead(bytes: Buffer, contentType: string) {
  const head = bytes.subarray(0, headLimit)
  const charset = /;\s*charset\s*=\s*["']?([\w.-]+)/i.exec(contentType)?.[1] ??
    /<meta\s+[^<>]*?\bcharset\s*=\s*["']?([\w.-]+)/i.exec(head.subarray(0, 4096).toString('latin1'))?.[1]
  try {
    return new TextDecoder(charset).decode(head)
  } catch {
    return head.toString('utf8')
  }
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function decode(value: string) {
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (raw, key: string) => {
    if (!key.startsWith('#')) return entities[key.toLowerCase()]!
    const code = key[1]?.toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code) : raw
  }).trim()
}

function absolute(value: string, base: URL) {
  if (!value || value.length > 2048) return ''
  try {
    return parseUrl(value, base).href
  } catch {
    return ''
  }
}

export function parseMetadata(html: string, base: URL) {
  html = html.slice(0, headLimit)
  const fields = new Map<string, string>()
  const wanted = new Set([
    'og:title', 'twitter:title', 'og:description', 'twitter:description', 'description',
    'og:site_name', 'og:image', 'twitter:image',
  ])
  let title = ''
  // Scan once, respecting quoted ">" and skipping raw text and comments.
  const tag = /<!--|<(\/?[a-z][\w:-]*)\b/gi
  const attribute = /[^\s=/>]+/y
  const space = /\s*/y
  const unquoted = /[^\s>]*/y
  let attributesLeft = 1024
  let match
  scan: for (let count = 0; count < 200 && (match = tag.exec(html)); count++) {
    if (!match[1]) {
      const end = html.indexOf('-->', tag.lastIndex)
      if (end < 0) break
      tag.lastIndex = end + 3
      continue
    }
    const name = match[1].toLowerCase()
    if (name === '/head' || name === 'body') break
    const attrs = new Map<string, string>()
    let i = tag.lastIndex
    function whitespace() {
      space.lastIndex = i
      space.test(html)
      i = space.lastIndex
    }
    // Bound work even on a single malformed tag with thousands of attributes.
    while (i < html.length) {
      whitespace()
      if (html[i] === '>') break
      if (--attributesLeft < 0) break scan
      attribute.lastIndex = i
      const key = attribute.exec(html)?.[0].toLowerCase()
      if (!key) { i++; continue }
      i = attribute.lastIndex
      whitespace()
      if (html[i] !== '=') continue
      i++
      whitespace()
      const quote = html[i]
      let value
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, i + 1)
        if (end < 0) { i = html.length; break }
        value = html.slice(i + 1, end)
        i = end + 1
      } else {
        unquoted.lastIndex = i
        value = unquoted.exec(html)![0]
        i = unquoted.lastIndex
      }
      if (name === 'meta' && ['property', 'name', 'content'].includes(key)) {
        attrs.set(key, value.slice(0, 4096).trim())
      }
    }
    tag.lastIndex = i + 1
    if (name === 'script' || name === 'style' || name === 'title') {
      const close = new RegExp('</' + name + '\\s*>', 'ig')
      close.lastIndex = tag.lastIndex
      const end = close.exec(html)
      if (!end) break
      if (name === 'title' && !title) title = html.slice(tag.lastIndex, Math.min(end.index, tag.lastIndex + 4096)).trim()
      tag.lastIndex = close.lastIndex
    } else if (name === 'meta') {
      const key = (attrs.get('property') || attrs.get('name'))?.slice(0, 64).toLowerCase()
      const content = attrs.get('content')
      if (key && wanted.has(key) && content && !fields.has(key)) fields.set(key, content)
    }
  }
  // Decode only the selected values, never every repeated or irrelevant tag.
  return {
    title: decode(fields.get('og:title') || fields.get('twitter:title') || title || base.hostname).slice(0, 200),
    description: decode(fields.get('og:description') || fields.get('twitter:description') ||
      fields.get('description') || '').slice(0, 500),
    siteName: decode(fields.get('og:site_name') || base.hostname).slice(0, 100),
    image: absolute(decode(fields.get('og:image') || fields.get('twitter:image') || ''), base),
    faviconUrl: '',
  }
}
