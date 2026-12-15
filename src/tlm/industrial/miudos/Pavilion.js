import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { wallLogo3D } from './WallLogo3D.js';
import logoUrl from './teknike-logo.svg?url';

/**
 * Galpão do Miudos3D (ModernPavilion, pavilhão moderno de 2026-12-03) dimensionado em volta de qualquer layout:
 *  - fachada com rodapé de concreto grafite, painéis isotérmicos brancos com juntas, faixa Verde Teknike e faixa
 *    contínua de janelas altas; portão seccional com marquise e porta de pedestres na frente (maxZ);
 *  - pilares grafite com protetor zebrado, pórticos de alma cheia, terças, forro branco com claraboias e perfis LED;
 *  - parede de marca no fundo (minZ): painel Floresta de canto cortado com o logotipo oficial em 3D.
 * Mesmo visual do Miudos; o tamanho (vãos, pé-direito) se ajusta ao layout. Peças agrupadas por lado
 * (fundo, frente, esquerda, direita, cobertura) e fundidas por material: poucas chamadas de desenho, e o editor
 * esconde o lado que fica entre a câmera e o layout (setPavilionCutaway).
 */
const C = { graphite: 0x2c3136, concrete: 0x55595c, panel: 0xf1f3f4, joint: 0xc9ced2, green: 0x56b951, forest: 0x0b2a1d, liner: 0xeef0f1 };
const std = (name, color, o = {}) => new THREE.MeshStandardMaterial({ name, color, roughness: 0.6, metalness: 0.1, ...o });
const unitBox = new THREE.BoxGeometry(1, 1, 1);
const V = (x, y, z) => new THREE.Vector3(x, y, z);

let logoCanvas = null, logoPromise = null;
/** Carrega (uma vez) o logotipo oficial rasterizado num canvas largo; sem DOM (testes), não faz nada. */
export function loadPavilionLogo() {
  if (logoCanvas || typeof document === 'undefined' || typeof Image === 'undefined') return Promise.resolve(logoCanvas);
  return (logoPromise ??= (async () => {
    try {
      const img = new Image(); img.src = logoUrl; await img.decode();
      const vw = img.naturalWidth || 499, vh = img.naturalHeight || 142, c = document.createElement('canvas');
      c.width = 1800; c.height = Math.round(1800 * vh / vw);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      logoCanvas = c;
    } catch { /* sem logo: o painel fica liso */ }
    return logoCanvas;
  })());
}

let hazardTex = null;
function hazard() {
  if (hazardTex || typeof document === 'undefined') return hazardTex;
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); g.fillStyle = '#e8b40c'; g.fillRect(0, 0, S, S); g.fillStyle = '#1a1a1a';
  for (let i = -S; i < S * 2; i += 48) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 24, 0); g.lineTo(i + 24 + S, S); g.lineTo(i + S, S); g.closePath(); g.fill(); }
  hazardTex = new THREE.CanvasTexture(c); hazardTex.colorSpace = THREE.SRGBColorSpace; hazardTex.wrapS = hazardTex.wrapT = THREE.RepeatWrapping; hazardTex.userData.shared = true;
  return hazardTex;
}

function box(p, w, h, d, m, x, y, z, o = {}) {
  const mesh = new THREE.Mesh(unitBox, m);
  mesh.scale.set(w, h, d); mesh.position.set(x, y, z);
  if (o.ry) mesh.rotation.y = o.ry;
  p.add(mesh); return mesh;
}
function beam(p, a, b, w, h, m) {
  const len = a.distanceTo(b), mesh = new THREE.Mesh(unitBox, m);
  mesh.scale.set(w, h, len); mesh.position.copy(a).add(b).multiplyScalar(0.5); mesh.lookAt(b);
  p.add(mesh); return mesh;
}

/**
 * @param {{minX:number,maxX:number,minZ:number,maxZ:number,height?:number}} inner área interna do galpão
 * @returns {THREE.Group} galpão; userData.size = {minX,maxX,minZ,maxZ,H}; filhos 'lado:*' para o corte
 */
