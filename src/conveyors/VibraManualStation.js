import { RejectStation } from './RejectStation.js';
import { ConveyorPath } from './ConveyorPath.js';
import { nearestS } from './PolylinePath.js';
import { Box } from '../products/Box.js';
import { boxTraffic } from './BoxTraffic.js';
import { colliders } from '../interaction/Colliders.js';
import { layoutAudit } from '../systems/LayoutAudit.js';
import * as THREE from 'three';
import { palletPattern } from '../pallets/PalletPattern.js';
import { ctx } from '../systems/AppContext.js';
import { tween, ease, wait } from '../animation/Tween.js';

const PICK_TIME = 0.25, PLACE_TIME = 0.35, REACH = 3;

/** Adapts the original VR/desktop manual palletizer to a low section of the continuous L1. */
export class VibraManualStation extends RejectStation {
  constructor({def,network,parent}) {
    const lane=network.byId.get(def.lane),s=nearestS(lane.path,def.laneAt);
    const start = lane.path.getPose(lane.manualStart);
    const adapter={path:new ConveyorPath(start,start.theta*180/Math.PI,[{length:lane.path.length-lane.manualStart}]),
      get boxes(){return lane.boxes.filter(b=>b.manualId&&b.s>=lane.manualStart&&b.s<=lane.path.length);},
      boxAtPick(){return this.boxes.find(b=>b.manualStopped)??null;},
      takeFront(){const b=this.boxAtPick();if(!b)return null;lane.boxes.splice(lane.boxes.indexOf(b),1);boxTraffic.remove(b);b.onConveyor=null;lane.boxesOut++;return b;},
      removeBox(b){const i=lane.boxes.indexOf(b);if(i>=0){lane.boxes.splice(i,1);lane.boxesOut++;}},
    };
    const p=def.pallets,cx=(p.minX+p.maxX)/2,cz=(p.minZ+p.maxZ)/2;
    const slots=[{x:cx,z:cz,yaw:Math.PI/2}];   // UM palete por posto (dois no total)
    super({id:def.id,parent,line:adapter,slots,top:def.laneY,minimumAutoBoxes:1,autoInterval:3,labels:false});
    this.capacity=40;
    this.handling = network.manualHandling ??= { carry: {}, busy: new Set(), stations: [] };
    this.carry = this.handling.carry;
    this.pickZone.enabled = this.handling.stations.length === 0;
    this.handling.stations.push(this);
    this.pickZone.onInteractFn = src => this.carry[src] ? this.drop(src) : this.pick(src);
    for (const pad of this.pads) pad.interactable.onInteractFn = src => this.drop(src, pad);
    this.root.name=def.id;this.def=def;
    for(const [i,p] of slots.entries()) {colliders.addBox(p.x,p.z,1,1.2,0,{tag:def.id});layoutAudit.rect(`${def.id}-pallet-${i}`,'manual',p.x-0.5,p.z-0.6,p.x+0.5,p.z+0.6,0,1.1);}
    // Start in regime: only unassigned manual cartons, never robot layer requests.
    for(let i=0;i<3;i++) {const b=new Box('SB35');b.manualId=def.id;b.yaw=-Math.PI/2;b.itinerary=[network.leg(lane.id)];network.enter(lane,b,s-i*0.8);}
  }

  lock(src, seconds) {
    const busy = this.handling.busy;
    busy.add(src);
    this.run((function* () { yield* wait(seconds); busy.delete(src); })());
  }

  pick(src) {
    if (this.handling.busy.has(src) || this.carry[src]) return null;
    const hand = this.hand(src);
    if (!hand) return null;
    const origin = hand.getWorldPosition(new THREE.Vector3());
    const hit = ctx.interaction?.getHit(src);
    const aim = hit?.hit === this.pickZone ? hit.point : origin;
    let b = null, distance = Infinity;
    const p = new THREE.Vector3();
    for (const q of this.line.boxes) {
      q.mesh.getWorldPosition(p);
      const d = p.distanceToSquared(aim);
      if (p.distanceTo(origin) <= REACH && d < distance) { b = q; distance = d; }
    }
    if (!b) return null;
    this.line.removeBox(b);
    boxTraffic.remove(b);
    b.onConveyor = null;
    b.manualStopped = false;
    hand.attach(b.mesh);
    this.carry[src] = b;
    ctx.interaction?.heldTargets.set(src, this.pickZone);
    const from = b.mesh.position.clone();
    const to = src === 'desktop' ? new THREE.Vector3(0, -0.32, -0.85) : new THREE.Vector3(0, -0.06, -0.2);
    this.lock(src, PICK_TIME);
    this.run(tween(PICK_TIME, k => b.mesh.position.lerpVectors(from, to, k), ease.outCubic));
    return this.pickZone;
  }

  drop(src, preferred = null) {
    const b = this.carry[src], hand = this.hand(src);
    if (!b || !hand || this.handling.busy.has(src)) return false;
    const origin = hand.getWorldPosition(new THREE.Vector3());
    const position = b.mesh.getWorldPosition(new THREE.Vector3());
    const hit = ctx.interaction?.getHit(src);
    const pads = this.handling.stations.flatMap(st => st.pads);
    const aimed = preferred ?? pads.find(pad => hit?.hit === pad.interactable && hit.distance <= REACH);
    const point = new THREE.Vector3();
    let best = null, distance = Infinity;
    for (const pad of aimed ? [aimed] : pads) {
      if (pad.closing || pad.boxes.length >= this.capacity) continue;
      pad.g.getWorldPosition(point);
      point.y += pad.pallet.height + b.size[2] / 2;
      if (origin.distanceTo(point) > REACH) continue;
      const d = Math.hypot(position.x - point.x, position.z - point.z);
      if ((aimed || d < 1.4) && d < distance) { best = pad; distance = d; }
    }
    return best ? this.place(src, best) : false;
  }

  place(src, pad) {
    const b = this.carry[src];
    const owner = this.handling.stations.find(st => st.pads.includes(pad));
    if (!b || !owner || this.handling.busy.has(src) || pad.closing || pad.boxes.length >= owner.capacity) return false;
    this.lock(src, PLACE_TIME);
    owner.putOnPallet(b, pad, PLACE_TIME);
    delete this.carry[src];
    ctx.interaction?.heldTargets.delete(src);
    return true;
  }

  returnToLine() { return false; }

  update(dt, running) {
    super.update(dt, running && !this.handling.busy.size);
  }
  slot(pad,n,b){const s=palletPattern('3+2',b.size,8).slots[n];return new THREE.Vector3(s.x,pad.pallet.height+s.y,s.z);}
  slotYaw(n,b){return palletPattern('3+2',b.size,8).slots[n].yaw;}
}
