// KIT OFFLINE VIBRA VR — servidor do notebook (VibraVR.exe). Sem internet, sem Wi-Fi, só o CABO USB.
// 1. Serve o app em http://localhost:5175 (notebook)
// 2. Óculos no USB: "adb reverse" leva a porta 5175 pelo cabo → o óculos abre http://localhost:5175
//    (localhost = contexto seguro: WebXR funciona sem HTTPS e sem rede nenhuma)
// 3. Espelho: cada óculos publica as poses na SUA sala (POST) e o notebook recebe por EventSource, pelo
//    mesmo cabo — o espelho do óculos abre sozinho no notebook quando ele entra no VR
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync, exec } = require('node:child_process');

const PORT = 5175;
const NOME = 'VibraVR';
// VibraVR.exe é um arquivo só: app e adb vão embutidos e são extraídos em %LOCALAPPDATA%\VibraVR
const sea = (() => { try { return require('node:sea'); } catch { return null; } })();
const IS_SEA = !!sea?.isSea?.();
const ROOT = process.env.KIT_ROOT || (IS_SEA ? path.join(process.env.LOCALAPPDATA || path.dirname(process.execPath), NOME) : path.dirname(process.execPath));
const APP = path.join(ROOT, 'app');
const ADB = path.join(ROOT, 'adb', 'adb.exe');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
const log = (t) => console.log(`[${new Date().toLocaleTimeString()}] ${t}`);
const openPC = (u) => process.env.KIT_TEST || exec(`start "" "${u}"`);

function extract() {
  if (!IS_SEA) return;
  const man = JSON.parse(Buffer.from(sea.getAsset('manifest.json')).toString());
  const stampFile = path.join(ROOT, 'versao.txt');
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === man.stamp) return;
  log('Preparando o programa neste notebook (1ª vez)...');
  // adb de uma versão anterior ainda aberto prende o adb.exe: encerra antes de substituir
  try { if (fs.existsSync(ADB)) execFileSync(ADB, ['kill-server'], { timeout: 5000, stdio: 'ignore' }); } catch { /* sem adb rodando */ }
  try { execFileSync('taskkill', ['/IM', 'adb.exe', '/F'], { stdio: 'ignore' }); } catch { /* nenhum */ }
  try { fs.rmSync(APP, { recursive: true, force: true }); } catch { /* arquivo em uso: sobrescreve abaixo */ }
  for (const f of man.files) {
    const dst = path.join(ROOT, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    try { fs.writeFileSync(dst, Buffer.from(sea.getAsset(f))); }
    catch (e) { if (!fs.existsSync(dst)) throw e; log(`  (mantido ${f}: em uso)`); }
  }
  fs.writeFileSync(stampFile, man.stamp);
}

// ── espelho: salas e retransmissão (tudo local) ──
const rooms = new Map();   // sala → conjunto de respostas SSE
const opened = new Set();  // salas cujo espelho já foi aberto no notebook
function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const relay = url.pathname.match(/\/relay\/([^/]+)$/);
  if (relay) {
    const room = decodeURIComponent(relay[1]);
    if (!rooms.has(room)) rooms.set(room, new Set());
    const subs = rooms.get(room);
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        for (const s of subs) s.write(`data: ${body}\n\n`);
        res.end();
        if (!opened.has(room) && body.includes('"vr:pose"')) {
          opened.add(room);
          openPC(`http://localhost:${PORT}/?sala=${encodeURIComponent(room)}&espelho=1`);
          log(`Óculos ${room} em VR — espelho aberto no notebook`);
        }
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': ok\n\n');
    res.socket?.setNoDelay?.(true);   // sem atraso de Nagle: cada pose sai na hora
    subs.add(res);
    req.on('close', () => subs.delete(res));
    return;
  }
  let file = path.join(APP, decodeURIComponent(url.pathname));
  if (!file.startsWith(APP)) return res.writeHead(403).end();
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  const head = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Permissions-Policy': 'xr-spatial-tracking=(self)', 'Cache-Control': 'no-cache' };
  if (file.endsWith('.html')) {   // marca o app como servido pelo kit (espelho pelo notebook, não pela internet)
    res.writeHead(200, head);
    return res.end(fs.readFileSync(file, 'utf8').replace('<head>', '<head><script>window.TEKNIKE_LOCAL=1</script>'));
  }
  res.writeHead(200, head);
  fs.createReadStream(file).pipe(res);
}
setInterval(() => { for (const subs of rooms.values()) for (const s of subs) s.write(': ping\n\n'); }, 15000);

