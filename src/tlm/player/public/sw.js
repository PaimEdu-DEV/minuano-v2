/* All URLs are relative to this package: supports deployment below any prefix. */
const scope = self.registration.scope
const prefix = `teknike-factory:${scope}:`
let cacheName
async function currentCache() {
  if (cacheName) return cacheName
  const keys = await caches.keys()
  return keys.filter(key => key.startsWith(prefix)).pop()
}
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const manifest = await (await fetch(new URL('offline-manifest.json', scope), { cache: 'no-store' })).json()
    // Scenario is exported separately; include its content in the cache identity.
    const scenario = await fetch(new URL('scenario.json', scope), { cache: 'no-store' })
    if (!scenario.ok) throw new Error('Cenário ausente')
    const digest = await crypto.subtle.digest('SHA-256', await scenario.clone().arrayBuffer())
    const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
    cacheName = `${prefix}${manifest.version}:${hash}`
    const cache = await caches.open(cacheName)
    try {
      await cache.addAll(manifest.files.filter(file => file !== 'scenario.json').map(file => new URL(file, scope).href))
      await cache.put(new URL('scenario.json', scope), scenario)
    } catch (error) { await caches.delete(cacheName); throw error }
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const name = await currentCache()
    for (const key of await caches.keys()) if (key.startsWith(prefix) && key !== name) await caches.delete(key)
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(scope)) return
  event.respondWith((async () => {
    const name = await currentCache(), cache = name && await caches.open(name)
    const url = new URL(event.request.url)
    if (event.request.mode === 'navigate' || url.pathname.endsWith('/scenario.json')) {
      try { return await fetch(event.request) } catch {
        const cached = cache && await cache.match(event.request.mode === 'navigate' ? new URL('index.html', scope) : event.request)
        return cached || new Response('Pacote offline indisponível', { status: 503 })
      }
    }
    return (cache && await cache.match(event.request)) || fetch(event.request)
  })())
})
