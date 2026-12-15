import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';
import { cyl } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState, StateLabels } from '../systems/StateManager.js';

/**
 * Torre de sinalização (coluna luminosa) — vermelho / amarelo / verde / azul.
 *   RUNNING → verde fixo     WARNING → amarelo piscante    STOPPED → amarelo fixo
 *   FAULT   → vermelho fixo  EMERGENCY_STOP → vermelho piscante   MANUAL → azul fixo
 * Intensidade emissiva discreta (sem bloom).
 */
export class SignalTower {
  constructor({ id, parent, position, poleHeight = 0.5, halted = null }) {
    this.id = id;
    this.halted = halted;   // emergência local (ex.: só a célula) → vermelho piscando
    const g = new THREE.Group();
    g.position.copy(position);
    parent.add(g);
    cyl(g, 0.035, 0.02, 'plasticBlack', 0, 0.01, 0, { segments: 16 });
    cyl(g, 0.012, poleHeight, 'aluminium', 0, poleHeight / 2 + 0.02, 0, { segments: 10 });
    let y = poleHeight + 0.03;
    cyl(g, 0.03, 0.04, 'plasticBlack', 0, y + 0.02, 0, { segments: 16 });
    y += 0.04;
    this.lamps = {};
    const order = [['blue', 0x2f6bff], ['green', 0x22c84a], ['yellow', 0xffb000], ['red', 0xff1a1a]];
    for (const [name, color] of order) {
      const m = materials.signalLamp(color);
      const lamp = cyl(g, 0.03, 0.07, m, 0, y + 0.035, 0, { segments: 16, cast: false });
      lamp.userData.indicator = true;
      cyl(g, 0.031, 0.006, 'plasticGray', 0, y + 0.073, 0, { segments: 16, cast: false });
      this.lamps[name] = { mat: m, base: new THREE.Color(color) };
      y += 0.076;
    }
    cyl(g, 0.03, 0.02, 'plasticGray', 0, y + 0.01, 0, { segments: 16 });
    this.group = g;

    this.interactable = new Interactable({
      id, name: 'TORRE DE SINALIZAÇÃO', kind: 'tower', parent: g,
      size: [0.16, 0.4, 0.16], offset: [0, poleHeight + 0.2, 0], panelOffset: [0, y + 0.35, 0],
      getInfo: () => ({
        title: `TORRE ${id}`,
        status: StateLabels[this.st()],
        statusColor: this.currentColor(),
        rows: [['VERDE', 'Operação automática'], ['AMARELO', 'Alerta / parado'], ['VERMELHO', 'Falha / emergência'], ['AZUL', 'Modo manual']],
      }),
    });
  }

  st() {
    return this.halted?.() ? SystemState.EMERGENCY_STOP : ctx.state.state;
  }

  currentColor() {
    const s = this.st();
    if (s === SystemState.RUNNING) return '#33d17a';
    if (s === SystemState.MANUAL) return '#4c7dff';
    if (s === SystemState.FAULT || s === SystemState.EMERGENCY_STOP) return '#ff4d4d';
    return '#ffb020';
  }

  update(dt, time) {
    const s = this.st();
    const blink = Math.floor(time * 2.5) % 2 === 0;
    const on = {
      red: s === SystemState.FAULT || (s === SystemState.EMERGENCY_STOP && blink),
      yellow: s === SystemState.STOPPED || (s === SystemState.WARNING && blink),
      green: s === SystemState.RUNNING,
      blue: s === SystemState.MANUAL,
    };
    for (const [name, l] of Object.entries(this.lamps)) {
      l.mat.emissiveIntensity = on[name] ? 2.2 : 0.0;
      l.mat.color.copy(l.base).multiplyScalar(on[name] ? 1 : 0.35);
    }
  }
}
