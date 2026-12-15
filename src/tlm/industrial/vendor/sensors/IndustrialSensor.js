import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';
import { box, cyl, boxOn } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';
import { ctx } from '../systems/AppContext.js';
import { StateLabels } from '../systems/StateManager.js';

export const SensorState = Object.freeze({ ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE', FAULT: 'FAULT' });

const TYPE_LABEL = {
  photoelectric: 'FOTOELÉTRICO (RETRORREFLEXIVO)',
  inductive: 'INDUTIVO M18',
  door: 'INTERTRAVAMENTO DE PORTA',
  lightcurtain: 'CORTINA DE LUZ',
  pallet: 'FOTOELÉTRICO DIFUSO (PALETE)',
};

// LEDs compartilhados (troca de material, não de cor → sem custo de shader)
let LED = null;
function leds() {
  if (!LED) {
    LED = {
      on: new THREE.MeshStandardMaterial({ color: 0xffb020, emissive: 0xffa000, emissiveIntensity: 2.5 }),
      ok: new THREE.MeshStandardMaterial({ color: 0x30d050, emissive: 0x20c040, emissiveIntensity: 2.0 }),
      off: new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.5 }),
      fault: new THREE.MeshStandardMaterial({ color: 0xff2020, emissive: 0xff1010, emissiveIntensity: 3.0 }),
      reflector: new THREE.MeshStandardMaterial({ color: 0xb01818, roughness: 0.3, metalness: 0.2 }),
      lens: new THREE.MeshStandardMaterial({ color: 0x101820, roughness: 0.05, metalness: 0.3 }),
    };
  }
  return LED;
}

/**
 * Sensor industrial genérico.
 *
 *   id          'S01'...
 *   type        photoelectric | inductive | door | lightcurtain | pallet
 *   parent      grupo onde o sensor é montado (estático ou móvel)
 *   position    posição local; `yaw` orienta a face sensora para +X local
 *   beamLength  (fotoelétrico) distância até o refletor
 *
 * A lógica de detecção pertence ao dono (transportador, carrossel, porta) que chama
 * `setDetected(bool)`. O sensor apenas representa e publica o estado (tags).
 */
