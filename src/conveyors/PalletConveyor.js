import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, beam, cyl, V } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';

const PCC = industrialConfig.palletConveyor;

/**
 * Transportador de roletes para paletes (pesado), reto entre `from` e `to`.
 * Usado para entrada de paletes vazios e saída de paletes completos.
 */
export class PalletConveyor {
  constructor({ id, name, from, to, parent, sensor = null, top: topHeight = PCC.topHeight, legs = true, width = PCC.width }) {
    this.id = id;
    this.name = name;
    this.root = new THREE.Group();
    this.root.name = `PalletConveyor:${id}`;
    parent.add(this.root);
    this.top = topHeight;
    this.a = V(from.x, topHeight, from.z);
    this.b = V(to.x, topHeight, to.z);
    this.length = this.a.distanceTo(this.b);
    this.dir = this.b.clone().sub(this.a).normalize();
    this.theta = Math.atan2(this.dir.z, this.dir.x);
    this.moving = false;
    this.palletsOn = 0;
    this.rollerMat = materials.rollerMaterial();

    const W = width, top = topHeight, L = this.length;
    const g = new THREE.Group();
    g.position.copy(this.a).add(this.b).multiplyScalar(0.5).setY(0);
    g.rotation.y = -this.theta;
    this.root.add(g);
    // longarinas (perfil U pintado) + proteção de corrente amarela
    [-1, 1].forEach((s) => {
      box(g, L, 0.16, 0.05, 'steelDark', 0, top - 0.1, s * (W / 2 + 0.03));
    });
    box(g, L - 0.1, 0.12, 0.06, 'steelDark', 0, top - 0.08, -(W / 2 + 0.09));   // proteção da corrente (cinza-escuro, sem destaque amarelo junto ao carrossel)
    // pés (sem pés quando apoiado numa mesa pantográfica)
    const n = Math.max(1, Math.round(L / 1.2));
    for (let i = 0; legs && i <= n; i++) {
      const x = -L / 2 + 0.1 + ((L - 0.2) * i) / n;
      [-1, 1].forEach((s) => {
        boxOn(g, 0.06, top - 0.18, 0.06, 'steelDark', x, 0, s * (W / 2 + 0.03));
        boxOn(g, 0.14, 0.01, 0.14, 'galvanized', x, 0, s * (W / 2 + 0.03), { cast: false });
      });
      box(g, 0.04, 0.04, W, 'steelDark', x, 0.12, 0);
    }
    // motorredutor
    box(g, 0.22, 0.2, 0.18, 'motorGray', L / 2 - 0.25, top - 0.2, -(W / 2 + 0.145));
    cyl(g, 0.08, 0.28, 'motorGray', L / 2 - 0.25, top - 0.2, -(W / 2 + 0.375), { rx: Math.PI / 2 });
    // batentes nas extremidades livres
    this.group = g;

    // rolos
    const pitch = 0.15, d = 0.076;
    const count = Math.floor(L / pitch);
    const geo = new THREE.CylinderGeometry(d / 2, d / 2, W, 8, 1);
    geo.rotateX(Math.PI / 2);
    this.rollers = new THREE.InstancedMesh(geo, this.rollerMat, count);
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) this.rollers.setMatrixAt(i, m.makeTranslation(-L / 2 + pitch / 2 + i * pitch, top - d / 2, 0));
    this.rollers.receiveShadow = true;
    this.rollers.computeBoundingSphere();

    if (sensor) sensor(g, L, W, top);
    mergeStatic(g, { name: id });
    g.add(this.rollers);

    const c = Math.abs(Math.cos(this.theta)), s = Math.abs(Math.sin(this.theta));
    const mid = g.position;
    const hx = (L * c + (W + 0.4) * s) / 2, hz = (L * s + (W + 0.4) * c) / 2;
    // reto: retângulo; DIAGONAL: colisor ao longo da esteira (o retângulo alinhado aos eixos bloqueava uma área enorme)
    if (Math.min(c, s) < 0.02) colliders.addRect(mid.x - hx, mid.z - hz, mid.x + hx, mid.z + hz, { tag: id });
    else colliders.addSegment(this.a.x, this.a.z, this.b.x, this.b.z, W + 0.2, { tag: id });

    this.interactable = new Interactable({
      id, name, kind: 'conveyor', parent: g, size: [L, 0.5, W], offset: [0, top - 0.2, 0], panelOffset: [0, 1.9, 0],
      getInfo: () => ({
        title: name,
        status: this.moving ? 'TRANSFERINDO' : 'AGUARDANDO',
        statusColor: this.moving ? '#33d17a' : '#9aa3ab',
        rows: [['ID', id], ['VELOCIDADE', `${PCC.speed.toFixed(2)} m/s`], ['COMPRIMENTO', `${L.toFixed(1)} m`], ['PALETES', String(this.palletsOn)]],
      }),
    });
  }

  /** Ponto (mundo) a uma distância u (m) do início, na altura do topo dos rolos. */
  pointAt(u, target = new THREE.Vector3()) {
    return target.copy(this.a).addScaledVector(this.dir, u);
  }

  update(dt) {
  }
}
