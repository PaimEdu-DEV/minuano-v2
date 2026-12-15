import * as THREE from 'three';
import { box, beam, V } from '../scene/Prims.js';
import { materials } from '../materials/MaterialLibrary.js';
const MERGE_P={x:-4.66,z:-21.95};
const MERGE_CLEARANCE=0.16;
// mesa do merge: largura das 3 pistas na entrada → 1 pista na saída (zona que esconde as 3 correias por baixo)
const MERGE_ZONE={x:-4.665,z:-21.25,y:3.3,halfX:1.085,halfZ:0.70,half:1.085,lines:['M2-OUT','M3-OUT','RECIRC'],ownerLine:'MERGE',visualOnly:true};
const mergeFrameMat=new THREE.MeshStandardMaterial({name:'TeknikeTransport',color:0x7b838b,roughness:0.42,metalness:0.35});

/** Mesa de merge em trapézio (correia larga que afunila), guardas inclinadas, guias e tirantes. */
export function buildMergeBed(parent) {
  const y=3.3, zIn=-20.55, zOut=MERGE_P.z, zEnd=MERGE_P.z-0.36, xl=-5.73, xr=-3.6, nl=MERGE_P.x-0.3, nr=MERGE_P.x+0.3;
  const sh=new THREE.Shape([[xl,-zIn],[xr,-zIn],[nr,-zOut],[nr,-zEnd],[nl,-zEnd],[nl,-zOut]].map(([a,b])=>new THREE.Vector2(a,b)));
  const geo=new THREE.ExtrudeGeometry(sh,{depth:0.05,bevelEnabled:false});geo.rotateX(-Math.PI/2);
  const bed=new THREE.Mesh(geo,materials.beltMaterial());bed.position.y=y-0.052;bed.receiveShadow=true;bed.name='MERGE-bed';parent.add(bed);
  const g=new THREE.Group();g.name='MERGE-frame';parent.add(g);
  const edge=(a,b)=>{beam(g,V(a[0],y-0.06,a[1]),V(b[0],y-0.06,b[1]),0.06,0.16,mergeFrameMat);};   // sem guarda-corpo (pedido do usuário)
  edge([xl,zIn],[nl,zOut]);edge([nl,zOut],[nl,zEnd]);edge([xr,zIn],[nr,zOut]);edge([nr,zOut],[nr,zEnd]);
  box(g,xr-xl+0.06,0.05,0.06,mergeFrameMat,(xl+xr)/2,y-0.12,zIn);           // travessa da entrada (sob as 3 pistas)
}

