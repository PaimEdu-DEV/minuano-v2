import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, V } from '../scene/Prims.js';
import { ConveyorPath } from './ConveyorPath.js';
import { RollerConveyor, BeltConveyor, InclineBelt, pathPoint } from './ConveyorSections.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { Box } from '../products/Box.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { boxTraffic } from './BoxTraffic.js';
import { simRandom } from '../systems/SimSync.js';

const CC = industrialConfig.conveyor;
const _pose = { x: 0, z: 0, theta: 0 };
const _at = { x: 0, y: 0, z: 0 };
const _k = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qy = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * Linha de transporte de caixas (rede de trechos: correia / roletes / curvas), com acumulação
 * sem contato, sensores e parada na estação de pega.
 *
 * Opções do `def` (além de id/start/startHeading/sections):
 *   topHeight   altura do plano de transporte (padrão: transportador de piso)
 *   speed       m/s
 *   elevated    true → linha suspensa (sem colisor no piso; pernas apoiadas em `legBaseAt`)
 *   legBaseAt   (x,z) → altura de apoio das pernas (piso do mezanino ou 0)
 *   spawn       true → a linha gera caixas na entrada (passagem pela parede)
 *   sensors     [{ id, s, description }] (s < 0 = distância a partir do fim)
 *
 * `output(box)` (opcional) → outra Conveyor: a caixa segue até o FIM e é transferida
 * (desviador / continuação), sem saltos.
 *
 * ZONA: cada transportador é uma zona com estado derivado da situação real das caixas (não de tempo):
 *   LIVRE · TRANSPORTANDO · AGUARDANDO (a próxima zona ainda não aceita) · ACUMULANDO (fila na zona
 *   própria de espera: ponto de espera/batente) · BLOQUEADO (caixa impedida por outra caixa/junção).
 * Junções com ponto de espera (holdBack): a caixa só passa do ponto de espera depois de RESERVAR a
 * entrada da zona seguinte (`reserveEntry`) — ninguém mais entra ali até ela chegar (stopper eletrônico).
 * Se esperar demais por uma brecha num fluxo contínuo, ela PEDE PRIORIDADE (`entryClaim`): as caixas que
 * ainda não se comprometeram com a junção param antes dela, abre-se a brecha e ela entra (revezamento justo).
 */
export const ZoneState = {
  FREE: 'LIVRE',
  MOVING: 'TRANSPORTANDO',
  WAITING: 'AGUARDANDO',
  ACCUMULATING: 'ACUMULANDO',
  BLOCKED: 'BLOQUEADO',
};

