import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { boxOn, box, beam, V } from '../scene/Prims.js';
import { Pallet } from './Pallet.js';
import { Interactable } from '../interaction/Interactable.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { tween, ease } from '../animation/Tween.js';

const PC = industrialConfig.pallet;
const TOP_DEFAULT = industrialConfig.palletConveyor.topHeight;

/**
 * Magazine (dispensador) de paletes vazios sobre o transportador de entrada.
 * Mantém uma pilha; libera o palete inferior sobre os rolos.
 */
export class PalletMagazine {
  constructor({ id, parent, position, yaw, sensorId, capacity = 6, top = TOP_DEFAULT, cellId = null }) {
    const TOP = top;
    this.top = top;
    this.id = id;
    this.capacity = capacity;
    this.root = new THREE.Group();
    this.root.position.copy(position);
    this.root.rotation.y = yaw;
    parent.add(this.root);

    const hx = PC.length / 2 + 0.08, hz = PC.width / 2 + 0.12, H = 2.1;
    // 4 colunas + travessas + garfos de retenção
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        boxOn(this.root, 0.1, H, 0.1, 'steelPainted', sx * hx, 0, sz * hz);
        boxOn(this.root, 0.2, 0.012, 0.2, 'galvanized', sx * hx, 0, sz * hz, { cast: false });
      }
      beam(this.root, V(sx * hx, H, -hz), V(sx * hx, H, hz), 0.08, 0.08, 'steelPainted');
      beam(this.root, V(sx * hx, 0.25, -hz), V(sx * hx, 0.25, hz), 0.06, 0.06, 'steelPainted');
    }
    for (const sz of [-1, 1]) beam(this.root, V(-hx, H, sz * hz), V(hx, H, sz * hz), 0.08, 0.08, 'steelPainted');
    // atuadores dos garfos (cilindros pneumáticos laterais)
    for (const sz of [-1, 1]) {
      box(this.root, 0.5, 0.06, 0.06, 'aluminium', 0, TOP + 0.24, sz * (hz - 0.02));
      box(this.root, 0.9, 0.03, 0.08, 'steelDark', 0, TOP + PC.height + 0.2, sz * (hz - 0.08));
    }
    const sensorGroup = new THREE.Group();
    this.root.add(sensorGroup);
    this.levelSensor = new IndustrialSensor({
      id: sensorId, type: 'pallet', parent: this.root, description: 'Nível mínimo do magazine de paletes',
      position: V(hx + 0.06, TOP + 0.35, 0), yaw: Math.PI,
    });
    if(cellId) layoutAudit.capture(this.root,`${cellId}-magazine`,'magazine',{cell:cellId});
    mergeStatic(this.root, { name: id });

    this.stack = [];
    this.stackGroup = new THREE.Group();
    this.root.add(this.stackGroup);
    this.refill();

    this.interactable = new Interactable({
      id, name: 'MAGAZINE DE PALETES', kind: 'magazine', parent: this.root,
      size: [hx * 2 + 0.1, H, hz * 2 + 0.1], offset: [0, H / 2, 0], panelOffset: [0, H + 0.45, 0],
      getInfo: () => ({
        title: `MAGAZINE ${id}`,
        status: this.stack.length > 1 ? 'ABASTECIDO' : 'NÍVEL BAIXO',
        statusColor: this.stack.length > 1 ? '#33d17a' : '#ffb020',
        rows: [['PALETES VAZIOS', `${this.stack.length} / ${capacity}`], ['SENSOR NÍVEL', sensorId]],
      }),
    });
  }

  stackY(i) {
    return this.top + 0.2 + i * PC.height;
  }

  refill() {
    while (this.stack.length < this.capacity) {
      const p = new Pallet();
      this.stack.push(p);
      this.stackGroup.add(p.group);
    }
    this.layout();
  }

  layout() {
    this.stack.forEach((p, i) => p.group.position.set(0, this.stackY(i), 0));
    this.levelSensor.setDetected(this.stack.length > 1);
  }

  /** Libera o palete inferior sobre os rolos (gerador). Retorna o palete em `out.pallet`. */
  *dispense(out) {
    if (!this.stack.length) this.refill();
    const p = this.stack.shift();
    const y0 = p.group.position.y;
    yield* tween(0.8, (k) => p.group.position.setY(y0 + (this.top - y0) * k), ease.inOutSine);
    // pilha desce para a posição de retenção
    const ys = this.stack.map((q) => q.group.position.y);
    yield* tween(0.9, (k) => this.stack.forEach((q, i) => q.group.position.setY(ys[i] + (this.stackY(i) - ys[i]) * k)));
    this.layout();
    if (this.stack.length < 2) this.refill();
    out.pallet = p;
  }
}