const bye = () => process.exit();
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
process.on('SIGHUP', bye);   // janela fechada no X
process.on('exit', () => {
  try { if (fs.existsSync(ADB)) execFileSync(ADB, ['kill-server'], { timeout: 4000 }); } catch { /* sem adb */ }
});

// ── óculos no USB: porta pelo cabo + abre a fábrica no navegador do óculos ──
const adb = (...args) => new Promise((ok) => execFile(ADB, args, { timeout: 15000 }, (e, out) => ok(e ? '' : String(out))));
const ready = new Set();
const busy = new Set();
const awake = new Map();   // serial → último estado (o Quest ignora abrir página enquanto dorme)
const openOn = (addr) => adb('-s', addr, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `http://localhost:${PORT}/?vr=1`, 'com.oculus.browser');
async function watchWake(addr, serial) {
  const st = /mWakefulness=Awake/.test(await adb('-s', addr, 'shell', 'dumpsys', 'power'));
  const was = awake.get(serial);
  awake.set(serial, st);
  if (st && was === false) {   // acabou de acordar (colocou o óculos): reabre a fábrica nele
    await adb('-s', addr, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`);
    await openOn(addr);
    log(`Óculos ${serial.slice(-5)} acordou — fábrica aberta nele`);
  }
}
async function setup(addr) {
  const serial = (await adb('-s', addr, 'shell', 'getprop', 'ro.serialno')).trim() || addr;
  const model = (await adb('-s', addr, 'shell', 'getprop', 'ro.product.model')).trim();
  await adb('-s', addr, 'reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  if (ready.has(serial)) return watchWake(addr, serial);   // já preparado: só acompanha se acordou
  ready.add(serial);
  log(`Óculos ${model || ''} ${serial.slice(-5)} no USB: porta ${PORT} redirecionada pelo cabo`);
  await adb('-s', addr, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  await openOn(addr);
  awake.set(serial, /mWakefulness=Awake/.test(await adb('-s', addr, 'shell', 'dumpsys', 'power')));
  log(awake.get(serial) ? '  fábrica aberta no navegador do óculos — toque em "Entrar" e no botão de VR'
    : '  óculos dormindo: COLOQUE O ÓCULOS — a fábrica abre sozinha quando ele acordar');
}
async function scan() {
  const lines = (await adb('devices')).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[0]);
  const live = new Set(lines.filter((p) => p[1] === 'device').map((p) => p[0]));
  for (const s of [...ready]) if (![...live].some((a) => a === s)) { /* desconectado: mantém a marca para não reabrir a página */ }
  for (const [addr, state] of lines) {
    if (state === 'unauthorized') { if (!busy.has(addr + 'u')) { busy.add(addr + 'u'); log('No óculos: toque em "Permitir depuração USB" (marque "sempre permitir")'); } continue; }
    if (state !== 'device' || busy.has(addr)) continue;
    busy.add(addr);
    setup(addr).catch((e) => log(`erro: ${e.message}`)).finally(() => busy.delete(addr));
  }
}

(async () => {
  console.log('=== VIBRA VR — apresentação offline pelo cabo USB (deixe esta janela aberta; feche para encerrar) ===\n');
  extract();
  http.createServer(handler).listen(PORT, '127.0.0.1', () => {
    log(`Notebook: http://localhost:${PORT}  (o espelho de cada óculos abre sozinho quando ele entra no VR)`);
    openPC(`http://localhost:${PORT}/`);
  });
  if (fs.existsSync(ADB)) { await adb('start-server'); setInterval(scan, 2000); scan(); }
  else log('adb não encontrado — sem óculos pelo USB');
  log('Ligue o óculos no USB do notebook (cabo de dados, Modo Desenvolvedor ativado).');
})();
