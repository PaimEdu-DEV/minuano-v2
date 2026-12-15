import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { box, cyl, rod, tube, V } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { tween, ease } from '../animation/Tween.js';

const GC = industrialConfig.gripper;

/**
 * Garra de paletização por aperto lateral (clamp) com placas emborrachadas,
 * guias lineares, cilindros pneumáticos, bloco de válvulas e mangueiras.
 *
 * Referencial: origem no flange do robô; −Y para baixo. TCP = face inferior da placa superior
 * (y = −toolHeight), que encosta no topo da caixa. Eixo de aperto = X local.
 */
export class RobotGripper {
  constructor(parent) {
    this.root = new THREE.Group();
    this.root.name = 'RobotGripper';
    parent.add(this.root);
    this.held = null;
    this.open = 1;         // 0 = fechada no tamanho da caixa, 1 = aberta
    this.closedHalf = 0.2; // meia-abertura fechada (ajusta-se ao comprimento da caixa)

    const r = this.root;
    const tH = GC.toolHeight;
    const frame = new THREE.Group();
    r.add(frame);
    // flange adaptador + trocador de ferramenta
    cyl(frame, 0.11, 0.03, 'motorGray', 0, -0.015, 0, { segments: 20 });
    cyl(frame, 0.08, 0.07, 'aluminium', 0, -0.065, 0, { segments: 16 });
    // estrutura de perfis de alumínio
    const yb = -0.13;
    box(frame, 0.78, 0.06, 0.06, 'aluminium', 0, yb, -0.16);
    box(frame, 0.78, 0.06, 0.06, 'aluminium', 0, yb, 0.16);
    box(frame, 0.06, 0.06, 0.38, 'aluminium', 0, yb, 0);
    box(frame, 0.06, 0.06, 0.38, 'aluminium', -0.36, yb, 0);
    box(frame, 0.06, 0.06, 0.38, 'aluminium', 0.36, yb, 0);
    // placa superior (contato com topo da caixa)
    box(frame, 0.6, 0.02, 0.42, 'steelDark', 0, -tH + 0.01, 0);
    rod(frame, V(-0.25, yb - 0.03, 0), V(-0.25, -tH + 0.02, 0), 0.02, 'aluminium');
    rod(frame, V(0.25, yb - 0.03, 0), V(0.25, -tH + 0.02, 0), 0.02, 'aluminium');
    // guias lineares (trilhos) ao longo de X
    box(frame, 0.8, 0.025, 0.03, 'stainless', 0, yb - 0.045, -0.16);
    box(frame, 0.8, 0.025, 0.03, 'stainless', 0, yb - 0.045, 0.16);
    // bloco de válvulas + mangueiras azuis
    box(frame, 0.16, 0.06, 0.08, 'plasticGray', 0, -0.06, 0.12);
    for (const s of [-1, 1]) {
      tube(frame, [V(0.05 * s, -0.06, 0.16), V(0.15 * s, -0.04, 0.2), V(0.28 * s, -0.08, 0.2)], 0.006, 'plasticBlue');
    }
    tube(frame, [V(0, -0.03, 0.12), V(0, 0.05, 0.14), V(0.02, 0.18, 0.12)], 0.009, 'plasticBlue');
    mergeStatic(frame, { name: 'gripperFrame' });

    // mandíbulas móveis
    this.jaws = [-1, 1].map((s) => {
      const j = new THREE.Group();
      j.userData.dynamic = true;
      r.add(j);
      // carro da guia + placa vertical + almofada de borracha + cilindro
      box(j, 0.08, 0.04, 0.4, 'steelDark', 0, yb - 0.07, 0);
      box(j, 0.02, GC.plateHeight + 0.06, 0.4, 'steelPainted', s * 0.012, -tH - GC.plateHeight / 2 + 0.03, 0);
      box(j, 0.012, GC.plateHeight - 0.02, 0.34, 'rubber', -s * 0.004, -tH - GC.plateHeight / 2 + 0.02, 0);
      cyl(j, 0.028, 0.22, 'aluminium', s * 0.12, yb + 0.05, 0, { rz: Math.PI / 2, segments: 12 });
      cyl(j, 0.008, 0.12, 'stainless', s * -0.01, yb + 0.05, 0, { rz: Math.PI / 2, segments: 8 });
      // dedos de apoio (segurança contra queda)
      box(j, 0.05, 0.015, 0.36, 'steelDark', -s * 0.02, -tH - GC.plateHeight + 0.01, 0);
      mergeStatic(j, { name: 'jaw' });
      return { group: j, side: s };
    });
    this.applyOpen();
  }

  /** Meia-abertura atual (distância do centro à face de borracha). */
  halfWidth() {
    const open = this.closedHalf + GC.openClearance;
    return this.closedHalf + (open - this.closedHalf) * this.open;
  }

  applyOpen() {
    const h = this.halfWidth();
    // face de borracha a h do centro (placa deslocada da face em ~0.01)
    this.jaws.forEach(({ group, side }) => group.position.set(side * (h + 0.01), 0, 0));
  }

  /** Prepara a abertura para o comprimento da caixa a ser pega. */
  configureFor(boxLength) {
    this.closedHalf = boxLength / 2;
    this.applyOpen();
  }

  *actuate(close) {
    const from = this.open, to = close ? 0 : 1;
    yield* tween(GC.actuateTime, (k) => {
      this.open = from + (to - from) * k;
      this.applyOpen();
    }, ease.inOutQuad);
  }

  /** Prende a caixa: a caixa passa a ser filha da garra (comprimento ao longo de X). */
  hold(box) {
    this.held = box;
    this.root.add(box.mesh);
    box.mesh.position.set(0, -GC.toolHeight - box.height / 2, 0);
    box.mesh.rotation.set(0, 0, 0);
  }

  release() {
    const b = this.held;
    this.held = null;
    return b;
  }
}
