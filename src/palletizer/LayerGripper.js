import * as THREE from 'three';
import { box, boxOn, cyl, tube, V } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { tween, ease } from '../animation/Tween.js';

/**
 * GARRA DE CAMADA A VÁCUO (grande porte) — pega a camada inteira PELO TOPO das caixas.
 *
 *   cabeçote estrutural (aço) → câmara de vácuo → ESPUMA TÉCNICA de vedação (face inferior, escura,
 *   com a matriz de furos de sucção) → topo das caixas.
 *
 * Sem pinças laterais nem garfos: as caixas ficam presas por cima pelo vácuo durante a elevação e o
 * transporte, e são soltas sobre o palete ao cortar o vácuo (sopro de liberação).
 *
 *   área útil máx. ≈ 1,20 m (X) × 1,10 m (Z) — a espuma ativa acompanha o tamanho da camada
 *
 * Referencial: origem no flange do A6 do robô oficial; −Y para baixo.
 * TCP = face inferior da espuma (y = −TOOL_LENGTH), que encosta no topo da camada.
 * Eixo X local = sentido das fileiras da camada.
 */
export const GRIPPER = {
  sizeX: 1.2,
  sizeZ: 1.1,
  TOOL_LENGTH: 0.62,
  foamThickness: 0.07,
  foamCompress: 0.012,  // compressão da espuma sob vácuo
  actuateTime: 0.6,
};

export class LayerGripper {
  constructor(parent) {
    const G = GRIPPER;
    this.root = new THREE.Group();
    this.root.name = 'LayerGripper';
    parent.add(this.root);
    this.length = G.TOOL_LENGTH;   // TCP abaixo do flange (face da espuma)
    this.placeLift = 0;
    this.closed = 0;    // 0 vácuo desligado → 1 vácuo ligado
    this.held = [];
    this.layerHalf = { x: 0.5, z: 0.45 };
    this.boxHeight = 0.3;

    const r = this.root;
    const frame = new THREE.Group();
    r.add(frame);
    const hx = G.sizeX / 2, hz = G.sizeZ / 2;
    const yTop = -0.06;
    const yChamber = -G.TOOL_LENGTH + G.foamThickness + 0.06;   // centro da câmara de vácuo
    // flange + adaptador + vigas cruzadas do cabeçote (aço pintado)
    cyl(frame, 0.13, 0.04, 'motorGray', 0, -0.02, 0, { segments: 20 });
    cyl(frame, 0.1, 0.12, 'steelDark', 0, yTop - 0.06, 0, { segments: 16 });
    box(frame, G.sizeX * 0.92, 0.14, 0.14, 'steelPainted', 0, yTop - 0.19, 0);
    box(frame, 0.14, 0.14, G.sizeZ * 0.92, 'steelPainted', 0, yTop - 0.19, 0);
    // treliça/montantes do cabeçote até a câmara de vácuo
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(frame, 0.08, yTop - 0.26 - (yChamber + 0.06), 0.08, 'steelPainted', sx * (hx * 0.62), (yTop - 0.26 + yChamber + 0.06) / 2, sz * (hz * 0.62));
    }
    // câmara de vácuo (caixa de alumínio com nervuras) sobre toda a área útil
    box(frame, G.sizeX, 0.12, G.sizeZ, 'aluminium', 0, yChamber, 0);
    for (let i = -2; i <= 2; i++) box(frame, 0.03, 0.04, G.sizeZ - 0.02, 'steelDark', i * (G.sizeX / 5), yChamber + 0.08, 0);
    for (const s of [-1, 1]) box(frame, G.sizeX, 0.05, 0.03, 'steelDark', 0, yChamber + 0.08, s * (hz - 0.02));
    // geradores de vácuo (ejetores/sopradores) + vacuostato + bloco de válvulas
    const ejectors = [[-0.32, -0.3], [0.32, -0.3], [-0.32, 0.3], [0.32, 0.3]];
    for (const [x, z] of ejectors) {
      boxOn(frame, 0.16, 0.08, 0.1, 'plasticGray', x, yChamber + 0.06, z);
      cyl(frame, 0.035, 0.18, 'motorGray', x + 0.13, yChamber + 0.1, z, { rz: Math.PI / 2, segments: 12 });
      tube(frame, [V(0.18, yTop - 0.3, 0.12), V(x * 0.7, yTop - 0.22, z * 0.7), V(x, yChamber + 0.15, z)], 0.012, 'plasticBlue');
    }
    box(frame, 0.26, 0.1, 0.16, 'plasticGray', 0.18, yTop - 0.3, 0.12);
    cyl(frame, 0.04, 0.02, 'labelWhite', 0.18, yTop - 0.3, 0.205, { rx: Math.PI / 2, segments: 16 }); // vacuômetro
    tube(frame, [V(0.08, yTop - 0.2, 0.05), V(0.06, 0.05, 0.1), V(0.03, 0.25, 0.06)], 0.014, 'cable');
    mergeStatic(frame, { name: 'layerGripperFrame' });

