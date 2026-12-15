import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, cyl } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';

// Linha3D-Batatas/src/machines/ElectricalPanel.js (+ SignalTower.js, EmergencyStop.js, HMI.js), veja provenance.json.
// Exterior e interior iguais ao original (gabinete de 2 portas, placa de montagem com trilhos DIN, ventilação, chave
// geral, sinaleiros, emergência, torre e placa com a logo). Adaptação ao editor: peça estática (a porta não abre,
// a IHM mostra uma tela fixa e a torre fica verde), porque não há estado de célula nem interação aqui.

const W = 1.6, H = 2.0, D = 0.5, BASE = 0.1;

/** Quadro elétrico com a frente (portas) para +Z local e a base no piso. */
export function buildElectricalPanel({ logo = null } = {}) {
  const r = new THREE.Group();
  r.name = 'quadro-eletrico';
  boxOn(r, W, BASE, D, 'plasticBlack', 0, 0, 0);
  // gabinete (laterais, fundo, teto)
  boxOn(r, 0.02, H, D, 'steelPainted', -W / 2 + 0.01, BASE, 0);
  boxOn(r, 0.02, H, D, 'steelPainted', W / 2 - 0.01, BASE, 0);
  boxOn(r, W, H, 0.02, 'steelPainted', 0, BASE, -D / 2 + 0.01);
  boxOn(r, W + 0.04, 0.03, D + 0.04, 'steelPainted', 0, BASE + H, 0);
  boxOn(r, 0.02, H, 0.02, 'steelPainted', 0, BASE, D / 2 - 0.01);
  // interior: placa de montagem laranja + componentes
  boxOn(r, W - 0.1, H - 0.15, 0.01, 'robotOrange', 0, BASE + 0.08, -D / 2 + 0.04);
  for (let row = 0; row < 4; row++) {
    const y = BASE + 0.4 + row * 0.42;
    box(r, W - 0.2, 0.035, 0.03, 'aluminium', 0, y, -D / 2 + 0.06);
    box(r, W - 0.2, 0.06, 0.06, 'plasticGray', 0, y + 0.15, -D / 2 + 0.08);
    for (let i = 0; i < 14; i++) box(r, 0.045, 0.09, 0.07, i % 5 === 0 ? 'plasticBlue' : 'plasticGray', -W / 2 + 0.18 + i * 0.09, y, -D / 2 + 0.085);
  }
  // ventilação lateral
  for (const s of [-1, 1]) {
    box(r, 0.012, 0.22, 0.22, 'plasticGray', s * (W / 2 + 0.006), BASE + 0.4, 0);
    box(r, 0.012, 0.22, 0.22, 'plasticGray', s * (W / 2 + 0.006), BASE + H - 0.4, 0);
  }
  const dz = D / 2 + 0.01;
  const doorR = new THREE.Group(); doorR.position.set(0, 0, dz); r.add(doorR);
  doorFace(doorR, 0, W / 2 - 0.005, false, logo);
  const doorL = new THREE.Group(); doorL.position.set(-W / 2, 0, dz); r.add(doorL);
  doorFace(doorL, 0, W / 2 - 0.005, true, null);
  // IHM pequena (tela fixa) + botão de emergência na porta direita
  box(doorR, 0.28, 0.2, 0.03, 'plasticBlack', W / 4, BASE + 1.42, 0.03);
  box(doorR, 0.24, 0.158, 0.004, screenMat(), W / 4, BASE + 1.42, 0.047, { cast: false });
  box(doorR, 0.09, 0.09, 0.05, 'safetyYellow', W / 4, BASE + 1.15, 0.035);
  cyl(doorR, 0.032, 0.035, materials.get('robotOrange'), W / 4, BASE + 1.15, 0.075, { rx: Math.PI / 2, segments: 16 });
  // torre de sinalização (verde aceso, amarelo e vermelho apagados)
  const tx = W / 2 - 0.15, ty = BASE + H + 0.03;
  cyl(r, 0.035, 0.02, 'plasticBlack', tx, ty + 0.01, 0, { segments: 16 });
  cyl(r, 0.012, 0.12, 'aluminium', tx, ty + 0.08, 0, { segments: 10 });
  cyl(r, 0.03, 0.04, 'plasticBlack', tx, ty + 0.16, 0, { segments: 16 });
  [[lamp(0x1fbf4a, true), 0], [lamp(0xd9a400, false), 1], [lamp(0xc4161c, false), 2]].forEach(([m, i]) => {
    cyl(r, 0.03, 0.07, m, tx, ty + 0.215 + i * 0.076, 0, { segments: 16, cast: false });
    cyl(r, 0.031, 0.006, 'plasticGray', tx, ty + 0.253 + i * 0.076, 0, { segments: 16, cast: false });
  });
  cyl(r, 0.03, 0.02, 'plasticGray', tx, ty + 0.43, 0, { segments: 16 });
  mergeStatic(r, { name: 'quadro-eletrico' });
  return r;
}

