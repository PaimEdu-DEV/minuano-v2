import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { cellLayout } from '../config/cellLayout.js';

/**
 * CAMADA DE INTEGRAÇÃO DO MODELO OFICIAL DA PALETIZADORA TEKNIKE
 *
 *   OfficialPalletizerAsset  (carrega UMA vez; adapta em memória; nunca altera o arquivo)
 *        ↓ createInstance()
 *   PalletizerController / OfficialCarousel  (animação, IK, interação)
 *        ↓
 *   TeknikeCell  →  Scene
 *
 * Origem: C:\Users\TEKAdmin\Documents\GitHub\three.js\examples\teknike\models\PMI.glb
 * Derivado VR (gerado por scripts/optimize-official-model.mjs): public/assets/teknike/palletizer/PMI.vr.glb
 *
 * Nós do modelo oficial usados:
 *   Carrossel (malha rotativa — 3 primitivas: estrutura, roletes, logos/números verdes)
 *   Pallet_1…12 (geometria oficial do palete PBR 1,2 × 1,0)
 *   BaseRobo → Robo_A1 → A2 → A3 → A4 → A5 → A6 (robô de 6 eixos; A6 inclui a garra pequena oficial)
 *   Caixa_1…3 (caixa oficial 0,45 × 0,24 × 0,57)
 *   CARROSSEL2411…2416 (coluna central e suportes), CARROSSEL922/1392 (bases das estações)
 *   CarregaPallet / RemovePallet (estações de entrada/saída de paletes sob o anel)
 *
 * ADAPTAÇÃO 12 → 8 POSIÇÕES (em memória):
 *   • a estrutura do carrossel é remapeada angularmente: 4 setores de estação (30°) são colapsados
 *     e os 8 restantes alargados para 45° — o anel continua contínuo e a máquina passa a ter 8 estações;
 *   • no TAMPO CÔNICO (r < 1,8 m) o miolo de cada face (±12°) apenas GIRA, sem esticar: os recortes
 *     do logo e do número no metal mantêm a forma original e o logo oficial encaixa exatamente;
 *   • no modelo oficial o logo e o número de cada face são RECORTES na chapa cinza (CARROSSEL4033), com
 *     uma placa verde retangular (CARROSSEL4033_2) ~2 cm abaixo. A placa verde é mantida (aparece só pelo
 *     recorte do logo) e o recorte do número antigo 1–12 recebe uma TAMPA rente à chapa, no material
 *     da estrutura — o número antigo some e a área fica lisa para o número novo 1–8 (OfficialCarousel).
 */

const STATIONS_OFFICIAL = 12;
const SECTOR = 360 / STATIONS_OFFICIAL;   // 30°
const COLLAPSED = new Set([1, 4, 7, 10]); // estações removidas (distribuídas uniformemente)
const NEW_HALF = 22.5;                    // meia largura da estação nova (45° / 2)
const CORE = 12;                          // miolo rígido da face cônica (logo ±10°, número ±7,5°)
const CONE_R0 = 1.8, CONE_R1 = 2.0;       // transição do miolo rígido para o estiramento puro (anel/roletes)
const PATCH_LIFT = 0.0015;                // tampa do número antigo: 1,5 mm acima da chapa
const GREEN = 'CGP0059_003Material15';    // material da placa verde oficial (sob a chapa recortada)
const STRUCTURE = 'CGP0059_003Material0'; // material da estrutura metálica do carrossel
const _v = new THREE.Vector3();

export class OfficialPalletizerAsset {
  constructor() {
    this.ready = false;
  }

  async load(url = cellLayout.officialModel.url, onProgress = undefined) {
    const gltf = await new GLTFLoader().loadAsync(url, onProgress);   // onProgress: bytes recebidos (tela de carregamento)
    this.source = gltf.scene;
    this.source.updateMatrixWorld(true);
    this.prepare();
    this.ready = true;
    return this;
  }

