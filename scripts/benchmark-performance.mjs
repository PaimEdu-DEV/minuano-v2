/** Run against a local Chrome debugging endpoint: node scripts/benchmark-performance.mjs label [URL] [port]. */
import fs from 'node:fs';
import path from 'node:path';

const label = process.argv[2] ?? 'sample';
const url = process.argv[3] ?? 'http://localhost:5174/';
const port = Number(process.argv[4] ?? 9227);
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = targets.find(t => t.type === 'page' && t.url.startsWith('http://localhost:5174')) ?? targets.find(t => t.type === 'page');
if (!target) throw new Error('Open a Chrome page with remote debugging enabled.');
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
let serial = 0;
const pending = new Map(), logs = [], errors = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(message.error); else request.resolve(message.result);
  } else if (message.method === 'Runtime.consoleAPICalled') {
    const text = message.params.args.map(a => a.value ?? a.description).join(' ');
    if (/\[(CARREGAMENTO|AQUECIMENTO|OTIMIZA)/.test(text)) { logs.push(text); console.log(text); }
    if (message.params.type === 'error') errors.push(text);
  } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
  else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++serial;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
};
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

// This function is injected through the console protocol; no instrumentation ships in the app.
function installProbe() {
  const a = window.teknike.app, r = a.renderer;
  const snapshot = () => ({
    simTime: a.simTime,
    layers: a.cells.map(c => c.robot.layers ?? 0),
    pallets: a.cells.map(c => c.controller.palletsProduced ?? 0),
    wrapped: a.westLine.wrappedCount,
    manual: a.manualStations.map(s => ({ closed: s.closed, boxes: s.pads[0].boxes.length })),
    boxes: a.sorter.lines.reduce((n, line) => n + line.boxes.length, 0),
    gpu: { ...r.info.memory },
    heap: performance.memory ? {
      used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize,
      limit: performance.memory.jsHeapSizeLimit,
    } : null,
  });
  const p = window.__perf = {
    start: a.simTime, wallStart: performance.now(), triangles: 0, calls: 0, frames: 0,
    stats: {}, initial: snapshot(), snapshot, profile: a.profile,
    viewport: [innerWidth, innerHeight, r.getPixelRatio()],
    camera: {
      position: a.camera.getWorldPosition(new window.teknike.THREE.Vector3()).toArray(),
      quaternion: a.camera.getWorldQuaternion(new window.teknike.THREE.Quaternion()).toArray(),
    },
    bake: a.bakeInfo,
  };
  const gl = r.getContext(), extension = gl.getExtension('WEBGL_debug_renderer_info');
  p.gpuRenderer = gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  const wrap = (object, key, name, main = false) => {
    if (!object || typeof object[key] !== 'function') return;
    const original = object[key], stats = p.stats[name] = { ms: 0, n: 0, max: 0 };
    object[key] = function (...args) {
      const begin = performance.now(), value = original.apply(this, args), elapsed = performance.now() - begin;
      if (!main || (args[0] === a.scene && args[1] === a.camera)) {
        stats.ms += elapsed; stats.n++; stats.max = Math.max(stats.max, elapsed);
        if (main) { p.triangles += r.info.render.triangles; p.calls += r.info.render.calls; p.frames++; }
      }
      return value;
    };
  };
  wrap(a, 'simStep', 'simStep'); wrap(r, 'render', 'render', true);
  for (const [object, key, name] of [
    [a.sorter, 'update', 'network'], [a.building, 'update', 'machines'],
    [a, 'update', 'appUpdate'], [a.scene, 'updateMatrixWorld', 'matrices'],
    [window.teknike.productBank, 'update', 'products'], [a.baked, 'updateBounds', 'bounds'],
    [a.controlRoom, 'update', 'controlRoom'], [a.interaction, 'update', 'interaction'], [a.mirror, 'update', 'mirror'],
  ]) wrap(object, key, name);
  return { start: p.start, profile: p.profile, viewport: p.viewport, gpu: p.gpuRenderer };
}

try {
  await send('Log.clear'); await send('Runtime.discardConsoleEntries');
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.navigate', { url });
  let ready = false;
  for (let i = 0; i < 240; i++) {
    await delay(250);
    if (await evaluate('!!window.teknike')) { ready = true; break; }
  }
  if (!ready) throw new Error('Boot timed out.');
  console.log('START', await evaluate(`(${installProbe.toString()})()`));
  let complete = false;
  for (let i = 0; i < 600; i++) {
    await delay(1000);
    const state = await evaluate('({seconds:teknike.app.simTime-__perf.start,frames:__perf.frames})');
    if (i % 20 === 19) console.log('PROGRESS', state);
    if (state.seconds >= 120) { complete = true; break; }
  }
  const result = await evaluate(`(() => {
    const p = __perf;
    teknike.app.renderer.setAnimationLoop(null);
    return {
      seconds: teknike.app.simTime-p.start, wallMs: performance.now()-p.wallStart,
      profile: p.profile, viewport: p.viewport, camera: p.camera, gpuRenderer: p.gpuRenderer,
      frames: p.frames, triangles: p.triangles/p.frames, calls: p.calls/p.frames,
      stats: p.stats, initial: p.initial, final: p.snapshot(), bake: p.bake,
    };
  })()`);
  const report = { label, url, logs, errors, ...result, complete };
  fs.mkdirSync('docs/performance', { recursive: true });
  const file = path.resolve('docs/performance', `${label.replace(/[^a-z0-9_-]/gi, '_')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  console.log('RESULT', file, JSON.stringify({
    triangles: report.triangles, calls: report.calls,
    simStepMs: report.stats.simStep.ms/report.stats.simStep.n,
    renderMs: report.stats.render.ms/report.stats.render.n,
    heap: report.final.heap, gpu: report.final.gpu, complete, errors,
  }));
  if (!complete || errors.length) process.exitCode = 1;
} finally { socket.close(); }