export class Conveyor {
  constructor({ def, parent, cellName = '', skuProvider = null, sensorIds = null }) {
    this.id = def.id;
    this.def = def;
    this.cellName = cellName;
    this.root = new THREE.Group();
    this.root.name = `Conveyor:${def.id}`;
    parent.add(this.root);
    this.path = new ConveyorPath(def.start, def.startHeading, def.sections);
    this.top = def.topHeight ?? CC.topHeight;
    this.width = def.width ?? CC.width;
    // esteira INCLINADA: o plano de transporte vai de `top` (início) até `incline.to` (fim)
    this.incline = def.incline ?? null;
    this.speed = def.speed ?? CC.speed;
    this.running = false;
    this.boxes = [];         // ordenadas da frente (maior s) para trás
    this.skuProvider = skuProvider;
    this.spawns = def.spawn ?? !!skuProvider;
    this.spawnInterval = def.spawnInterval ?? CC.spawnInterval;
    this.maxBoxes = def.maxBoxes ?? 7;
    this.spawnTimer = 1.0;
    this.boxesIn = 0;
    this.boxesOut = 0;
    this.output = null;
    this.zoneState = ZoneState.FREE;
    this.stillFor = 0;        // s sem nenhuma caixa avançar (com caixas na zona)
    this.entryHold = null;    // caixa que reservou a entrada desta zona
    this.entryClaim = null;   // caixa que pediu prioridade na entrada (aguardando brecha)
    this.endStop = this.path.length - 0.03;

    this.rollerMat = materials.rollerMaterial();
    this.beltMat = materials.beltMaterial();
    const rubber = materials.get('rubber');
    const opts = { top: this.top, width: this.width, legBaseAt: def.legBaseAt, hangTo: def.hangTo, noSupports: def.noSupports, noGuides: def.noGuides, guideGaps: def.guideGaps };

    const rollerMatrices = [];
    for (const seg of this.incline || def.customGeometry ? [] : this.path.segments) {
      // 'gap': trecho sem estrutura — ponta de uma junção em T que fica sobre o caminho da linha cruzada
      if (seg.type === 'gap') continue;
      if (seg.type === 'belt') new BeltConveyor(this.path, seg, this.root, opts).build(this.beltMat, rubber);
      else rollerMatrices.push(...new RollerConveyor(this.path, seg, this.root, opts).build({ zones: !!seg.accumulation || seg.type === 'roller' }));
    }
    if (this.incline) new InclineBelt(this).build(this.beltMat, rubber);
    if (def.endStop !== false) this.buildEndStop();
    if (this.spawns && def.wallPass !== false) this.buildWallPassThrough();

    // sensores (fotoelétricos retrorreflexivos sobre a linha)
    const L = this.path.length;
    const defs = def.sensors ?? (sensorIds ? [
      { id: sensorIds.entry, s: 0.7, description: 'Entrada de caixas na célula' },
      { id: sensorIds.accumulation, s: -1.4, description: 'Acumulação antes da estação de pega' },
      { id: sensorIds.pick, s: -0.22, description: 'Caixa na posição de pega do robô' },
    ] : []);
    this.sensors = defs.map((d) => {
      const s = d.s < 0 ? L + d.s : d.s;
      const p = pathPoint(this.path, s, this.width / 2 + 0.07, this.topAt(s) + 0.09);
      const th = this.path.getPose(s).theta;
      const sensor = new IndustrialSensor({
        id: d.id, type: 'photoelectric', parent: this.root, description: d.description,
        position: p, yaw: Math.PI / 2 - th, beamLength: this.width + 0.14, mount: { drop: 0.098, reach: 0.045 },
      });
      return { ...d, s, sensor };
    });

    mergeStatic(this.root, { name: def.id });

    // rolos instanciados (fundidos depois pelo Batcher em 1 draw call para todas as linhas)
    if (rollerMatrices.length) {
      const geo = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
      this.rollers = new THREE.InstancedMesh(geo, this.rollerMat, rollerMatrices.length);
      rollerMatrices.forEach((m, i) => this.rollers.setMatrixAt(i, m));
      this.rollers.castShadow = false;
      this.rollers.receiveShadow = true;
      this.rollers.computeBoundingSphere();
      this.root.add(this.rollers);
    }

    if (!def.elevated) this.registerColliders();

    // interação: painel de informações do transportador
    const sMid = Math.max(0.5, L - Math.min(2.6, L / 2));
    const mid = pathPoint(this.path, sMid, 0, this.topAt(sMid));
    const th = this.path.getPose(sMid).theta;
    const anchor = new THREE.Group();
    anchor.position.copy(mid);
    anchor.rotation.y = -th;
    this.root.add(anchor);
    this.interactable = new Interactable({
      id: def.id, name: def.name ?? `TRANSPORTADOR ${def.id}`, kind: 'conveyor', parent: anchor,
      size: [Math.min(4.6, L), 0.5, this.width + 0.1], offset: [0, 0.05, 0], panelOffset: [0, 0.9, 0],
      getInfo: () => this.getInfo(),
    });

    this.boxGroup = new THREE.Group();
    this.boxGroup.name = `${def.id}:boxes`;
    parent.add(this.boxGroup);
  }

