import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const finish = (color, metalness = .1, roughness = .45) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness });
const inox = finish(0xc7cdd0,.85,.30), black = finish(0x25292c,.04,.72), graphite = finish(0x50565a,.12,.60);
const paper = finish(0xf5f4ee), liner = finish(0xc6af89), blue = finish(0x286292);
const yellow = finish(0xedbc2c), display = finish(0x9cc4bb), green = finish(0x226137);
const glow = new THREE.MeshStandardMaterial({color:0x68ff87,emissive:0x359f45});
display.emissive.setHex(0x314e45);
// A small, repeating roughness map catches highlights along the grain.
const grain = new Uint8Array(32*32*4);
for (let i=0;i<32*32;i++) {
  const value=196+((i>>5)*37%53);
  grain.set([value,value,value,255],4*i);
}
inox.roughnessMap=new THREE.DataTexture(grain,32,32);
inox.roughnessMap.magFilter=THREE.LinearFilter;
inox.roughnessMap.needsUpdate=true;
const textures = new Map();

export function labelTexture(degraded = false) {
  if (textures.has(degraded)) return textures.get(degraded);
  const canvas = document.createElement('canvas');
  canvas.width=64; canvas.height=96;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle=degraded?'#c9cac4':'#fff';
  ctx.fillRect(0,0,64,96);
  ctx.fillStyle=degraded?'#858980':'#606568';
  ctx.font='bold 8px sans-serif'; ctx.fillText('LOTE 0248',5,16);
  ctx.font='6px sans-serif'; ctx.fillText('VOLUME 001 / 012',5,28);
  ctx.fillText('10 kg',5,38);
  ctx.fillStyle=degraded?'#757972':'#17191a';
  let x=5;
  for(const w of [2,1,3,2,1,4,1,2,2,3,1,4]) {
    ctx.fillRect(x,48,w,30); x+=w+2;
  }
  if(degraded) for(const [cx,cy,r] of [[8,24,17],[46,65,22],[58,91,13]]) {
    const stain=ctx.createRadialGradient(cx,cy,0,cx,cy,r);
    stain.addColorStop(0,'rgba(116,130,123,.42)'); stain.addColorStop(1,'rgba(116,130,123,0)');
    ctx.fillStyle=stain; ctx.fillRect(cx-r,cy-r,2*r,2*r);
  }
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  textures.set(degraded,texture);
  return texture;
}