  /** Normais com quinas vivas (o derivado não traz normais) + coleta das peças por nome. */
  prepare() {
    const s = this.source;
    s.traverse((o) => {
      if (o.isMesh && !o.geometry.attributes.normal) {
        o.geometry = toCreasedNormals(o.geometry, Math.PI / 5);
      }
    });
    const get = (n) => {
      const o = s.getObjectByName(n);
      if (!o) throw new Error(`Modelo oficial: nó "${n}" não encontrado`);
      return o;
    };
    this.nodes = {
      carousel: get('Carrossel'),
      baseRobot: get('BaseRobo'),
      removePallet: get('RemovePallet'),
      loadPallet: get('CarregaPallet'),
      standRemove: get('CARROSSEL1392'),
      standLoad: get('CARROSSEL922'),
      column: ['CARROSSEL2411', 'CARROSSEL2412', 'CARROSSEL2413', 'CARROSSEL2414', 'CARROSSEL2415', 'CARROSSEL2416'].map(get),
    };
    // geometria oficial do palete (Pallet_3 não tem rotação embutida: 1,2 em X × 1,0 em Z)
    const p3 = get('Pallet_3');
    const pg = p3.geometry.clone();
    pg.computeBoundingBox();
    pg.translate(0, -pg.boundingBox.min.y, 0); // base em y = 0
    this.palletGeometry = addBoxUV(pg);
    // dimensões da caixa oficial
    const cx = get('Caixa_1');
    cx.geometry.computeBoundingBox();
    const bs = cx.geometry.boundingBox.getSize(new THREE.Vector3());
    this.boxSize = { length: bs.z, width: bs.x, height: bs.y }; // ≈ 0,45 × 0,24 × 0,57

    this.buildCarouselVariant(cellLayout.officialModel.positions);
  }

  /**
   * Remapeia a malha do carrossel (12 → 8 estações), separa a película verde em logos (mantidos) e
   * números antigos (viram tampas no material da estrutura) e mede a face cônica para os números novos.
   */
  buildCarouselVariant(count) {
    this.variantCount = count;
    if (count === 12) {
      this.carouselMeshes = this.nodes.carousel.children.filter(c => c.isMesh && !c.name.startsWith('Pallet_')).map(m => ({geometry:m.geometry,material:m.material}));
      this.logoMeshes = [];
      this.numberPatch = { geometry:new THREE.BufferGeometry(), material:this.carouselMeshes[0].material };
      return;
    }
    if (count !== 8) throw new Error('Variação suportada: 8 posições');
    const group = this.nodes.carousel;
    const parts = group.children.filter((c) => c.isMesh && !c.name.startsWith('Pallet_'));
    const green = parts.find((m) => m.material.name.startsWith(GREEN));
    const structure = parts.find((m) => m.material.name.startsWith(STRUCTURE));
    this.carouselMeshes = parts.filter((m) => m !== green).map(remapMesh);
    const face = faceLayoutFrom(green, structure);
    this.face = face;
    this.logoMeshes = greenPlates(green, face);
    // tampa metálica sobre o recorte do número antigo (rente à chapa, mesmo material da estrutura)
    this.numberPatch = { geometry: numberPatches(face), material: structure.material };
    // centro da área do número antigo, NA SUPERFÍCIE da chapa: onde os números novos 1–8 são aplicados
    const u0 = (face.numberFrom + face.numberTo) / 2;
    this.numberPlacement = {
      radius: u0,
      y: face.a + face.sheetTop + face.b * u0 + group.position.y,
      slope: face.b,
      digitHeight: (face.numberTo - face.numberFrom) * Math.hypot(1, face.b) * 0.85,
      surfaceOffset: PATCH_LIFT,
    };
  }

