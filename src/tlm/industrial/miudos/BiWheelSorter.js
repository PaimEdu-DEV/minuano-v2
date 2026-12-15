import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LITE } from './quality.js';

let MATS = null;

export function createBiWheelSorter(conv, {
  s0 = .08, s1 = null, pitch = .12, wheelR = .036, wheelW = .02, maxAngle = 90,
} = {}) {
  const { path, width, length } = conv.userData;
  if (!(pitch > 0 && wheelR > 0 && wheelW > 0)) throw new RangeError('Pitch e dimensões das rodas devem ser positivos');
  const group = new THREE.Group();
  group.name = 'desviador-bilateral';
  const carriage = new THREE.Group();
  group.add(carriage);
  const start = Math.max(0, s0), end = Math.min(length, s1 ?? length - .08);
  const rows = Math.max(0, 1 + Math.floor((end - start) / pitch + 1e-9));
  const across = Math.max(4, Math.floor((width - .06) / .075));
  const count = rows * across;
  const { aluminum, tire, paint } = MATS ??= {
    aluminum: new THREE.MeshStandardMaterial({color: 0xbac3ca, metalness: .7, roughness: .35}),
    tire: new THREE.MeshStandardMaterial({color: 0x35383d, roughness: .76}),
    paint: new THREE.MeshStandardMaterial({color: 0xe5e9e7, roughness: .6}),
  };
  function batch(name, geometry, material, n = count) {
    const mesh = new THREE.InstancedMesh(geometry, material, n);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    carriage.add(mesh);
    return mesh;
  }
  const disc = (r, w) => new THREE.CylinderGeometry(r, r, w, LITE ? 10 : 20).rotateX(Math.PI / 2);
  const wheels = batch('PU', disc(wheelR, wheelW), tire);
  const hubs = batch('Cubos', disc(wheelR * .4, wheelW + .003), aluminum);
  const marks = [];
  for (let i = 0; i < 4; i++) for (const side of [-1, 1]) {
    marks.push(new THREE.BoxGeometry(wheelR * .36, wheelR * .1, .001)
      .translate(wheelR * .69, 0, side * (wheelW / 2 + .0005)).rotateZ(i * Math.PI / 2));
  }
  // lite: sem as marcas pintadas (182 k triângulos em 21 desviadores; invisíveis a 1 m no óculos)
  const markings = LITE ? null : batch('Marcas', mergeGeometries(marks), paint);
  const arms = [-1, 1].map(side => new THREE.BoxGeometry(.009, wheelR * 1.2, .003)
    .translate(0, -wheelR * .55, side * (wheelW / 2 + .0035)));
  arms.push(new THREE.BoxGeometry(.014, .007, wheelW + .01).translate(0, -wheelR * 1.15, 0));
  const forks = batch('Garfos', mergeGeometries(arms), aluminum);
  const bars = batch('Travessas', new THREE.BoxGeometry(.018, .014, width - .04), aluminum, rows);
  const bases = [];
  for (let row = 0; row < rows; row++) {
    const s = start + row * pitch, y = path.topAt(s) + .01 - wheelR;
    bars.setMatrixAt(row, path.frameAt(s, 0, y - wheelR * 1.15 - .01));
    for (let i = 0; i < across; i++) {
      const lat = ((i + .5) / across - .5) * (width - .06);
      bases.push(path.frameAt(s, lat, y, new THREE.Matrix4()));
    }
  }
  const cylinder = new THREE.Mesh(new THREE.CylinderGeometry(.024, .024, .12, 20), aluminum);
  const middle = rows ? start + (rows - 1) * pitch / 2 : length / 2;
  cylinder.position.setFromMatrixPosition(path.frameAt(middle, 0, path.topAt(middle) - 2.15 * wheelR - .09));
  cylinder.castShadow = cylinder.receiveShadow = true;
  group.add(cylinder);

  let pop = 0, target = 0, angle = 0, spin = 0;
  const yaw = new THREE.Matrix4(), roll = new THREE.Matrix4(), pose = new THREE.Matrix4();
  const moving = [wheels, hubs, markings, forks].filter(Boolean);
  for (const mesh of moving) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
  }
  group.setPop = k => {
    pop = THREE.MathUtils.clamp(k, 0, 1);
    carriage.position.y = (pop - 1) * .04;
    if (LITE) carriage.visible = pop > .02;   // lite: recolhido abaixo do tampo não é desenhado (−4 draw calls por desviador)
  };
  group.getPop = () => pop;
  group.setSteer = dir => { target = Math.sign(dir) * THREE.MathUtils.degToRad(maxAngle); };
  let idle = false;
  group.update = (dt, speed) => {
    if (pop < .02) speed = 0;   // recolhidas abaixo do tampo: não aparecem girando
    // parado e já virado: nada muda — não recalcula nem reenvia ~70×4 matrizes à GPU
    if (idle && !speed && angle === target) return;
    idle = !speed && angle === target;
    const step = 2 * Math.PI * Math.max(0, dt);
    angle += THREE.MathUtils.clamp(target - angle, -step, step);
    yaw.makeRotationY(-angle); // Local +X (fluxo) vira para +Z (lateral esquerda).
    spin = (spin - speed * dt / wheelR) % (2 * Math.PI); // O topo da roda avança em +X.
    roll.makeRotationZ(spin);
    for (let i = 0; i < count; i++) {
      pose.multiplyMatrices(bases[i], yaw);
      forks.setMatrixAt(i, pose);
      pose.multiply(roll);
      wheels.setMatrixAt(i, pose);
      hubs.setMatrixAt(i, pose);
      markings?.setMatrixAt(i, pose);
    }
    for (const mesh of moving) mesh.instanceMatrix.needsUpdate = true;
  };
  group.setPop(0);
  group.update(0, 0);
  return group;
}
