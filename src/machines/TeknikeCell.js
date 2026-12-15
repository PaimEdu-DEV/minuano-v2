import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { cellLayout } from '../config/cellLayout.js';
import { LAYOUT_TOOLS } from '../config/plant.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { V } from '../scene/Prims.js';
import { OfficialCarousel, OFFICIAL_GEOMETRY } from '../carousel/OfficialCarousel.js';
import { PalletizerController } from '../palletizer/PalletizerController.js';
import { LayerFormingTable } from '../conveyors/LayerFormingTable.js';
import { PalletConveyor } from '../conveyors/PalletConveyor.js';
import { StationLift } from '../conveyors/ScissorLift.js';
import { Pallet } from '../pallets/Pallet.js';
import { PalletMagazine } from '../pallets/PalletMagazine.js';
import { palletPattern, PALLET_PATTERNS } from '../pallets/PalletPattern.js';
import { SafetyFence } from '../safety/SafetyFence.js';
import { OperatorStation } from './OperatorStation.js';
import { ElectricalPanel } from './ElectricalPanel.js';
import { LayerCellController } from '../systems/LayerCellController.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';

const pad = (n) => `S${String(n).padStart(2, '0')}`;
const SKUS = industrialConfig.products.skus;

/** Produto paletizável: caixa real + padrão oficial de camada + nº de camadas por palete. */
export function makeProduct({ sku, pattern }) {
  const def = SKUS[sku];
  const layers = Math.max(2, Math.round(cellLayout.products.stackHeight / def.size[2]));
  return { sku, pattern, code: def.code, label: def.label, size: def.size, layers, palletPattern: palletPattern(pattern, def.size, layers) };
}

let jobSerial = 0;

/**
 * CÉLULA DE PALETIZAÇÃO TEKNIKE (instância do modelo oficial)
 *
 *   LINHA DE CAIXAS → ORGANIZAÇÃO → MESA DE CAMADA (padrão oficial) → ROBÔ (garra de camada)
 *   → PALETE no CARROSSEL (8 posições) → SAÍDA LATERAL → ÁREA FINAL  ·  MAGAZINE → ENTRADA DE VAZIOS
 *
 * Cada palete recebe UM produto (sequência `cellLayout.products[célula]`); as camadas são pedidas à
 * linha de caixas na ordem em que serão formadas na mesa.
 */
