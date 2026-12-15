import * as THREE from 'three';
import { Box } from '../products/Box.js';
import { Pallet } from '../pallets/Pallet.js';
import { FilmWrap, filmWraps } from '../pallets/StretchFilm.js';
import { productBank } from './ProductBank.js';
import { ctx } from './AppContext.js';
import { simSync } from './SimSync.js';
import { materials } from '../materials/MaterialLibrary.js';

const Q = 10000, P = new THREE.Vector3(), R = new THREE.Quaternion(), S = new THREE.Vector3();
const A = new THREE.Quaternion(), B = new THREE.Quaternion();
const quantize = n => Math.round(n * Q);
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

function transform(object, world = false) {
  if (world) { object.updateWorldMatrix(true, false); object.matrixWorld.decompose(P, R, S); }
  else { P.copy(object.position); R.copy(object.quaternion); S.copy(object.scale); }
  return [P.x,P.y,P.z,R.x,R.y,R.z,R.w,S.x,S.y,S.z].map(quantize);
}

function interpolate(object, a, b, k, offset = 0) {
  for (let i = 0; i < 3; i++) {
    object.position.setComponent(i, THREE.MathUtils.lerp(a[i+offset], b[i+offset], k) / Q);
    object.scale.setComponent(i, THREE.MathUtils.lerp(a[i+7+offset], b[i+7+offset], k) / Q);
  }
  A.set(a[3+offset]/Q,a[4+offset]/Q,a[5+offset]/Q,a[6+offset]/Q).normalize();
  B.set(b[3+offset]/Q,b[4+offset]/Q,b[5+offset]/Q,b[6+offset]/Q).normalize();
  object.quaternion.slerpQuaternions(A, B, k);
}

/** Quantized, self-healing presentation state. The follower never advances factory logic. */
export class MirrorState {
  constructor(app) {
    this.app = app;
    this.nodes = [];
    this.keys = [];
    this.indicators = []; this.indicatorKeys = [];
    this.previous = new Map();
    this.patterns = [];
    this.patternKeys = new Map();
    this.patternCache = new WeakMap();
    this.sequence = 0;
    this.buffer = [];
    this.boxes = new Map();
    this.pallets = new Map();
    this.films = new Map();
    this.root = new THREE.Group(); this.root.name = 'AuthoritativeMirrorProducts';
    app.scene.add(this.root);
    this.rebind = () => {
    this.nodes.length=0;this.keys.length=0;this.indicators.length=0;this.indicatorKeys.length=0;
    const roots = [app.building.root, ...app.cells.map(c => c.root), app.westLine.wrapper.root, app.controlRoom.root];
    const visit = (object, key) => {
      if (object.userData.box || productBank.pallets.has(object.userData.pallet) || /^PL-\d/.test(object.name)) return;
      if (object.userData.dynamic && !object.name.startsWith('hit:')) {
        this.nodes.push(object); this.keys.push(key);
      }
      if (object.userData.indicator || object.material?.name === 'vacuumLamp') { this.indicators.push(object); this.indicatorKeys.push(key); }
      const counts = new Map();
      for (const child of object.children) {
        if (/^(BX-|PL-)/.test(child.name)) continue;
        const name = child.name || child.type, ordinal = counts.get(name) ?? 0;
        counts.set(name, ordinal + 1); visit(child, `${key}/${name}:${ordinal}`);
      }
    };
    roots.forEach((root, i) => visit(root, String(i)));
    this.nodeByKey = new Map(this.keys.map((key, i) => [key, this.nodes[i]]));
    this.indicatorByKey = new Map(this.indicatorKeys.map((key,i)=>[key,this.indicators[i]]));
    if(this.active)for(const indicator of this.indicators)if(!indicator.userData.mirrorIndicator){indicator.material=indicator.material.clone();indicator.userData.mirrorIndicator=true;}
    };
    this.rebind();
  }

