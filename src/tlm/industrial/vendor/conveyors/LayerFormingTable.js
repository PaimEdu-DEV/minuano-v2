import * as THREE from 'three';
import { box, cyl, V } from '../scene/Prims.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { Box } from '../products/Box.js';
import { tween, ease, angleDelta } from '../animation/Tween.js';
import { PALLET_PATTERNS } from '../pallets/PalletPattern.js';

/**
 * PickGroup — camada inteira que a garra pega de uma só vez: { id, boxes: [Box…], job }.
 */
let groupSerial = 0;
export class PickGroup {
  constructor(job) {
    groupSerial += 1;
    this.id = `PG-${String(groupSerial).padStart(4, '0')}`;
    this.job = job;
    this.boxes = [];
  }
  get size() {
    return this.boxes.length;
  }
}

const TABLE_L = 1.5;    // mesa dimensionada para a maior camada (palete 1,20 × 1,00 + folgas)
const TABLE_W = 1.28;
const MAX_BOX_H = 0.34;
const _lc = new THREE.Vector3();

/**
 * MESA FORMADORA DE CAMADA (nível da linha aérea, sobre a estação de pega do carrossel).
 * Recebe as caixas JÁ ORIENTADAS pela esteira de organização e as posiciona conforme o PADRÃO
 * OFICIAL do produto (3+2, 3×2, 4+2, 4+3 — ver PalletPattern). A camada completa é pega inteira.
 *
 * "Job" de camada (gerado pela célula): { product, palletPattern, tableSlots, capacity, half, h, layerOnPallet }.
 * Referencial local: +X = sentido de chegada das caixas = eixo de 1,20 m do palete; Y = 0 no plano dos roletes.
 */
