import * as THREE from 'three';

export function createArbSurface(conv, {
  angle = 45, side = 1, pitchS = .0508, pitchL = .05,
  rollerR = .0095, rollerLen = .028, margin = .035,
} = {}) {
  const { path, width, length } = conv.userData;
  if (![pitchS, pitchL, rollerR, rollerLen].every(v => Number.isFinite(v) && v > 0))
    throw new RangeError('Passos e dimensões dos roletes devem ser positivos.');
  const group = new THREE.Group();
  group.name = 'superficie-arb';
  const start = .06, span = length - 2 * start;
  const tilt = THREE.MathUtils.degToRad(angle) * Math.sign(side);
  const halfWidth = Math.abs(Math.sin(tilt)) * rollerLen / 2 + Math.abs(Math.cos(tilt)) * rollerR;
  const limit = width / 2 - Math.max(margin, halfWidth);
  const lanes = [[], []];
  for (let parity = 0; parity < 2; parity++) {
    const offset = parity * pitchL / 2;
    for (let j = Math.ceil((-limit-offset)/pitchL); j <= Math.floor((limit-offset)/pitchL); j++)
      lanes[parity].push(offset + j * pitchL);
  }
  // A janela desliza sobre uma grade periódica de duas fileiras. A sobra de
  // comprimento fica nas extremidades, sem mudar o passo ou a paridade.
  const rows = Math.max(0, Math.ceil(span / pitchS) + 2);
  const capacity = rows * Math.max(lanes[0].length, lanes[1].length);
  if (span <= 0 || !capacity) { group.update = () => {}; return group; }

  const segments = 24;
  const geometry = new THREE.CylinderGeometry(rollerR, rollerR, rollerLen, segments).toNonIndexed();
  const position = geometry.attributes.position;
  const colors = new Float32Array(position.count * 3);
  // tons próximos (sem branco × preto): a grade de roletes em movimento não cintila na tela
  const white = new THREE.Color(0xa7adb3), stripe = new THREE.Color(0x868c93);
  // Duas faixas longitudinais opostas, pintadas por triângulo inclusive nas tampas.
  for (let i = 0; i < position.count; i += 3) {
    let x = 0, z = 0;
    for (let k = i; k < i + 3; k++) { x += position.getX(k); z += position.getZ(k); }
    const sector = THREE.MathUtils.euclideanModulo(Math.floor(Math.atan2(x,z) * segments / (2*Math.PI)), segments);
    const color = sector % (segments/2) < 2 ? stripe : white;
    for (let k = i; k < i + 3; k++) color.toArray(colors, 3*k);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const rollers = new THREE.InstancedMesh(geometry,
    new THREE.MeshStandardMaterial({vertexColors:true, roughness:.4}), capacity);
  rollers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rollers.frustumCulled = false;
  rollers.castShadow = rollers.receiveShadow = true;
  group.add(rollers);

  const origin = path.getPose(0), fx = Math.cos(origin.theta), fz = Math.sin(origin.theta);
  // Local cylinder axis +Y maps to forward/right for side +1.
  // Positive spin then moves the upper contact point toward forward/left.
  const axis = new THREE.Matrix4().makeRotationY(tilt-origin.theta)
    .multiply(new THREE.Matrix4().makeRotationZ(-Math.PI/2));
  const pose = new THREE.Matrix4(), roll = new THREE.Matrix4();
  let offset = 0, phase = 0;
  group.update = (dt, speed) => {
    const travel = dt * speed;
    offset = THREE.MathUtils.euclideanModulo(offset + travel, 2*pitchS);
    phase = (phase + travel / rollerR) % (2*Math.PI);
    pose.multiplyMatrices(axis, roll.makeRotationY(phase));
    let index = 0;
    for (let row = -2; row < rows; row++) {
      const u = row*pitchS + offset;
      if (u < 0 || u > span) continue;
      const s = start + u, y = path.topAt(s) + .004;
      const x = origin.x + fx*s, z = origin.z + fz*s;
      const lateral = lanes[row & 1];
      for (let j = 0; j < lateral.length; j++) {
        const lat = lateral[j];
        pose.setPosition(x-fz*lat, y, z+fx*lat);
        rollers.setMatrixAt(index++, pose);
      }
    }
    rollers.count = index;
    rollers.instanceMatrix.needsUpdate = true;
  };
  group.update(0, 0);
  return group;
}
