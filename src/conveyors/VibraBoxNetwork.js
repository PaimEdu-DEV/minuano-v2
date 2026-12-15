import {transferModules} from './TransferModules.js';
import {DeadlockMonitor} from '../systems/DeadlockMonitor.js';
import {sorterWheels} from './SorterWheels.js';
import * as THREE from 'three';
import { vibraLayout as L } from '../config/vibraLayout.js';
import {resolvedVibraConveyors,heightAdjustments,dispatchRoute} from '../config/vibraRoutes.js';
import { cellLayout } from '../config/cellLayout.js';
import { PolylineConveyor } from './PolylineConveyor.js';
import { nearestS,polylineDefinition } from './PolylinePath.js';
import { ConveyorPath } from './ConveyorPath.js';
import { HeightProfile } from './HeightProfile.js';
import { boxTraffic } from './BoxTraffic.js';
import { Box } from '../products/Box.js';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { box, cyl, beam, V } from '../scene/Prims.js';
import { materials } from '../materials/MaterialLibrary.js';

// All intersections are shared transfer modules: no doubled rollers, guides or legs.
function junctions(specs) {
  const result = [];
  for (let i = 0; i < specs.length; i++) for (let j = i + 1; j < specs.length; j++) {
    for (let a = 1; a < specs[i].points.length; a++) for (let b = 1; b < specs[j].points.length; b++) {
      const p = specs[i].points[a - 1], q = specs[i].points[a], r = specs[j].points[b - 1], t = specs[j].points[b];
      const ux = q.x - p.x, uz = q.z - p.z, vx = t.x - r.x, vz = t.z - r.z, det = ux * vz - uz * vx;
      if (Math.abs(det) < 1e-7) continue;
      const dx = r.x - p.x, dz = r.z - p.z;
      const sa = (dx * vz - dz * vx) / det, sb = (dx * uz - dz * ux) / det;
      if (sa < -1e-5 || sa > 1.00001 || sb < -1e-5 || sb > 1.00001) continue;
      const at = { x: p.x + ux * sa, z: p.z + uz * sa, half: Math.max(specs[i].width, specs[j].width) / 2 + 0.045 };
      const prev = result.find((h) => Math.hypot(h.x - at.x, h.z - at.z) < 0.12);
      if (prev) prev.half = Math.max(prev.half, at.half); else result.push(at);
    }
    // A branch endpoint can join the middle of a straight conveyor segment (ALIM to L1).
    for(const [owner,other] of [[i,j],[j,i]]) for(const p of [specs[owner].points[0],specs[owner].points.at(-1)])
      for(let k=1;k<specs[other].points.length;k++) {
        const a=specs[other].points[k-1],b=specs[other].points[k],dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz;
        if(l2<1e-9)continue;
        const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/l2));
        const x=a.x+t*dx,z=a.z+t*dz;
        if(Math.hypot(p.x-x,p.z-z)>0.08)continue;
        const at={x,z,half:Math.max(specs[i].width,specs[j].width)/2+0.045};
        const prev=result.find(h=>Math.hypot(h.x-x,h.z-z)<0.12);
        if(prev)prev.half=Math.max(prev.half,at.half);else result.push(at);
      }
  }
  for (let i = 0; i < specs.length; i++) for (let j = i + 1; j < specs.length; j++) {
    for (const p of [specs[i].points[0], specs[i].points.at(-1)]) for (const q of [specs[j].points[0], specs[j].points.at(-1)]) {
      if (Math.hypot(p.x - q.x, p.z - q.z) < 0.08 && !result.some((h) => Math.hypot(h.x - p.x, h.z - p.z) < 0.12))
        result.push({ ...p, half: Math.max(specs[i].width, specs[j].width) / 2 + 0.045 });
    }
  }
  return result;
}

const MERGE_P={x:-4.66,z:-21.95};
const MERGE_CLEARANCE=0.16;
// mesa do merge: largura das 3 pistas na entrada → 1 pista na saída (zona que esconde as 3 correias por baixo)
const MERGE_ZONE={x:-4.665,z:-21.25,y:3.3,halfX:1.085,halfZ:0.70,half:1.085,lines:['M2-OUT','M3-OUT','RECIRC'],ownerLine:'MERGE',visualOnly:true};
const mergeFrameMat=new THREE.MeshStandardMaterial({name:'TeknikeTransport',color:0x7b838b,roughness:0.42,metalness:0.35});

