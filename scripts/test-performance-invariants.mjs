import assert from 'node:assert/strict';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { splitGeometryByRegion } from '../src/systems/SpatialGeometry.js';
import { indexGeometry } from '../src/systems/IndexGeometry.js';
import { ConveyorPath } from '../src/conveyors/ConveyorPath.js';
import { HeightProfile } from '../src/conveyors/HeightProfile.js';
import { boxTraffic } from '../src/conveyors/BoxTraffic.js';
let checks = 0;
for (const source of [new THREE.BoxGeometry(), new THREE.CylinderGeometry(0.1, 0.2, 3, 24), new THREE.TorusGeometry(2, 0.1, 8, 32)]) {
  for (const indexed of [true, false]) {
    const g = indexed ? source.clone() : source.toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(0.43));
    g.translate(-12.5, 0.9, 28.1);
    const old = mergeVertices(g, 1e-6), next = indexGeometry(g);
    assert.deepEqual(Array.from(next.index.array), Array.from(old.index.array));
    for (const name of Object.keys(old.attributes)) assert.deepEqual(Array.from(next.attributes[name].array), Array.from(old.attributes[name].array));
    checks++;
  }
}
const path = new ConveyorPath({ x: 0, z: 0 }, 0, [{ length: 3 }, { type: 'curve', radius: 1, angle: 90 }, { length: 4 }, { type: 'curve', radius: 2, angle: -90 }, { length: 8 }]);
const profile = new HeightProfile(path, [{ all: 0.9 }]);
const positions = [-1, 0, path.length + 1, ...path.segments.flatMap(seg => [seg.s0 - 1e-9, seg.s0, seg.s0 + 1e-9, seg.s0 + seg.len])];
for (let i = 0; i < 10000; i++) positions.push((Math.sin(i * 1.73) + 1) / 2 * path.length);
for (const s of positions) {
  const expected = path.segments.find(seg => s <= seg.s0 + seg.len) ?? path.segments.at(-1);
  assert.equal(path.segmentAt(s), expected);
  let flat = 0;
  for (const seg of path.segments) if (seg.kind === 'line') flat += Math.max(0, Math.min(seg.len, s - seg.s0));
  assert.equal(profile.flatAt(s), flat);
  checks++;
}
const b = { size: [0.6, 0.4, 0.15] };
for (let i = 0; i < 500; i++) {
  const yaw = i * 0.13, c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  assert.deepEqual(boxTraffic.half(b, yaw), [(c * b.size[0] + s * b.size[1]) / 2, (s * b.size[0] + c * b.size[1]) / 2]);
  if (i % 10 === 0) b.size[0] += 0.01;
  checks++;
}
const triangleValues = geometry => {
  const names = Object.keys(geometry.attributes), result = [];
  for (let i = 0; i < geometry.index.count; i += 3) {
    const triangle = [];
    for (let v = 0; v < 3; v++) for (const name of names) {
      const attr = geometry.attributes[name], vertex = geometry.index.getX(i + v);
      for (let k = 0; k < attr.itemSize; k++) triangle.push(attr.getComponent(vertex, k));
    }
    result.push(JSON.stringify(triangle));
  }
  return result;
};
for (const geometry of [new THREE.BoxGeometry(40, 2, 35, 8, 1, 7), new THREE.TorusGeometry(18, 0.2, 8, 64)]) {
  geometry.translate(-6, 3, -11);
  const parts = splitGeometryByRegion(geometry, 10);
  assert.ok(parts.size > 1);
  assert.deepEqual([...parts.values()].flatMap(triangleValues).sort(), triangleValues(geometry).sort());
  checks++;
}
console.log(`${checks} invariants passed (geometry, UV/normal seams, path boundaries, floor distances, changing footprints).`);
