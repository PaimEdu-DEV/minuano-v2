/**
 * Envolvedora Robopac Rotoplat (STEP do fornecedor → GLB leve, separado em partes animáveis).
 *
 *   1. FreeCAD (freecadcmd) tessela o STEP face a face (scratch: fc_dump.py)
 *   2. rp_glb.py separa as faces em: base · mast (torre) · ttframe (quadro da mesa giratória) · roller0…8
 *      (roletes da mesa) · carriage (carro do filme) · clamp (pinça/corte) — sem cabos/correntes finos — metros, Y para cima,
 *      origem no centro da mesa giratória, no piso
 *   3. este script: solda + simplificação (meshoptimizer) por parte
 *
 *   node scripts/optimize-rotoplat.mjs <rotoplat_raw.glb> [public/assets/vibra/rotoplat.glb]
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplifyPrimitive, dedup, prune } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import path from 'node:path';
import fs from 'node:fs';

const SRC = process.argv[2];
const DST = process.argv[3] ?? path.resolve('public/assets/vibra/rotoplat.glb');
const RATIO = { base: 0.1, mast: 0.7, ttframe: 0.18, carriage: 0.2, clamp: 0.25 };   // roller0…8: 0.35
const io = new NodeIO();
const doc = await io.read(SRC);
const tris = () => doc.getRoot().listMeshes().reduce((n, m) => n + m.listPrimitives().reduce((k, p) => k + p.getIndices().getCount() / 3, 0), 0);
const before = tris();
await doc.transform(weld());
await MeshoptSimplifier.ready;
for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives())
  simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: RATIO[mesh.getName()] ?? (mesh.getName().startsWith('roller') ? 0.35 : 0.2), error: 0.0015 });
await doc.transform(dedup(), prune());
fs.mkdirSync(path.dirname(DST), { recursive: true });
await io.write(DST, doc);
console.log(`[rotoplat] triângulos ${before} → ${tris()}  ·  ${(fs.statSync(DST).size / 1048576).toFixed(1)} MB → ${DST}`);
