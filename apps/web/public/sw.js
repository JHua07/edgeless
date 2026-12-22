const staticCache = 'edgeless-static-v2'
const shareDatabase = 'edgeless-share-target'
const pendingShares = 'pending'
const MiB = 1024 * 1024
const maxShareAge = 24 * 60 * 60 * 1000
const textHeaders = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cachesToDelete = (await caches.keys()).filter(key => key.startsWith('edgeless-static-') && key !== staticCache)
    await Promise.all(cachesToDelete.map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

function openShareDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(shareDatabase, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(pendingShares, { autoIncrement: true })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

async function acceptShare(request) {
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site' || request.mode !== 'navigate') {
    return new Response('无法接收此来源的分享。', { status: 403, headers: textHeaders })
  }

  try {
    const form = await request.formData()
    const fields = ['title', 'text', 'url'].map(name => form.get(name)).filter(value => typeof value === 'string')
    const text = fields.filter(value => value.length).join('\n')
    if (text.length > 200_000) {
      return new Response('分享的标题、文本和链接合计超过 200,000 字符。', { status: 413, headers: textHeaders })
    }

    const id = crypto.randomUUID()
    const items = text.trim() ? [{ clientId: `${id}:text`, kind: 'text', text }] : []
    const rejectedFiles = []
    let skippedFiles = 0
    let fileCount = 0
    let totalSize = 0
    for (const file of form.getAll('files')) {
      if (!(file instanceof File) || !file.name) continue
      if (file.size > 20 * MiB) rejectedFiles.push(file.name)
      else if (fileCount >= 10 || totalSize + file.size > 50 * MiB) skippedFiles++
      else {
        items.push({ clientId: `${id}:file:${fileCount}`, kind: 'file', file })
        fileCount++
        totalSize += file.size
      }
    }
    if (!items.length && !rejectedFiles.length && !skippedFiles) {
      return new Response('没有可导入的分享内容。', { status: 400, headers: textHeaders })
    }

    const createdAt = Date.now()
    let full = false
    const database = await openShareDatabase()
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(pendingShares, 'readwrite')
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error)
        const store = transaction.objectStore(pendingShares)
        let count = 0
        const scan = store.openCursor()
        scan.onsuccess = () => {
          const cursor = scan.result
          if (!cursor) {
            full = count >= 10
            if (!full) store.add({ id, createdAt, items, rejectedFiles, skippedFiles }, id)
            return
          }
          if (cursor.value.createdAt < createdAt - maxShareAge) cursor.delete()
          else count++
          cursor.continue()
        }
      })
    } finally {
      database.close()
    }
    if (full) return new Response('待导入分享已满，请先处理已有分享。', { status: 429, headers: textHeaders })
    return Response.redirect(new URL('/?shared=1', self.location.origin), 303)
  } catch {
    return new Response('无法保存共享内容，请返回并重试。', {
      status: 500, headers: textHeaders,
    })
  }
}

async function loadStatic(request) {
  const cache = await caches.open(staticCache).catch(() => null)
  const cached = await cache?.match(request).catch(() => undefined)
  if (cached) return cached
  const response = await fetch(request)
  const cacheControl = response.headers.get('Cache-Control') ?? ''
  if (response.ok && !response.redirected && !/\bhtml\b/i.test(response.headers.get('Content-Type') ?? '')
    && !/(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl)) {
    await cache?.put(request, response.clone()).catch(() => {})
  }
  return response
}

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(acceptShare(request))
  } else if (request.method === 'GET' && request.mode !== 'navigate' && !request.headers.has('Range')
    && (/^\/assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/i.test(url.pathname)
      || /^\/assets\/pdf-support-[^/]+\/(?:cmaps|standard_fonts|wasm|iccs)\/[\w.-]+$/.test(url.pathname))
    && !/\.html?$/i.test(url.pathname)) {
    event.respondWith(loadStatic(request))
  }
})
