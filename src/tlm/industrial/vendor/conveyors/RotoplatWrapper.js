import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { FilmWrap } from '../pallets/StretchFilm.js';
import { colliders } from '../interaction/Colliders.js';
import { Interactable } from '../interaction/Interactable.js';

/**
 * Envolvedora ROBOPAC ROTOPLAT (modelo 3D do fornecedor, STEP → public/assets/vibra/rotoplat.glb, ver
 * scripts/optimize-rotoplat.mjs). Partes: frame (base + torre) · turntable (mesa giratória com roletes)
 * · carriage (carro do filme, sobe/desce na torre) · clamp (braço da pinça/corte do filme).
 * Origem do GLB: centro da mesa giratória, no piso; o palete anda no eixo X do GLB.
 *
 * Ciclo: palete entra → pinça segura a ponta do filme → mesa gira (1 volta de reforço embaixo, sobe em
 * espiral, 1 volta no topo) → pinça corta → carro volta ao alto → palete sai.
 */
let gltfPromise = null;
export const loadRotoplat = () => (gltfPromise ??= new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}assets/vibra/rotoplat.glb`));

const PAINT = {   // esquema de pintura Robopac: base grafite, torre cinza-claro RAL 7035, roletes zincados
  base: { color: 0x2e3337, roughness: 0.55, metalness: 0.3 },
  mast: { color: 0xc8ccc8, roughness: 0.42, metalness: 0.2 },
  ttframe: { color: 0x474e55, roughness: 0.5, metalness: 0.35 },
  roller: { color: 0xc9cfd5, roughness: 0.28, metalness: 0.85 },
  carriage: { color: 0x1f2326, roughness: 0.45, metalness: 0.2 },
  clamp: { color: 0xe0b020, roughness: 0.45, metalness: 0.3 },
};
const REV = 4.5;            // s por volta da mesa (~13 rpm)
const PARK_DY = 0;          // carro estacionado no alto (posição do modelo)
const CARRIAGE_CENTER = 2.3; // altura (GLB) do centro do carro no modelo = centro da faixa de filme
const FILM_EXIT = new THREE.Vector3(-0.2, 0, 1.32);   // ponto do carro mais próximo da carga (GLB)
const CLAMP_PIVOT = new THREE.Vector3(0.915, 0, 0.898);
const UP = new THREE.Vector3(0, 1, 0);
// Retângulo da escrita em relevo na face B da torre (GLB): plano 0,94·x + 0,34·z = 0,3357; s = posição ao longo da face,
// y = altura, dist = distância ao plano. Medido no GLB: letras em s 1,4905–1,6283, y 2,578–3,700, dist −0,006…+0,009.
const TEXT_BOX = { nx: 0.94, nz: 0.34, d: 0.3357, s0: 1.487, s1: 1.633, y0: 2.57, y1: 3.704, dMin: -0.012, dMax: 0.012 };
const LOGO_FACE = { x: -0.241 + 0.94 * 0.003, y: 2.95, z: 1.6535 + 0.34 * 0.003, yaw: Math.atan2(0.94, 0.34), width: 0.24 };

/**
 * O STEP traz uma escrita em relevo na face da torre (milhares de triângulos pequenos). Em cópia da geometria (o GLB é
 * compartilhado): achata no plano da face os vértices da escrita, joga fora os triângulos que ficam inteiros dentro do
 * retângulo da escrita e cobre o retângulo com um quadrado liso 0,5 mm para fora (esconde o que sobrou nas bordas).
 */
function cleanMastText(geometry) {
  const src = geometry.index ? geometry.toNonIndexed() : geometry;
  const a = src.attributes.position.array, B = TEXT_BOX, L = B.nx * B.nx + B.nz * B.nz, out = [];   // L: (nx, nz) não é unitário
  const tri = [];
  for (let t = 0; t < a.length; t += 9) {
    let inside = 0;
    tri.length = 0;
    for (let k = 0; k < 9; k += 3) {
      let x = a[t + k], y = a[t + k + 1], z = a[t + k + 2];
      const dist = B.nx * x + B.nz * z - B.d, s = -B.nz * x + B.nx * z;
      if (y >= B.y0 && y <= B.y1 && s >= B.s0 && s <= B.s1 && dist >= B.dMin && dist <= B.dMax) {
        x -= (dist * B.nx) / L; z -= (dist * B.nz) / L; inside++;
      }
      tri.push(x, y, z);
    }
    if (inside < 3) out.push(...tri);
  }
  // quadrado liso sobre o retângulo, normal para fora da face (0,94; 0; 0,34)
  const P = (s, y) => { const e = B.d + 0.0005 * Math.sqrt(L); return [(B.nx * e - B.nz * s) / L, y, (B.nz * e + B.nx * s) / L]; };
  const p00 = P(B.s0, B.y0), p10 = P(B.s1, B.y0), p11 = P(B.s1, B.y1), p01 = P(B.s0, B.y1);
  out.push(...p00, ...p01, ...p11, ...p00, ...p11, ...p10);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return g;
}

/**
 * Topo da carga (local do palete). Pelas caixas realmente no palete (slots do mosaico: centro y + meia altura);
 * sem mosaico, pelo produto. Sempre entre 0,3 e 2,4 m (palete sem dados não pode virar uma torre de filme).
 */
export function loadTopOf(pallet, pp = pallet.product?.palletPattern) {
  const base = pallet.height ?? 0.144, n = pallet.loadCount ?? 0, slots = pallet.pattern?.slots;
  let top;
  if (slots?.length && n > 0) {
    const half = slots[0].y;                                   // 1ª camada: centro a meia altura da caixa
    top = base + Math.max(...slots.slice(0, n).map((s) => s.y)) + half;
  } else {
    const layers = Math.ceil(n / Math.max(1, pp?.perLayer ?? 1));
    top = base + layers * (pallet.product?.size?.[2] ?? 0.25);
  }
  return THREE.MathUtils.clamp(top, 0.3, 2.4);
}

export class RotoplatWrapper {
  /** @param gltf resultado de loadRotoplat(); position: centro da mesa (x, z) e altura dos roletes `top`. */
  constructor({ gltf, logo = null, parent, x, z, top, yaw = Math.PI / 2, id = 'ENV-01' }) {
    this.root = new THREE.Group();
    this.root.name = `Rotoplat:${id}`;
    this.root.position.set(x, top - 0.509, z);   // topo dos roletes do modelo: 0,509 m acima do piso
    this.root.rotation.y = yaw;
    parent.add(this.root);
    const src = gltf.scene.clone(true);
    this.parts = {};
    src.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry = toCreasedNormals(o.name === 'mast' ? cleanMastText(o.geometry) : o.geometry, Math.PI / 5);
      // DoubleSide: o STEP traz faces com orientação invertida (sumiam vistas de um dos lados)
      o.material = new THREE.MeshStandardMaterial({ ...(PAINT[o.name.startsWith('roller') ? 'roller' : o.name] ?? PAINT.base), side: THREE.DoubleSide });
      o.castShadow = o.receiveShadow = true;
      this.parts[o.name] = o;
    });
    for (const o of Object.values(this.parts)) this.root.add(o);
    if (logo) this.addLogo(logo);
    // MESA GIRATÓRIA = quadro + roletes (gira no centro, a origem); o palete gira junto porque está sobre ela.
    // Cada rolete tem o seu eixo e gira quando o palete entra/sai da mesa.
    this.turntable = new THREE.Group();
    this.turntable.name = 'mesaGiratoria';
    this.turntable.userData.dynamic = true;
    this.root.add(this.turntable);
    if (this.parts.ttframe) this.turntable.add(this.parts.ttframe);
    this.rollers = [];
    for (const [name, m] of Object.entries(this.parts)) {
      if (!name.startsWith('roller')) continue;
      m.geometry.computeBoundingBox();
      const c = m.geometry.boundingBox.getCenter(new THREE.Vector3());
      const pivot = new THREE.Group();
      pivot.userData.dynamic = true;
      pivot.position.copy(c);
      m.position.copy(c).negate();
      pivot.add(m);
      this.turntable.add(pivot);
      this.rollers.push(pivot);
    }
    this.carriage = this.parts.carriage;
    this.carriage.userData.dynamic = true;
    this.clampPivot = new THREE.Group();
    this.clampPivot.position.copy(CLAMP_PIVOT);
    this.clampPivot.userData.dynamic = true;
    this.root.add(this.clampPivot);
    if (this.parts.clamp) { this.parts.clamp.position.sub(CLAMP_PIVOT); this.clampPivot.add(this.parts.clamp); }
    this.top = top;
    this.state = 'idle';
    this.cycles = 0;
    this.film = null;
    this.webAnchor = new THREE.Object3D();
    this.webAnchor.position.copy(FILM_EXIT);
    this.carriage.add(this.webAnchor);
    // colisores: torre e base (a mesa fica livre para a carga)
    this.root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(this.parts.base);
    colliders.addRect(bb.min.x, bb.min.z, bb.max.x, bb.max.z, { tag: id, maxY: 0.45 });
    const mast = new THREE.Box3().setFromObject(this.parts.mast ?? this.carriage);
    colliders.addRect(mast.min.x, mast.min.z, mast.max.x, mast.max.z, { tag: `${id}-torre` });
    this.interactable = new Interactable({
      id, name: 'ENVOLVEDORA ROBOPAC ROTOPLAT', kind: 'machine', parent: this.root,
      size: [2.3, 3.85, 2.85], offset: [0.03, 1.92, 0.55], panelOffset: [0, 4.1, 0.55],   // contorno real da máquina (arestas por fora)
      getInfo: () => ({
        title: `ENVOLVEDORA ${id}`,
        status: this.state === 'idle' ? 'AGUARDANDO PALETE' : 'ENVOLVENDO',
        statusColor: this.state === 'idle' ? '#9aa3ab' : '#33d17a',
        rows: [['MODELO', 'Robopac Rotoplat'], ['PALETES ENVOLVIDOS', String(this.cycles)], ['MESA', `${(60 / REV).toFixed(0)} rpm`]],
      }),
    });
  }

  /**
   * Logo da Robopac Brasil na face da torre que tinha a escrita ruim do STEP, na VERTICAL (lê de baixo para cima).
   * O plano é fixo na torre (referencial do GLB), 3 mm para fora da face.
   */
  addLogo(texture) {
    const W = LOGO_FACE.width, H = W * (1600 / 380) * 0.97;                 // largura do plano = altura da logo; comprimento = largura da logo
    const geo = new THREE.PlaneGeometry(W, H);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) { const u = uv.getX(i), v = uv.getY(i); uv.setXY(i, v, 1 - u); }  // logo girada 90° anti-horário
    const mat = new THREE.MeshStandardMaterial({ map: texture, transparent: true, side: THREE.DoubleSide, roughness: 0.55, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const plane = new THREE.Mesh(geo, mat);
    plane.name = 'logoRobopac';
    plane.rotation.y = LOGO_FACE.yaw;
    plane.position.set(LOGO_FACE.x, LOGO_FACE.y, LOGO_FACE.z);
    plane.userData.shared = true;
    this.root.add(plane);
    this.logo = plane;
  }

  get busy() { return this.state !== 'idle'; }

  /** Roletes da mesa girando (palete entrando/saindo), v em m/s. */
  spinRollers(dt, v = 0.25) {
    for (const r of this.rollers) r.rotation.z -= (v * dt) / 0.034;
  }

  /** Inicia o ciclo para um palete já centrado na mesa (grupo do palete no mundo). */
  start(pallet) {
    this.pallet = pallet;
    const g = pallet.group;
    // orientação REAL do palete na entrada (o palete do carrossel traz giros de 180° em X/Z na Euler,
    // então mexer em rotation.y giraria ao contrário): gira-se em torno do eixo VERTICAL do mundo
    this.q0 = g.quaternion.clone();
    // o palete é desenhado por instâncias: medidas pelos dados (PBR 1,2 × 1,0 m + padrão da camada × camadas)
    const pp = pallet.product?.palletPattern, half = pp?.half ?? { x: 0.6, z: 0.5 };
    this.hx = Math.max(0.6, half.x) + 0.01;
    this.hz = Math.max(0.5, half.z) + 0.01;
    this.loadTop = loadTopOf(pallet, pp);
    this.film = new FilmWrap({ hx: this.hx, hz: this.hz, y0: 0.02, y1: this.loadTop });
    g.add(this.film.root);
    this.t = 0;
    this.state = 'wrap';
    // alturas (locais do palete) da faixa de filme: reforço embaixo → topo
    this.yLow = 0.25;
    this.yHigh = Math.max(this.yLow, this.loadTop - 0.2);
  }

  /** Altura (mundo) do centro do carro para uma altura local da faixa. */
  carriageDyFor(yLocal) {
    const yWorld = this.pallet.group.position.y + yLocal;
    return yWorld - (this.root.position.y + CARRIAGE_CENTER);
  }

  update(dt) {
    if (this.state === 'idle') {
      this.carriage.position.y += (PARK_DY - this.carriage.position.y) * Math.min(1, dt * 1.5);
      this.clampPivot.rotation.y *= Math.max(0, 1 - dt * 3);
      return false;
    }
    this.t += dt;
    const t = this.t, T0 = 1.6;                 // aproximação: carro desce, pinça entra
    const turns = 5, Tw = turns * REV, T1 = T0 + Tw, T2 = T1 + 1.4, T3 = T2 + 1.2;
    let angle = 0, yLocal = this.yLow, clamp = 0;
    if (t < T0) {
      const k = t / T0;
      clamp = Math.min(1, k * 1.6);
      this.carriage.position.y = THREE.MathUtils.lerp(this.carriage.position.y, this.carriageDyFor(this.yLow), Math.min(1, dt * 4));
    } else if (t < T1) {
      const u = (t - T0) / Tw;                   // 0 → 1 ao longo das 5 voltas
      angle = u * turns * Math.PI * 2;
      const rev = u * turns;
      yLocal = rev < 1 ? this.yLow : rev < 4 ? THREE.MathUtils.lerp(this.yLow, this.yHigh, (rev - 1) / 3) : this.yHigh;
      clamp = rev < 0.5 ? 1 : 0;                 // solta a ponta do filme após meia volta
      this.carriage.position.y = this.carriageDyFor(yLocal);
    } else if (t < T2) {
      angle = turns * Math.PI * 2;
      yLocal = this.yHigh;
      clamp = Math.sin(((t - T1) / (T2 - T1)) * Math.PI);   // pinça entra, corta e sai
    } else {
      angle = turns * Math.PI * 2;
      this.carriage.position.y += (PARK_DY - this.carriage.position.y) * Math.min(1, dt * 2);
    }
    this.turntable.rotation.y = angle;
    this.pallet.group.quaternion.setFromAxisAngle(UP, angle).multiply(this.q0);   // mesmo sentido e ângulo da mesa
    this.clampPivot.rotation.y = -0.52 * clamp;   // ~30° para dentro, junto à carga
    if (t < T1) {
      this.film.update(angle, yLocal);
      // véu de filme: do carro até a quina da carga mais próxima
      const from = this.webAnchor.getWorldPosition(new THREE.Vector3());
      const g = this.pallet.group;
      let best = null, bd = Infinity;
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const p = new THREE.Vector3(sx * this.hx, yLocal, sz * this.hz).applyMatrix4(g.matrixWorld);
        const d = p.distanceToSquared(from);
        if (d < bd) { bd = d; best = p; }
      }
      from.y = best.y;
      this.film.setWeb(from, best, 0.5, t >= T0);
    } else {
      this.film.setWeb(null, null, 0, false);
    }
    if (t >= T3) {
      this.film.finish();
      this.turntable.rotation.y = 0;
      this.pallet.group.quaternion.copy(this.q0);   // voltas inteiras: mesma orientação de entrada
      this.state = 'idle';
      this.cycles += 1;
      this.film = null;
      return true;   // ciclo concluído: o palete pode sair
    }
    return false;
  }
}
