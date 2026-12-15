import {insideTransfer} from './TransferModules.js';
import {continuousTransport} from './ContinuousTransport.js';
import * as THREE from 'three';
import { Conveyor } from './Conveyor.js';
import { polylineDefinition } from './PolylinePath.js';
import { HeightProfile } from './HeightProfile.js';
import { box, cyl, V } from '../scene/Prims.js';
import { materials } from '../materials/MaterialLibrary.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { colliders } from '../interaction/Colliders.js';
import { boxTraffic } from './BoxTraffic.js';
import { insideBuilding } from '../config/vibraLayout.js';
import { nearestS } from './PolylinePath.js';
import { cellLayout } from '../config/cellLayout.js';
import { layoutAudit } from '../systems/LayoutAudit.js';

const newFrame=new THREE.MeshStandardMaterial({name:'TeknikeTransport',color:0x7b838b,roughness:0.42,metalness:0.35});
const existingFrame=new THREE.MeshStandardMaterial({name:'ExistingTransport',color:0x7b838b,roughness:0.45,metalness:0.3});
const skinPose = {}, slopeAxis = new THREE.Vector3(), yawAxis = new THREE.Vector3(0, 1, 0);
const slopeRotation = new THREE.Quaternion(), yawRotation = new THREE.Quaternion();
const distanceToSegment=(x,z,a,b)=>{const dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz,t=l2?Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/l2)):0;return Math.hypot(x-a.x-t*dx,z-a.z-t*dz);};

