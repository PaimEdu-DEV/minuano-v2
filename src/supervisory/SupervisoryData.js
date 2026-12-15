import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { RobotState } from '../robots/RobotArm.js';

const SAMPLE = 2;        // amostragem da linha do tempo (s de simulação)
const KEEP = 900;        // amostras guardadas (30 min de simulação)
const BIN = 120;         // período do histórico de caixas / paletes (s)
const SPEED_WIN = 300;   // janela da velocidade atual (5 min)
const two = (n) => String(n).padStart(2, '0');

/** Estado da célula para a linha do tempo: código + cor (mesma legenda da tela). */
export const STATES = {
  run: { label: 'Operando', color: '#1f9d55' },
  idle: { label: 'Aguardando', color: '#c9cfd8' },
  stop: { label: 'Parado', color: '#8b95a3' },
  manual: { label: 'Manual', color: '#3b82f6' },
  door: { label: 'Porta aberta', color: '#e0662f' },
  estop: { label: 'Emergência ativa', color: '#c62828' },
};

/** Acumuladores de produção (um por célula e um geral). */
const acc = () => ({ boxes: 0, boxTimes: [], bins: [], run: 0, down: 0, failures: 0, downNow: false, pallets: 0 });

/**
 * DADOS DO SUPERVISÓRIO, lidos da simulação e separados POR CÉLULA (com o consolidado da planta):
 * caixas paletizadas (evento layer:placed), paletes concluídos, estados amostrados no tempo, falhas
 * (emergências) para MTBF / MTTR / disponibilidade, ocupação das esteiras e produtos em produção.
 * Só os códigos de identificação (OP, FA, lote) são fictícios — marcados como demonstração.
 */
export class SupervisoryData {
  constructor({ cells, sorter, simTime }) {
    this.cells = cells;
    this.sorter = sorter;
    this.simTime = simTime;
    this.all = acc();
    this.per = cells.map(() => acc());
    this.products = new Map();       // sku → linha da tabela (com totais por célula)
    this.lastCount = new Map();      // palete → caixas já contadas
    this.timeline = cells.map(() => []);
    this.events = [];                // { t, color, cell } marcas da linha do tempo
    this.next = 0;
    ctx.bus.on('layer:placed', (e) => this.onLayer(e));
    ctx.bus.on('estop:changed', ({ cellId, on }) => { if (on) this.mark('#c62828', this.cells.findIndex((c) => c.id === cellId)); });
    ctx.bus.on('state:changed', ({ state }) => {
      if (state === SystemState.EMERGENCY_STOP || state === SystemState.FAULT) this.mark('#c62828', -1);
      else if (state === SystemState.STOPPED) this.mark('#8b95a3', -1);
    });
  }

  /** Acumulador da seleção (null = planta inteira). */
  of(sel) {
    return sel === null || sel === undefined ? this.all : this.per[sel];
  }

  bin(a, t) {
    const i = Math.floor(t / BIN);
    while (a.bins.length <= i) a.bins.push({ boxes: 0, pallets: 0 });
    return a.bins[i];
  }

  mark(color, cell) {
    this.events.push({ t: this.simTime(), color, cell });
    if (this.events.length > 200) this.events.shift();
  }

  product(sku) {
    if (!this.products.has(sku)) {
      const n = this.products.size + 1;
      this.products.set(sku, {
        n, op: `OP-DEMO-${String(4100 + n * 7)}`, fa: `FA-${two(n)}.0${n}`, name: `Produto Exemplo ${two(n)}`, lot: `LT-${two(n)}-${String(1000 + n * 37)}`,
        by: this.cells.map(() => ({ boxes: 0, pallets: 0 })),
      });
    }
    return this.products.get(sku);
  }

  onLayer({ cell, pallet, count }) {
    const i = this.cells.findIndex((k) => k.id === cell);
    const n = count - (this.lastCount.get(pallet) ?? 0);
    this.lastCount.set(pallet, count);
    if (n <= 0 || i < 0) return;
    const t = this.simTime();
    for (const a of [this.all, this.per[i]]) {
      a.boxes += n;
      for (let k = 0; k < n; k++) a.boxTimes.push(t);
      this.bin(a, t).boxes += n;
    }
    const pal = this.cells[i].carousel.palletPositions.find((p) => p.pallet?.id === pallet)?.pallet;
    if (pal?.sku) {
      const b = this.product(pal.sku).by[i];
      b.boxes += n;
      if (count >= pal.capacity) b.pallets += 1;
    }
  }

