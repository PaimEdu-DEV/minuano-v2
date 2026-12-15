import {transportPieces} from './TransferModules.js';
import * as THREE from 'three';
import {materials} from '../materials/MaterialLibrary.js';

/** One indexed, closed sweep per belt/frame: shared vertices, continuous tangent arc. */
export function sweep(line,seg,profile,material,name) {
  const steps=seg.kind==='arc'?Math.max(24,Math.ceil(seg.len/0.06)):Math.max(1,Math.ceil(seg.len/0.2));
  const positions=[],uv=[],indices=[],n=profile.length;
  for(let i=0;i<=steps;i++) {
    const s=seg.s0+seg.len*i/steps,p=line.path.getPose(s),y=line.topAt(s),w=seg.width??line.width;
    for(const point of profile) {
      const [lat,dy]=point(w);
      uv.push(s,lat);
      positions.push(p.x-Math.sin(p.theta)*lat,y+dy,p.z+Math.cos(p.theta)*lat);
    }
  }
  for(let i=0;i<steps;i++)for(let j=0;j<n;j++) {
    const a=i*n+j,b=i*n+(j+1)%n,c=b+n,d=a+n;indices.push(a,d,b,b,d,c);
  }
  const joint=s=>line.path.segments.some((a,i)=>i>0&&Math.abs(a.s0-s)<1e-6&&Math.abs((a.width??line.width)-(line.path.segments[i-1].width??line.width))<1e-6);
  for(let j=1;j<n-1;j++){if(!joint(seg.s0))indices.push(0,j,j+1);const b=steps*n;if(!joint(seg.s0+seg.len))indices.push(b,b+j+1,b+j);}
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geo.setIndex(indices);geo.computeVertexNormals();
  const mesh=new THREE.Mesh(geo,typeof material==='string'?materials.get(material):material);mesh.name=name;line.root.add(mesh);return mesh;
}
const rectangle=(center,width,lo,hi)=>[
  w=>[center(w)-width/2,lo],w=>[center(w)+width/2,lo],w=>[center(w)+width/2,hi],w=>[center(w)-width/2,hi],
];
function guidePieces(pieces,omissions=[]) {
  return pieces.flatMap(piece=>{
    let intervals=[[piece.s0,piece.s0+piece.len]];
    for(const [a,b] of omissions)intervals=intervals.flatMap(([x,y])=>b<=x||a>=y?[[x,y]]:[[x,Math.min(a,y)],[Math.max(b,x),y]].filter(([u,v])=>v-u>1e-5));
    return intervals.map(([a,b])=>({...piece,s0:a,len:b-a}));
  });
}

export function continuousTransport(line,frame,hubs=[],{belt=true,frameRails=true,guides=true}={}) {
  const rough=line.spec?.roughBelt?materials.beltMaterial().clone():null;
  if(rough){rough.roughness=0.98;rough.bumpMap=rough.map;rough.bumpScale=0.002;}
  for(const seg of line.path.segments) {
    if(seg.len<1e-5)continue;
    const pieces=transportPieces(line,seg,hubs);
    if(belt&&!line.id.startsWith('DIST-')&&!line.spec?.rollers)for(const piece of transportPieces(line,seg,hubs,0.02))sweep(line,piece,[w=>[-w/2,-0.045],w=>[w/2,-0.045],w=>[w/2,0],w=>[-w/2,0]],rough??'rubber',`Belt-${seg.kind}`);
    for(const side of [-1,1]) {
      if(frameRails)for(const piece of pieces)sweep(line,piece,rectangle(w=>side*(w/2+0.025),0.04,-0.155,-0.015),frame,`Frame-${seg.kind}`);
      const profile=Array.from({length:8},(_,i)=>w=>[side*(w/2+0.025)+0.012*Math.cos(i*Math.PI/4),0.1+0.012*Math.sin(i*Math.PI/4)]);
      if(guides)for(const piece of guidePieces(pieces,line.guideOmissions))sweep(line,piece,profile,'stainless',`Guide-${seg.kind}`);
    }
  }
}