  /**
   * Nova instância (geometrias e materiais compartilhados entre instâncias).
   * Retorna { staticRoot, rotating, robot: { base, joints:{A1..A6} }, stations:{ load, remove } }
   * Coordenadas: origem no CENTRO do carrossel, y = 0 no PISO (floorOffset já aplicado).
   */
  createInstance() {
    const S = cellLayout.officialModel.MODEL_SCALE;
    const floorY = cellLayout.officialModel.floorOffset;
    const staticRoot = new THREE.Group();
    staticRoot.name = 'OfficialPalletizer';
    staticRoot.scale.setScalar(S);

    // parte rotativa: estrutura remapeada + logos oficiais reposicionados
    const rotating = new THREE.Group();
    rotating.name = 'OfficialCarouselPlatform';
    const cy = this.nodes.carousel.position.y + floorY;
    for (const m of this.carouselMeshes) {
      const c = new THREE.Mesh(m.geometry, m.material);
      c.position.y = cy;
      // a chapa cônica é fina: projetando sombra ela sombreia a si mesma (manchas). Só recebe sombra.
      c.castShadow = false;
      c.receiveShadow = true;
      rotating.add(c);
    }
    // placas verdes oficiais (visíveis pelo recorte do logo): cópias rígidas giradas até a nova estação
    for (const l of this.logoMeshes) {
      const c = new THREE.Mesh(l.geometry, l.material);
      c.name = l.name;
      c.position.y = cy;
      c.rotation.y = l.rotationY;
      c.receiveShadow = true;
      rotating.add(c);
    }
    // tampas dos números antigos (já nas 8 estações novas)
    const patch = new THREE.Mesh(this.numberPatch.geometry, this.numberPatch.material);
    patch.name = 'oldNumberPatches';
    patch.position.y = cy;
    patch.receiveShadow = true;
    if (this.variantCount !== 12) rotating.add(patch);

    // coluna central + suportes (fixos)
    for (const n of this.nodes.column) {
      const c = n.clone(true);
      c.position.y += floorY;
      staticRoot.add(c);
    }
    // estações de entrada/saída de paletes e suas bases (fixas; reposicionadas pela célula)
    const station = (mesh, stand) => {
      const g = new THREE.Group();
      const a = mesh.clone(true);
      a.position.y += floorY;
      const b = stand.clone(true);
      b.position.y += floorY;
      g.add(a, b);
      staticRoot.add(g);
      return g;
    };
    // as estações oficiais ficam em 60° (carga) e 90° (descarga); após o remapeamento → 45° e 90°
    const load = station(this.nodes.loadPallet, this.nodes.standLoad);
    load.userData.officialAngle = this.variantCount === 12 ? 60 : 45;
    load.rotation.y = THREE.MathUtils.degToRad(60 - load.userData.officialAngle); // 60° → 45° (θ cresce no sentido −rotation.y)
    const remove = station(this.nodes.removePallet, this.nodes.standRemove);
    remove.userData.officialAngle = 90;

    // robô oficial (clonado com toda a cadeia de juntas)
    const base = this.nodes.baseRobot.clone(true);
    base.position.y += floorY;
    staticRoot.add(base);
    const joints = {};
    for (const k of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']) {
      joints[k] = base.getObjectByName(`Robo_${k}`);
      // juntas móveis desde a criação: nenhuma fusão estática (mergeStatic) pode congelar o braço
      joints[k].userData.dynamic = true;
    }
    // a garra pequena oficial (malhas do A6 + Caixa_1..3) é substituída pela garra de camada
    joints.A6.traverse((o) => { if (o.isMesh) o.visible = false; });
    return { staticRoot, rotating, robot: { base, joints }, stations: { load, remove } };
  }
}

// ───────────────────────────── utilidades geométricas ─────────────────────────────

/** Ângulo novo (graus) para um ângulo oficial θ (graus): 12 setores de 30° → 8 de 45°. */
export function remapAngle(theta) {
  let t = ((theta + SECTOR / 2) % 360 + 360) % 360; // 0..360 a partir do início do setor 0
  const k = Math.floor(t / SECTOR);
  const frac = (t - k * SECTOR) / SECTOR;
  let start = -22.5;
  for (let i = 0; i < k; i++) if (!COLLAPSED.has(i)) start += 45;
  return COLLAPSED.has(k) ? start : start + 45 * frac;
}

/** Ângulo novo do centro de uma estação oficial mantida (ou null se colapsada). */
function newCenterOf(k) {
  if (COLLAPSED.has(k)) return null;
  return remapAngle(k * SECTOR);
}

/** Setor oficial k e desvio d (graus, −15…15) em relação ao centro da estação. */
function sectorOf(theta) {
  const t = ((theta + SECTOR / 2) % 360 + 360) % 360;
  const k = Math.floor(t / SECTOR);
  return { k, d: t - k * SECTOR - SECTOR / 2 };
}

/**
 * Remapeamento com miolo rígido: no tampo cônico (r ≤ CONE_R0) os ±CORE° centrais de cada face só
 * giram até a estação nova (recortes de logo/número sem distorção) e apenas as bordas da face esticam;
 * a partir de CONE_R1 vale o estiramento uniforme de remapAngle (anel, roletes e estações).
 */
