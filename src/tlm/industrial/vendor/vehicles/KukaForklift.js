// Empilhadeira autônoma KUKA KMF 1500P-CB do TLM. Controle de movimento: Forklift.js (copiado do Miudos3D).
// Visual (2026-12-14): modelo do pacote KUKA-ThreeJS (kukaKmf1500.js), no lugar do modelo antigo feito à mão.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Forklift } from './Forklift.js';
import { criarKukaKmf } from './kukaKmf1500.js';

/**
 * O modelo novo é montado no MESMO esqueleto de nós da empilhadeira do Jaíro (Veiculo, Mastro > Estagio_interno >
 * Carro_porta_garfos, Roda_T*), então a simulação (rotas, coleta, depósito, frota) continua igual; só muda a pele.
 * Referências do controle mantidas: frente = +X local = garfos; calcanhar dos garfos em x = 1,338; topo do garfo em
 * y = 0,194 em repouso; rodas de carga perto de x = 1,24 (eixo em volta do qual ela gira).
 */
const DX = 1.154;       // eixo das rodas de carga do modelo (x = 0,086) cai exatamente no AXLE da frota (1,24),
                        // o ponto em volta do qual ela gira: as rodas de carga não arrastam de lado
const FORK_Y = 0.173;   // topo do garfo no modelo = 0,021 acima do carro → 0,194 em repouso no controle
const CHAIN_ON_FORK = 0.289;   // ponto onde a corrente de elevação prende no carro, acima da origem dele

const node = (name, p, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.name = name; g.position.set(x, y, z); p.add(g); return g; };

// Junta em coordenadas do pivô, por material (um draw call por material e pivô). O logo transparente fica à parte.
function mergeRigidParts(pivot, pivots) {
  const materials = new Map();
  function collect(parent, transform) {
    for (const part of [...parent.children]) {
      if (pivots.has(part) || part.isInstancedMesh || part.material?.transparent) continue;
      part.updateMatrix();
      const local = new THREE.Matrix4().multiplyMatrices(transform, part.matrix);
      if (part.isMesh) {
        const src = part.geometry;
        const geometry = src.index ? src.toNonIndexed() : src.clone();
        for (const k of Object.keys(geometry.attributes)) if (k !== 'position' && k !== 'normal') geometry.deleteAttribute(k);
        geometry.applyMatrix4(local);
        if (!materials.has(part.material)) materials.set(part.material, []);
        materials.get(part.material).push(geometry);
      } else {
        collect(part, local);
        if (part.children.length) continue;
      }
      parent.remove(part);
    }
  }
  collect(pivot, new THREE.Matrix4());
  if (!materials.size) return;
  const geometry = mergeGeometries([...materials.values()].flat());
  let start = 0;
  for (const parts of materials.values()) {
    const count = parts.reduce((sum, part) => sum + part.attributes.position.count, 0);
    geometry.addGroup(start, count, geometry.groups.length);
    start += count;
  }
  const m = new THREE.Mesh(geometry, [...materials.keys()]); m.name = `${pivot.name} malha`; pivot.add(m);
}

let kmf = null;          // montagem de referência: a função das correntes e o raio da roda dentada
const rigs = new WeakMap();   // modelo → peças animadas (fora do userData: clone e GLB copiam userData como JSON)
/**
 * Estágio sobe metade do curso do carro (mastro duplex, como no modelo); correntes, roldanas, eixo do servomotor e
 * acoplamento acompanham. Chamado a cada quadro e no modelo parado. A altura total do garfo não muda.
 */
export function syncKukaChains(model) {
  let r = rigs.get(model);
  if (!r) {
    const by = (n) => model.getObjectByName(n);
    r = { stage: by('Estagio_interno'), carriage: by('Carro_porta_garfos'), pulleys: by('Polias'), eixo: by('Eixo_de_saida'),
      retorno: by('Retorno'), rotor: by('Acoplamento'), rollers: by('Pinos_das_correntes'), plates: by('Elos_das_correntes'), last: NaN };
    rigs.set(model, r);
  }
  if (!r.stage || !r.carriage || !kmf) return;
  const lift = r.stage.position.y + r.carriage.position.y;
  r.stage.position.y = r.carriage.position.y = lift / 2;
  if (lift === r.last) return;
  r.last = lift;
  const h = lift / 2;
  if (r.pulleys) r.pulleys.rotation.z = h / 0.06;
  if (r.eixo) r.eixo.rotation.z = h / kmf.radius;
  if (r.retorno) r.retorno.rotation.z = h / kmf.radius;
  if (r.rotor) r.rotor.rotation.y = 4 * h / kmf.radius;
  if (r.rollers && r.plates) kmf.correntes(h, lift + FORK_Y + CHAIN_ON_FORK, r.rollers, r.plates);
}

