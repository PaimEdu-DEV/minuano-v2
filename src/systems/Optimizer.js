import {tagAuditGeometry} from './CoplanarAudit.js';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Fusão de geometria estática por material — principal ferramenta para reduzir draw calls.
 *
 * Percorre `root`, agrupa todas as malhas estáticas (sem filhos, não instanciadas, não marcadas
 * como `userData.dynamic`) pelo par material+sombra e substitui por UMA malha por grupo.
 * As transformações são "assadas" no espaço local de `root`.
 */
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();

export function mergeStatic(root, { name = 'merged' } = {}) {
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();

  const groups = new Map();
  const toRemove = [];

  root.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) return;
    // indicadores (LEDs, lâmpadas, botões) mudam de cor em tempo real → nunca fundir
    if (o.children.length || o.userData.dynamic || o.userData.indicator || o.userData.noBake || !o.visible) return;
    if (hasDynamicAncestor(o, root)) return;
    const key = `${o.material.uuid}|${o.castShadow ? 1 : 0}${o.receiveShadow ? 1 : 0}`;
    if (!groups.has(key)) groups.set(key, { material: o.material, cast: o.castShadow, receive: o.receiveShadow, geos: [] });
    _m.multiplyMatrices(_inv, o.matrixWorld);
    groups.get(key).geos.push(tagAuditGeometry(normalize(o.geometry, _m),o));
    toRemove.push(o);
  });

  toRemove.forEach((o) => o.parent.remove(o));

  let count = 0;
  for (const g of groups.values()) {
    if (!g.geos.length) continue;
    const merged = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
    g.geos.forEach((x) => x !== merged && x.dispose());
    if (!merged) continue;
    merged.computeBoundingSphere();
    merged.computeBoundingBox();
    const mesh = new THREE.Mesh(merged, g.material);
    mesh.name = `${name}:${g.material.name}`;
    mesh.castShadow = g.cast;
    mesh.receiveShadow = g.receive;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    count++;
  }
  return count;
}

function hasDynamicAncestor(o, root) {
  let p = o.parent;
  while (p && p !== root) {
    if (p.userData.dynamic) return true;
    p = p.parent;
  }
  return false;
}

function normalize(geometry, matrix) {
  let g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for (const k of Object.keys(g.attributes)) {
    if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k);
  }
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (g.attributes.color) g.deleteAttribute('color');
  g.applyMatrix4(matrix);
  return g;
}

/** Marca um objeto (e seus filhos) como dinâmico — não será fundido. */
export function markDynamic(o) {
  o.userData.dynamic = true;
  return o;
}

/**
 * Peças pequenas não projetam sombra (economiza a passada de sombra sem perda visual).
 * Critério: raio da esfera envolvente no mundo < `minRadius` (m).
 */
export function pruneSmallShadowCasters(root, minRadius = 0.18) {
  const s = new THREE.Vector3();
  let pruned = 0;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh || !o.castShadow || o.isInstancedMesh) return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    o.matrixWorld.decompose(_tmpP, _tmpQ, s);
    const r = o.geometry.boundingSphere.radius * Math.max(s.x, s.y, s.z);
    if (r < minRadius) {
      o.castShadow = false;
      pruned++;
    }
  });
  return pruned;
}
const _tmpP = new THREE.Vector3();
const _tmpQ = new THREE.Quaternion();
