import {sorterWheels} from './SorterWheels.js';
import * as THREE from 'three';
import { cellLayout } from '../config/cellLayout.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { box, boxOn, cyl, beam, V } from '../scene/Prims.js';
import { Conveyor, ZoneState } from './Conveyor.js';
import { MergeConveyor } from './MergeConveyor.js';
import { RejectStation } from './RejectStation.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { StateLabels, SystemState } from '../systems/StateManager.js';
import { simRandom } from '../systems/SimSync.js';

const CC = industrialConfig.conveyor;
const SKUS = industrialConfig.products.skus;
const MOSAIC_W = 1.28;   // largura da esteira de organização em mosaico (= largura da mesa de camada)
const MERGE_HALF = 0.65; // meia-largura do merge (as linhas terminam/começam nas bordas)
// Linhas ao longo de X: a caixa (comprimento ao longo de Z, orientação constante) anda DE LADO —
// a largura tem de passar a maior caixa (586 mm) entre as guias
const WIDE = 0.70;
const JGAP = CC.width / 2 + 0.03;   // ponta sem estrutura sobre a linha cruzada (junção em T)
const FLOOR_DY = 0.9;    // distância vertical entre os andares do buffer

/**
 * Zonas da organização em mosaico (m a partir do início da esteira): a caixa só gira e só é deslocada
 * depois de sair totalmente da junção com a linha principal (senão bloquearia a linha).
 */
function mosaicZones(L) {
  const r0 = Math.min(0.68, L * 0.35), r1 = r0 + 0.35;
  const s0 = r1 + 0.05, s1 = Math.min(L - 0.3, s0 + 0.45);
  return { r0, r1, s0, s1 };
}

/**
 * LINHA DE CAIXAS (elevada, Y = 3,3 m, sobre o mezanino) — fluxo oficial:
 *
 *   parede do FUNDO → ALIMENTAÇÃO (vem pela direita) → 8 ENTRADAS (entram pela DIREITA, acumulam,
 *   são liberadas pela ESQUERDA) → COLETOR → ◆ SORTER (robô 2 / segue para o robô 1)
 *   → ORGANIZAÇÃO EM MOSAICO (separador, giro, deslocador lateral, alinhamento) → MESA DE CAMADA → ROBÔ
 *
 *   rejeitos (≈ 4 %): passam pelas 8 entradas → JUNÇÃO com a linha principal (antes do sorter) → seguem
 *   pelo alto, passam reto pela transferência do robô 01 → ESTEIRA INCLINADA → param no nível inferior
 *
 * As entradas são abastecidas pela alimentação conforme o tipo de caixa; o coletor só libera a
 * caixa que uma célula pediu (produto da camada em formação), na ordem das camadas.
 */
