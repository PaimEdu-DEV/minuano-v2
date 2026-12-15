import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { transportPieces } from './TransferModules.js';

// amostra = esteira COMPLETA do Minuano (TAG 7677, 8,04 m: correia, perfis com parafusos e pés a cada ~1,9 m).
// cabeceira [0;1,25] (pé em 0,4) · módulo repetido [1,25;3,10] (1 pé em 2,1) · ponta [7,0;8,04] (pé em 7,9)
const HEAD = 1.25, TAIL = 1.04, MID_A = 1.25, MID_B = 3.1, BAND = 0.25, FLOOR_LINE = 1.3;
const dequantize = (geometry) => {
  for (const name of Object.keys(geometry.attributes)) {
    const a = geometry.attributes[name];
    if (!a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array) continue;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    geometry.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
};
const findNode = (root, name) => { let found = null; root.traverse((o) => { if (!found && (o.userData.name === name || o.name === name)) found = o; }); return found; };

function collect(root, node) {
  if (!node) throw new Error('Geometria padrão STEP ausente.');
  const entries = [], bounds = new THREE.Box3();
  root.updateMatrixWorld(true);
  node.traverse((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry.clone(); dequantize(geometry); geometry.applyMatrix4(o.matrixWorld);
    let source = geometry;
    if (!source.attributes.normal) { source = toCreasedNormals(source, Math.PI / 6); geometry.dispose(); }
    source.computeBoundingBox(); bounds.union(source.boundingBox);
    const material = Array.isArray(o.material) ? o.material[0] : o.material;
    if (material) { material.side = THREE.DoubleSide; material.userData.profileExact = true; material.needsUpdate = true; }
    entries.push({ geometry: source, material, name: o.userData.name || o.name });
  });
  return { entries, bounds };
}

const L = THREE.MathUtils.lerp, interpolate = (a, b, t) => ({ x: L(a.x, b.x, t), y: L(a.y, b.y, t), z: L(a.z, b.z, t), nx: L(a.nx, b.nx, t), ny: L(a.ny, b.ny, t), nz: L(a.nz, b.nz, t), u: L(a.u, b.u, t), v: L(a.v, b.v, t) });
function clipZ(poly, z, greater) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ia = greater ? a.z >= z - 1e-7 : a.z <= z + 1e-7, ib = greater ? b.z >= z - 1e-7 : b.z <= z + 1e-7;
    if (ia) out.push(a);
    if (ia !== ib) out.push(interpolate(a, b, (z - a.z) / (b.z - a.z)));
  }
  return out;
}