export class LayerFormingTable {
  /** scoop: célula com garra de cortina (pá) — a garra entra de lado rente ao tampo da mesa. */
  constructor({ id, name, parent, center, heading, top, feed, sensorId, supportY = null, scoop = false, bounds = null, legPoints = null }) {
    this.bounds = bounds;
    this.id = id;
    this.name = name;
    this.top = top;
    this.feed = feed;               // esteira de organização que alimenta a mesa
    this.slots = [];                // caixas já posicionadas
    this.movements = [];            // independent carton transfers; the layer waits for all of them
    this.time = 0;
    this.layerTimings = [];
    this.ready = false;
    this.layersFormed = 0;
    this.job = null;                // camada em formação
    this.res = { job: null, n: 0 }; // reserva de lugares (feita na mesa giratória)
    this.onTake = null;
    this.nextJob = null;            // fila de camadas da célula (ordem de formação)

    const th = THREE.MathUtils.degToRad(heading);
    this.root = new THREE.Group();
    this.root.name = `LayerTable:${id}`;
    this.root.position.set(center.x, top, center.z);
    this.root.rotation.y = -th;
    parent.add(this.root);
    this.heading = th;

    const L = bounds ? bounds.maxX-bounds.minX : TABLE_L, W = bounds ? bounds.maxZ-bounds.minZ : TABLE_W, h = MAX_BOX_H;
    this.size = { L, W };
    const r = this.root;
    // BoxPrint (bounds): mesa GIRADA — caixas entram pelo norte (−Z local) e rolam até o batente preto no FUNDO (+Z);
    // o lado leste (+X) fica livre para a garra de cortina entrar de lado; sem empurrador/guia branca
    const turned = !!bounds;
    if (turned) {
      for (const s of [-1, 1]) box(r, 0.05, 0.14, W, 'stainless', s * (L / 2 + 0.03), -0.08, 0);
      for (let i = 0; i < Math.floor(W / 0.09); i++) {
        cyl(r, 0.025, L, 'stainless', 0, -0.026, -W / 2 + 0.05 + i * 0.09, { rz: Math.PI / 2, segments: 8, cast: false });
      }
    } else {
      for (const s of [-1, 1]) {
        box(r, L, 0.14, 0.05, 'stainless', 0, -0.08, s * (W / 2 + 0.03));
        // guias laterais e postes acima do tampo (na mesa da garra de cortina ficam rentes: a pá passa por cima)
        if (!scoop) {
          box(r, L, 0.05, 0.012, 'labelWhite', 0, 0.13, s * (W / 2 - 0.01));      // guia lateral
          for (const x of [-L / 2 + 0.1, L / 2 - 0.1]) box(r, 0.03, 0.12, 0.03, 'stainless', x, 0.07, s * (W / 2 + 0.03));
        }
      }
      for (let i = 0; i < Math.floor(L / 0.09); i++) {
        cyl(r, 0.025, W, 'stainless', -L / 2 + 0.05 + i * 0.09, -0.026, 0, { rx: Math.PI / 2, segments: 8, cast: false });
      }
      // batente (recolhe para baixo do tampo enquanto a garra de cortina entra)
      this.stop = new THREE.Group();
      this.stop.userData.dynamic = true;
      r.add(this.stop);
      box(this.stop, 0.03, 0.3, W, 'stainless', L / 2 + 0.02, 0.08, 0);
      box(this.stop, 0.02, 0.22, W - 0.1, 'rubber', L / 2 - 0.005, 0.08, 0);
      this.stopDown = false;
      // empurrador (barra baixa sobre a mesa — sem pórtico por cima)
      this.pusher = new THREE.Group();
      this.pusher.userData.dynamic = true;
      r.add(this.pusher);
      box(this.pusher, 0.04, 0.12, W - 0.08, 'steelPainted', 0, 0.12, 0);
      this.pusher.position.x = -L / 2 + 0.2;
    }
    this.stop = this.stop ?? new THREE.Group();
    if (turned) {
      this.stop.userData.dynamic = true;
      r.add(this.stop);
      box(this.stop, L, 0.3, 0.03, 'stainless', 0, 0.08, W / 2 + 0.02);
      box(this.stop, L - 0.1, 0.22, 0.02, 'rubber', 0, 0.08, W / 2 - 0.005);
      this.stopDown = false;
      this.pusher = new THREE.Group();   // sem barra (só mantém a API)
      this.pusher.userData.dynamic = true;
      r.add(this.pusher);
    }
    // pés até o apoio (ponte do mezanino)
    if (supportY !== null && legPoints) {
      // pés em pontos escolhidos (ex.: fora do anel do carrossel) + vigas em balanço até eles, logo abaixo do tampo
      const hLeg = top - supportY - 0.15, yb = -0.15 - 0.04;
      for (const [px, pz] of legPoints) {
        box(r, 0.08, hLeg, 0.08, 'steelPainted', px, (supportY - top - 0.15) / 2, pz);
        const cx = Math.max(-L / 2 + 0.1, Math.min(L / 2 - 0.1, px)), cz = Math.max(-(W / 2 + 0.03), Math.min(W / 2 + 0.03, pz));
        const len = Math.hypot(px - cx, pz - cz);
        if (len > 0.02) { const b = box(r, len + 0.08, 0.08, 0.08, 'steelPainted', (px + cx) / 2, yb, (pz + cz) / 2); b.rotation.y = -Math.atan2(pz - cz, px - cx); }
      }
      // longarinas sob o tampo e travessa entre os pés (quadro rígido)
      for (const sz of [-1, 1]) box(r, L - 0.1, 0.08, 0.06, 'steelPainted', 0, yb, sz * (W / 2 + 0.03));
      for (let i = 0; i < legPoints.length; i++) for (let j = i + 1; j < legPoints.length; j++) {
        const [ax, az] = legPoints[i], [bx, bz] = legPoints[j], len = Math.hypot(bx - ax, bz - az)
        if (len < 1.6) { const b = box(r, len, 0.06, 0.06, 'steelPainted', (ax + bx) / 2, supportY - top + 0.3, (az + bz) / 2); b.rotation.y = -Math.atan2(bz - az, bx - ax); }
      }
    } else if (supportY !== null) {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        box(r, 0.07, top - supportY - 0.15, 0.07, 'steelPainted', sx * (L / 2 - 0.1), (supportY - top - 0.15) / 2, sz * (W / 2 + 0.03));
      }
    }
    mergeStatic(r, { name: id });

    // sensor de camada completa
    this.sensor = new IndustrialSensor({
      id: sensorId, type: 'photoelectric', parent: r, description: 'Camada completa na mesa de formação',
      position: V(L / 2 - 0.25, h * 0.6, W / 2 + 0.08), yaw: Math.PI / 2, beamLength: W + 0.16,
    });