export class TeknikeCell {
  constructor({ def, index, parent, asset, lateral }) {
    this.def = def;
    this.id = def.id;
    this.name = def.name;
    this.root = new THREE.Group();
    this.root.name = def.id;
    parent.add(this.root);
    this.lateral = lateral;
    this.nameLabel = { key: `cell:${def.id}`, lines: [def.name], opts: { width: 512, height: 64, bg: '#1d3b2a', fg: '#fff', font: 'bold 40px Arial' } };

    const b = index * 20;
    const ids = {
      entry: pad(b + 1), accumulation: pad(b + 2), pick: pad(b + 3), index: pad(b + 4), door: pad(b + 5),
      curtainIn: pad(b + 6), curtainOut: pad(b + 7), outfeedEnd: pad(b + 8), magazine: pad(b + 9),
      positions: Array.from({ length: 8 }, (_, i) => pad(b + 10 + i)),
      layer: pad(b + 18),
    };
    this.sensorIds = ids;

    // produtos (um por palete, em sequência) e cursor das camadas a formar
    this.products = cellLayout.products[def.id].map(makeProduct);
    this.cursor = { pi: 0, layer: 0 };
    this.req = { job: null, left: 0, newProduct: false };
    this.outstanding = 0; // caixas liberadas pela linha que ainda não chegaram à mesa
    this.lost = [];       // caixas desviadas durante a emergência da célula: pedidas de novo, antes das demais

    // modelo oficial (instância) → carrossel de 8 posições + robô
    const official = asset.createInstance();
    this.carousel = new OfficialCarousel({
      cell: this, parent: this.root, sensorIds: ids,
      def: { ...def.carousel, official, officialAsset: asset },
    });
    this.robot = new PalletizerController({
      id: def.robot.id, name: def.robot.name, instance: official, carouselName: this.carousel.name, parent: this.carousel.root, toolId: def.robot.toolId,
    });

    // mesa de camada no nível da linha aérea (alimentada pela esteira de organização — ver connectFeed)
    this.pickTable = new LayerFormingTable({
      id: `${def.id}-LT`, name: `MESA DE CAMADA ${def.id.slice(-2)}`, parent: this.root,
      center: def.pickTable, heading: def.pickTable.yaw, top: cellLayout.boxLine.top, feed: null, sensorId: ids.layer, supportY: cellLayout.mezzanine.height,
      scoop: LAYOUT_TOOLS.has(def.robot.toolId),   // garra de cortina: mesa rente para a pá entrar de lado
    });
    this.pickTable.onTake = () => { this.outstanding = Math.max(0, this.outstanding - 1); };
    this.jobQueue = [];   // camadas já pedidas à linha, na ordem em que a mesa vai formá-las
    this.pickTable.nextJob = () => this.jobQueue.shift() ?? null;

    // entrada de paletes vazios (piso; altura de transferência = base do palete no carrossel oficial)
    const top = OFFICIAL_GEOMETRY.rollerTopHeight;
    this.infeed = new PalletConveyor({ id: def.palletInfeed.id, name: `ENTRADA DE PALETES ${def.palletInfeed.id}`, from: def.palletInfeed.from, to: def.palletInfeed.to, parent: this.root, top });
    this.magazine = new PalletMagazine({
      cellId: def.id,
      id: `${def.palletInfeed.id}-MAG`, parent: this.root, position: V(def.palletInfeed.magazineAt.x, 0, def.palletInfeed.magazineAt.z),
      yaw: -this.infeed.theta, sensorId: ids.magazine, top,
    });
    // saída: transportador de roletes da estação de saída do carrossel até a linha LATERAL (o palete rola
    // sobre ele — não atravessa o vão no ar)
    const po = def.palletOutfeed;
    this.outfeed = new PalletConveyor({ id: po.id, name: `SAÍDA DE PALETES ${po.id}`, from: po.from, to: po.to, parent: this.root, top });
    // TESOURAS nas estações de ENTRADA e SAÍDA do carrossel (no lugar do motor do mecanismo de carga e
    // descarga): duas unidades compactas entre os trilhos da posição, que sobem pela abertura e erguem o palete
    this.stationLifts = {};
    for (const [k, conv] of [['infeed', this.infeed], ['outfeed', this.outfeed]]) {
      const v = new THREE.Vector3();
      this.carousel.positionAt(k).anchor.getWorldPosition(v);
      this.root.worldToLocal(v);
      this.stationLifts[k] = [-0.2, 0.2].map((lat) => new StationLift({ parent: this.root, center: v, theta: conv.theta, lateral: lat, rest: top - 0.1 }));
    }
    // transferência para a linha LATERAL comum às duas células
    this.outfeedSensor = lateral.addTransfer(def.id, def.palletOutfeed.pickupAt.x, ids.outfeedEnd);

    this.fence = new SafetyFence({ cellId: def.id, cellName: def.name, fence: def.fence, parent: this.root, sensorIds: ids });
    if (this.fence.door) this.fence.door.onToggle = (open) => this.onDoor(open);
    this.curtainIn = this.fence.lightCurtains.find((s) => s.id === ids.curtainIn);
    this.curtainOut = this.fence.lightCurtains.find((s) => s.id === ids.curtainOut);

    // EMERGÊNCIA DA CÉLULA (botão da IHM): trava só esta célula; RESET da IHM (ou o geral) rearma
    this.estopLatched = false;
    this.robot.cellHalted = this.carousel.cellHalted = () => this.estopLatched;
    ctx.bus.on('system:reset', () => this.resetEstop('RESET geral'));
    this.controller = new LayerCellController(this);
    this.conveyor = { running: false, boxes: [] }; // substituído pela esteira de organização em connectFeed()
    this.operator = new OperatorStation({ cell: this, parent: this.root, position: V(def.operatorStation.x, def.operatorStation.y ?? 0, def.operatorStation.z), yaw: def.operatorStation.yaw ?? 0 });
    // quadro elétrico só nas células que o têm (os quadros não se repetem com a planta)
    this.panel = def.electricalPanel ? new ElectricalPanel({ cell: this, def: def.electricalPanel, parent: this.root }) : null;

    const vc=def.carousel.center, rr=def.carousel.geometry?.platformRadius??3.38;
    layoutAudit.rect(`${def.id}-carousel`,'carousel',vc.x-rr,vc.z-rr,vc.x+rr,vc.z+rr,0,0.8,{cell:def.id});
    layoutAudit.capture(this.pickTable.root,`${def.id}-table`,'table',{cell:def.id});
    layoutAudit.capture(this.infeed.root,def.palletInfeed.id,'palletConveyor',{cell:def.id,infeed:true});
    layoutAudit.capture(this.outfeed.root,def.palletOutfeed.id,'palletConveyor',{cell:def.id});
    this.initialState();
    mergeStatic(this.root, { name: def.id });
    this.root.traverse((m) => {
      if (m.isMesh && [].concat(m.material).some((x) => x?.name?.startsWith('CGP0059_003Material25'))) m.visible = false;
    });
  }