  pattern(pallet) {
    if (!pallet.pattern) return -1;
    let index = this.patternCache.get(pallet.pattern);
    if (index !== undefined) return index;
    const slots = pallet.pattern.slots.map(s => [s.x,s.y,s.z,s.yaw].map(quantize));
    const key = JSON.stringify(slots);
    index = this.patternKeys.get(key);
    if (index === undefined) { index = this.patterns.length; this.patterns.push(slots); this.patternKeys.set(key, index); }
    this.patternCache.set(pallet.pattern, index);
    return index;
  }

  capture(time, full = false) {
    const tools=this.app.cells.map(c=>c.robot.toolId).join('|');
    if(this.toolSignature!==tools){this.rebind();this.toolSignature=tools;full=true;}
    full ||= this.sequence % 20 === 0;
    const entries = [], next = new Map(), app = this.app;
    const put = (id, value) => {
      next.set(id, value);
      if (full || !same(this.previous.get(id), value)) entries.push([id, ...value]);
    };
    for (let i = 0; i < this.nodes.length; i++) put(`n${i}`, [...transform(this.nodes[i]), +this.nodes[i].visible]);
    for (let i=0;i<this.indicators.length;i++) {
      const material=this.indicators[i].material;
      put(`i${i}`,[material.color.getHex(),material.emissive?.getHex()??0,material.emissiveIntensity??0]);
    }
    for (const [id,sensor] of ctx.sensors) put(`s${id}`,[+sensor.detected,+sensor.faulted,sensor.state]);
    const holders = new Map();
    for (const station of app.manualStations) for (const [hand, box] of Object.entries(station.carry)) holders.set(box, hand);
    for (const box of productBank.boxes) {
      if (!box.mesh.parent) continue;
      const owner = holders.get(box) ?? '';
      put(box.id, [box.sku, box.onConveyor?.id ?? '', quantize(box.s), owner, ...transform(box.mesh, !owner), +!!box.shrinkFilm]);
    }
    for (const pallet of productBank.pallets) {
      if (!pallet.group.parent) continue;
      put(pallet.id, [pallet.sku ?? '', this.pattern(pallet), pallet.loadCount, pallet.tint.getHex(), ...transform(pallet.group, true)]);
      const film = filmWraps.get(pallet.group.getObjectByName('StretchFilmWrap'));
      if (film) {
        put(`f${pallet.id}`, [film.hx,film.hz,film.y0,film.y1,film.lastAngle ?? 0,film.lastY ?? film.y0,+film.finished]);
        if (full || film._syncedAt !== film._mirrorSynced) {
          put(`d${pallet.id}`, film.mirrorPath.slice()); film._mirrorSynced = film._syncedAt;
        } else if (this.previous.has(`d${pallet.id}`)) next.set(`d${pallet.id}`, this.previous.get(`d${pallet.id}`));
        const web = film.web;
        if (web.visible) put(`w${pallet.id}`, Array.from(web.geometry.attributes.position.array, quantize));
      }
    }
    const removed = [];
    for (const id of this.previous.keys()) if (!next.has(id)) removed.push(id);
    const packet = {
      v: 1, sid: simSync.sid, seq: ++this.sequence, base: this.sequence - 1, t: time, st: simSync.steps,
      tm: app.simTime, full, e: entries, rm: removed,
      patterns: full || this.sentPatterns !== this.patterns.length ? this.patterns : undefined,
      schema: full ? this.keys : undefined,
      indicators: full ? this.indicatorKeys : undefined,
      cells: app.cells.map(c => ({
        id:c.id, phase:c.robot.phase, layers:c.robot.layers, cycles:c.robot.cycles, moved:c.robot.boxesMoved,
        produced:c.controller.palletsProduced, carousel:c.carousel.phase, rotating:c.carousel.isRotating,
        table:c.pickTable.slots.map(b => b.id), ready:c.pickTable.ready, formed:c.pickTable.layersFormed,
        positions:c.carousel.palletPositions.map(p => [p.pallet?.id ?? '', +p.loading]), tool:c.robot.toolId,
        angle:c.carousel.rotation,joints:c.robot.joints,estop:!!c.estopLatched,
      })),
      manual: app.manualStations.map(s => [s.id,s.closed,...s.pads.map(p => [p.pallet.id,+p.closing,p.boxes.map(b => b.id)])]),
      wrapper: [app.westLine.wrappedCount,app.westLine.wrapper.state,app.westLine.wrapper.cycles,app.westLine.wrapper.pallet?.id??'',app.westLine.wrapper.t??0],
      west:app.westLine.items.map(item=>[item.pallet.id,item.state,item.z,item.t]),
      state: {state:ctx.state.state,runCommand:ctx.state.runCommand,manualMode:ctx.state.manualMode,emergencyLatched:ctx.state.emergencyLatched,warningTimer:ctx.state.warningTimer},
      faults:[...ctx.state.faults],stops:[...ctx.state.cellStops],
      offsets: [materials.rollerMaterial().map.offset.x,materials.beltMaterial().map.offset.y],
      ui: app.mirror.presence.capture(),
    };
    this.previous = next;
    this.sentPatterns = this.patterns.length;
    return packet;
  }

