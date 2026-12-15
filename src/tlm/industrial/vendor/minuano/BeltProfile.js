import * as THREE from 'three';
import { mergeStatic } from '../systems/Optimizer.js';

const profiles = new WeakMap();
const key = v => `${Math.round(v.x*1e5)},${Math.round(v.y*1e5)},${Math.round(v.z*1e5)}`;

/** Material batching in the STEP must not turn motors/bearings into stretchable rails. */
export function beltProfile(asset) {
  if (profiles.has(asset)) return profiles.get(asset);
  const sample = asset.getNode('TAG 19187'), entries = [], bounds = new THREE.Box3(), zs = [];
  asset.root.updateMatrixWorld(true);
  sample.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
    g.computeBoundingBox(); const material = [].concat(o.material)[0];
    if (material.name === 'mat_0') bounds.union(g.boundingBox);
    const p = g.attributes.position, n = p.count/3, parent = Array.from({length:n},(_,i)=>i), vertices = new Map();
    const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (let t=0;t<n;t++) for(let k=0;k<3;k++) {
      const v = new THREE.Vector3().fromBufferAttribute(p,t*3+k), id=key(v); zs.push(v.z);
      if(vertices.has(id)) parent[find(t)]=find(vertices.get(id)); else vertices.set(id,t);
    }
    const groups = new Map();
    for(let t=0;t<n;t++) {const id=find(t);if(!groups.has(id))groups.set(id,[]);groups.get(id).push(t);}
    for(const tris of groups.values()) {
      const points=[];for(const t of tris)for(let k=0;k<3;k++)points.push(new THREE.Vector3().fromBufferAttribute(p,t*3+k));
      const box=new THREE.Box3().setFromPoints(points);
      entries.push({name:o.name,material,points,box});
    }
    g.dispose();
  });
  const min=bounds.min.z,max=bounds.max.z,L=max-min,cx=(bounds.min.x+bounds.max.x)/2,top=bounds.max.y;
  const sorted=[...new Set(zs.map(z=>Math.round(z*1e5)/1e5))].sort((a,b)=>a-b);
  const gaps=sorted.slice(1).map((b,i)=>({a:sorted[i],b,width:b-sorted[i]})).filter(g=>g.a>min+L*.15&&g.b<max-L*.15).sort((a,b)=>b.width-a.width);
  const gap=gaps[0]??{a:min+L*.4,b:min+L*.6};
  const profile={entries,bounds,min,max,L,cx,top,halfWidth:(bounds.max.x-bounds.min.x)/2,gap};
  for(const e of entries)e.rigid=e.material.name!=='mat_0' && e.box.max.z-e.box.min.z<L*.9;
  profiles.set(asset,profile);return profile;
}

function clip(poly,z,above) {
  const result=[];
  for(let i=0;i<poly.length;i++) {
    const a=poly[i],b=poly[(i+1)%poly.length],ina=above?a.z>=z-1e-8:a.z<=z+1e-8,inb=above?b.z>=z-1e-8:b.z<=z+1e-8;
    if(ina)result.push(a);if(ina!==inb)result.push(a.clone().lerp(b,(z-a.z)/(b.z-a.z)));
  }
  return result;
}