  /** Conecta a esteira de organização que abastece a mesa de camada desta célula. */
  connectFeed(conveyor) {
    this.pickTable.feed = conveyor;
    this.conveyor = conveyor; // compatibilidade com IHM/painel
  }

  // ─────────────────────── camadas e pedidos de caixas ───────────────────────

  /** Próxima camada a formar (produto do palete correspondente, na ordem de produção). */
  nextJob() {
    const c = this.cursor;
    const product = this.products[c.pi];
    const pp = product.palletPattern;
    // ordem de enchimento da mesa: do batente (maior X) para a entrada
    const tableSlots = [...pp.layerSlots].sort((a, b) => b.x - a.x || a.z - b.z);
    jobSerial += 1;
    // INTERCALADO (Minuano): as camadas chegam em rodízio entre os SKUs — cada SKU tem o seu palete numa posição do
    // carrossel (8 posições em uso); o carrossel avança 1 posição por camada e o palete completo sai na vez dele
    if (this.def.interleave) {
      const layerOnPallet = this.slotLayer[c.pi];
      const job = { id: jobSerial, product, palletPattern: pp, tableSlots, capacity: pp.perLayer, half: pp.half, h: product.size[2], layerOnPallet };
      this.slotLayer[c.pi] = (layerOnPallet + 1) % product.layers;
      c.pi = (c.pi + 1) % this.products.length;
      return job;
    }
    const job = { id: jobSerial, product, palletPattern: pp, tableSlots, capacity: pp.perLayer, half: pp.half, h: product.size[2], layerOnPallet: c.layer };
    c.layer += 1;
    if (c.layer >= product.layers) {
      c.layer = 0;
      c.pi = (c.pi + 1) % this.products.length;
    }
    return job;
  }

  /** Próxima caixa que esta célula precisa (ou null se o buffer de caixas a caminho está cheio). */
  peekBoxRequest() {
    // reposição das caixas desviadas na emergência (mesma ordem das camadas: vêm antes das novas)
    if (this.lost.length) {
      if (this.outstanding >= this.boxBudget()) return null;
      return { sku: this.lost[0].sku, job: this.lost[0].job, newProduct: false };
    }
    if (this.req.left === 0) {
      const prev = this.req.job?.product;
      this.req.job = this.nextJob();
      this.req.left = this.req.job.capacity;
      this.jobQueue.push(this.req.job);
      this.req.newProduct = !!prev && prev !== this.req.job.product;
    }
    if (this.outstanding >= this.boxBudget()) return null;
    return { sku: this.req.job.product.sku, job: this.req.job, newProduct: this.req.newProduct && this.req.left === this.req.job.capacity };
  }

  /**
   * Quantas caixas esta célula pode ter a caminho (liberadas e ainda fora da mesa), pelo ESTADO REAL
   * a jusante — não por tempo:
   *   · fluxo normal (robô em automático e palete apto na estação, ou mesa ainda formando): camada em
   *     formação + a próxima camada → o transporte entre as entradas e a mesa fica cheio e o robô
   *     não espera;
   *   · saída bloqueada (camada pronta e robô sem poder pegar): só o que ainda cabe na mesa e na esteira
   *     de organização — as caixas aguardam na zona própria, sem parar a linha principal compartilhada.
   */
  boxBudget() {
    const t = this.pickTable;
    // lugares ainda livres na camada em formação (a caixa em transferência já saiu da conta)
    const tableNeeds = t.ready ? 0 : Math.max(0, (t.job ?? this.req.job).capacity - t.slots.length - (t.moving ? 1 : 0));
    let budget = tableNeeds + this.feedCapacity();
    // + uma camada inteira em trânsito só se o robô vai mesmo pegar a camada da mesa logo (palete apto
    //   na estação com lugar para ela) — perto da troca de palete/giro do carrossel não adianta caixas
    if (this.robotWillTake()) budget += this.req.job.capacity;
    return budget;
  }

