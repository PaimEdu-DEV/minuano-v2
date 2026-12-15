import * as THREE from 'three';
import { layout } from '../config/layout.js';
import { materials } from '../materials/MaterialLibrary.js';
import { rand } from '../materials/textures.js';
import { mergeStatic } from '../systems/Optimizer.js';

/**
 * Piso de concreto industrial (tile de 4 m com juntas) + variação ampla por cor de vértice
 * + sinalização horizontal (corredores, zonas de risco, áreas de palete).
 */
export class Floor {
  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'Floor';
    const { minX, maxX, minZ, maxZ } = layout.building;
    const W = maxX - minX, D = maxZ - minZ;

    // malha de 0,4 m: resolução suficiente para a sombra de contato pré-calculada (bakeContactShadows)
    const polygon=layout.vibra&&layout.building.footprint;
    const geo=polygon?new THREE.ShapeGeometry(new THREE.Shape(polygon.map(p=>new THREE.Vector2(p.x,-p.z)))):new THREE.PlaneGeometry(W,D,Math.ceil(W/0.4),Math.ceil(D/0.4));
    geo.rotateX(-Math.PI / 2);
    if(!polygon) geo.translate((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    // UV em metros / 4 (1 tile de textura = laje de 4 × 4 m)
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const colors = new Float32Array(pos.count * 3);
    const blobs = Array.from({ length: layout.vibra ? 0 : 26 }, () => ({ x: minX + rand() * W, z: minZ + rand() * D, r: 2 + rand() * 6, k: (rand() - 0.5) * 0.18 }));
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      uv.setXY(i, x / 4, z / 4);
      let v = 1.0;
      for (const b of blobs) {
        const d = Math.hypot(x - b.x, z - b.z);
        if (d < b.r) v += b.k * (1 - d / b.r) ** 2;
      }
      colors[i * 3] = v;
      colors[i * 3 + 1] = v;
      colors[i * 3 + 2] = v * 0.99;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const floor = new THREE.Mesh(geo, materials.get('concrete').clone());
    if (layout.vibra) floor.material = new THREE.MeshStandardMaterial({ name: 'VibraEpoxy', color: 0xdce0e2, roughness: 0.72, metalness: 0.04, vertexColors: true });
    floor.receiveShadow = true;
    floor.name = 'FloorSlab';
    floor.userData.noBake = true; // laje própria (cor de vértice + AO)
    floor.userData.dynamic = true;
    floor.userData.walkable = true;
    this.root.add(floor);
    this.mesh = floor;

    this.markings = new THREE.Group();
    this.root.add(this.markings);
    if (!layout.vibra) this.buildMarkings();
    else for(const c of layout.cells) {const f=c.fence;this.rectOutline(f.minX-0.12,f.minZ-0.12,f.maxX+0.12,f.maxZ+0.12,0.08,'floorPaintYellow');}
    mergeStatic(this.markings, { name: 'markings' });
  }

  /**
   * Sombra de contato / oclusão ambiente PRÉ-CALCULADA na cor dos vértices do piso, a partir das
   * pegadas registradas no mundo de colisão (carrosséis, robôs, transportadores, cercas, painéis).
   * Substitui sombras em tempo real no VR com custo zero por quadro.
   */
  bakeContactShadows(colliders, strength = 0.5, falloff = 0.45) {
    if (layout.vibra) strength = 0.12;
    const geo = this.mesh.geometry;
    const pos = geo.attributes.position, col = geo.attributes.color;
    if (!this.baseColors) this.baseColors = col.array.slice();
    const rects = colliders.rects, circles = colliders.circles;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      let occ = 0;
      for (const r of colliders.nearby(x,z,falloff*3)) {
        const dx = Math.max(r.minX - x, 0, x - r.maxX), dz = Math.max(r.minZ - z, 0, z - r.maxZ);
        const d = Math.hypot(dx, dz);
        if (d < falloff * 3) occ = Math.max(occ, Math.exp(-d / falloff) * (r.tag === 'fence' || r.tag === 'door' ? 0.55 : 1));
      }
      for (const c of circles) {
        const d = Math.max(0, Math.hypot(x - c.x, z - c.z) - c.r);
        if (d < falloff * 3) occ = Math.max(occ, Math.exp(-d / falloff));
      }
      const k = 1 - strength * occ;
      col.setXYZ(i, this.baseColors[i * 3] * k, this.baseColors[i * 3 + 1] * k, this.baseColors[i * 3 + 2] * k);
    }
    col.needsUpdate = true;
  }

