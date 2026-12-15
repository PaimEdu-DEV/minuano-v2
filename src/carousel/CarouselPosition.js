import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, beam, V } from '../scene/Prims.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { ctx } from '../systems/AppContext.js';

export const PositionState = Object.freeze({
  EMPTY: 'EMPTY',
  OCCUPIED: 'OCCUPIED',
  LOADING: 'LOADING',
  READY: 'READY',
  MOVING: 'MOVING',
  FAULT: 'FAULT',
});

export const PositionStateLabel = {
  EMPTY: 'VAZIA', OCCUPIED: 'OCUPADA', LOADING: 'EM CARREGAMENTO', READY: 'PRONTA P/ SAÍDA', MOVING: 'EM MOVIMENTO', FAULT: 'FALHA',
};

export const PositionStateColor = {
  EMPTY: '#9aa3ab', OCCUPIED: '#4c9dff', LOADING: '#ffb020', READY: '#33d17a', MOVING: '#c08cff', FAULT: '#ff4d4d',
};

const CFG = industrialConfig.carousels;
const PAL = industrialConfig.pallet;

/**
 * Posição física de palete no carrossel (estação de roletes motorizados).
 * Grupo local: +X = radial para fora; palete com comprimento (1,2 m) radial.
 *
 * Estrutura de dados (exposta via tags para CLP/supervisório):
 *   { id: "C01-P01", carousel: "C01", index: 1, occupied, palletId, state }
 */
export class CarouselPosition {
  constructor({ carousel, index, parent, angleLocal, sensorId }) {
    this.carousel = carousel;
    this.carouselId = carousel.id;
    this.index = index;
    this.id = `${carousel.id}-P${String(index).padStart(2, '0')}`;
    this.angleLocal = angleLocal; // ângulo de planta no referencial da plataforma
    this.pallet = null;
    this.loading = false;

    const g = new THREE.Group();
    g.name = this.id;
    const r = this.carousel.geom.positionRadius;
    g.position.set(Math.cos(angleLocal) * r, 0, Math.sin(angleLocal) * r);
    g.rotation.y = -angleLocal;
    parent.add(g);
    this.group = g;

    if (!carousel.bare) this.buildStructure();
    this.sensor = new IndustrialSensor({
      id: sensorId, type: 'pallet', parent: g, description: `Presença de palete — ${this.id}`,
      position: V(0.15, this.carousel.geom.rollerTopHeight + 0.06, -(PAL.width / 2 + 0.1)), yaw: -Math.PI / 2,
    });

    // âncora do palete (topo dos roletes)
    this.anchor = new THREE.Group();
    this.anchor.position.set(0, this.carousel.geom.rollerTopHeight, 0);
    this.anchor.rotation.y = this.carousel.def.palletYaw ?? 0;
    this.anchor.userData.dynamic = true;
    g.add(this.anchor);

    this.interactable = new Interactable({
      id: this.id, name: this.id, kind: 'position', parent: g,
      size: [1.25, 1.0, 1.08], offset: [0, this.carousel.geom.rollerTopHeight + 0.45, 0], panelOffset: [0, 1.95, 0],
      getInfo: () => this.getInfo(),
      onInteract: (src) => this.carousel.handleInteract(src),
    });

    const T = ctx.tags;
    T.register(`${this.id}.state`, { get: () => this.state, description: `Estado da posição ${this.id}` });
    T.register(`${this.id}.occupied`, { get: () => this.occupied });
    T.register(`${this.id}.palletId`, { get: () => this.palletId });
    T.register(`${this.id}.load`, { get: () => (this.pallet ? this.pallet.loadCount : 0) });
  }

  /** Retorna a estrutura de dados conceitual da posição. */
  toJSON() {
    return { id: this.id, carousel: this.carouselId, index: this.index, occupied: this.occupied, palletId: this.palletId, state: this.state };
  }

  get occupied() {
    return !!this.pallet;
  }
  get palletId() {
    return this.pallet ? this.pallet.id : null;
  }