  receive(packet) {
    if (!packet || packet.v !== 1 || !Array.isArray(packet.e) || !Number.isFinite(packet.seq) || !Number.isFinite(packet.t)) return false;
    const previous = this.buffer.at(-1);
    if (previous && packet.sid === previous.sid && packet.seq <= previous.seq) return false;
    if (!packet.full && (!previous || packet.sid !== previous.sid || packet.base !== previous.seq)) return false;
    const values = packet.full ? new Map() : new Map(previous.values);
    for (const id of packet.rm ?? []) values.delete(id);
    for (const row of packet.e) if (Array.isArray(row) && typeof row[0] === 'string') values.set(row[0], row.slice(1));
    if (!previous || packet.sid !== previous.sid) this.buffer.length = 0;
    this.buffer.push({ ...packet, patterns:packet.patterns??previous?.patterns??[], schema:packet.schema??previous?.schema??[], indicators:packet.indicators??previous?.indicators??[], values });
    if (this.buffer.length > 24) this.buffer.shift();
    return true;
  }

  activate() {
    if (this.active) return;
    this.active = true;
    for (const indicator of this.indicators) {indicator.material = indicator.material.clone();indicator.userData.mirrorIndicator=true;}
    for (const b of [...productBank.boxes]) b.dispose();
    for (const p of [...productBank.pallets]) p.dispose();
    for (const line of this.app.sorter.lines) line.boxes.length = 0;
    for (const station of this.app.manualStations) { station.tasks.length = 0; for (const key of Object.keys(station.carry)) delete station.carry[key]; }
  }

