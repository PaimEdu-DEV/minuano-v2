import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { diagnoseXR, reportRows, httpsUrl, pickReferenceSpace, XRVerdict } from '../vr/XRDiagnostics.js';

/**
 * /vr-test — diagnóstico WebXR isolado (cena mínima, mesma arquitetura do projeto):
 * WebGLRenderer + renderer.xr.enabled + setAnimationLoop + getController/getControllerGrip.
 * Se funcionar aqui e falhar no projeto, o problema é do projeto; se falhar aqui, é do
 * navegador/óculos/rede (o diagnóstico mostra qual requisito).
 */
const $ = (id) => document.getElementById(id);
const logEl = $('log');
function log(msg, err) {
  const line = `${new Date().toLocaleTimeString('pt-BR')}  ${msg}`;
  logEl.textContent = `${line}\n${logEl.textContent}`;
  (err ? console.error : console.info)(`[vr-test] ${msg}`, err ?? '');
}
window.addEventListener('error', (e) => log(`EXCEÇÃO: ${e.message}`, e.error));
window.addEventListener('unhandledrejection', (e) => log(`PROMISE REJEITADA: ${e.reason?.name ?? ''} ${e.reason?.message ?? e.reason}`, e.reason));

// ── cena mínima ─────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x22262b);
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.2));
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 2.5);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);
scene.add(new THREE.GridHelper(20, 20, 0x2fcf5c, 0x445566));
const targets = [];
for (let i = 0; i < 5; i++) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshStandardMaterial({ color: 0x4c7dff }));
  m.position.set(-1.2 + i * 0.6, 1.2 + (i % 2) * 0.3, -1.5);
  scene.add(m);
  targets.push(m);
}
const label = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.3), new THREE.MeshBasicMaterial({ color: 0x2fcf5c }));
label.position.set(0, 2.1, -1.8);
scene.add(label);
addEventListener('resize', () => {
  if (renderer.xr.isPresenting) return;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ── controles (raios + modelos) ────────────────────────────
const factory = new XRControllerModelFactory();
const ray = new THREE.Raycaster();
const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  const g = renderer.xr.getControllerGrip(i);
  g.add(factory.createControllerModel(g));
  rig.add(c, g);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0xffffff }));
  line.scale.z = 5;
  c.add(line);
  const s = { c, line, info: null };
  c.addEventListener('connected', (e) => { s.info = `${e.data.handedness} · ${e.data.profiles?.[0] ?? (e.data.hand ? 'mão' : '?')}`; log(`controle conectado: ${s.info}`); refresh(); });
  c.addEventListener('disconnected', () => { log(`controle desconectado: ${s.info}`); s.info = null; refresh(); });
  c.addEventListener('selectstart', () => { log(`SELECT (gatilho) — ${s.info}`); const hit = pick(c); if (hit) hit.material.color.setHex(Math.random() * 0xffffff); });
  c.addEventListener('squeezestart', () => log(`SQUEEZE (grip) — ${s.info}`));
  return s;
});
const _m = new THREE.Matrix4();
function pick(c) {
  _m.identity().extractRotation(c.matrixWorld);
  ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
  ray.ray.direction.set(0, 0, -1).applyMatrix4(_m);
  return ray.intersectObjects(targets, false)[0]?.object ?? null;
}

// ── sessão ─────────────────────────────────────────────────
let report = null;
let session = null;
let refSpace = '—';
let xrFrames = 0;
let fps = 0;
let lastT = 0;
let frameAcc = 0;
let winFrames = 0;

function live() {
  const conn = controllers.filter((s) => s.info).map((s) => s.info);
  return {
    session: session ? `ACTIVE · ${xrFrames} quadros · ${fps} fps` : 'inactive',
    referenceSpace: refSpace,
    controllers: conn.length ? `${conn.length}: ${conn.join(' | ')}` : '0 detectados',
  };
}

function refresh() {
  if (!report) return;
  $('diag').innerHTML = reportRows(report, live())
    .map(([k, v]) => `<tr><td>${k}</td><td class="${/FALHOU|AUSENTE|NOT SUPPORTED/.test(v) ? 'bad' : /OK|SUPPORTED|ENABLED|ACTIVE/.test(v) ? 'ok' : ''}">${String(v).replace(/</g, '&lt;')}</td></tr>`)
    .join('');
  const v = $('verdict');
  if (report.verdict === XRVerdict.READY) {
    v.innerHTML = report.sessionError ? `<b class="bad">Sessão falhou:</b> ${report.sessionError}` : '<b class="ok">PRONTO</b> — toque em TESTAR VR.';
  } else {
    const link = report.verdict === XRVerdict.INSECURE ? `<br>Abrir: <a href="${httpsUrl()}">${httpsUrl()}</a>` : '';
    v.innerHTML = `<b class="bad">${report.verdict.toUpperCase()}</b> — ${report.reason}<br><b>Correção:</b> ${report.fix}${link}`;
  }
  $('go').disabled = report.verdict !== XRVerdict.READY && !session;
  $('go').textContent = session ? 'SAIR DO VR' : 'TESTAR VR';
}

async function check() {
  report = await diagnoseXR(renderer);
  log(`diagnóstico: ${report.verdict} — ${report.reason}`);
  refresh();
}

$('again').addEventListener('click', check);
$('go').addEventListener('click', () => {
  if (session) {
    session.end();
    return;
  }
  $('go').disabled = true;
  $('go').textContent = 'CONECTANDO…';
  renderer.xr.setReferenceSpaceType('local-floor');
  // requestSession DENTRO do gesto do usuário
  navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'] })
    .then(async (s) => {
      log('requestSession: OK');
      refSpace = await pickReferenceSpace(s);
      if (refSpace === 'local') log('local-floor indisponível — usando local');
      renderer.xr.setReferenceSpaceType(refSpace);
      try {
        await renderer.xr.setSession(s);
      } catch (e) {
        s.end().catch(() => {});
        throw e;
      }
      if (refSpace === 'local') rig.position.y = 1.6;
      session = s;
      xrFrames = 0;
      log(`sessão ATIVA · referência ${refSpace} · blend ${s.environmentBlendMode ?? 'opaque'} · fps suportados ${s.supportedFrameRates ? [...s.supportedFrameRates].join('/') : 'n/d'}`);
      s.addEventListener('end', () => { session = null; refSpace = '—'; rig.position.y = 0; log('sessão encerrada'); refresh(); });
      refresh();
    })
    .catch((e) => {
      report.sessionError = `${e.name}: ${e.message}`;
      log(`requestSession/setSession FALHOU — ${e.name}: ${e.message}`, e);
      refresh();
    });
});

renderer.setAnimationLoop((t) => {
  const dt = lastT ? (t - lastT) / 1000 : 0;
  lastT = t;
  targets.forEach((m, i) => { m.rotation.y += dt * (0.5 + i * 0.2); });
  for (const s of controllers) {
    if (!s.info) continue;
    const hit = pick(s.c);
    s.line.material.color.setHex(hit ? 0x4cd07d : 0xffffff);
  }
  if (session) {
    xrFrames++;
    winFrames++;
    frameAcc += dt;
    if (frameAcc >= 1) { fps = Math.round(winFrames / frameAcc); frameAcc = 0; winFrames = 0; refresh(); }
  }
  renderer.render(scene, camera);
});

check();