export class Sorter {
  /**
   * cells: células EM SEQUÊNCIA da direita para a esquerda — a 1ª recebe pelo sorter; as demais pela
   * linha superior, cada uma na sua transferência. O buffer (8 entradas) tem `boxLine.floors` andares,
   * empilhados para cima. Cada andar libera DIRETO para o merge: a caixa liberada de um andar de cima desce
   * pela rampa e segue pela alimentação do andar de baixo SEM entrar em nenhuma das 8 entradas dele (passa
   * reto pelos desvios) — no andar de baixo, pela junção com a linha principal; nos andares do meio, pela
   * PASSAGEM DIRETA até o próprio coletor (e daí pela rampa seguinte).
   */
  constructor({ parent, hangTo, legBaseAt, cells = cellLayout.cells }) {
    const S = cellLayout.boxLine;
    this.S = S;
    this.id = S.id;
    this.name = S.name;
    this.height = S.top;
    this.root = new THREE.Group();
    this.root.name = `BoxLine:${S.id}`;
    parent.add(this.root);
    this.cells = {};
    this.diverted = {};
    this.inCollector = {};
    this.lastDest = null;
    this.rejected = 0;
    this.cylinders = [];
    this.deadlocks = 0;      // travamentos detectados e resolvidos pelo vigia

    const L = S.lanes;
    this.laneZ = Array.from({ length: L.count }, (_, k) => L.z0 + k * L.pitch);
    const NF = S.floors ?? 1;
    this.floorY = Array.from({ length: NF }, (_, f) => S.top + f * FLOOR_DY);
    // suspensão: o andar mais alto na cobertura; cada andar de baixo pendurado no de cima
    const hangOf = (f) => {
      if (f === NF - 1) return hangTo;
      const y = this.floorY[f + 1] - 0.25, h = () => y;
      h.roof = () => y;
      return h;
    };
    const onMezz = { topHeight: S.top, speed: S.speed, elevated: true, legBaseAt };      // apoiado no mezanino
    const conv = (base, def) => new Conveyor({ parent: this.root, def: { ...base, ...def } });
    const ix = S.infeed.x, cx = S.collectorX;
    const toward = (from, to) => (to > from ? 90 : 270);  // rumo em Z
    const top = S.topRowZ, sx = S.sorterAt.x;
    const colHeading = toward(this.laneZ[0], top);

    // ── ALIMENTAÇÃO: um trecho por entrada, na ordem em que a caixa as encontra (o desvio acontece no
    //    fim de cada trecho). A numeração ENTRADA 1…8 segue essa ordem. ──
    this.order = this.laneZ.map((z, k) => k).sort((a, b) => Math.abs(this.laneZ[a] - S.infeed.z0) - Math.abs(this.laneZ[b] - S.infeed.z0));
    this.laneNo = this.laneZ.map((_, k) => this.order.indexOf(k) + 1);

    /**
     * Um andar do buffer: alimentação (parede do fundo) → 8 entradas → coletor. No andar de baixo o coletor
     * leva ao merge; nos de cima ele corre para o FUNDO e desce por uma RAMPA junto à parede do fundo até a
     * alimentação do andar de baixo, onde a caixa (já liberada para uma célula) passa reto pelas entradas.
     */
    const zJ = S.infeed.z0 + 1.1;                            // junção rampa → alimentação (logo após a parede)
    const buildFloor = (f) => {
      const F = { f, y: this.floorY[f], reserved: new Array(L.count).fill(0), pending: null };
      const hung = { topHeight: F.y, speed: S.speed, elevated: true, hangTo: hangOf(f) };   // suspenso
      const sfx = f ? `-A${f + 1}` : '', andar = f ? ` · ANDAR ${f + 1}` : '';
      const fromAbove = f < NF - 1;                          // recebe a rampa do andar de cima
      const spawnDef = (first) => ({
        spawn: first, wallPass: first, spawnInterval: S.spawnInterval, spawnGap: S.spawnGap,
        canSpawn: first ? () => this.canSpawn(F) : undefined, onSpawn: first ? (b) => this.assignLane(F, b) : undefined,
        sensors: first ? [{ id: `S41${sfx}`, s: 0.8, description: `Entrada de caixas (parede do fundo${andar}) — leitura do tipo` }] : [],
      });
      // trecho da parede até a junção da rampa (só quando há andar acima)
      F.pre = fromAbove ? conv(hung, {
        id: `TS-IN0${sfx}`, name: `ALIMENTAÇÃO · PAREDE DO FUNDO${andar}`, start: { x: ix, z: S.infeed.z0 }, startHeading: toward(S.infeed.z0, zJ),
        sections: [{ type: 'belt', length: Math.abs(zJ - S.infeed.z0) }], endStop: false, maxBoxes: 4, ...spawnDef(true),
      }) : null;
      F.infeed = this.order.map((k, j) => {
        const first = j === 0;
        const z0 = first ? (fromAbove ? zJ : S.infeed.z0) : this.laneZ[this.order[j - 1]];
        const wall = first && !fromAbove;
        return conv(hung, {
          id: `TS-IN${j + 1}${sfx}`, name: (wall ? 'ALIMENTAÇÃO · PAREDE DO FUNDO' : first ? 'ALIMENTAÇÃO · JUNÇÃO DA RAMPA' : `ALIMENTAÇÃO · ENTRADA ${j + 1}`) + andar,
          start: { x: ix, z: z0 }, startHeading: toward(z0, this.laneZ[k]), sections: [{ type: 'belt', length: Math.abs(this.laneZ[k] - z0) }],
          endStop: false, maxBoxes: 40, noSupports: !wall,
          guideGaps: [{ s0: 0, s1: wall ? 0 : WIDE / 2 + 0.06, toward: { x: cx, z: first ? zJ : this.laneZ[k] } }, { s0: Math.abs(this.laneZ[k] - z0) - WIDE / 2 - 0.06, s1: Math.abs(this.laneZ[k] - z0), toward: { x: cx, z: this.laneZ[k] } }],
          ...spawnDef(wall),
        });
      });
      F.spawner = F.pre ?? F.infeed[0];
      F.spawner.skuProvider = () => this.nextSku(F);
      if (F.pre) F.pre.output = F.pre.peekOutput = () => F.infeed[0];
      // ── 8 ENTRADAS (entram pela direita, liberadas pela esquerda) ──
      F.lanes = this.laneZ.map((z, k) => conv(hung, {
        id: `TS-S${k + 1}${sfx}`, name: `ENTRADA ${this.laneNo[k]} · ${SKUS[L.skus[k]].code}${andar}`,
        start: { x: ix, z }, startHeading: 180, width: WIDE,
        sections: [{ type: 'gap', length: JGAP }, { type: 'roller', length: ix - cx - 2 * JGAP, accumulation: true }, { type: 'gap', length: JGAP }],
        endStop: false, maxBoxes: L.capacity + 1, noSupports: true, holdBack: CC.width / 2 + 0.07,   // a caixa espera logo atrás do batente de liberação
        // a caixa que desceu de um andar de cima chega aqui como estoque (não mais liberada)
        onAccept: (b) => { F.reserved[k] = Math.max(0, F.reserved[k] - 1); b.release = false; b.holdWait = 0; },
        // prioridade na junção: a entrada mais a montante que espera há mais tempo vai primeiro
        yieldClaim: (b) => F.lanes.some((l, j) => (f ? j < k : j > k) && l.boxes[0]?.release && (l.boxes[0].holdWait ?? 0) > (b.holdWait ?? 0)),
        sensors: [{ id: `S${50 + k}${sfx}`, s: -0.4, description: `Entrada ${this.laneNo[k]} (${SKUS[L.skus[k]].code}${andar}) — caixa pronta para liberação` }],
      }));
      // ── COLETOR: andar de baixo → merge (sentido da frente); andares de cima → fundo → rampa ──
      const zEnd = zJ + 0.375;                               // fim do coletor de cima (curva para a rampa)
      F.collector = this.laneZ.map((z, k) => {
        if (!f) {
          return k === 0
            ? conv(onMezz, {
              id: 'TS-COL1', name: 'COLETOR → MERGE', start: { x: cx, z }, startHeading: colHeading,
              sections: [{ type: 'belt', length: Math.abs(top - z) - MERGE_HALF }],
              endStop: false, maxBoxes: 8, guideGaps: [{ s0: 0, s1: WIDE / 2 + 0.06, toward: { x: ix, z } }],
            })
            : conv(hung, { id: `TS-COL${k + 1}`, name: `COLETOR · ENTRADA ${this.laneNo[k]}`, start: { x: cx, z }, startHeading: colHeading, sections: [{ type: 'belt', length: Math.abs(L.pitch) }], endStop: false, noSupports: true,
              guideGaps: [{ s0: 0, s1: WIDE / 2 + 0.06, toward: { x: ix, z } }, { s0: Math.abs(L.pitch) - WIDE / 2 - 0.06, s1: Math.abs(L.pitch), toward: { x: ix, z } }] });
        }
        const last = k === L.count - 1, h = toward(top, z), len = last ? Math.abs(z - zEnd) : Math.abs(L.pitch);
        return conv(hung, {
          id: `TS-COL${k + 1}${sfx}`, name: last ? `COLETOR → RAMPA${andar}` : `COLETOR · ENTRADA ${this.laneNo[k]}${andar}`, start: { x: cx, z }, startHeading: h,
          sections: last ? [{ type: 'belt', length: len }, { type: 'curve', radius: 0.375, angle: h === 270 ? 90 : -90 }] : [{ type: 'belt', length: len }],
          endStop: false, noSupports: !last, maxBoxes: last ? 10 : undefined,
          guideGaps: [{ s0: 0, s1: WIDE / 2 + 0.06, toward: { x: ix, z } }, ...(last ? [] : [{ s0: len - WIDE / 2 - 0.06, s1: len, toward: { x: ix, z } }])],
        });
      });
      // RAMPA: da curva do coletor até a junção da alimentação do andar de baixo (inclinada, suspensa)
      if (f) {
        const x0 = cx + 0.375;
        F.ramp = conv({ speed: S.speed, elevated: true, ...(f === NF - 1 ? { hangTo } : { hangAbove: FLOOR_DY }) }, {
          id: `TS-RMP${f + 1}`, name: `RAMPA · ANDAR ${f + 1} → ANDAR ${f}`, start: { x: x0, z: zJ }, startHeading: 0, width: WIDE,
          sections: [{ type: 'belt', length: ix - x0 }], topHeight: F.y, incline: { to: this.floorY[f - 1] }, endStop: false, maxBoxes: 8,
          holdBack: CC.width / 2 + 0.07,   // espera a vez na junção com a alimentação de baixo
        });
      }
      // PASSAGEM DIRETA (andares do meio): fim da alimentação → à frente da 1ª entrada → coletor deste andar.
      // As caixas liberadas que desceram do andar de cima não entram em nenhuma das 8 entradas.
      if (f && fromAbove) {
        const zL = this.laneZ[this.order[L.count - 1]], hIn = toward(S.infeed.z0, zL), sg = hIn === 90 ? 1 : -1, r = 0.375;
        const run = Math.abs(L.pitch);
        F.bypass = conv(hung, {
          id: `TS-PD${sfx}`, name: `PASSAGEM DIRETA → COLETOR${andar}`, start: { x: ix, z: zL }, startHeading: hIn,
          sections: [{ type: 'belt', length: run - r }, { type: 'curve', radius: r, angle: 90 * sg }, { type: 'belt', length: ix - cx - 2 * r },
            { type: 'curve', radius: r, angle: 90 * sg }, { type: 'belt', length: run - r }],
          endStop: false, maxBoxes: 12,
        });
      }
      this.buildLaneFrame(ix, cx, hangOf(f), F.y);
      return F;
    };
    this.floors = this.floorY.map((_, f) => buildFloor(f));
    // andar de baixo (o original): nomes usados pela rota de rejeitos, pelo merge e pelo estoque inicial
    const F0 = this.floors[0];
    this.infeed = F0.infeed;
    this.lanes = F0.lanes;
    this.collector = F0.collector;
    this.reserved = F0.reserved;

    // MERGE (esteira maior, fixa): recebe o coletor (8 entradas) e a junção dos rejeitos e entrega tudo
    // em linha reta, sentido esquerdo, para a linha principal → sorter
    this.merge = new MergeConveyor({ id: 'MG-01', name: 'MERGE · UNIÃO DE FLUXOS', parent: this.root, at: { x: cx, z: top }, top: S.top, outHeading: 180, speed: S.speed, sensorId: 'S66', legBaseAt });
    const gapTo = (x) => ({ x, z: top + (cells[0].pickTable.z < top ? -2 : 2) });   // lado dos mosaicos
    this.mainLine = conv(onMezz, {
      id: 'TS-COL0', name: 'LINHA PRINCIPAL → SORTER', start: { x: cx - MERGE_HALF, z: top }, startHeading: 180, width: WIDE,
      // abertura do lado do mosaico da célula 01 (a caixa sai de lado no sorter)
      guideGaps: [{ s0: cx - MERGE_HALF - sx - 0.45, s1: cx - MERGE_HALF - sx, toward: gapTo(sx) }],
      sections: [{ type: 'belt', length: cx - MERGE_HALF - sx }], endStop: false, maxBoxes: 20,
    });
    this.merge.next = this.mainLine;

    // ── LINHA SUPERIOR: um trecho até cada célula seguinte (transferência no fim de cada um) ──
    const [c0, ...along] = cells;
    this.divertId = c0.id;   // célula 01: desviada no sorter
    this.along = along;
    const orgHeading = toward(top, c0.pickTable.z);
    const entry = (c) => c.pickTable.z + (orgHeading === 270 ? 0.75 : -0.75);
    this.topRows = [];
    let xa = sx;
    along.forEach((c, i) => {
      const x = c.pickTable.x;
      this.topRows.push(conv(onMezz, {
        id: i ? `TS-TOP${i + 1}` : 'TS-TOP', name: `LINHA SUPERIOR → ${c.robot.name}`, start: { x: xa, z: top }, startHeading: 180, width: WIDE,
        // aberturas do lado dos mosaicos: célula anterior (início) e esta célula (fim, na transferência)
        guideGaps: [{ s0: 0, s1: 0.45, toward: gapTo(xa) }, { s0: xa - x - 0.45, s1: xa - x, toward: gapTo(x) }],
        // roletes no módulo do sorter (início do 1º trecho) e em cada transferência (fim); correia no transporte
        sections: i ? [{ type: 'belt', length: xa - x - 0.7 }, { type: 'roller', length: 0.7 }] : [{ type: 'roller', length: 0.6 }, { type: 'belt', length: xa - x - 1.3 }, { type: 'roller', length: 0.7 }],
        endStop: false, maxBoxes: 20,
        sensors: [{ id: i ? `S47-${i + 1}` : 'S47', s: 1.0, description: `Caixa na linha superior (destino ${c.robot.name.toLowerCase()} em diante)` }],
      }));
      xa = x;
    });
    this.topRow = this.topRows[0] ?? null;
    this.org = {};
    this.shifters = {};
    cells.forEach((c, i) => {
      const len = Math.abs(entry(c) - top);
      this.org[c.id] = conv(onMezz, {
        id: `TS-ORG${c.id.slice(-2)}`, name: `ORGANIZAÇÃO EM MOSAICO · ${c.robot.name}`, width: MOSAIC_W,
        start: { x: c.pickTable.x, z: top }, startHeading: orgHeading,
        sections: [{ type: 'gap', length: WIDE / 2 + 0.03 }, { type: 'roller', length: len - WIDE / 2 - 0.03, accumulation: true }],
        onAccept: (b) => this.cells[c.id]?.pickTable.reserve(b),
        sensors: [{ id: i === 0 ? 'S48' : i === 1 ? 'S49' : `S49-${i + 1}`, s: -0.3, description: `Caixa posicionada no mosaico (entrada da mesa de camada — ${c.robot.name})` }],
      });
      this.buildOrganizer(this.org[c.id], len, c.id);
    });

    // ── ROTA DE REJEITOS: junção com a linha principal → pelo alto → descida → param no nível inferior ──
    const R = S.reject;
    const zLast = this.laneZ[this.order[L.count - 1]];
    const rh = toward(S.infeed.z0, zLast);                 // segue o sentido da alimentação
    // junção: da última entrada até a linha principal (entra no trecho reto antes do sorter)
    this.rejectJoin = conv(onMezz, {
      id: 'TS-REJ1', name: 'PALETIZAÇÃO MANUAL · JUNÇÃO COM A LINHA PRINCIPAL', start: { x: ix, z: zLast }, startHeading: rh, width: WIDE,
      sections: [{ type: 'belt', length: Math.abs(top - zLast) - 0.375 }, { type: 'curve', radius: 0.375, angle: rh === 90 ? 90 : -90 }, { type: 'belt', length: ix - 0.375 - (cx + MERGE_HALF) }],
      endStop: false, maxBoxes: 10,
      // aberturas: junção com a última entrada (início) e lado interno da curva (a caixa não gira: varre o canto)
      guideGaps: [
        { s0: 0, s1: WIDE / 2 + 0.06, toward: { x: cx, z: zLast } },
        { s0: Math.abs(top - zLast) - 0.375 - 0.35, s1: Math.abs(top - zLast) - 0.375 + 0.59 + 0.35, toward: { x: ix - 2, z: top } },
        { s0: Math.abs(top - zLast) - 0.375 - 0.35, s1: Math.abs(top - zLast) - 0.375 + 0.59 + 0.35, toward: { x: ix + 2, z: top + 2 } },
      ],
      sensors: [{ id: 'S58', s: 0.4, description: 'Caixa desviada para a paletização manual' }],
    });
    // trecho elevado: continua reto além da última transferência (com 1 célula, a partir do sorter)
    const xr = along.length ? along[along.length - 1].pickTable.x : sx;
    this.rejectRun = conv(onMezz, {
      id: 'TS-REJ2', name: 'PALETIZAÇÃO MANUAL · TRANSPORTE ELEVADO', start: { x: xr, z: top }, startHeading: 180, width: WIDE,
      guideGaps: [{ s0: 0, s1: 0.45, toward: gapTo(xr) }],
      sections: [{ type: 'belt', length: xr - R.runToX }], endStop: false, maxBoxes: 14,
    });
    // descida: esteira inclinada até o nível inferior
    this.incline = conv({ speed: S.speed * 0.8, legBaseAt }, {
      id: 'TS-REJ3', name: 'PALETIZAÇÃO MANUAL · ESTEIRA INCLINADA', start: { x: R.runToX, z: top }, startHeading: 180, width: WIDE,
      sections: [{ type: 'belt', length: R.inclineLength }], topHeight: S.top, incline: { to: R.floorTop }, endStop: false, maxBoxes: 10, noStartLeg: true,
      sensors: [{ id: 'S59', s: R.inclineLength / 2, description: 'Caixas descendo para a paletização manual' }],
    });
    // fim: trecho no nível inferior com batente — as caixas param ali
    const xf = R.runToX - R.inclineLength;
    this.floorReject = conv({ speed: S.speed * 0.8 }, {
      id: 'TS-REJ4', name: 'PALETIZAÇÃO MANUAL · PARADA NO NÍVEL INFERIOR', start: { x: xf, z: top }, startHeading: 180, width: WIDE,
      sections: [{ type: 'roller', length: R.floorLength, accumulation: true }], topHeight: R.floorTop, maxBoxes: 10, noGuides: true,
      sensors: [{ id: 'S67', s: -0.3, description: 'Caixa parada aguardando o operador (paletização manual)' }],
    });
    // área de rejeitados: 2 paletes ao lado do trecho reto final (pega manual no VR/desktop)
    const xe = xf - R.floorLength;
    this.station = new RejectStation({
      parent: this.root, line: this.floorReject, top: R.floorTop,
      slots: Array.from({ length: R.pallets ?? 2 }, (_, i) => ({ x: xe + 1.1 + i * 1.6, z: top + 1.55 })),
    });
    for (const c of along) this.buildTransfer(c.pickTable.x, top);

    // ── encadeamento ──
    for (const F of this.floors) {
      F.infeed.forEach((seg, j) => {
        const lane = this.order[j];
        const next = j < L.count - 1 ? F.infeed[j + 1] : F.f ? F.bypass ?? null : this.rejectJoin;
        seg.output = (b) => (!b.reject && !b.release && b.lane === lane ? F.lanes[lane] : next);
      });
      F.lanes.forEach((lane, k) => { lane.output = (b) => (b.release ? F.collector[k] : null); });
      if (!F.f) F.collector.forEach((seg, k) => { if (k > 0) seg.output = seg.peekOutput = () => F.collector[k - 1]; });
      else {
        // de cima: coletor corre para o fundo → rampa → alimentação do andar de baixo
        F.collector.forEach((seg, k) => { seg.output = seg.peekOutput = () => F.collector[k + 1] ?? F.ramp; });
        F.ramp.output = () => this.floors[F.f - 1].infeed[0];
        if (F.bypass) F.bypass.output = F.bypass.peekOutput = () => F.collector[0];
      }
    }
    const fromLanes = this.merge.addInput(this.collector[0]);
    const fromRejects = this.merge.addInput(this.rejectJoin);
    this.collector[0].output = () => fromLanes;
    this.rejectJoin.output = (b) => { if (b.reject && !b.counted) { this.rejected += 1; b.counted = true; this.rejFlash = 0.4; } return fromRejects; };
    this.mainLine.output = (b) => this.route(b);
    // transferências: caixas da célula descem para a organização; as demais (e os rejeitos) seguem reto
    this.topRows.forEach((seg, i) => {
      const c = along[i], next = this.topRows[i + 1] ?? this.rejectRun;
      seg.output = (b) => {
        if (b.reject || b.dest !== c.id) return next;
        const cell = this.cells[c.id];
        // célula em emergência sem lugar na esteira dela: a caixa segue (a linha não para)
        if (cell?.estopLatched && !this.haltedRoom(c.id, b)) { this.divertFromHalted(b, cell); return next; }
        return this.org[c.id];
      };
    });
    this.rejectRun.output = () => this.incline;
    this.incline.output = () => this.floorReject;

    this.lines = [
      ...this.floors.flatMap((F) => [...(F.pre ? [F.pre] : []), ...F.infeed, ...F.lanes, ...F.collector, ...(F.ramp ? [F.ramp] : []), ...(F.bypass ? [F.bypass] : [])]),
      this.merge, this.mainLine, ...this.topRows, ...Object.values(this.org), this.rejectJoin, this.rejectRun, this.incline, this.floorReject,
    ];
    for (const F of this.floors) this.buildLaneHardware(ix, F);
    this.buildRejectDiverter(ix, zLast, rh);
    this.buildDiverter(S.sorterAt, S.top);
  }

