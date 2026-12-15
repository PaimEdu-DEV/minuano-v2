import * as THREE from 'three';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { PalletConveyor } from './PalletConveyor.js';
import { RotoplatWrapper } from './RotoplatWrapper.js';
import { box, boxOn, cyl, V } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';

const SPEED = 0.25;   // m/s (mesma do transportador de paletes)
const GAP = 1.45;     // distância mínima entre centros de paletes na linha
const PICKUP_TIME = 5;// s até a empilhadeira retirar no fim da linha

/**
 * Linha de paletes completos do DWG (lado oeste, no piso, sob as mesas de camada elevadas):
 * cada carrossel solta o palete pela posição 5 num transferidor de corrente (TDP) → a linha corre para o
 * sul passando pelas duas células → ENVOLVEDORA de filme → saída para empilhadeira (TDP_SAIDA_EMPILHADEIRA).
 * Uma instância compartilhada; `forCell(def)` devolve a interface de "linha lateral" usada pelo CellController.
 */
export class WestPalletLine {
  constructor({ parent, x, z0, z1, wrapZ, top, rotoplat }) {
    Object.assign(this, { parent, x, z0, z1, wrapZ, top });
    this.items = [];        // { pallet, z, state: 'run'|'wrap'|'pickup', t }
    this.ports = new Map(); // cellId → { z, reserved }
    this.wrappedCount = 0;
    // roletes antes e depois da MESA GIRATÓRIA da envolvedora (a mesa tem os próprios roletes)
    const TT = 0.8;
    this.conveyor = new PalletConveyor({ id: 'TP-OESTE', name: 'LINHA DE PALETES COMPLETOS (OESTE)', from: { x, z: z0 }, to: { x, z: wrapZ - TT }, parent, top, width: 1.3 });
    this.exit = new PalletConveyor({ id: 'TP-OESTE-SAIDA', name: 'SAÍDA PARA EMPILHADEIRA', from: { x, z: wrapZ + TT }, to: { x, z: z1 }, parent, top, width: 1.3 });
    // ENVOLVEDORA Robopac Rotoplat (modelo do fornecedor): torre a leste, fora da projeção do mezanino
    this.wrapper = new RotoplatWrapper({ gltf: rotoplat, parent, x, z: wrapZ, top });
    this.sensor = new IndustrialSensor({ id: 'SP-ENV', type: 'pallet', parent, description: 'Presença de palete na envolvedora', position: V(x - 0.75, top + 0.12, wrapZ) });
  }

  /** Interface da linha lateral para uma célula (mesmo contrato da PalletLateralLine/EastPalletExit). */
  forCell(def) {
    const port = { z: def.palletOutfeed.pickupAt.z, reserved: false };
    this.ports.set(def.id, port);
    const line = this;
    return {
      get wrappedCount() { return 0; },
      addTransfer: (id, _x, sensorId) => new IndustrialSensor({ id: sensorId, type: 'pallet', parent: line.parent, description: 'Transferidor de corrente da saída do carrossel', position: V(line.x + 0.75, line.top + 0.12, port.z) }),
      canReceive: () => !port.reserved && !line.items.some((it) => Math.abs(it.z - port.z) < GAP + 0.05),
      reserve: () => { port.reserved = true; },
      accept: (pallet) => {
        port.reserved = false;
        line.parent.attach(pallet.group);
        pallet.group.position.set(line.x, line.top, port.z);
        line.items.push({ pallet, z: port.z, state: 'run', t: 0 });
      },
      update: () => {},
    };
  }

  /** Estado inicial (igual ao Minuano): 1 palete já na envolvedora (começa a envolver) e outro chegando atrás. */
  prefill(pallets) {
    pallets.forEach((pallet, i) => {
      const z = i === 0 ? this.wrapZ : this.wrapZ - GAP - 0.3;
      this.parent.attach(pallet.group);
      pallet.group.position.set(this.x, this.top, z);
      this.items.push(i === 0 ? { pallet, z, state: 'wrap', t: 0 } : { pallet, z, state: 'run', t: 0 });
      if (i === 0) this.sensor.setDetected(true);
    });
  }

  update(dt) {
    if (!ctx.state.autoMotionAllowed) return;
    this.items.sort((a, b) => b.z - a.z);   // o mais ao sul primeiro
    let ahead = Infinity;                    // z do palete à frente (sul)
    let wrapping = false;
    for (const it of [...this.items]) {
      if (it.state === 'wrap') {
        wrapping = true;
        if (!this.wrapper.busy && !it.started) { it.started = true; this.wrapper.start(it.pallet); }
        else if (this.wrapper.update(dt)) { it.state = 'run'; it.wrapped = true; this.sensor.setDetected(false); }
      } else if (it.state === 'pickup') {
        it.t += dt;
        if (it.t >= PICKUP_TIME) { it.pallet.dispose(); this.items.splice(this.items.indexOf(it), 1); this.wrappedCount++; continue; }
      } else {
        let limit = Math.min(this.z1 - 0.7, ahead - GAP);
        if (!it.wrapped) limit = Math.min(limit, this.wrapZ);
        // não invade a transferência de uma célula com palete saindo do carrossel
        for (const p of this.ports.values()) if (p.reserved && it.z < p.z - GAP + 0.01) limit = Math.min(limit, p.z - GAP);
        it.z = Math.min(limit, it.z + SPEED * dt);
        it.pallet.group.position.z = it.z;
        if (!it.wrapped && it.z >= this.wrapZ - 1e-3) { it.state = 'wrap'; it.t = 0; this.sensor.setDetected(true); }
        else if (it.wrapped && it.z >= this.z1 - 0.7 - 1e-3) { it.state = 'pickup'; it.t = 0; }
      }
      ahead = it.z;
    }
    this.conveyor.moving = this.items.some((it) => it.state === 'run');
    if (!wrapping) this.wrapper.update(dt);   // carro volta ao alto, pinça recolhida
    this.exit.moving = this.items.some((it) => it.state === 'run' && it.z > this.wrapZ);
    // roletes da mesa giratória giram enquanto um palete entra ou sai dela
    if (this.items.some((it) => it.state === 'run' && Math.abs(it.z - this.wrapZ) < 1.4)) this.wrapper.spinRollers(dt);
  }
}
