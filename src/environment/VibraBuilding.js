import * as THREE from 'three';
import { Building } from './Building.js';
import { cellLayout } from '../config/cellLayout.js';
import { box, beam, cyl, V } from '../scene/Prims.js';
import { colliders } from '../interaction/Colliders.js';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { coldDock, refrigeratedTruck } from './ColdStorageDock.js';

/** L-shaped shell; original FabricaVirtual trusses/purlins are reused for both roof bays. */
export class VibraBuilding extends Building {
  buildWalls() {
    const r=this.root,B=cellLayout.building,H=B.height,t=B.wallThickness;
    this.sections=[];
    const wall=(a,b,id,door=false)=> {
      const g=new THREE.Group(),len=Math.hypot(b.x-a.x,b.z-a.z),yaw=-Math.atan2(b.z-a.z,b.x-a.x);
      g.position.set((a.x+b.x)/2,0,(a.z+b.z)/2);g.rotation.y=yaw;r.add(g);
      box(g,len,1.15,t,'wallBase',0,-0.575,0,{cast:false});
      if(door) {
        coldDock(g,len,H,t,Number(id.split('-')[1]));
      } else {
        box(g,len,1.2,t,'wallBase',0,0.6,0,{cast:false});
        box(g,len,3.3,t,'wallPaint',0,2.85,0,{cast:false});
        box(g,len,H-4.5,t*0.5,'cladding',0,4.5+(H-4.5)/2,0,{cast:false});
      }
      colliders.fromGeometry(g,'building-wall');
      layoutAudit.capture(g,id,'building');this.sections.push(g);
    };
    const p=B.footprint;
    for(let i=0;i<p.length-1;i++) wall(p[i],p[i+1],`Wall-${i}`);
    const x=B.westDocks.wallX, docks=[...B.westDocks.sawtoothDocks].sort((a,b)=>Math.min(a.from,a.to)-Math.min(b.from,b.to));
    this.dockPlacements=[];
    // Each return follows the truck axis, outside the loading envelope.
    // Axis-aligned returns across a 2.3 m tooth cut either the trailer or its approach.
    const halfFace=2.2, projection=halfFace/Math.SQRT2;
    const dockX=x-projection-.05, outerX=dockX-projection;
    const apronStart=(docks[0].from+docks[0].to)/2-projection-2;
    const apronEnd=(docks.at(-1).from+docks.at(-1).to)/2+projection+2;
    this.dockApron={outerX,minZ:apronStart,maxZ:apronEnd};
    wall({x,z:B.minZ},{x,z:apronStart},'West-north');
    const apron=[{x,z:apronStart}];
    let previous=apron[0];
    for(const [i,d] of docks.entries()) {
      const at={x:dockX,z:(d.from+d.to)/2};
      const a={x:dockX+projection,z:at.z-projection};
      const b={x:outerX,z:at.z+projection};
      wall(previous,a,`Dock-${i}-return`);
      wall(a,b,`Dock-${i}-door`,true);
      apron.push(a,b);previous=b;
      this.dockPlacements.push({...at,yaw:-3*Math.PI/4,width:halfFace*2});
      this.buildTruck(at,i);
    }
    wall(previous,{x,z:apronEnd},'Apron-south');
    wall({x,z:apronEnd},{x,z:B.maxZ},'West-end');
    apron.push({x,z:apronEnd});
    const slab=new THREE.ShapeGeometry(new THREE.Shape(apron.map(p=>new THREE.Vector2(p.x,-p.z))));slab.rotateX(-Math.PI/2);
    for(const y of [0,H]) {
      const cover=new THREE.Mesh(slab,new THREE.MeshStandardMaterial({color:y?0xaab2b8:0xdce0e2,roughness:0.75,side:THREE.DoubleSide}));
      cover.position.y=y;cover.name=`DockApron-${y?'roof':'floor'}`;r.add(cover);
    }
    colliders.addGroundExtension(apron.map((p,i)=>i===0||i===apron.length-1?{...p,x:x+1}:p));
    const asphalt=new THREE.MeshStandardMaterial({name:'DockYardAsphalt',color:0x44484a,roughness:0.98});
    box(r,24,0.12,48,asphalt,-18.4,-1.21,-17,{cast:false});
  }
  buildTruck(at,index) {
    const g=refrigeratedTruck(this.root,at,index);
    colliders.fromGeometry(g,`DockTruck-${index+1}`);
    // Loading floor is continuous with the warehouse, beyond its old rectangle.
    const floor=[[-1.215,-1.5],[1.215,-1.5],[1.215,13.7],[-1.215,13.7]].map(([x,z])=>{
      const p=g.localToWorld(new THREE.Vector3(x,1.15,z));return {x:p.x,z:p.z};
    });
    colliders.addGroundExtension(floor);
  }
  buildColumnsAndRoof() {
    const root=this.root,original=this.b;
    const bays=[{minX:-6.4,maxX:12.3,minZ:-29,maxZ:30},{minX:12.3,maxX:22,minZ:-29,maxZ:-10}];
    this.roofGroups=[];
    for(const [i,b] of bays.entries()) {
      const g=new THREE.Group();g.name=`RoofBay-${i}`;g.rotation.y=-Math.PI/2;root.add(g);
      this.root=g;this.leftEnd=g;this.b={minX:b.minZ,maxX:b.maxZ,minZ:-b.maxX,maxZ:-b.minX,height:8,columnSpacing:6.5};
      Building.prototype.buildColumnsAndRoof.call(this);
      g.updateWorldMatrix(true,true);
      // Keep structural supports against the outside wall, never in the loading aisle.
      const westPosts=[];
      g.traverse(m=>{if(m.isMesh&&m.position.y<4.5&&m.scale.y>7&&m.scale.x<.5&&m.scale.z<.5){
        const v=m.getWorldPosition(new THREE.Vector3());
        if(v.x < -6 && !westPosts.some(p=>Math.abs(p.z-v.z)<.4))westPosts.push(v);
      }});
      for(const post of westPosts){
        const apron=this.dockApron;
        const atDocks=post.z>=apron.minZ&&post.z<=apron.maxZ, target=atDocks?apron.outerX-.3:-6.7;
        const parts=[];g.traverse(m=>{if(m.isMesh){const v=m.getWorldPosition(new THREE.Vector3());if(v.y<4.5&&Math.hypot(v.x-post.x,v.z-post.z)<.4)parts.push(m);}});
        // trecho das docas: sem pilar no caminho (a empilhadeira entra direto nas docas)
        if(atDocks){for(const m of parts)m.removeFromParent();continue;}
        for(const m of parts)m.position.z+=post.x-target;
        box(root,.6,1.15,.6,'wallBase',target,-.575,post.z);
        beam(root,V(target,7.4,post.z),V(post.x,7.4,post.z),.18,.28,'structure');
      }
      g.updateWorldMatrix(true,true);
      const columns=new Set();
      const obstructed=[];
      g.traverse(m=>{if(m.isMesh&&m.scale.y>7&&m.scale.x<0.5&&m.scale.z<0.5) {
        const v=m.getWorldPosition(new THREE.Vector3());
        if(cellLayout.vibraGroundObstacles.some(o=>v.x>o.minX-0.25&&v.x<o.maxX+0.25&&v.z>o.minZ-0.25&&v.z<o.maxZ+0.25)) obstructed.push(v);
      }});
      const remove=[];g.traverse(m=>{if(m.isMesh) {
        const v=m.getWorldPosition(new THREE.Vector3());
        if(v.y<4.5&&obstructed.some(c=>Math.hypot(v.x-c.x,v.z-c.z)<0.4)) remove.push(m);
      }});remove.forEach(m=>m.removeFromParent());
      g.traverse(m=> {
        if(m.isMesh&&m.scale.y>7&&m.scale.x<0.5&&m.scale.z<0.5) {
          const v=m.getWorldPosition(new THREE.Vector3()),key=`${v.x.toFixed(1)},${v.z.toFixed(1)}`;
          if(!columns.has(key)) {columns.add(key);}
        }
      });
      colliders.fromGeometry(g,'building-column');
      layoutAudit.capture(g,`RoofBay-${i}`,'building');this.roofGroups.push(g);
      for(let z=b.minZ+3;z<b.maxZ;z+=6.5) for(const x of [b.minX+(b.maxX-b.minX)*0.3,b.minX+(b.maxX-b.minX)*0.7]) box(root,0.18,0.06,1.8,'lampEmissive',x,7.15,z,{cast:false});
    }
    this.root=root;this.b=original;this.ridge=9;
  }
  buildUtilities() {}
  buildSignage() {}
  buildLamps() {}
  roofY(z) {return Building.prototype.roofY.call(this,z);}
}