  // ───────────────────────────── abastecimento das 8 entradas ─────────────────────────────

  /**
   * Lugares livres na entrada k pelo ESPAÇO REAL: a fila (compactada) tem de caber entre o ponto de espera
   * e a faixa da alimentação — uma caixa acumulada nunca fica sobre a alimentação (travaria as demais).
   */
  laneFree(F, k) {
    const lane = F.lanes[k];
    const sku = SKUS[this.S.lanes.skus[k]];
    const yaw = this.laneYaw ?? (this.laneYaw = -this.infeed[0].path.getPose(0).theta);
    const pitch = lane.extent({ size: sku.size, yaw }, 1) + CC.boxGap;
    let room = lane.path.length - lane.def.holdBack - (CC.width / 2 + CC.boxGap);
    for (const b of lane.boxes) room -= lane.extent(b, b.s) + CC.boxGap;
    const fit = Math.floor(room / pitch) - F.reserved[k];
    return Math.min(fit, this.S.lanes.capacity - lane.boxes.length - F.reserved[k]);
  }

  /** Falta de cada tipo: pedido em breve pelas células − estoque nas entradas − caixas já a caminho. */
  shortage() {
    const skus = this.S.lanes.skus;
    const short = new Map();
    for (const c of Object.values(this.cells)) for (const [sku, n] of c.upcomingDemand()) short.set(sku, (short.get(sku) ?? 0) + n);
    for (const F of this.floors) {
      F.lanes.forEach((lane, k) => {
        const sku = skus[k];
        if (short.has(sku)) short.set(sku, short.get(sku) - lane.boxes.filter((x) => !x.release).length - F.reserved[k]);
      });
    }
    return short;
  }

