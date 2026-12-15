// VideoConveyor.js — esteiras realistas para Three.js (>= 0.160), estilo do vídeo "esteiras-pra-fazer-3d".
//
//   import { VideoConveyorKit, placeOnConveyor } from './VideoConveyor.js';
//   const kit = await VideoConveyorKit.load();                 // carrega assets/conveyor-parts.glb (uma vez)
//   const est = kit.createConveyor({ points: [[0,0],[8,0],[8,4]], width: 0.6, height: 0.85 });
//   scene.add(est);  // no loop: est.update(dt)
//
// Estrutura como a de uma esteira de verdade:
//  - perfil lateral em chapa dobrada de 3 mm (C com aba de apoio e dobra de reforço), com furos oblongos vazados;
//  - lona PVC que abraça os tambores (Ø100) e volta por baixo, com roletes de retorno;
//  - tambores com eixo Ø30 em mancais flangeados (UCF) aparafusados por fora do perfil;
//  - motorredutor de eixo vazado montado no eixo do tambor de acionamento, com braço de torção;
//  - cavaletes em H de tubo 50×50, travessa inferior, mão-francesa e sapatas niveladoras M16;
//  - fotocélula + refletor, botoeira de emergência, guias laterais em alumínio com face de UHMW.
// Peças repetidas são InstancedMesh e a estrutura contínua é mesclada: ~20 draw calls por esteira.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const DEFAULT_COLORS = {
  paint: 0x393e44,        // pintura eletrostática grafite (perfis, cavaletes)
  belt: 0x4b5057,         // lona PVC cinza
  beltBack: 0x2b2d30,     // avesso da lona (tecido)
  modular: 0x3c4046,      // tapete modular
  rollerFrame: 0x1d5fb6,  // perfil azul do transportador de roletes
  roller: 0xd8b21e,       // revestimento PU amarelo dos roletes (null = zincado)
  guard: 0x8f969d,        // protetor de corrente
  strip: 0x1f6fd1,        // correias estreitas azuis (junção)
  zone: 0x2a2d31,         // grade de roletes das zonas de acúmulo
  uhmw: 0xeeeeea,
  alu: 0xc9ced3,
};

// ---------------------------------------------------------------------------------------------
// Traçado (mesma API do esteiras-teknike-kit)
export class ConveyorPath {
  constructor(points, { radius = 0.8, heights = null, height = 0.85 } = {}) {
    if (points.length < 2) throw new Error('ConveyorPath: precisa de pelo menos 2 pontos.');
    const P = points.map(([x, z]) => new THREE.Vector2(x, z));
    const H = heights ?? points.map(() => height);
    this.segments = [];
    const knots = [];
    let cursor = P[0].clone(), s = 0;
    const pushLine = (to) => {
      const d = to.clone().sub(cursor), len = d.length();
      if (len > 1e-6) this.segments.push({ kind: 'line', s0: s, len, x: cursor.x, z: cursor.y, theta: Math.atan2(d.y, d.x) });
      s += len; cursor = to.clone();
    };
    knots.push([0, H[0]]);
    for (let i = 1; i < P.length - 1; i++) {
      const d1 = P[i].clone().sub(P[i - 1]), d2 = P[i + 1].clone().sub(P[i]);
      const l1 = d1.length(), l2 = d2.length(); d1.normalize(); d2.normalize();
      const phi = Math.atan2(d1.x * d2.y - d1.y * d2.x, d1.dot(d2));
      if (Math.abs(phi) < 1e-4 || radius <= 0) { pushLine(P[i]); knots.push([s, H[i]]); continue; }
      const tanHalf = Math.tan(Math.abs(phi) / 2);
      const t = Math.min(radius * tanHalf, l1 * 0.5, l2 * 0.5), r = t / tanHalf;
      const A = P[i].clone().addScaledVector(d1, -t);
      pushLine(A);
      const th1 = Math.atan2(d1.y, d1.x), sg = Math.sign(phi), n = new THREE.Vector2(-Math.sin(th1), Math.cos(th1));
      const C = A.clone().addScaledVector(n, sg * r), len = r * Math.abs(phi);
      this.segments.push({ kind: 'arc', s0: s, len, cx: C.x, cz: C.y, r, sg, th1, phi });
      knots.push([s + len / 2, H[i]]);
      s += len; cursor = P[i].clone().addScaledVector(d2, t);
    }
    pushLine(P[P.length - 1]); knots.push([s, H[H.length - 1]]);
    this.length = s; this.knots = knots;
  }
  segmentAt(s) {
    for (const seg of this.segments) if (s <= seg.s0 + seg.len + 1e-9) return seg;
    return this.segments[this.segments.length - 1];
  }
  getPose(s) {
    s = THREE.MathUtils.clamp(s, 0, this.length);
    const seg = this.segmentAt(s), u = s - seg.s0;
    if (seg.kind === 'line') return { x: seg.x + Math.cos(seg.theta) * u, z: seg.z + Math.sin(seg.theta) * u, theta: seg.theta };
    const theta = seg.th1 + seg.phi * (u / seg.len);
    return { x: seg.cx + seg.sg * seg.r * Math.sin(theta), z: seg.cz - seg.sg * seg.r * Math.cos(theta), theta };
  }
  topAt(s) {
    const k = this.knots;
    if (s <= k[0][0]) return k[0][1];
    for (let i = 1; i < k.length; i++) if (s <= k[i][0]) return THREE.MathUtils.lerp(k[i - 1][1], k[i][1], (s - k[i - 1][0]) / Math.max(1e-9, k[i][0] - k[i - 1][0]));
    return k[k.length - 1][1];
  }
  slopeAt(s) {
    const a = Math.max(0, s - 0.05), b = Math.min(this.length, s + 0.05);
    return b > a ? (this.topAt(b) - this.topAt(a)) / (b - a) : 0;
  }
  // Matriz local → mundo em s: X = frente, Y = cima, Z = lateral esquerda. tilt = acompanha a rampa.
  frameAt(s, lateral = 0, y = null, target = new THREE.Matrix4(), tilt = false) {
    const p = this.getPose(s);
    const f = new THREE.Vector3(Math.cos(p.theta), 0, Math.sin(p.theta));
    const n = new THREE.Vector3(-Math.sin(p.theta), 0, Math.cos(p.theta));
    const up = new THREE.Vector3(0, 1, 0);
    if (tilt) { f.y = this.slopeAt(s); f.normalize(); up.crossVectors(n, f).normalize(); }
    target.makeBasis(f, up, n);
    target.setPosition(p.x + n.x * lateral, y ?? this.topAt(s), p.z + n.z * lateral);
    return target;
  }
}

// ---------------------------------------------------------------------------------------------
// Varredura de perfil 2D (lateral, vertical) ao longo do traçado.
// LITE: menos segmentos nas curvas e na volta da lona (ajustado durante a montagem lite)
const LITE = { on: false };
function sampleS(path, s0, s1, arcStep = THREE.MathUtils.degToRad(LITE.on ? 10 : 3)) {
  const out = [s0, s1];
  for (const seg of path.segments) {
    const a = seg.s0, b = seg.s0 + seg.len;
    if (a > s0 && a < s1) out.push(a);
    if (b > s0 && b < s1) out.push(b);
    if (seg.kind === 'arc') {
      const lo = Math.max(a, s0), hi = Math.min(b, s1);
      if (hi > lo) { const n = Math.ceil((hi - lo) / seg.r / arcStep); for (let i = 1; i < n; i++) out.push(lo + (hi - lo) * i / n); }
    }
  }
  for (const [k] of path.knots) if (k > s0 && k < s1) out.push(k);
  out.sort((x, y) => x - y);
  return out.filter((v, i) => i === 0 || v - out[i - 1] > 1e-5);
}
const area2 = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; a += x1 * y2 - x2 * y1; } return a; };
const ensureCCW = (p) => (area2(p) < 0 ? p.slice().reverse() : p);
const perimeter = (p) => p.reduce((acc, a, i) => { const b = p[(i + 1) % p.length]; return acc + Math.hypot(b[0] - a[0], b[1] - a[1]); }, 0);