/** Mesa de merge em trapézio (correia larga que afunila), guardas inclinadas, guias e tirantes. */
function buildMergeBed(parent) {
  const y=3.3, zIn=-20.55, zOut=MERGE_P.z, zEnd=MERGE_P.z-0.36, xl=-5.73, xr=-3.6, nl=MERGE_P.x-0.3, nr=MERGE_P.x+0.3;
  const sh=new THREE.Shape([[xl,-zIn],[xr,-zIn],[nr,-zOut],[nr,-zEnd],[nl,-zEnd],[nl,-zOut]].map(([a,b])=>new THREE.Vector2(a,b)));
  const geo=new THREE.ExtrudeGeometry(sh,{depth:0.05,bevelEnabled:false});geo.rotateX(-Math.PI/2);
  const bed=new THREE.Mesh(geo,materials.beltMaterial());bed.position.y=y-0.052;bed.receiveShadow=true;bed.name='MERGE-bed';parent.add(bed);
  const g=new THREE.Group();g.name='MERGE-frame';parent.add(g);
  const edge=(a,b)=>{beam(g,V(a[0],y-0.06,a[1]),V(b[0],y-0.06,b[1]),0.06,0.16,mergeFrameMat);};   // sem guarda-corpo (pedido do usuário)
  edge([xl,zIn],[nl,zOut]);edge([nl,zOut],[nl,zEnd]);edge([xr,zIn],[nr,zOut]);edge([nr,zOut],[nr,zEnd]);
  box(g,xr-xl+0.06,0.05,0.06,mergeFrameMat,(xl+xr)/2,y-0.12,zIn);           // travessa da entrada (sob as 3 pistas)
}

/** Inverte o sentido de uma esteira (mesma geometria). */
const rev=(spec)=>{spec.points=[...spec.points].reverse();if(spec.levels&&!spec.levels.some(v=>v.all!==undefined))spec.levels=[...spec.levels].reverse();};
function flow2(specs) {
  const by=(id)=>specs.find((c)=>c.id===id);
  // verde: no chão (0,9 m), nasce no fim antigo da AUX e vai até as embaladoras
  const aux=by('AUX'); rev(aux); aux.levels=[{all:0.9}]; delete aux.endStop;
  for (const id of ['F2','F3']) by(id).levels=[{all:0.9}];
  // amarelo/azul: sobe logo depois das máquinas e segue aéreo até o merge
  by('M2-OUT').levels=[{at:{x:1.13,z:-1.3},y:0.9},{at:{x:0.4,z:0.47},y:0.9},{at:{x:-4.3,z:0.47},y:3.3},{at:{x:-5.42,z:-20.65},y:3.3}];
  by('M3-OUT').levels=[{at:{x:4.05,z:-1.3},y:0.9},{at:{x:3.3,z:-0.25},y:0.9},{at:{x:-1.4,z:-0.25},y:3.3},{at:{x:-4.73,z:-20.65},y:3.3}];
  // vermelho/laranja: merge → topo → SPINE ↓ → buffers → L1-N ↓ → MESA → L1-E → L1; recirculação volta ao merge
  for (const id of ['GF-PASS','SPINE','RECIRC','GF-RETURN']) rev(by(id));
  // DESVIO no piso (como um real): a AUX segue reta até a M2; sobre a linha da M3 um desviador de rodinhas
  // pop-up manda a caixa a 90° para a F3 (reta até a M3). Sem a F2 separada.
  aux.points=[{x:7.65,z:-5.7},{x:7.65,z:-10.4},{x:1.13,z:-10.4},{x:1.13,z:-7.2}];
  const f3=by('F3'); f3.points=[{x:4.05,z:-10.4},{x:4.05,z:-7.2}];
  specs.splice(specs.indexOf(by('F2')),1);
  // MERGE em pente (estilo ZipLogix): M2-OUT, M3-OUT e RECIRC chegam paralelas e convergem a 30° num ponto só
  const P=MERGE_P;
  const m2=by('M2-OUT'); m2.points=[...m2.points,P]; m2.levels[m2.levels.length-1]={at:P,y:3.3};
  const m3=by('M3-OUT'); m3.points=m3.points.map((q,i)=>i>=2?{x:P.x,z:i===m3.points.length-1?P.z:q.z}:q); m3.levels[m3.levels.length-1]={at:P,y:3.3};
  const rc=by('RECIRC'); rc.points=[...rc.points,P];
  by('GF-PASS').points=[P,{x:-4.66,z:-23.43}];
  by('GF-PASS').skinStart=0.36;   // pele da esteira a partir do fim da mesa do merge (antes ficava invisível)
  for (const id of ['GF-M2','GF-M3','GF-RETURN']) specs.splice(specs.indexOf(by(id)),1);
  // L1-N + MESA + L1-E viram UMA esteira contínua (sem paradas nas trocas de esteira): buffers → L1
  // DESENHO DO USUÁRIO: duas esteiras normais com CURVA, que nunca se encontram (sem módulos de rolete):
  //  azul  — buffers → L1 contínua: desce em x 6,12, vem para oeste em z 3,0 e faz a curva para o sul até os robôs/manual
  //  verde — ALIM desce da M1 e faz a curva para oeste virando a linha do IQF (mesma esteira, até a parede)
  const l1=by('L1'), n=by('L1-N');
  l1.points=[{x:6.12,z:-23.3},{x:6.12,z:3.0},{x:-2.13,z:3.0},...l1.points.slice(3)];
  l1.levels=[{at:{x:6.12,z:-23.3},y:3.3},...(l1.levels??[]).filter((v)=>v.at&&v.at.z>5)];
  specs.splice(specs.indexOf(n),1);
  const iqf=by('IQF'), alim=by('ALIM');
  alim.points=[...alim.points.slice(0,-1),{x:-1,z:2.27},...iqf.points.slice(1)];
  specs.splice(specs.indexOf(iqf),1);
  for (const id of ['MESA','L1-E']) specs.splice(specs.indexOf(by(id)),1);
  // DWG: ALIM é esteira de PISO (0,9 m), reta de leste a oeste; ALIM-A/B (elevadas) descem do pavimento superior e
  // chegam DE TOPO sobre a reta (sem curva) — a reta passa além da ALIM-B, que entra no meio dela como a ALIM-A
  alim.points[0]={x:16.6,z:-12.3};
  for(const id of ['ALIM-A','ALIM-B']) by(id).levels=[{all:0.9}];   // usuário: ALIM-A/B também no chão (0,9 m), retas
  by('ALIM').levels=[{at:{x:16.6,z:-12.3},y:0.9},{at:{x:-1,z:-3},y:0.9},{at:{x:-1,z:1.6},y:3.3},{at:{x:-4.6,z:2.27},y:4.5},{at:{x:-5.71,z:22.6},y:4.5},{at:{x:-6.8,z:22.6},y:4.5}];
  for (const c of specs) if (c.id.startsWith('DIST-')) rev(c);
}

