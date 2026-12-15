import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { V } from '../scene/Prims.js';
import { ctx } from '../systems/AppContext.js';

/** Same transfer contract as the original lateral line; each cell now discharges east. */
export class EastPalletExit {
  constructor({ parent, def, top }) { this.parent = parent; this.def = def; this.top = top; this.items = []; this.wrappedCount = 0; this.reserved = false; }
  addTransfer(id, x, sensorId) {
    this.sensor = new IndustrialSensor({ id: sensorId, type: 'pallet', parent: this.parent, description: 'Saída leste de paletes completos', position: V(x, this.top + 0.12, this.def.palletOutfeed.pickupAt.z + 0.8) });
    return this.sensor;
  }
  canReceive() { return !this.reserved && this.items.length === 0; }
  reserve() { this.reserved = true; }
  accept(pallet) { this.reserved = false; this.parent.attach(pallet.group); this.items.push({ pallet, t: 0 }); this.sensor.setDetected(true); }
  update(dt) {
    if (!ctx.state.autoMotionAllowed) return;
    for (const item of [...this.items]) {
      item.t += dt;
      if (item.t < 3) continue;
      if (item.t > 7) { item.pallet.dispose(); this.items.splice(this.items.indexOf(item), 1); this.wrappedCount++; this.sensor.setDetected(false); }
    }
  }
}
