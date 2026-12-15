// Service worker: guarda o app inteiro no aparelho (óculos / PC) para abrir SEM INTERNET.
// Página (navegação): rede primeiro (pega a versão nova), cai na salva se estiver offline.
// Demais arquivos: salvos primeiro (rápido e offline); o que vier da rede também é guardado.
const CACHE = 'teknike-vr-3';   // trocar o nome descarta o cache antigo inteiro

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const { files } = await (await fetch('precache.json', { cache: 'no-store' })).json();
    await (await caches.open(CACHE)).addAll(files);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);   // limpa versões antigas
  await self.clients.claim();
})()));

const keep = (req, res) => {
  if (res.ok && res.type === 'basic') caches.open(CACHE).then((c) => c.put(req, res.clone()));
  return res;
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/relay/')) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 4000);   // rede lenta/ausente → abre a versão salva
        const res = await fetch(req, { signal: ctl.signal });
        clearTimeout(t);
        if (res.ok) caches.open(CACHE).then((c) => c.put('./', res.clone()));
        return res;
      } catch {
        return (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }
  // arquivos com hash no nome (main-AbC123.js) nunca mudam: salvos primeiro. Os de nome fixo (modelos .glb,
  // imagens de public/) podem mudar a cada versão: rede primeiro, salvo só se estiver sem internet.
  if (/\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(url.pathname)) {   // só a raiz de /assets (saída do Vite)
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => keep(req, res))));
    return;
  }
  e.respondWith(fetch(req).then((res) => keep(req, res)).catch(async () => (await caches.match(req, { ignoreSearch: true })) || Response.error()));
});