  /** O robô consegue depositar a camada da mesa sem esperar o carrossel girar? (estado real) */
  robotWillTake() {
    if (!this.autoAllowed) return false;
    if (this.def.interleave) return true;   // as 8 posições têm paletes: sempre há palete para a próxima camada
    const pos = this.controller.loadTarget?.();
    if (!pos) return false;
    const p = pos.pallet;
    const per = (this.pickTable.job ?? this.req.job).capacity;
    const freeLayers = p.capacity > 0 ? Math.floor((p.capacity - p.loadCount) / per) : this.products[this.cursor.pi].layers;
    const pending = (this.robot.gripper.held.length ? 1 : 0) + (this.pickTable.job ? 1 : 0);
    return freeLayers > pending;
  }

  /**
   * Caixas que podem ficar PARADAS sem atrapalhar a outra célula: esteiras exclusivas desta célula entre
   * o sorter e a mesa (organização em mosaico; no robô 01 também a linha superior).
   */
  feedCapacity() {
    const s = this.req.job.product.size;
    const lines = this.boxLine?.dedicatedLines(this.id) ?? [this.pickTable.feed];
    return this.boxLine?.capacityOf(lines, s) ?? 2;
  }

  takeBoxRequest() {
    if (this.lost.length) this.lost.shift();
    else this.req.left -= 1;
    this.outstanding += 1;
  }

  /**
   * Caixas que serão pedidas com certeza, por tipo: resto da camada pedida + as 2 PRÓXIMAS camadas da
   * sequência real (respeita a troca de produto no fim do palete — não sobra estoque parado na entrada).
   */
  upcomingDemand() {
    const d = new Map();
    const add = (sku, n) => d.set(sku, (d.get(sku) ?? 0) + n);
    if (this.req.job) add(this.req.job.product.sku, this.req.left);
    for (const l of this.lost) add(l.sku, 1);
    let { pi, layer } = this.cursor;
    for (let i = 0; i < 2; i++) {
      const p = this.products[pi];
      add(p.sku, p.palletPattern.perLayer);
      if (++layer >= p.layers) {
        layer = 0;
        pi = (pi + 1) % this.products.length;
      }
    }
    return d;
  }

  /** Tipos de caixa que serão pedidos em breve (prioridade no abastecimento das 8 saídas). */
  upcomingSkus() {
    const a = this.req.job?.product.sku;
    const b = this.products[this.cursor.pi].sku;
    return a && a !== b ? [a, b] : [b];
  }

  get manualTask() {
    return this.controller.manualTask;
  }
  runManual(gen) {
    this.controller.runManual(gen);
  }

  newPallet() {
    return new Pallet();
  }

  /** Palete pronto de um produto (estado inicial / área final). */
  fullPallet(product) {
    const p = new Pallet();
    p.assignSku(product.sku, product.palletPattern);
    p.product = product;
    p.fill(p.capacity);
    return p;
  }

  /**
   * Estado inicial coerente com o fluxo (k = passos no sentido de produção a partir do robô):
   *   k0 robô (1 camada do 1º produto) · k1 completo aguardando saída · k2 saída · k3 vazio
   *   k4 entrada (palete vazio recebido) · k5..k7 vazios aguardando
   * A mesa de camada já está formando a 2ª camada do palete do robô.
   */
  /**
   * Estado inicial INTERCALADO: as 8 posições do carrossel com palete, cada um de um SKU (o do índice da vez) e
   * ESCALONADOS (7, 6, 5 … 0 camadas) — assim completam um de cada vez e a saída/entrada de paletes nunca para.
   * k = passos no sentido de produção a partir do robô: o palete em k recebe o SKU (k mod n).
   */
  initialInterleaved() {
    const car = this.carousel, n = this.products.length, rel = (k) => car.palletPositions[(8 - k) % 8];
    this.slotLayer = this.products.map(() => 0);
    for (let k = 0; k < 8; k++) {
      // o próximo SKU fica 1 posição À FRENTE: a rotação do carrossel (troca de paletes) não o traz de volta ao mesmo lugar
      // — cada camada cai 1–2 posições adiante da anterior e o braço varre o carrossel (antes: sempre na mesma posição)
      const s = ((k % n) + n) % n, product = this.products[s], layers = Math.max(0, product.layers - 1 - k);
      const pos = rel(k), p = new Pallet();
      if (layers > 0) {
        p.assignSku(product.sku, product.palletPattern);
        p.product = product;
        p.fill(product.palletPattern.perLayer * layers);
      }
      this.slotLayer[s] = layers;
      pos.loading = k === 0;
      pos.setPallet(p);
    }
    this.cursor = { pi: 0, layer: 0 };
    const job = this.nextJob();   // a camada do palete do robô (a última dele) já está formada na mesa
    this.pickTable.prefill(job.capacity, job);
    this.req = { job, left: 0, newProduct: false };
  }