export function buildPavilion(inner) {
  const { minX, maxX, minZ, maxZ } = inner, H = inner.height ?? 12;
  const W = maxX - minX, D = maxZ - minZ, zc = (minZ + maxZ) / 2, hd = D / 2, t = 0.2;
  const bays = Math.max(1, Math.round(W / 8.2)), sp = W / bays;   // vãos do Miudos (8,2 m), ajustados ao comprimento
  const xs = Array.from({ length: bays + 1 }, (_, i) => minX + i * sp);
  const ridge = H + 1.0, roofY = (z) => H + (1 - Math.abs(z - zc) / hd) * (ridge - H);
  const M = {
    base: std('pav:rodape', C.concrete, { roughness: 0.92, metalness: 0 }),
    panel: std('pav:painel', C.panel, { roughness: 0.42, metalness: 0.25 }),
    joint: std('pav:junta', C.joint, { roughness: 0.5, metalness: 0.3 }),
    green: std('pav:verde', C.green, { roughness: 0.35, emissive: C.green, emissiveIntensity: 0.12 }),
    glass: std('pav:janela', 0xdbe8ef, { roughness: 0.08, metalness: 0.4, emissive: 0xd6e6f0, emissiveIntensity: 0.55 }),
    frame: std('pav:caixilho', C.graphite, { roughness: 0.45, metalness: 0.6 }),
    steel: std('pav:estrutura', C.graphite, { roughness: 0.5, metalness: 0.55 }),
    liner: std('pav:forro', C.liner, { roughness: 0.7, metalness: 0.1, side: THREE.DoubleSide }),
    sky: std('pav:claraboia', 0xf4f8fb, { roughness: 0.2, emissive: 0xeef5fb, emissiveIntensity: 0.9 }),
    forest: std('pav:floresta', C.forest, { roughness: 0.55, metalness: 0.15 }),
    led: std('pav:led', 0xffffff, { emissive: 0xffffff, emissiveIntensity: 1.6 }),
    guard: std('pav:protecao', 0xf2c230, { roughness: 0.5 }),
    alu: std('pav:portao', 0xc7ccd0, { roughness: 0.38, metalness: 0.7 }),
    hazard: new THREE.MeshStandardMaterial({ name: 'pav:zebrado', map: hazard(), color: hazard() ? 0xffffff : 0xe8b40c, roughness: 0.55 }),
  };
  const root = new THREE.Group(); root.name = 'Pavilhão';
  const side = (name, out) => { const g = new THREE.Group(); g.name = `lado:${name}`; g.userData.out = out; root.add(g); return g; };
  const S = { back: side('fundo', [0, -1]), front: side('frente', [0, 1]), left: side('esquerda', [-1, 0]), right: side('direita', [1, 0]), roof: side('cobertura', null) };

  // ---- fachadas (mesmo acabamento do Miudos) ----------------------------------------------------------
  const facade = (p, len, x, z, ry) => {
    const along = (u, y, w, h, d, m, off = 0) => { const c = Math.cos(ry), s = Math.sin(ry); box(p, w, h, d, m, x + c * u + s * off, y, z - s * u + c * off, { ry }); };
    const winY0 = H - 4.2, winY1 = H - 2.0;
    along(0, 0.45, len, 0.9, t, M.base);
    along(0, 0.9 + (winY0 - 0.9) / 2, len, winY0 - 0.9, t * 0.6, M.panel);
    along(0, winY0 + (winY1 - winY0) / 2, len, winY1 - winY0, t * 0.3, M.glass);
    along(0, winY1 + (H - winY1) / 2, len, H - winY1, t * 0.6, M.panel);
    for (const [y, h] of [[1.45, 0.16], [winY0 - 0.06, 0.12], [winY1 + 0.06, 0.12]]) along(0, y, len, h, t * 0.7, y < 2 ? M.green : M.frame);
    for (let j = 1, u = -len / 2 + 1.15; u < len / 2 - 0.1; j++, u += 1.15) for (const off of [-1, 1]) {
      along(u, 0.9 + (winY0 - 0.9) / 2, 0.025, winY0 - 0.9, 0.01, M.joint, off * t * 0.31);
      along(u, winY1 + (H - winY1) / 2, 0.025, H - winY1, 0.01, M.joint, off * t * 0.31);
      if (j % 2 === 0) along(u, winY0 + (winY1 - winY0) / 2, 0.08, winY1 - winY0, 0.06, M.frame, off * t * 0.15);
    }
  };
  facade(S.back, W, (minX + maxX) / 2, minZ - t / 2, 0);
  facade(S.left, D, minX - t / 2, zc, Math.PI / 2);
  facade(S.right, D, maxX + t / 2, zc, Math.PI / 2);
  // frente: portão seccional no meio do vão central e porta de pedestres no vão vizinho
  const k0 = Math.min(bays - 1, Math.floor(bays / 2)), xa = xs[k0], xg = xa + sp / 2;
  const gate = Math.min(4.6, sp - 1.6), gh = 4.6, zf = maxZ + t / 2, xd = Math.min(xa + sp + 1.6, maxX - 1.2), dw = 1.0;
  const cuts = [[minX, xg - gate / 2 - 0.12], [xg + gate / 2 + 0.12, xd - dw / 2 - 0.08], [xd + dw / 2 + 0.08, maxX]];
  for (const [a, b] of cuts) if (b - a > 0.05) facade(S.front, b - a, (a + b) / 2, zf, 0);
  const w0 = H - 4.2, w1 = H - 2.0, F = S.front;
  const above = (x, w, y0) => {
    box(F, w, w0 - y0, t * 0.6, M.panel, x, (y0 + w0) / 2, zf);
    box(F, w, w1 - w0, t * 0.3, M.glass, x, (w0 + w1) / 2, zf);
    box(F, w, H - w1, t * 0.6, M.panel, x, (w1 + H) / 2, zf);
    for (const y of [w0 - 0.06, w1 + 0.06]) box(F, w, 0.12, t * 0.7, M.frame, x, y, zf);
  };
  above(xg, gate + 0.24, gh + 0.26); above(xd, dw + 0.16, 2.3);
  const zi = maxZ - 0.04;
  for (const sx of [-1, 1]) box(F, 0.14, gh + 0.2, 0.22, M.frame, xg + sx * (gate / 2 + 0.05), (gh + 0.2) / 2, zi);
  box(F, gate + 0.24, 0.26, 0.22, M.frame, xg, gh + 0.13, zi);
  const ph = gh / 8;
  for (let i = 0; i < 8; i++) {
    const y = ph / 2 + i * ph;
    box(F, gate, ph - 0.012, 0.05, M.alu, xg, y, zi + 0.02);
    if (i) box(F, gate, 0.008, 0.066, M.joint, xg, y - ph / 2 + 0.004, zi + 0.02);
    if (i === 5) for (let k = 0; k < 6; k++) box(F, gate / 6 - 0.22, ph * 0.5, 0.056, M.glass, xg - gate / 2 + (k + 0.5) * gate / 6, y, zi + 0.02);
  }
  box(F, gate - 0.02, 0.07, 0.09, M.frame, xg, 0.037, zi + 0.02);
  box(F, gate + 1.2, 0.14, 1.1, M.frame, xg, gh + 0.55, maxZ - 0.55);
  box(F, gate + 1.2, 0.04, 1.1, M.green, xg, gh + 0.64, maxZ - 0.55);
  box(F, gate * 0.8, 0.02, 0.08, M.led, xg, gh + 0.47, maxZ - 0.75);
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 16), M.guard);
    m.position.set(xg + sx * (gate / 2 + 0.45), 0.55, maxZ - 0.35); F.add(m);
  }
  for (const sx of [-1, 1]) box(F, 0.08, 2.3, 0.22, M.frame, xd + sx * (dw / 2 + 0.04), 1.15, zi);
  box(F, dw + 0.16, 0.08, 0.22, M.frame, xd, 2.26, zi);
  box(F, dw, 2.2, 0.05, M.alu, xd, 1.1, zi);
  for (const dz of [-0.03, 0.03]) {
    box(F, 0.16, 1.1, 0.01, M.glass, xd - 0.22, 1.35, zi + dz);
    box(F, 0.03, 0.35, 0.04, M.frame, xd + 0.38, 1.05, zi + dz * 2);
  }
  box(F, dw + 0.6, 0.08, 0.6, M.frame, xd, 2.55, maxZ - 0.3);
  box(F, dw * 0.6, 0.02, 0.06, M.led, xd, 2.5, maxZ - 0.45);
  box(S.left, 0.1, 0.12, D - 0.4, M.guard, minX + 0.15, 0.25, zc);
  box(S.right, 0.1, 0.12, D - 0.4, M.guard, maxX - 0.15, 0.25, zc);

  // ---- pilares, pórticos, terças, forro e claraboias --------------------------------------------------
  const column = (p, x, z) => {
    box(p, 0.012, H, 0.3, M.steel, x, H / 2, z);
    box(p, 0.3, H, 0.012, M.steel, x, H / 2, z - 0.15);
    box(p, 0.3, H, 0.012, M.steel, x, H / 2, z + 0.15);
    box(p, 0.42, 1.0, 0.42, M.hazard, x, 0.5, z);
  };
  const y0 = H - 0.6;
  for (const x of xs) {
    const xc = THREE.MathUtils.clamp(x, minX + 0.2, maxX - 0.2);
    column(S.back, xc, minZ + 0.2); column(S.front, xc, maxZ - 0.2);
    beam(S.roof, V(xc, H, minZ), V(xc, ridge, zc), 0.2, 0.7, M.steel);
    beam(S.roof, V(xc, ridge, zc), V(xc, H, maxZ), 0.2, 0.7, M.steel);
    beam(S.roof, V(xc, y0, minZ), V(xc, y0, maxZ), 0.08, 0.08, M.steel);
  }
  const purlinZs = [];
  for (let i = 0; i <= 8; i++) {
    const z = minZ + (D * i) / 8; purlinZs.push(z);
    beam(S.roof, V(minX, roofY(z) + 0.1, z), V(maxX, roofY(z) + 0.1, z), 0.16, 0.08, M.steel);
  }
  const len = Math.hypot(hd, ridge - H), ang = Math.atan2(ridge - H, hd);
  for (const s of [-1, 1]) {
    box(S.roof, W, 0.04, len, M.liner, (minX + maxX) / 2, (H + ridge) / 2 + 0.22, zc + (s * hd) / 2).rotation.x = s * ang;
    for (let i = 0; i < xs.length - 1; i += 2) for (const f of [0.3, 0.7]) {
      const z = zc + s * hd * f;
      box(S.roof, xs[i + 1] - xs[i] - 1.2, 0.02, 1.6, M.sky, (xs[i] + xs[i + 1]) / 2, roofY(z) + 0.19, z).rotation.x = s * ang;
    }
  }
  const tri = new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(minZ, H), new THREE.Vector2(maxZ, H), new THREE.Vector2(zc, ridge + 0.3)]));
  for (const [x, p] of [[minX - 0.05, S.left], [maxX + 0.05, S.right]]) {
    const m = new THREE.Mesh(tri, M.panel); m.position.x = x; m.rotation.y = -Math.PI / 2; p.add(m);
  }

  // ---- parede de marca (fundo) ------------------------------------------------------------------------
  {
    const mid = (minX + maxX) / 2, i = Math.max(0, xs.findIndex((x, k) => x <= mid && (xs[k + 1] ?? Infinity) > mid));
    const a = xs[Math.max(0, i - 1)], b = xs[Math.min(xs.length - 1, i + 2)];
    const w = Math.min(b - a + 0.2, W - 1), h = Math.min(7.2, H - 5), cx = (a + b) / 2, cy = 0.9 + 1.2 + h / 2, z = minZ + 0.42;
    const cut = Math.min(2.2, h * 0.3), sh = new THREE.Shape([[-w / 2, -h / 2 + cut * 0.58], [-w / 2 + cut, -h / 2], [w / 2, -h / 2], [w / 2, h / 2 - cut * 0.58], [w / 2 - cut, h / 2], [-w / 2, h / 2]].map(([px, py]) => new THREE.Vector2(px, py)));
    const panel = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.08, bevelEnabled: false }), M.forest);
    panel.position.set(cx, cy, z); S.back.add(panel);
    box(S.back, w * 0.7, 0.05, 0.12, M.led, cx, cy + h / 2 + 0.25, z + 0.1);
    box(S.back, w * 0.35, 0.08, 0.03, M.green, cx - w * 0.3, cy - h / 2 + 0.45, z + 0.1);
    if (logoCanvas) {
      const lw = Math.min(17, w - 5, h * 3.2), o = { x: cx, y: cy + 0.15, z: z + 0.08, width: Math.max(2, lw), depth: 0.1 };
      wallLogo3D(S.back, logoCanvas, { ...o, pick: (R, G) => G > R + 40, color: C.green, sideColor: 0x2a7f36, emissive: 0.25 });
      wallLogo3D(S.back, logoCanvas, { ...o, pick: (R, G) => !(G > R + 40), color: 0xffffff, sideColor: 0xc9ced2, emissive: 0.15 });
    }
  }

  for (const g of Object.values(S)) mergeStatic(g);

  // ---- perfis LED contínuos sob as terças intermediárias (instanciados) --------------------------------
  const seg = [];
  for (let i = 0; i < xs.length - 1; i++) for (const z of purlinZs.filter((_, k) => k % 2 === 1))
    seg.push({ x0: xs[i] + 0.35, x1: xs[i + 1] - 0.35, z, y: roofY(z) + 0.1 - 0.07 });
  const housing = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.05, 0.1), std('pav:luminaria', 0xc9ced2, { metalness: 0.7, roughness: 0.35 }), seg.length);
  const diffuser = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.006, 0.07), M.led, seg.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  seg.forEach((s, i) => {
    const l = s.x1 - s.x0, x = (s.x0 + s.x1) / 2;
    housing.setMatrixAt(i, m4.compose(p.set(x, s.y, s.z), q, sc.set(l, 1, 1)));
    diffuser.setMatrixAt(i, m4.compose(p.set(x, s.y - 0.027, s.z), q, sc.set(l - 0.04, 1, 1)));
  });
  for (const im of [housing, diffuser]) { im.computeBoundingSphere(); S.roof.add(im); }

  root.userData.size = { minX, maxX, minZ, maxZ, H };
  root.userData.ridge = ridge;
  return root;
}

