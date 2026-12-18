const CACHE_NAME = 'quick-omr-v__CACHE_VERSION__'
const PRECACHE_URLS = ["__PRECACHE_URLS__"]

self.addEventListener('install', (event) => {
  self.skipWaiting()
  const validUrls = PRECACHE_URLS.filter((u) => u && u !== '__PRECACHE_URLS__')
  if (validUrls.length === 0) return
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        validUrls.map((u) => cache.add(new Request(u, { cache: 'reload' })))
      )
    )
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  )
})

function matchFallbackHtml() {
  return caches
    .match('./index.html', { ignoreSearch: true })
    .then((r) => r || caches.match('./', { ignoreSearch: true }))
}

function networkWithTimeout(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
    fetch(req)
      .then((res) => {
        clearTimeout(timer)
        if (!res || !res.ok) {
          reject(new Error('bad_status'))
          return
        }
        const copy = res.clone()
        caches.open(CACHE_NAME).then((c) => c.put(req, copy))
        resolve(res)
      })
      .catch((err) => {
        clearTimeout(timer)
        reject(err)
      })
  })
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  if (req.mode === 'navigate') {
    event.respondWith(
      networkWithTimeout(req, 1500).catch(() =>
        matchFallbackHtml().then((cached) => cached || fetch(req))
      )
    )
    return
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached
      return fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone()
          caches.open(CACHE_NAME).then((c) => c.put(req, copy))
        }
        return res
      })
    })
  )
})