function buildTemplate() {
  const k = kmf = criarKukaKmf();
  const root = new THREE.Group(); root.name = 'KUKA_KMF1500P_CB';
  const v = node('Veiculo', root, DX);
  for (const c of [...k.truck.children]) v.add(c);   // chassi, carenagem, navegação, rodas e correntes instanciadas
  const mast = node('Mastro', v), stage = node('Estagio_interno', mast), carriage = node('Carro_porta_garfos', stage);
  mast.add(k.fixed); stage.add(k.moving); carriage.add(k.fork);
  k.moving.position.y = 0; k.fork.position.y = FORK_Y;
  // Peças em par que se movem juntas viram UM pivô (menos draw calls): as duas rodas de carga e as duas roldanas.
  const pair = (name, parent, parts, x, y) => {
    const g = node(name, parent, x, y, 0);
    for (const o of parts) { o.name = `${name}_peca`; o.position.x -= x; o.position.y -= y; g.add(o); }
    return g;
  };
  // rodas: [carga −, rodízio −, carga +, rodízio +, tração/direção]. Cada uma é um pivô: numa curva as de carga
  // rolam diferente (giro parado: uma para a frente, outra para trás) e os rodízios viram para o lado do movimento.
  const w = k.wheels.map(({ a }) => a);
  w[4].name = 'Roda_TD'; w[0].name = w[2].name = 'carga'; w[1].name = w[3].name = 'rodizio';
  for (const c of [w[1], w[3]]) {   // rodízio de 9,6 cm: pneu + cubo bastam (2 draw calls em vez de 6)
    let hub = null;
    c.traverse(o => { if (o.isMesh && o.material.name === 'Chapa fosfatizada') hub = o.material; });
    if (hub) c.traverse(o => { if (o.isMesh && o.material.name !== 'Poliuretano') o.material = hub; });
  }
  const p0 = k.pulleys[0];
  const pulleys = pair('Polias', k.moving, k.pulleys, p0.position.x, p0.position.y);
  const pivots = new Set([v, mast, stage, carriage, ...w, pulleys, k.eixo, k.retorno, k.rotor]);
  for (const pivot of pivots) mergeRigidParts(pivot, pivots);
  root.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = !o.isInstancedMesh;
    if (o.isInstancedMesh) o.castShadow = true;
    // modelo compartilhado entre todas as KUKAs: a cena não descarta a geometria de uma ao apagar outra
    o.userData.shared = true; o.geometry.userData.shared = true;
  });
  syncKukaChains(root);
  return root;
}