/**
 * Corte do editor ("casa de bonecas"): com a câmera fora do galpão, esconde a cobertura e as paredes do lado
 * da câmera; dentro (caminhando), mostra tudo.
 */
export function setPavilionCutaway(root, cam) {
  const s = root.userData.size; if (!s) return;
  const inside = cam.x > s.minX && cam.x < s.maxX && cam.z > s.minZ && cam.z < s.maxZ && cam.y < s.H;
  for (const g of root.children) {
    if (!g.name.startsWith('lado:')) continue;
    const out = g.userData.out;
    if (inside) { g.visible = true; continue; }
    if (!out) { g.visible = false; continue; }
    g.visible = !((out[0] < 0 && cam.x < s.minX) || (out[0] > 0 && cam.x > s.maxX) || (out[1] < 0 && cam.z < s.minZ) || (out[1] > 0 && cam.z > s.maxZ));
  }
}

/** Funde por material as peças estáticas (não instanciadas) de um grupo: centenas de caixas → poucas malhas. */
function mergeStatic(group) {
  group.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert(), m = new THREE.Matrix4();
  const buckets = new Map(), done = [];
  group.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || Array.isArray(o.material)) return;
    const key = o.material.uuid;
    if (!buckets.has(key)) buckets.set(key, { mat: o.material, geos: [] });
    const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    g.morphAttributes = {};
    buckets.get(key).geos.push(g); done.push(o);
  });
  for (const o of done) o.removeFromParent();
  for (const { mat, geos } of buckets.values()) {
    const merged = mergeGeometries(geos);
    for (const g of geos) g.dispose();
    if (merged) group.add(new THREE.Mesh(merged, mat));
  }
}
