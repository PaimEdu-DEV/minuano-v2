/** Extracts the Minuano STEP belt sample and L-sealer/shrink-tunnel as the shared conveyor standard. */
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { dequantize, dedup, meshopt, prune, simplifyPrimitive, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2] ?? 'C:/Users/TEKAdmin/Documents/Teknike-Minuano/public/assets/minuano/minuano.glb';
const dst = process.argv[3] ?? path.resolve('public/assets/standard/teknike-standard.glb');
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const doc = await io.read(src);
const all = doc.getRoot().listNodes();
const selected = new Map(['TAG 7677', 'TAG 48'].map((name) => {
  const node = all.find((n) => n.getName() === name || n.getExtras()?.name === name);
  if (!node) throw new Error(`Nó STEP ausente: ${name}`);
  return [name, node];
}));
const keep = new Set();
const descend = (n) => { keep.add(n); for (const c of n.listChildren()) descend(c); };
for (const n of selected.values()) {
  descend(n);
  for (let p = n.getParentNode(); p; p = p.getParentNode()) keep.add(p);
}
for (const n of all.reverse()) if (!keep.has(n)) n.dispose();
await doc.transform(dequantize());

const belt = { mat_1: 0x7b838b, mat_2: 0x8e959c, mat_3: 0x555d65, mat_4: 0x666e76, mat_7: 0x80878f, mat_21: 0x7b838b };
const machine = { mat_1: 0x3f474f, mat_2: 0xb4bcc3, mat_3: 0x2f363c, mat_4: 0x4a525a, mat_8: 0xbcc3c9, mat_12: 0x6f7880, mat_14: 0x9aa3ab, mat_20: 0xc7cdd2, mat_22: 0x6f7880, mat_23: 0xc2c8cd };
const linear = (byte) => { const c = byte / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const materialCopies = new Map();
for (const [name, node] of selected) {
  const palette = name === 'TAG 48' ? machine : belt;
  node.traverse((n) => {
    const mesh = n.getMesh(); if (!mesh) return;
    for (const prim of mesh.listPrimitives()) {
      const source = prim.getMaterial(); if (!source || palette[source.getName()] === undefined) continue;
      const key = `${name}:${source.getName()}`;
      if (!materialCopies.has(key)) {
        const color = palette[source.getName()], mat = doc.createMaterial(source.getName()); mat.copy(source);
        // glTF baseColorFactor is linear; paint() in Minuano uses THREE.Color.setHex (sRGB→linear).
        mat.setBaseColorFactor([linear((color >> 16) & 255), linear((color >> 8) & 255), linear(color & 255), 1]);
        const steel = name === 'TAG 48' && [0xb4bcc3, 0xbcc3c9, 0xc7cdd2, 0xc2c8cd, 0x9aa3ab].includes(color);
        mat.setMetallicFactor(name === 'TAG 48' ? (steel ? 0.65 : 0.35) : 0.4).setRoughnessFactor(name === 'TAG 48' ? (steel ? 0.3 : 0.55) : 0.5);
        materialCopies.set(key, mat);
      }
      prim.setMaterial(materialCopies.get(key));
    }
  });
}

await doc.transform(prune(), weld(), prune());
const owner = new Map();
for (const [name, node] of selected) node.traverse((n) => { if (n.getMesh()) owner.set(n.getMesh(), name); });
let before = 0, after = 0;
for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
  const count = (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION').getCount()) / 3;
  before += count;
  // Preserve thin support tubes: belt simplification removes them while leaving the foot pads.
  const beltSupport = owner.get(mesh) === 'TAG 7677' && prim.getMaterial()?.getName() === 'mat_1';
  if (!beltSupport) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: owner.get(mesh) === 'TAG 48' ? 0.08 : 0.15, error: owner.get(mesh) === 'TAG 48' ? 0.02 : 0.006 });
  after += (prim.getIndices()?.getCount() ?? prim.getAttribute('POSITION').getCount()) / 3;
}
await doc.transform(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
fs.mkdirSync(path.dirname(dst), { recursive: true });
await io.write(dst, doc);
console.log(`[standard] ${Math.round(before).toLocaleString()} → ${Math.round(after).toLocaleString()} triângulos · ${(fs.statSync(dst).size / 1048576).toFixed(2)} MB · ${dst}`);
