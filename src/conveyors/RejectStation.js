import * as THREE from 'three';
import { Pallet } from '../pallets/Pallet.js';
import { Interactable } from '../interaction/Interactable.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { tween, ease } from '../animation/Tween.js';
import { ctx } from '../systems/AppContext.js';
import { boxTraffic } from './BoxTraffic.js';

const PER_LAYER = 4;     // 2 × 2 por camada (caixas mistas cabem em células de 0,60 × 0,50 m)
const LAYERS = 2;
const CAPACITY = PER_LAYER * LAYERS;
const PICK_REACH = 3.0;  // m — alcance para pegar/colocar
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();

/**
 * ÁREA DE REJEITADOS — fim da esteira de rejeitos com 2 PALETES ao lado.
 *
 *   VR:      GRIP (squeeze) apontando para a esteira do nível inferior agarra a caixa (assim que ela chega
 *            aos roletes, em qualquer ponto do trecho); soltar o GRIP perto de um
 *            palete a coloca no próximo lugar (senão ela volta para a esteira). Gatilho: pega / coloca.
 *   Desktop: [E] na esteira do nível inferior pega a caixa (fica à frente da câmera); [E] no palete a coloca.
 *   Palete completo (8 caixas) é FECHADO e some; um palete vazio toma o lugar.
 * Sem ninguém operando, um operador automático paletiza as caixas paradas (a linha não trava).
 */
export class RejectStation {
  constructor({ parent, line, slots, top, id='REJ', minimumAutoBoxes=3, autoInterval=8, labels=true }) {
    this.id=id;this.minimumAutoBoxes=minimumAutoBoxes;this.autoInterval=autoInterval;this.labels=labels;
    this.capacity=CAPACITY;
    this.line = line;
    this.top = top;
    this.carry = {};          // fonte ('desktop' | 'left' | 'right') → Box
    this.closed = 0;
    this.autoTimer = 0;
    this.tasks = [];
    this.root = new THREE.Group();
    this.root.name = 'RejectStation';
    parent.add(this.root);

    // zona de pega: a esteira INTEIRA do nível inferior — a caixa fica pegável assim que toca os roletes
    const L = line.path.length;
    const mid = line.path.getPose(L / 2);
    const zone = new THREE.Group();
    zone.position.set(mid.x, top, mid.z);
    zone.rotation.y = -mid.theta;
    this.root.add(zone);
    this.pickZone = new Interactable({
      id: `${this.id}-PICK`, name: `${this.id} — PALETIZAÇÃO MANUAL`, kind: 'pick', parent: zone,
      size: [L + 0.2, 0.7, 0.9], offset: [0, 0.3, 0], panelOffset: [0, 1.3, 0], interactRange: PICK_REACH, showOutline: true,
      hint: 'pegar caixa',
      getInfo: () => ({
        title: 'PALETIZAÇÃO MANUAL',
        status: `${this.line.boxes.length} NA ESTEIRA`,
        statusColor: this.line.boxes.length ? '#ffb020' : '#33d17a',
        rows: [['PALETES FECHADOS', String(this.closed)]],
        footer: 'VR: grip para agarrar · Desktop: [E] pegar',
      }),
      onInteract: (src) => (this.carry[src] ? this.returnToLine(src) : this.pick(src)),
    });
    this.pickZone.onGrab = (src) => this.pick(src);
    this.pickZone.onRelease = (src) => this.drop(src);

    // 2 paletes ao lado da esteira
    this.pads = slots.map((s, i) => this.buildPad(s, i));
  }

  buildPad(s, i) {
    const g = new THREE.Group();
    g.position.set(s.x, 0, s.z);
    g.rotation.y=s.yaw??0;
    this.root.add(g);
    const plate = labelAtlas.plane(0.8, 0.14, `${this.id}Pallet${i}`, [`PALETIZAÇÃO MANUAL ${i + 1}`], { width: 640, height: 112, bg: '#1d3b2a', fg: '#ffffff', font: 'bold 50px Arial' });
    plate.visible=this.labels;
    plate.position.set(0, 0.06, 0.62);
    plate.rotation.x = -Math.PI / 2;
    g.add(plate);
    const pad = { i, g, pallet: null, boxes: [], closing: false };
    pad.interactable = new Interactable({
      id: `${this.id}-PAL-${i + 1}`, name: `${this.id} · PALETE ${i + 1}`, kind: 'pallet', parent: g,
      size: [1.25, 1.1, 1.05], offset: [0, 0.55, 0], panelOffset: [0, 1.6, 0], interactRange: PICK_REACH,
      hint: 'colocar caixa',
      getInfo: () => ({
        title: `PALETIZAÇÃO MANUAL · PALETE ${i + 1}`,
        status: pad.closing ? 'FECHANDO' : `${pad.boxes.length} / ${this.capacity}`,
        statusColor: pad.closing ? '#33d17a' : '#ffb020',
        rows: [['CAPACIDADE', `${this.capacity} caixas`]],
        footer: 'VR: solte a caixa sobre o palete · Desktop: [E] colocar',
      }),
      onInteract: (src) => (this.carry[src] ? this.place(src, pad) : false),
    });
    this.newPallet(pad);
    return pad;
  }

  newPallet(pad) {
    const p = new Pallet();
    pad.g.add(p.group);
    p.group.position.set(0, 0, 0);
    pad.pallet = p;
    pad.boxes = [];
    pad.closing = false;
  }

  /** Lugar n do palete (2 × 2 por camada; a camada de cima apoia na mais alta de baixo). */
  slot(pad, n, b) {
    const layer = Math.floor(n / PER_LAYER), k = n % PER_LAYER;
    let base = pad.pallet.height;
    if (layer > 0) for (const q of pad.boxes.slice(0, PER_LAYER)) base = Math.max(base, pad.pallet.height + q.size[2]);
    return new THREE.Vector3((k % 2 ? 0.3 : -0.3), base + b.size[2] / 2 + 0.002, (k < 2 ? -0.25 : 0.25));
  }

