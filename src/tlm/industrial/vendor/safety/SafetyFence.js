import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, beam, V } from '../scene/Prims.js';
import { colliders } from '../interaction/Colliders.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { SafetyDoor } from './SafetyDoor.js';
import { mergeStatic } from '../systems/Optimizer.js';

const TILE = 0.24; // malha soldada: tile de textura = 4 aberturas de 60 mm

/** Painel de tela com UV em escala real (permite material único compartilhado). */
function meshPanel(parent, len, h, x, y, z, yaw) {
  const g = new THREE.PlaneGeometry(len, h);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * len) / TILE, (uv.getY(i) * h) / TILE);
  const m = new THREE.Mesh(g, materials.get('fenceMesh'));
  m.position.set(x, y, z);
  m.rotation.y = yaw;
  m.castShadow = false;
  m.receiveShadow = false;
  parent.add(m);
  return m;
}

/**
 * Cerca de proteção perimetral de uma célula robotizada:
 * montantes amarelos, painéis de tela soldada preta, porta intertravada,
 * aberturas com túnel (caixas) e cortina de luz (paletes).
 */
export class SafetyFence {
  constructor({ cellId, cellName, fence, parent, sensorIds }) {
    this.root = new THREE.Group();
    this.root.name = `SafetyFence:${cellId}`;
    parent.add(this.root);
    this.cellId = cellId;
    this.cellName = cellName;
    this.H = industrialConfig.safety.fenceHeight;
    this.f = fence;
    this.sensors = [];
    this.lightCurtains = [];

    const sides = {
      back: { a: fence.minX, b: fence.maxX, at: (u) => [u, fence.minZ], dir: [1, 0], out: [0, -1] },
      front: { a: fence.minX, b: fence.maxX, at: (u) => [u, fence.maxZ], dir: [1, 0], out: [0, 1] },
      left: { a: fence.minZ, b: fence.maxZ, at: (u) => [fence.minX, u], dir: [0, 1], out: [-1, 0] },
      right: { a: fence.minZ, b: fence.maxZ, at: (u) => [fence.maxX, u], dir: [0, 1], out: [1, 0] },
    };

    this.frontRuns = [];
    for (const [name, s] of Object.entries(sides)) {
      if (fence.omit?.includes(name)) continue; // lado compartilhado com a célula vizinha (cercamento único)
      const gaps = fence.openings.filter((o) => o.side === name).map((o) => ({ ...o }));
      if (fence.door?.side === name) gaps.push({ from: fence.door.from, to: fence.door.to, kind: 'door' });
      gaps.sort((p, q) => p.from - q.from);
      // intervalos sólidos
      let u = s.a;
      const solids = [];
      for (const g of gaps) {
        if (g.from > u) solids.push([u, g.from]);
        u = Math.max(u, g.to);
      }
      if (u < s.b) solids.push([u, s.b]);
      solids.forEach(([u0, u1]) => this.buildRun(s, u0, u1));
      if (name === 'front') this.frontRuns.push(...solids);
      gaps.forEach((g) => this.buildGap(s, name, g, sensorIds));

      // colisores: lado inteiro exceto a porta
      let segs = [[s.a, s.b]];
      for (const gap of gaps.filter(g => g.kind === 'door' || g.kind === 'notch')) segs = segs.flatMap(([a,b]) => [[a, Math.min(b,gap.from)], [Math.max(a,gap.to),b]].filter(([p,q])=>q>p));
      segs.forEach(([u0, u1]) => {
        const [x1, z1] = s.at(u0), [x2, z2] = s.at(u1);
        colliders.addSegment(x1, z1, x2, z2, 0.12, { tag: 'fence' });
      });
    }
    // dentro da área cercada só se teleporta com a porta ABERTA (o intertravamento para a célula)
    const exclusions = fence.openings.filter(g=>g.kind==='notch').map(g=>({ minX:g.from,maxX:g.to,minZ:g.side==='front'?fence.maxZ-g.depth:fence.minZ,maxZ:g.side==='front'?fence.maxZ:fence.minZ+g.depth }));
    colliders.addNoTeleport(fence.minX, fence.minZ, fence.maxX, fence.maxZ, { enabled: () => !this.door?.isOpen, exclusions });

    layoutAudit.capture(this.root,`${cellId}-fence`,'fence',{cell:cellId});
    mergeStatic(this.root, { name: `fence:${cellId}` });
  }

  post(x, z) {
    boxOn(this.root, 0.06, this.H, 0.06, 'fencePost', x, 0, z);
    boxOn(this.root, 0.16, 0.012, 0.16, 'galvanized', x, 0, z, { cast: false });
  }

