import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { materials } from '../materials/MaterialLibrary.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { box, boxOn, cyl, V } from '../scene/Prims.js';
import { HMI } from './HMI.js';
import { EmergencyStop } from '../safety/EmergencyStop.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { StateLabels, SystemState } from '../systems/StateManager.js';
import { clamp, ease } from '../animation/Tween.js';

/**
 * Quadro elétrico industrial (2 portas) — exterior detalhado: rodapé, dobradiças, fechos,
 * ventilação com filtros, chave geral, sinaleiros, IHM pequena, emergência, torre e placas.
 * Porta esquerda abre (interação) mostrando placa de montagem com componentes simplificados.
 */
export class ElectricalPanel {
  constructor({ cell, def, parent }) {
    this.id = def.id;
    this.root = new THREE.Group();
    this.root.position.set(def.x, 0, def.z);
    this.root.rotation.y = def.yaw ?? 0;
    parent.add(this.root);
    const r = this.root;
    const W = def.compact ? 0.8 : 1.6, H = def.compact ? 1.9 : 2, D = def.compact ? 0.6 : 0.5, base = 0.1;
    if(def.compact) layoutAudit.rect(def.id,'cabinet',def.x-D/2-0.04,def.z-W/2-0.04,def.x+D/2+0.04,def.z+W/2+0.04,0,2);
    this.doorOpen = false;
    this.doorK = 0;

    boxOn(r, W, base, D, 'plasticBlack', 0, 0, 0);
    // gabinete (laterais, fundo, teto)
    boxOn(r, 0.02, H, D, 'steelPainted', -W / 2 + 0.01, base, 0);
    boxOn(r, 0.02, H, D, 'steelPainted', W / 2 - 0.01, base, 0);
    boxOn(r, W, H, 0.02, 'steelPainted', 0, base, -D / 2 + 0.01);
    boxOn(r, W + 0.04, 0.03, D + 0.04, 'steelPainted', 0, base + H, 0);
    boxOn(r, 0.02, H, 0.02, 'steelPainted', 0, base, D / 2 - 0.01);
    // interior: placa de montagem laranja + componentes
    boxOn(r, W - 0.1, H - 0.15, 0.01, 'robotOrange', 0, base + 0.08, -D / 2 + 0.04);
    for (let row = 0; row < 4; row++) {
      const y = base + 0.4 + row * 0.42;
      box(r, W - 0.2, 0.035, 0.03, 'aluminium', 0, y, -D / 2 + 0.06);           // trilho DIN
      box(r, W - 0.2, 0.06, 0.06, 'plasticGray', 0, y + 0.15, -D / 2 + 0.08);  // canaleta
      for (let i = 0; i < Math.floor((W-0.3)/0.09); i++) box(r, 0.045, 0.09, 0.07, i % 5 === 0 ? 'plasticBlue' : 'plasticGray', -W / 2 + 0.18 + i * 0.09, y, -D / 2 + 0.085);
    }
    // ventilação lateral (grelhas + ventilador)
    for (const s of [-1, 1]) {
      box(r, 0.012, 0.22, 0.22, 'plasticGray', s * (W / 2 + 0.006), base + 0.4, 0);
      box(r, 0.012, 0.22, 0.22, 'plasticGray', s * (W / 2 + 0.006), base + H - 0.4, 0);
    }
    // porta direita (fixa)
    const dz = D / 2 + 0.01;
    const doorR = new THREE.Group();
    doorR.position.set(0, 0, dz);
    r.add(doorR);
    this.buildDoorFace(doorR, 0.0, W / 2 - 0.005, base, H, false);
    mergeStatic(r, { name: def.id });

    // porta esquerda (móvel)
    this.doorL = new THREE.Group();
    this.doorL.position.set(-W / 2, 0, dz);
    this.doorL.userData.dynamic = true;
    r.add(this.doorL);
    const leaf = new THREE.Group();
    this.doorL.add(leaf);
    this.buildDoorFace(leaf, 0, W / 2 - 0.005, base, H, true);
    mergeStatic(leaf, { name: `${def.id}:door` });

    // IHM pequena + emergência na porta direita
    this.hmi = def.compact ? null : new HMI({ cell, parent: doorR, position: V(W / 4, base + 1.42, 0.03), width: 0.24, height: 0.158, mode: 'panel' });
    this.estop = new EmergencyStop({ id: `${def.id}-ES`, parent: doorR, position: V(W / 4, base + 1.15, 0.025) });

    colliders.addBox(def.x, def.z, W + 0.1, D + 0.2, def.yaw ?? 0, { tag: def.id });

    this.interactable = new Interactable({
      id: def.id, name: `QUADRO ELÉTRICO ${def.id}`, kind: 'panel', parent: r,
      size: [W, H, D], offset: [0, base + H / 2, 0], panelOffset: [0, base + H + 0.6, 0.2],
      getInfo: () => ({
        title: `QUADRO ELÉTRICO ${def.id}`,
        status: StateLabels[ctx.state.state],
        statusColor: ctx.state.state === SystemState.RUNNING ? '#33d17a' : ctx.state.state === SystemState.MANUAL ? '#4c7dff' : ctx.state.state === SystemState.FAULT || ctx.state.state === SystemState.EMERGENCY_STOP ? '#ff4d4d' : '#ffb020',
        rows: [['CÉLULA', cell.name], ['ALIMENTAÇÃO', '380 V 3F + T (referência)'], ['GRAU DE PROTEÇÃO', 'IP54 (referência)'], ['PORTA', this.doorOpen ? 'ABERTA' : 'FECHADA']],
        footer: this.doorOpen ? '[E] fechar porta' : '[E] abrir porta',
      }),
      onInteract: () => {
        this.doorOpen = !this.doorOpen;
        return true;
      },
    });
  }

