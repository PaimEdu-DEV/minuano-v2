import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CarouselPalletizer } from './CarouselPalletizer.js';
import { cellLayout } from '../config/cellLayout.js';

/**
 * Carrossel com a GEOMETRIA DO MODELO OFICIAL Teknike (adaptado de 12 para 8 estações).
 * Reaproveita toda a lógica de CarouselPalletizer (8 posições C0x-P01…P08, giro de 45°,
 * estados, sensores, tags, interação) — apenas troca a parte visual.
 *
 * def.official = instância criada por OfficialPalletizerAsset.createInstance()
 * def.officialAsset = o próprio asset (posição dos decalques numéricos)
 */
export const OFFICIAL_GEOMETRY = {
  platformRadius: 3.38,   // raio externo do anel oficial
  platformHeight: 0.62,   // topo da estrutura na altura do anel
  positionRadius: 2.65,   // raio do centro dos paletes no modelo oficial
  rollerTopHeight: 0.66,  // base do palete (topo dos roletes) acima do piso
};

export class OfficialCarousel extends CarouselPalletizer {
  constructor(opts) {
    opts.def.geometry = { ...OFFICIAL_GEOMETRY, ...(opts.def.geometry ?? {}) };
    super(opts);
  }

  /** Parte fixa: coluna central, base do robô e estações oficiais de entrada/saída de paletes. */
  buildCentralFrame() {
    const inst = this.def.official;
    this.centralFrame.add(inst.staticRoot);
    // estações oficiais (carga em 45°, descarga em 90° após o remapeamento) → ângulos desta célula
    const place = (g, angleDeg) => {
      const from = g.userData.officialAngle;
      g.rotation.y += THREE.MathUtils.degToRad(from - angleDeg);
    };
    place(inst.stations.load, this.def.infeedStationAngle);
    place(inst.stations.remove, this.def.outfeedStationAngle);
    const radial = this.def.radialScale ?? 1;
    for (const station of Object.values(inst.stations)) station.scale.set(radial, 1, radial);
  }

  /** Parte rotativa: estrutura oficial remapeada + logos oficiais + números 1–8. */
  buildPlatform() {
    const inst = this.def.official;
    this.rotatingPlatform.add(inst.rotating);
    this.addNumberDecals();
    const radial = this.def.radialScale ?? 1;
    // Scale only the annulus/decals, never the robot or its kinematic chain.
    if (this.def.radialWarp) this.warpPlatform(this.def.radialWarp);
    else for (const part of this.rotatingPlatform.children) part.scale.set(radial, 1, radial);
  }

  /**
   * Redução radial em DUAS zonas (carrossel do DWG menor que o modelo oficial): o miolo cônico encolhe
   * mais (kc) e a faixa dos paletes quase nada (kr) — o diâmetro externo fica o do DWG e o palete cabe na
   * faixa plana sem invadir o cone. w = { rc (raio oficial do fim do cone), kc, kr }.
   */
  warpPlatform({ rc, kc, kr }) {
    const f = (r) => (r <= rc ? r * kc : rc * kc + (r - rc) * kr);
    this.rotatingPlatform.updateMatrixWorld(true);
    const inv = this.rotatingPlatform.matrixWorld.clone().invert(), M = new THREE.Matrix4(), v = new THREE.Vector3();
    const meshes = [];
    this.rotatingPlatform.traverse((o) => { if (o.isMesh) meshes.push(o); });
    for (const m of meshes) {
      M.multiplyMatrices(inv, m.matrixWorld);
      if (m.isInstancedMesh) {
        const im = new THREE.Matrix4();
        for (let i = 0; i < m.count; i++) {
          m.getMatrixAt(i, im); im.premultiply(M); v.setFromMatrixPosition(im);
          const r = Math.hypot(v.x, v.z); if (r > 1e-6) { const k = f(r) / r; im.elements[12] = v.x * k; im.elements[14] = v.z * k; }
          m.setMatrixAt(i, im);
        }
        m.instanceMatrix.needsUpdate = true;
      } else {
        const g = m.geometry.clone().applyMatrix4(M), pos = g.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), z = pos.getZ(i), r = Math.hypot(x, z);
          if (r > 1e-6) { const k = f(r) / r; pos.setX(i, x * k); pos.setZ(i, z * k); }
        }
        pos.needsUpdate = true; g.computeBoundingSphere(); g.computeBoundingBox();
        m.geometry = g;
      }
      m.removeFromParent(); this.rotatingPlatform.add(m);
      m.position.set(0, 0, 0); m.quaternion.identity(); m.scale.set(1, 1, 1);
    }
  }

  /**
   * Números 1–8 APLICADOS na chapa da face cônica, no lugar exato do número oficial antigo (cujo recorte
   * o asset já tampou com metal): rente à chapa (+3 mm, sem z-fighting), mesma inclinação,
   * leitura para quem está fora do carrossel e mesma cor/acabamento do logo oficial.
   * As 8 placas formam UMA malha (1 draw call por carrossel) presa à parte rotativa.
   */
  addNumberDecals() {
    if (this.positionCount !== 8 || typeof document === 'undefined') return;
    const asset = this.def.officialAsset;
    const pl = asset.numberPlacement;
    const y = pl.y + cellLayout.officialModel.floorOffset; // pl.y: topo da chapa (já inclui a altura do nó oficial)
    const n = new THREE.Vector3(-pl.slope, 1, 0).normalize();        // normal da face (para fora/cima)
    const up = new THREE.Vector3(-1, -pl.slope, 0).normalize();       // subida ao longo da face (rumo ao centro)
    const right = new THREE.Vector3().crossVectors(up, n);            // eixo X do texto (leitura de fora)
    const size = (pl.digitHeight ?? 0.18) / DIGIT_FILL;                 // altura do dígito = altura do antigo
    const lift = 2 * (pl.surfaceOffset ?? 0.0015);                    // 1,5 mm acima da tampa do número antigo
    const basis = new THREE.Matrix4().makeBasis(right, up, n).setPosition(pl.radius + n.x * lift, y + n.y * lift, 0);
    const parts = [];
    for (let i = 0; i < 8; i++) {
      // posição i é a estação no ângulo  robot − dir·i·45°  (mesma convenção de CarouselPalletizer)
      const ang = this.stations.robot - this.direction * i * (Math.PI / 4);
      const g = new THREE.PlaneGeometry(size, size);
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / 8);
      g.applyMatrix4(basis);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(-ang));
      parts.push(g);
    }
    const geo = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    const logo = asset.logoMeshes[0].material;
    const mat = new THREE.MeshStandardMaterial({
      name: 'carouselNumbers', map: numbersTexture(), alphaTest: 0.5, color: logo.color,
      roughness: logo.roughness, metalness: logo.metalness, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `${this.id}:numeros`;
    mesh.receiveShadow = true;
    this.rotatingPlatform.add(mesh);
  }
}

const DIGIT_FILL = 0.62; // altura do algarismo / altura da célula do atlas

/** Atlas 8×1 com os algarismos 1–8 em branco (a cor vem do material — mesma do logo oficial). */
function numbersTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 1024, 128);
  g.fillStyle = '#ffffff';
  g.font = `bold ${Math.round(128 * DIGIT_FILL / 0.72)}px Arial, Helvetica, sans-serif`; // algarismos alinhados; altura ≈ 0,72 em
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  for (let i = 0; i < 8; i++) g.fillText(String(i + 1), i * 128 + 64, 64 + (128 * DIGIT_FILL) / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