/** Routing adapter for the unchanged layer cells. All box motion stays in Conveyor/BoxTraffic. */
export class VibraBoxNetwork {
  constructor({ parent, standardSkin = null }) {
    this.deadlockMonitor=import.meta.env.DEV?new DeadlockMonitor():null;
    this.cells = []; this.org = {}; this.lines = []; this.byId = new Map();
    this.mesaCursor=0;this.mesaSeen=0;this.diverted={F2:0,F3:0,AUX:0,sorter:0};
    this.time=0;this.spawnTimer = 0; this.iqfSerial = 0; this.serial = 0; this.miscSerial = 0; this.served = 0; this.shipped = 0; this.recirculated = 0;
    const specs = resolvedVibraConveyors(L);
    // Continuous through-machine transport, omitted from the external line polylines in the DWG.
    for (const [id, x, za, zb] of [['M2-PASS', 1.13, -7.2, -1.3], ['M3-PASS', 4.05, -7.2, -1.3]])
      specs.push({ id, kind: 'existing', width: 0.55, levels:[{all:0.9}], points: [{ x, z: za }, { x, z: zb }] });
    this.heightAdjustments=heightAdjustments;
    for (const def of cellLayout.cells) {
      const c = def.vibra, z = def.pickTable.z;
      specs.push({ id: `${c.id}-FEED`, kind: 'box', width: 0.55, cornerRadius: 0.3, levels:[{all:3.3}],
        points: [{ x: c.pickAt.x, z: c.pickAt.z }, { x: def.pickTable.x - 0.82, z }] });
    }
    specs.push({ id: 'GF-PASS', kind: 'box', width: 0.65, levels:[{all:3.3}], points: [{ x: -4.66, z: -23.43 }, { x: -4.66, z: -20.65 }] });
    specs.push({ id: 'GF-M2', kind: 'box', width: 0.55, levels:[{all:3.3}], cornerRadius: 0.3, points: [{ x: -5.42, z: -20.65 }, { x: -5.42, z: -21.8 }, { x: -4.66, z: -21.8 }] });
    specs.push({ id: 'GF-M3', kind: 'box', width: 0.55, levels:[{all:3.3}], points: [{ x: -4.73, z: -20.65 }, { x: -4.66, z: -20.65 }] });
    specs.push({ id: 'GF-RETURN', kind: 'box', width: 0.55, levels:[{all:3.3}], points: [{ x: -4.66, z: -20.65 }, { x: -3.91, z: -20.65 }] });
    // Fluxo 2 (desenho do usuário): GF-DISPATCH não existe; caixas dos robôs nascem no piso (AUX) → F2/F3 →
    // embaladoras M2/M3 → sobem → merge na GF → topo → SPINE ↓ → buffers (oeste→leste) → L1-N ↓ → MESA → L1-E → L1.
    flow2(specs);
    const profiles=specs.map(spec=>{const d=polylineDefinition(spec);const path=new ConveyorPath(d.start,d.startHeading,d.sections);try{return {spec,path,profile:new HeightProfile(path,spec.levels,spec)}}catch(e){throw Error(`${spec.id}: ${e.message}`)}});
    let hubs=[];
    for(const h of junctions(specs)) {
      const heights=profiles.filter(c=>{const p=c.path.getPose(nearestS(c.path,h));return Math.hypot(p.x-h.x,p.z-h.z)<0.13}).map(c=>c.profile.heightAt(nearestS(c.path,h)));
      for(const y of heights) if(heights.filter(v=>Math.abs(v-y)<0.025).length>=2&&!hubs.some(q=>Math.hypot(q.x-h.x,q.z-h.z)<0.1&&Math.abs(q.y-y)<0.025)) hubs.push({...h,y});
    }
    PolylineConveyor.overhead=specs.filter(spec=>spec.id!=='GF-DISPATCH').map(spec=>({id:spec.id,points:spec.points,maxY:Math.max(...(spec.levels??[{all:3.3}]).map(v=>v.all??v.y??3.3))}));

    for(const h of hubs)h.lines=profiles.filter(c=>{const at=nearestS(c.path,h),p=c.path.getPose(at);return Math.hypot(p.x-h.x,p.z-h.z)<0.13&&Math.abs(c.profile.heightAt(at)-h.y)<0.03;}).map(c=>c.spec.id);
    hubs=transferModules(hubs,profiles);
    // o ponto do merge fica sob a mesa; a reserva cobre toda a convergência (as pistas se aproximam ~1 m antes do ponto)
    for(const h of hubs) if(Math.hypot(h.x-MERGE_P.x,h.z-MERGE_P.z)<0.2) Object.assign(h,{noVisual:true,halfX:1.1,halfZ:1.1,half:1.1,merge:true,last:-1e9,committed:new WeakSet(),queue:[]});
    hubs.push(MERGE_ZONE);
    layoutAudit.hubs=hubs;this.junctions=hubs;
    // Resolved ramp routes also reserve their floor projection for structural legs.
    for(const spec of specs) for(let i=1;i<spec.points.length;i++) {
      const a=spec.points[i-1],b=spec.points[i],h=spec.width/2+0.12;
      cellLayout.vibraGroundObstacles.push({id:spec.id,minX:Math.min(a.x,b.x)-h,maxX:Math.max(a.x,b.x)+h,minZ:Math.min(a.z,b.z)-h,maxZ:Math.max(a.z,b.z)+h});
    }
    PolylineConveyor.supportRegistry=[];
    for (const spec of specs) {
      const c = new PolylineConveyor({ spec, parent, hubs, standardSkin });
      c.output = () => null; // network owns routing; reaching a blocked junction accumulates upstream
      c.passages=hubs.filter(h=>!h.visualOnly&&h.lines.includes(c.id)).map(h=>{
        const near=nearestS(c.path,h),p=c.path.getPose(near),half=Math.abs(Math.cos(p.theta))*h.halfX+Math.abs(Math.sin(p.theta))*h.halfZ;
        return {hub:h,s:near+(h.x-p.x)*Math.cos(p.theta)+(h.z-p.z)*Math.sin(p.theta),half};
      }).sort((a,b)=>a.s-b.s);
      c.def.limitAt = (b) => this.limitAt(c, b);
      if (spec.id === 'L1') {
        const descentEnd = c.heightProfile.intervals.findLast(i => Math.abs(i.grade) > 1e-6)?.b.s ?? 0;
        c.manualStart = Math.max(c.path.segments.at(-1).s0, descentEnd);
        c.def.boxGapAt = (b, q) => b.manualId && q.manualId &&
          b.s - c.extent(b, b.s) / 2 >= c.manualStart && q.s - c.extent(q, q.s) / 2 >= c.manualStart ? 0 : undefined;
      }
      const bounds=[];
      for(let s=0;s<c.path.length;s+=0.15) {
        const p=c.path.getPose(Math.min(c.path.length,s+0.075));
        const w=(c.path.segmentAt(s).width??c.width)+0.07, hw=(Math.abs(Math.cos(p.theta))*0.15+Math.abs(Math.sin(p.theta))*w)/2, hd=(Math.abs(Math.sin(p.theta))*0.15+Math.abs(Math.cos(p.theta))*w)/2;
        const top=c.topAt(s);const THREEBOX={min:{x:p.x-hw,z:p.z-hd},max:{x:p.x+hw,z:p.z+hd}};
        bounds.push(new THREE.Box3(new THREE.Vector3(THREEBOX.min.x,top-0.2,THREEBOX.min.z),new THREE.Vector3(THREEBOX.max.x,top+0.4,THREEBOX.max.z)));
      }
      layoutAudit.add(spec.id,'conveyor',bounds);
      this.lines.push(c); this.byId.set(spec.id, c);
    }
    buildMergeBed(parent);
    this.sorterModules=[];
    for(const h of hubs) {
      if(h.isMesa||h.visualOnly||h.noVisual)continue;
      const g=new THREE.Group();g.name=`Transfer-${h.lines.join('-')}`;g.position.set(h.x,h.y+0.003,h.z);parent.add(g);
      box(g,h.halfX*2,0.13,h.halfZ*2,'stainless',0,-0.095,0);
      for(let x=-h.halfX+0.035;x<h.halfX;x+=0.065)cyl(g,0.025,h.halfZ*2-0.02,'stainless',x,-0.025,0,{rx:Math.PI/2,segments:10,cast:false});
      const feeds=specs.filter(c=>(c.id.startsWith('DIST-')||c.id==='F3')&&Math.abs(c.points[0].x-h.x)<h.halfX&&Math.abs(c.points[0].z-h.z)<h.halfZ);
      for(const feed of feeds){const wheels=new THREE.Group();wheels.position.set(feed.points[0].x-h.x,0,feed.points[0].z-h.z);wheels.rotation.y=Math.PI/2-Math.atan2(feed.points[1].z-feed.points[0].z,feed.points[1].x-feed.points[0].x);g.add(wheels);sorterWheels(wheels);this.sorterModules.push({id:feed.id,root:wheels});}
    }
    this.infeed = ['ALIM-A','ALIM-B'].map(id=>this.byId.get(id));
    this.merge = { merged: 0 };
    this.lanes = this.lines.filter((c) => c.id.startsWith('DIST-'));
  }