export class IndustrialSensor {
  constructor({ id, type = 'photoelectric', description = '', parent, position, yaw = 0, beamLength = 0.8, height = 1.5, mount = null }) {
    this.id = id;
    this.type = type;
    this.description = description;
    this.detected = false;
    this.faulted = false;
    this.state = SensorState.INACTIVE;
    this.lastChange = 0;

    const L = leds();
    const g = new THREE.Group();
    g.name = `Sensor:${id}`;
    g.position.copy(position);
    g.rotation.y = yaw;
    parent.add(g);
    this.group = g;
    // suporte de fixação: chapa que desce do sensor e apoia o pé na estrutura (+X local = lado da esteira)
    if (mount) {
      box(g, 0.005, mount.drop - 0.04, 0.04, 'galvanized', -0.03, -0.04 - (mount.drop - 0.04) / 2, 0, { cast: false });
      box(g, mount.reach + 0.035, 0.005, 0.04, 'galvanized', (mount.reach - 0.03) / 2, -mount.drop, 0, { cast: false });
    }

    if (type === 'photoelectric' || type === 'pallet') {
      // suporte em "L" + corpo retangular + lente + LED
      box(g, 0.004, 0.08, 0.05, 'galvanized', -0.03, -0.02, 0);
      box(g, 0.035, 0.05, 0.022, 'plasticBlack', 0, 0, 0);
      box(g, 0.003, 0.022, 0.016, L.lens, 0.0185, 0.004, 0);
      this.led = box(g, 0.006, 0.006, 0.006, L.off, -0.004, 0.027, 0.006, { cast: false });
      cyl(g, 0.004, 0.03, 'cable', -0.012, -0.035, 0, { segments: 6 });
      if (type === 'photoelectric' && beamLength > 0) {
        // refletor do lado oposto
        const r = new THREE.Group();
        r.position.set(beamLength, 0, 0);
        g.add(r);
        box(r, 0.004, 0.06, 0.05, 'galvanized', 0.012, -0.015, 0);
        cyl(r, 0.022, 0.006, L.reflector, 0, 0, 0, { rz: Math.PI / 2, segments: 14 });
      }
    } else if (type === 'inductive') {
      cyl(g, 0.009, 0.07, 'stainless', 0, 0, 0, { rz: Math.PI / 2, segments: 12 });
      cyl(g, 0.0125, 0.008, 'stainless', -0.01, 0, 0, { rz: Math.PI / 2, segments: 6 });
      cyl(g, 0.009, 0.004, 'plasticGray', 0.036, 0, 0, { rz: Math.PI / 2, segments: 12 });
      this.led = cyl(g, 0.0095, 0.006, L.off, -0.03, 0, 0, { rz: Math.PI / 2, segments: 12, cast: false });
      box(g, 0.06, 0.004, 0.04, 'galvanized', -0.01, -0.014, 0);
    } else if (type === 'door') {
      // chave de intertravamento com lingueta
      box(g, 0.04, 0.09, 0.035, 'safetyYellow', 0, 0, 0);
      box(g, 0.012, 0.03, 0.02, 'plasticBlack', 0, 0.06, 0);
      this.led = box(g, 0.008, 0.008, 0.004, L.off, 0, 0.025, 0.019, { cast: false });
    } else if (type === 'lightcurtain') {
      // dois montantes (emissor/receptor) separados por beamLength ao longo de +X
      [0, beamLength].forEach((x, i) => {
        boxOn(g, 0.04, height, 0.05, 'plasticBlack', x, 0, 0);
        box(g, 0.006, height - 0.1, 0.03, L.lens, x + (i ? -0.023 : 0.023), height / 2, 0, { cast: false });
        boxOn(g, 0.1, 0.01, 0.1, 'galvanized', x, 0, 0);
      });
      this.led = box(g, 0.012, 0.03, 0.006, L.off, 0, height + 0.03, 0.026, { cast: false });
    }

    // corpo do sensor é fundido com o equipamento-pai; apenas o LED permanece individual
    if (this.led) this.led.userData.indicator = true;

    const hitSize = type === 'lightcurtain' ? [beamLength + 0.1, height, 0.2] : [0.16, 0.16, 0.16];
    const hitOffset = type === 'lightcurtain' ? [beamLength / 2, height / 2, 0] : [0, 0, 0];
    this.interactable = new Interactable({
      id, name: `SENSOR ${id}`, kind: 'sensor', parent: g,
      size: hitSize, offset: hitOffset,
      panelOffset: [hitOffset[0], hitOffset[1] + (type === 'lightcurtain' ? height / 2 + 0.3 : 0.32), 0],
      getInfo: () => this.getInfo(),
      onInteract: () => this.toggleSimulatedFault(),
      hint: 'Simular falha do sensor',
    });

    ctx.sensors.set(id, this);
    ctx.tags.register(`${id}.state`, { get: () => this.state, description: description });
    ctx.tags.register(`${id}.detected`, { get: () => this.detected });
    ctx.bus.on('system:reset', () => { if (this.faulted) { this.faulted = false; this.refresh(); } });
    this.refresh();
  }

  setDetected(on) {
    if (on === this.detected) return;
    this.detected = on;
    this.refresh();
  }

  toggleSimulatedFault() {
    this.faulted = !this.faulted;
    if (this.faulted) ctx.state.raiseFault(`SENSOR-${this.id}`, `Falha no sensor ${this.id} — ${this.description}`);
    this.refresh();
    return true;
  }

  refresh() {
    const L = leds();
    const prev = this.state;
    this.state = this.faulted ? SensorState.FAULT : this.detected ? SensorState.ACTIVE : SensorState.INACTIVE;
    if (this.led) {
      if (this.state === SensorState.FAULT) this.led.material = L.fault;
      else if (this.type === 'door' || this.type === 'lightcurtain') this.led.material = this.detected ? L.ok : L.fault;
      else this.led.material = this.detected ? L.on : L.off;
    }
    if (prev !== this.state) ctx.bus.emit('sensor:changed', { id: this.id, state: this.state });
  }

  getInfo() {
    const col = this.state === 'FAULT' ? '#ff4d4d' : this.state === 'ACTIVE' ? '#ffb020' : '#9aa3ab';
    let stateText = this.state === 'ACTIVE' ? 'ATIVO' : this.state === 'FAULT' ? 'FALHA' : 'INATIVO';
    if (this.type === 'door') stateText = this.faulted ? 'FALHA' : this.detected ? 'PORTA FECHADA' : 'PORTA ABERTA';
    if (this.type === 'lightcurtain') stateText = this.faulted ? 'FALHA' : this.detected ? 'LIVRE' : 'INTERROMPIDA';
    return {
      title: `SENSOR ${this.id}`,
      status: stateText,
      statusColor: col,
      rows: [
        ['TIPO', TYPE_LABEL[this.type] ?? this.type],
        ['FUNÇÃO', this.description],
        ['SISTEMA', StateLabels[ctx.state.state]],
      ],
      footer: this.faulted ? 'RESET na IHM para normalizar' : '[E] / gatilho: simular falha',
    };
  }
}