export class PolylineConveyor extends Conveyor {
  static overhead=[];
  constructor({spec,parent,hubs=[],standardSkin=null}) {
    const levels=spec.levels??[{all:cellLayout.boxLine.top}], initial=levels[0].all??levels[0].y;
    const def=polylineDefinition(spec,{topHeight:initial,customGeometry:true,elevated:true,speed:1.15});   // esteiras mais rápidas: menos tempo até os robôs e mais vazão no merge
    super({def,parent});
    this.spec=spec;this.heightProfile=new HeightProfile(this.path,levels,spec);
    this.hubs=hubs;
    this.top=this.topAt(0);
    if(spec.id==='L1') {
      const a=nearestS(this.path,{x:-5.71,z:8}),b=nearestS(this.path,{x:-5.71,z:18.4});
      this.guideOmissions=[[Math.min(a,b),Math.max(a,b)]];
    }
    const frame=spec.kind==='existing'?existingFrame:newFrame;
    const widthAt=s=>this.path.segmentAt(s).width??this.width;
    const atHub=p=>hubs.some(h=>Math.abs(p.x-h.x)<h.halfX&&Math.abs(p.z-h.z)<h.halfZ&&Math.abs(this.topAt(p.s)-h.y)<0.02);
    const offset=(p,lat)=>({x:p.x-Math.sin(p.theta)*lat,z:p.z+Math.cos(p.theta)*lat});
    if(standardSkin) standardSkin.addTo(this,hubs);
    // padrão STEP: a pele já traz correia e perfis; guarda-corpo (guias) só nas linhas de roletes
    continuousTransport(this,frame,hubs,{belt:!standardSkin,frameRails:!standardSkin,guides:!standardSkin||!!(spec.id.startsWith('DIST-')||spec.rollers)});
    if(spec.id.startsWith('DIST-')||spec.rollers) {
      const matrices=[],q=new THREE.Quaternion(),axis=new THREE.Vector3(0,1,0),pitch=0.065;
      for(let s=pitch/2;s<this.path.length;s+=pitch) {
        if(insideTransfer(this,s,hubs,0.02))continue;
        const p=this.path.getPose(s),w=widthAt(s);
        q.setFromUnitVectors(axis,V(-Math.sin(p.theta),0,Math.cos(p.theta)));
        matrices.push(new THREE.Matrix4().compose(V(p.x,this.topAt(s)-0.025,p.z),q,V(0.025,w-0.025,0.025)));
      }
      const rollers=new THREE.InstancedMesh(new THREE.CylinderGeometry(1,1,1,10),materials.rollerMaterial(),matrices.length);
      matrices.forEach((m,i)=>rollers.setMatrixAt(i,m));rollers.computeBoundingSphere();this.root.add(rollers);
    }
    this.supports=[];
    for(let s=0.4;s<this.path.length-0.15;s+=2.5) {
      if(spec.id==='GF-PASS'||this.path.segmentAt(s).kind==='arc') continue; // supported by the GF-01 frame itself
      const p={...this.path.getPose(s),s},top=this.topAt(s),w=widthAt(s);
      if(standardSkin&&top<1.3) continue; // linha de piso: os pés vêm do STEP (esteira do Minuano)
      if(atHub(p)) continue;
      const supportFloor=cellLayout.conveyorSupportMezzanine ?? cellLayout.mezzanine;
      const deck=supportFloor.decks.concat(supportFloor.walkways).some(d=>p.x>d.minX&&p.x<d.maxX&&p.z>d.minZ&&p.z<d.maxZ)?supportFloor.height:0;
      if(deck>top-0.3) continue;
      const overhead=new Set(PolylineConveyor.overhead.filter(o=>o.id!==spec.id&&o.maxY>=top+0.7&&o.points.some((a,i)=>i>0&&distanceToSegment(p.x,p.z,o.points[i-1],a)<0.7)).map(o=>o.id));
      // linha aérea sem mezanino embaixo: mantém só a travessa curta sob a esteira.
      if(deck===0&&top>2.4&&spec.id!=='GF-DISPATCH'&&!overhead.size) {
        if(!insideBuilding(p.x,p.z,0.3)) continue;
        const sp=w+0.12;
        box(this.root,0.08,0.1,sp+0.12,newFrame,p.x,top-0.25,p.z,{ry:-p.theta});
        continue;
      }
      let off=w/2+0.12;
      const obstacles=cellLayout.vibraGroundObstacles??[];
      const blocked=a=>(deck===0&&((a.x>8.8&&a.x<11.8)||(a.x>-3.1&&a.x<-1.55&&a.z>6&&a.z<19)))||(spec.id!=='GF-DISPATCH'&&!insideBuilding(a.x,a.z,0.24))||obstacles.some(o=>o.id!==spec.id&&!overhead.has(o.id)&&a.x>o.minX-0.15&&a.x<o.maxX+0.15&&a.z>o.minZ-0.15&&a.z<o.maxZ+0.15);
      let pair;
      for(const extra of [0,0.35,0.75,1.1]) { const test=[offset(p,-off-extra),offset(p,off+extra)];if(test.every(a=>!blocked(a))) {pair=test;break;} }
      if(!pair) continue;
      if(spec.id==='GF-DISPATCH'&&p.x<-6) continue;
      for(const a of pair) {
        if(PolylineConveyor.supportRegistry.some(b=>Math.hypot(a.x-b.x,a.z-b.z)<0.27)) continue;
        PolylineConveyor.supportRegistry.push(a);
      const leg=top>2?0.08:0.045,h=top-0.2-deck;
        box(this.root,leg,h,leg,newFrame,a.x,deck+h/2,a.z);
        box(this.root,leg*2.1,0.018,leg*2.1,'steelDark',a.x,deck+0.009,a.z,{cast:false});
        this.supports.push({x:a.x,z:a.z,y0:deck,y1:top-0.2});
      }
      const span=Math.hypot(pair[1].x-pair[0].x,pair[1].z-pair[0].z);
      box(this.root,0.08,0.1,span+0.12,newFrame,p.x,top-0.25,p.z,{ry:-p.theta});
    }
    if(spec.endStop)this.buildEndStop();
    colliders.fromGeometry(this.root,spec.id);
    for(const [i,a] of this.supports.entries()) layoutAudit.rect(`${spec.id}-support-${i}`,'support',a.x-0.08,a.z-0.08,a.x+0.08,a.z+0.08,a.y0,a.y1,{line:spec.id});
    mergeStatic(this.root,{name:`Polyline:${spec.id}`});
  }
  topAt(s) { return this.heightProfile?this.heightProfile.heightAt(s)+(this.spec?.rollers||this.id.startsWith('DIST-')?0.003:0):this.top; }
  poseAt(b,s,out={}) {
    super.poseAt(b,s,out);
    const theta=out.theta;
    // APOIO REAL na correia: a inclinação vem dos dois pontos de apoio (frente e fundo da caixa) — nas
    // transições da rampa a caixa vai inclinando aos poucos; na crista ela se apoia na quina (não afunda)
    const half=Math.max(0.05,this.extent(b,s)/2),s1=Math.max(0,s-half),s2=Math.min(this.path.length,s+half);
    const a=s2-s1>1e-3?Math.atan2(this.topAt(s2)-this.topAt(s1),s2-s1):Math.atan(this.heightProfile?.slopeAt(Math.max(0,s))??0);
    const t=Math.tan(a);let base=-Infinity;
    for(let k=0;k<=6;k++){const q=s1+(s2-s1)*k/6;base=Math.max(base,this.topAt(q)-t*(q-s));}
    if(!Number.isFinite(base))base=this.topAt(s);
    out.x-=Math.cos(theta)*Math.sin(a)*b.size[2]/2;
    out.z-=Math.sin(theta)*Math.sin(a)*b.size[2]/2;
    out.y=base+Math.cos(a)*b.size[2]/2+0.002;
    out.slope=a;return out;
  }
  poseBox(b,at=null) {
    const p=at??this.poseAt(b,b.s,skinPose);
    // Regra do cliente: nas CURVAS de correia a caixa gira junto com a esteira (orientação constante em relação a ela).
    // Nos ROLETES e entradas de sorter (DIST) ela NÃO gira: só muda de direção.
    // (inclui a ENTRADA DO ROBÔ, *-FEED: quem orienta a caixa para a camada é a mesa giratória)
    if(this.spec.id.startsWith('DIST-')||this.spec.rollers||this.spec.id.endsWith('-FEED')){b._alignLine=null;}
    else {const same=b._alignLine===this&&b._alignS!==undefined;
     if(same){let dc=p.theta-b._curveTheta;dc=Math.atan2(Math.sin(dc),Math.cos(dc));b.yaw=(b.yaw??0)-dc;}
     // na CORREIA endireita até o quarto de volta mais próximo: caixa de lado continua de lado.
     let d=-p.theta-(b.yaw??0);d-=Math.round(d/(Math.PI/2))*(Math.PI/2);
     const step=same?Math.min(Math.abs(d),6*Math.abs(b.s-b._alignS)):0;
     b.yaw=(b.yaw??0)+Math.sign(d)*step;
     b._alignLine=this;b._alignS=b.s;b._curveTheta=p.theta;}
    const yaw=this.psi(b);
    b.mesh.position.set(p.x,p.y,p.z);
    slopeAxis.set(Math.sin(p.theta),0,-Math.cos(p.theta));
    slopeRotation.setFromAxisAngle(slopeAxis,-p.slope);
    yawRotation.setFromAxisAngle(yawAxis,yaw);
    b.mesh.quaternion.copy(slopeRotation).multiply(yawRotation);
    boxTraffic.set(b,p.x,p.y,p.z,yaw);
  }
}