  connect(cell) {
    this.cells.push(cell);
    const feed = this.byId.get(`${cell.def.vibra.id}-FEED`);
    feed.output = null;
    this.org[cell.id] = feed;
    cell.boxLine = this;
    cell.connectFeed(feed);
    // caixas do mesmo produto são intercambiáveis: a que chega primeiro à mesa assume a camada atual e a
    // atrasada (ainda em trânsito) herda a camada seguinte — evita travar a mesa quando ALIM-A/B se cruzam
    cell.pickTable.claimJob = (b, job) => {
      const all = this.lines.flatMap((l) => l.boxes).filter((x) => x !== b && x.job === job);
      const other = all.find((x) => x.sku === b.sku);
      if (!other && job && b.sku !== job.product.sku) return false;
      if (other) other.job = b.job;
      b.job = job;
      return true;
    };
  }
  orgFor(id) { return this.org[id]; }
  dedicatedLines(id) { return [this.org[id]]; }
  capacityOf(lines, size) { return 10 + Math.max(1, Math.floor(lines.reduce((n, c) => n + c.path.length, 0) / (Math.max(size[0], size[1]) + 0.08))); }

  leg(id, start = null, end = null) {
    const c = this.byId.get(id);
    return { id, start: start ? nearestS(c.path, start) : 0, end: end ? nearestS(c.path, end) : c.path.length };
  }

