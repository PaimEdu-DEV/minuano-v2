import * as THREE from 'three';
import { industrialConfig, deg } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { V } from '../scene/Prims.js';
import { Conveyor } from '../conveyors/Conveyor.js';
import { PalletConveyor } from '../conveyors/PalletConveyor.js';
import { CarouselPalletizer } from '../carousel/CarouselPalletizer.js';
import { RobotArm } from '../robots/RobotArm.js';
import { Pallet } from '../pallets/Pallet.js';
import { PalletMagazine } from '../pallets/PalletMagazine.js';
import { SafetyFence } from '../safety/SafetyFence.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { OperatorStation } from './OperatorStation.js';
import { ElectricalPanel } from './ElectricalPanel.js';
import { CellController } from '../systems/CellController.js';
import { getSkuAssets } from '../products/Box.js';
import { computePattern } from '../pallets/PalletPattern.js';
import { ctx } from '../systems/AppContext.js';
import { mergeStatic } from '../systems/Optimizer.js';

const pad = (n) => `S${String(n).padStart(2, '0')}`;

/**
 * Célula de paletização completa:
 *   transportador de caixas → robô → carrossel (8 posições) → saída de paletes
 *   + magazine/entrada de vazios, cerca, porta, emergências, IHM, quadro elétrico, torre.
 */
export class IndustrialCell {
  constructor({ def, index, parent }) {
    this.def = def;
    this.id = def.id;
    this.name = def.name;
    this.root = new THREE.Group();
    this.root.name = def.id;
    parent.add(this.root);
    this.nameLabel = { key: `cell:${def.id}`, lines: [def.name], opts: { width: 512, height: 64, bg: '#1d3b2a', fg: '#fff', font: 'bold 40px Arial' } };

    // Numeração de sensores: célula 01 → S01..S17, célula 02 → S21..S37
    const b = index * 20;
    const ids = {
      entry: pad(b + 1), accumulation: pad(b + 2), pick: pad(b + 3), index: pad(b + 4), door: pad(b + 5),
      curtainIn: pad(b + 6), curtainOut: pad(b + 7), outfeedEnd: pad(b + 8), magazine: pad(b + 9),
      positions: Array.from({ length: 8 }, (_, i) => pad(b + 10 + i)),
    };
    this.sensorIds = ids;

    // plano de produção (lotes de SKU por palete) — garante carga homogênea por palete
    this.skuPlan = { list: def.skus, idx: 0, remaining: 0, sku: def.skus[0] };

    this.carousel = new CarouselPalletizer({ cell: this, def: def.carousel, parent: this.root, sensorIds: ids });
    this.robot = new RobotArm({ ...def.robot, parent: this.root, carouselName: this.carousel.name });
    this.conveyor = new Conveyor({ def: def.boxConveyor, parent: this.root, cellName: def.name, skuProvider: () => this.nextSku(), sensorIds: ids });

    this.infeed = new PalletConveyor({ id: def.palletInfeed.id, name: `ENTRADA DE PALETES ${def.palletInfeed.id}`, from: def.palletInfeed.from, to: def.palletInfeed.to, parent: this.root });
    this.outfeed = new PalletConveyor({
      id: def.palletOutfeed.id, name: `SAÍDA DE PALETES ${def.palletOutfeed.id}`, from: def.palletOutfeed.from, to: def.palletOutfeed.to, parent: this.root,
      sensor: (g, L, W, top) => {
        this.outfeedSensor = new IndustrialSensor({
          id: ids.outfeedEnd, type: 'pallet', parent: g, description: 'Palete completo na área de retirada',
          position: V(L / 2 - 0.55, top + 0.12, W / 2 + 0.08), yaw: Math.PI / 2,
        });
      },
    });
    const inDir = this.infeed.theta;
    this.magazine = new PalletMagazine({
      id: `${def.palletInfeed.id}-MAG`, parent: this.root, position: V(def.palletInfeed.magazineAt.x, 0, def.palletInfeed.magazineAt.z), yaw: -inDir, sensorId: ids.magazine,
    });

    this.fence = new SafetyFence({ cellId: def.id, cellName: def.name, fence: def.fence, parent: this.root, sensorIds: ids });
    this.curtainIn = this.fence.lightCurtains.find((s) => s.id === ids.curtainIn);
    this.curtainOut = this.fence.lightCurtains.find((s) => s.id === ids.curtainOut);

    this.controller = new CellController(this);
    this.operator = new OperatorStation({ cell: this, parent: this.root, position: V(def.operatorStation.x, 0, def.operatorStation.z), yaw: def.operatorStation.yaw ?? 0 });
    this.panel = new ElectricalPanel({ cell: this, def: def.electricalPanel, parent: this.root });

    this.initialState();
    // fusão final de tudo o que restou estático na célula (placas, torres, suportes...)
    mergeStatic(this.root, { name: def.id });
  }