/** Repeats the STEP sample and bends triangles onto each path pose. Call before Batcher merges the line. */
export class StandardBeltSkin {
  static async load() {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}assets/standard/teknike-standard.glb`);
    gltf.scene.traverse((o) => { if (o.isMesh) { dequantize(o.geometry); if (!o.geometry.attributes.normal) o.geometry = toCreasedNormals(o.geometry, Math.PI / 6); } });
    gltf.scene.updateMatrixWorld(true);
    const belt = collect(gltf.scene, findNode(gltf.scene, 'TAG 7677'));
    const machine = collect(gltf.scene, findNode(gltf.scene, 'TAG 48'));
    return new StandardBeltSkin(belt, machine);
  }

  constructor(belt, machine) {
    this.belt = belt; this.machine = machine;
    // Amostra STEP dividida UMA vez em 3 partes: cabeceira (motor/tambor), miolo liso (correia + perfis) e
    // pé (tambor de retorno). Cada trecho contínuo de esteira = 1 cabeceira + miolo repetido sem emenda + 1 pé.
    const bb = belt.bounds, zMin = bb.min.z, zMax = bb.max.z;
    // centro = eixo da CORREIA (mat_0), não da peça toda (o motor fica de um lado e deslocava a pele 11 cm)
    const beltBox = new THREE.Box3();
    for (const e of belt.entries) if (e.material?.name === 'mat_0') beltBox.union(e.geometry.boundingBox);
    const cx = beltBox.isEmpty() ? (bb.min.x + bb.max.x) / 2 : (beltBox.min.x + beltBox.max.x) / 2;
    this.halfBelt = beltBox.isEmpty() ? 0.3 : (beltBox.max.x - beltBox.min.x) / 2;
    const beltTop = belt.entries.filter((e) => e.material?.name === 'mat_0').reduce((m, e) => Math.max(m, e.geometry.boundingBox.max.y), -Infinity);
    const top = Number.isFinite(beltTop) ? beltTop : bb.max.y;
    // pés: tudo abaixo do perfil lateral (mat_2); nas linhas de piso esticam até o chão, nas aéreas saem
    const frameBottom = belt.entries.filter((e) => e.material?.name === 'mat_2').reduce((m, e) => Math.min(m, e.geometry.boundingBox.min.y), Infinity);
    this.legDy = (Number.isFinite(frameBottom) ? frameBottom : top - 0.25) - top; this.footDy = bb.min.y - top;
    const parts = { head: [zMin, zMin + HEAD], mid: [zMin + MID_A, zMin + MID_B], tail: [zMax - TAIL, zMax] };
    this.parts = {};
    // cada parte em 2 versões: "data" fatiada (curvas/rampas: dobra suave) e "raw" só recortada nas pontas
    // (trechos retos: bem menos triângulos — a cena fica leve e não engasga)
    const build = (z0, z1, bands) => {
      const step = (z1 - z0) / bands, groups = new Map();
      for (const e of belt.entries) {
        const mk = e.material?.uuid ?? 'none';
        if (!groups.has(mk)) groups.set(mk, { material: e.material, roller: e.material?.name === 'mat_0', data: [] });
        const g = groups.get(mk), geo = e.geometry, P = geo.attributes.position, N = geo.attributes.normal, UV = geo.attributes.uv, I = geo.index;
        const triCount = I ? I.count / 3 : P.count / 3;
        const vert = (n) => { const i = I ? I.getX(n) : n; return { x: P.getX(i), y: P.getY(i), z: P.getZ(i), nx: N ? N.getX(i) : 0, ny: N ? N.getY(i) : 1, nz: N ? N.getZ(i) : 0, u: UV ? UV.getX(i) : 0, v: UV ? UV.getY(i) : 0 }; };
        for (let t = 0; t < triCount; t++) {
          const tri = [vert(t * 3), vert(t * 3 + 1), vert(t * 3 + 2)], zs = tri.map((q) => q.z);
          if (Math.max(...zs) <= z0 + 1e-6 || Math.min(...zs) >= z1 - 1e-6) continue;
          const lo = Math.max(0, Math.floor((Math.min(...zs) - z0) / step)), hi = Math.min(bands - 1, Math.floor((Math.max(...zs) - z0) / step));
          for (let band = lo; band <= hi; band++) {
            let poly = clipZ(tri, z0 + band * step, true); poly = clipZ(poly, z0 + (band + 1) * step, false);
            for (let k = 1; k + 1 < poly.length; k++) for (const q of [poly[0], poly[k], poly[k + 1]]) g.data.push((q.z - z0) / (z1 - z0), -(q.x - cx), q.y - top, -q.nx, q.ny, q.nz, q.u, q.v);
          }
        }
      }
      return [...groups.values()].map((g) => ({ ...g, data: new Float32Array(g.data) }));
    };
    for (const [key, [z0, z1]] of Object.entries(parts)) {
      const banded = build(z0, z1, Math.max(1, Math.ceil((z1 - z0) / BAND))), raw = build(z0, z1, 1);
      this.parts[key] = { len: z1 - z0, groups: banded.map((g, i) => ({ ...g, raw: raw[i].data })) };
    }
  }

  addTo(line, hubs = []) {
    // trecho que fica todo dentro de um hub de MERGE (ex.: GF-PASS): o merge não desenha esteira ali —
    // ignora esse hub e começa a pele em spec.skinStart (fim da mesa do merge)
    if (line.spec.skinStart !== undefined) hubs = hubs.filter((h) => !(h.lines?.length > 2 && h.lines.includes(line.spec.id)));
    const rollerLine = !!(line.spec.rollers || line.spec.id.startsWith('DIST-'));
    // trechos contínuos (transferências/hubs interrompem): cada um vira UMA esteira inteira
    const pieces = [];
    for (const seg of line.path.segments) if (seg.len >= 1e-5) for (const pc of transportPieces(line, seg, hubs, 0.02)) pieces.push([pc.s0, pc.s0 + pc.len]);
    pieces.sort((u, v) => u[0] - v[0]);
    const runs = [];
    for (const [a, b] of pieces) { const r = runs[runs.length - 1]; if (r && a - r[1] < 1e-3) r[1] = Math.max(r[1], b); else runs.push([a, b]); }
    if (line.spec.skinStart !== undefined && runs.length) runs[0][0] = Math.max(runs[0][0], line.spec.skinStart);
    const chunks = new Map();
    const place = (part, sa, sb) => {
      for (const g of part.groups) {
        if (rollerLine && g.roller) continue; // conserva os roletes em DIST/MESA
        const floorLine = line.topAt((sa + sb) / 2) < FLOOR_LINE, legDy = this.legDy, footDy = this.footDy;
        // trecho RETO e de inclinação constante: pose calculada direto (sem getPose por vértice — carrega muito mais rápido)
        const segA = line.path.segmentAt(sa), pa = line.path.getPose(sa), pb = line.path.getPose(sb), ya = line.topAt(sa), yb = line.topAt(sb);
        const straight = segA === line.path.segmentAt(sb) && segA.kind !== 'arc' && Math.abs(pa.theta - pb.theta) < 1e-4 && Math.abs(line.topAt((sa + sb) / 2) - (ya + yb) / 2) < 1e-3;
        const ca = Math.cos(pa.theta), sa_ = Math.sin(pa.theta), wA = segA.width ?? line.width, L = sb - sa;
        const src = straight ? g.raw : g.data, n = src.length / 8, out = new Float32Array(n * 8);
        let k = 0;
        for (let i = 0; i < n; i++) {
          if (i % 3 === 0 && !floorLine && (src[i * 8 + 2] + src[i * 8 + 10] + src[i * 8 + 18]) / 3 < legDy) { i += 2; continue; } // linha aérea: sem pés do STEP
          const o = k++ * 8, si = i * 8, f = src[si], s = sa + f * L, pose = straight ? { x: pa.x + ca * f * L, z: pa.z + sa_ * f * L, theta: pa.theta } : line.path.getPose(s), w = straight ? wA : (line.path.segmentAt(s).width ?? line.width);
          // correia escala com a largura; perfis laterais e motor só se deslocam (espessura real do STEP)
          const l0 = src[si + 1], hb = this.halfBelt, lat = Math.abs(l0) <= hb ? l0 * (w / 2) / hb : l0 + Math.sign(l0) * (w / 2 - hb), cc = Math.cos(pose.theta), ss = Math.sin(pose.theta);
          out[o] = pose.x - ss * lat; const topS = straight ? ya + (yb - ya) * f : line.topAt(s), dy = src[si + 2];
          out[o + 1] = dy >= legDy ? topS + dy : topS + legDy - (legDy - dy) / (legDy - footDy) * (topS + legDy); // pé esticado até o piso
          out[o + 2] = pose.z + cc * lat;
          const nl = src[si + 3], nf = src[si + 5];
          out[o + 3] = -ss * nl + cc * nf; out[o + 4] = src[si + 4]; out[o + 5] = cc * nl + ss * nf;
          out[o + 6] = src[si + 6]; out[o + 7] = src[si + 7];
        }
        if (!chunks.has(g.material)) chunks.set(g.material, []);
        chunks.get(g.material).push(out.subarray(0, k * 8));
      }
    };
    const { head, mid, tail } = this.parts;
    for (const [a, b] of runs) {
      const L = b - a, caps = head.len + tail.len;
      const k = L < caps + 0.05 ? L / (caps + 0.05) : 1, h = head.len * k, t = tail.len * k;
      place(head, a, a + h); place(tail, b - t, b);
      const m = L - h - t, n = Math.max(1, Math.ceil(m / mid.len));
      if (m > 1e-4) for (let i = 0; i < n; i++) place(mid, a + h + (m * i) / n, a + h + (m * (i + 1)) / n);
    }
    for (const [material, list] of chunks) {
      const total = list.reduce((t, a) => t + a.length / 8, 0), pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2);
      let v = 0;
      for (const arr of list) for (let o = 0; o < arr.length; o += 8, v++) {
        pos[v * 3] = arr[o]; pos[v * 3 + 1] = arr[o + 1]; pos[v * 3 + 2] = arr[o + 2];
        nor[v * 3] = arr[o + 3]; nor[v * 3 + 1] = arr[o + 4]; nor[v * 3 + 2] = arr[o + 5];
        uv[v * 2] = arr[o + 6]; uv[v * 2 + 1] = arr[o + 7];
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.computeBoundingBox(); geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material); mesh.name = `StandardSkin:${line.spec.id}:${material?.name ?? ''}`; mesh.userData.noAudit = true; mesh.castShadow = mesh.receiveShadow = true; line.root.add(mesh);
    }
  }

  /** Makes a normalized, source-faithful TAG 48 clone sized to a Vibra machine footprint. */
  createMachine(parent, spec) {
    const b = this.machine.bounds, size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3());
    const targetLength = spec.maxZ - spec.minZ, targetWidth = spec.maxX - spec.minX;
    const group = new THREE.Group(); group.name = `Machine:${spec.id}:TAG48`; group.userData.noAudit = true;
    group.position.set((spec.minX + spec.maxX) / 2, 0, (spec.minZ + spec.maxZ) / 2);
    group.rotation.y = -Math.PI / 2; group.scale.set(targetLength / size.x, 1, targetWidth / size.z);
    parent.add(group);
    for (const entry of this.machine.entries) {
      const geometry = entry.geometry.clone(), a = geometry.attributes.position;
      for (let i = 0; i < a.count; i++) a.setXYZ(i, a.getX(i) - center.x, a.getY(i) - b.min.y, a.getZ(i) - center.z);
      a.needsUpdate = true; geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, entry.material); mesh.name = entry.name; mesh.castShadow = mesh.receiveShadow = true; group.add(mesh);
    }
    return group;
  }
}
