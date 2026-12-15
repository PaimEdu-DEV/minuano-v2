import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { V } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { livePallets } from '../pallets/Pallet.js';
import { criarEsteira } from './esteiraPaletes.js';

const PCC = industrialConfig.palletConveyor;
// limites do modelo de três correntes; fora deles o modelo é montado no limite e escalado
const MIN = { comprimento: 1.6, largura: 0.7, altura: 0.43 };

/** Um modelo por tamanho (mm), montado uma vez; cada transportador é uma cópia com a geometria compartilhada. */
const templates = new Map();
function template(comprimento, largura, altura) {
  const key = [comprimento, largura, altura].map((v) => Math.round(v * 1000)).join('x');
  let t = templates.get(key);
  if (!t) {
    const api = criarEsteira({ comprimento, largura, altura, velocidade: 0 });
    api.grupo.traverse((o) => {
      if (!o.isMesh) return;
      o.userData.shared = true;
      o.geometry.userData.shared = true;
      for (const m of [o.material].flat()) m.userData.shared = true;
    });
    t = { api };
    templates.set(key, t);
  }
  return t;
}

/** Transportador de um objeto (o grupo do modelo ou o root), para a simulação achar os que estão na cena. */
const byObject = new WeakMap();
export const palletConveyorOf = (o) => byObject.get(o);

const _w = new THREE.Vector3(), _inv = new THREE.Matrix4();

/**
 * Transportador de paletes de três correntes, reto entre `from` e `to` (transporte de `from` para `to`).
 * Usado para entrada de paletes vazios, saída de paletes completos e as esteiras de paletes do layout.
 * As correntes andam junto com os paletes que estão em cima (ou na velocidade nominal quando `moving`).
 */
export class PalletConveyor {
  constructor({ id, name, from, to, parent, top: topHeight = PCC.topHeight, width = PCC.width }) {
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
    this.distance = 0;
    this.seen = new Map();

    const W = width, top = topHeight, L = this.length;
    const g = new THREE.Group();
    g.position.copy(this.a).add(this.b).multiplyScalar(0.5).setY(0);
    g.rotation.y = -this.theta;
    this.root.add(g);
    this.group = g;

    const size = { comprimento: Math.max(L, MIN.comprimento), largura: Math.max(W, MIN.largura), altura: Math.max(top, MIN.altura) };
    const { api } = template(size.comprimento, size.largura, size.altura);
    this.api = api;
    this.model = api.grupo.clone(true);
    this.model.name = `Transportador de paletes ${id}`;
    this.model.scale.set(L / size.comprimento, top / size.altura, W / size.largura);
    this.alvo = api.alvoDe(this.model);
    g.add(this.model);
    byObject.set(this.root, this); byObject.set(this.model, this);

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

  /** Ponto (mundo) a uma distância u (m) do início, na altura do topo das correntes. */
  pointAt(u, target = new THREE.Vector3()) {
    return target.copy(this.a).addScaledVector(this.dir, u);
  }

  /**
   * Anda as correntes: o quanto os paletes em cima andaram no sentido do transporte (como na máquina real, é a
   * corrente que leva o palete); sem palete detectado, na velocidade nominal enquanto `moving`.
   */
  update(dt) {
    const m = this.model, sx = m.scale.x;
    m.updateWorldMatrix(true, false);
    _inv.copy(m.matrixWorld).invert();
    const half = this.api.comprimento / 2 + 0.6, side = this.api.largura / 2, top = this.api.altura;
    let run = 0;
    const now = new Map();
    for (const p of livePallets) {
      if (!p.group.parent) continue;
      const q = p.group.getWorldPosition(_w).applyMatrix4(_inv);
      if (Math.abs(q.x) > half || Math.abs(q.z) > side || Math.abs(q.y - top) > 0.25) continue;
      const before = this.seen.get(p);
      if (before !== undefined) run = Math.max(run, Math.abs(q.x - before));
      now.set(p, q.x);
    }
    this.seen = now;
    if (!run && this.moving) run = (PCC.speed * dt) / sx;
    if (run > 1e-6) { this.distance += run; this.api.pose(this.distance, this.alvo); }
  }
}