    // ESPUMA de vedação (elemento dominante da face inferior): placa base + espuma escura + furos
    this.foam = new THREE.Group();
    this.foam.userData.dynamic = true;
    this.foam.position.y = -G.TOOL_LENGTH + G.foamThickness / 2;
    r.add(this.foam);
    box(this.foam, 1, 0.02, 1, 'steelDark', 0, G.foamThickness / 2 + 0.01, 0);       // placa perfurada
    box(this.foam, 1, G.foamThickness, 1, 'rubber', 0, 0, 0);                         // espuma técnica
    const nx = 12, nz = 11;
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) {
        cyl(this.foam, 0.012, 0.004, 'plasticBlack', -0.5 + (i + 0.5) / nx, -G.foamThickness / 2 - 0.001, -0.5 + (k + 0.5) / nz, { segments: 8, cast: false });
      }
    }
    mergeStatic(this.foam, { name: 'vacuumFoam' });

    // sinalizador de vácuo (verde = vácuo OK / peça presa)
    this.lampMat = new THREE.MeshBasicMaterial({ name: 'vacuumLamp', color: 0x1f3a26 });
    const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.05, 14), this.lampMat);
    lamp.position.set(-0.18, yTop - 0.3, 0.14);
    lamp.userData.noBake = true;
    r.add(lamp);
    this.apply();
  }

  /** Ajusta a espuma ativa ao tamanho da camada que será pega (a câmara cobre a área máxima). */
  configureFor(halfX, halfZ, boxHeight = this.boxHeight) {
    this.layerHalf = { x: halfX, z: halfZ };
    this.boxHeight = boxHeight;
    this.apply();
  }

  apply() {
    const G = GRIPPER;
    const sx = Math.min(G.sizeX, this.layerHalf.x * 2 + 0.03);
    const sz = Math.min(G.sizeZ, this.layerHalf.z * 2 + 0.03);
    const squash = 1 - (G.foamCompress / G.foamThickness) * this.closed;
    this.foam.scale.set(sx, squash, sz);
    this.foam.position.y = -G.TOOL_LENGTH + (G.foamThickness * squash) / 2; // face de contato fixa no TCP
    this.lampMat.color.setHex(this.closed > 0.5 ? 0x2fcf5c : 0x1f3a26);
  }

  /** Liga (true) / corta (false) o vácuo: a espuma comprime levemente e o sinalizador acende. */
  *actuate(on) {
    const from = this.closed, to = on ? 1 : 0;
    yield* tween(GRIPPER.actuateTime, (t) => {
      this.closed = from + (to - from) * t;
      this.apply();
    }, ease.inOutQuad);
  }

  /** Prende o grupo de caixas pelo topo (mantendo a transformação no mundo). */
  hold(boxes) {
    this.held = boxes;
    for (const b of boxes) this.root.attach(b.mesh);
  }

  release() {
    const b = this.held;
    this.held = [];
    return b;
  }
}