  get manualTask() {
    return this.controller.manualTask;
  }
  runManual(gen) {
    this.controller.runManual(gen);
  }

  /** Próximo SKU que entra na linha (lotes de 1 palete por SKU, alternando a lista da célula). */
  nextSku() {
    const p = this.skuPlan;
    if (p.remaining <= 0) {
      p.sku = p.list[p.idx % p.list.length];
      p.idx += 1;
      p.remaining = this.capacityOf(p.sku);
    }
    p.remaining -= 1;
    return p.sku;
  }

  capacityOf(sku) {
    const { def } = getSkuAssets(sku);
    const P = industrialConfig.pallet;
    return computePattern(P.length, P.width, def.size, industrialConfig.products.layersPerPallet).slots.length;
  }

  /**
   * Estado inicial coerente com o fluxo (sentido de produção a partir da estação do robô):
   *   k=0 robô (carregando) · k=1..3 completos aguardando saída · k=4 saída · k=5 vazio
   *   k=6 entrada (palete vazio recebido) · k=7 vazio aguardando
   */
  initialState() {
    const car = this.carousel;
    const occupied = this.def.carousel.initialOccupied;
    const plan = occupied >= 6 ? [0, 1, 2, 3, 6, 7] : [0, 1, 2, 6, 7];
    const rel = (k) => car.palletPositions[(8 - k) % 8];
    const firstSku = this.def.skus[0];
    const altSku = this.def.skus[this.def.skus.length - 1];
    for (const k of plan) {
      const pos = rel(k);
      const pallet = new Pallet();
      if (k >= 1 && k <= 3) {
        pallet.assignSku(k === 3 ? altSku : firstSku);
        pallet.fill(pallet.capacity);
      } else if (k === 0) {
        pallet.assignSku(firstSku);
        pallet.fill(pallet.capacity - 5);
        pos.loading = true;
      }
      pos.setPallet(pallet);
    }
    // o plano de SKU continua o palete parcial do robô
    const robotPallet = rel(0).pallet;
    this.skuPlan.sku = firstSku;
    this.skuPlan.idx = 1;
    this.skuPlan.remaining = robotPallet.capacity - robotPallet.loadCount;
    this.conveyor.prefill(3);
  }

  start() {
    this.controller.start();
  }

  update(dt, time) {
    const running = ctx.state.autoMotionAllowed;
    this.conveyor.update(dt, running);
    this.controller.update(dt);
    this.carousel.update(dt);
    this.infeed.update(dt);
    this.outfeed.update(dt);
    this.fence.door?.update(dt);
    this.operator.update(dt, time);
    this.panel.update(dt, time);
  }

  /** Resumo (para supervisório / debug). */
  snapshot() {
    return {
      id: this.id,
      carousel: { id: this.carousel.id, state: this.carousel.state, occupied: this.carousel.occupiedCount, positions: this.carousel.palletPositions.map((p) => p.toJSON()) },
      robot: { id: this.robot.id, state: this.robot.state, cycles: this.robot.cycles },
      conveyor: { id: this.conveyor.id, boxes: this.conveyor.boxes.length, running: this.conveyor.running },
      palletsProduced: this.controller.palletsProduced,
    };
  }
}