const duration=1.6;
let labelMaterial;
export function createLabeler({labelY=1.03,maxStroke=.6}={}) {
  if (!(labelY>=.4 && labelY<=1.47 && Number.isFinite(maxStroke) && maxStroke>=0))
    throw new RangeError('Altura ou curso incompatível com a etiquetadora.');
  const group=new THREE.Group();
  group.name='etiquetadora';
  function mesh(parent,name,g,m) {
    const obj=new THREE.Mesh(g,m);
    obj.name=name; obj.castShadow=obj.receiveShadow=true; parent.add(obj);
    return obj;
  }
  const batches=new Map();
  function add(m,g,x,y,z) {
    if (!batches.has(m)) batches.set(m,[]);
    batches.get(m).push((g.index ? g.toNonIndexed() : g).translate(x,y,z));
  }
  const rounded=(w,h,d,r=.005)=>new RoundedBoxGeometry(w,h,d,1,Math.min(r,w/3,h/3,d/3));
  const block=(m,x,y,z,w,h,d,r)=>add(m,rounded(w,h,d,r),x,y,z);
  const cylinder=(r,h)=>new THREE.CylinderGeometry(r,r,h,24);
  const disk=(m,x,y,z,r,d)=>add(m,cylinder(r,d).rotateX(Math.PI/2),x,y,z);
  function assemble(parent,name) {
    for (const [mat,parts] of batches) {
      mesh(parent,name,mergeGeometries(parts),mat);
      for (const g of parts) g.dispose();
    }
    batches.clear();
  }
  function tube(mat,from,to,r,segments=20) {
    const a=new THREE.Vector3(...from), b=new THREE.Vector3(...to);
    const delta=b.clone().sub(a);
    const g=new THREE.CylinderGeometry(r,r,delta.length(),segments);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize()));
    a.lerp(b,.5); add(mat,g,a.x,a.y,a.z);
  }
  function hose(mat,points,r,steps=24) {
    const path=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
    add(mat,new THREE.TubeGeometry(path,steps,r,6,false),0,0,0);
  }
  for (const x of [-.31,.31]) {
    disk(inox,x,.145,.50,.024,.76);
    for(const z of [.118,.882]) disk(black,x,.145,z,.023,.006);
    for(const z of [.17,.82]) {
      const axle=x-.018;
      add(inox,cylinder(.026,.027),x,.11,z);
      for(const side of [-1,1]) {
        tube(inox,[axle,.042,z+side*.020],[x,.103,z+side*.020],.009);
      }
      disk(black,axle,.042,z,.042,.032);
      disk(graphite,axle,.042,z,.027,.035);
      disk(inox,axle,.042,z,.013,.048);
      if(z<.5) block(graphite,axle-.025,.082,z,.047,.008,.035);
    }
  }
  tube(inox,[-.31,.145,.62],[.31,.145,.62],.025);
  add(inox,cylinder(.032,1.58),.27,.94,.62);
  add(graphite,cylinder(.033,.014),.27,1.734,.62);
  for(const dy of [.11,.21]) add(inox,cylinder(.052,.052),.27,labelY+dy,.62);
  tube(inox,[.27,labelY+.16,.62],[.35,labelY+.16,.62],.011);
  disk(black,.353,labelY+.16,.62,.032,.032);
  block(inox,.12,labelY+.17,.52,.35,.057,.20);
  // Folded backplate with clipped corners and through holes.
  const outline=new THREE.Shape();
  const corners=[[-.36,-.27],[-.33,-.30],[.33,-.30],[.36,-.27],[.36,.27],[.33,.30],[-.33,.30],[-.36,.27]];
  corners.forEach(([x,y],i)=>i?outline.lineTo(x,y):outline.moveTo(x,y)); outline.closePath();
  for(const x of [-.32,.32]) for(const y of [-.24,.24]) {
    const hole=new THREE.Path(); hole.absarc(x,y,.009,0,Math.PI*2,true); outline.holes.push(hole);
  }
  add(inox,new THREE.ExtrudeGeometry(outline,{depth:.008,bevelThickness:.0015,bevelSize:.0015,bevelSegments:1,curveSegments:6}),0,labelY+.18,.402);
  block(black,-.179,labelY+.065,.25,.269,.212,.23,.014);
  block(graphite,-.179,labelY+.065,.128,.263,.204,.014);
  block(black,-.18,labelY+.104,.119,.167,.066,.006);
  block(display,-.18,labelY+.105,.115,.14,.041,.003);
  for(const x of [-.27,-.12]) tube(inox,[x,labelY+.17,.14],[x+.055,labelY+.17,.14],.007);
  for(let i=0;i<6;i++) block(black,-.284+i*.017,labelY+.01,.12,.008,.035,.003);
  block(inox,-.13,labelY-.006,.117,.12,.006,.031);
  for(const [x,y] of [[-.31,.20],[.11,.03],[.18,.08]]) disk(inox,x,labelY+y,.322,.012,.12);
  // The backing web runs in the XY plane, its width along the reel axle.
  function web(x0,y0,x1,y1) {
    const dx=x1-x0,dy=y1-y0;
    add(liner,new THREE.BoxGeometry(Math.hypot(dx,dy),.001,.089).rotateZ(Math.atan2(dy,dx)),
      (x0+x1)/2,labelY+(y0+y1)/2,.322);
  }
  web(-.302,.345,-.322,.20); web(-.322,.20,-.25,.128);
  web(-.07,-.006,.11,.018); web(.11,.018,.192,.08); web(.192,.08,.268,.18);
  disk(liner,.19,labelY+.18,.322,.078,.105);
  disk(inox,.19,labelY+.18,.263,.084,.004);
  disk(graphite,.19,labelY+.18,.257,.021,.012);
  block(blue,.28,labelY+.13,.713,.24,.24,.14,.014);
  block(graphite,.28,labelY+.13,.784,.232,.232,.007);
  block(blue,.28,labelY+.13,.790,.228,.227,.01);
  block(black,.28,labelY+.19,.797,.178,.056,.006);
  block(display,.28,labelY+.19,.801,.165,.044,.004);
  const keys=new THREE.InstancedMesh(rounded(.022,.017,.009,.003),graphite,12);
  keys.name='teclado'; keys.castShadow=keys.receiveShadow=true;
  const keyMatrix=new THREE.Matrix4();
  for(let i=0;i<4;i++) for(let j=0;j<3;j++)
    keys.setMatrixAt(i*3+j,keyMatrix.makeTranslation(.23+i*.033,labelY+.14-j*.028,.800));
  group.add(keys);
  const cable=[];
  for(let i=0;i<=96;i++) {
    const a=i*Math.PI/8;
    cable.push([.30+.032*Math.cos(a),labelY+.01-i*.0018,.72+.032*Math.sin(a)]);
  }
  cable.push([.31,labelY-.19,.68],[.27,labelY-.16,.62]);
  hose(yellow,cable,.004,108);
  for(const x of [.25,.332]) add(black,cylinder(.012,.023),x,labelY+.008,.72);
  disk(inox,0,labelY,.24,.028,.31);
  for(const z of [.085,.395]) {
    block(graphite,0,labelY,z,.076,.072,.024);
    tube(inox,[.036,labelY,z],[.052,labelY,z],.009);
    hose(black,[[.052,labelY,z],[.072,labelY-.018,z],[.08,labelY-.06,z+.016],[.10,labelY-.08,.39]],.004);
  }
  for(const x of [-.029,.029]) for(const dy of [-.027,.027])
    disk(inox,x,labelY+dy,.24,.003,.336);
  for(const x of [-.045,.045]) disk(inox,x,labelY-.018,.13,.012,.11);
  assemble(group,'estrutura');

  const roll=new THREE.Group();
  roll.position.set(-.14,labelY+.345,.307); group.add(roll);
  disk(paper,0,0,0,.162,.143);
  for(const z of [-.075,.075]) {
    const flange=new THREE.RingGeometry(.152,.169,48);
    if(z<0) flange.rotateY(Math.PI);
    add(inox,flange,0,0,z);
    for (let i=0;i<3;i++) {
      const angle=2*Math.PI*i/3;
      add(inox,rounded(.124,.012,.003,.001).rotateZ(angle),
        .10*Math.cos(angle),.10*Math.sin(angle),z);
    }
  }
  disk(liner,0,0,-.076,.050,.011);
  disk(graphite,0,0,-.083,.030,.009);
  disk(inox,.018,0,-.09,.006,.006);
  assemble(roll,'rolo');
  const pad=new THREE.Group(); pad.name='tampao'; group.add(pad);
  block(graphite,0,labelY,.0092,.12,.17,.0176);
  assemble(pad,'placa');
  const ports=new THREE.InstancedMesh(new THREE.CircleGeometry(.0022,8).rotateY(Math.PI),black,77);
  ports.name='placa'; ports.castShadow=ports.receiveShadow=true;
  for(let i=-3;i<=3;i++) for(let j=-5;j<=5;j++)
    ports.setMatrixAt((i+3)*11+j+5,keyMatrix.makeTranslation(i*.015,labelY+j*.014,0));
  pad.add(ports);
  // Twin guide rods and the ram extend as one assembly.
  const rods=[cylinder(.013,1).rotateX(Math.PI/2),
    ...[-.045,.045].map(x=>cylinder(.005,1).rotateX(Math.PI/2).translate(x,-.018,0))];
  const rod=mesh(group,'haste',mergeGeometries(rods),inox);
  const led=mesh(group,'led',cylinder(.009,.005).rotateX(Math.PI/2),green);
  led.position.set(-.064,labelY+.13,.118);
  labelMaterial ??= new THREE.MeshStandardMaterial({map:labelTexture(),roughness:.85});
  const label=mesh(group,'etiqueta',new THREE.PlaneGeometry(.10,.15).rotateY(Math.PI),labelMaterial);
  roll.userData.dynamic = pad.userData.dynamic = true;
  for (const part of [rod, label, led]) part.userData.noBake = true;
  const ease=k=>k*k*(3-2*k);
  function setTime(t,stroke=0) {
    const active=t>=0 && t<duration;
    const feed=active ? Math.min(t/.5,1) : 0;
    const k=!active || t<.5 || t>=1.5 ? 0 : t<.9 ? ease((t-.5)/.4)
      : t<=1.05 ? 1 : 1-ease((t-1.05)/.45);
    const travel=THREE.MathUtils.clamp(stroke,0,maxStroke)*k;
    pad.position.z=-travel;
    const tip=.018-travel, socket=.076;
    rod.scale.z=socket-tip; rod.position.set(0,labelY,(tip+socket)/2);
    roll.rotation.z=-feed*1.1;
    led.material=active && t<.5 ? glow : green;
    label.visible=active && t<1;
    label.position.set(-.13*(1-feed),labelY,.114*(1-feed)-travel-.0004);
  }
  setTime(-1);
  return {group,duration,setTime};
}
