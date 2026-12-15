import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const finish = (color, metalness, roughness) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness });
const inox = finish(0xc9ced0, .76, .36);
const trim = finish(0xa8b0b4, .65, .44);
const gasket = finish(0x262b30, .12, .54);
const yellow = finish(0xf2bd21, .12, .35);
const red = finish(0xc63527, .12, .32);
const whiteLens = finish(0xe3e5de, .10, .28);
const redLens = finish(0x662927, .10, .29);
const greenLens = new THREE.MeshStandardMaterial({ color: 0x38b365, emissive: 0x1ec35a, roughness: .26 });
const screenGeometry = new THREE.PlaneGeometry(.247, .137);

export function createMetalDetector({ lineWidth = .508, beltTop = .9, length = 2.0 } = {}) {
  const half = (lineWidth + .12) / 2, wall = .08, outer = half + wall;
  if (![lineWidth, beltTop, length].every(Number.isFinite) ||
      lineWidth <= 0 || outer + .20 > .85 || beltTop < .65 || length < .65) {
    throw new RangeError('Dimensões insuficientes para acomodar o detector.');
  }
  const group = new THREE.Group();
  group.name = 'detector-de-metais';
  const batches = new Map();
  function add(material, geometry, x, y, z, rx = 0) {
    if (!batches.has(material)) batches.set(material, []);
    batches.get(material).push(geometry.rotateX(rx).translate(x, y, z));
  }
  function block(material, x, y, z, w, h, d, rx = 0) {
    add(material, new THREE.BoxGeometry(w, h, d), x, y, z, rx);
  }
  function cylinder(material, x, y, z, radius, height, rx = 0) {
    add(material, new THREE.CylinderGeometry(radius, radius, height, 24), x, y, z, rx);
  }
  function mount(name, geo, material) {
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  const bottom = beltTop - .04, top = beltTop + .42;
  const centerY = (bottom + top) / 2;
  for (const sign of [-1, 1]) {
    block(inox, 0, centerY, sign*(half+wall/2), .55, top-bottom, wall);
    const y = sign < 0 ? bottom-wall/2 : top+wall/2;
    block(inox, 0, y, 0, .55, wall, 2*outer);
    const faceX = sign*.278;
    for (const edge of [-1, 1]) {
      block(gasket, faceX, centerY, edge*(half+.008), .006, top-bottom, .016);
      block(gasket, faceX, edge < 0 ? bottom-.008 : top+.008, 0, .006, .016, 2*half+.032);
    }
    const z = sign*(half+.043), supportHeight = bottom-wall;
    block(trim, 0, supportHeight/2, z, .105, supportHeight, .07);
    block(inox, 0, .009, z, .16, .018, .094);
  }
  block(trim, 0, .22, 0, .065, .062, 2*outer);

  // Tilt the entire operator face together, including the pushbutton and bezel.
  const tilt = -.25, cy = beltTop+.19, cz = outer+.085;
  function panelPoint(y, z) {
    return [cy+y*Math.cos(tilt)-z*Math.sin(tilt), cz+y*Math.sin(tilt)+z*Math.cos(tilt)];
  }
  block(trim, 0, cy, outer+.025, .28, .14, .06);
  block(inox, 0, cy, cz, .445, .23, .091, tilt);
  block(gasket, -.054, ...panelPoint(0,.048), .263, .153, .007, tilt);
  for (const x of [-.14,.014]) cylinder(gasket, x, ...panelPoint(-.135,0), .014, .045, tilt);
  cylinder(yellow, .152, ...panelPoint(0,.055), .037, .015, Math.PI/2+tilt);
  cylinder(red, .152, ...panelPoint(0,.078), .025, .032, Math.PI/2+tilt);

  const mastX = -length/2+.30, mastZ = outer+.028;
  block(trim, mastX, beltTop-.08, mastZ-.035, .05, .07, .10);
  cylinder(inox, mastX, beltTop+.455, mastZ, .012, 1.08);
  const light = greenLens.clone(); // Individual intensity for each running machine.
  for (const [i,m] of [light,whiteLens,redLens].entries()) {
    cylinder(gasket, mastX, beltTop+1+i*.095, mastZ, .033, .012);
    cylinder(m, mastX, beltTop+1.048+i*.095, mastZ, .032, .084);
  }
  cylinder(gasket, mastX, beltTop+1.29, mastZ, .034, .022);

  const controlX = Math.min(-length/2+.45,length/2-.23), controlZ = -outer-.09;
  block(trim, controlX, beltTop-.29, controlZ, .45, .50, .18);
  block(inox, controlX, beltTop-.29, controlZ-.096, .44, .49, .012);
  for (const dy of [-.16,.16]) block(gasket, controlX-.21, beltTop-.29+dy, controlZ-.104, .017, .047, .012);
  block(gasket, controlX+.18, beltTop-.28, controlZ-.105, .019, .053, .01);
  for (const [material,parts] of batches) {
    mount('estrutura', mergeGeometries(parts), material);
    for (const geometry of parts) geometry.dispose();
  }

  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 144;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const screen = mount('sinal', screenGeometry, new THREE.MeshStandardMaterial({
    color: 0x101822, emissive: 0xffffff, emissiveMap: texture, roughness: .6,
  }));
  screen.position.set(-.054, ...panelPoint(0,.053));
  screen.rotation.x = tilt;
  let elapsed = 0, sinceDraw = 0;
  function draw(inside) {
    ctx.fillStyle = '#102841'; ctx.fillRect(0,0,256,144);
    ctx.strokeStyle = '#28465d'; ctx.lineWidth = 1; ctx.beginPath();
    for (let x=0;x<256;x+=24) { ctx.moveTo(x,0); ctx.lineTo(x,144); }
    for (let y=12;y<144;y+=24) { ctx.moveTo(0,y); ctx.lineTo(256,y); }
    ctx.stroke();
    ctx.strokeStyle = '#78dec9'; ctx.lineWidth = 2.5; ctx.beginPath();
    for (let x=0;x<256;x+=2) {
      const phase = x*.11-elapsed*5, spike = (x-136-18*Math.sin(elapsed*3))/9;
      const y = 88 + 2*Math.sin(phase) + Math.sin(phase*2.7) - (inside ? 59*Math.exp(-spike*spike) : 0);
      if (x === 0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    }
    ctx.stroke(); texture.needsUpdate = true;
  }
  draw(false);
  function update(dt, boxInside) {
    elapsed += dt; sinceDraw += dt;
    light.emissiveIntensity = boxInside ? .84+.16*Math.cos(elapsed*10) : 1;
    if (sinceDraw >= 1/15) { sinceDraw = 0; draw(boxInside); }
  }
  return { group, update };
}