  initialState() {
    if (this.def.interleave) return this.initialInterleaved();
    const car = this.carousel;
    const occ = this.def.carousel.initialOccupied;
    // k = passos no sentido de produção a partir do robô: robô (1ª camada) + vazios desde a entrada até o
    // robô; a saída (k1) começa livre — o palete cheio é liberado no mesmo giro em que completa
    const st = car.stations, kIn = Math.round(((((st.infeed - st.robot) * car.direction) / (Math.PI / 4)) % 8 + 8) % 8);
    const plan = kIn >= 1 ? [0, ...Array.from({ length: 8 - Math.max(kIn, 2) }, (_, j) => Math.max(kIn, 2) + j)] : (occ >= 6 ? [0, 1, 4, 5, 6, 7] : [0, 1, 4, 5, 6]);
    const rel = (k) => car.palletPositions[(8 - k) % 8];
    const first = this.products[0];
    const last = this.products[this.products.length - 1];
    for (const k of plan) {
      const pos = rel(k);
      let p;
      if (k === 1) p = this.fullPallet(last);
      else {
        p = new Pallet();
        if (k === 0) {
          p.assignSku(first.sku, first.palletPattern);
          p.product = first;
          // warmStart (Minuano): palete do robô já com todas as camadas menos a última → sai pronto em segundos
          p.fill(this.def.warmStart ? first.palletPattern.perLayer * (first.layers - 1) : first.palletPattern.perLayer);
          pos.loading = true;
        }
      }
      pos.setPallet(p);
    }
    this.cursor = { pi: 0, layer: this.def.warmStart ? first.layers - 1 : 1 };
    const job = this.nextJob();
    const n = this.def.warmStart ? job.capacity : Math.min(job.capacity - 1, 3);   // warmStart: última camada já formada na mesa
    this.pickTable.prefill(n, job);
    this.req = { job, left: job.capacity - n, newProduct: false };
  }

  start() {
    this.controller.start();
  }

  /** Movimento automático liberado para ESTA célula (linha em marcha e sem emergência da célula). */
  get autoAllowed() {
    return ctx.state.autoMotionAllowed && !this.estopLatched;
  }

  emergencyStop(source = 'IHM', msg = null) {
    if (this.estopLatched && !msg) return;
    this.estopLatched = true;
    ctx.state.cellEmergency(this.id, this.name, true, source, msg);
  }

  /** Porta da cerca aberta: para SÓ esta célula (como a emergência dela); fechar + RESET religa. */
  onDoor(open) {
    if (open) this.emergencyStop('porta', `PORTA ABERTA · ${this.name}`);
    else ctx.state.log(`${this.name}: porta fechada — RESET na IHM para religar`);
  }

  resetEstop(source = 'IHM') {
    if (!this.estopLatched) return true;
    if (this.fence.door?.isOpen) { ctx.state.log(`${this.name}: RESET negado — porta aberta`); return false; }
    this.estopLatched = false;
    ctx.state.cellEmergency(this.id, this.name, false, source);
    return true;
  }

  update(dt, time) {
    const running = this.controller.isAutoRunning();
    this.pickTable.update(dt, running);
    this.controller.update(dt);
    this.carousel.update(dt);
    this.infeed.update(dt);
    this.outfeed.update(dt);
    this.fence.door?.update(dt);
    this.operator.update(dt, time);
    this.panel?.update(dt, time);
  }

  snapshot() {
    const j = this.pickTable.job;
    return {
      id: this.id,
      carousel: { id: this.carousel.id, state: this.carousel.state, occupied: this.carousel.occupiedCount, positions: this.carousel.palletPositions.map((p) => p.toJSON()) },
      robot: { id: this.robot.id, state: this.robot.state, layers: this.robot.layers, boxes: this.robot.boxesMoved },
      layerTable: { ready: this.pickTable.ready, boxes: this.pickTable.slots.length, product: j?.product.code ?? null, pattern: j ? PALLET_PATTERNS[j.product.pattern].name : null },
      palletsProduced: this.controller.palletsProduced,
    };
  }
}
