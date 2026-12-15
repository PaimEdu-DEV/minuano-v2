import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, beam, V } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { ctx } from '../systems/AppContext.js';
import { clamp, ease } from '../animation/Tween.js';
import { mergeStatic } from '../systems/Optimizer.js';

/**
 * Porta de acesso da célula com chave de intertravamento.
 * Abrir a porta = parada de segurança (falha travada); RESET só após fechá-la.
 */
export class SafetyDoor {
  constructor({ cellId, cellName = cellId, parent, hinge, width, height, dir, out, sensorId }) {
    this.cellId = cellId;
    this.cellName = cellName;
    this.isOpen = false;
    this.angle = 0;       // 0 fechada → 1 aberta
    this.target = 0;

    const baseYaw = -Math.atan2(dir[1], dir[0]);
    const thD = Math.atan2(dir[1], dir[0]);
    const thO = Math.atan2(out[1], out[0]);
    let swing = thD - thO;
    if (swing > Math.PI) swing -= Math.PI * 2;
    if (swing < -Math.PI) swing += Math.PI * 2;
    this.baseYaw = baseYaw;
    this.swing = swing * (100 / 90); // abre 100°

    this.pivot = new THREE.Group();
    this.pivot.position.copy(hinge);
    this.pivot.rotation.y = baseYaw;
    this.pivot.userData.dynamic = true;
    parent.add(this.pivot);

    const leaf = new THREE.Group();
    this.pivot.add(leaf);
    const w = width - 0.06;
    // quadro da folha
    const y0 = 0.12, y1 = height;
    beam(leaf, V(0.04, y0, 0), V(0.04, y1, 0), 0.04, 0.04, 'fencePost');
    beam(leaf, V(w, y0, 0), V(w, y1, 0), 0.04, 0.04, 'fencePost');
    beam(leaf, V(0.04, y0, 0), V(w, y0, 0), 0.04, 0.04, 'fencePost');
    beam(leaf, V(0.04, y1, 0), V(w, y1, 0), 0.04, 0.04, 'fencePost');
    beam(leaf, V(0.04, 1.0, 0), V(w, 1.0, 0), 0.03, 0.03, 'fencePost');
    const pg = new THREE.PlaneGeometry(w - 0.06, y1 - y0 - 0.04);
    const uv = pg.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * (w - 0.06)) / 0.24, (uv.getY(i) * (y1 - y0)) / 0.24);
    const panel = new THREE.Mesh(pg, materials.get('fenceMesh'));
    panel.position.set((w + 0.04) / 2, (y0 + y1) / 2, 0);
    leaf.add(panel);
    // dobradiças e puxador
    [0.4, height - 0.3].forEach((y) => box(leaf, 0.05, 0.1, 0.05, 'steelDark', 0.0, y, 0));
    box(leaf, 0.03, 0.22, 0.03, 'plasticBlack', w - 0.08, 1.1, 0.06);
    box(leaf, 0.02, 0.02, 0.06, 'plasticBlack', w - 0.08, 1.2, 0.03);
    box(leaf, 0.02, 0.02, 0.06, 'plasticBlack', w - 0.08, 1.0, 0.03);
    // lingueta do intertravamento (na folha)
    box(leaf, 0.05, 0.02, 0.012, 'stainless', w - 0.02, 1.35, -0.03);
    this.leaf = leaf;
    mergeStatic(leaf, { name: `door:${cellId}` });

    // chave de intertravamento no batente (fixa)
    const latchPos = new THREE.Vector3(width + 0.0, 1.35, -0.05).applyAxisAngle(new THREE.Vector3(0, 1, 0), baseYaw).add(hinge);
    this.sensor = new IndustrialSensor({
      id: sensorId, type: 'door', parent, description: `Intertravamento da porta — ${cellId}`,
      position: latchPos, yaw: baseYaw,
    });
    this.sensor.setDetected(true);

    this.interactable = new Interactable({
      id: `${cellId}-DOOR`, name: 'PORTA DE ACESSO', kind: 'door', parent: leaf,
      size: [w, height - 0.1, 0.12], offset: [w / 2, height / 2, 0], panelOffset: [w / 2, height + 0.35, 0],
      getInfo: () => ({
        title: `PORTA — ${cellName}`,
        status: this.isOpen ? 'ABERTA' : 'FECHADA / TRAVADA',
        statusColor: this.isOpen ? '#ff4d4d' : '#33d17a',
        rows: [['INTERTRAVAMENTO', sensorId], ['FUNÇÃO', 'Parada de segurança ao abrir']],
        footer: this.isOpen ? '[E] fechar porta' : '[E] abrir porta (para a célula)',
      }),
      onInteract: () => this.toggle(),
    });
  }

  toggle() {
    this.isOpen = !this.isOpen;
    this.target = this.isOpen ? 1 : 0;
    const key = `${this.cellId}-DOOR`;
    this.sensor.setDetected(!this.isOpen);
    if (this.onToggle) { this.onToggle(this.isOpen); return true; }   // célula: só ela para (igual à emergência)
    if (this.isOpen) {
      ctx.state.setCondition(key, `Porta da ${this.cellName} aberta`, true);
      ctx.state.raiseFault(key, `Porta da ${this.cellName} aberta — parada de segurança`);
    } else {
      ctx.state.setCondition(key, '', false);
    }
    return true;
  }

  update(dt) {
    if (this.angle === this.target) return;
    const s = dt / 1.1;
    this.angle = this.target > this.angle ? Math.min(this.target, this.angle + s) : Math.max(this.target, this.angle - s);
    this.pivot.rotation.y = this.baseYaw + this.swing * ease.inOutSine(clamp(this.angle, 0, 1));
  }
}