  /** Rota das caixas dos robôs / paletização manual (linhas verdes → azuis → merge → vermelhas). */
  itinerary(cell = null, serial = this.serial) {
    // caixas de cada robô seguem SEMPRE o mesmo caminho (máquina + buffer) → nunca se ultrapassam (ordem das camadas);
    // as da paletização manual se espalham pelos outros buffers e fazem a recirculação
    const ci=cell?this.cells.indexOf(cell):-1, manualLanes=this.lanes.slice(2);
    const m=ci>=0?2+ci:(serial%2?3:2), lane=ci>=0?this.lanes[ci]:manualLanes[serial%manualLanes.length];
    const legs=m===2?[this.leg('AUX')]:[this.leg('AUX',null,{x:4.05,z:-10.4}),this.leg('F3')];
    legs.push(this.leg(`M${m}-PASS`),this.leg(`M${m}-OUT`),this.leg('GF-PASS'));
    // pequena margem de erro: a caixa passa reto pelo buffer, desce a SPINE inteira e volta pela recirculação ao merge
    if(ci<0&&serial%3===1) { legs.push(this.leg('SPINE'),this.leg('RECIRC'),this.leg('GF-PASS')); }
    const a=lane.path.getPose(0),e=lane.path.getPose(lane.path.length);
    legs.push(this.leg('SPINE',null,a),this.leg(lane.id));
    if(cell) legs.push(this.leg('L1',e,cell.def.vibra.pickAt),this.leg(`${cell.def.vibra.id}-FEED`));
    else legs.push(this.leg('L1',e));
    return legs;
  }