  /**
   * Entrada que deve receber a próxima caixa: só tipos que FALTAM (sem estoque morto de tipos que
   * ninguém vai pedir tão cedo — caixa parada na entrada por minutos). −1 = nenhuma.
   */
  planLane(F) {
    const skus = this.S.lanes.skus;
    const short = this.shortage();
    let best = -1, bn = 0, bf = 0;
    this.laneZ.forEach((_, k) => {
      const free = this.laneFree(F, k), need = short.get(skus[k]) ?? 0;
      if (free > 0 && need > 0 && (need > bn || (need === bn && free > bf))) { best = k; bn = need; bf = free; }
    });
    return best;
  }

  canSpawn(F) {
    return (!F.f && this.rejectDue) || this.planLane(F) >= 0;   // rejeitos só no andar de baixo
  }

  /** Tipo da próxima caixa: o que mais falta para as camadas que as células vão pedir em seguida. */
  nextSku(F) {
    const skus = this.S.lanes.skus;
    // caixa reprovada (leitura/embalagem) a intervalos regulares — independe do estoque das entradas
    if (!F.f && this.rejectDue) {
      this.rejectDue = false;
      F.pending = { reject: true };
      return skus[Math.floor(simRandom() * skus.length)];
    }
    const k = Math.max(0, this.planLane(F));
    F.pending = { lane: k };
    return skus[k];
  }

