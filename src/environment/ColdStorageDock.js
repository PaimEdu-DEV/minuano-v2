import * as THREE from 'three';
import {box,beam,cyl,V} from '../scene/Prims.js';

const white=new THREE.MeshStandardMaterial({name:'DockInsulatedWhite',color:0xe9edef,roughness:0.46,metalness:0.12});
const glass=new THREE.MeshStandardMaterial({name:'DockTruckGlass',color:0x243e49,roughness:0.15,metalness:0.35});
const red=new THREE.MeshStandardMaterial({name:'DockRed',color:0xb82820,emissive:0x650700,roughness:0.45});
const green=new THREE.MeshStandardMaterial({name:'DockGreen',color:0x35b363,emissive:0x083d17,roughness:0.4});

function sign(parent,text,x,y,z,w=2,offset=.12) {
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=96;
  const c=canvas.getContext('2d');c.fillStyle='#182b32';c.fillRect(0,0,512,96);c.fillStyle='#f2f5f6';c.font='bold 60px Arial';c.textAlign='center';c.textBaseline='middle';c.fillText(text,256,50);
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  for(const side of [-1,1]){const m=new THREE.Mesh(new THREE.PlaneGeometry(w,w*96/512),new THREE.MeshBasicMaterial({map}));m.position.set(x,y,z+side*offset);m.rotation.y=side<0?Math.PI:0;parent.add(m);}
}

/** Local +Z faces the yard; local Y=0 is warehouse floor, yard is 1.15 m lower. */
export function coldDock(g,width,H,t,index) {
  const opening=2.85,head=3.05,jamb=(width-opening)/2;
  // Closed insulated wall around a genuinely open loading aperture.
  box(g,width,H-head,t,white,0,head+(H-head)/2,0);
  for(const side of [-1,1]) {
    box(g,jamb,head,t,white,side*(opening/2+jamb/2),head/2,0);
    box(g,.07,6.5,.09,'galvanized',side*(opening/2+.01),3.25,-.16);
    box(g,.15,3.05,.45,'rubber',side*1.38,1.525,.24);
    for(let y=.2;y<2.9;y+=.24)box(g,.17,.018,.46,'plasticBlack',side*1.38,y,.24);
    box(g,.26,.55,.22,'rubber',side*1.18,-.43,.24);
    for(const y of [-.6,-.3])cyl(g,.025,.025,'galvanized',side*1.18,y,.36,{rx:Math.PI/2,segments:8});
  }
  box(g,2.92,.22,.47,'rubber',0,2.96,.24);
  // Sectional door parked above the aperture (sem as dobradiças aparentes: pareciam furinhos na parede).
  for(let i=0;i<7;i++) {
    box(g,opening-.08,.46,.075,white,0,3.29+i*.48,-.075);
    box(g,opening-.08,.018,.082,'aluminium',0,3.52+i*.48,-.075);
  }
  for(const x of [-.65,.65]) {box(g,.51,.23,.088,'rubber',x,3.3,-.075);box(g,.45,.17,.092,glass,x,3.3,-.075);}
  // Hydraulic leveller: pit rim, flush checker plate, hinge and lip into the trailer.
  box(g,2.45,.055,1.7,'steelDark',0,-.025,-.65);
  box(g,2.25,.04,1.6,'checkerPlate',0,.005,-.65);
  cyl(g,.032,2.25,'galvanized',0,.0,.15,{rz:Math.PI/2,segments:12});
  box(g,2.25,.025,.46,'checkerPlate',0,.02,.36);
  beam(g,V(-.55,-.45,-.55),V(-.55,-.08,.08),.055,.055,'steelDark');
  beam(g,V(.55,-.45,-.55),V(.55,-.08,.08),.055,.055,'steelDark');
  for(const side of [-1,1])box(g,.13,.012,1.8,'hazardFloor',side*1.22,.012,-.65);
  box(g,2.55,.012,.13,'hazardFloor',0,.012,-1.53);
  // Articulated work lamp and traffic lights use emissive surfaces, no new lights.
  beam(g,V(-1.47,2.5,-.18),V(-1.12,2.4,-.65),.045,.045,'safetyYellow');
  beam(g,V(-1.12,2.4,-.65),V(-.85,2.25,-.22),.04,.04,'safetyYellow');
  box(g,.2,.16,.18,'steelDark',-.85,2.25,-.17);box(g,.16,.12,.012,'lampEmissive',-.85,2.25,-.07);
  for(const side of [-1,1]) {
    box(g,.18,.48,.1,'plasticBlack',1.47,2.15,side*.22);
    for(const [y,mat] of [[2.27,red],[2.04,green]])cyl(g,.06,.02,mat,1.47,y,side*.28,{rx:Math.PI/2,segments:12});
  }
  sign(g,`DOCA ${String(index+1).padStart(2,'0')}`,0,6.85,0,2.25,t/2+.015);
}

function axle(g,z,double) {
  cyl(g,.1,2.24,'steelDark',0,.49,z,{rz:Math.PI/2,segments:10});
  for(const side of [-1,1]) {
    for(const x of (double?[.94,1.19]:[1.16]))cyl(g,.49,.22,'rubber',side*x,.49,z,{rz:Math.PI/2,segments:14});
    cyl(g,.27,.025,'aluminium',side*1.315,.49,z,{rz:Math.PI/2,segments:12});
    for(let i=0;i<6;i++){const a=i*Math.PI/3;cyl(g,.027,.035,'steelDark',side*1.33,.49+.17*Math.sin(a),z+.17*Math.cos(a),{rz:Math.PI/2,segments:6});}
    box(g,.42,.06,1.06,'plasticBlack',side*1.1,1.03,z);
    box(g,.38,.4,.04,'rubber',side*1.1,.52,z-.52);
  }
}