  routeMesa(b) {
    b.mesaRouted=true;b.mesaThroughRoute=[...b.itinerary];
    if(this.mesaSeen++%2===0) {
      const ids=['F2','F3','AUX'];
      for(let n=0;n<3;n++) {
        const k=(this.mesaCursor+n)%3,id=ids[k],feed=this.byId.get(id),m=id==='F2'?2:id==='F3'?3:null;
        const load=feed.boxes.length+(m?this.byId.get(`M${m}-PASS`).boxes.length:0);
        if(load>=(m?4:3)||!this.canEnter(feed,b,0))continue;
        const tail=[this.leg(id)];
        if(m) {
          tail.push(this.leg(`M${m}-PASS`),this.leg(`M${m}-OUT`),this.leg(`GF-M${m}`));
          if(m===2)tail.push(this.leg('GF-PASS',{x:-4.66,z:-21.8}));
          tail.push(this.leg('GF-DISPATCH'));
        }
        b.itinerary=[b.itinerary[0],...tail];this.mesaCursor=(k+1)%3;this.diverted[id]++;return;
      }
    }
    this.diverted.sorter++;
  }

  canEnter(c, b, s) {
    const at = c.poseAt(b, s, this._entryPose ??= {});
    if (c.passages.some(({ hub, s: hs,half }) => Math.abs(s - hs) < half + 0.3 && hub.owner && hub.owner !== b)) return false;
    return !boxTraffic.blocked(b, at.x, at.y, at.z, c.psi(b));
  }