  /** Face de porta: chapa, dobradiças, fecho, chave geral, sinaleiros, placas. */
  buildDoorFace(g, x0, w, base, H, left) {
    const cx = x0 + w / 2;
    box(g, w - 0.01, H - 0.02, 0.02, 'steelPainted', cx, base + H / 2, 0);
    // vincos de reforço
    box(g, w - 0.08, 0.01, 0.006, 'steelPainted', cx, base + 0.3, 0.012);
    // dobradiças
    const hx = left ? x0 + 0.02 : x0 + w - 0.02;
    [0.3, H - 0.3].forEach((y) => cyl(g, 0.012, 0.08, 'steelDark', hx, base + y, 0.012, { segments: 8 }));
    // fecho
    const fx = left ? x0 + w - 0.06 : x0 + 0.06;
    box(g, 0.03, 0.14, 0.02, 'plasticBlack', fx, base + 1.1, 0.02);
    // grelha de ventilação inferior com filtro
    box(g, 0.26, 0.26, 0.015, 'plasticGray', cx, base + 0.25, 0.015);
    for (let i = 0; i < 6; i++) box(g, 0.22, 0.008, 0.01, 'plasticBlack', cx, base + 0.15 + i * 0.04, 0.024);
    if (left) {
      // chave geral rotativa (vermelho/amarelo)
      box(g, 0.14, 0.14, 0.01, 'safetyYellow', cx, base + 1.3, 0.016);
      box(g, 0.025, 0.11, 0.04, materials.get('robotOrange'), cx, base + 1.3, 0.035);
      // sinaleiros
      [['plasticGray', -0.1], ['robotOrange', 0], ['plasticBlue', 0.1]].forEach(([m, dx]) => cyl(g, 0.014, 0.02, m, cx + dx, base + 1.62, 0.02, { rx: Math.PI / 2, segments: 12 }));
    } else {
      const logo = labelAtlas.imagePlane(Math.min(0.44,w-0.04), 0.12, `logo:panel:${w}`, 'logoFull', { bg: '#ffffff', pad: 0.04, px: 512 });
      logo.position.set(cx, base + 1.82, 0.012);
      g.add(logo);
    }
  }

  update(dt) {
    const target = this.doorOpen ? 1 : 0;
    if (this.doorK !== target) {
      this.doorK = target > this.doorK ? Math.min(1, this.doorK + dt / 0.9) : Math.max(0, this.doorK - dt / 0.9);
      this.doorL.rotation.y = -ease.inOutSine(clamp(this.doorK, 0, 1)) * 1.9;
    }
    this.hmi?.update(dt);
  }
}