function sweep(path, profile, { s0 = 0, s1 = path.length, closed = true, yAbs = null, uLen = 1, vLen = 1, caps = closed, capUV = null } = {}) {
  const ss = sampleS(path, s0, s1);
  const frames = ss.map((s) => path.frameAt(s, 0, yAbs));
  const pos = [], uv = [], idx = [], v = new THREE.Vector3();
  const P = profile.length, E = closed ? P : P - 1;
  let base = 0, uAcc = 0;
  for (let e = 0; e < E; e++) {
    const a = profile[e], b = profile[(e + 1) % P];
    const el = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let i = 0; i < ss.length; i++) {
      for (const [pt, u] of [[a, uAcc], [b, uAcc + el]]) {
        v.set(0, pt[1], pt[0]).applyMatrix4(frames[i]);
        pos.push(v.x, v.y, v.z); uv.push(u / uLen, ss[i] / vLen);
      }
    }
    for (let i = 0; i < ss.length - 1; i++) { const A0 = base + i * 2; idx.push(A0, A0 + 2, A0 + 1, A0 + 1, A0 + 2, A0 + 3); }
    base += ss.length * 2; uAcc += el;
  }
  if (caps) {
    const tris = THREE.ShapeUtils.triangulateShape(profile.map((p) => new THREE.Vector2(p[0], p[1])), []);
    for (const [i, dir] of [[0, -1], [ss.length - 1, 1]]) {
      const start = pos.length / 3;
      for (const p of profile) { v.set(0, p[1], p[0]).applyMatrix4(frames[i]); pos.push(v.x, v.y, v.z); uv.push(...(capUV ?? [p[0] / uLen, p[1] / uLen])); }
      for (const t of tris) {
        const [a, b, c] = t.map((k) => profile[k]);
        const nx = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
        if (nx * dir >= 0) idx.push(start + t[0], start + t[1], start + t[2]); else idx.push(start + t[0], start + t[2], start + t[1]);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const rect = (l0, l1, z0, z1) => [[l0, z0], [l1, z0], [l1, z1], [l0, z1]];

// Lona/tapete em circuito fechado: corrida superior → volta no tambor de cabeça → retorno por baixo → volta no
// tambor de pé. Uma só superfície com UV contínuo, então a textura anda sem emenda por cima do tambor.
function beltLoop(path, sTail, sHead, RR, zc, hw, uLen, vLen0, lat = 0, exact = false) {
  const ss = sampleS(path, sTail, sHead), pts = [], N = LITE.on ? 8 : 24;
  const mh = path.frameAt(sHead, 0, null, new THREE.Matrix4(), true), mt = path.frameAt(sTail, 0, null, new THREE.Matrix4(), true);
  for (const s of ss) pts.push([path.frameAt(s, 0, null), 0, 0]);
  for (let k = 1; k < N; k++) { const f = Math.PI * k / N; pts.push([mh, RR * Math.sin(f), zc + RR * Math.cos(f)]); }
  for (let i = ss.length - 1; i >= 0; i--) pts.push([path.frameAt(ss[i], 0, null), 0, zc - RR]);
  for (let k = 1; k < N; k++) { const f = Math.PI + Math.PI * k / N; pts.push([mt, RR * Math.sin(f), zc + RR * Math.cos(f)]); }
  pts.push(pts[0]);
  const v = new THREE.Vector3(), centers = pts.map(([m, dx, dz]) => v.set(dx, dz, 0).applyMatrix4(m).clone());
  const cum = [0];
  for (let i = 1; i < centers.length; i++) cum.push(cum[i - 1] + centers[i].distanceTo(centers[i - 1]));
  const total = cum[cum.length - 1], vLen = exact ? vLen0 : total / Math.max(1, Math.round(total / vLen0));   // sem emenda no fechamento
  const pos = [], uv = [], idx = [];
  pts.forEach(([m, dx, dz], i) => {
    for (const l of [hw, -hw]) { v.set(dx, dz, lat + l).applyMatrix4(m); pos.push(v.x, v.y, v.z); uv.push((hw - l) / uLen, cum[i] / vLen); }
  });
  for (let i = 0; i < pts.length - 1; i++) { const A = 2 * i; idx.push(A, A + 2, A + 1, A + 1, A + 2, A + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return { geometry: g, vLen };
}

// Geometria estática mesclada por material.
class Merger {
  constructor() { this.parts = new Map(); }
  add(key, g) { if (!this.parts.has(key)) this.parts.set(key, []); this.parts.get(key).push(g); }
  // cópia simples: o clone() de CylinderGeometry/BoxGeometry REGERA a forma padrão antes de copiar (caro)
  put(key, geom, m) { this.add(key, new THREE.BufferGeometry().copy(geom).applyMatrix4(m)); }
  build(group, materials) {
    for (const [key, list] of this.parts) {
      for (const g of list) { g.clearGroups(); for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n); }
      const mixed = list.some((g) => !g.index) && list.some((g) => g.index);
      const mesh = new THREE.Mesh(mergeGeometries(mixed ? list.map((g) => (g.index ? g.toNonIndexed() : g)) : list, false), materials[key]);
      list.forEach((g) => g.dispose());
      mesh.name = key; mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
}

// Peças do GLB instanciadas; matrizes espelhadas (lado direito) vão para um InstancedMesh com scale.z = -1.
const MZ = new THREE.Matrix4().makeScale(1, 1, -1);
class Instancer {
  constructor(parts) { this.parts = parts; this.items = new Map(); }
  add(name, m) {
    const mir = m.determinant() < 0, key = `${name}|${mir ? 'm' : ''}`;
    if (!this.items.has(key)) this.items.set(key, { name, mir, mats: [] });
    this.items.get(key).mats.push(mir ? MZ.clone().multiply(m) : m.clone());
  }
  build(group, materialOverride = () => null) {
    const out = [];
    for (const { name, mir, mats } of this.items.values()) {
      for (const sub of this.parts[name] ?? []) {
        const im = new THREE.InstancedMesh(sub.geometry, materialOverride(name, sub.material) ?? sub.material, mats.length);
        mats.forEach((m, i) => im.setMatrixAt(i, m));
        if (mir) im.scale.z = -1;
        im.name = name; im.castShadow = im.receiveShadow = true;
        im.computeBoundingSphere();
        group.add(im); out.push({ name, mir, im, mats });
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Texturas procedurais (geradas uma vez e compartilhadas).
const HAS_DOM = typeof document !== 'undefined';
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function toTex(c, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function heightToNormal(hf, w, h, strength) {
  const c = canvas(w, h), g = c.getContext('2d'), img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const H = (xx, yy) => hf[((yy + h) % h) * w + ((xx + w) % w)];
    const dx = (H(x + 1, y) - H(x - 1, y)) * strength, dy = (H(x, y + 1) - H(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * w + x) * 4;
    img.data[i] = (-dx / l * 0.5 + 0.5) * 255; img.data[i + 1] = (dy / l * 0.5 + 0.5) * 255; img.data[i + 2] = (1 / l * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return toTex(c, false);
}
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const texCache = new Map();
const cached = (k, f) => { if (!texCache.has(k)) texCache.set(k, f()); return texCache.get(k); };

// Lona PVC: superfície levemente texturizada (losangos finos) com marcas de uso que mostram o movimento.
function beltTextures(color) {
  return cached(`belt${color}`, () => {
    // Borracha: cor uniforme com variação escura bem suave (sem manchas claras) e um grão fosco fino,
    // sem padrão repetitivo de alta frequência (que gera moiré/cintilação de longe).
    // Lona PVC "rough top" como as de esteira industrial: relevo fino de losangos (pirâmides de ~10 mm),
    // marcas de uso escuras e alongadas (mostram o movimento de longe) e grão fosco. Sem manchas claras.
    // Textura sem emenda cobrindo 0,5 m (largura) × 1,0 m (comprimento): 1 px ≈ 1 mm.
    const W = 512, H = 1024, P = 10, c = canvas(W, H), g = c.getContext('2d');
    const hf = new Float32Array(W * H), TAU = Math.PI * 2;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const a = Math.abs(Math.sin(TAU * (x + y) / (2 * P))), b = Math.abs(Math.sin(TAU * (x - y) / (2 * P)));
      hf[y * W + x] = Math.min(a, b);                               // pirâmides de losango
    }
    // cor: base + leve sombreado das facetas + grão
    const base = new THREE.Color(color), img = g.createImageData(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, k = 0.98 + 0.035 * hf[i] + (Math.random() - 0.5) * 0.03;
      img.data[i * 4] = Math.min(255, base.r * 255 * k); img.data[i * 4 + 1] = Math.min(255, base.g * 255 * k);
      img.data[i * 4 + 2] = Math.min(255, base.b * 255 * k); img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const wear = (x, y, rx, ry, a) => {                              // marcas de uso, repetidas nas bordas (sem emenda)
      for (const ox of [-W, 0, W]) for (const oy of [-H, 0, H]) {
        g.save(); g.translate(x + ox, y + oy); g.scale(rx, ry);
        const grd = g.createRadialGradient(0, 0, 0, 0, 0, 1);
        grd.addColorStop(0, `rgba(0,0,0,${a})`); grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd; g.beginPath(); g.arc(0, 0, 1, 0, TAU); g.fill(); g.restore();
      }
    };
    for (let i = 0; i < 12; i++) wear(Math.random() * W, Math.random() * H, 25 + Math.random() * 60, 120 + Math.random() * 240, 0.1 + Math.random() * 0.08);
    const map = toTex(c), normalMap = heightToNormal(hf, W, H, 0.6);
    map.anisotropy = normalMap.anisotropy = 16;
    return { map, normalMap };
  });
}

// Tapete modular (passo 25,4 mm): nervuras, articulações e janelas vazadas (alphaMap).
function modularTextures(color) {
  return cached(`mod${color}`, () => {
    const W = 256, ROW = 64, c = canvas(W, W), a = canvas(W, W), g = c.getContext('2d'), ga = a.getContext('2d');
    g.fillStyle = hex(color); g.fillRect(0, 0, W, W);
    ga.fillStyle = '#fff'; ga.fillRect(0, 0, W, W);
    const hf = new Float32Array(W * W).fill(1);
    for (let r = 0; r < 4; r++) {
      const y0 = r * ROW, off = r % 2 ? 16 : 0;
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, y0, W, 3);                     // fresta da articulação
      for (let y = y0; y < y0 + 3; y++) for (let x = 0; x < W; x++) hf[y * W + x] = 0.2;
      for (let k = -1; k < 9; k++) {
        const x0 = k * 32 + off + 5, w = 22, yy = y0 + 16, h = 38;
        ga.fillStyle = '#000'; ga.beginPath(); ga.roundRect(x0, yy, w, h, 6); ga.fill();
        for (let y = yy - 3; y < yy + h + 3; y++) for (let x = x0 - 3; x < x0 + w + 3; x++) if (x >= 0 && x < W && y >= 0 && y < W) hf[y * W + x] = Math.min(hf[y * W + x], 0.55);
      }
    }
    for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.04})`; g.fillRect(Math.random() * W, Math.random() * W, 1, 1); }
    return { map: toTex(c), alphaMap: toTex(a, false), normalMap: heightToNormal(hf, W, W, 2.0) };
  });
}

// Furos oblongos nos perfis: alphaMap em (u = perímetro do perfil, v = passo dos furos).
function frameHoleAlpha(ranges, key) {
  return cached(`holes${key}`, () => {
    const W = 512, c = canvas(W, W), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, W); g.fillStyle = '#000';
    for (const [u0, u1] of ranges) {
      const x0 = Math.min(u0, u1) * W, w = Math.abs(u1 - u0) * W;
      g.beginPath(); g.roundRect(x0, W * 0.2, w, W * 0.6, w / 2); g.fill();
    }
    const t = toTex(c, false); t.wrapS = THREE.ClampToEdgeWrapping; t.anisotropy = 4;
    return t;
  });
}
// intervalos de u (0..1) onde as faces verticais da alma cruzam a faixa de furos [z0, z1]
function webHoleRanges(profile, webL, z0, z1) {
  const per = perimeter(profile), ranges = [];
  let acc = 0;
  for (let i = 0; i < profile.length; i++) {
    const a = profile[i], b = profile[(i + 1) % profile.length], el = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (Math.abs(a[0] - b[0]) < 1e-6 && webL.some((l) => Math.abs(Math.abs(a[0]) - l) < 1e-6) && el > 1e-6) {
      const t0 = (z0 - a[1]) / (b[1] - a[1]), t1 = (z1 - a[1]) / (b[1] - a[1]);
      const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(1, Math.max(t0, t1));
      if (hi > lo) ranges.push([(acc + lo * el) / per, (acc + hi * el) / per]);
    }
    acc += el;
  }
  return { ranges, per };
}

// ---------------------------------------------------------------------------------------------
const ROT_X90 = new THREE.Matrix4().makeRotationX(Math.PI / 2);   // cilindro (eixo Y) → eixo lateral
const MIRROR_L = new THREE.Matrix4().makeScale(1, 1, -1);          // peça do lado direito
// Peças pequenas: somem nos blocos longe da câmera e não projetam sombra (quase invisíveis, mas caras).
const DETAIL = new Set(['foot', 'bearing', 'sensor', 'reflector', 'estop', 'guide_holder', 'gearmotor', 'zinc', 'steel', 'roller', 'lens', 'bolt', 'washer']);
// Tubo/barra chanfrada INDEXADA e leve (48 vértices). Substitui o RoundedBoxGeometry, que gera geometria sem índice
// e, ao ser mesclado, triplicava a memória de toda a estrutura pintada.
const tubeCache = new Map();
const boxCache = new Map();
function tubeGeo(sx, sy, sz, r = 0.004) {
  if (LITE.on) { const k = `${sx.toFixed(3)}|${sy.toFixed(3)}|${sz.toFixed(3)}`; if (!boxCache.has(k)) { if (boxCache.size > 3000) boxCache.clear(); boxCache.set(k, new THREE.BoxGeometry(sx, sy, sz)); } return boxCache.get(k); }
  const key = `${sx.toFixed(4)}|${sy.toFixed(4)}|${sz.toFixed(4)}|${r}`;
  if (tubeCache.has(key)) return tubeCache.get(key);
  const dims = [sx, sy, sz], ax = dims.indexOf(Math.max(...dims));          // eixo comprido
  const [ia, ib] = [0, 1, 2].filter((i) => i !== ax);
  const a = dims[ia] / 2, b = dims[ib] / 2, c = Math.min(r, a * 0.45, b * 0.45), h = dims[ax] / 2;
  const prof = [[a - c, -b], [a, -b + c], [a, b - c], [a - c, b], [-a + c, b], [-a, b - c], [-a, -b + c], [-a + c, -b]];
  const pos = [], nor = [], uv = [], idx = [];
  const P = (u, w, t) => { const v = [0, 0, 0]; v[ia] = u; v[ib] = w; v[ax] = t; return v; };
  for (let i = 0; i < 8; i++) {                                                  // laterais (normais planas)
    const [u0, w0] = prof[i], [u1, w1] = prof[(i + 1) % 8], nu = w1 - w0, nw = -(u1 - u0), nl = Math.hypot(nu, nw);
    const n = P(nu / nl, nw / nl, 0), base = pos.length / 3;
    for (const [u, w, t] of [[u0, w0, -h], [u1, w1, -h], [u1, w1, h], [u0, w0, h]]) { pos.push(...P(u, w, t)); nor.push(...n); uv.push(0, 0); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  for (const sgn of [-1, 1]) {                                                    // tampas
    const base = pos.length / 3, n = P(0, 0, sgn);
    for (const [u, w] of prof) { pos.push(...P(u, w, sgn * h)); nor.push(...n); uv.push(0, 0); }
    for (let i = 1; i < 7; i++) sgn > 0 ? idx.push(base, base + i, base + i + 1) : idx.push(base, base + i + 1, base + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  // conserta a orientação dos triângulos laterais (normal do triângulo deve concordar com a normal do vértice)
  const v = (k) => new THREE.Vector3().fromArray(pos, idx[k] * 3), nn = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    const A = v(t), B = v(t + 1), Cc = v(t + 2), fn = B.sub(A).cross(Cc.sub(A));
    nn.fromArray(nor, idx[t] * 3);
    if (fn.dot(nn) < 0) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  }
  g.setIndex(idx);
  if (tubeCache.size > 4000) tubeCache.clear();
  tubeCache.set(key, g);
  return g;
}
// geometrias pequenas reaproveitadas (antes eram criadas de novo a cada parafuso/polia)
const cylCache = new Map();
const cylGeo = (r, h, seg, open = false) => {   // cilindros reaproveitados por medida (tambores, eixos)
  const k = `${r}|${h.toFixed(3)}|${seg}|${open}`;
  if (!cylCache.has(k)) { if (cylCache.size > 2000) cylCache.clear(); cylCache.set(k, new THREE.CylinderGeometry(r, r, h, seg, 1, open)); }
  return cylCache.get(k);
};
const GEO = {
  bolt: new THREE.CylinderGeometry(0.0085, 0.0085, 0.006, 6),
  washer: new THREE.CylinderGeometry(0.011, 0.011, 0.002, 10),
  pulley: new THREE.CylinderGeometry(0.05, 0.05, 0.056, 16),
  tab: new THREE.BoxGeometry(0.06, 0.07, 0.005),
};

export class VideoConveyorKit {
  constructor(parts) {
    this.parts = parts; this.mats = new Map(); this.shared = new Map(); this.speed = 0.5; this.conveyors = [];
    const zincM = new THREE.MeshStandardMaterial({ color: 0xb9bdc1, metalness: 1, roughness: 0.33 }); zincM.name = 'aco_zincado';
    this.parts.bolt ??= [{ geometry: GEO.bolt, material: zincM }];
    this.parts.washer ??= [{ geometry: GEO.washer, material: zincM }];
  }
  // Lona/tapete/zona COMPARTILHADOS entre esteiras (mesma textura animada): as lonas de muitas esteiras viram um
  // único lote de desenho. A animação roda uma vez por quadro em kit.update(dt).
  sharedSurface(key, make) {
    if (!this.shared.has(key)) this.shared.set(key, make());
    return this.shared.get(key);
  }
  update(dt) { for (const s of this.shared.values()) for (const t of s.tex) t.offset.y = (t.offset.y - (this.speed * dt) / s.vLen) % 1; }
  setSpeed(v) { this.speed = v; for (const c of this.conveyors) c.userData.speed = v; }
  // Monta muitas esteiras SEM travar a tela: trabalha ~budgetMs por quadro e devolve o controle ao navegador.
  //   const lista = await kit.createMany(opcoesDeCadaEsteira, { onProgress: (feitas, total) => … });
  async createMany(optsList, { budgetMs = 12, onProgress = null } = {}) {
    const out = [];
    let i = 0;
    while (i < optsList.length) {
      const t0 = performance.now();
      while (i < optsList.length && performance.now() - t0 < budgetMs) out.push(this.createConveyor(optsList[i++]));
      onProgress?.(i, optsList.length);
      if (i < optsList.length) await new Promise((r) => (typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(r) : setTimeout(r, 0)));
    }
    return out;
  }

  static async load(url = new URL('./assets/conveyor-parts.glb', import.meta.url).href) {
    const gltf = await new GLTFLoader().loadAsync(url);
    gltf.scene.updateMatrixWorld(true);
    const parts = {};
    for (const node of gltf.scene.children) {
      const inv = node.matrixWorld.clone().invert(), list = [];
      node.traverse((o) => {
        if (!o.isMesh) return;
        const m = o.material; m.envMapIntensity = 1;
        list.push({ geometry: o.geometry.clone().applyMatrix4(inv.clone().multiply(o.matrixWorld)), material: m });
      });
      parts[node.name] = list;
    }
    return new VideoConveyorKit(parts);
  }

  mat(key, make) { if (!this.mats.has(key)) this.mats.set(key, make()); return this.mats.get(key); }
  structMaterial(m) {
    this.structMats ??= new Map();
    if (!this.structMats.has(m)) {
      const c = m.clone(); c.userData.structure = true; c.userData.alphaTest0 = m.alphaTest;
      this.structMats.set(m, c);
    }
    return this.structMats.get(m);
  }
  paint(color) {
    return this.mat(`paint${color}`, () => new THREE.MeshPhysicalMaterial({ color, roughness: 0.48, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.45 }));
  }

  /**
   * @param {object} o
   * @param {'belt'|'modular'|'roller'} [o.type='belt']
   * @param {number[][]} o.points [[x,z],...] metros   ·  ou `path` (ConveyorPath)
   * @param {number} [o.width=0.6] largura da lona / comprimento do rolete
   * @param {number} [o.height=0.85] altura do topo da lona  ·  `heights` por ponto para rampas
   * @param {number} [o.radius=0.8] raio das curvas
   * @param {boolean} [o.legs=true] · @param {number} [o.legSpacing=2.0] · @param {boolean} [o.longRails=true]
   * @param {'start'|'end'|false} [o.motor='end'] · @param {'left'|'right'} [o.motorSide='right']
   * @param {number[]|false} [o.sensors] posições das fotocélulas (padrão: 0,5 m antes do fim)
   * @param {boolean|number} [o.estop=false] botoeira de emergência (true ou posição)
   * @param {boolean} [o.guides=false] guias laterais
   * @param {{side:1|-1,s0:number,s1:number}[]} [o.frameGaps] aberturas no perfil lateral (side +1/−1 = lado de
   *   frameAt, s0..s1 em m ao longo do traçado): onde outra esteira encosta a ponta na lateral desta (T), a caixa passa
   * @param {number} [o.speed=0.5] m/s
   * @param {object} [o.colors] sobrescreve DEFAULT_COLORS
   */
  createConveyor(opts = {}) {
    const o = {
      type: 'belt', points: [[0, 0], [3, 0]], width: 0.6, height: 0.85, heights: null, radius: 0.8,
      legs: true, legSpacing: 2.0, longRails: true, motor: true, motorCover: true, motorSide: 'right', sensors: undefined,
      estop: false, guides: false, speed: this.speed, colors: {}, zones: [], zoneSide: 'left', skew: 0, sharedMaterials: true, ...opts,
    };
    const strips = o.type === 'strips';
    const C = { ...DEFAULT_COLORS, ...o.colors };
    const path = o.path ?? new ConveyorPath(o.points, { radius: o.radius, heights: o.heights, height: o.height });
    const L = path.length, w = o.width, hw = w / 2;
    const roller = o.type === 'roller', modular = o.type === 'modular';
    LITE.on = !!o.lite;
    const S = new Merger(), I = new Instancer(this.parts);
    // MONTAGEM LITE (aparelho fraco): já nasce com as peças simples (*_lo) e sem os detalhes que quase não se veem
    // (parafusos, mancais, sensores, tambores e eixos internos). Bem mais rápida de montar e de desenhar.
    if (o.lite) {
      const addI = I.add.bind(I), addS = S.add.bind(S), putS = S.put.bind(S);
      I.add = (name, m) => {
        if (name === 'foot' || !DETAIL.has(name) || (name === 'roller' && o.type === 'roller')) {
          const lo = this.parts[`${name}_lo`] ? `${name}_lo` : name;
          return addI(lo, m);
        }
      };
      S.add = (k, g) => (DETAIL.has(k) ? undefined : addS(k, g));
      S.put = (k, g, m) => (DETAIL.has(k) ? undefined : putS(k, g, m));
    }
    const group = new THREE.Group();
    const at = (s, l, y, tilt = true) => path.frameAt(s, l, y, new THREE.Matrix4(), tilt);
    // peça do GLB no lado `side` (+1 esquerda, -1 direita), origem na face externa da alma (offset a)
    const sidePart = (name, s, side, a, zRel) => {
      const m = at(s, side * (hw + a), path.topAt(s) + zRel);
      I.add(name, side > 0 ? m : m.multiply(MIRROR_L));
    };

    // ---- perfis laterais ------------------------------------------------------------------
    // a = distância para fora a partir da borda da lona/rolete; z relativo ao topo.
    const prof = roller
      // canal C 100 mm, chapa 3 mm, abas para fora; rolete sobressai 8 mm
      ? [[0.008, -0.008], [0.048, -0.008], [0.048, -0.011], [0.011, -0.011], [0.011, -0.097], [0.048, -0.097], [0.048, -0.1], [0.008, -0.1]]
      // perfil 170 mm: aba superior sobre a borda da lona, alma, aba inferior com dobra de reforço
      : [[-0.008, 0.02], [0.015, 0.02], [0.015, -0.147], [0.05, -0.147], [0.05, -0.137], [0.053, -0.137], [0.053, -0.15], [0.012, -0.15], [0.012, 0.017], [-0.008, 0.017]];
    // Ponta em esquadro oblíquo (junção): a esteira termina rente à lateral de outra linha.
    // miter = { point: [x, z], dir: [dx, dz] } = reta (em planta) da face externa da linha principal.
    // miterStart = o mesmo no INÍCIO (saída de um desviador: a esteira começa rente à lateral da linha principal).
    const crossS = (mi, lat, fallback) => {
      const [px, pz] = mi.point, [dx, dz] = mi.dir;
      const f = (s) => { const p = path.getPose(s); const x = p.x - Math.sin(p.theta) * lat - px, z = p.z + Math.cos(p.theta) * lat - pz; return dx * z - dz * x; };
      let a = 0, b = L; const fa = f(a);
      if (Math.sign(fa) === Math.sign(f(b))) return fallback;
      for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (Math.sign(f(m)) === Math.sign(fa)) a = m; else b = m; }
      return a;
    };
    const miterS = (lat) => (o.miter ? crossS(o.miter, lat, L) : L);
    const miterS0 = (lat) => (o.miterStart ? crossS(o.miterStart, lat, 0) : 0);
    const sideEnd = (side) => Math.min(miterS(side * (hw - 0.008)), miterS(side * (hw + 0.053)));
    const sideStart = (side) => Math.max(miterS0(side * (hw - 0.008)), miterS0(side * (hw + 0.053)));
    const WEB = roller ? [0.008, 0.011] : [0.012, 0.015];
    const FB = roller ? -0.1 : -0.15;                       // fundo do perfil (relativo ao topo)
    const holeBand = roller ? [-0.075, -0.045] : [-0.1, -0.064];
    for (const side of [1, -1]) {
      const pl = ensureCCW(prof.map(([a, z]) => [side * (hw + a), z]));
      const rel = pl.map(([l, z]) => [Math.abs(l) - hw, z]);           // relativo à borda (independe da largura)
      const { ranges, per } = webHoleRanges(rel.map(([a, z]) => [a, z]), WEB, ...holeBand);
      const key = `${roller ? 'r' : 'b'}${side}`;
      const alpha = HAS_DOM ? frameHoleAlpha(ranges, key) : null;
      const color = roller ? C.rollerFrame : C.paint;
      const material = this.mat(`frame${key}${color}`, () => new THREE.MeshPhysicalMaterial({
        color, roughness: 0.46, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.45,
        alphaMap: alpha, alphaTest: alpha ? 0.5 : 0, side: THREE.DoubleSide,
      }));
      const gk = `frame${side}`;
      // perfil em trechos: pula as aberturas pedidas deste lado (frameGaps)
      let from = sideStart(side);
      const to = sideEnd(side), cuts = (o.frameGaps ?? []).filter((g) => g.side === side).sort((a, b) => a.s0 - b.s0);
      for (const g of [...cuts, { s0: to, s1: to }]) {
        const end = Math.min(to, g.s0);
        if (end - from > 0.02) S.add(gk, sweep(path, pl, { s0: from, s1: end, uLen: per, vLen: roller ? 0.15 : 0.5, capUV: [0.001, 0.5] }));
        from = Math.max(from, g.s1);
      }
      (this._frameMats ??= {})[gk] = material;
    }

    // ---- cavaletes em H ---------------------------------------------------------------------
    const paint = this.paint(C.paint);
    if (o.legs) {
      // pés só onde há perfil dos dois lados
      const sA = o.miterStart ? Math.max(sideStart(1), sideStart(-1)) + 0.05 : 0;
      const Lleg = (o.miter ? Math.min(sideEnd(1), sideEnd(-1)) - 0.05 : L) - sA;
      const n = Math.max(2, Math.ceil((Lleg - 0.7) / o.legSpacing) + 1);
      const sList = Lleg < 1.0 ? [sA + Lleg / 2] : Array.from({ length: n }, (_, i) => sA + 0.35 + (Lleg - 0.7) * i / (n - 1));
      const aLeg = roller ? 0.03 : 0.033, spanW = w + 2 * (roller ? 0.048 : 0.053);
      let minLeg = Infinity;
      for (const s of sList) {
        const yF = path.topAt(s) + FB;                     // fundo do perfil
        const yTopLeg = yF - 0.05, legH = yTopLeg - 0.106;
        minLeg = Math.min(minLeg, legH);
        S.put('paint', tubeGeo(0.05, 0.05, spanW), at(s, 0, yF - 0.025, false));           // travessa superior
        for (const side of [1, -1]) {
          const l = side * (hw + aLeg);
          S.put('paint', tubeGeo(0.05, legH, 0.05), at(s, l, 0.106 + legH / 2, false));   // perna 50×50
          I.add('foot', at(s, l, 0, false));
          for (const dx of [-0.018, 0.018]) I.add('bolt', at(s + dx, l, yF + 0.006, false));
          if (legH > 0.45 && sList.length > 1 && !o.lite) {
            // Mão-francesa como na vida real: barra chata 40×6 aparafusada POR FORA da perna (embaixo) e numa
            // orelha soldada sob a aba do perfil (em cima). Nada atravessa a perna.
            const d = s < L / 2 ? 0.42 : -0.42, s2 = THREE.MathUtils.clamp(s + d, 0.05, L - 0.05);
            const yF2 = path.topAt(s2) + FB;
            const aOut = aLeg + 0.025 + 0.003;                              // face externa da perna + meia barra
            const lb = side * (hw + aOut);
            const A = new THREE.Vector3().setFromMatrixPosition(at(s, lb, yTopLeg - 0.3, false));   // parafuso na perna
            const B = new THREE.Vector3().setFromMatrixPosition(at(s2, lb, yF2 - 0.04, false));      // parafuso na orelha
            const dir = B.clone().sub(A), len = dir.length() + 0.05;
            const pose = at(s, 0, 0, false), latAxis = new THREE.Vector3().setFromMatrixColumn(pose, 2);
            const yAxis = dir.clone().normalize(), xAxis = new THREE.Vector3().crossVectors(yAxis, latAxis).normalize();
            const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, latAxis).setPosition(A.clone().add(B).multiplyScalar(0.5));
            S.put('paint', tubeGeo(0.04, len, 0.006, 0.0028), m);
            // orelha (chapa 60×70×5) soldada sob a aba inferior do perfil
            S.put('paint', GEO.tab, at(s2, side * (hw + aOut - 0.0055), yF2 - 0.035, false));
            // parafusos M10 com arruela nas duas pontas
            const bolt = GEO.bolt, wsh = GEO.washer;
            for (const P of [A, B]) {
              const mb = new THREE.Matrix4().makeBasis(xAxis, latAxis.clone().multiplyScalar(side), new THREE.Vector3().crossVectors(xAxis, latAxis.clone().multiplyScalar(side))).setPosition(P);
              I.add('washer', mb.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.004, 0)));
              I.add('bolt', mb.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0.008, 0)));
            }
          }
        }
        if (legH > 0.5) S.put('paint', tubeGeo(0.04, 0.04, 2 * (hw + aLeg)), at(s, 0, 0.26, false));  // travessa inferior
      }
      if (o.longRails && sList.length > 1 && minLeg > 0.5)
        for (const side of [1, -1]) { const l = side * (hw + aLeg); S.add('paint', sweep(path, ensureCCW(rect(l - 0.02, l + 0.02, 0.24, 0.28)), { s0: sList[0], s1: sList[sList.length - 1], yAbs: 0 })); }
    }

    // ---- lona / tapete / roletes -----------------------------------------------------------
    let animTex = [], vLen = 1, rollers = null;
    const R = 0.05, BT = modular ? 0.008 : 0.004, zc = -(R + BT);
    const sHead = L - 0.07, sTail = 0.07;
    const materials = {
      paint, frame1: this._frameMats.frame1, ['frame-1']: this._frameMats['frame-1'],
      zinc: this.mat('zinc', () => new THREE.MeshStandardMaterial({ color: 0xb9bdc1, metalness: 1, roughness: 0.33 })),
      steel: this.mat('steel', () => new THREE.MeshStandardMaterial({ color: 0x9da2a7, metalness: 1, roughness: 0.25 })),
      beltBack: this.mat(`bb${C.beltBack}`, () => new THREE.MeshStandardMaterial({ color: C.beltBack, roughness: 0.95 })),
      uhmw: this.mat('uhmw', () => new THREE.MeshStandardMaterial({ color: C.uhmw, roughness: 0.55 })),
      wear: this.mat('wear', () => new THREE.MeshStandardMaterial({ color: 0x26282b, roughness: 0.6 })),
      alu: this.mat('alu', () => new THREE.MeshStandardMaterial({ color: C.alu, metalness: 1, roughness: 0.38 })),
      guard: this.paint(C.guard),
    };
    const extraAnim = [];
    if (!roller) {
      const uLen = modular ? 0.1016 : 0.5;
      const tx = HAS_DOM ? (modular ? modularTextures(C.modular) : beltTextures(strips ? C.strip : C.belt)) : {};
      const surfColor = modular ? C.modular : strips ? C.strip : C.belt;
      const makeBelt = () => {
        const own = Object.fromEntries(Object.entries(tx).map(([k, t]) => [k, t.clone()]));   // offset próprio (animação)
        const material = new THREE.MeshStandardMaterial({
          color: tx.map ? 0xffffff : surfColor, roughness: modular ? 0.5 : 0.62, metalness: 0, ...own,
          ...(modular ? { alphaTest: 0.5 } : {}), side: THREE.DoubleSide, normalScale: new THREE.Vector2(0.6, 0.6),
        });
        return { material, tex: Object.values(own), vLen: modular ? 0.1016 : 1.0 };
      };
      const surf = o.sharedMaterials ? this.sharedSurface(o.type + ':' + surfColor, makeBelt) : makeBelt();
      materials.belt = surf.material;
      if (!o.sharedMaterials) animTex = surf.tex;
      // lona/tapete em circuito fechado (corrida, volta nos tambores e retorno com a mesma textura)
      if (strips) {
        // correias estreitas de PU azul (50 mm) lado a lado, cada uma com seu circuito. Com `miter`, cada correia
        // termina num comprimento diferente: as polias de ponta ficam num eixo paralelo à linha principal.
        const n = Math.max(2, Math.floor(w / 0.09)), pitchL = w / n, gap = R + BT + 0.012;
        const headOf = (lat) => (o.miter ? Math.min(miterS(lat - 0.03), miterS(lat + 0.03)) - gap : sHead);
        const tailOf = (lat) => (o.miterStart ? Math.max(miterS0(lat - 0.03), miterS0(lat + 0.03)) + gap : sTail);
        for (let k = 0; k < n; k++) {
          const lat = -hw + pitchL * (k + 0.5), sh = headOf(lat), st = tailOf(lat);
          const loop = beltLoop(path, st, sh, R + BT, zc, 0.025, uLen, 1.0, lat, o.sharedMaterials);
          vLen = loop.vLen; S.add('belt', loop.geometry);
          for (const sp of [sh, st]) S.put('wear', GEO.pulley, at(sp, lat, path.topAt(sp) + zc).multiply(ROT_X90));   // polias
        }
        // eixos oblíquos das polias (ponta e/ou início em esquadro oblíquo), de perfil a perfil
        const skewShaft = (fn, sRef) => {
          const pA = new THREE.Vector3().setFromMatrixPosition(at(fn(hw + 0.015), hw + 0.015, path.topAt(sRef) + zc));
          const pB = new THREE.Vector3().setFromMatrixPosition(at(fn(-hw - 0.015), -hw - 0.015, path.topAt(sRef) + zc));
          const d = pB.clone().sub(pA), m = new THREE.Matrix4().compose(pA.clone().add(pB).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()), new THREE.Vector3(1, 1, 1));
          S.put('steel', cylGeo(0.015, d.length(), 8), m);
        };
        if (o.miter) skewShaft(headOf, L);
        if (o.miterStart) skewShaft(tailOf, 0);
      } else {
        const loop = beltLoop(path, sTail, sHead, R + BT, zc, hw - 0.003, uLen, modular ? 0.1016 : 1.0, 0, o.sharedMaterials);
        vLen = loop.vLen;
        S.add('belt', loop.geometry);
      }
      // zonas de acúmulo (sorter): trecho em grade de roletes, caixa de motor na coluna e fotocélula por zona
      const zSide = o.zoneSide === 'right' ? -1 : 1;
      for (const [z0, z1] of o.zones) {
        // Na lona, a zona é um trecho de grade por cima. No tapete modular a esteira INTEIRA já é grade
        // (inclusive a volta no tambor), então não há sobreposição: só motor e fotocélula por zona.
        if (!modular) {
          const zt = HAS_DOM ? modularTextures(C.zone) : {};
          const makeZone = () => {
            const zown = Object.fromEntries(Object.entries(zt).map(([k, t]) => [k, t.clone()]));
            return { material: new THREE.MeshStandardMaterial({ color: zt.map ? 0xffffff : C.zone, roughness: 0.45, ...zown, alphaTest: 0.5, side: THREE.DoubleSide }), tex: Object.values(zown), vLen: 0.1016 };
          };
          const zs = o.sharedMaterials ? this.sharedSurface('zona:' + C.zone, makeZone) : makeZone();
          if (!o.sharedMaterials) zs.tex.forEach((t) => extraAnim.push({ t, vLen: 0.1016 }));
          const zm = zs.material;
          const zg = sweep(path, [[hw - 0.004, 0.005], [-hw + 0.004, 0.005]], { s0: z0, s1: z1, closed: false, uLen: 0.1016, vLen: 0.1016 });
          const zmesh = new THREE.Mesh(zg, zm); zmesh.name = 'zona'; zmesh.receiveShadow = true; group.add(zmesh);
        }
        const sm = (z0 + z1) / 2, top = path.topAt(sm), lBox = zSide * (hw + 0.05);
        if (o.zoneMotors !== false) {   // pista do meio de um merge não tem espaço lateral: só fotocélula
          const mb = at(sm, lBox, top, false);
          I.add('drive_post', zSide > 0 ? mb : mb.multiply(MIRROR_L));
          S.put('paint', tubeGeo(0.03, 0.03, 0.04, 0.003), at(sm, zSide * (hw + 0.033), top - 0.08, false));       // suporte no perfil
          const postL = zSide * (hw + 0.05 + 0.085), postH = top - 0.30 - 0.106;
          if (postH > 0.1) { S.put('paint', tubeGeo(0.04, postH, 0.04, 0.003), at(sm, postL, 0.106 + postH / 2, false)); I.add('foot', at(sm, postL, 0, false)); }
        }
        sidePart('sensor', z1 - 0.12, -zSide, 0.015, 0.02);
        sidePart('reflector', z1 - 0.12, zSide, 0.015, 0.02);
      }
      // mesa de deslizamento (lona) / tiras de desgaste escuras (modular)
      if (modular) for (const l of [-hw * 0.6, 0, hw * 0.6]) S.add('wear', sweep(path, rect(l - 0.006, l + 0.006, -BT - 0.012, -BT - 0.002), { s0: sTail, s1: sHead }));
      else S.add('zinc', sweep(path, rect(-hw + 0.004, hw - 0.004, -0.016, -0.012), { s0: o.miterStart ? Math.max(sideStart(1), sideStart(-1)) + (R + BT + 0.03) : sTail, s1: o.miter ? Math.min(sideEnd(1), sideEnd(-1)) - (R + BT + 0.03) : sHead }));
      // tambores com eixo e mancais (não nas pontas em esquadro oblíquo, que têm polias no eixo inclinado)
      for (const s of [sHead, sTail].filter((s) => !(strips && ((s === sHead && o.miter) || (s === sTail && o.miterStart))))) {
        // tambor zincado (lona) / tambor de engrenagens em polímero escuro (modular)
        S.put(modular ? 'wear' : 'zinc', cylGeo(R, w + 0.004, 18, true), at(s, 0, path.topAt(s) + zc).multiply(ROT_X90));
        S.put('steel', cylGeo(0.015, w + 0.16, 8), at(s, 0, path.topAt(s) + zc).multiply(ROT_X90));
        for (const side of [1, -1]) sidePart('bearing', s, side, 0.015, zc);
      }
      // roletes de retorno a cada ~2,5 m
      const nIdl = Math.max(0, Math.floor((sHead - sTail) / 2.5)), list = [];
      for (let i = 1; i <= nIdl; i++) {
        const s = sTail + (sHead - sTail) * i / (nIdl + 1);
        list.push(at(s, 0, path.topAt(s) + zc - R - BT - 0.026).multiply(new THREE.Matrix4().makeScale(1, 1, w + 0.02)));
      }
      rollers = { base: list, angle: 0, r: 0.025, dir: 1 };   // retorno anda para trás → giro invertido
      list.forEach((m) => I.add('roller', m));
    } else {
      // roletes Ø50 a cada 75 mm, girando
      const r = 0.025, pitch = o.rollerPitch ?? 0.075, list = [];
      // skew: roletes inclinados em planta (alinham a caixa contra o trilho de um lado)
      const sk = THREE.MathUtils.degToRad(o.skew), rl = o.skew ? w * 0.94 : w;
      const skM = new THREE.Matrix4().makeRotationY(sk);
      for (let s = 0.05; s <= L - 0.04; s += pitch) list.push(at(s, 0, path.topAt(s) - r).multiply(skM).multiply(new THREE.Matrix4().makeScale(1, 1, rl)));
      rollers = { base: list, angle: 0, r, dir: -1 };
      list.forEach((m) => I.add('roller', m));
      // protetor de corrente no lado do motor + tampas das pontas
      const ms = o.motorSide === 'left' ? 1 : -1;
      S.add('guard', sweep(path, ensureCCW(rect(ms * (hw + 0.05), ms * (hw + 0.075), -0.1, -0.005).map(([l, z]) => [l, z])), {}));
      for (const s of [0.004, L - 0.004]) S.put('paint', new THREE.BoxGeometry(0.006, 0.09, w + 0.03), at(s, 0, path.topAt(s) - 0.055));
    }

    // ---- motorredutor ----------------------------------------------------------------------
    // O motor PUXA: fica sempre na cabeceira de descarga (para onde a esteira anda). speed < 0 = anda para o início.
    if (o.motor) {
      let side = o.motorSide === 'left' ? 1 : -1; const fwd = o.speed >= 0;
      let s = roller ? (fwd ? L - 0.35 : 0.35) : (fwd ? sHead : sTail);
      // ponta oblíqua: acionamento no lado mais comprido, recuado da junção
      if (o.miter) { side = sideEnd(1) > sideEnd(-1) ? 1 : -1; s = sideEnd(side) - 0.45; }
      // corpo do motor/caixa sempre voltado para dentro da esteira
      const flip = fwd ? new THREE.Matrix4() : new THREE.Matrix4().makeRotationY(Math.PI).multiply(MIRROR_L);
      const m = at(s, side * (hw + (roller ? 0.075 : 0.015)), path.topAt(s) + (roller ? -0.05 : zc)).multiply(flip);
      I.add(o.motorCover ? 'drive_box' : 'gearmotor', side > 0 ? m : m.multiply(MIRROR_L));
    }

    // ---- fotocélula + refletor ------------------------------------------------------------
    const sensors = o.sensors === undefined ? (L > 1.5 ? [L - 0.5] : []) : (o.sensors || []);
    const sSide = o.motorSide === 'left' ? -1 : 1;
    for (const s of sensors) {
      const a = roller ? 0.011 : 0.015, z = roller ? -0.008 : 0.02;
      sidePart('sensor', s, sSide, a, z);
      sidePart('reflector', s, -sSide, a, z);
    }

    // ---- botoeira de emergência -----------------------------------------------------------
    if (o.estop) sidePart('estop', typeof o.estop === 'number' ? o.estop : Math.min(0.8, L / 2), o.motorSide === 'left' ? 1 : -1, roller ? 0.011 : 0.015, roller ? -0.008 : 0.02);

    // ---- guias laterais -------------------------------------------------------------------
    if (o.guides) {
      const a = roller ? 0.011 : 0.015, z = roller ? -0.008 : 0.02;
      // guides: true (dois lados) | 'left' | 'right' (ex.: junção, guia só do lado oposto à entrada)
      for (const side of (o.guides === 'left' ? [1] : o.guides === 'right' ? [-1] : [1, -1])) {
        const lr = side * (hw + a - 0.06), zr = z + 0.06;
        S.add('alu', sweep(path, ensureCCW(rect(lr - side * 0.005, lr + side * 0.009, zr - 0.015, zr + 0.015)), { s0: 0.05, s1: L - 0.05 }));
        S.add('uhmw', sweep(path, ensureCCW(rect(lr - side * 0.009, lr - side * 0.005, zr - 0.013, zr + 0.013)), { s0: 0.05, s1: L - 0.05 }));
        for (let s = 0.3; s < L - 0.1; s += 1.0) sidePart('guide_holder', s, side, a, z);
      }
    }

    S.build(group, materials);
    const rollerTint = roller && C.roller != null
      ? this.mat(`pu${C.roller}`, () => new THREE.MeshStandardMaterial({ color: C.roller, roughness: 0.4, metalness: 0.05 })) : null;
    const inst = I.build(group, (name, m) => (name.startsWith('roller') && rollerTint && m.name === 'aco_zincado' ? rollerTint : null));

    // Estrutura × transporte: tudo que não é a superfície que carrega a caixa (lona, tapete, zonas, roletes de
    // transporte) é "estrutura" e ganha material próprio, para o slider de opacidade não afetar a esteira.
    group.traverse((m) => {
      if (!m.isMesh) return;
      const transport = m.name === 'belt' || m.name === 'zona' || (roller && m.name.startsWith('roller'));
      if (!transport) { m.userData.structure = true; m.material = this.structMaterial(m.material); }
      if (DETAIL.has(m.name) && !(roller && m.name.startsWith('roller'))) { m.userData.detail = true; m.castShadow = false; }
    });

    group.name = o.name ?? `esteira-${o.type}`;
    group.userData = { path, type: o.type, width: w, speed: o.speed, length: L, kit: this, animate: true, rollerMeshes: null, colors: C, frameDepth: -FB, legSpacing: o.legs ? o.legSpacing : 0 };
    this.conveyors.push(group);
    const rollerMeshes = inst.filter((x) => x.name === 'roller');
    const tmp = new THREE.Matrix4(), rot = new THREE.Matrix4();
    group.update = (dt) => {
      const sp = group.userData.speed;
      for (const t of animTex) t.offset.y = (t.offset.y - (sp * dt) / vLen) % 1;
      for (const a of extraAnim) a.t.offset.y = (a.t.offset.y - (sp * dt) / a.vLen) % 1;
      if (rollers && rollers.base.length && rollerMeshes.length && group.userData.animate && rollerMeshes[0].im.parent) {   // parent nulo = já foi para um lote otimizado
        rollers.angle = (rollers.angle + rollers.dir * (sp * dt) / rollers.r) % (Math.PI * 2);
        rot.makeRotationZ(rollers.angle);
        for (const { im, mir } of rollerMeshes) {
          rollers.base.forEach((b, i) => { tmp.multiplyMatrices(b, rot); if (mir) tmp.premultiply(MZ); im.setMatrixAt(i, tmp); });
          im.instanceMatrix.needsUpdate = true;
        }
      }
    };
    LITE.on = false;
    return group;
  }
}

// Junta TODAS as esteiras de uma cena em poucos lotes de desenho (chame uma vez, depois de criar as esteiras):
//  - peças instanciadas iguais (mesma geometria + material) de esteiras diferentes viram um único InstancedMesh;
//  - estrutura estática com o mesmo material vira uma única malha.
// A lona, o tapete, as zonas e os roletes que giram ficam como estão (são animados por esteira).
export function optimizeConveyors(root) {
  root.updateMatrixWorld(true);
  const ims = new Map(), meshes = new Map(), remove = [], tmp = new THREE.Matrix4(), mi = new THREE.Matrix4();
  root.traverse((o) => {
    if (!o.userData.structure) return;
    if (o.isInstancedMesh) {
      if (o.name === 'roller' && !o.userData.structure) return;
      const mir = o.matrixWorld.determinant() < 0, k = `${o.geometry.uuid}|${o.material.uuid}|${mir}`;
      if (!ims.has(k)) ims.set(k, { geo: o.geometry, mat: o.material, mir, name: o.name, list: [] });
      for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, mi); ims.get(k).list.push(tmp.multiplyMatrices(o.matrixWorld, mi).clone()); }
      remove.push(o);
    } else if (o.isMesh) {
      const k = o.material.uuid;
      if (!meshes.has(k)) meshes.set(k, { mat: o.material, name: o.name, geos: [] });
      meshes.get(k).geos.push(o.geometry.clone().applyMatrix4(o.matrixWorld));
      remove.push(o);
    }
  });
  remove.forEach((o) => o.parent.remove(o));
  const out = new THREE.Group(); out.name = 'estrutura-otimizada';
  for (const { geo, mat, mir, name, list } of ims.values()) {
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, mir ? MZ.clone().multiply(m) : m));
    if (mir) im.scale.z = -1;
    im.name = name; im.userData.structure = true; im.castShadow = im.receiveShadow = true;
    im.computeBoundingSphere(); out.add(im);
  }
  for (const { mat, name, geos } of meshes.values()) {
    for (const g of geos) { g.clearGroups(); for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n); }
    const indexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
    const m = new THREE.Mesh(mergeGeometries(indexed, false), mat);
    m.name = name; m.userData.structure = true; m.castShadow = m.receiveShadow = true; out.add(m);
  }
  root.add(out);
  return { instancedBatches: ims.size, staticBatches: meshes.size, removed: remove.length };
}

// =============================================================================================
// OTIMIZAÇÃO PARA MILHARES DE ESTEIRAS (recomendada no lugar de optimizeConveyors)
//   const opt = optimizeScene(raizDasEsteiras, { chunk: 24, near: 35 });
//   no loop: kit.update(dt); opt.update(camera); for (const c of esteiras) c.update(dt);
// O que faz:
//  1. divide a cena em BLOCOS de `chunk` metros: o three.js deixa de desenhar os blocos fora da tela;
//  2. dentro de cada bloco, junta tudo que é igual num lote só (peças instanciadas e estrutura/lonas por material);
//  3. LOD por bloco: perto da câmera, as peças detalhadas; longe, as versões *_lo do GLB (10–40 triângulos) e as
//     peças pequenas (mancal, parafuso, sensor…) somem; os roletes só giram nos blocos perto.
const FAR_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
const FAR_MAT_T = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.2 });
function flipWinding(g) {
  if (g.index) { const a = g.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; } g.index.needsUpdate = true; return; }
  for (const att of Object.values(g.attributes)) { const a = att.array, k = att.itemSize; for (let i = 0; i < att.count; i += 3) for (let j = 0; j < k; j++) { const t = a[(i + 1) * k + j]; a[(i + 1) * k + j] = a[(i + 2) * k + j]; a[(i + 2) * k + j] = t; } att.needsUpdate = true; }
}
// Silhueta para MUITO longe (~50 triângulos por esteira): faixa da lona, laterais do perfil e traços dos pés.
function silhouetteFromOpts(o) {
  const C = { ...DEFAULT_COLORS, ...(o.colors ?? {}) };
  const path = o.path ?? new ConveyorPath(o.points, { radius: o.radius ?? 0.8, heights: o.heights ?? null, height: o.height ?? 0.85 });
  return silhouette({ userData: { path, width: o.width ?? 0.6, type: o.type ?? 'belt', colors: C, frameDepth: o.type === 'roller' ? 0.1 : 0.15, legSpacing: o.legs === false ? 0 : (o.legSpacing ?? 2.0), length: path.length } });
}
function silhouette(conv) {
  const u = conv.userData, P = u.path, hw = u.width / 2, C = u.colors ?? DEFAULT_COLORS, fd = u.frameDepth ?? 0.15;
  const top = u.type === 'roller' ? (C.roller ?? 0xb9bdc1) : u.type === 'modular' ? C.modular : u.type === 'strips' ? C.strip : C.belt;
  const frameC = u.type === 'roller' ? C.rollerFrame : C.paint;
  const parts = [];
  const paint = (g, hex) => { const col = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) col.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.deleteAttribute('uv'); return g; };
  parts.push(paint(sweep(P, [[hw, 0], [-hw, 0]], { closed: false }), top));                                    // lona
  for (const sd of [1, -1]) parts.push(paint(sweep(P, sd > 0 ? [[hw + 0.04, -fd], [hw + 0.04, 0.02]] : [[-hw - 0.04, 0.02], [-hw - 0.04, -fd]], { closed: false }), frameC));  // perfis
  if (u.legSpacing) {
    const n = Math.max(2, Math.ceil((u.length - 0.7) / u.legSpacing) + 1);
    for (let i = 0; i < n; i++) {
      const s = 0.35 + (u.length - 0.7) * i / (n - 1), y = P.topAt(s) - fd;
      for (const sd of [1, -1]) {                                                                        // pé = 2 planos em cruz
        const m = P.frameAt(s, sd * (hw + 0.03), y / 2, new THREE.Matrix4());
        for (const rot of [0, Math.PI / 2]) parts.push(paint(new THREE.PlaneGeometry(0.05, y).applyMatrix4(new THREE.Matrix4().makeRotationY(rot)).applyMatrix4(m), C.paint));
      }
    }
  }
  return parts;
}
const SIL_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide });

const IDENT = new THREE.Matrix4();
// Depois que a geometria estática vai para a placa de vídeo, a cópia na memória do JavaScript não serve mais
// (não usamos raycast nesses lotes). Liberar essa cópia reduz muito a memória em cenas com milhares de esteiras.
function freeAfterUpload(geo) {
  const free = function () { this.array = new this.array.constructor(0); };
  for (const a of Object.values(geo.attributes)) a.onUpload(free);
  geo.index?.onUpload(free);
}
export function optimizeScene(root, { chunk = 24, near = 35, far = 90, kit = null, freeCPU = true, silhouettes = true } = {}) {
  root.updateMatrixWorld(true);
  const convOf = (o) => { for (let p = o; p; p = p.parent) if (p.userData?.kit) return p; return null; };
  root.traverse((o) => { if (!kit && o.userData?.kit) kit = o.userData.kit; });
  const chunks = new Map(), remove = [], mi = new THREE.Matrix4(), v = new THREE.Vector3();
  const getChunk = (p) => {
    const kx = Math.floor(p.x / chunk), kz = Math.floor(p.z / chunk), key = `${kx},${kz}`;
    if (!chunks.has(key)) chunks.set(key, { center: new THREE.Vector3((kx + 0.5) * chunk, 0.8, (kz + 0.5) * chunk), ims: new Map(), statics: new Map(), rollerIMs: [], convs: new Set(), sil: [], level: 0 });
    return chunks.get(key);
  };
  const addInst = (c, lod, geo, mat, m, name, shadow) => {
    const mir = m.determinant() < 0, k = `${lod}|${geo.uuid}|${mat.uuid}|${mir}`;
    if (!c.ims.has(k)) c.ims.set(k, { lod, geo, mat, mir, name, shadow, list: [] });
    c.ims.get(k).list.push(m);
  };
  const loDone = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const conv = convOf(o); if (!conv) return;
    const isDetail = !!o.userData.detail;
    if (o.isInstancedMesh) {
      // roletes de transporte: continuam animados por esteira (perto); longe, um lote estático de roller_lo
      if (o.name === 'roller' && conv.userData.type === 'roller') {
        const P = conv.userData.path, pc = P.getPose(conv.userData.length / 2), c = getChunk(v.set(pc.x, 0, pc.z));
        c.rollerIMs.push(o); c.convs.add(conv);
        const lo = kit?.parts.roller_lo?.[0], firstSub = kit?.parts.roller?.[0]?.geometry === o.geometry;
        if (lo && firstSub) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, mi); addInst(c, 'far', lo.geometry, o.material, o.matrixWorld.clone().multiply(mi), 'roller_lo', true); }
        return;
      }
      const loKey = `${o.parent.uuid}|${o.name}|${o.matrixWorld.determinant() < 0}`;
      const lo = kit?.parts[`${o.name}_lo`], keepFar = !isDetail || o.name === 'foot';
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, mi); const m = o.matrixWorld.clone().multiply(mi);
        const c = getChunk(v.setFromMatrixPosition(m));
        addInst(c, 'near', o.geometry, o.material, m, o.name, o.castShadow);
        if (!loDone.has(loKey) && keepFar) {
          if (lo) for (const sub of lo) addInst(c, 'far', sub.geometry, o.userData.structure && kit ? kit.structMaterial(sub.material) : sub.material, m, `${o.name}_lo`, !isDetail);
          else addInst(c, 'far', o.geometry, o.material, m, o.name, o.castShadow);
        }
      }
      loDone.add(loKey);
      remove.push(o);
    } else {
      o.geometry.computeBoundingSphere();
      const c = getChunk(v.copy(o.geometry.boundingSphere.center).applyMatrix4(o.matrixWorld));
      const k = `${isDetail ? 'near' : 'all'}|${o.material.uuid}`;
      if (!c.statics.has(k)) c.statics.set(k, { lod: isDetail ? 'near' : 'all', mat: o.material, name: o.name, ud: { ...o.userData }, shadow: o.castShadow, geos: [] });
      c.statics.get(k).geos.push(o.matrixWorld.equals(IDENT) ? o.geometry : o.geometry.applyMatrix4(o.matrixWorld));   // sem clonar: o original sai da cena
      remove.push(o);
    }
  });
  const inRoot = (o) => { for (let q = o; q; q = q.parent) if (q === root) return true; return false; };
  for (const cv of kit?.conveyors ?? []) {
    if (cv.userData.optimized || !inRoot(cv)) continue;   // só as esteiras desta raiz, uma vez só
    cv.userData.optimized = true;
    if (!silhouettes) continue;
    const P = cv.userData.path, pc = P.getPose(cv.userData.length / 2);
    getChunk(v.set(pc.x, 0, pc.z)).sil.push(...silhouette(cv));
  }
  remove.forEach((o) => o.parent.remove(o));
  // só esteiras de roletes continuam animando (e só nos blocos perto); o resto já é estático
  for (const cv of kit?.conveyors ?? []) if (cv.userData.type !== 'roller') cv.userData.animate = false;
  const out = new THREE.Group(); out.name = 'cena-otimizada';
  let batches = 0;
  for (const c of chunks.values()) {
    c.g = { near: new THREE.Group(), far: new THREE.Group(), all: new THREE.Group(), xfar: new THREE.Group() };
    // LONGE: assa todas as peças simples do bloco numa malha só, com a cor de cada material gravada nos vértices.
    const bake = { true: [], false: [] };
    for (const e of c.ims.values()) {
      if (e.lod !== 'far') continue;
      const col = (e.mat.userData?.c0 ?? e.mat.color ?? new THREE.Color(0x888888));
      for (const m of e.list) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', e.geo.attributes.position.clone()); g.setAttribute('normal', e.geo.attributes.normal.clone());
        if (e.geo.index) g.setIndex(e.geo.index.clone());
        g.applyMatrix4(m);
        if (m.determinant() < 0) flipWinding(g);
        const n = g.attributes.position.count, ca = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
        g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
        bake[!!e.mat.userData?.structure].push(g);
      }
    }
    for (const st of [true, false]) {
      const geos = bake[st]; if (!geos.length) continue;
      const mixed = geos.some((g) => !g.index) && geos.some((g) => g.index);
      const mesh = new THREE.Mesh(mergeGeometries(mixed ? geos.map((g) => (g.index ? g.toNonIndexed() : g)) : geos, false), st && kit ? kit.structMaterial(FAR_MAT) : FAR_MAT_T);
      geos.forEach((g) => g.dispose());
      mesh.geometry.computeBoundingSphere(); if (freeCPU) freeAfterUpload(mesh.geometry);
      mesh.userData.ownGeo = true; mesh.name = 'longe'; mesh.userData.structure = st; mesh.castShadow = st; mesh.receiveShadow = true;
      c.g.far.add(mesh); batches++;
    }
    for (const e of c.ims.values()) {
      if (e.lod === 'far') continue;
      const im = new THREE.InstancedMesh(e.geo, e.mat, e.list.length);
      e.list.forEach((m, i) => im.setMatrixAt(i, e.mir ? MZ.clone().multiply(m) : m));
      if (e.mir) im.scale.z = -1;
      im.name = e.name; im.userData.structure = !!e.mat.userData?.structure; im.castShadow = e.shadow; im.receiveShadow = true;
      im.computeBoundingSphere(); c.g[e.lod].add(im); batches++;
    }
    for (const e of c.statics.values()) {
      const geos = e.geos, mixed = geos.some((g) => !g.index) && geos.some((g) => g.index);
      for (const g of geos) { g.clearGroups(); for (const n of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(n)) g.deleteAttribute(n); }
      const mesh = new THREE.Mesh(mergeGeometries(mixed ? geos.map((g) => (g.index ? g.toNonIndexed() : g)) : geos, false), e.mat);
      geos.forEach((g) => g.dispose());
      mesh.name = e.name; Object.assign(mesh.userData, e.ud); mesh.castShadow = e.shadow; mesh.receiveShadow = true;
      mesh.geometry.computeBoundingSphere(); if (freeCPU) freeAfterUpload(mesh.geometry);
      mesh.userData.ownGeo = true; c.g[e.lod].add(mesh); batches++;
    }
    if (c.sil.length) {
      const sm = new THREE.Mesh(mergeGeometries(c.sil.map((g) => (g.index ? g.toNonIndexed() : g)), false), SIL_MAT);
      sm.geometry.computeBoundingSphere(); if (freeCPU) freeAfterUpload(sm.geometry);
      sm.userData.ownGeo = true; sm.name = 'silhueta'; sm.receiveShadow = true; c.g.xfar.add(sm); batches++;
    }
    c.g.far.visible = false; c.g.xfar.visible = false;
    out.add(c.g.all, c.g.near, c.g.far, c.g.xfar);
  }
  root.add(out);
  // estático não precisa recalcular matriz a cada quadro; grupos de esteira que ficaram vazios saem da cena
  for (const cv of kit?.conveyors ?? []) if (cv.parent && cv.children.length === 0) cv.parent.remove(cv);
  out.traverse((o) => { o.updateMatrix(); o.matrixAutoUpdate = false; });
  out.updateMatrixWorld(true);
  const list = [...chunks.values()];
  const api = {
    chunks: list.length, batches, lodScale: 1, farScale: null, minLevel: 0, list, root: out,
    update(camera) {
      const cp = camera.position, nearD = near * api.lodScale, farD = far * (api.farScale ?? api.lodScale);
      for (const c of list) {
        // nível 0 = perto (detalhado), 1 = longe (peças simples), 2 = muito longe (silhueta). Histerese de 10%.
        const d = cp.distanceTo(c.center), h = (lim, lvl) => (c.level >= lvl ? d > lim * 0.9 : d > lim * 1.1);
        const level = Math.max(api.minLevel, h(farD, 2) ? 2 : h(nearD, 1) ? 1 : 0);
        if (level === c.level) continue;
        c.level = level;
        c.g.all.visible = level < 2; c.g.near.visible = level === 0; c.g.far.visible = level === 1; c.g.xfar.visible = level === 2;
        const isNear = level === 0;
        for (const im of c.rollerIMs) im.visible = isNear;
        for (const cv of c.convs) cv.userData.animate = isNear;
      }
    },
  };
  return api;
}

// =============================================================================================
// MATERIAL "BATATA": troca os materiais realistas (PBR, caros por pixel) por Lambert, que só calcula luz difusa.
// Mesma cor, textura, transparência e furos. setMaterialQuality(cena, 'lambert' | 'pbr').
const lambertCache = new WeakMap();
function toLambert(m) {
  if (lambertCache.has(m)) return lambertCache.get(m);
  const l = new THREE.MeshLambertMaterial({
    color: m.color, map: m.map ?? null, alphaMap: m.alphaMap ?? null, alphaTest: m.alphaTest, side: m.side,
    vertexColors: m.vertexColors, transparent: m.transparent, opacity: m.opacity,
    emissive: m.emissive ?? new THREE.Color(0), emissiveMap: m.emissiveMap ?? null, emissiveIntensity: m.emissiveIntensity ?? 1,
  });
  // metal no Lambert fica claro demais: escurece um pouco o que era metálico
  if ((m.metalness ?? 0) > 0.5) l.color = m.color.clone().multiplyScalar(0.75);
  l.userData = m.userData; l.name = m.name;
  lambertCache.set(m, l);
  return l;
}
export function setMaterialQuality(root, mode) {
  root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    if (mode === 'lambert') {
      if (o.material.isMeshLambertMaterial) return;
      o.userData.pbr = o.material; o.material = toLambert(o.material);
    } else if (o.userData.pbr) { o.material = o.userData.pbr; delete o.userData.pbr; }
  });
}

// =============================================================================================
// QUALIDADE ADAPTATIVA: mede o tempo de quadro e sobe/desce o nível para manter o fps alvo.
//   const q = new AdaptiveQuality({ renderer, scene, camera, composer, sun, opt, target: 55 });
//   no loop: q.render();   (decide sozinho se usa o composer com AO)
// Níveis: 0 alta (AO + sombra + resolução da tela) · 1 média (sem AO) · 2 baixa (sombra estática, resolução 1)
//         3 eco (sem sombra, 0,75) · 4 batata (Lambert, 0,5, detalhe mais perto) · 5 pedra (Lambert, 0,4, sem silhueta de pés)
export class AdaptiveQuality {
  constructor({ renderer, scene, camera, composer = null, sun = null, opt = null, target = 55, level = null, onChange = null }) {
    Object.assign(this, { renderer, scene, camera, composer, sun, opt, target, onChange });
    this.dpr = Math.min(typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1, 2);
    this.samples = []; this.cool = 0; this.goodTime = 0; this.locked = false;
    this.level = level ?? AdaptiveQuality.guessLevel(renderer);
    this.apply();
  }
  static guessLevel(renderer) {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '').toLowerCase();
    if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) return 4;              // sem placa de vídeo
    if (/mali|adreno|powervr|apple gpu|intel\(r\) (hd|uhd) graphics [2-6]/.test(gpu)) return 2;
    if (/intel/.test(gpu)) return 1;
    return 0;
  }
  get names() { return ['alta', 'média', 'baixa', 'eco', 'batata', 'pedra']; }
  apply() {
    const L = this.level, r = this.renderer;
    const pr = [this.dpr, Math.min(this.dpr, 1.5), 1, 0.75, 0.5, 0.4][L];
    r.setPixelRatio(pr);
    if (this.composer) this.composer.setPixelRatio?.(pr);
    r.shadowMap.enabled = L <= 2;
    r.shadowMap.autoUpdate = L <= 1;
    r.shadowMap.needsUpdate = true;
    if (this.sun) this.sun.castShadow = L <= 2;
    setMaterialQuality(this.scene, L >= 4 ? 'lambert' : 'pbr');
    // o Lambert não recebe a luz do mapa de ambiente: compensa com mais luz ambiente (mesma aparência geral)
    this.scene.traverse((o) => {
      if (!o.isHemisphereLight && !o.isAmbientLight) return;
      o.userData.i0 ??= o.intensity;
      o.intensity = o.userData.i0 * (L >= 4 ? 2.6 : 1);
    });
    if (this.opt) { this.opt.lodScale = [1, 1, 0.85, 0.7, 0.5, 0.35][L]; this.opt.minLevel = L >= 5 ? 1 : 0; this.opt.lite = L >= 4; this.opt.farScale = [null, null, null, 0.6, 0.38, 0.2][L]; }
    // Batata/Pedra: desenha só até certa distância; neblina da cor do fundo esconde o corte (como jogo em PC fraco)
    const view = [Infinity, Infinity, Infinity, 220, 120, 75][L];
    if (this.opt && 'viewDist' in this.opt) this.opt.viewDist = view;
    this.fog0 ??= this.scene.fog ?? null;
    if (isFinite(view)) { const bg = this.scene.background?.isColor ? this.scene.background : new THREE.Color(0xd9dcdf); this.scene.fog = new THREE.Fog(bg, view * 0.55, view); }
    else this.scene.fog = this.fog0;
    this.scene.traverse((o) => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => (m.needsUpdate = true)); } });
    this.onChange?.(L, this.names[L]);
  }
  setLevel(L, lock = true) { this.level = Math.max(0, Math.min(5, L)); this.locked = lock; this.samples = []; this.cool = 1.5; this.apply(); }
  render(dt = null) {
    const now = performance.now();
    if (this.last != null && !this.locked) {
      const ms = now - this.last;
      this.samples.push(ms); if (this.samples.length > 60) this.samples.shift();
      this.cool -= ms / 1000;
      if (this.cool <= 0 && this.samples.length >= 5 && this.samples.reduce((x, y) => x + y, 0) > 800) {   // ~1 s de amostras (vale para aparelho lento)
        const sorted = this.samples.slice().sort((a, b) => a - b), med = sorted[Math.floor(sorted.length * 0.5)];
        const budget = 1000 / this.target;
        if (med > budget * 1.12 && this.level < 5) { this.level++; this.apply(); this.samples = []; this.cool = 1.5; this.goodTime = 0; }
        else if (med < budget * 0.55 && this.level > 0) { this.goodTime += ms / 1000; if (this.goodTime > 4) { this.level--; this.apply(); this.samples = []; this.cool = 2; this.goodTime = 0; } }
        else this.goodTime = 0;
      }
    }
    this.last = now;
    if (this.level === 2 && (this.frame = (this.frame ?? 0) + 1) % 30 === 0) this.renderer.shadowMap.needsUpdate = true;   // sombra estática atualizada de vez em quando
    if (this.composer && this.level === 0) this.composer.render(); else this.renderer.render(this.scene, this.camera);
  }
}

// Opacidade da ESTRUTURA (pés, perfis, travessas, motores, mancais, sensores...). A lona, o tapete e os roletes
// de transporte continuam 100% opacos. a = 0..1. Uso: setStructureOpacity(cena, 0.25)
export function setStructureOpacity(root, a) {
  const mats = new Set();
  root.traverse((m) => { if (m.isMesh && m.userData.structure) { mats.add(m.material); m.castShadow = a > 0.4; } });
  for (const mat of mats) {
    const t = a < 0.999;
    if (mat.transparent !== t) { mat.transparent = t; mat.needsUpdate = true; }
    mat.opacity = a;
    // "Fantasma escuro": numa mistura normal, a estrutura escura some no piso claro e fica esbranquiçada.
    // Por isso cor, reflexos do ambiente e verniz caem junto com a opacidade: sobra uma silhueta escura translúcida.
    const u = mat.userData;
    if (!u.c0) { u.c0 = mat.color.clone(); u.env0 = mat.envMapIntensity ?? 1; u.cc0 = mat.clearcoat ?? 0; }
    const k = t ? a * a : 1;
    mat.color.copy(u.c0).multiplyScalar(k);
    if ('envMapIntensity' in mat) mat.envMapIntensity = u.env0 * k;
    if ('clearcoat' in mat && u.cc0) mat.clearcoat = u.cc0 * k;
    mat.depthWrite = !t;
    if (mat.userData.alphaTest0) { const at = t ? Math.min(mat.userData.alphaTest0, a * 0.5) : mat.userData.alphaTest0; if (at !== mat.alphaTest) { mat.alphaTest = at; mat.needsUpdate = true; } }
  }
}

// Coloca um objeto sobre a esteira em s (m), acompanhando curva e rampa. lift = topo da lona → centro do objeto.
const _m = new THREE.Matrix4(), _s = new THREE.Vector3(), _up = new THREE.Vector3();
export function placeOnConveyor(object, conveyor, s, lift = 0, lateral = 0) {
  const path = conveyor.userData?.path ?? conveyor;
  path.frameAt(s, lateral, null, _m, true);
  _m.decompose(object.position, object.quaternion, _s);
  _up.setFromMatrixColumn(_m, 1);
  object.position.addScaledVector(_up, lift);
  return object;
}


// =============================================================================================
// STREAMING (para layouts enormes e aparelhos fracos): constrói SOB DEMANDA, como mundo aberto de jogo.
//   const layout = kit.createLayout(listaDeOpcoes, { chunk: 24, near: 35, far: 90 });
//   scene.add(layout.root);
//   no loop: layout.update(camera, dt)   (faz kit.update, LOD, construção/liberação e anima os roletes)
// - No início só existem as SILHUETAS (cerca de 50 triângulos por esteira, montagem quase instantânea).
// - Ao chegar perto de um bloco, as esteiras dele são montadas aos poucos (budgetMs por quadro) e otimizadas.
// - Ao se afastar bastante, o bloco detalhado é LIBERADO da memória e volta a ser só silhueta.
// Memória e tempo de carga passam a depender da área visível, não do tamanho do layout.
export class ConveyorLayout {
  constructor(kit, optsList, { chunk = 24, near = 35, far = 90, budgetMs = 6, keep = 1.6 } = {}) {
    Object.assign(this, { kit, chunk, near, far, budgetMs, keep, lodScale: 1, farScale: null, minLevel: 0, viewDist: Infinity });
    this.root = new THREE.Group(); this.root.name = 'layout-esteiras';
    this.chunks = new Map();
    const v = new THREE.Vector3();
    for (const o of optsList) {
      const path = o.path ?? new ConveyorPath(o.points, { radius: o.radius ?? 0.8, heights: o.heights ?? null, height: o.height ?? 0.85 });
      const pc = path.getPose(path.length / 2); v.set(pc.x, 0, pc.z);
      const kx = Math.floor(v.x / chunk), kz = Math.floor(v.z / chunk), key = `${kx},${kz}`;
      if (!this.chunks.has(key)) this.chunks.set(key, { key, center: new THREE.Vector3((kx + 0.5) * chunk, 0.8, (kz + 0.5) * chunk), opts: [], sil: null, detail: null, building: null });
      this.chunks.get(key).opts.push({ ...o, path });
    }
    for (const c of this.chunks.values()) {                       // silhuetas: tudo aparece de imediato
      const geos = c.opts.flatMap((o) => silhouetteFromOpts(o)).map((g) => (g.index ? g.toNonIndexed() : g));
      c.sil = new THREE.Mesh(mergeGeometries(geos, false), SIL_MAT);
      geos.forEach((g) => g.dispose());
      c.sil.name = 'silhueta'; c.sil.receiveShadow = true; c.sil.userData.ownGeo = true;
      c.sil.geometry.computeBoundingSphere(); freeAfterUpload(c.sil.geometry);
      c.sil.matrixAutoUpdate = false;
      this.root.add(c.sil);
    }
    this.list = [...this.chunks.values()];
    this.queue = [];
  }
  get stats() {
    let built = 0, building = 0; for (const c of this.list) { if (c.detail) built++; if (c.building) building++; }
    return { blocos: this.list.length, detalhados: built, construindo: building, esteiras: this.list.reduce((a, c) => a + c.opts.length, 0) };
  }
  update(camera, dt = 0) {
    this.kit.update(dt);
    const cp = camera.position, buildD = this.near * this.lodScale * 1.7, dropD = buildD * this.keep;
    for (const c of this.list) {
      const d = cp.distanceTo(c.center);
      if (!c.detail && !c.building && d < buildD) { c.building = { i: 0, group: new THREE.Group(), d }; this.queue.push(c); }
      if (c.detail && d > dropD) this.release(c);
      const vis = d < this.viewDist + this.chunk; if (c.detail) c.detail.group.visible = vis;
      if (!vis) { c.sil.visible = false; if (c.building) c.building.d = d; continue; }
      if (c.detail) { c.detail.api.lodScale = this.lodScale; c.detail.api.farScale = this.farScale; c.detail.api.minLevel = this.minLevel; c.detail.api.update(camera); c.sil.visible = c.detail.api.list[0]?.level === 2; }
      else c.sil.visible = true;
      if (c.building) c.building.d = d;
    }
    // constrói os blocos mais próximos primeiro, dentro do orçamento de tempo do quadro
    this.queue.sort((a, b) => a.building.d - b.building.d);
    const t0 = performance.now();
    // aparelho lento (quadro > 33 ms): constrói só 2 ms por quadro, para a montagem nunca derrubar o fps
    const budget = dt > 0.033 ? Math.min(2, this.budgetMs) : this.budgetMs;
    while (this.queue.length && performance.now() - t0 < budget) {
      const c = this.queue[0], b = c.building;
      if (b.d > dropD) { this.queue.shift(); c.building = null; continue; }
      if (b.i < c.opts.length) { b.group.add(this.kit.createConveyor({ ...c.opts[b.i++], lite: this.lite || this.minLevel >= 1 })); continue; }
      const api = optimizeScene(b.group, { chunk: 1e6, near: this.near, far: this.far, kit: this.kit, silhouettes: false });
      for (const ch of api.list) { ch.center.copy(c.center); ch.g.xfar.visible = false; ch.g.xfar.parent?.remove(ch.g.xfar); }   // centro real do bloco; a silhueta dele já existe
      c.detail = { api, group: b.group, convs: b.group.children.filter((x) => x.userData?.kit) };
      this.root.add(b.group); c.building = null; this.queue.shift();
    }
    for (const c of this.list) if (c.detail) for (const cv of c.detail.convs) cv.update(dt);
  }
  release(c) {                                                       // libera o bloco detalhado (volta a ser silhueta)
    const g = c.detail.group;
    g.traverse((o) => {
      if (o.userData?.ownGeo) o.geometry.dispose();
      if (o.isInstancedMesh) o.dispose();
    });
    g.parent?.remove(g);
    const dead = new Set(c.detail.convs);
    this.kit.conveyors = this.kit.conveyors.filter((cv) => !dead.has(cv));
    c.detail = null; c.sil.visible = true;
  }
}
VideoConveyorKit.prototype.createLayout = function (optsList, options) { return new ConveyorLayout(this, optsList, options); };
