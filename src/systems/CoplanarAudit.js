import * as THREE from 'three';

let serial=0;
const names=new Map();
function part(mesh){
  if(!mesh.userData.auditPart){const id=++serial;mesh.userData.auditPart=id;names.set(id,`${mesh.parent?.name||'scene'}/${mesh.name||mesh.material?.name||'mesh'}#${id}`);}
  return mesh.userData.auditPart;
}
export function tagAuditGeometry(geometry,mesh){
  if(!geometry.attributes.auditPart)geometry.setAttribute('auditPart',new THREE.Float32BufferAttribute(new Float32Array(geometry.attributes.position.count).fill(part(mesh)),1));
  return geometry;
}
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const area=p=>Math.abs(p.reduce((s,a,i)=>s+a[0]*p[(i+1)%p.length][1]-a[1]*p[(i+1)%p.length][0],0))/2;
function half(poly,a,b,sign,inside=true,padding=0){
  const out=[];if(!poly.length)return out;
  for(let i=0;i<poly.length;i++){
    const p=poly[i],q=poly[(i+1)%poly.length],d=cross(a,b,p)*sign+padding*Math.hypot(b[0]-a[0],b[1]-a[1]),e=cross(a,b,q)*sign+padding*Math.hypot(b[0]-a[0],b[1]-a[1]),ip=inside?d>=0:d<=0,iq=inside?e>=0:e<=0;
    if(ip)out.push(p);if(ip!==iq){const t=d/(d-e);out.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t]);}
  }return out;
}
function intersection(p,t){const sign=Math.sign(cross(...t));for(let i=0;i<3&&p.length;i++)p=half(p,t[i],t[(i+1)%3],sign);return p;}
function subtract(p,t){
  const overlap=intersection(p,t);if(overlap.length<3||area(overlap)<1e-10)return [p];
  const out=[],sign=Math.sign(cross(...t));let inside=p;
  for(let i=0;i<3&&inside.length;i++){const outside=half(inside,t[i],t[(i+1)%3],sign,false,0.00002);if(outside.length>=3&&area(outside)>1e-10)out.push(outside);inside=half(inside,t[i],t[(i+1)%3],sign,true,0.00002);}
  return out;
}
function dynamic(mesh,scene){for(let p=mesh;p&&p!==scene;p=p.parent)if(!p.visible||p.userData.noAudit||p.userData.indicator||(p.userData.dynamic&&p.name!=='FloorSlab')||p.isCamera)return true;return false;}
function expandInstances(scene){
  const instances=[];scene.traverse(m=>{if(m.isInstancedMesh&&!m.userData.noBake&&!dynamic(m,scene))instances.push(m);});
  for(const im of instances){
    const group=new THREE.Group();group.name=im.name||'StaticInstances';group.matrix.copy(im.matrix);group.matrixAutoUpdate=false;im.parent.add(group);
    for(let i=0;i<im.count;i++){const m=new THREE.Mesh(im.geometry,im.material);m.name=`instance-${i}`;im.getMatrixAt(i,m.matrix);m.matrixAutoUpdate=false;m.castShadow=im.castShadow;m.receiveShadow=im.receiveShadow;group.add(m);}
    im.removeFromParent();
  }
}

/** Global spatial/plane broad phase, exact projected triangle intersection, then polygon subtraction.
 * Hidden opposite-facing contact faces are removed on BOTH sides; visible duplicates keep one skin.
 */