  limitAt(c, b) {
    let limit = c.id === 'L1' && b.manualId ? c.path.length : b.itinerary?.[0]?.end ?? c.path.length;
    if(c.spec.endStop)limit=Math.min(limit,c.path.length-c.extent(b,b.s)/2-0.035);
    b.waitReason=null;
    const extent=c.extent(b,b.s)/2;
    const initialLimit = limit;
    for(const {hub,s,half} of c.passages) {
      if (!(s+half+extent>b.s&&s-half-extent<=(b.s+c.speed/72+0.04+(hub.merge?1.5:0))&&s-half<initialLimit+0.2)) continue;
      // MERGE em zíper: cada caixa de uma pista de entrada reserva um HORÁRIO de chegada ao ponto de junção,
      // com espaçamento mínimo em relação à última reservada (as pistas se intercalam sem esvaziar a mesa)
      if(hub.merge) {
        if(s<half) continue;                                         // linha de saída
        if(!hub.committed.has(b)) {
          // ordem física: só reserva depois de TODAS as caixas à frente na mesma pista (a de trás nunca fura a fila)
          if(c.boxes.some((x)=>x!==b&&x.s>b.s&&x.s<s+half&&!hub.committed.has(x))) {b.waitReason='merge';limit=Math.min(limit,Math.max(b.s,s-half-extent-MERGE_CLEARANCE));continue;}
          const tA=this.time+Math.max(0,s-b.s)/c.speed;
          const gap=(Math.max(b.size[0],b.size[1])+MERGE_CLEARANCE)/c.speed;
          if(tA<hub.last+gap) {b.waitReason='merge';limit=Math.min(limit,Math.max(b.s,s-half-extent-MERGE_CLEARANCE));continue;}
          hub.last=tA;hub.committed.add(b);hub.queue.push(b);b.ghostMerge=1;
        }
        // ordem de passagem: só a primeira da fila chega ao ponto; as demais aguardam 0,75 m antes, na própria pista
        if(hub.queue.indexOf(b)>0) {b.waitReason='merge (fila)';limit=Math.min(limit,Math.max(b.s,s-half-extent-MERGE_CLEARANCE));}
        continue;
      }
      // caixas da MESMA linha seguem em fila pelo cruzamento (só ramais esperam)
      if(hub.owner&&hub.owner!==b&&hub.owner.onConveyor===c) continue;   // segue a da frente sem tomar a reserva
      if(hub.owner&&hub.owner!==b) {b.waitReason=`reserva ${hub.owner.id}`;limit=Math.min(limit,Math.max(b.s,s-half-extent-0.035));}
      else if(!hub.owner&&this.mustYield(c,b,hub,s,half)) {b.waitReason='cede a vez';limit=Math.min(limit,Math.max(b.s,s-half-extent-0.035));}
      else hub.owner=b;
    }
    return limit;
  }
  /** Ramal que desemboca numa linha principal: espera ANTES do cruzamento até haver folga real na principal
   *  (as caixas da principal nunca param por causa dele). */
  mustYield(c,b,hub,s,half) {
    if(s<c.path.length-half-0.1) return false;              // só o cruzamento no FIM do ramal
    const next=b.itinerary?.[1]; if(!next) return false;
    const dest=this.byId.get(next.id), dp=dest?.passages.find((p)=>p.hub===hub);
    if(!dp) return false;
    return dest.boxes.some((x)=>x!==b&&x.s>dp.s-1.4&&x.s<dp.s+dp.half+0.3);
  }
  enter(c, b, s) {
    c.accept(b);
    b.s = s; c.boxes.sort((a, b) => b.s - a.s); c.poseBox(b);
  }
  /** Work backwards from the destination belt. Transfers preserve yaw; belt bends turn it. */
  spawnYaw(itinerary) {
    const index = Math.max(0, itinerary.findIndex(l=>l.id==='ALIM'||l.id==='L1'));
    const ref = itinerary[index], line = this.byId.get(ref.id);
    const at = ref.id==='L1' ? Math.max(ref.start, Math.min(ref.end, nearestS(line.path,{x:-2.13,z:8}))) : ref.start;
    const theta = line.path.getPose(at).theta;
    let yaw = -theta;
    // Local +Z is the long labelled face: south on ALIM, west on the L1 robot aisle.
    const outward = ref.id==='L1' ? -Math.sin(yaw) : Math.cos(yaw);
    if (outward < 0) yaw += Math.PI;
    for (let i=0;i<=index;i++) {
      const leg=itinerary[i], c=this.byId.get(leg.id);
      if (c.spec.rollers||c.id.startsWith('DIST-')||c.id.endsWith('-FEED')) continue;
      const end=i===index?at:leg.end;
      yaw += c.path.getPose(end).theta-c.path.getPose(leg.start).theta;
    }
    return Math.atan2(Math.sin(yaw),Math.cos(yaw));
  }
  requestedBox(cell, itinerary) {
    const req = cell.peekBoxRequest();
    if (!req) return null;
    const b = new Box(req.sku); b.job = req.job; b.itinerary = itinerary;
    b.yaw = this.spawnYaw(itinerary);
    cell.takeBoxRequest();
    return b;
  }

  prefill() {
    // Start in regime with real requested boxes on each dedicated spur (same jobs as the tables).
    for (const c of this.cells) {
      const line = this.org[c.id], b = this.requestedBox(c, [this.leg(line.id)]);
      if (b) this.enter(line, b, 0);
    }
  }

  seedDistribution() {}   // fluxo 2: os buffers enchem pelo próprio fluxo (sem caixas semeadas)

  /** Fonte ALIM (rosa): só abastece a linha IQF que passa por cima da manual e entra na parede. */
  spawnIQF() {
    const line=this.infeed[this.iqfSerial%2];
    let count = 0;
    for (const c of this.lines) for (const b of c.boxes) if (b.iqf && ++count >= 10) return false;
    const end=line.path.getPose(line.path.length);
    const itinerary=[this.leg(line.id),this.leg('ALIM',end)],yaw=this.spawnYaw(itinerary);
    const probe={size:[0.6,0.4,0.15],yaw};
    if(!this.canEnter(line,probe,0))return false;
    const b=new Box('SB35');b.iqf=true;b.yaw=yaw;
    b.itinerary=itinerary;
    this.enter(line,b,0);this.iqfSerial++;return true;
  }

  /** Fonte no piso (círculo verde, início da AUX): caixas dos robôs e da paletização manual. */
  spawn() {
    const line = this.byId.get('AUX');
    let count = 0;
    for (const c of this.lines) for (const b of c.boxes) if (!b.iqf && ++count >= 26) return false;
    const probe = { size: [0.6, 0.4, 0.15], yaw: -line.path.getPose(0).theta };
    if (!this.canEnter(line, probe, 0)) return false;
    let cell = null;
    if (this.serial % 5 !== 4) {   // 4 de cada 5 caixas para os robôs (1 para a paletização manual)
      for (let i = 0; i < this.cells.length; i++) {
        const candidate = this.cells[(this.served + i) % this.cells.length];
        if (candidate.autoAllowed && candidate.peekBoxRequest()) { cell = candidate; this.served = (this.served + i + 1) % this.cells.length; break; }
      }
    }
    const routeSerial=cell?this.serial:this.miscSerial++;
    const route = this.itinerary(cell,routeSerial);
    const b = cell ? this.requestedBox(cell, route) : new Box('SB35');
    if (!b) return false;
    b.itinerary = route; b.yaw = this.spawnYaw(route);
    if(!cell) b.manualId=L.manualPalletizing[Math.floor(routeSerial/3)%2].id;
    if (!this.canEnter(line, b, 0)) { b.dispose(); if (cell) { cell.lost.push({ sku: b.sku, job: b.job }); cell.outstanding--; } return false; }
    this.enter(line, b, 0); this.serial++; return true;
  }