  hand(src) {
    return ctx.handObject?.(src) ?? null;
  }

  /**
   * Pega a caixa da esteira do nível inferior mais próxima da mão (ou da câmera) — qualquer uma que já
   * esteja sobre os roletes — e prende na mão / à frente da câmera.
   */
  pick(src) {
    if (this.carry[src]) return this.pickZone;
    const h = this.hand(src);
    if (!h || !this.line.boxes.length) return null;
    h.getWorldPosition(_w);
    let b = this.line.boxes[0], bd = Infinity;
    for (const q of this.line.boxes) {
      q.mesh.getWorldPosition(_v);
      const d = Math.hypot(_v.x - _w.x, _v.z - _w.z);
      if (d < bd) { bd = d; b = q; }
    }
    if(this.line.removeBox)this.line.removeBox(b);
    else this.line.boxes.splice(this.line.boxes.indexOf(b), 1);
    boxTraffic.remove(b);
    b.onConveyor = null;
    h.attach(b.mesh);
    const target = src === 'desktop' ? new THREE.Vector3(0, -0.32, -0.85) : new THREE.Vector3(0, -0.06, -0.2);
    const from = b.mesh.position.clone();
    this.run(tween(0.25, (k) => b.mesh.position.lerpVectors(from, target, k), ease.outCubic));
    this.carry[src] = b;
    return this.pickZone;
  }

  /** Solta (grip): no palete mais próximo da mão, se estiver perto; senão volta para a esteira. */
  drop(src) {
    const b = this.carry[src];
    if (!b) return;
    b.mesh.getWorldPosition(_v);
    let best = null, bd = Infinity;
    for (const pad of this.pads) {
      if (pad.closing) continue;
      pad.g.getWorldPosition(_w);
      const d = Math.hypot(_v.x - _w.x, _v.z - _w.z);
      if (d < bd) { bd = d; best = pad; }
    }
    if (best && bd < 1.4) this.place(src, best);
    else this.returnToLine(src);
  }

  place(src, pad) {
    const b = this.carry[src];
    if (!b || pad.closing || pad.boxes.length >= this.capacity) return false;
    delete this.carry[src];
    this.putOnPallet(b, pad, 0.35);
    return true;
  }

  putOnPallet(b, pad, time) {
    const n = pad.boxes.length;
    pad.boxes.push(b);
    pad.pallet.group.attach(b.mesh);
    b.mesh.scale.setScalar(1);   // caixa sempre no tamanho real, qualquer que seja a escala do palete
    const from = b.mesh.position.clone(), to = this.slot(pad, n, b);
    const r0 = b.mesh.rotation.y;
    const r1 = this.slotYaw?.(n,b) ?? 0;
    b.mesh.rotation.x = 0;
    b.mesh.rotation.z = 0;
    this.run(tween(time, (k) => {
      b.mesh.position.lerpVectors(from, to, k);
      if(this.slotYaw)b.mesh.position.y += Math.sin(Math.PI*k)*0.3;
      b.mesh.rotation.y = r0 + (r1-r0)*k;
    }, ease.inOutSine));
    if (pad.boxes.length >= this.capacity) this.run(this.close(pad));
  }

  returnToLine(src) {
    const b = this.carry[src];
    if (!b) return false;
    delete this.carry[src];
    if (this.line.canAccept(b)) this.line.accept(b);
    else {
      const pad = this.pads.find((p) => !p.closing && p.boxes.length < this.capacity);
      if (pad) this.putOnPallet(b, pad, 0.4);
      else b.dispose();
    }
    return true;
  }

  /** Palete completo: fecha (some, com as caixas) e um vazio entra no lugar. */
  *close(pad) {
    pad.closing = true;
    let t = 0;
    while (t < 1.2) t += yield;
    const g = pad.pallet.group;
    yield* tween(0.9, (k) => g.scale.setScalar(1 - k * 0.98), ease.inOutQuad);
    for (const b of pad.boxes) b.dispose();
    pad.pallet.dispose();
    this.closed += 1;
    ctx.state.log(`Paletização manual: palete ${pad.i + 1} fechado (${this.capacity} caixas)`);
    t = 0;
    while (t < 0.8) t += yield;
    this.newPallet(pad);
    // o palete novo só recebe caixas depois de crescer até o tamanho real (uma caixa presa a ele em escala
    // reduzida ganharia escala compensada e ficaria gigante quando ele terminasse de crescer)
    pad.closing = true;
    const ng = pad.pallet.group;
    yield* tween(0.5, (k) => ng.scale.setScalar(0.02 + k * 0.98), ease.outCubic);
    ng.scale.setScalar(1);
    pad.closing = false;
  }

  run(gen) {
    gen.next(0);
    this.tasks.push(gen);
  }

  update(dt, running) {
    this.tasks = this.tasks.filter((t) => !t.next(dt).done);
    // operador automático: só quando ninguém está carregando e a esteira já acumulou caixas
    if (!running || Object.keys(this.carry).length) { this.autoTimer = 0; return; }
    if (this.line.boxes.length < this.minimumAutoBoxes || !this.line.boxAtPick()) { this.autoTimer = 0; return; }
    this.autoTimer += dt;
    if (this.autoTimer < this.autoInterval) return;
    this.autoTimer = 0;
    const pad = this.pads.find((p) => !p.closing && p.boxes.length < this.capacity);
    if (!pad) return;
    const b = this.line.takeFront();
    if (b) this.putOnPallet(b, pad, 0.9);
  }
}
