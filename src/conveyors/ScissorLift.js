import * as THREE from 'three';
import { box, cylGeo } from '../scene/Prims.js';
import { materials } from '../materials/MaterialLibrary.js';
import { mergeStatic } from '../systems/Optimizer.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

/** Malha cilíndrica unitária posicionada de a até b (camisa / haste do cilindro hidráulico). */
function rodBetween(m, a, b, r) {
  _d.subVectors(b, a);
  m.position.copy(a).addScaledVector(_d, 0.5);
  m.scale.set(r, _d.length(), r);
  m.quaternion.setFromUnitVectors(_up, _d.normalize());
}

/**
 * MESA PANTOGRÁFICA (tesoura) compacta sob um transportador de paletes: base no piso, um par de braços
 * em X de cada lado (pivô fixo numa ponta, rolete deslizante na outra) e cilindro hidráulico. O
 * transportador apoiado sobre ela (`deck`) sobe e desce junto: setLift(dh).
 */
export class ScissorLift {
  constructor({ parent, center, theta, top, length, width, deck }) {
    this.deck = deck;
    const g = new THREE.Group();
    g.position.set(center.x, 0, center.z);
    g.rotation.y = -theta;   // +X local = sentido do transporte
    parent.add(g);
    this.root = g;
    const base = Math.min(length - 0.35, 1.2), sz = width / 2 - 0.12;
    this.base = base;
    this.x0 = -base / 2;     // pivô fixo dos braços
    this.yb = 0.07;          // eixo dos pivôs da base
    this.yt0 = top - 0.22;   // eixo dos pivôs do tampo (repouso)
    this.arm = Math.hypot(base, this.yt0 - this.yb);
    // base (perfil no piso) e mancais fixos
    for (const s of [-1, 1]) box(g, base + 0.16, 0.05, 0.08, 'steelDark', 0, 0.025, s * sz);
    for (const x of [-1, 1]) box(g, 0.08, 0.05, 2 * sz, 'steelDark', x * (base / 2 + 0.04), 0.025, 0);
    for (const s of [-1, 1]) box(g, 0.07, 0.07, 0.05, 'steelDark', this.x0, this.yb, s * (sz + 0.045));
    mergeStatic(g, { name: 'scissorBase' });
    // tampo da tesoura (sobe com o transportador)
    this.top = new THREE.Group();
    this.top.userData.dynamic = true;
    g.add(this.top);
    for (const s of [-1, 1]) box(this.top, base + 0.16, 0.05, 0.08, 'steelDark', 0, top - 0.205, s * sz);
    for (const x of [-1, 1]) box(this.top, 0.06, 0.05, 2 * sz, 'steelDark', x * (base / 2 + 0.02), top - 0.205, 0);   // quadro do tampo (sem chapa)
    // braços (dois por lado, cruzados no pino central)
    const mat = materials.get('galvanized'), unit = new THREE.BoxGeometry(1, 1, 1);
    this.arms = [];
    for (const s of [-1, 1]) for (const k of [0, 1]) {
      const m = new THREE.Mesh(unit, mat);
      m.userData.dynamic = true;
      m.castShadow = true;
      m.position.z = s * (sz + (k ? 0.02 : -0.02));
      g.add(m);
      this.arms.push({ m, k });
    }
    // cilindro hidráulico: camisa articulada na base, haste no tubo transversal dos braços
    this.barrel = new THREE.Mesh(cylGeo(12), materials.get('steelDark'));
    this.rod = new THREE.Mesh(cylGeo(12), materials.get('stainless'));
    this.tube = new THREE.Mesh(cylGeo(12), materials.get('steelDark'));
    for (const m of [this.barrel, this.rod, this.tube]) { m.userData.dynamic = true; m.castShadow = true; g.add(m); }
    this.sz = sz;
    this.dh = 0;
    this.setLift(0);
  }

  setLift(dh) {
    this.dh = dh;
    this.top.position.y = dh;
    if (this.deck) this.deck.position.y = dh;
    const h = this.yt0 + dh - this.yb, d = Math.sqrt(this.arm * this.arm - h * h), ang = Math.atan2(h, d);
    for (const { m, k } of this.arms) {
      m.scale.set(this.arm, 0.04, 0.03);
      m.position.set(this.x0 + d / 2, this.yb + h / 2, m.position.z);
      m.rotation.z = k ? ang : -ang;
    }
    // tubo transversal no pino central e cilindro da base até ele
    _b.set(this.x0 + d / 2, this.yb + h / 2, 0);
    this.tube.position.copy(_b);
    this.tube.rotation.set(Math.PI / 2, 0, 0);
    this.tube.scale.set(0.025, 2 * this.sz, 0.025);
    _a.set(this.x0 + this.base * 0.85, 0.08, 0);   // articulação fixa na base
    _d.subVectors(_b, _a).normalize();
    const mid = _a.clone().addScaledVector(_d, Math.min(0.3, _a.distanceTo(_b) * 0.6));
    rodBetween(this.barrel, _a, mid, 0.04);
    rodBetween(this.rod, _a, _b, 0.018);
  }
}