/** Face de porta: chapa, vinco, dobradiças, fecho, grelha com filtro; esquerda com chave geral e sinaleiros. */
function doorFace(g, x0, w, left, logo) {
  const cx = x0 + w / 2;
  box(g, w - 0.01, H - 0.02, 0.02, 'steelPainted', cx, BASE + H / 2, 0);
  box(g, w - 0.08, 0.01, 0.006, 'steelPainted', cx, BASE + 0.3, 0.012);
  const hx = left ? x0 + 0.02 : x0 + w - 0.02;
  [0.3, H - 0.3].forEach((y) => cyl(g, 0.012, 0.08, 'steelDark', hx, BASE + y, 0.012, { segments: 8 }));
  const fx = left ? x0 + w - 0.06 : x0 + 0.06;
  box(g, 0.03, 0.14, 0.02, 'plasticBlack', fx, BASE + 1.1, 0.02);
  box(g, 0.26, 0.26, 0.015, 'plasticGray', cx, BASE + 0.25, 0.015);
  for (let i = 0; i < 6; i++) box(g, 0.22, 0.008, 0.01, 'plasticBlack', cx, BASE + 0.15 + i * 0.04, 0.024);
  if (left) {
    box(g, 0.14, 0.14, 0.01, 'safetyYellow', cx, BASE + 1.3, 0.016);
    box(g, 0.025, 0.11, 0.04, materials.get('robotOrange'), cx, BASE + 1.3, 0.035);
    [['plasticGray', -0.1], ['robotOrange', 0], ['plasticBlue', 0.1]].forEach(([m, dx]) => cyl(g, 0.014, 0.02, m, cx + dx, BASE + 1.62, 0.02, { rx: Math.PI / 2, segments: 12 }));
  } else {
    // placa branca com a logo Teknike (no original, labelAtlas 'logoFull')
    box(g, 0.48, 0.16, 0.004, 'wallPaint', cx, BASE + 1.82, 0.012, { cast: false });
    if (logo) box(g, 0.44, 0.12, 0.002, logo, cx, BASE + 1.82, 0.015, { cast: false });
  }
}

let screen = null;
function screenMat() {
  if (!screen) {
    screen = new THREE.MeshStandardMaterial({ color: 0x0d1a26, emissive: 0x1c4f7a, emissiveIntensity: 0.7, roughness: 0.3 });
    screen.userData.shared = true;
  }
  return screen;
}
const lamps = new Map();
function lamp(color, on) {
  const k = `${color}:${on}`;
  if (!lamps.has(k)) {
    const m = new THREE.MeshStandardMaterial({ color, emissive: on ? color : 0x000000, emissiveIntensity: on ? 0.9 : 0, roughness: 0.35, transparent: true, opacity: 0.92 });
    m.userData.shared = true;
    lamps.set(k, m);
  }
  return lamps.get(k);
}