  insideHub(b, hub, margin = 0.04) {
    const p = b.tp;
    if (!boxTraffic.boxes.has(b) || !p) return false;
    const [hx, hz] = boxTraffic.half(b, p.psi ?? 0);
    return Math.abs(p.x-hub.x)<=hub.halfX+hx+margin && Math.abs(p.z-hub.z)<=hub.halfZ+hz+margin &&
      p.y+b.size[2]/2>=hub.y-0.1 && p.y-b.size[2]/2<=hub.y+0.1;
  }

  update(dt, running) {
    if (running) {
      this.time+=dt;
      for(const hub of this.junctions) {
        const b=hub.owner;
        if(!b)continue;
        // dono saiu: a reserva passa para a caixa que seguiu atrás dele e ainda está dentro do cruzamento
        if(!this.insideHub(b,hub)) {
          hub.owner = null;
          outer: for (const id of hub.lines) for (const q of this.byId.get(id)?.boxes ?? []) {
            if (q !== b && this.insideHub(q,hub,-0.02)) { hub.owner = q; break outer; }
          }
        }
      }
      for (const c of this.lines) if (c.stillFor > 3) {
        const b = c.frontBox;
        // ciclo de bloqueio (2, 3 ou 4 caixas): a mais nova do ciclo recua um pouco e o ciclo se desfaz
        const cyc=[b];let q=b?.blockedBy;
        while(q&&!cyc.includes(q)&&cyc.length<5){cyc.push(q);q=q.blockedBy;}
        if(b&&q===b&&cyc.every((x)=>x.id<=b.id)) c.backOff(b, 0.3, 0.7);
      }
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0 && this.spawn()) this.spawnTimer = 1.6;   // fluxo alto (pedido: bastante caixa chegando aos robôs)
      this.iqfTimer=(this.iqfTimer??0)-dt;
      if (this.iqfTimer <= 0 && this.spawnIQF()) this.iqfTimer = 4.0;
      // Finish transfers first, preserving box orientation and checking the global traffic grid.
      for (const c of this.lines) for (const b of [...c.boxes]) {
        const leg = b.itinerary?.[0];
        if (!leg || b.s < leg.end - 1e-4 || !c.output) continue;
        let next = b.itinerary[1];
        if (!next) {
          if(b.manualId) continue;
          c.boxes.splice(c.boxes.indexOf(b), 1); boxTraffic.remove(b); b.dispose(); c.boxesOut++; this.shipped++; continue;
        }
        const dest = this.byId.get(next.id);
        if (!this.canEnter(dest, b, next.start)) {
          if(c.id==='MESA'&&['F2','F3','AUX'].includes(next.id)&&b.mesaThroughRoute){b.itinerary=b.mesaThroughRoute;b.waitReason=null;this.diverted[next.id]--;this.diverted.sorter++;continue;}
          b.waitReason=`destino ${dest.id} indisponivel`;continue;}
        c.boxes.splice(c.boxes.indexOf(b), 1); boxTraffic.remove(b); c.boxesOut++;
        b.itinerary.shift(); this.enter(dest, b, next.start);
        if(b.ghostMerge){b.ghostMerge=0;const mh=this.junctions.find((h)=>h.merge);mh?.committed.delete(b);const i=mh?.queue.indexOf(b)??-1;if(i>=0)mh.queue.splice(i,1);}   // a caixa pode voltar pela recirculação
        this.merge.merged++;
        if (next.id === 'RECIRC') this.recirculated++;
      }
    }
    for (const c of this.lines) {
      c.update(dt, running);
      if (c.manualStart !== undefined) for (const b of c.boxes) {
        b.manualStopped = !!b.manualId && b.s - c.extent(b, b.s) / 2 >= c.manualStart && Math.abs(b.s - (b._manualS ?? -Infinity)) < 1e-6;
        b._manualS = b.s;
      }
    }
    this.deadlockMonitor?.update(this,dt,running);
  }
}