/**
 * TESOURA DE ESTAÇÃO do carrossel (no lugar do motor do mecanismo de carga/descarga): unidade compacta
 * fixa entre os trilhos da posição, base no piso e viga de levante no topo. Em repouso a viga fica abaixo
 * da base do palete; no ciclo ela sobe pela abertura da posição e ergue o palete alguns centímetros.
 * setLift(dh): dh = subida da viga a partir do repouso; top() = altura do topo da viga.
 */
export class StationLift {
  constructor({ parent, center, theta, lateral = 0, length = 0.62, width = 0.24, rest = 0.5 }) {
    const g = new THREE.Group();
    g.position.set(center.x, 0, center.z);
    g.rotation.y = -theta;                // +X local = sentido da transferência
    parent.add(g);
    g.translateZ(lateral);
    this.root = g;
    this.rest = rest;
    const sz = width / 2, half = length / 2;
    this.x0 = -half + 0.04;               // pivô fixo dos braços
    this.yb = 0.08;
    this.span = length - 0.08;
    this.arm = Math.hypot(this.span, rest - 0.05 - this.yb);
    // base no piso (quadro) e mancais
    for (const s of [-1, 1]) box(g, length, 0.05, 0.05, 'steelDark', 0, 0.025, s * sz);
    for (const x of [-1, 1]) box(g, 0.05, 0.05, width, 'steelDark', x * (half - 0.025), 0.025, 0);
    for (const s of [-1, 1]) box(g, 0.05, 0.06, 0.03, 'steelDark', this.x0, this.yb, s * (sz + 0.02));
    mergeStatic(g, { name: 'stationLiftBase' });
    // viga de levante (sobe): perfil escuro com sapata de borracha
    this.beam = new THREE.Group();
    this.beam.userData.dynamic = true;
    g.add(this.beam);
    box(this.beam, length, 0.05, width + 0.04, 'steelDark', 0, rest - 0.035, 0);
    box(this.beam, length - 0.06, 0.012, width - 0.02, 'rubber', 0, rest - 0.006, 0);
    // braços galvanizados em X (dois por lado)
    const mat = materials.get('galvanized'), unit = new THREE.BoxGeometry(1, 1, 1);
    this.arms = [];
    for (const s of [-1, 1]) for (const k of [0, 1]) {
      const m = new THREE.Mesh(unit, mat);
      m.userData.dynamic = true;
      m.castShadow = true;
      m.position.z = s * (sz + (k ? 0.012 : -0.012));
      g.add(m);
      this.arms.push({ m, k });
    }
    // cilindro hidráulico
    this.barrel = new THREE.Mesh(cylGeo(12), materials.get('steelDark'));
    this.rod = new THREE.Mesh(cylGeo(12), materials.get('stainless'));
    for (const m of [this.barrel, this.rod]) { m.userData.dynamic = true; m.castShadow = true; g.add(m); }
    this.dh = 0;
    this.setLift(0);
  }

  top() {
    return this.rest + this.dh;
  }

  setLift(dh) {
    this.dh = dh;
    this.beam.position.y = dh;
    const h = this.rest - 0.06 + dh - this.yb, d = Math.sqrt(Math.max(0.01, this.arm * this.arm - h * h)), ang = Math.atan2(h, d);
    for (const { m, k } of this.arms) {
      m.scale.set(this.arm, 0.03, 0.02);
      m.position.set(this.x0 + d / 2, this.yb + h / 2, m.position.z);
      m.rotation.z = k ? ang : -ang;
    }
    _b.set(this.x0 + d / 2, this.yb + h / 2, 0);
    _a.set(this.x0 + this.span * 0.85, 0.07, 0);
    _d.subVectors(_b, _a).normalize();
    const mid = _a.clone().addScaledVector(_d, Math.min(0.18, _a.distanceTo(_b) * 0.6));
    rodBetween(this.barrel, _a, mid, 0.025);
    rodBetween(this.rod, _a, _b, 0.012);
  }
}
