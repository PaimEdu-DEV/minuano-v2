// Envolvedora Rotoplat mais leve (110k → ~30k triângulos): simplifica a malha do fornecedor mantendo nós e nomes
// (as partes animadas continuam). Original intocado em assets-source/rotoplat.orig.glb.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplify, dedup, prune } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read('assets-source/rotoplat.orig.glb');
const tris = () => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()).reduce((n, p) => n + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0);
const before = tris();
await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: 0.28, error: 0.004 }), dedup(), prune());
await io.write('public/assets/vibra/rotoplat.glb', doc);
console.log(`[rotoplat] ${Math.round(before)} → ${Math.round(tris())} triângulos`);
