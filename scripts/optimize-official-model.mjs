/**
 * Gera o ATIVO DERIVADO otimizado para VR a partir do modelo OFICIAL da paletizadora.
 *
 *   node scripts/optimize-official-model.mjs [origem.glb] [destino.glb]
 *
 * O arquivo original NUNCA é alterado. O derivado mantém nomes e hierarquia de nós
 * (Carrossel, BaseRobo, Robo_A1…A6, Pallet_n, Caixa_n, CarregaPallet, RemovePallet…),
 * e recebe apenas:
 *   1. remoção de vértices perdidos da exportação CAD (pontos a > 50 m da origem);
 *   2. normais descartadas (recriadas no carregamento) + solda + simplificação (meshoptimizer);
 *   3. remoção da extensão KHR_materials_specular (sombreamento PBR simples);
 *   4. deduplicação e limpeza de recursos não usados.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplifyPrimitive, dedup, prune } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import path from 'node:path';
import fs from 'node:fs';

const SRC = process.argv[2] ?? 'C:/Users/TEKAdmin/Documents/GitHub/three.js/examples/teknike/models/PMI.glb';
const DST = process.argv[3] ?? path.resolve('public/assets/teknike/palletizer/PMI.vr.glb');

// taxa alvo de triângulos por malha (fração do original); demais = DEFAULT
const DEFAULT_RATIO = 0.22;
const RATIO = {
  Carrossel: 0.2,
  Robo_A6: 0.08,        // garra oficial pequena (substituída pela garra de camada na cena)
  Robo_A1: 0.22,
  CarregaPallet: 0.12,
  RemovePallet: 0.12,
  'CARROSSEL.922': 0.15,
  'CARROSSEL.1392': 0.15,
};
const ERROR = 0.02; // erro máximo relativo ao tamanho da malha (2 %)

const triCount = (doc) => {
  let t = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) {
    const idx = p.getIndices();
    t += (idx ? idx.getCount() : p.getAttribute('POSITION').getCount()) / 3;
  }
  return Math.round(t);
};

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(SRC);
const before = triCount(doc);

// 1. vértices perdidos: descarta triângulos que referenciam pontos absurdamente distantes
let stray = 0;
for (const mesh of doc.getRoot().listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    const pos = prim.getAttribute('POSITION');
    const idx = prim.getIndices();
    if (!idx) continue;
    const bad = new Uint8Array(pos.getCount());
    const v = [];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, v);
      if (Math.abs(v[0]) > 50 || Math.abs(v[1]) > 50 || Math.abs(v[2]) > 50) { bad[i] = 1; stray++; }
    }
    if (!stray) continue;
    const src = idx.getArray();
    const keep = [];
    for (let i = 0; i < src.length; i += 3) {
      if (!bad[src[i]] && !bad[src[i + 1]] && !bad[src[i + 2]]) keep.push(src[i], src[i + 1], src[i + 2]);
    }
    idx.setArray(new Uint32Array(keep));
  }
}

// 3. sem KHR_materials_specular
for (const ext of doc.getRoot().listExtensionsUsed()) {
  if (ext.extensionName === 'KHR_materials_specular') ext.dispose();
}

// 2. solda + simplificação por malha (taxa específica por peça)
// Malhas CAD têm normais por face (vértices duplicados): sem normais a solda une a topologia e o
// simplificador consegue colapsar arestas. As normais são recriadas no carregamento com
// BufferGeometryUtils.toCreasedNormals (quinas vivas preservadas).
for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
  const n = prim.getAttribute('NORMAL');
  if (n) { prim.setAttribute('NORMAL', null); }
}
await doc.transform(weld());
await MeshoptSimplifier.ready;
const nodeOfMesh = new Map();
for (const n of doc.getRoot().listNodes()) if (n.getMesh()) nodeOfMesh.set(n.getMesh(), n.getName());
for (const mesh of doc.getRoot().listMeshes()) {
  const name = nodeOfMesh.get(mesh) ?? mesh.getName();
  const ratio = RATIO[name] ?? DEFAULT_RATIO;
  for (const prim of mesh.listPrimitives()) {
    simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: ERROR });
  }
}

await doc.transform(dedup(), prune({ keepLeaves: true, keepAttributes: false }));
const after = triCount(doc);

fs.mkdirSync(path.dirname(DST), { recursive: true });
await io.write(DST, doc);
const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(1);
console.log(`[optimize] vértices perdidos removidos: ${stray}`);
console.log(`[optimize] triângulos: ${before} → ${after} (${((after / before) * 100).toFixed(0)}%)`);
console.log(`[optimize] arquivo: ${mb(SRC)} MB → ${mb(DST)} MB  (${DST})`);