  assignLane(F, b) {
    const p = F.pending ?? { reject: true };
    F.pending = null;
    if (p.reject) b.reject = true;
    else {
      b.lane = p.lane;
      F.reserved[p.lane] += 1;
    }
  }

  /** Estado inicial em regime: estoque só dos tipos que as células vão pedir em seguida. */
  prefill() {
    // mesma orientação das caixas que chegam pela alimentação (não giram ao mudar de direção)
    const yaw = -this.infeed[0].path.getPose(0).theta;
    const short = this.shortage();
    this.lanes.forEach((lane, k) => {
      const sku = this.S.lanes.skus[k];
      const n = Math.min(3, Math.max(0, short.get(sku) ?? 0));
      short.set(sku, (short.get(sku) ?? 0) - n);
      if (n) lane.prefill(n, 0.05, sku, yaw);
    });
  }

  connect(cell) {
    this.cells[cell.id] = cell;
    cell.boxLine = this;
    this.diverted[cell.id] = 0;
    this.inCollector[cell.id] = 0;
  }

  /** Caixas reprovadas já na linha (da alimentação até a parada no nível inferior). */
  rejectsInFlight() {
    let n = this.rejectDue ? 1 : 0;
    for (const l of this.lines) for (const b of l.boxes) if (b.reject) n += 1;
    return n;
  }

  /** Quantas caixas reprovadas cabem nas zonas exclusivas dos rejeitos (trecho elevado, descida, parada). */
  rejectCapacity() {
    if (this.rejCap === undefined) {
      const big = this.S.lanes.skus.map((k) => SKUS[k].size).reduce((m, z) => (Math.max(z[0], z[1]) > Math.max(m[0], m[1]) ? z : m));
      this.rejCap = this.capacityOf([this.rejectRun, this.incline, this.floorReject], big);
    }
    return this.rejCap;
  }

  /** Zonas usadas só pelas caixas da célula (depois do sorter): onde elas podem aguardar a mesa. */
  dedicatedLines(cellId) {
    const org = this.org[cellId];
    // a última célula da linha superior também pode esperar no último trecho; as do meio só no mosaico
    // (não seguram a passagem das caixas das células seguintes)
    const lastAlong = this.along[this.along.length - 1];
    return lastAlong && cellId === lastAlong.id ? [this.topRows[this.topRows.length - 1], org] : [org];
  }

  /** Caixas (do tamanho `size`) que cabem paradas nessas zonas; a linha superior guarda 30 % p/ rejeitos. */
  capacityOf(lines, size) {
    const pitch = Math.max(size[0], size[1]) + CC.boxGap;
    return lines.reduce((n, l) => n + Math.floor((l.path.length * (this.topRows.includes(l) ? 0.7 : 1)) / pitch), 0);
  }

  orgFor(cellId) {
    return this.org[cellId];
  }

  /** Libera, de uma das 8 entradas, a próxima caixa pedida por uma célula (uma por quadro). */
  release() {
    const ids = Object.keys(this.cells);
    if (this.lastRelease) ids.push(ids.splice(ids.indexOf(this.lastRelease), 1)[0]); // revezamento
    for (const id of ids) {
      const cell = this.cells[id];
      if (cell.estopLatched) continue;   // emergência da célula: as outras seguem recebendo
      const req = cell.peekBoxRequest();
      if (!req) continue;
      // entre as entradas do mesmo tipo, libera a caixa MAIS ANTIGA (FIFO): nenhuma entrada fica esquecida
      let pick = null, pk = -1, pF = null;
      for (const F of this.floors) for (let k = 0; k < F.lanes.length; k++) {
        const lane = F.lanes[k];
        // a caixa logo atrás pode ser liberada enquanto a da frente sai (fila contínua na saída da entrada)
        const b = lane.boxes[0]?.release ? lane.boxes[1] : lane.boxes[0];
        // liberada ainda CHEGANDO ao ponto de espera: com a junção livre ela segue sem parar
        if (!b || b.release || b.sku !== req.sku || !lane.atHold(b, 0.6)) continue;
        // troca de produto: a 1ª caixa do produto novo só sai quando nenhuma caixa desta célula ficaria
        // ATRÁS dela (a montante da junção k) — do coletor em diante o fluxo é FIFO, a ordem fica garantida
        if (req.newProduct && this.upstreamOf(id)) continue;
        if (!F.collector[k].canAccept(b)) continue;
        // a mais antiga; empate de idade → o andar mais baixo (caminho mais curto até o merge)
        if (!pick || b.id < pick.id) { pick = b; pk = k; pF = F; }
      }
      if (pick) {
        const b = pick;
        b.release = true;
        b.dest = id;
        b.job = req.job;
        cell.takeBoxRequest();
        this.inCollector[id] += 1;
        this.lastRelease = id;
        return;
      }
    }
  }

  /**
   * Há caixa da célula `id` liberada ainda antes do merge (saindo de uma entrada, em coletor, rampa,
   * alimentação de baixo ou passagem direta)? Os andares têm caminhos de comprimentos diferentes até o
   * merge: na troca de produto a 1ª caixa nova só sai quando nenhuma caixa antiga da célula está a caminho.
   */
  upstreamOf(id) {
    for (const F of this.floors) {
      for (const l of F.lanes) for (let i = 0; i < 2; i++) { const f = l.boxes[i]; if (f && f.release && f.dest === id) return true; }
      for (const c of [...F.collector, ...F.infeed, ...(F.ramp ? [F.ramp] : []), ...(F.bypass ? [F.bypass] : [])]) {
        if (c.boxes.some((b) => b.release && b.dest === id)) return true;
      }
    }
    return this.rejectJoin.boxes.some((b) => b.dest === id);
  }

  /**
   * Célula parada: a caixa só entra na esteira de organização se couber INTEIRA depois da junção — uma
   * caixa parada sobre a junção seguraria a linha principal (e as outras células).
   */
  haltedRoom(id, b) {
    const o = this.org[id];
    if (!o.canAccept(b)) return false;
    const last = o.boxes[o.boxes.length - 1];
    if (!last) return true;
    const gapLen = WIDE / 2 + 0.03, len = Math.max(b.size[0], b.size[1]);
    return last.s - o.extent(last, last.s) / 2 - CC.boxGap >= gapLen + len;
  }

  /**
   * Caixa a caminho de uma célula em EMERGÊNCIA que não cabe mais na esteira dela: em vez de segurar a
   * linha principal (compartilhada), segue para a PALETIZAÇÃO MANUAL; a célula a pede de novo depois do
   * RESET, antes das próximas (a ordem das camadas fica certa).
   */
  divertFromHalted(b, cell) {
    b.reject = true;
    b.fromHalted = cell.id;
    cell.lost.push({ sku: b.sku, job: b.job });
    cell.outstanding = Math.max(0, cell.outstanding - 1);
    ctx.state.log?.(`${cell.name} em emergência: caixa ${b.sku} desviada para a paletização manual (será reposta)`);
  }