  get state() {
    if (this.sensor.faulted) return PositionState.FAULT;
    if (this.carousel.isRotating) return PositionState.MOVING;
    if (!this.pallet) return PositionState.EMPTY;
    if (this.loading) return PositionState.LOADING;
    if (this.pallet.isFull) return PositionState.READY;
    return PositionState.OCCUPIED;
  }

  buildStructure() {
    const g = this.group;
    const top = this.carousel.geom.rollerTopHeight, deck = this.carousel.geom.platformHeight;
    const L = 1.3, half = PAL.width / 2 + 0.04;
    // longarinas laterais
    for (const s of [-1, 1]) {
      box(g, L, 0.1, 0.05, 'steelPainted', 0, top - 0.06, s * half);
      for (const x of [-0.55, 0.55]) boxOn(g, 0.08, top - 0.11 - deck, 0.06, 'steelDark', x, deck, s * half);
      // guias de entrada (abas inclinadas no lado externo)
      const a = V(L / 2 - 0.25, top + 0.1, s * (half - 0.02));
      const b = V(L / 2 + 0.02, top + 0.1, s * (half + 0.1));
      beam(g, a, b, 0.012, 0.12, 'stainless');
      beam(g, V(-L / 2, top + 0.1, s * (half - 0.02)), a, 0.012, 0.12, 'stainless');
    }
    // proteção da corrente de acionamento (lado −Z)
    box(g, L - 0.1, 0.12, 0.05, 'safetyYellow', 0, top - 0.05, -(half + 0.06));
    // batente interno
    box(g, 0.04, 0.2, PAL.width - 0.1, 'steelDark', -L / 2 + 0.02, top + 0.08, 0);
    box(g, 0.02, 0.12, PAL.width - 0.3, 'rubber', -L / 2 + 0.05, top + 0.08, 0);
    // motorredutor dos roletes
    box(g, 0.18, 0.14, 0.16, 'motorGray', -0.35, deck + 0.07, -(half + 0.16));
  }

  /** Matrizes dos 8 roletes (no referencial do grupo pai/plataforma). */
  rollerMatrices() {
    const out = [];
    if (this.carousel.bare) return out;
    const d = 0.076, top = this.carousel.geom.rollerTopHeight;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    this.group.updateMatrix();
    for (let i = 0; i < 8; i++) {
      const x = -0.56 + i * 0.16;
      const m = new THREE.Matrix4().compose(V(x, top - d / 2, 0), q, V(d / 2, PAL.width + 0.06, d / 2));
      out.push(m.premultiply(this.group.matrix));
    }
    return out;
  }

  setPallet(pallet) {
    this.pallet = pallet;
    if (pallet) {
      this.anchor.add(pallet.group);
      pallet.group.position.set(0, 0, 0);
      pallet.group.rotation.set(0, 0, 0);
    }
    this.sensor.setDetected(!!pallet);
    ctx.bus.emit('position:changed', this.toJSON());
  }

  /** Remove o palete (mantém a transformação no mundo para a transferência). */
  releasePallet(worldParent) {
    const p = this.pallet;
    if (!p) return null;
    worldParent.attach(p.group);
    this.pallet = null;
    this.loading = false;
    this.sensor.setDetected(false);
    ctx.bus.emit('position:changed', this.toJSON());
    return p;
  }

  getInfo() {
    const st = this.state;
    const p = this.pallet;
    return {
      title: `POSIÇÃO ${this.id}`,
      status: PositionStateLabel[st],
      statusColor: PositionStateColor[st],
      rows: [
        ['CARROSSEL', this.carousel.name],
        ['PALETE', p ? p.id : '—'],
        ['PRODUTO', p?.sku ?? '—'],
        ['CARGA', p && p.capacity ? `${String(p.loadCount).padStart(2, '0')} / ${p.capacity} cx` : '—'],
        ['SENSOR', this.sensor.id],
      ],
    };
  }
}