  render(time) {
    if (!this.buffer.length) return false;
    this.activate();
    let a = this.buffer[0], b = a;
    for (const snapshot of this.buffer) {
      if (snapshot.t <= time) a = b = snapshot;
      else { b = snapshot; break; }
    }
    const k = a === b ? 0 : THREE.MathUtils.clamp((time-a.t)/(b.t-a.t),0,1);
    if (this.renderSid && this.renderSid !== a.sid) {
      for (const box of this.boxes.values()) box.dispose();
      for (const pallet of this.pallets.values()) pallet.dispose();
      for (const film of this.films.values()) { film.mesh.geometry.dispose(); film.web.geometry.dispose(); }
      this.boxes.clear(); this.pallets.clear(); this.films.clear();
      this.metadataSequence=-1;
    }
    this.renderSid = a.sid;
    const app = this.app, current = a.values;
    let changedTool=false;
    for(const data of a.cells){const cell=app.cells.find(c=>c.id===data.id);if(cell&&cell.robot.toolId!==data.tool){cell.robot.gripper.held=[];cell.robot.setTool(data.tool);changedTool=true;}}
    if(changedTool)this.rebind();
    if(changedTool||this.remoteSchema!==a.schema){this.remoteSchema=a.schema;this.remoteNodes=a.schema.map(key=>this.nodeByKey.get(key));}
    if(changedTool||this.remoteIndicatorSchema!==a.indicators){this.remoteIndicatorSchema=a.indicators;this.remoteIndicators=a.indicators.map(key=>this.indicatorByKey.get(key));}
    for (const [id, row] of current) {
      const future = b.values.get(id) ?? row;
      if (id[0] === 'n') {
        const node = this.remoteNodes?.[Number(id.slice(1))];
        if (node) { interpolate(node,row,future,k); node.visible = !!row[10]; }
      } else if (id[0] === 'i') {
        const material=this.remoteIndicators?.[Number(id.slice(1))]?.material;
        if(material){material.color.setHex(row[0]);material.emissive?.setHex(row[1]);if(material.emissive)material.emissiveIntensity=row[2];}
      } else if (id[0] === 's') {
        const sensor=ctx.sensors.get(id.slice(1));if(sensor)Object.assign(sensor,{detected:!!row[0],faulted:!!row[1],state:row[2]});
      } else if (id.startsWith('BX-')) {
        let box = this.boxes.get(id);
        if(box&&box.sku!==row[0]){box.dispose();this.boxes.delete(id);box=null;}
        if (!box) { box = new Box(row[0]); box.id = id; box.mesh.name = id; this.boxes.set(id,box); }
        const parent = row[3] ? app.mirror.hands[row[3]] ?? app.mirror.camera : this.root;
        if (box.mesh.parent !== parent) parent.add(box.mesh);
        const compatible = future[3] === row[3];
        interpolate(box.mesh,row,compatible?future:row,compatible?k:0,4);
        box.s = THREE.MathUtils.lerp(row[2],future[2],k)/Q;
        box.onConveyor = app.sorter.byId.get(row[1]) ?? null;
        box.mirrorOwner = row[3];
        if (row[14] && !box.shrinkFilm) box.applyShrinkWrap();
      } else if (id.startsWith('PL-')) {
        let pallet = this.pallets.get(id);
        if (!pallet) { pallet = new Pallet(); pallet.id = id; pallet.group.name = id; this.root.add(pallet.group); this.pallets.set(id,pallet); }
        if (row[0] && (pallet.sku !== row[0] || pallet.mirrorPattern !== row[1])) {
          const slots = a.patterns[row[1]]?.map(s => ({x:s[0]/Q,y:s[1]/Q,z:s[2]/Q,yaw:s[3]/Q}));
          if (slots) { pallet.assignSku(row[0],{slots}); pallet.mirrorPattern = row[1]; }
        }
        pallet.loadCount = row[2]; pallet.tint.setHex(row[3]);
        interpolate(pallet.group,row,future,k,4);
      }
    }
    for (const [id, box] of this.boxes) if (!current.has(id)) { box.dispose(); this.boxes.delete(id); }
    for (const [id, pallet] of this.pallets) if (!current.has(id)) {
      pallet.dispose(); this.pallets.delete(id);
      const film=this.films.get(id);if(film){film.mesh.geometry.dispose();film.web.geometry.dispose();this.films.delete(id);}
    }
    if (this.metadataSequence !== a.seq) {
    for (const line of app.sorter.lines) line.boxes.length = 0;
    const carry = app.manualStations[0].carry;
    for (const hand of Object.keys(carry)) delete carry[hand];
    for (const box of this.boxes.values()) {
      if (box.onConveyor) box.onConveyor.boxes.push(box);
      if (box.mirrorOwner) carry[box.mirrorOwner] = box;
    }
    for (const line of app.sorter.lines) line.boxes.sort((x,y)=>y.s-x.s);
    for (const data of a.cells) {
      const cell = app.cells.find(c=>c.id===data.id); if (!cell) continue;
      Object.assign(cell.robot,{phase:data.phase,layers:data.layers,cycles:data.cycles,boxesMoved:data.moved});
      cell.controller.palletsProduced = data.produced;
      cell.pickTable.slots = (data.table??[]).map(id=>this.boxes.get(id)).filter(Boolean);
      cell.pickTable.ready = data.ready; cell.pickTable.layersFormed = data.formed;
      cell.carousel.phase = data.carousel;
      cell.carousel.isRotating = !!data.rotating; cell.carousel.rotation = data.angle;
      Object.assign(cell.robot.joints,data.joints);cell.estopLatched=data.estop;
      for (let i=0;i<data.positions.length;i++) {
        const position=cell.carousel.palletPositions[i];
        position.pallet=this.pallets.get(data.positions[i][0])??null; position.loading=!!data.positions[i][1];
      }
    }
    for (const [id,closed,...pads] of a.manual) {
      const station=app.manualStations.find(s=>s.id===id); if (!station) continue;
      station.closed=closed;
      pads.forEach(([pid,closing,ids],i)=>{const pad=station.pads[i];pad.pallet=this.pallets.get(pid)??pad.pallet;pad.closing=!!closing;pad.boxes=(ids??[]).map(id=>this.boxes.get(id)).filter(Boolean);});
    }
    Object.assign(ctx.state,a.state);
    ctx.state.faults=new Map(a.faults);ctx.state.cellStops=new Map(a.stops);
    app.westLine.wrappedCount=a.wrapper[0]; app.westLine.wrapper.state=a.wrapper[1]; app.westLine.wrapper.cycles=a.wrapper[2];
    app.westLine.wrapper.pallet=this.pallets.get(a.wrapper[3])??null;app.westLine.wrapper.t=a.wrapper[4];
    app.westLine.items=(a.west??[]).map(([id,state,z,t])=>({pallet:this.pallets.get(id),state,z,t})).filter(item=>item.pallet);
    this.metadataSequence = a.seq;
    }
    materials.rollerMaterial().map.offset.x=THREE.MathUtils.lerp(a.offsets[0],b.offsets[0],k);
    materials.beltMaterial().map.offset.y=THREE.MathUtils.lerp(a.offsets[1],b.offsets[1],k);
    this.renderFilms(a,b,k);
    app.simTime=THREE.MathUtils.lerp(a.tm,b.tm,k); simSync.steps=Math.floor(THREE.MathUtils.lerp(a.st,b.st,k));
    app.mirror.presence.apply(a.ui,b.ui,k);
    this.appliedSequence=a.seq;
    return true;
  }