function remapAngleAt(theta, r) {
  const stretch = remapAngle(theta);
  if (r >= CONE_R1) return stretch;
  const { k, d } = sectorOf(theta);
  if (COLLAPSED.has(k)) return stretch;
  const a = Math.abs(d);
  const nd = a <= CORE ? a : CORE + ((a - CORE) * (NEW_HALF - CORE)) / (SECTOR / 2 - CORE);
  const rigid = newCenterOf(k) + Math.sign(d) * nd;
  const s = THREE.MathUtils.smoothstep(r, CONE_R0, CONE_R1);
  return rigid + (stretch - rigid) * s;
}

function remapMesh(mesh) {
  const g = mesh.geometry.clone();
  g.deleteAttribute('normal');
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-6) continue;
    const th = THREE.MathUtils.radToDeg(Math.atan2(z, x));
    const nt = THREE.MathUtils.degToRad(remapAngleAt(th, r));
    pos.setXYZ(i, r * Math.cos(nt), pos.getY(i), r * Math.sin(nt));
  }
  const out = toCreasedNormals(g.index ? g : g, Math.PI / 5);
  out.computeBoundingSphere();
  return { geometry: out, material: mesh.material };
}


/** Coordenadas da face da estação: u = radial no plano do centro da estação, v = tangencial. */
function faceCoords(x, z) {
  const { k, d } = sectorOf(THREE.MathUtils.radToDeg(Math.atan2(z, x)));
  const r = Math.hypot(x, z), dr = THREE.MathUtils.degToRad(d);
  return { k, u: r * Math.cos(dr), v: r * Math.sin(dr) };
}

/**
 * Mede a face cônica (todas as faces são iguais) a partir das posições — as normais do derivado VR
 * não são confiáveis:
 *   • plano da placa verde  y = a + b·u  (envelope superior; a placa é fina)
 *   • topo da chapa recortada: sheetTop acima da placa (≈ 2,5 cm)
 *   • contornos dos recortes na chapa → faixa do LOGO e faixa do NÚMERO antigo (separadas por um vão)
 */
function faceLayoutFrom(green, structure) {
  const gp = green.geometry.attributes.position;
  const pts = [];
  let uMin = Infinity, uMax = -Infinity, vMax = 0;
  for (let i = 0; i < gp.count; i++) {
    const { k, u, v } = faceCoords(gp.getX(i), gp.getZ(i));
    if (COLLAPSED.has(k)) continue;
    pts.push([u, gp.getY(i)]);
    uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); vMax = Math.max(vMax, Math.abs(v));
  }
  let keep = pts, a = 0, b = 0;
  for (let it = 0; it < 6; it++) {
    let su = 0, sy = 0, suu = 0, suy = 0;
    for (const [u, y] of keep) { su += u; sy += y; suu += u * u; suy += u * y; }
    const n = keep.length;
    b = (n * suy - su * sy) / (n * suu - su * su);
    a = (sy - b * su) / n;
    keep = pts.filter(([u, y]) => y - (a + b * u) > -0.002);
  }
  // vértices da chapa sobre a placa: contornos dos recortes (logo e número)
  const sp = structure.geometry.attributes.position;
  const us = [];
  let sheetTop = 0;
  for (let i = 0; i < sp.count; i++) {
    const { k, u, v } = faceCoords(sp.getX(i), sp.getZ(i));
    if (COLLAPSED.has(k) || Math.abs(v) > vMax || u < uMin || u > uMax) continue;
    const res = sp.getY(i) - (a + b * u);
    if (res < 0.005 || res > 0.05) continue;
    sheetTop = Math.max(sheetTop, res);
    us.push(u);
  }
  us.sort((p, q) => p - q);
  // separação logo | número = o vão (≥ 3,5 cm) MAIS EXTERNO entre contornos — as fileiras da folha
  // do logo também têm vãos internos, mas os contornos dos algarismos são contínuos até a borda
  let gapFrom = 0, gapTo = 0;
  for (let i = us.length - 1; i > 0; i--) {
    if (us[i] - us[i - 1] >= 0.035) { gapFrom = us[i - 1]; gapTo = us[i]; break; }
  }
  if (!gapTo) throw new Error('Modelo oficial: vão entre logo e número não encontrado na face do carrossel');
  return {
    a, b, sheetTop,
    plate: { uMin, uMax, vMax },
    logoTo: gapFrom,
    split: (gapFrom + gapTo) / 2,
    numberFrom: gapTo,
    numberTo: us[us.length - 1],
  };
}