let template = null;
/** Uma montagem só (geometria e materiais compartilhados); cada chamada devolve um clone leve. */
export function buildKukaModel() {
  template ??= buildTemplate();
  return { scene: template.clone(true), animations: [] };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const STEER_RATE = 2.4;    // rad/s da roda de tração (90° em ~0,65 s)
const CASTER_RATE = 9;     // rad/s do giro livre dos rodízios
const STEER_LIMIT = Math.PI / 2 + 0.15;

/**
 * Rodas com a cinemática real de uma KUKA KMF (3 apoios + rodízios): a cada quadro, o deslocamento de cada roda sai
 * do movimento do corpo rígido (posição e rumo antes/depois). Rodas de carga: fixas, rolam o avanço do seu lado.
 * Tração: esterça para a direção em que o ponto dela anda (até ±90°, girando em volta do eixo de carga) e rola essa
 * distância. Rodízios: viram livres para o lado do movimento. A frota esterça a tração PARADA antes de mudar de
 * movimento (presteer) e limita a velocidade nas curvas para a roda acompanhar (driveAngleFor).
 */
export class KukaForklift extends Forklift {
  constructor({ scene, name = 'KUKA-01' }) {
    super({ gltf: buildKukaModel(), scene, name });
    this.tiltPivot = null;                                   // mastro fixo
    this.wheels = []; this.steeringWheels = [];              // rodas: cinemática própria (abaixo)
    this.rig = [];
    this.model.traverse((o) => {
      const kind = o.name === 'Roda_TD' ? 'drive' : o.name === 'carga' ? 'load' : o.name === 'rodizio' ? 'caster' : null;
      if (kind) this.rig.push({ o, kind, x: DX + o.position.x, z: o.position.z, r: o.position.y });
    });
    this.drive = this.rig.find((w) => w.kind === 'drive');
    this.steer = 0; this.steerCmd = null;
    this.lastX = this.x; this.lastZ = this.z; this.lastTh = this.th;
  }

  /** Eixo das rodas de carga (local), em volta do qual a frota gira o veículo. */
  get axleX() { return DX + 0.086; }

  /**
   * Ângulo da roda de tração para andar com o eixo de carga no sentido `dir` (1 frente, −1 ré, 0 parado) e girando
   * `omega` rad por unidade de avanço (curvatura; ou o sentido do giro parado, com dir = 0).
   */
  driveAngleFor(dir, omega, near = this.steer) {
    const rx = this.drive.x - this.axleX, rz = this.drive.z;
    return this.#nearest(Math.atan2(omega * rx, dir + omega * rz), near);
  }
  /** Acerto de pose sem movimento das rodas (correção numérica de milésimos de radiano). */
  resync() { this.lastX = this.x; this.lastZ = this.z; this.lastTh = this.th; }
  /** Pede o ângulo da tração com o veículo parado; true quando já chegou. */
  presteer(angle) {
    this.steerCmd = this.#nearest(angle, this.steer);
    return Math.abs(this.steer - this.steerCmd) < 0.02;
  }
  // a roda rola para os dois lados: entre a e a ± π, o que estiver dentro do batente e mais perto do atual
  #nearest(a, near) {
    let best = null;
    for (const c of [a, a - Math.PI, a + Math.PI, a - 2 * Math.PI, a + 2 * Math.PI]) {
      if (Math.abs(c) > STEER_LIMIT) continue;
      if (best === null || Math.abs(c - near) < Math.abs(best - near)) best = c;
    }
    return best ?? THREE.MathUtils.clamp(wrap(a), -STEER_LIMIT, STEER_LIMIT);
  }

  update(dt) {
    super.update(dt);
    const th = this.th, c = Math.cos(th), s = Math.sin(th), c0 = Math.cos(this.lastTh), s0 = Math.sin(this.lastTh);
    // teletransporte (posição inicial, estacionar): não é movimento, as rodas não giram
    if (Math.hypot(this.x - this.lastX, this.z - this.lastZ) > 0.6 || Math.abs(wrap(th - this.lastTh)) > 0.5) {
      this.lastX = this.x; this.lastZ = this.z; this.lastTh = th; syncKukaChains(this.model); return;
    }
    for (const w of this.rig) {
      // deslocamento da roda no mundo → no referencial atual do veículo (u: para +X local, v: para +Z local)
      const dx = (this.x + w.x * c + w.z * s) - (this.lastX + w.x * c0 + w.z * s0);
      const dz = (this.z - w.x * s + w.z * c) - (this.lastZ - w.x * s0 + w.z * c0);
      const u = dx * c - dz * s, v = dx * s + dz * c, d = Math.hypot(u, v);
      if (w.kind === 'load') { w.o.rotation.z -= u / w.r; continue; }
      if (w.kind === 'drive') {
        if (d > 1e-7) { this.steerCmd = null; this.steer = this.#nearest(Math.atan2(-v, u), this.steer); }
        else if (this.steerCmd !== null) this.steer += THREE.MathUtils.clamp(this.steerCmd - this.steer, -STEER_RATE * dt, STEER_RATE * dt);
        w.o.rotation.y = this.steer;
        w.o.rotation.z -= (u * Math.cos(this.steer) - v * Math.sin(this.steer)) / w.r;
        continue;
      }
      // rodízio: gira livre (simétrico: a ou a ± π) para a direção do movimento, rolando essa distância
      if (d > 1e-6) {
        let a = Math.atan2(-v, u), cur = w.o.rotation.y;
        const diff = wrap(a - cur), alt = wrap(a + Math.PI - cur);
        const delta = Math.abs(diff) < Math.abs(alt) ? diff : alt;
        w.o.rotation.y = cur + THREE.MathUtils.clamp(delta, -CASTER_RATE * dt, CASTER_RATE * dt);
      }
      const sw = w.o.rotation.y;
      w.o.rotation.z -= (u * Math.cos(sw) - v * Math.sin(sw)) / w.r;
    }
    syncKukaChains(this.model);
    this.lastX = this.x; this.lastZ = this.z; this.lastTh = th;
  }
}
export { Forklift };
