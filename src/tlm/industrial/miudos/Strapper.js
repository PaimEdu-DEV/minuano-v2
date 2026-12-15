import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const finish = (color, metalness = .1, roughness = .45) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness });
const cabinet = finish(0xeef0f1), alloy = finish(0xc9ced3, .65);
const black = finish(0x272b2f), tape = finish(0xf4f4f0), red = finish(0xc72e25);
const green = finish(0x197a44);
const lit = new THREE.MeshStandardMaterial({ color: 0x63ef83, emissive: 0x36d962 });
const unit = new THREE.BoxGeometry();
const duration = 2.2;

export function createStrapper({ lineWidth = .508, beltTop = .9, box = [.40, .25, .30] } = {}) {
  const group = new THREE.Group();
  group.name = 'arqueadora';
  const clear = lineWidth / 2 + .03, deck = beltTop - .125;
  const halfArch = Math.max(.4, clear + .005), crown = Math.min(beltTop + .60, 1.69);
  const halfLoop = box[2] / 2 + .002, boxTop = beltTop + box[1] + .002;
  if (!(lineWidth > 0 && halfArch + .06 < .60 && deck > .18 &&
        box.every(v => Number.isFinite(v) && v > 0) && halfLoop < halfArch && boxTop < crown)) {
    throw new RangeError('Dimensões incompatíveis com o arco e o gabinete da arqueadora.');
  }
  const batches = new Map();
  function add(material, geometry, x, y, z) {
    if (!batches.has(material)) batches.set(material, []);
    batches.get(material).push(geometry.translate(x,y,z));
  }
  const block = (m,x,y,z,w,h,d) => add(m,new THREE.BoxGeometry(w,h,d),x,y,z);
  function disc(m,x,y,z,r,h,axis) {
    const g = new THREE.CylinderGeometry(r,r,h,32);
    if (axis === 'z') g.rotateX(Math.PI/2);
    if (axis === 'x') g.rotateZ(Math.PI/2);
    add(m,g,x,y,z);
  }
  function mesh(parent,g,m,name) {
    const obj = new THREE.Mesh(g,m);
    obj.name = name;
    obj.castShadow = obj.receiveShadow = true;
    parent.add(obj);
    return obj;
  }
  function assemble(parent,name) {
    for (const [m,parts] of batches) {
      mesh(parent,mergeGeometries(parts),m,name);
      for (const part of parts) part.dispose();
    }
    batches.clear();
  }
  // Cabinet below the belt, split front doors and swivel casters.
  block(cabinet,0,(deck+.13)/2,.02,.52,deck-.13,1.07);
  for (const z of [-.235,.275]) {
    block(alloy,-.264,(deck+.15)/2,z,.008,deck-.15,.50);
    block(cabinet,-.271,(deck+.15)/2,z,.009,deck-.166,.485);
    block(black,-.28,deck*.62,z-.17,.012,.064,.017);
  }
  for (const x of [-.20,.20]) for (const z of [-.44,.49]) {
    disc(black,x,.044,z,.044,.032,'z');
    disc(alloy,x,.044,z,.017,.038,'z');
    block(alloy,x,.105,z,.038,.082,.043);
  }
  const sideHeight = Math.min(beltTop+.055,crown);
  block(cabinet,0,(sideHeight+.13)/2,.635,.55,sideHeight-.13,.145);
  for (const x of [-.15,.15]) {
    block(black,x,sideHeight+.022,.60,.042,.044,.036);
    disc(alloy,x,sideHeight+.022,.58,.009,.006,'z');
  }
  for (const sign of [-1,1]) {
    const z = sign*(halfArch+.03);
    block(alloy,0,(deck+crown)/2,z,.063,crown-deck,.06);
    block(black,-.033,(deck+crown)/2,z,.003,crown-deck,.005);
    block(black,0,beltTop+.07,z,.071,.022,.07);
  }
  block(alloy,0,crown+.03,0,.064,.06,2*(halfArch+.06));
  block(cabinet,-.08,beltTop-.015,-.49,.20,.10,.13);
  block(black,-.08,beltTop+.04,-.49,.18,.012,.116);
  disc(red,-.12,beltTop+.062,-.49,.024,.035);
  disc(green,-.045,beltTop+.055,-.49,.016,.019);
  const reelY = deck*.71;
  disc(alloy,0,reelY,-.61,.043,.22,'z');
  // Bent tubular handle outside the reel face.
  const handle = [[-.18,reelY-.13,-.57],[-.245,reelY+.12,-.765],
    [.245,reelY+.12,-.765],[.18,reelY-.13,-.57]];
  for (let i=1;i<handle.length;i++) {
    const a=new THREE.Vector3(...handle[i-1]), b=new THREE.Vector3(...handle[i]);
    const dir=b.clone().sub(a);
    const rod=new THREE.CylinderGeometry(.009,.009,dir.length(),12);
    rod.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize()));
    a.lerp(b,.5); add(alloy,rod,a.x,a.y,a.z);
  }
  assemble(group,'estrutura');
  const reel = new THREE.Group();
  reel.position.set(0,reelY,-.674); group.add(reel);
  const radius = Math.min(.222,reelY-.01);
  disc(tape,0,0,0,radius,.095,'z');
  for (const z of [-.05,.05]) disc(cabinet,0,0,z,radius+.012,.005,'z');
  disc(alloy,0,0,-.057,.040,.013,'z');
  for (let i=0;i<3;i++) {
    const theta=i*2*Math.PI/3;
    disc(alloy,.62*radius*Math.cos(theta),.62*radius*Math.sin(theta),-.053,.012,.003,'z');
  }
  assemble(reel,'bobina');
  const head=mesh(group,unit,black,'cabecote');
  head.scale.set(.065,.040,.075);
  const lamp=mesh(group,new THREE.CylinderGeometry(.014,.014,.006,20),lit,'led');
  lamp.position.set(-.045,beltTop+.067,-.49);
  const loop=Array.from({length:4},()=>mesh(group,unit,tape,'cinta'));
  reel.userData.dynamic = head.userData.dynamic = true;
  for (const part of [lamp, ...loop]) part.userData.noBake = true;
  function segment(i,z0,y0,z1,y1,fraction) {
    const dz=(z1-z0)*fraction, dy=(y1-y0)*fraction, obj=loop[i];
    obj.visible=fraction>0;
    obj.position.set(0,y0+dy/2,z0+dz/2);
    obj.scale.set(.012,dy ? Math.abs(dy) : .001,dz ? Math.abs(dz) : .001);
  }
  function setTime(t) {
    const active=t>=0 && t<duration;
    const clamp=THREE.MathUtils.clamp;
    const feed=active ? clamp(t/.6,0,1) : 0;
    const tension=active ? clamp((t-.6)/.6,0,1) : 0;
    reel.rotation.z=-feed*2*Math.PI+tension*.45;
    const sealing=active && t>=1.2 && t<1.7;
    head.position.y=deck-.034+(sealing ? .014*Math.sin(Math.PI*(t-1.2)/.5) : 0);
    lamp.visible=sealing && Math.floor((t-1.2)*12)%2===0;
    const feedInset = .008;
    const half=THREE.MathUtils.lerp(halfArch-feedInset,halfLoop,tension);
    const top=THREE.MathUtils.lerp(crown-feedInset,boxTop,tension);
    const base=beltTop-.002, h=top-base, w=2*half;
    let remaining=active && t<1.95 ? feed*2*(h+w) : 0;
    segment(0,-half,base,-half,top,clamp(remaining/h,0,1)); remaining-=h;
    segment(1,-half,top,half,top,clamp(remaining/w,0,1)); remaining-=w;
    segment(2,half,top,half,base,clamp(remaining/h,0,1)); remaining-=h;
    segment(3,half,base,-half,base,clamp(remaining/w,0,1));
  }
  setTime(-1);
  return {group,duration,setTime};
}