/** Placas verdes oficiais das 8 estações mantidas (cada uma com o giro rígido até a estação nova). */
function greenPlates(mesh, face) {
  const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = g.attributes.position;
  const buckets = new Map();
  for (let t = 0; t < pos.count; t += 3) {
    let cx = 0, cz = 0;
    for (let v = 0; v < 3; v++) { cx += pos.getX(t + v); cz += pos.getZ(t + v); }
    const { k } = sectorOf(THREE.MathUtils.radToDeg(Math.atan2(cz / 3, cx / 3)));
    if (COLLAPSED.has(k)) continue;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(t);
  }
  const out = [];
  for (const [k, tris] of buckets) {
    const p = new Float32Array(tris.length * 9);
    tris.forEach((t, j) => {
      for (let v = 0; v < 3; v++) p.set([pos.getX(t + v), pos.getY(t + v), pos.getZ(t + v)], (j * 3 + v) * 3);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    geo.setAttribute('normal', faceNormals(p.length, k * SECTOR, face.b));
    geo.computeBoundingSphere();
    // θ_novo − θ_oficial; rotation.y positiva diminui θ → rotation.y = −Δθ
    out.push({ geometry: geo, material: mesh.material, name: `carouselLogo${k}`, rotationY: -THREE.MathUtils.degToRad(newCenterOf(k) - k * SECTOR) });
  }
  return out;
}

/**
 * Tampas metálicas sobre os recortes dos números antigos — uma por estação NOVA (8), rentes à chapa
 * (+PATCH_LIFT), cobrindo a placa abaixo do vão logo|número. Uma única geometria.
 */
function numberPatches(face) {
  const { a, b, sheetTop, plate } = face;
  const u0 = face.split, u1 = plate.uMax + 0.01, hv = plate.vMax + 0.005;
  const nLen = Math.hypot(1, b);
  const lift = (u) => [u + (-b / nLen) * PATCH_LIFT, a + sheetTop + b * u + PATCH_LIFT / nLen];
  const p = [], nor = [];
  for (let s = 0; s < 8; s++) {
    const c = THREE.MathUtils.degToRad(s * 45); // centros das estações novas: 0°, 45°, …
    const cs = Math.cos(c), sn = Math.sin(c);
    const P = (u, v) => { const [uu, y] = lift(u); return [uu * cs - v * sn, y, uu * sn + v * cs]; };
    const q = [P(u0, -hv), P(u1, -hv), P(u1, hv), P(u0, hv)];
    for (const i of [0, 2, 1, 0, 3, 2]) p.push(...q[i]); // face voltada para fora/cima
    const n = new THREE.Vector3(-b * cs, 1, -b * sn).normalize();
    for (let i = 0; i < 6; i++) nor.push(n.x, n.y, n.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.computeBoundingSphere();
  return geo;
}

/** Normal da face cônica da estação no ângulo θ (graus) — sombreamento igual ao da chapa em volta. */
function faceNormals(count, thetaDeg, b) {
  const th = THREE.MathUtils.degToRad(thetaDeg);
  const n = new THREE.Vector3(-b * Math.cos(th), 1, -b * Math.sin(th)).normalize();
  const arr = new Float32Array(count);
  for (let i = 0; i < count; i += 3) arr.set([n.x, n.y, n.z], i);
  return new THREE.BufferAttribute(arr, 3);
}

/** UV por projeção em caixa (o modelo oficial não traz UV) — permite textura de madeira. */
function addBoxUV(g) {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.attributes.position;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const nor = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (ay >= ax && ay >= az) { uv[i * 2] = x * 0.8; uv[i * 2 + 1] = z * 4; }
    else if (ax >= az) { uv[i * 2] = z * 0.8; uv[i * 2 + 1] = y * 4; }
    else { uv[i * 2] = x * 0.8; uv[i * 2 + 1] = y * 4; }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

export const officialAsset = new OfficialPalletizerAsset();
