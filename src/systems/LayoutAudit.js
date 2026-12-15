import * as THREE from 'three';

/** Physical bounds captured before static batching. Internal parts of one assembly are not collisions. */
export const layoutAudit = {
  entities: [], hubs: [],
  add(id, kind, bounds, meta = {}) {
    this.entities.push({ id, kind, bounds: bounds.map(b=>b.clone()), ...meta });
  },
  rect(id, kind, x0,z0,x1,z1,y0=0,y1=2,meta={}) {
    this.add(id,kind,[new THREE.Box3(new THREE.Vector3(x0,y0,z0),new THREE.Vector3(x1,y1,z1))],meta);
  },
  capture(root,id,kind,meta={}) {
    root.updateWorldMatrix(true,true);
    const bounds=[];
    root.traverse(o=> {
      if(!o.isMesh || o.userData.indicator || o.material?.visible===false) return;
      // Proxy meshes are interaction volumes rather than physical equipment.
      if(o.material?.type==='SpriteMaterial' || o.material?.transparent && o.material.opacity===0) return;
      if(!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b=o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      // Rendered fence mesh planes still occupy a physical sheet; do not lose them to zero thickness.
      for(const axis of ['x','y','z']) if(b.max[axis]-b.min[axis]<0.00001) {b.min[axis]-=0.01;b.max[axis]+=0.01;}
      // Slender inclined rails/beams need short boxes, not one diagonal envelope.
      const local=o.geometry.boundingBox, lengths=['x','y','z'].map((axis,i)=>({axis,n:(local.max[axis]-local.min[axis])*new THREE.Vector3().setFromMatrixColumn(o.matrixWorld,i).length()})).sort((a,b)=>b.n-a.n);
      if(lengths[0].n>1&&lengths[0].n>3*lengths[1].n) {
        const axis=lengths[0].axis,n=Math.ceil(lengths[0].n/0.25);
        for(let i=0;i<n;i++) {const piece=local.clone();piece.min[axis]=local.min[axis]+(local.max[axis]-local.min[axis])*i/n;piece.max[axis]=local.min[axis]+(local.max[axis]-local.min[axis])*(i+1)/n;bounds.push(piece.applyMatrix4(o.matrixWorld));}
      } else bounds.push(b);
    });
    this.add(id,kind,bounds,meta);
  },
  allowed(a,b,intersection) {
    const c=intersection.getCenter(new THREE.Vector3());
    if(a.kind==='conveyor'&&b.kind==='conveyor'&&this.hubs.some(h=>Math.abs(c.x-h.x)<=h.half+0.1&&Math.abs(c.z-h.z)<=h.half+0.1&&intersection.min.y<h.y+0.3&&intersection.max.y>h.y-0.2)) return 'mesa de transferência compartilhada';
    if(a.kind==='building'&&b.kind==='building') return 'joined building frame / wall';
    const support=a.kind==='support'?a:b.kind==='support'?b:null;
    const other=support===a?b:a;
    if(support&&other.id===support.line) return 'portal supporting its conveyor';
    if(support&&other.kind==='mezzanine'&&intersection.max.y-intersection.min.y<0.04) return 'portal foot mounted on deck';
    const machine=a.kind==='machine'?a:b.kind==='machine'?b:null;
    const line=a.kind==='conveyor'?a:b.kind==='conveyor'?b:null;
    if(machine&&line&&machine.lines?.includes(line.id)) return 'transportador no túnel da máquina';
    const car=a.kind==='carousel'?a:b.kind==='carousel'?b:null;
    const pal=a.kind==='palletConveyor'?a:b.kind==='palletConveyor'?b:null;
    if(car&&pal&&car.cell===pal.cell) return 'estação de transferência de paletes';
    const mag=a.kind==='magazine'?a:b.kind==='magazine'?b:null;
    if(mag&&pal&&mag.cell===pal.cell&&pal.infeed) return 'magazine sobre transportador de vazios';
    if((a.kind==='dock'&&['GF-PASS','GF-M2','GF-M3','GF-RETURN','M2-OUT','M3-OUT','SPINE','GF-DISPATCH'].includes(b.id))||(b.kind==='dock'&&['GF-PASS','GF-M2','GF-M3','GF-RETURN','M2-OUT','M3-OUT','SPINE','GF-DISPATCH'].includes(a.id))) return 'transportador integrado à girafa';
    // AABB is conservative around round annuli; reject only empty square corners geometrically.
    if(car) {
      const box=car.bounds[0],x=(box.min.x+box.max.x)/2,z=(box.min.z+box.max.z)/2,r=(box.max.x-box.min.x)/2;
      const px=Math.max(intersection.min.x,Math.min(x,intersection.max.x)),pz=Math.max(intersection.min.z,Math.min(z,intersection.max.z));
      if(Math.hypot(px-x,pz-z)>r) return 'candidato AABB fora do anel circular';
    }
    return null;
  },
  run(log=true) {
    const conflicts=[], connections=[], overpasses=[];
    const overlap=new THREE.Box3(), size=new THREE.Vector3();
    for(let i=0;i<this.entities.length;i++) for(let j=i+1;j<this.entities.length;j++) {
      const a=this.entities[i],b=this.entities[j]; let collision=null,reason=null;
      for(const p of a.bounds) for(const q of b.bounds) {
        overlap.copy(p).intersect(q);
        if(overlap.isEmpty()) continue;
        overlap.getSize(size);
        if(Math.min(size.x,size.y,size.z)<0.008) continue; // 8 mm assembly/contact tolerance
        const allowed=this.allowed(a,b,overlap);
        if(allowed) reason=allowed;
        else collision={a:a.id,b:b.id,overlap:size.toArray().map(v=>+v.toFixed(3)),center:overlap.getCenter(new THREE.Vector3()).toArray().map(v=>+v.toFixed(3))};
      }
      if(collision) conflicts.push(collision); else if(reason) connections.push({a:a.id,b:b.id,reason});
    }
    const lines=this.entities.filter(e=>e.kind==='conveyor');
    for(let i=0;i<lines.length;i++) for(let j=i+1;j<lines.length;j++) {
      let gap=Infinity,at=null;
      for(const p of lines[i].bounds) for(const q of lines[j].bounds) {
        if(Math.min(p.max.x,q.max.x)-Math.max(p.min.x,q.min.x)<0.008||Math.min(p.max.z,q.max.z)-Math.max(p.min.z,q.min.z)<0.008) continue;
        const clearance=Math.max(p.min.y-q.max.y,q.min.y-p.max.y);
        if(clearance>0.008&&clearance<gap) {gap=clearance;at=[(Math.max(p.min.x,q.min.x)+Math.min(p.max.x,q.max.x))/2,(Math.max(p.min.z,q.min.z)+Math.min(p.max.z,q.max.z))/2];}
      }
      if(at) {
        const row={a:lines[i].id,b:lines[j].id,clearance:+gap.toFixed(3),at:at.map(v=>+v.toFixed(3))};
        // Near a same-level transfer, diverging ramp envelopes approach continuously.
        const interfaceNear=this.hubs.some(h=>Math.hypot(h.x-at[0],h.z-at[1])<h.half+0.6);
        if(gap>=0.6) overpasses.push(row);
        else if(!interfaceNear&&!conflicts.some(c=>c.a===row.a&&c.b===row.b)) conflicts.push({...row,type:'vertical clearance below 0.6 m'});
      }
    }
    const report={entities:this.entities.length,conflicts,connections,overpasses,tolerance:0.008,minimumOverpassClearance:0.6};
    if(log) { console.info(`[VIBRA AABB] ${conflicts.length} conflitos; ${connections.length} interfaces de processo`); if(conflicts.length) console.table(conflicts); console.table(connections); }
    return report;
  },
};