export function auditStaticCoplanar(scene,{fix=true,verify=true,log=true,expand=true,includeSelf=true}={}){
  if(expand)expandInstances(scene);scene.updateMatrixWorld(true);
  const meshes=[];scene.traverse(m=>{if(m.isMesh&&!m.isInstancedMesh&&!m.isSkinnedMesh&&!dynamic(m,scene)&&m.material?.visible!==false&&!(m.material?.transparent&&m.material.opacity===0))meshes.push(m);});
  meshes.sort((a,b)=>Number(!!a.material?.transparent)-Number(!!b.material?.transparent)||b.renderOrder-a.renderOrder);
  const buckets=new Map(),pairs=new Map(),records=new Map();let triangles=0;
  const v=[new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()],ab=new THREE.Vector3(),ac=new THREE.Vector3();
  for(const mesh of meshes){
    const g=mesh.geometry,pos=g.attributes.position,index=g.index;if(!pos)continue;
    const list=[];records.set(mesh,list);
    for(let i=0;i<(index?index.count:pos.count);i+=3){
      const ids=[0,1,2].map(k=>index?index.getX(i+k):i+k);
      ids.forEach((id,k)=>v[k].fromBufferAttribute(pos,id).applyMatrix4(mesh.matrixWorld));
      const normal=ab.subVectors(v[1],v[0]).cross(ac.subVectors(v[2],v[0]));if(normal.lengthSq()<1e-18)continue;normal.normalize();
      const raw=normal.clone(),drop=['x','y','z'].reduce((a,b)=>Math.abs(Math.round(normal[a]*1000))>=Math.abs(Math.round(normal[b]*1000))?a:b);if(normal[drop]<0)normal.negate();
      const axes=['x','y','z'].filter(a=>a!==drop),poly=v.map(p=>[p[axes[0]],p[axes[1]]]);if(area(poly)<1e-10)continue;
      const d=normal.dot(v[0]),nkey=drop+':'+normal.toArray().map(n=>Math.round(n*1000)).join(','),bin=Math.round(d/0.002);
      const min=[Math.min(...poly.map(p=>p[0])),Math.min(...poly.map(p=>p[1]))],max=[Math.max(...poly.map(p=>p[0])),Math.max(...poly.map(p=>p[1]))];
      const id=g.attributes.auditPart?.getX(ids[0])??part(mesh),material=g.groups.find(gr=>i>=gr.start&&i<gr.start+gr.count)?.materialIndex??0;
      const rec={mesh,ids,poly,normal:normal.clone(),raw,d,min,max,id,material,clips:[]};list.push(rec);triangles++;
      const x0=Math.floor(min[0]/2),x1=Math.floor(max[0]/2),y0=Math.floor(min[1]/2),y1=Math.floor(max[1]/2),large=(x1-x0+1)*(y1-y0+1)>400,candidates=new Set();
      for(let offset=-1;offset<=1;offset++){
        const bucket=buckets.get(`${nkey}:${bin+offset}`);if(!bucket)continue;
        if(large)bucket.all.forEach(r=>candidates.add(r));
        else{bucket.large.forEach(r=>candidates.add(r));for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(const r of bucket.cells.get(`${x},${y}`)??[])candidates.add(r);}
      }
      for(const other of candidates){
        if(!includeSelf&&id===other.id)continue;
        if(Math.min(max[0],other.max[0])-Math.max(min[0],other.min[0])<1e-7||Math.min(max[1],other.max[1])-Math.max(min[1],other.min[1])<1e-7)continue;
        if(normal.dot(other.normal)<0.999999||v.some(p=>Math.abs(other.normal.dot(p)-other.d)>=0.002))continue;
        const overlap=intersection(poly,other.poly);if(overlap.length<3||area(overlap)<1e-8)continue;
        const key=[id,other.id].sort((a,b)=>a-b).join(':'),opposite=raw.dot(other.raw)<0;
        if(!pairs.has(key))pairs.set(key,{a:names.get(other.id)||mesh.name,b:names.get(id)||mesh.name,trianglePairs:0,contactFaces:0,overlapArea:0});
        const row=pairs.get(key);row.trianglePairs++;row.overlapArea+=area(overlap);if(opposite)row.contactFaces++;
        if(fix){rec.clips.push(other.poly);if(opposite)other.clips.push(poly);}
      }
      const key=`${nkey}:${bin}`;if(!buckets.has(key))buckets.set(key,{all:[],large:[],cells:new Map()});const bucket=buckets.get(key);bucket.all.push(rec);
      if(large)bucket.large.push(rec);else for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){const k=`${x},${y}`;if(!bucket.cells.has(k))bucket.cells.set(k,[]);bucket.cells.get(k).push(rec);}
    }
  }
  if(log)console.info('[VIBRA COPLANAR SCAN]',{triangles,pairs:pairs.size});
  let modified=0;
  if(fix)for(const [mesh,list] of records){
    if(!list.some(r=>r.clips.length))continue;modified++;
    const original=mesh.geometry,attributes=Object.fromEntries(Object.entries(original.attributes).map(([name,a])=>[name,{size:a.itemSize,array:[]}])) ,groups=[];
    let vertex=0;
    for(const r of list){
      let pieces=[r.poly];for(const clip of r.clips)pieces=pieces.flatMap(p=>subtract(p,clip));
      for(const poly of pieces)for(let k=1;k<poly.length-1;k++){
        const tri=[poly[0],poly[k],poly[k+1]];if(area(tri)<1e-10)continue;
        const last=groups.at(-1);if(last?.materialIndex===r.material)last.count+=3;else groups.push({start:vertex,count:3,materialIndex:r.material});
        for(const p of tri){const den=cross(...r.poly),a=cross(p,r.poly[1],r.poly[2])/den,b=cross(r.poly[0],p,r.poly[2])/den,w=[a,b,1-a-b];
          for(const [name,a] of Object.entries(attributes)){const src=original.attributes[name];for(let j=0;j<a.size;j++)a.array.push(name==='auditPart'?src.array[r.ids[0]]:w.reduce((s,t,i)=>s+t*src.array[r.ids[i]*a.size+j],0));}vertex++;}
      }
    }
    const geometry=new THREE.BufferGeometry();for(const [name,a] of Object.entries(attributes))geometry.setAttribute(name,new THREE.Float32BufferAttribute(a.array,a.size));
    geometry.groups=groups;geometry.computeBoundingBox();geometry.computeBoundingSphere();mesh.geometry=geometry;
  }
  const report={staticMeshes:meshes.length,triangles,tolerance:0.002,pairs:[...pairs.values()],correctedPairs:fix?pairs.size:0,modifiedMeshes:modified};
  if(fix&&verify){
    const all=new Map(report.pairs.map(p=>[[p.a,p.b].sort().join('|'),p]));
    let verified=auditStaticCoplanar(scene,{fix:false,verify:false,log:false,expand:false,includeSelf:false});
    for(let pass=0;pass<2&&verified.pairs.length;pass++){
      const extra=auditStaticCoplanar(scene,{fix:true,verify:false,log:false,expand:false,includeSelf:false});
      for(const p of extra.pairs)all.set([p.a,p.b].sort().join('|'),p);
      verified=auditStaticCoplanar(scene,{fix:false,verify:false,log:false,expand:false,includeSelf:false});
    }
    report.pairs=[...all.values()];report.correctedPairs=all.size;report.correctedMeshPairs=report.pairs.filter(p=>p.a!==p.b).length;
    report.remaining=verified.pairs;report.finalTriangles=verified.triangles;
  }
  if(log){console.info('[VIBRA COPLANAR]',{pairs:pairs.size,modified,remaining:report.remaining?.length,finalTriangles:report.finalTriangles});if(pairs.size)console.table(report.pairs);if(report.remaining?.length)console.info('[VIBRA COPLANAR RESIDUAL]',report.remaining.slice(0,4));}
  return report;
}