  renderFilms(a,b,k) {
    for (const [id,pallet] of this.pallets) {
      const row=a.values.get(`f${id}`); if (!row) continue;
      let film=this.films.get(id);
      if (!film) {
        film=new FilmWrap({hx:row[0],hz:row[1],y0:row[2],y1:row[3]});pallet.group.add(film.root);this.films.set(id,film);
        const path=a.values.get(`d${id}`)??[];
        for(let i=0;i<path.length;i+=2)film.update(path[i],path[i+1]);
      }
      const next=b.values.get(`f${id}`)??row;
      film.update(THREE.MathUtils.lerp(row[4],next[4],k),THREE.MathUtils.lerp(row[5],next[5],k));
      if(row[6])film.finish();
      const web=a.values.get(`w${id}`);
      film.web.visible=!!web&&!film.finished;
      if(web){
        const g=film.web.geometry;
        if(g.attributes.position.count!==4){g.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(12),3));g.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,1,0,1,.5,0,.5],2));g.setIndex([0,1,2,0,2,3]);}
        const nextWeb=b.values.get(`w${id}`)??web,position=g.attributes.position;
        for(let i=0;i<12;i++)position.array[i]=THREE.MathUtils.lerp(web[i],nextWeb[i],k)/Q;
        position.needsUpdate=true;g.computeVertexNormals();
      }
    }
  }
}
