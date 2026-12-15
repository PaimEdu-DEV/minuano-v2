import * as THREE from 'three';

/** Index bake attributes with the same tolerance/first-vertex rule as mergeVertices, without string keys. */
export function indexGeometry(geometry, tolerance = 1e-6) {
  const names = Object.keys(geometry.attributes), attributes = names.map(name => geometry.attributes[name]);
  const count = geometry.attributes.position.count, index = geometry.index;
  const stride = attributes.reduce((sum, a) => sum + a.itemSize, 0);
  const values = new Float64Array(count * stride), hashes = new Int32Array(count);
  const multiplier = 10 ** Math.log10(1 / tolerance);
  for (let i = 0; i < count; i++) {
    let offset = i * stride, hash = 2166136261;
    for (const a of attributes) for (let k = 0; k < a.itemSize; k++) {
      const value = Math.trunc(a.getComponent(i, k) * multiplier + 0.5);
      values[offset++] = value;
      hash = Math.imul(hash ^ value, 16777619);
    }
    hashes[i] = hash;
  }
  const length = index ? index.count : count, indices = new Uint32Array(length);
  const originals = new Uint32Array(count), next = new Int32Array(count), table = new Map();
  let unique = 0;
  for (let i = 0; i < length; i++) {
    const vertex = index ? index.getX(i) : i, hash = hashes[vertex];
    let candidate = table.get(hash) ?? -1;
    while (candidate !== -1) {
      const other = originals[candidate];
      let k = 0;
      for (; k < stride; k++) if (values[vertex * stride + k] !== values[other * stride + k]) break;
      if (k === stride) break;
      candidate = next[candidate];
    }
    if (candidate === -1) {
      candidate = unique++;
      originals[candidate] = vertex;
      next[candidate] = table.get(hash) ?? -1;
      table.set(hash, candidate);
    }
    indices[i] = candidate;
  }
  const result = new THREE.BufferGeometry();
  for (let a = 0; a < attributes.length; a++) {
    const source = attributes[a], array = new source.array.constructor(unique * source.itemSize);
    const target = new THREE.BufferAttribute(array, source.itemSize, source.normalized);
    for (let i = 0; i < unique; i++) for (let k = 0; k < source.itemSize; k++) target.setComponent(i, k, source.getComponent(originals[i], k));
    result.setAttribute(names[a], target);
  }
  result.setIndex(new THREE.BufferAttribute(unique < 65535 ? new Uint16Array(indices) : indices, 1));
  return result;
}
