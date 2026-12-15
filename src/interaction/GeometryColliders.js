import * as THREE from 'three';
import { layout } from '../config/layout.js';

function clip(points,y,above) {
  const out=[];
  for(let i=0;i<points.length;i++) {
    const a=points[i],b=points[(i+1)%points.length],ia=above?a.y>=y:a.y<=y,ib=above?b.y>=y:b.y<=y;
    if(ia)out.push(a);
    if(ia!==ib)out.push(a.clone().lerp(b,(y-a.y)/(b.y-a.y)));
  }
  return out;
}
/** Physical triangle footprints, clipped to the pedestrian body height, before batching. */
export function geometryColliders(world,root,tag) {
  root.updateWorldMatrix(true,true);
  root.traverse(m=>{
    if(!m.isMesh||m.isInstancedMesh||!m.visible||m.userData.walkable||m.userData.indicator||m.material?.visible===false||m.material?.transparent&&m.material.opacity===0) return;
    const pos=m.geometry.attributes.position,index=m.geometry.index;if(!pos)return;
    const count=index?index.count:pos.count;
    for(const [level,lo,hi] of [[null,0.06,1.71],['mezz',layout.mezzanine.height+0.06,layout.mezzanine.height+Math.max(0,...(layout.mezzanine.crossovers??[]).map(c=>c.rise))+1.71]]) {
      const seen=new Set();
      for(let i=0;i<count;i+=3) {
        let p=[0,1,2].map(k=>new THREE.Vector3().fromBufferAttribute(pos,index?index.getX(i+k):i+k).applyMatrix4(m.matrixWorld));
        p=clip(p,lo,true);if(!p.length)continue;p=clip(p,hi,false);if(p.length<2)continue;
        const b=new THREE.Box3().setFromPoints(p),polygon=p.map(v=>({x:v.x,z:v.z}));
        const key=polygon.map(v=>`${v.x.toFixed(4)},${v.z.toFixed(4)}`).sort().join('|');if(seen.has(key))continue;seen.add(key);
        world.addRect(b.min.x,b.min.z,b.max.x,b.max.z,{tag,level,polygon,source:m.uuid,minY:b.min.y,maxY:b.max.y});
      }
    }
  });
}

export function polygonHit(poly,x,z) {
  let inside=false,best={x,z,distance:Infinity};
  for(let i=0,j=poly.length-1;i<poly.length;j=i++) {
    const a=poly[j],b=poly[i],dx=b.x-a.x,dz=b.z-a.z,n=dx*dx+dz*dz,t=n?Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/n)):0;
    const px=a.x+t*dx,pz=a.z+t*dz,distance=Math.hypot(x-px,z-pz);
    if(distance<best.distance)best={x:px,z:pz,distance};
    if((a.z>z)!==(b.z>z)&&x<(b.x-a.x)*(z-a.z)/(b.z-a.z)+a.x)inside=!inside;
  }
  return {...best,inside};
}
