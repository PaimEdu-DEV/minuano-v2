import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';

/**
 * Primitivas de construção (geometrias unitárias compartilhadas + escala).
 * Peças estáticas criadas aqui são depois fundidas por material pelo Optimizer.
 */

const unitBox = new THREE.BoxGeometry(1, 1, 1);
unitBox.userData.shared = true;
const cylCache = new Map();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function mat(m) {
  return typeof m === 'string' ? materials.get(m) : m;
}

export function cylGeo(segments = 16, open = false) {
  const k = `${segments}:${open}`;
  if (!cylCache.has(k)) { const g = new THREE.CylinderGeometry(1, 1, 1, segments, 1, open); g.userData.shared = true; cylCache.set(k, g); }
  return cylCache.get(k);
}

// texturas que se repetem (padrão de superfície): UV em escala real em vez de esticar com a peça
const TILE = { checkerPlate: 0.6 };   // m por repetição (mesma escala da plataforma do carrossel)
const tiledCache = new Map();
function tiledBox(w, h, d, tile) {
  const k = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}|${tile}`;
  if (!tiledCache.has(k)) {
    const g = unitBox.clone();
    const uv = g.attributes.uv;
    // faces do BoxGeometry: ±X (u: profundidade, v: altura), ±Y (u: largura, v: profundidade), ±Z (u: largura, v: altura)
    [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]].forEach(([du, dv], f) => {
      for (let i = f * 4; i < f * 4 + 4; i++) uv.setXY(i, (uv.getX(i) * du) / tile, (uv.getY(i) * dv) / tile);
    });
    g.userData.shared = true; tiledCache.set(k, g);
  }
  return tiledCache.get(k);
}

/** Caixa w×h×d com centro em (x,y,z). */
export function box(parent, w, h, d, material, x = 0, y = 0, z = 0, opts = {}) {
  const tile = typeof material === 'string' ? TILE[material] : null;
  const m = new THREE.Mesh(tile ? tiledBox(w, h, d, tile) : unitBox, mat(material));   // geometria unitária (UV já em escala real)
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  if (opts.ry) m.rotation.y = opts.ry;
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.rz) m.rotation.z = opts.rz;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (parent) parent.add(m);
  return m;
}

/** Caixa apoiada no chão local (y = base). */
export function boxOn(parent, w, h, d, material, x = 0, base = 0, z = 0, opts = {}) {
  return box(parent, w, h, d, material, x, base + h / 2, z, opts);
}

/** Cilindro vertical de raio r, altura h, centro em (x,y,z). */
export function cyl(parent, r, h, material, x = 0, y = 0, z = 0, opts = {}) {
  const m = new THREE.Mesh(cylGeo(opts.segments ?? 16, opts.open), mat(material));
  m.scale.set(r, h, r);
  m.position.set(x, y, z);
  if (opts.rx) m.rotation.x = opts.rx;
  if (opts.rz) m.rotation.z = opts.rz;
  if (opts.ry) m.rotation.y = opts.ry;
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (parent) parent.add(m);
  return m;
}

/** Cilindro entre dois pontos (barras, tubos, cabos retos). */
export function rod(parent, a, b, r, material, opts = {}) {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(cylGeo(opts.segments ?? 10), mat(material));
  m.scale.set(r, len, r);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  _v.subVectors(b, a).normalize();
  m.quaternion.setFromUnitVectors(_up, _v);
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? false;
  if (parent) parent.add(m);
  return m;
}

const _x = new THREE.Vector3();
const _z = new THREE.Vector3();
const _basis = new THREE.Matrix4();

/**
 * Viga retangular entre dois pontos. Para vigas horizontais, w = largura lateral e
 * h = altura vertical do perfil; para vigas verticais, w ao longo de X e h ao longo de Z.
 */
export function beam(parent, a, b, w, h, material, opts = {}) {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(unitBox, mat(material));
  m.scale.set(w, len, h);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  _v.subVectors(b, a).normalize();
  if (Math.abs(_v.y) > 0.999) _x.set(1, 0, 0);
  else _x.crossVectors(_v, _up).normalize();
  _z.crossVectors(_x, _v).normalize();
  _basis.makeBasis(_x, _v, _z);
  m.quaternion.setFromRotationMatrix(_basis);
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (parent) parent.add(m);
  return m;
}

/** Tubo curvo (cabos, mangueiras) ao longo de pontos. */
export function tube(parent, points, r, material, opts = {}) {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, opts.segments ?? Math.max(8, points.length * 6), r, opts.radial ?? 6, false);
  const m = new THREE.Mesh(g, mat(material));
  m.castShadow = opts.cast ?? false;
  m.receiveShadow = false;
  if (parent) parent.add(m);
  return m;
}

/** Plano com material (placas, etiquetas). */
export function plane(parent, w, h, material, x = 0, y = 0, z = 0, ry = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat(material));
  m.position.set(x, y, z);
  m.rotation.y = ry;
  m.castShadow = false;
  m.receiveShadow = false;
  if (parent) parent.add(m);
  return m;
}

export const V = (x, y, z) => new THREE.Vector3(x, y, z);