/** Rigid end assemblies + lengthened rail/belt faces; curves subdivide only those long faces. */
/** frameGaps: [{side:±1, s0, s1}] = trechos do perfil lateral a abrir (ponta de outra esteira encostada na lateral). */
export function buildProfile(asset,{id,parent,path,top0,top1,width=.6,rollers=false,frameGaps=null}) {
  const source=beltProfile(asset), L=path.length, rise=top1-top0, slope=Math.atan2(rise,L), run=Math.hypot(L,rise), curved=path.segments.some(s=>s.kind==='arc');
  const root=new THREE.Group();root.name=id;parent.add(root);root.userData.rigidAssemblies=[];
  const left=source.gap.a-source.min,right=source.max-source.gap.b,middle=run-left-right;
  const mapZ=z=>middle>.02 ? z<source.gap.a?z-source.min:z>source.gap.b?run-(source.max-z):left+(z-source.gap.a)/(source.gap.b-source.gap.a)*middle : (z-source.min)/source.L*run;
  const lateral=x=>Math.abs(x)<=source.halfWidth?x*width/(2*source.halfWidth):x+Math.sign(x)*(width/2-source.halfWidth);
  const sourceZ=u=>middle>.02 ? u<left?source.min+u:u>run-right?source.max-(run-u):source.gap.a+(u-left)/middle*(source.gap.b-source.gap.a) : source.min+u/run*source.L;
  const cuts=(frameGaps??[]).flatMap(g=>[g.s0,g.s1].map(sv=>sourceZ(sv/L*run)));
  // polígono do perfil lateral (fora da lona) dentro de uma abertura: não entra
  const open=poly=>{
    if(!frameGaps?.length)return false;
    const c=poly.reduce((a,p)=>a.add(p),new THREE.Vector3()).multiplyScalar(1/poly.length),dx=c.x-source.cx;
    if(Math.abs(dx)<source.halfWidth*.97)return false;
    const sv=mapZ(c.z)/run*L,side=Math.sign(dx);
    return frameGaps.some(g=>g.side===side&&sv>g.s0&&sv<g.s1);
  };
  const at=u=>{const s=Math.max(0,Math.min(L,u/run*L)),p=path.getPose(s);return {...p,y:top0+rise*s/L};};
  const map=(point,anchor=null)=>{
    const u=mapZ(anchor?.z??point.z),p=at(u),cs=Math.cos(p.theta),sn=Math.sin(p.theta),c=Math.cos(slope),s=Math.sin(slope);
    const du=anchor?point.z-anchor.z:0,dy=point.y-source.top,lat=anchor?lateral(anchor.x-source.cx)+point.x-anchor.x:lateral(point.x-source.cx);
    return new THREE.Vector3(p.x+cs*(du*c-dy*s)-sn*lat,p.y+du*s+dy*c,p.z+sn*(du*c-dy*s)+cs*lat);
  };
  for(const e of source.entries) {
    if(rollers&&e.material.name==='mat_0')continue;
    const output=[], anchor=e.rigid?e.box.getCenter(new THREE.Vector3()):null;
    if(anchor)for(const p of e.points)output.push(...map(p,anchor).toArray());
    else for(let t=0;t<e.points.length;t+=3) {
      const tri=e.points.slice(t,t+3), min=Math.min(...tri.map(v=>v.z)),max=Math.max(...tri.map(v=>v.z));
      const planes=[min];
      if(curved) {
        const bands=Math.max(1,Math.ceil(run/.10));
        for(let i=1;i<bands;i++) {const z=source.min+source.L*i/bands;if(z>min+1e-7&&z<max-1e-7)planes.push(z);}
      }
      for(const z of [source.gap.a,source.gap.b,...cuts])if(z>min+1e-7&&z<max-1e-7)planes.push(z);
      planes.push(max);planes.sort((a,b)=>a-b);
      if(max-min<1e-7){for(const p of tri)output.push(...map(p).toArray());continue;}
      for(let b=0;b<planes.length-1;b++) {
        const poly=clip(clip(tri,planes[b],true),planes[b+1],false);
        if(poly.length>2&&open(poly))continue;
        for(let i=1;i+1<poly.length;i++)for(const p of [poly[0],poly[i],poly[i+1]])output.push(...map(p).toArray());
      }
    }
    const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(output,3));
    geometry.computeVertexNormals();geometry.computeBoundingBox();geometry.computeBoundingSphere();
    const mesh=new THREE.Mesh(geometry,e.material);mesh.name=`${id}:${e.name}`;
    mesh.userData.rigidAssembly=!!e.rigid;mesh.userData.sourceRadius=e.rigid?new THREE.Sphere().setFromPoints(e.points).radius:0;
    if(e.rigid){const centre=e.points.reduce((a,p)=>a.add(p),new THREE.Vector3()).multiplyScalar(1/e.points.length),outCentre=new THREE.Vector3();for(let i=0;i<output.length;i+=3)outCentre.add(new THREE.Vector3(output[i],output[i+1],output[i+2]));outCentre.multiplyScalar(3/output.length);let sourceRadius=0,renderedRadius=0;for(let i=0;i<e.points.length;i++){sourceRadius=Math.max(sourceRadius,e.points[i].distanceTo(centre));renderedRadius=Math.max(renderedRadius,new THREE.Vector3().fromArray(output,i*3).distanceTo(outCentre));}root.userData.rigidAssemblies.push({name:e.name,sourceRadius,renderedRadius});}
    root.add(mesh);
  }
  // Sem colunas/sapatas até o chão: esteiras sempre sem pés (pedido do usuário, 2026-12-10 e 2026-12-14).
  if(rollers) {
    const n=Math.max(2,Math.floor(L/.065)),mesh=new THREE.InstancedMesh(new THREE.CylinderGeometry(.025,.025,1,12),new THREE.MeshStandardMaterial({color:0xc9cfd5,metalness:.85,roughness:.28}),n),axis=new THREE.Vector3(0,1,0);
    for(let i=0;i<n;i++){const s=L*(i+.5)/n,p=path.getPose(s),q=new THREE.Quaternion().setFromUnitVectors(axis,new THREE.Vector3(-Math.sin(p.theta),0,Math.cos(p.theta)));mesh.setMatrixAt(i,new THREE.Matrix4().compose(new THREE.Vector3(p.x,top0+rise*s/L-.025,p.z),q,new THREE.Vector3(1,width,1)));}
    mesh.name='minuano-rollers';root.add(mesh);
  }
  root.userData.supportCount=0;
  mergeStatic(root,{name:`${id}:minuano`});
  root.userData.kind=rollers?'ROL':'EMB';root.userData.profile='MINUANO';return root;
}