/** Trailer rear at z=.28; cab forward at +Z, complete combination parallel to the bay. */
export function refrigeratedTruck(parent,at,index) {
  const g=new THREE.Group();g.name=`DockTruck-${index+1}`;g.position.set(at.x,-1.15,at.z);g.rotation.y=-3*Math.PI/4;parent.add(g);
  const rear=.28,length=13.5,front=rear+length;
  // Hollow refrigerated body, never a solid box across the loading entrance.
  for(const side of [-1,1]) {
    box(g,.085,2.85,length,white,side*1.2575,2.575,rear+length/2);
    for(const y of [1.27,3.96])box(g,.095,.045,length,'aluminium',side*1.26,y,rear+length/2);
    for(let z=rear+.4;z<front;z+=.75)box(g,.012,.045,.46,z%1.5<.75?'labelWhite':red,side*1.306,1.39,z);
    // Rear doors folded 270 degrees against the outside of the sidewalls.
    box(g,.055,2.65,1.24,white,side*1.34,2.57,rear+.67);
    for(const z of [rear+.16,rear+1.1])box(g,.025,2.25,.025,'galvanized',side*1.38,2.58,z);
    for(const y of [1.5,2.5,3.5])box(g,.07,.09,.13,'galvanized',side*1.35,y,rear+.03);
  }
  box(g,2.6,.09,length,white,0,3.955,rear+length/2);
  box(g,2.6,.1,length,'aluminium',0,1.1,rear+length/2);
  box(g,2.6,2.85,.09,white,0,2.575,front);
  for(const x of [-.85,.85])box(g,.14,.18,length,'steelDark',x,.95,rear+length/2);
  for(const z of [2,3.2,4.4])axle(g,z,true);
  box(g,2.5,.12,.18,'galvanized',0,.52,rear);
  for(const x of [-1,1])box(g,.2,.12,.025,red,x,.8,rear-.1);
  // Refrigeration pack on the front wall, clear of the tractor cab.
  box(g,1.8,1.65,.34,white,0,2.95,front+.2);
  for(const x of [-.43,.43]) {
    cyl(g,.3,.025,'plasticBlack',x,3.2,front+.39,{rx:Math.PI/2,segments:18});
    for(let k=-2;k<=2;k++)box(g,.52,.025,.02,'galvanized',x,3.2+k*.09,front+.41);
  }
  for(let i=0;i<5;i++)box(g,1.5,.025,.025,'steelDark',0,2.35+i*.07,front+.39);
  // 6x4 tractor: two driven axles under the fifth wheel and one steering axle.
  box(g,1.9,.22,6.1,'steelDark',0,.82,13.95);
  for(const z of [11.8,13])axle(g,z,true);axle(g,16.05,false);
  cyl(g,.5,.12,'steelDark',0,1.03,12.35,{segments:16});
  box(g,2.44,2.5,2.45,white,0,2.18,15.75);
  box(g,2.48,.1,2.5,white,0,3.48,15.75);
  box(g,2.18,.8,.028,glass,0,2.78,16.99);
  box(g,.035,.8,.035,'rubber',0,2.78,17.01);
  for(const side of [-1,1]) {
    box(g,.026,.75,1.2,glass,side*1.235,2.79,16.1);
    box(g,.16,.07,1.5,'aluminium',side*1.26,1.12,15.75);
    box(g,.12,.045,.24,'steelDark',side*1.26,2.13,15.48);
    beam(g,V(side*1.22,2.8,16.3),V(side*1.52,2.8,16.55),.035,.035,'steelDark');
    box(g,.14,.42,.18,'plasticBlack',side*1.54,2.62,16.55);
    box(g,.15,.34,.015,'aluminium',side*1.54,2.62,16.65);
    cyl(g,.32,1.1,'aluminium',side*.98,.66,14.2,{rx:Math.PI/2,segments:14});
    for(const z of [13.8,14.6])box(g,.04,.62,.045,'steelDark',side*1.29,.66,z);
    box(g,.42,.19,.04,'lampEmissive',side*.83,1.32,17.0);
  }
  box(g,2.48,.24,.15,'steelDark',0,.98,17.03);
  box(g,1.2,.5,.04,'plasticBlack',0,1.67,17.0);
  for(let i=0;i<5;i++)box(g,1.14,.027,.05,'galvanized',0,1.48+i*.095,17.03);
  // Bay markings and wheel guides follow the same transform as the truck.
  for(const side of [-1,1]) {
    box(g,.07,.008,18,'labelWhite',side*1.95,.006,9);
    cyl(g,.07,4.8,'safetyYellow',side*1.57,.19,4.6,{rx:Math.PI/2,segments:10});
    for(const z of [2.2,4.6,7]){box(g,.25,.025,.25,'steelDark',side*1.57,.015,z);box(g,.07,.15,.07,'safetyYellow',side*1.57,.1,z);}
  }
  return g;
}
