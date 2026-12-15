import * as THREE from 'three';

/** Partition whole triangles for frustum culling; positions, normals and UVs remain unchanged. */
export function splitGeometryByRegion(geometry, size) {
  const position = geometry.attributes.position, index = geometry.index;
  const groups = new Map();
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    const x = (position.getX(a) + position.getX(b) + position.getX(c)) / 3;
    const z = (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3;
    const key = `${Math.floor((x + size / 2) / size)},${Math.floor((z + size / 2) / size)}`;
    let ids = groups.get(key);
    if (!ids) groups.set(key, ids = []);
    ids.push(a, b, c);
  }
  const result = new Map(), remap = new Int32Array(position.count);
  for (const [region, ids] of groups) {
    remap.fill(-1);
    const originals = [], indices = new Uint32Array(ids.length);
    for (let i = 0; i < ids.length; i++) {
      const old = ids[i];
      if (remap[old] === -1) { remap[old] = originals.length; originals.push(old); }
      indices[i] = remap[old];
    }
    const part = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      const array = new attribute.array.constructor(originals.length * attribute.itemSize);
      const target = new THREE.BufferAttribute(array, attribute.itemSize, attribute.normalized);
      for (let i = 0; i < originals.length; i++) for (let k = 0; k < attribute.itemSize; k++) target.setComponent(i, k, attribute.getComponent(originals[i], k));
      part.setAttribute(name, target);
    }
    part.setIndex(new THREE.BufferAttribute(originals.length < 65535 ? new Uint16Array(indices) : indices, 1));
    part.computeBoundingBox(); part.computeBoundingSphere();
    result.set(region, part);
  }
  return result;
}
