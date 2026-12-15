import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import fs from 'node:fs';
import { ensureDevCert } from './scripts/dev-cert.mjs';

/**
 *   npm run dev       → HTTPS em todas as interfaces, porta 5173  (PC e óculos VR)
 *                         PC:    https://localhost:5173
 *                         óculos: https://<IP-do-PC>:5173      ← WebXR exige contexto seguro
 *   npm run dev:http  → HTTP em http://localhost:5174 (somente desktop; WebXR só via localhost)
 *
 * Por que HTTPS: fora de `localhost`, páginas HTTP NÃO são "contexto seguro" e o navegador do
 * óculos nem expõe `navigator.xr` → o botão mostrava "VR INDISPONÍVEL".
 */

// Permissão explícita (e mínima) para WebXR na própria origem.
const headers = { 'Permissions-Policy': 'xr-spatial-tracking=(self)' };

/** /vr-test e /webxr-test → página de diagnóstico WebXR (vr-test.html). */
const vrTestRoute = {
  name: 'vr-test-route',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/(vr-test|webxr-test)\/?(\?.*)?$/.test(req.url)) req.url = req.url.replace(/^\/(vr-test|webxr-test)\/?/, '/vr-test.html');
      next();
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && /^\/(vr-test|webxr-test)\/?(\?.*)?$/.test(req.url)) req.url = req.url.replace(/^\/(vr-test|webxr-test)\/?/, '/vr-test.html');
      next();
    });
  },
};

/** Build: gera precache.json (todos os arquivos do app + versão) para o service worker funcionar offline. */
const precacheList = {
  name: 'precache-list',
  apply: 'build',
  writeBundle(opts) {
    const dir = opts.dir;
    const files = [];
    const walk = (d, rel = '') => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel + e.name;
        if (e.isDirectory()) walk(`${d}/${e.name}`, `${r}/`);
        else if (!/^(sw.js|precache.json|vr-test.html)$/.test(r) && !r.startsWith('assets/vrtest')) files.push(r);
      }
    };
    walk(dir);
    fs.writeFileSync(`${dir}/precache.json`, JSON.stringify({ version: Date.now().toString(36), files: ['./', ...files] }));
  },
};

// Espelho VR → PC: retransmite a pose do headset (posição, rotação, timestamp) a todas as abas
// pelo WebSocket de HMR que o Vite já mantém (sem dependência nova, sem porta extra, reconexão automática).
const vrMirrorRelay = {
  name: 'vr-mirror-relay',
  configureServer(server) {
    for (const ev of ['vr:pose', 'vr:status', 'vr:state', 'vr:offer', 'vr:answer', 'vr:evlog', 'vr:join']) server.ws.on(ev, (data) => server.ws.send(ev, data));
  },
};

export default defineConfig(({ command, mode }) => {
  const useHttps = mode !== 'http';
  // certificado local só é necessário para os servidores (dev/preview), não para o build
  const cert = useHttps && command === 'serve' ? ensureDevCert({ quiet: true }) : null;
  const https = useHttps && cert ? { key: cert.key, cert: cert.cert } : undefined;
  return {
    plugins: [vrTestRoute, vrMirrorRelay, precacheList],
    server: {
      host: true,                         // 0.0.0.0 + :: — acessível pela rede local
      port: useHttps ? 5173 : 5174,
      strictPort: true,
      https,
      headers,
    },
    preview: { host: true, port: 4173, https, headers },
    // pré-empacota three + addons juntos (evita duas instâncias do Three.js no dev)
    optimizeDeps: {
      include: [
        'three',
        'three/addons/utils/BufferGeometryUtils.js',
        'three/addons/environments/RoomEnvironment.js',
        'three/addons/controls/PointerLockControls.js',
        'three/addons/webxr/XRControllerModelFactory.js',
      ],
    },
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 1500,
      rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), vrtest: resolve(import.meta.dirname, 'vr-test.html') } },
    },
  };
});