  /** Trecho contínuo de cerca entre u0 e u1 (dividido em painéis). */
  buildRun(s, u0, u1) {
    const len = u1 - u0;
    const n = Math.max(1, Math.ceil(len / industrialConfig.safety.fencePostSpacing));
    const yaw = s.dir[0] ? 0 : Math.PI / 2;
    for (let i = 0; i <= n; i++) {
      const [x, z] = s.at(u0 + (len * i) / n);
      this.post(x, z);
    }
    for (let i = 0; i < n; i++) {
      const ua = u0 + (len * i) / n, ub = u0 + (len * (i + 1)) / n;
      const [xa, za] = s.at(ua), [xb, zb] = s.at(ub);
      const pl = ub - ua - 0.07;
      const cxp = (xa + xb) / 2, czp = (za + zb) / 2;
      meshPanel(this.root, pl, this.H - 0.25, cxp, 0.15 + (this.H - 0.25) / 2, czp, yaw);
      // quadro do painel (tubos superior/inferior)
      beam(this.root, V(xa, this.H - 0.08, za), V(xb, this.H - 0.08, zb), 0.025, 0.025, 'fenceFrame', { cast: false });
      beam(this.root, V(xa, 0.16, za), V(xb, 0.16, zb), 0.025, 0.025, 'fenceFrame', { cast: false });
    }
  }

  buildGap(s, sideName, g, sensorIds) {
    if (g.kind === 'notch') {
      const a = s.at(g.from), b = s.at(g.to), v = g.depth * (sideName === 'front' ? -1 : 1);
      for (const [p,q] of [[a,[a[0],a[1]+v]],[[a[0],a[1]+v],[b[0],b[1]+v]],[[b[0],b[1]+v],b]]) {
        const len=Math.hypot(q[0]-p[0],q[1]-p[1]);
        this.buildRun({at:u=>[p[0]+(q[0]-p[0])*u/len,p[1]+(q[1]-p[1])*u/len],dir:[Math.abs(q[0]-p[0])>0?1:0,Math.abs(q[1]-p[1])>0?1:0]},0,len);
        colliders.addSegment(...p,...q,0.12,{tag:'fence'});
      }
      return;
    }
    if (g.kind === 'column') return;
    const [x0, z0] = s.at(g.from), [x1, z1] = s.at(g.to);
    const yaw = s.dir[0] ? 0 : Math.PI / 2;
    const w = g.to - g.from;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    this.post(x0, z0);
    this.post(x1, z1);
    if (g.kind === 'door') {
      this.door = new SafetyDoor({
        cellId: this.cellId, cellName: this.cellName, parent: this.root, hinge: V(x0, 0, z0), width: w, height: this.H - 0.1,
        dir: s.dir, out: s.out, sensorId: sensorIds.door,
      });
      colliders.addSegment(x0, z0, x1, z1, 0.12, { enabled: () => !this.door.isOpen, tag: 'door' });
      // travessa superior do vão
      beam(this.root, V(x0, this.H, z0), V(x1, this.H, z1), 0.06, 0.06, 'fencePost');
      return;
    }
    const headerFrom = g.incomingAt !== undefined ? this.H : g.kind === 'tunnel' ? 1.25 : 1.95;
    const hh = this.H - headerFrom;
    if(hh>0.01) meshPanel(this.root, w - 0.07, hh, cx, headerFrom + hh / 2, cz, yaw);
    beam(this.root, V(x0, headerFrom, z0), V(x1, headerFrom, z1), 0.05, 0.05, 'fencePost');
    if (g.kind === 'tunnel') {
      // túnel de proteção para a entrada de caixas (impede acesso do corpo)
      const o = s.out, L = 0.9;
      const ex = o[0] * L, ez = o[1] * L;
      [[x0, z0], [x1, z1]].forEach(([x, z]) => {
        const mx = x + ex / 2, mz = z + ez / 2;
        meshPanel(this.root, L, 0.5, mx, 1.0, mz, yaw + Math.PI / 2);
        boxOn(this.root, 0.04, 1.25, 0.04, 'fencePost', x + ex, 0, z + ez);
      });
      const top = meshPanel(this.root, w, L, cx + ex / 2, 1.25, cz + ez / 2, yaw);
      top.rotation.x = -Math.PI / 2;
      top.rotation.order = 'YXZ';
    } else if (g.kind === 'curtain') {
      const incoming = g.sensorRole ? g.sensorRole === 'in' : sideName === 'back';
      const id = incoming ? sensorIds.curtainIn : sensorIds.curtainOut;
      const lc = new IndustrialSensor({
        id, type: 'lightcurtain', parent: this.root,
        description: incoming ? 'Cortina de luz — entrada de paletes (muting)' : 'Cortina de luz — saída de paletes (muting)',
        position: V(x0 + s.dir[0] * 0.05, 0, z0 + s.dir[1] * 0.05),
        yaw: s.dir[0] ? 0 : -Math.PI / 2, beamLength: w - 0.1, height: 1.8,
      });
      lc.setDetected(true);
      this.lightCurtains.push(lc);
      this.sensors.push(lc);
      if (g.incomingAt !== undefined) {
        const inlet = new IndustrialSensor({id:sensorIds.curtainIn,type:'lightcurtain',parent:this.root,
          description:'Cortina de luz — entrada de paletes (muting)',position:V(this.f.maxX,0.15,g.incomingAt-0.77),
          yaw:-Math.PI/2,beamLength:1.54,height:1.65});
        inlet.setDetected(true);this.lightCurtains.push(inlet);this.sensors.push(inlet);
      }
    }
  }
}