    this.interactable = new Interactable({
      id, name, kind: 'table', parent: r, size: [L, 0.5, W], offset: [0, 0.1, 0], panelOffset: [0, 1.4, 0],
      getInfo: () => {
        const j = this.job ?? this.res.job;
        const p = j ? PALLET_PATTERNS[j.product.pattern] : null;
        return {
          title: name,
          status: this.ready ? 'CAMADA PRONTA' : j ? `FORMANDO ${this.slots.length}/${j.capacity}` : 'AGUARDANDO CAIXAS',
          statusColor: this.ready ? '#33d17a' : '#ffb020',
          rows: [
            ['PRODUTO', j ? `${j.product.code} · ${j.product.label}` : '—'],
            ['PADRÃO', p ? `${p.name} (${p.card})` : '—'],
            ['CAIXAS / CAMADA', j ? String(j.capacity) : '—'],
            ['CAMADA NO PALETE', j ? `${j.layerOnPallet + 1} / ${j.product.layers}` : '—'],
            ['APROVEITAMENTO', p ? `${j.palletPattern.efficiency.toFixed(1)} % (quadro ${p.officialEfficiency} %)` : '—'],
            ['CAMADAS FORMADAS', String(this.layersFormed)],
          ],
        };
      },
    });
  }

  /**
   * Reserva o lugar da caixa no padrão POR ORDEM DE CHEGADA (chamado quando ela entra na esteira de
   * organização). Caixas do mesmo produto são intercambiáveis: a caixa recebe a camada e o lugar
   * seguintes; ao completar a camada, passa-se à próxima camada da fila da célula (`nextJob`).
   */
  reserve(b) {
    if (!this.res.job || this.res.n >= this.res.job.capacity) {
      const next = this.nextJob?.();
      if (!next) return;
      this.res = { job: next, n: 0 };
    }
    b.job = this.res.job;
    b.slotIndex = this.res.n++;
    // giro que a MESA GIRATÓRIA aplica (orientação do lugar no padrão − orientação atual da caixa);
    // As etiquetas distinguem as faces: preservar 180°, pelo menor caminho em 360°.
    const want = this.root.rotation.y + (b.job.tableSlots[b.slotIndex]?.yaw ?? 0);
    b.targetYaw = angleDelta(b.yaw ?? 0, want);
  }

  /** Posição/orientação local (mesa) do lugar i da camada. */
  slotLocal(i, job = this.job) {
    const s = job.tableSlots[i];
    return { position: new THREE.Vector3(s.x, job.h / 2 + 0.002, s.z), yaw: s.yaw };
  }

  /** TCP para a garra (topo da camada, no centro da mesa) e guinada da ferramenta. */
  pickPose() {
    this.root.updateWorldMatrix(true, false);
    const center = new THREE.Vector3(0, (this.job?.h ?? 0.3) + 0.004, 0).applyMatrix4(this.root.matrixWorld);
    return { center, yaw: this.root.rotation.y };
  }

  /** Entrega a camada pronta (as caixas passam a ser da garra). */
  takeLayer() {
    const g = new PickGroup(this.job);
    g.boxes = this.slots.splice(0);
    this.ready = false;
    this.job = null;
    this.sensor.setDetected(false);
    return g;
  }

  /** Recolhe (true) ou levanta (false) o batente — animado no update. */
  lowerStop(down) {
    this.stopDown = down;
  }

  /** Centro real da camada formada (as caixas encostam no batente, não no centro da mesa). */
  layerCenter(out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    for (const b of this.slots) out.add(b.mesh.getWorldPosition(_lc));
    return this.slots.length ? out.divideScalar(this.slots.length) : this.root.getWorldPosition(out);
  }

  get moving() { return this.movements.length ? this.movements : null; }

  entryClear(b) {
    if(!this.bounds)return !this.moving;
    b.mesh.updateWorldMatrix(true,false);
    const entry=this.root.worldToLocal(b.mesh.getWorldPosition(new THREE.Vector3()));
    // The preceding carton must clear one carton length before the next transfer starts.
    return this.movements.every(m=>m.box.mesh.position.distanceTo(entry)>=b.size[0]);
  }

  update(dt, running) {
    const sy = this.stopDown ? -0.32 : 0;
    if (this.stop.position.y !== sy) this.stop.position.y += Math.sign(sy - this.stop.position.y) * Math.min(Math.abs(sy - this.stop.position.y), dt * 1.2);
    if (!running) return;
    this.time+=dt;
    this.movements=this.movements.filter(m=>!m.task.next(dt).done);
    // hold: a garra de cortina ainda está sobre a mesa — a próxima caixa espera na saída do mosaico
    if (this.ready || this.hold || !this.feed) return;
    const b = this.feed.boxAtPick();
    if (!b || !this.entryClear(b)) return;
    if (!this.job) { this.job = b.job; this.currentTiming={first:this.time,entries:[],job:b.job.id}; }
    // caixa da próxima camada chegou antes (ultrapassou na junção): troca de camada com a que ficou atrás;
    // sem quem troque, aguarda a camada atual sair
    if (b.job !== this.job && !this.claimJob?.(b, this.job)) return;
    this.feed.takeFront();
    this.onTake?.(b);
    const task=this.transfer(b,b.slotIndex??(this.slots.length+this.movements.length));
    this.currentTiming?.entries.push(this.time);
    task.next(0);this.movements.push({box:b,task});
  }

  /** Estado inicial: n caixas já posicionadas para a camada `job`. */
  prefill(n, job) {
    this.job = job;
    for (let i = 0; i < n && this.slots.length < job.capacity; i++) {
      const b = new Box(job.product.sku);
      b.job = job;
      this.root.add(b.mesh);
      const s = this.slotLocal(this.slots.length);
      b.mesh.position.copy(s.position);
      b.mesh.rotation.y = s.yaw;
      this.slots.push(b);
    }
    this.res = { job, n: this.slots.length };
    if (this.slots.length >= job.capacity) {
      this.ready = true;
      this.sensor.setDetected(true);
    }
  }

  /** Transferência da caixa do fim da esteira até o seu lugar no padrão (empurrador + roletes). */
  *transfer(b, index) {
    this.root.attach(b.mesh);
    const from = b.mesh.position.clone();
    const slot = this.slotLocal(index);
    // a caixa pode chegar ainda inclinada pela rampa da esteira: o giro é feito por QUATERNION até a pose
    // NIVELADA do lugar (só guinada), para ela assentar reta na mesa (sem resquício de inclinação)
    const q0 = b.mesh.quaternion.clone();
    // Slerp segue o menor arco, sem descartar a face etiquetada nem dar voltas extras.
    const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, slot.yaw, 0, 'YXZ'));
    const L = this.size.L;
    if (this.bounds) {
      // One continuous bend: align laterally and turn while advancing, then settle into the slot.
      // Early alignment keeps the swept footprint out of the already-filled adjacent columns.
      yield* tween(.9,t=>{
        // First clear the roller junction with the full incoming footprint, then turn/lane-align.
        // Longitudinal motion remains continuous throughout; there is no stationary rotation phase.
        const u=THREE.MathUtils.clamp((t*.9-.12)/.15,0,1),align=u*u*(3-2*u);
        const h=t*t*(3-2*t),tangent=t*(1-t)*(1-t);
        b.mesh.position.set(from.x+(slot.position.x-from.x)*align,slot.position.y,
          from.z+(slot.position.z-from.z)*h+1.4*.9*tangent);
        b.mesh.quaternion.slerpQuaternions(q0,q1,align);
      },ease.linear);
    } else yield* tween(0.75, (k) => {
      b.mesh.position.lerpVectors(from, slot.position, k);
      b.mesh.quaternion.slerpQuaternions(q0, q1, k);
      this.pusher.position.x = -L / 2 + 0.2 + (slot.position.x - from.x) * k * 0.6;
    }, ease.inOutSine);
    this.pusher.position.x = -L / 2 + 0.2;
    this.slots.push(b);
    if (this.slots.length >= this.job.capacity) {
      this.ready = true;
      this.layersFormed += 1;
      this.sensor.setDetected(true);
      if(this.currentTiming){this.layerTimings.push({...this.currentTiming,ready:this.time});this.currentTiming=null;}
    }
  }
}