  buildEndStop() {
    const L = this.path.length;
    const p = pathPoint(this.path, L + 0.02, 0, this.topAt(L) + 0.09);
    const th = this.path.getPose(L).theta;
    box(this.root, 0.02, 0.14, this.width - 0.06, 'stainless', p.x, p.y, p.z, { ry: -th });
    box(this.root, 0.015, 0.1, this.width - 0.1, 'rubber', p.x - Math.cos(th) * 0.017, p.y, p.z - Math.sin(th) * 0.017, { ry: -th });
  }

  /** Abertura na parede por onde as caixas entram (orientada pelo sentido inicial da linha). */
  buildWallPassThrough() {
    const s = this.def.start;
    const th = this.path.getPose(0).theta;
    const g = new THREE.Group();
    g.position.set(s.x - Math.cos(th) * 0.12, this.top, s.z - Math.sin(th) * 0.12);
    g.rotation.y = -th + Math.PI / 2; // face da abertura voltada para dentro do galpão
    this.root.add(g);
    box(g, 1.0, 0.08, 0.06, 'steelDark', 0, 0.82, 0);
    box(g, 0.08, 0.86, 0.06, 'steelDark', -0.46, 0.4, 0);
    box(g, 0.08, 0.86, 0.06, 'steelDark', 0.46, 0.4, 0);
    const hole = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.8), new THREE.MeshBasicMaterial({ color: 0x050505 }));
    hole.position.set(0, 0.4, -0.02);
    g.add(hole);
    // cortina de lamelas de PVC
    for (let i = 0; i < 6; i++) box(g, 0.13, 0.62, 0.004, 'glass', -0.35 + i * 0.14, 0.45, 0.05, { cast: false });
  }

  registerColliders() {
    const step = 0.5, CLEAR = 2.35;   // esteira inclinada: onde o topo passa de 2,35 m dá para andar por baixo
    for (let s = 0; s < this.path.length; s += step) {
      if (this.incline && this.topAt(Math.min(this.path.length, s + step)) > CLEAR) continue;
      const a = this.path.getPose(s), b = this.path.getPose(Math.min(this.path.length, s + step));
      const hw = this.width / 2 + 0.12;
      // folga larga só nas laterais; nas pontas, 12 cm (antes passava ~0,7 m da ponta e fechava passagens)
      const L = Math.hypot(b.x - a.x, b.z - a.z) || 1, ux = Math.abs(b.x - a.x) / L, uz = Math.abs(b.z - a.z) / L;
      const px = ux * 0.12 + uz * hw, pz = uz * 0.12 + ux * hw;
      colliders.addRect(Math.min(a.x, b.x) - px, Math.min(a.z, b.z) - pz, Math.max(a.x, b.x) + px, Math.max(a.z, b.z) + pz, { tag: this.id });
    }
    if (!this.incline) return;
    // trecho alto: só os pés (e a travessa baixa entre eles) bloqueiam — mesmas posições do InclineBelt
    const L = this.path.length, n = Math.max(2, Math.round(L / 1.6));
    for (let k = this.def.noStartLeg ? 1 : 0; k <= n; k++) {
      const s = 0.12 + ((L - 0.24) * k) / n;
      if (this.topAt(s) <= CLEAR) continue;
      const pl = pathPoint(this.path, s, this.width / 2 + 0.02, 0), pr = pathPoint(this.path, s, -(this.width / 2 + 0.02), 0);
      colliders.addRect(Math.min(pl.x, pr.x) - 0.12, Math.min(pl.z, pr.z) - 0.12, Math.max(pl.x, pr.x) + 0.12, Math.max(pl.z, pr.z) + 0.12, { tag: this.id });
    }
  }

  get frontBox() {
    return this.boxes[0] ?? null;
  }

  /** Caixa parada no batente da estação de pega (sensor de pega ativo). */
  boxAtPick() {
    const b = this.frontBox;
    return b && b.s >= this.endStop - this.extent(b, b.s) / 2 - 0.004 ? b : null;
  }

  /** Orientação da caixa no mundo (rotação em Y): a sua própria — NÃO acompanha as curvas. */
  psi(b) {
    return (b.yaw ?? 0) + (b.extraYaw ?? 0);
  }

  /** Comprimento ocupado pela caixa no sentido do transporte na posição s (dimensões reais). */
  extent(b, s) {
    const yaw = this.psi(b), cache = b._conveyorExtent ??= {};
    if (cache.line === this && cache.s === s && cache.yaw === yaw && cache.length === b.size[0] && cache.width === b.size[1]) return cache.value;
    const th = this.path.getPose(Math.max(0, Math.min(this.path.length, s)), _pose).theta;
    const a = th + yaw;
    cache.line = this; cache.s = s; cache.yaw = yaw; cache.length = b.size[0]; cache.width = b.size[1];
    return (cache.value = Math.abs(Math.cos(a)) * b.size[0] + Math.abs(Math.sin(a)) * b.size[1]);
  }

  /** Caixa da frente no ponto de espera (antes da junção) — ver def.holdBack; `margin` = chegando (m). */
  atHold(b, margin = 0.005) {
    return b.s >= this.path.length - (this.def.holdBack ?? 0) - this.extent(b, b.s) / 2 - margin;
  }

  /** Remove a caixa da linha (robô / mesa de camada assume a posse). */
  takeFront() {
    const b = this.boxes.shift();
    if (b) {
      boxTraffic.remove(b);
      b.onConveyor = null;
      this.boxesOut += 1;
    }
    return b;
  }

  /**
   * Há espaço na entrada? Aceita um comprimento (m) ou a própria caixa — com a caixa, considera a
   * pegada real no sentido desta linha e verifica se o início da linha está livre de qualquer caixa.
   */
  canAccept(arg) {
    const last = this.boxes[this.boxes.length - 1];
    if (typeof arg === 'number') return !last || last.s - this.extent(last, last.s) / 2 >= arg / 2 + CC.boxGap;
    if (this.entryHold && this.entryHold !== arg) return false;   // entrada reservada por outra caixa
    const len = this.extent(arg, 0);
    if (last && last.s - this.extent(last, last.s) / 2 < len / 2 + CC.boxGap) return false;
    this.poseAt(arg, 0, _at);
    return !boxTraffic.blocked(arg, _at.x, _at.y, _at.z, this.psi(arg));
  }

  /** Recebe uma caixa vinda de outra linha (centro da caixa no início desta linha). */
  /**
   * Recuperação segura de travamento: recua a caixa `d` m pela própria linha (reversão curta do
   * transportador) se houver espaço atrás e nada for invadido; ela então cede a passagem por `hold` s.
   */
  backOff(b, d = 0.06, hold = 1.5) {
    const i = this.boxes.indexOf(b);
    if (i < 0) return false;
    const s = b.s - d;
    if (s < 0) return false;
    const q = this.boxes[i + 1];
    if (q && q.s + this.extent(q, q.s) / 2 + CC.boxGap > s - this.extent(b, s) / 2) return false;
    this.poseAt(b, s, _at);
    if (boxTraffic.blocked(b, _at.x, _at.y, _at.z, this.psi(b))) return false;
    b.s = s;
    b.yieldT = hold;
    this.poseBox(b);
    return true;
  }

  /**
   * Entrada livre para gerar a próxima caixa (pelo espaço real): a caixa anterior já saiu da parede e
   * abriu a folga mínima de desvio (`def.spawnGap`, para os desviadores pneumáticos atuarem).
   */
  spawnClear() {
    const last = this.boxes[this.boxes.length - 1];
    return !last || last.s - this.extent(last, last.s) / 2 >= (this.def.spawnGap ?? 0.3) + 0.05;
  }

  /** Reserva a entrada para a caixa `b` (junção controlada). */
  reserveEntry(b) {
    if (this.entryHold && this.entryHold !== b) return false;
    this.entryHold = b;
    if (this.entryClaim === b) this.entryClaim = null;
    return true;
  }

  accept(b) {
    if (this.entryHold === b) this.entryHold = null;
    if (this.entryClaim === b) this.entryClaim = null;
    if (b.yaw === undefined) b.yaw = -this.path.getPose(0, _pose).theta;
    b.s = 0;
    b.onConveyor = this;
    this.boxes.push(b);
    this.boxGroup.add(b.mesh);
    this.boxesIn += 1;
    this.def.onAccept?.(b);
    this.poseBox(b);
  }

  /** Posição do centro da caixa em s (mundo; permite s < 0 dentro da parede). */
  poseAt(b, s, out) {
    const p = this.path.getPose(Math.max(0, s), _pose);
    if (s < 0) {
      p.x += Math.cos(p.theta) * s;
      p.z += Math.sin(p.theta) * s;
    }
    // deslocamento lateral (deslocador do organizador em mosaico) ao longo da normal da linha
    const lat = b.lateral ?? 0;
    const y = this.topAt(s), h = b.size[2];
    if (this.incline) {
      // apoiada na correia inclinada: centro sobre a normal do plano
      const a = this.slope;
      out.x = p.x - Math.sin(p.theta) * lat - Math.cos(p.theta) * Math.sin(a) * h / 2;
      out.y = y + Math.cos(a) * h / 2 + 0.002;
      out.z = p.z + Math.cos(p.theta) * lat - Math.sin(p.theta) * Math.sin(a) * h / 2;
    } else {
      out.x = p.x - Math.sin(p.theta) * lat;
      out.y = y + h / 2 + 0.002;
      out.z = p.z + Math.cos(p.theta) * lat;
    }
    out.theta = p.theta;
    return out;
  }

  /**
   * Coloca a caixa em s. A caixa MANTÉM a sua orientação (b.yaw) em retas, curvas e transferências —
   * muda de direção só por deslocamento. Na esteira inclinada ela apenas inclina junto com a correia.
   */
  /** at: pose já calculada para b.s (evita recalcular no avanço normal). */
  poseBox(b, at = null) {
    const o = at ?? this.poseAt(b, b.s, _at);
    b.mesh.position.set(o.x, o.y, o.z);
    const psi = this.psi(b);
    if (this.incline) {
      // nas emendas com a esteira plana a caixa não tomba de uma vez: vira enquanto passa pela junta (meia caixa)
      const half = Math.max(0.12, this.extent(b, b.s) / 2), L = this.path.length;
      const f = THREE.MathUtils.smoothstep(Math.min(this.blendIn === false ? half : b.s, this.blendOut === false ? half : L - b.s), 0, half);
      _k.set(Math.sin(o.theta), 0, -Math.cos(o.theta));
      _qa.setFromAxisAngle(_k, -this.slope * f);
      _qy.setFromAxisAngle(_up, psi);
      b.mesh.quaternion.copy(_qa).multiply(_qy);
    } else {
      b.mesh.rotation.set(0, psi, 0, 'XYZ');
    }
    boxTraffic.set(b, o.x, o.y, o.z, psi);
  }

  /** Altura do plano de transporte na posição s (constante, ou variando linearmente na esteira inclinada). */
  topAt(s) {
    if (!this.incline) return this.top;
    return this.top + (this.incline.to - this.top) * THREE.MathUtils.clamp(s / this.path.length, 0, 1);
  }

  /** Ângulo da esteira inclinada (positivo = subindo no sentido do transporte). */
  get slope() {
    return this.incline ? Math.atan2(this.incline.to - this.top, this.path.length) : 0;
  }

  spawn() {
    const b = new Box(this.skuProvider());
    b.yaw = -this.path.getPose(0, _pose).theta;   // orientação de entrada (comprimento no sentido do fluxo)
    b.s = -this.extent(b, 0) / 2 - 0.05;
    b.onConveyor = this;
    this.boxes.push(b);
    this.boxGroup.add(b.mesh);
    this.poseBox(b);
    this.boxesIn += 1;
    this.def.onSpawn?.(b);
    return b;
  }

  /** Pré-carrega a linha com caixas acumuladas (estado inicial). */
  prefill(count, spacing = 0.25, sku = null, yaw = null) {
    let s = this.output ? this.path.length - (this.def.holdBack ?? 0) - 0.05 : this.endStop;
    for (let i = 0; i < count && s > 0.4; i++) {
      const b = new Box(sku ?? this.skuProvider());
      b.yaw = yaw ?? -this.path.getPose(Math.max(0, s), _pose).theta;
      const e = this.extent(b, s);
      s -= e / 2;
      b.s = s;
      s -= e / 2 + CC.boxGap + spacing;
      b.onConveyor = this;
      this.boxes.push(b);
      this.boxGroup.add(b.mesh);
      this.poseBox(b);
    }
  }

  update(dt, running) {
    this.running = running;
    const v = running ? this.speed : 0;
    let moved = false, blocked = false, waiting = false;
    if (running) {
      if (this.spawns) {
        // entrada com intervalo, se houver espaço e a linha não estiver saturada
        this.spawnTimer -= dt;
        if (this.spawnTimer <= 0 && this.boxes.length < this.maxBoxes && this.spawnClear() && (this.def.canSpawn?.() ?? true)) {
          this.spawn();
          this.spawnTimer = this.spawnInterval * (0.85 + simRandom() * 0.3);
        }
      }
      // movimento com acumulação; com `output` a caixa da frente avança até o fim e é transferida
      // duas pistas (esteira larga): cada caixa só acumula atrás da caixa da mesma pista
      if (this.lanes) this.boxes.sort((x, y) => y.s - x.s);
      for (let i = 0; i < this.boxes.length; i++) {
        const b = this.boxes[i];
        const e = this.extent(b, b.s);
        let limit;
        let ahead = i > 0 ? this.boxes[i - 1] : null;
        if (ahead && this.lanes) { ahead = null; for (let j = i - 1; j >= 0; j--) { const o = this.boxes[j]; if (Math.abs((o.lateral ?? 0) - (b.lateral ?? 0)) < 0.3) { ahead = o; break; } } }
        if (ahead) {
          const q = ahead;
          const gap = this.def.boxGapAt?.(b, q) ?? CC.boxGap;
          limit = q.s - this.extent(q, q.s) / 2 - gap - e / 2;
          // seguindo uma caixa liberada, a de trás (ainda não liberada) também para no ponto de espera:
          // não avança por cima do batente de liberação
          if (this.def.holdBack && this.output && !this.output(b)) limit = Math.min(limit, this.path.length - this.def.holdBack - e / 2);
        } else if (this.output) {
          limit = this.path.length;
          // junção à frente reservada por outra caixa (que vem de lado): para ANTES da junção, sem ocupar
          // o lugar por onde ela vai passar (`peekOutput` = saída sem efeitos colaterais)
          const nz = this.peekOutput?.(b);
          if (nz) {
            const stop = this.path.length - e / 2 - this.width / 2 - CC.boxGap;
            // reservada: ninguém avança; com pedido de prioridade: só quem ainda não se comprometeu para
            // (a caixa que já entrou na faixa da junção termina a travessia — nunca fica presa nela)
            if ((nz.entryHold && nz.entryHold !== b) || (nz.entryClaim && nz.entryClaim !== b && b.s <= stop + 1e-3)) {
              limit = stop;
              waiting = true;
            }
          }
          const hb = this.def.holdBack;
          if (hb) {
            // ponto de espera antes da junção: só segue com destino E com a entrada da junção reservada
            const hold = this.path.length - hb - e / 2;
            const t = this.output(b);
            const go = t && (t.entryHold === b || (b.s >= hold - 0.02 && t.canAccept(b) && (t.reserveEntry?.(b) ?? true)));
            if (!go) {
              limit = hold;
              waiting = !!t;
              // esperando brecha no ponto de espera há mais de 0,8 s → pede prioridade na junção
              if (t && b.s >= hold - 0.02) {
                b.holdWait = (b.holdWait ?? 0) + dt;
                // (cede a vez se outra entrada mais acima espera há mais tempo: fila justa, sem inversão de prioridade)
                if (b.holdWait > 0.8 && !t.entryClaim && t.entryHold !== b && !this.def.yieldClaim?.(b)) t.entryClaim = b;
              }
            } else {
              b.holdWait = 0;
            }
          }
        } else {
          limit = this.endStop - e / 2;
        }
        // recuo controlado (recuperação de travamento): cede a passagem por alguns instantes
        if (b.yieldT > 0) {
          b.yieldT -= dt;
          limit = Math.min(limit, b.s);
        }
        if (this.def.limitAt) limit = Math.min(limit, this.def.limitAt(b));
        const next = Math.min(b.s + v * dt, limit);
        if (next > b.s) {
          // só avança se a nova posição não invadir nenhuma outra caixa (junções, merges, desvios)
          this.poseAt(b, next, _at);
          if (!boxTraffic.blocked(b, _at.x, _at.y, _at.z, this.psi(b))) {
            b.s = next;
            moved = true;
            this.poseBox(b, _at);   // pose de 'next' já calculada acima
          } else {
            blocked = true;
            if (b.extraYaw !== undefined) this.poseBox(b);
          }
        } else {
          b.blockedBy = null;
          // parada: a pose só muda se o organizador em mosaico ainda estiver girando/deslocando a caixa
          if (b.extraYaw !== undefined) this.poseBox(b);
        }
      }
      if (this.output) {
        const b = this.boxes[0];
        if (b && b.s >= this.path.length - 1e-4) {
          const target = this.output(b);
          if (target && target.canAccept(b)) {
            this.takeFront();
            target.accept(b);
            moved = true;
          } else {
            waiting = true;
          }
        }
      }
      // reserva órfã (a caixa saiu da frente da sua linha): libera a entrada
      if (this.entryHold && this.entryHold.onConveyor?.boxes?.[0] !== this.entryHold) this.entryHold = null;
      if (this.entryClaim && this.entryClaim.onConveyor?.boxes?.[0] !== this.entryClaim) this.entryClaim = null;
    }
    this.updateZone(dt, running, moved, blocked, waiting);
    // sensores (laço sem closures: nenhuma alocação por quadro)
    for (let k = 0; k < this.sensors.length; k++) {
      const d = this.sensors[k];
      let on = false;
      for (let i = 0; i < this.boxes.length; i++) {
        const b = this.boxes[i];
        if (Math.abs(b.s - d.s) < this.extent(b, b.s) / 2) { on = true; break; }
      }
      d.sensor.setDetected(on);
    }
  }

  /** Estado da zona (ver ZoneState) a partir do que aconteceu neste quadro. */
  updateZone(dt, running, moved, blocked, waiting) {
    if (!this.boxes.length) {
      this.zoneState = ZoneState.FREE;
      this.stillFor = 0;
      return;
    }
    if (moved || !running) {
      this.stillFor = 0;
      this.zoneState = running ? ZoneState.MOVING : ZoneState.WAITING;
      return;
    }
    this.stillFor += dt;
    if (blocked && !waiting) this.zoneState = ZoneState.BLOCKED;
    else if (waiting && !this.def.holdBack) this.zoneState = ZoneState.WAITING;
    else this.zoneState = ZoneState.ACCUMULATING;   // fila parada no ponto de espera / batente
  }

  getInfo() {
    const running = this.running;
    return {
      title: this.def.name ?? `TRANSPORTADOR ${this.id}`,
      status: running ? 'EM MOVIMENTO' : 'PARADO',
      statusColor: running ? '#33d17a' : '#ffb020',
      rows: [
        ['NÍVEL', this.top > 2 ? `SUPERIOR · ${this.top.toFixed(2)} m` : 'PISO'],
        ['VELOCIDADE', `${this.speed.toFixed(2)} m/s`],
        ['COMPRIMENTO', `${this.path.length.toFixed(1)} m`],
        ['CAIXAS NA LINHA', String(this.boxes.length).padStart(2, '0')],
        ['ZONA', this.zoneState],
        ['CAIXAS RECEBIDAS', String(this.boxesIn)],
        ...(this.cellName ? [['CÉLULA', this.cellName]] : []),
      ],
    };
  }
}
