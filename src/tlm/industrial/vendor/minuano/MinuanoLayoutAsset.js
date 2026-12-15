import { buildProfile } from './BeltProfile.js';
import { ConveyorPath } from '../conveyors/ConveyorPath.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { colliders } from '../interaction/Colliders.js';
import { geometryColliders } from '../interaction/GeometryColliders.js';

/** Converte atributos inteiros/normalizados em Float32 com os valores reais (uma vez por geometria). */
export function dequantize(g) {
  if (g.userData.dequantized) return;
  g.userData.dequantized = true;
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name];
    if (!a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array) continue;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  g.computeBoundingBox(); g.computeBoundingSphere();
}

export class MinuanoLayoutAsset {
  constructor() {
    this.nodes = new Map();
    this.tags = new Map();
  }

  async load(onProgress) {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}assets/minuano/minuano.glb`, onProgress);
    this.root = gltf.scene;
    this.root.name = 'MinuanoLayout';
    const geometries = new Map();
    this.triangles = 0;
    this.root.traverse((o) => {
      // GLTFLoader sanitizes Object3D names; userData.name retains the STEP label.
      const name = o.userData.name ?? o.name;
      if (name) this.nodes.set(name, o);
      if (/^(TAG|Mezanino|Colab)/.test(name)) this.tags.set(name, o);
      if (!o.isMesh) return;
      const source = o.geometry;
      dequantize(source);   // meshopt/KHR_mesh_quantization: Int16 normalizado → Float32 real (senão as peças viram km)
      if (!source.attributes.normal) {
        if (!geometries.has(source)) geometries.set(source, toCreasedNormals(source, Math.PI / 6));
        o.geometry = geometries.get(source);
      }
      for (const material of [].concat(o.material)) {
        material.roughness = 0.75;
        material.metalness = 0.1;
        material.side = THREE.DoubleSide;
      }
      o.castShadow = true;
      o.receiveShadow = true;
      this.triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    });
    for (const [source, normalGeometry] of geometries) if (source !== normalGeometry) source.dispose();
    this.paint();
    // trilho de piso da estrutura da linha elevada x -10,7 (TAG 19191): sai; ficam só as bases das colunas
    for (const tag of ['TAG 19191', 'TAG 135']) this.stripFloor(tag, []);
    this.root.updateMatrixWorld(true);
    this.bounds = new THREE.Box3().setFromObject(this.root);
    this.registerWalkColliders();
    return this;
  }

  getNode(name) { return this.nodes.get(name); }

  /** Depois do 1º envio à GPU, solta a cópia dos vértices na memória do navegador (óculos têm pouca RAM). */
  releaseCpuCopies() {
    const free = function () { this.array = null; };
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingSphere) g.computeBoundingSphere();
      for (const a of Object.values(g.attributes)) a.onUpload(free);
      g.index?.onUpload(free);
    });
  }

  /** Remove os triângulos deitados no piso (y < 0,22 m) de um TAG, exceto junto às colunas (z em keepZ ± 0,35). */
  stripFloor(tag, keepZ) {
    const node = this.getNode(tag);
    if (!node) return;
    this.root.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    node.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry, pos = g.attributes.position, idx = g.index;
      const n = idx ? idx.count : pos.count, keep = [];
      const at = (i) => (idx ? idx.getX(i) : i);
      for (let t = 0; t < n; t += 3) {
        let maxY = -Infinity, cz = 0;
        for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, at(t + k)).applyMatrix4(o.matrixWorld); maxY = Math.max(maxY, v.y); cz += v.z / 3; }
        const nearPost = keepZ.some((z) => Math.abs(cz - z) < 0.35);
        if (maxY < 0.36 && !nearPost) continue;
        keep.push(at(t), at(t + 1), at(t + 2));
      }
      if (keep.length === n) return;
      const g2 = g.clone(); g2.setIndex(keep); g2.computeBoundingSphere(); g2.computeBoundingBox();
      o.geometry = g2;
    });
  }

  /** Pintura: chassis/suportes das esteiras em cinza industrial; túnel/seladora (TAG 48) e Colab. em inox + grafite. */
  paint() {
    const grey = { mat_1: 0x7b838b, mat_2: 0x8e959c, mat_3: 0x555d65, mat_4: 0x666e76, mat_7: 0x80878f, mat_21: 0x7b838b };
    const machine = { mat_1: 0x3f474f, mat_2: 0xb4bcc3, mat_3: 0x2f363c, mat_4: 0x4a525a, mat_8: 0xbcc3c9, mat_12: 0x6f7880, mat_14: 0x9aa3ab, mat_20: 0xc7cdd2, mat_22: 0x6f7880, mat_23: 0xc2c8cd };
    const machineMats = new Map();
    const isMachine = (o) => { for (let p = o; p; p = p.parent) if (/^(TAG 48|Colab)/.test(p.userData?.name ?? p.name ?? '')) return true; return false; };
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      const inMachine = isMachine(o);
      o.material = [].concat(o.material).map((m) => {
        if (inMachine && machine[m.name] !== undefined) {
          if (!machineMats.has(m.name)) {
            const c = m.clone(); c.color.setHex(machine[m.name]);
            const steel = [0xb4bcc3, 0xbcc3c9, 0xc7cdd2, 0xc2c8cd, 0x9aa3ab].includes(machine[m.name]);
            c.metalness = steel ? 0.65 : 0.35; c.roughness = steel ? 0.3 : 0.55; machineMats.set(m.name, c);
          }
          return machineMats.get(m.name);
        }
        if (!inMachine && grey[m.name] !== undefined && !m.userData.painted) { m.color.setHex(grey[m.name]); m.metalness = 0.4; m.roughness = 0.5; m.userData.painted = true; }
        return m;
      });
      if (o.material.length === 1) o.material = o.material[0];
    });
  }

  /** Low STEP equipment blocks the floor; mezzanine meshes block only the upper walkway level. */
  registerWalkColliders() {
    const seen = new Set(), bounds = new THREE.Box3(), size = new THREE.Vector3(), center = new THREE.Vector3();
    this.root.traverse((m) => {
      if (!m.isMesh || !m.visible || m.userData.walkable || m.isInstancedMesh) return;
      bounds.setFromObject(m);
      if (!Number.isFinite(bounds.min.y) || bounds.min.y > 1.2) return;
      bounds.getSize(size); bounds.getCenter(center);
      const floorObject = bounds.max.y <= 1.2;
      const support = bounds.min.y < 0.12 && Math.max(size.x, size.z) <= 0.65 && bounds.max.y > 1.2;
      if ((!floorObject && !support) || Math.max(size.x, size.z) < 0.08) return;
      const key = [bounds.min.x, bounds.min.z, bounds.max.x, bounds.max.z].map((v) => Math.round(v * 20)).join(':');
      if (seen.has(key)) return;
      seen.add(key);
      colliders.addRect(bounds.min.x, bounds.min.z, bounds.max.x, bounds.max.z, { tag: 'minuano-step', source: m.uuid });
    });
    for (const name of ['Mezanino215', 'Mezanino (2)049', 'Mezanino (3)119']) {
      const deck = this.getNode(name);
      if (deck) geometryColliders(colliders, deck, `minuano-${name}`);
    }
  }

  /** Clone the STEP's blue straight conveyor and bend its profile over a linear height change. */
  cloneStraightBelt({ id, parent, start, end, top0, top1, width = 0.6, rollers = false }) {
    const length = Math.hypot(end.x-start.x,end.z-start.z), heading = Math.atan2(end.z-start.z,end.x-start.x)*180/Math.PI;
    const path = new ConveyorPath(start, heading, [{type:'belt',length}]);
    return buildProfile(this,{id,parent,path,top0,top1,width,rollers});
  }

  clonePathBelt(options) { return buildProfile(this, options); }
}