  route(b) {
    const hc = !b.reject && b.dest === this.divertId ? this.cells[b.dest] : null;
    if (hc?.estopLatched && !this.haltedRoom(this.divertId, b)) {
      this.inCollector[b.dest] = Math.max(0, (this.inCollector[b.dest] ?? 0) - 1);
      this.divertFromHalted(b, hc);
    }
    const target = !b.reject && b.dest === this.divertId ? this.org[this.divertId] : (this.topRow ?? this.rejectRun);
    if (!target.canAccept(b)) return null;
    if (b.reject) return target;   // rejeito: segue pelo alto até a descida
    this.inCollector[b.dest] = Math.max(0, (this.inCollector[b.dest] ?? 0) - 1);
    this.diverted[b.dest] = (this.diverted[b.dest] ?? 0) + 1;
    this.lastDest = b.dest;
    this.flash = 0.35;
    return target;
  }

  // ───────────────────────────── equipamentos ─────────────────────────────

  /**
   * Cilindro pneumático industrial (corpo, cabeçotes, haste, conexões e mangueiras), com a haste
   * numa Group móvel. `dir` = eixo local (+X) de avanço da haste. Retorna { rod, stroke }.
   */
  pneumatic(parent, { x, y, z, yaw = 0, length = 0.28, bore = 0.032, stroke = 0.2, plate = null }) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    parent.add(g);
    cyl(g, bore, length, 'aluminium', -length / 2, 0, 0, { rz: Math.PI / 2, segments: 14 });
    for (const e of [-length, 0]) box(g, 0.012 + 0.01, bore * 2.4, bore * 2.4, 'steelDark', e, 0, 0);           // cabeçotes
    for (const e of [-length + 0.03, -0.03]) cyl(g, 0.009, 0.03, 'galvanized', e, bore + 0.012, 0, { segments: 8 });   // conexões
    box(g, 0.06, 0.05, 0.05, 'steelDark', -length - 0.05, 0, 0);                                              // articulação traseira
    const rod = new THREE.Group();
    rod.userData.dynamic = true;
    g.add(rod);
    cyl(rod, bore * 0.4, stroke + 0.04, 'stainless', (stroke + 0.04) / 2, 0, 0, { rz: Math.PI / 2, segments: 10 });
    if (plate) box(rod, 0.012, plate.h, plate.w, plate.material ?? 'rubber', stroke + 0.046, 0, 0);
    const c = { group: g, rod, stroke, ext: 0 };
    this.cylinders.push(c);
    return c;
  }

  /**
   * Quadro suspenso comum das 8 entradas: vigas transversais sob a alimentação, as entradas e o coletor,
   * penduradas na cobertura por poucos tirantes (desviados das luminárias).
   */
  buildLaneFrame(ix, cx, hangTo, top = this.S.top) {
    const g = new THREE.Group();
    this.root.add(g);
    const y = top - 0.2;
    const zs = this.laneZ;
    const z0 = Math.min(...zs) - 0.45, z1 = Math.max(...zs) + 0.45;
    // vigas e tirantes fora dos caminhos das caixas: além da alimentação (lado de fora), além do coletor
    // (lado oposto às entradas) e no meio — tirantes só nos vãos ENTRE as entradas
    const mids = zs.slice(1).map((z, i) => (z + zs[i]) / 2).concat([z0 + 0.1, z1 - 0.1]);
    for (const x of [cx - (CC.width / 2 + 0.12), (cx + ix) / 2, ix + CC.width / 2 + 0.12]) {
      box(g, 0.12, 0.14, z1 - z0, 'steelPainted', x, y, (z0 + z1) / 2);
      const n = Math.max(2, Math.round((z1 - z0) / 2.6));
      for (let i = 0; i < n; i++) {
        const zc = z0 + ((z1 - z0) * (i + 0.5)) / n;
        const near = [...mids].sort((p, q) => Math.abs(p - zc) - Math.abs(q - zc));
        const z = near.find((t) => hangTo(x, t) !== null) ?? near[0];
        const yt = hangTo(x, z) ?? hangTo.roof(z);
        box(g, 0.02, yt - y, 0.02, 'galvanized', x, (y + yt) / 2, z, { cast: false });
      }
    }
    for (const z of zs) box(g, ix - cx + 0.3, 0.06, 0.06, 'steelPainted', (ix + cx) / 2, y + 0.1, z);
    mergeStatic(g, { name: 'lanes-frame' });
  }

  /**
   * Em cada entrada: DESVIADOR pneumático (empurra a caixa da alimentação para a entrada), STOPPER de
   * liberação na saída (lado esquerdo) e placa "ENTRADA n · tipo" voltada para a passarela.
   */
  buildLaneHardware(ix, F) {
    const y = F.y;
    const cx = this.S.collectorX;
    F.diverters = [];
    F.stoppers = [];
    const g = new THREE.Group();
    this.root.add(g);
    this.laneZ.forEach((z, k) => {
      box(g, 0.1, 0.06, 0.5, 'steelPainted', ix + 0.4, y + 0.06, z);                     // suporte do cilindro
      F.diverters.push(this.pneumatic(this.root, { x: ix + 0.72, y: y + 0.12, z, yaw: Math.PI, length: 0.3, stroke: 0.36, plate: { w: 0.42, h: 0.12, material: 'safetyYellow' } }));
      // batente: à FRENTE da caixa em espera; recolhido fica abaixo do plano, estendido sobe ~5 cm
      F.stoppers.push(this.pneumatic(this.root, { x: cx + CC.width / 2 + 0.055, y: y - 0.2, z, yaw: 0, length: 0.14, bore: 0.02, stroke: 0.1, plate: { w: 0.08, h: 0.06, material: 'rubber' } }));
      F.stoppers[k].group.rotation.z = Math.PI / 2; // stopper vertical (sobe entre os roletes)
    });
    mergeStatic(g, { name: `lanes-hw${F.f ? F.f + 1 : ''}` });
  }

  /** Desviador de rejeitos (pop-up + cilindro) no fim da alimentação, com placa. */
  buildRejectDiverter(ix, z, heading) {
    const g = new THREE.Group();
    g.position.set(ix, this.S.top, z + (heading === 270 ? -0.3 : 0.3));
    this.root.add(g);
    box(g, CC.width + 0.12, 0.12, 0.5, 'stainless', 0, -0.09, 0);
    mergeStatic(g, { name: 'reject-diverter' });
    // comporta do desvio: stopper vertical que recolhe para liberar a caixa reprovada para a esteira inclinada
    // comporta montada sob a esteira: mesmo no fim do curso a placa fica abaixo do plano (não cruza as caixas)
    this.rejectCyl = this.pneumatic(this.root, { x: ix, y: this.S.top - 0.31, z: g.position.z + (heading === 90 ? 0.2 : -0.2), length: 0.14, bore: 0.025, stroke: 0.12, plate: { w: CC.width - 0.1, h: 0.05, material: 'safetyYellow' } });
    this.rejectCyl.group.rotation.z = Math.PI / 2;
  }

  /**
   * ORGANIZAÇÃO EM MOSAICO: mesa larga de roletes com
   *   separador (stopper pneumático na entrada) → mesa giratória (orientação) → deslocadores laterais
   *   pneumáticos (levam a caixa até a coluna do padrão) → guias de alinhamento → mesa de camada.
   */
  buildOrganizer(line, len, cellId) {
    const g = new THREE.Group();
    const p0 = line.path.getPose(0);
    g.position.set(p0.x, this.S.top, p0.z);
    g.rotation.y = -p0.theta;
    this.root.add(g);
    const W = MOSAIC_W;
    // mesa giratória
    const Z = mosaicZones(len), tz = (Z.r0 + Z.r1) / 2;
    // prato giratório NIVELADO com o topo dos roletes (a caixa passa por cima, não através)
    cyl(g, 0.31, 0.012, 'rubber', tz, -0.016, 0, { segments: 28 });   // borda de borracha (abaixo)
    cyl(g, 0.3, 0.02, 'stainless', tz, -0.012, 0, { segments: 28 });    // prato giratório (topo em −2 mm)
    box(g, 0.34, 0.12, 0.2, 'motorGray', tz, -0.16, 0);
    // guias de alinhamento no fim (afunilam até as colunas da mesa)
    for (const s of [-1, 1]) box(g, len * 0.25, 0.06, 0.012, 'labelWhite', len * 0.86, 0.12, s * (W / 2 - 0.02));
    const gx = WIDE / 2 + 0.12;   // entrada do mosaico, logo depois da linha cruzada
    mergeStatic(g, { name: `${line.id}-org` });
    // cilindros com função: separador na entrada e deslocadores laterais dos dois lados
    // separador: recolhido fica abaixo do plano de roletes
    const sep = this.pneumatic(g, { x: gx + 0.08, y: -0.2, z: W / 2 - 0.15, length: 0.14, bore: 0.02, stroke: 0.1, plate: { w: 0.08, h: 0.06 } });
    sep.group.rotation.z = Math.PI / 2;
    const sx = (Z.s0 + Z.s1) / 2;
    // DESLOCAMENTO LATERAL: módulo de transferência com correias transversais nos vãos entre roletes;
    // sobem 8 mm acima dos roletes enquanto a caixa é levada à coluna do seu lugar no mosaico
    const a = WIDE / 2 + 0.03, Lr = len - a, n = Math.floor(Lr / CC.rollerPitch);
    box(g, Z.s1 - Z.s0 + 0.2, 0.1, W - 0.1, 'stainless', sx, -0.13, 0, { cast: false });            // quadro do módulo
    box(g, 0.3, 0.16, 0.2, 'motorGray', sx, -0.26, 0);                                               // motorredutor das correias
    cyl(g, 0.06, 0.24, 'motorGray', sx, -0.26, -0.22, { rx: Math.PI / 2, segments: 14 });
    for (const s of [-1, 1]) cyl(g, 0.025, 0.1, 'steelDark', sx + s * 0.12, -0.18, W / 2 - 0.12, { segments: 10 });   // cilindros de elevação
    const lift = new THREE.Group();
    lift.name = `${cellId}-popup`;
    lift.userData.dynamic = true;   // fora do bake: sobe e desce
    for (let i = 0; i < n; i++) {
      const s = a + ((i + 1) * Lr) / n;
      if (s < Z.s0 - 0.03 || s > Z.s1 + 0.03) continue;
      box(lift, 0.03, 0.022, W - 0.08, 'rubber', s, -0.017, 0, { cast: false });
      for (const e of [-1, 1]) cyl(lift, 0.02, 0.034, 'steelDark', s, -0.02, e * (W / 2 - 0.05), { rz: Math.PI / 2, segments: 10, cast: false });
    }
    g.add(lift);
    const ghost = () => ({ rod: new THREE.Object3D(), stroke: 0, ext: 0 });
    const left = ghost(), right = ghost();
    this.shifters[cellId] = { left, right, sep, sx, lift, up: { rod: lift, stroke: 0, ext: 0 } };
  }

  /** Transferência 90° do robô 01 (correias pop-up entre os roletes) — rejeitos passam reto. */
  buildTransfer(x, z) {
    const g = new THREE.Group();
    g.position.set(x, this.S.top, z);
    this.root.add(g);
    box(g, WIDE + 0.12, 0.14, WIDE + 0.12, 'stainless', 0, -0.1, 0);
    for (let k = 0; k < 4; k++) box(g, 0.04, 0.02, WIDE - 0.06, 'rubber', -0.21 + k * 0.14, -0.012, 0, { cast: false });
    box(g, 0.28, 0.24, 0.2, 'motorGray', 0, -0.26, WIDE / 2 + 0.16);
    mergeStatic(g, { name: 'xfer-r01' });
  }

  /** Módulo desviador do sorter (rodas pop-up anguladas), sensor e torre. */
  buildDiverter(at, top) {
    const g = new THREE.Group();
    g.position.set(at.x, top, at.z);
    this.root.add(g);
    const W = WIDE;
    box(g, 0.95, 0.16, W + 0.12, 'stainless', 0, -0.1, 0);
    sorterWheels(g);
    // acionamento das rodas (eixos de giro por correia dentada) encostado no quadro, lado das células
    box(g, 0.3, 0.3, 0.22, 'steelPainted', 0.0, -0.17, -(W / 2 + 0.17));
    cyl(g, 0.07, 0.22, 'motorGray', 0.0, -0.26, -(W / 2 + 0.17), { rz: Math.PI / 2, segments: 16 });
    this.sensor = new IndustrialSensor({
      id: 'S46', type: 'photoelectric', parent: g, description: 'Leitura de caixa no sorter (direciona robô 01 / robô 02)',
      position: V(-0.3, 0.12, W / 2 + 0.07), yaw: Math.PI / 2, beamLength: W + 0.14, mount: { drop: 0.14, reach: 0.03 },   // lente e refletor para o lado da esteira (−Z)
    });
    mergeStatic(g, { name: 'diverter' });

    this.interactable = new Interactable({
      id: this.id, name: this.name, kind: 'sorter', parent: g, size: [1.4, 1.2, 1.2], offset: [0, 0.4, 0], panelOffset: [0, 1.7, 0],
      getInfo: () => this.getInfo(),
    });
  }

  getInfo() {
    const s = ctx.state.state;
    const run = s === SystemState.RUNNING;
    const onLine = this.lines.reduce((a, l) => a + l.boxes.length, 0);
    const stock = this.floors.map((F) => F.lanes.map((l) => l.boxes.length).join(' · ')).join(' | ');
    return {
      title: this.name,
      status: run ? 'OPERACIONAL' : StateLabels[s],
      statusColor: run ? '#33d17a' : s === SystemState.EMERGENCY_STOP || s === SystemState.FAULT ? '#ff4d4d' : '#ffb020',
      rows: [
        ['FLUXO', `${this.floors.length * 8} ENTRADAS (${this.floors.length} ANDAR${this.floors.length > 1 ? 'ES' : ''}) → SORTER → MOSAICO`],
        ['ALTURA', `${this.height.toFixed(2)} m (sobre o mezanino)`],
        ['ESTOQUE NAS ENTRADAS', stock],
        ['CAIXAS NA LINHA', String(onLine)],
        ...Object.values(this.cells).map((c) => [`→ ${c.def.robot.name}`, String(this.diverted[c.id] ?? 0)]),
        ['PALETIZAÇÃO MANUAL', `${this.rejected} (paletes fechados ${this.station?.closed ?? 0})${this.rejectFull ? ' · ÁREA CHEIA' : ''}`],
        ['ZONAS', this.zoneSummary()],
        ['TRAVAMENTOS RESOLVIDOS', String(this.deadlocks)],
      ],
    };
  }

  /** Resumo dos estados das zonas (ex.: "12 TRANSPORTANDO · 8 ACUMULANDO"). */
  zoneSummary() {
    const n = {};
    for (const l of this.lines) if (l.zoneState) n[l.zoneState] = (n[l.zoneState] ?? 0) + 1;
    return Object.entries(n).map(([k, v]) => `${v} ${k}`).join(' · ');
  }

  update(dt, running, time) {
    // de jusante para montante: cada linha libera espaço antes de a anterior transferir
    this.floorReject.update(dt, running);
    this.incline.update(dt, running);
    this.rejectRun.update(dt, running);
    for (const o of Object.values(this.org)) o.update(dt, running);
    for (let i = this.topRows.length - 1; i >= 0; i--) this.topRows[i].update(dt, running);
    this.mainLine.update(dt, running);
    this.merge.update(dt, running);
    this.rejectJoin.update(dt, running);
    for (const F of this.floors) {
      F.ramp?.update(dt, running);
      for (let k = F.collector.length - 1; k >= 0; k--) if (F.f) F.collector[k].update(dt, running);
      if (!F.f) for (const c of F.collector) c.update(dt, running);
      F.bypass?.update(dt, running);
      for (const l of F.lanes) l.update(dt, running);
      for (let k = F.infeed.length - 1; k >= 0; k--) F.infeed[k].update(dt, running);
      F.pre?.update(dt, running);
    }
    if (running) {
      this.rejectTimer = (this.rejectTimer ?? 0) + dt;
      if (this.rejectTimer >= (this.S.rejectInterval ?? 12)) {
        this.rejectTimer = 0;
        // rejeito só entra com lugar garantido na rota de rejeitos (senão pararia na linha superior e
        // travaria o robô 01): área cheia → rejeitos retidos + alarme, a produção segue
        const full = this.rejectsInFlight() >= this.rejectCapacity();
        if (!full) this.rejectDue = true;
        if (full && !this.rejectFull) ctx.state.log?.('PALETIZAÇÃO MANUAL: área cheia — aguardando o operador (novas caixas retidas)');
        this.rejectFull = full;
      }
      this.release();
      this.organize();
      this.watchdog(dt);

    }
    this.station.update(dt, running);
    this.animateCylinders(dt);
    if (this.flash > 0) this.flash -= dt;
    this.sensor.setDetected(this.flash > 0);
  }

  /**
   * VIGIA DE TRAVAMENTO (a cada 0,5 s, barato): zona BLOQUEADA há mais de 3 s em que as caixas se
   * bloqueiam em ciclo (A espera B … e B espera A) → recuperação segura: a caixa de menor progresso
   * recua alguns centímetros pela própria linha e cede a passagem; nada é teleportado nem sobreposto.
   * Esperas legítimas (ponto de espera, batente, mesa ocupada) não são BLOQUEADO e não são tocadas.
   */
  watchdog(dt) {
    this.wdT = (this.wdT ?? 0) + dt;
    if (this.wdT < 0.5) return;
    this.wdT = 0;
    for (const l of this.lines) {
      if (l.zoneState !== ZoneState.BLOCKED || l.stillFor < 3) {
        l.wdAlarm = false;
        continue;
      }
      // bloqueio longo sem ciclo (caixa de outra zona invadindo esta): alarme único no registro
      if (l.stillFor > 10 && !l.wdAlarm) {
        l.wdAlarm = true;
        const by = l.boxes.find((b) => b.blockedBy)?.blockedBy;
        ctx.state.log?.(`${l.id}: zona BLOQUEADA há ${l.stillFor.toFixed(0)} s${by?.onConveyor ? ` por caixa em ${by.onConveyor.id}` : ''}`);
      }
      for (const b of l.boxes) {
        const o = b.blockedBy;
        if (!o) continue;
        let x = o;
        for (let n = 0; x && x !== b && n < 4; n++) x = x.blockedBy;
        if (x !== b) continue;   // fila comum (a caixa da frente vai andar): não é travamento
        const pair = [b, o].sort((p, q) => (p.s ?? 0) - (q.s ?? 0));
        if (pair.some((y) => y.onConveyor?.backOff?.(y))) {
          this.deadlocks += 1;
          ctx.state.log?.(`${l.id}: travamento entre caixas resolvido (recuo controlado)`);
        }
        break;
      }
    }
  }

  /**
   * Mosaico: a caixa gira na mesa giratória até a orientação do seu lugar no padrão e depois é
   * deslocada lateralmente até a coluna desse lugar (a mesa de camada só a empurra para a frente).
   */
  organize() {
    for (const [id, line] of Object.entries(this.org)) {
      const L = line.path.length;
      const sh = this.shifters[id];
      let push = 0;
      for (const b of line.boxes) {
        const slot = b.job?.tableSlots[b.slotIndex];
        const Z = mosaicZones(L);
        b.extraYaw = (b.targetYaw ?? 0) * THREE.MathUtils.smoothstep(b.s, Z.r0, Z.r1);
        const k = THREE.MathUtils.smoothstep(b.s, Z.s0, Z.s1);
        b.lateral = (slot ? slot.z : 0) * k;
        if (k > 0 && k < 1 && slot) push = slot.z;
      }
      // deslocador do lado oposto ao destino estende acompanhando a caixa
      sh.leftTarget = push < -0.01 ? Math.min(1, Math.abs(push) / 0.5) : 0;
      sh.rightTarget = push > 0.01 ? Math.min(1, push / 0.5) : 0;
      sh.liftTarget = Math.abs(push) > 0.01 ? 1 : 0;
    }
  }

  animateCylinders(dt) {
    const k = Math.min(1, dt * 8);
    const set = (c, target) => {
      c.ext += (target - c.ext) * k;
      c.rod.position.x = c.stroke * c.ext;
    };
    // desviadores: estendem quando a caixa da alimentação está sendo desviada para a sua entrada
    for (const F of this.floors) {
      F.infeed.forEach((seg, j) => {
        const k = this.order[j];
        const b = seg.boxes[0];
        const active = b && !b.reject && !b.release && b.lane === k && b.s > seg.path.length - 0.35;
        set(F.diverters[k], active ? 1 : 0);
      });
      F.stoppers.forEach((c, i) => {
        // batente pelo ESTADO: baixo enquanto houver caixa liberada nesta entrada (desce na hora; sobe suave
        // depois que ela saiu para o coletor) — nunca sobe por dentro de uma caixa
        if (F.lanes[i].boxes.some((b) => b.release)) { c.ext = 0; c.rod.position.x = 0; } else set(c, 1);
      });
    }
    if (this.rejFlash > 0) this.rejFlash -= dt;
    set(this.rejectCyl, 0);   // comporta recolhida sob a esteira: as caixas da entrada 8 passam por cima
    for (const sh of Object.values(this.shifters)) {
      set(sh.left, sh.leftTarget ?? 0);
      set(sh.right, sh.rightTarget ?? 0);
      set(sh.sep, 0);
      sh.up.ext += ((sh.liftTarget ?? 0) - sh.up.ext) * k;
      sh.lift.position.y = 0.014 * sh.up.ext;          // correias pop-up sobem acima dos roletes
    }
  }
}