  /** Faixa plana no piso de (x1,z1) a (x2,z2) com largura w. */
  stripe(x1, z1, x2, z2, w, material) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const g = new THREE.PlaneGeometry(len, w);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, materials.get(material));
    m.position.set((x1 + x2) / 2, 0.002, (z1 + z2) / 2);
    m.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
    m.receiveShadow = true;
    m.castShadow = false;
    this.markings.add(m);
    return m;
  }

  rectOutline(minX, minZ, maxX, maxZ, w, material) {
    this.stripe(minX, minZ, maxX, minZ, w, material);
    this.stripe(minX, maxZ, maxX, maxZ, w, material);
    this.stripe(minX, minZ, minX, maxZ, w, material);
    this.stripe(maxX, minZ, maxX, maxZ, w, material);
  }

  buildMarkings() {
    // corredores de pedestres (faixas amarelas)
    layout.walkways.forEach((w) => this.rectOutline(w.minX, w.minZ, w.maxX, w.maxZ, 0.1, 'floorPaintYellow'));
    // faixa zebrada ao redor do cercamento ÚNICO das duas células (sem corredor entre elas)
    const fences = layout.cells.map((c) => c.fence), o = 0.25;
    this.rectOutline(Math.min(...fences.map((f) => f.minX)) - o, Math.min(...fences.map((f) => f.minZ)) - o,
      Math.max(...fences.map((f) => f.maxX)) + o, Math.max(...fences.map((f) => f.maxZ)) + o, 0.14, 'hazardFloor');
    layout.cells.forEach((c) => {
      // área do magazine de paletes vazios
      const m = c.palletInfeed.magazineAt;
      this.rectOutline(m.x - 0.75, m.z - 0.85, m.x + 0.75, m.z + 0.85, 0.08, 'floorPaintWhite');
      // área do quadro elétrico (frente para +Z ou, girado, para +X)
      const e = c.electricalPanel;
      if (!e) return;   // os quadros não se repetem com a planta
      const rot = Math.abs(Math.sin(e.yaw ?? 0)) > 0.5;
      if (rot) this.rectOutline(e.x - 0.45, e.z - 1.0, e.x + 0.9, e.z + 1.0, 0.06, 'floorPaintGray');
      else this.rectOutline(e.x - 1.0, e.z - 0.45, e.x + 1.0, e.z + 0.9, 0.06, 'floorPaintGray');
    });
    // área final dos paletes prontos (fim da saída lateral)
    for (const pl of layout.palletLines ?? [layout.palletLine]) {
      const fs = pl.finalSlots;
      this.rectOutline(Math.min(...fs) - 0.85, pl.z - 0.9, Math.max(...fs) + 0.85, pl.z + 0.9, 0.1, 'floorPaintWhite');
    }
    // posto do operador de rejeitos
    const BL = layout.boxLine, R = BL.reject;
    const xe = R.runToX - R.inclineLength - R.floorLength;
    this.rectOutline(xe - 0.4, BL.topRowZ - 0.6, xe + R.floorLength, BL.topRowZ + 2.25, 0.08, 'floorPaintYellow');
    // pontos de teleporte (marcas verdes discretas)
    layout.teleportPoints.filter((t) => !t.y).forEach((t) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.4, 32).rotateX(-Math.PI / 2), materials.get('floorPaintGreen'));
      ring.position.set(t.x, 0.003, t.z);
      ring.receiveShadow = true;
      this.markings.add(ring);
    });
  }
}