  /** Estado atual da célula (código de STATES). */
  cellState(c) {
    const s = ctx.state.state;
    if (c.fence?.door?.isOpen) return 'door';
    if (s === SystemState.EMERGENCY_STOP || c.estopLatched) return 'estop';
    if (s === SystemState.MANUAL) return 'manual';
    if (s !== SystemState.RUNNING) return 'stop';
    return c.robot.state !== RobotState.IDLE || c.carousel.isRotating ? 'run' : 'idle';
  }

  update() {
    const t = this.simTime();
    if (t < this.next) return;
    const dt = this.next ? SAMPLE : 0;
    this.next = t + SAMPLE;
    const running = ctx.state.state === SystemState.RUNNING;
    let anyDown = false, anyRun = false;
    this.cells.forEach((c, i) => {
      const s = this.cellState(c), a = this.per[i], tl = this.timeline[i];
      tl.push(s);
      if (tl.length > KEEP) tl.shift();
      // disponibilidade: tempo em falha (emergência) contra o tempo em produção
      const down = s === 'estop';
      if (down && !a.downNow) a.failures += 1;
      a.downNow = down;
      if (down) a.down += dt; else if (running) a.run += dt;
      anyDown ||= down;
      anyRun ||= !down && running;
      // paletes concluídos (saíram da célula)
      const p = c.controller.palletsProduced ?? 0;
      if (p > a.pallets) { this.bin(a, t).pallets += p - a.pallets; this.bin(this.all, t).pallets += p - a.pallets; }
      a.pallets = p;
      while (a.boxTimes.length && a.boxTimes[0] < t - SPEED_WIN) a.boxTimes.shift();
    });
    const g = this.all;
    if (anyDown && !g.downNow) g.failures += 1;
    g.downNow = anyDown;
    if (anyDown) g.down += dt; else if (anyRun) g.run += dt;
    g.pallets = this.per.reduce((s, a) => s + a.pallets, 0);
    while (g.boxTimes.length && g.boxTimes[0] < t - SPEED_WIN) g.boxTimes.shift();
  }

  /** Indicadores do topo (sel = índice da célula ou null para a planta). */
  kpis(sel = null) {
    const a = this.of(sel), t = this.simTime();
    const win = Math.min(SPEED_WIN, Math.max(t, 1)), total = a.run + a.down, f = a.failures;
    return {
      speed: win < 20 ? null : Math.round((a.boxTimes.length * 3600) / win),
      boxes: a.boxes,
      pallets: a.pallets,
      mtbf: f ? a.run / f : null,
      mttr: f ? a.down / f : null,
      availability: total > 0 ? (100 * a.run) / total : null,
    };
  }

  bins(sel = null) {
    return this.of(sel).bins;
  }

  /** Linhas da tabela de produtos (filtradas pela célula, se houver seleção). */
  rows(sel = null) {
    const out = [];
    for (const p of this.products.values()) {
      const idx = sel === null ? p.by.map((_, i) => i) : [sel];
      const boxes = idx.reduce((s, i) => s + p.by[i].boxes, 0), pallets = idx.reduce((s, i) => s + p.by[i].pallets, 0);
      if (!boxes) continue;
      out.push({ ...p, cells: idx.filter((i) => p.by[i].boxes).map((i) => this.cells[i].def.robot.id.replace('R', 'C')), boxes, pallets });
    }
    return out.sort((a, b) => b.boxes - a.boxes);
  }

  /** Ocupação das esteiras (caixas por trecho): manual + uma esteira de organização por célula. */
  stages() {
    const out = this.cells.map((c, i) => ({ id: `E${i + 1}`, name: c.def.robot.id.replace('R', 'C'), n: this.sorter?.org?.[c.id]?.boxes.length ?? 0 }));
    out.unshift({ id: 'E0', name: 'Pulmões', n: this.sorter?.lanes?.reduce((n, c) => n + c.boxes.length, 0) ?? 0 });
    return out;
  }
}
