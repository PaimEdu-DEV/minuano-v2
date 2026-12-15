import * as THREE from 'three';
import { layout } from '../config/layout.js';
import { materials } from '../materials/MaterialLibrary.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { box, boxOn, beam, cyl, plane, V } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { wallLogo3D } from './WallLogo3D.js';

/**
 * Galpão industrial: paredes, pilares metálicos, treliças de cobertura, calhas elétricas,
 * tubulação de ar comprimido, luminárias (instanciadas) e sinalização de parede.
 */
export class Building {
  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'Building';
    const b = layout.building;
    this.b = b;
    this.buildWalls();
    this.buildColumnsAndRoof();
    this.buildUtilities();
    this.buildSignage();
    mergeStatic(this.root, { name: 'building' });
    this.buildLamps(); // instanciadas, adicionadas após a fusão
  }

  buildWalls() {
    const { minX, maxX, minZ, maxZ, height: H } = this.b;
    const W = maxX - minX, D = maxZ - minZ, t = 0.2;
    const r = this.root;
    // ponta ESQUERDA (por onde o galpão cresce): fora da fusão estática — some durante a prévia da planta
    this.leftEnd = new THREE.Group();
    this.leftEnd.name = 'BuildingLeftEnd';
    this.leftEnd.userData.noBake = true;
    this.leftEnd.userData.dynamic = true;   // fora da fusão estática do galpão (pode ser escondida)
    r.add(this.leftEnd);
    const wall = (len, x, z, ry, p = r) => {
      // alvenaria inferior (1,2 m) + parede pintada + fechamento metálico superior
      box(p, len, 1.2, t, 'wallBase', x, 0.6, z, { ry, cast: false });
      box(p, len, 3.3, t, 'wallPaint', x, 1.2 + 1.65, z, { ry, cast: false });
      box(p, len, H - 4.5, t * 0.5, 'cladding', x, 4.5 + (H - 4.5) / 2, z, { ry, cast: false });
    };
    wall(W, (minX + maxX) / 2, minZ - t / 2, 0);
    const zc = (minZ + maxZ) / 2;
    wall(D, minX - t / 2, zc, Math.PI / 2, this.leftEnd);
    wall(D, maxX + t / 2, zc, Math.PI / 2);
    // parede frontal com portão seccional fechado em X = 0 (o galpão cresce para a esquerda com a planta)
    const gate = 5.0;
    const zf = maxZ + t / 2;
    [[minX, -gate / 2], [gate / 2, maxX]].forEach(([a, b]) => {
      const side = b - a, cx = (a + b) / 2;
      box(r, side, 1.2, t, 'wallBase', cx, 0.6, zf, { cast: false });
      box(r, side, 3.3, t, 'wallPaint', cx, 2.85, zf, { cast: false });
      box(r, side, H - 4.5, t * 0.5, 'cladding', cx, 4.5 + (H - 4.5) / 2, zf, { cast: false });
    });
    box(r, gate, H - 4.8, t * 0.5, 'cladding', 0, 4.8 + (H - 4.8) / 2, zf, { cast: false });
    // portão seccional (painéis horizontais)
    for (let i = 0; i < 8; i++) {
      box(r, gate - 0.1, 0.56, 0.06, i % 2 ? 'steelPainted' : 'galvanized', 0, 0.3 + i * 0.6, maxZ - 0.02, { cast: false });
    }
    box(r, 0.15, 4.8, 0.25, 'safetyYellow', -gate / 2 - 0.08, 2.4, maxZ - 0.05, { cast: false });
    box(r, 0.15, 4.8, 0.25, 'safetyYellow', gate / 2 + 0.08, 2.4, maxZ - 0.05, { cast: false });
    // porta de pedestres
    box(r, 1.0, 2.1, 0.06, 'steelDark', 4.2, 1.05, maxZ - 0.02, { cast: false });
    box(r, 0.12, 0.03, 0.05, 'aluminium', 3.85, 1.05, maxZ - 0.06, { cast: false });
    // rodapé de proteção (guard-rail) junto às paredes laterais
    [minX + 0.15, maxX - 0.15].forEach((x) => box(x < 0 ? this.leftEnd : r, 0.1, 0.12, D - 0.4, 'safetyYellow', x, 0.25, zc, { cast: false }));
  }

  /**
   * Ponto de fixação no telhado para um tirante vertical em (x, z), ou null se o tirante
   * atravessaria um perfil de LED (os perfis ficam rentes às terças).
   */
  hangPoint(x, z) {
    const hit = this.lampSegments?.some((l) => x > l.x0 - 0.05 && x < l.x1 + 0.05 && Math.abs(l.z - z) < 0.1);
    return hit ? null : this.roofY(z) + 0.06;
  }

  /** Cumeeira (Y) do telhado na posição z — o telhado tem duas águas ao longo da LARGURA (15 m). */
  roofY(z) {
    const { minZ, maxZ, height: H } = this.b, zc = (minZ + maxZ) / 2, hd = (maxZ - minZ) / 2;
    return H + (1 - Math.abs(z - zc) / hd) * (this.ridge - H);
  }

  /**
   * Pilares nas duas paredes longas a cada 7,5 m (eixos de tesoura), tesouras vencendo o vão de 15 m
   * (cumeeira ao longo do comprimento, Z = 0), terças longitudinais, telhas e oitões laterais.
   */
  buildColumnsAndRoof() {
    const { minX, maxX, minZ, maxZ, height: H, columnSpacing } = this.b;
    const r = this.root, zc = (minZ + maxZ) / 2, hd = (maxZ - minZ) / 2;   // cumeeira no meio da profundidade
    this.ridge = H + 1.0;
    const xs = [];
    for (let x = minX; x <= maxX + 1e-3; x += columnSpacing) xs.push(x);
    this.trussXs = xs;

    const column = (x, z) => {
      // perfil I (alma + mesas)
      box(r, 0.012, H, 0.3, 'structure', x, H / 2, z);
      box(r, 0.3, H, 0.012, 'structure', x, H / 2, z - 0.15);
      box(r, 0.3, H, 0.012, 'structure', x, H / 2, z + 0.15);
      // protetor de coluna amarelo/preto
      box(r, 0.42, 1.0, 0.42, 'hazard', x, 0.5, z, { cast: false });
      box(r, 0.5, 0.02, 0.5, 'steelDark', x, 0.01, z, { cast: false });
    };
    const y0 = H - 0.6;
    xs.forEach((x) => {
      const xc = THREE.MathUtils.clamp(x, minX + 0.2, maxX - 0.2);
      column(xc, minZ + 0.2);
      column(xc, maxZ - 0.2);
      // tesoura: banzo inferior, banzos superiores inclinados, montantes e diagonais
      beam(r, V(xc, y0, minZ), V(xc, y0, maxZ), 0.12, 0.12, 'structure', { cast: false });
      beam(r, V(xc, H, minZ), V(xc, this.ridge, zc), 0.14, 0.14, 'structure', { cast: false });
      beam(r, V(xc, this.ridge, zc), V(xc, H, maxZ), 0.14, 0.14, 'structure', { cast: false });
      const n = 8;
      for (let i = 0; i <= n; i++) {
        const z = minZ + ((maxZ - minZ) * i) / n;
        beam(r, V(xc, y0, z), V(xc, this.roofY(z), z), 0.06, 0.06, 'structure', { cast: false });
        if (i < n) {
          const z2 = minZ + ((maxZ - minZ) * (i + 1)) / n;
          beam(r, V(xc, y0, z), V(xc, this.roofY(z2), z2), 0.05, 0.05, 'structure', { cast: false });
        }
      }
    });
    // terças longitudinais (apoiadas sobre os banzos superiores) — também sustentam as luminárias
    this.purlinZs = [];
    for (let i = 0; i <= 8; i++) {
      const z = minZ + ((maxZ - minZ) * i) / 8;
      this.purlinZs.push(z);
      beam(r, V(minX, this.roofY(z) + 0.1, z), V(maxX, this.roofY(z) + 0.1, z), 0.16, 0.08, 'structure', { cast: false });
    }
    // telhado (faces internas)
    const len = Math.hypot(hd, this.ridge - H);
    const ang = Math.atan2(this.ridge - H, hd);
    [-1, 1].forEach((s) => {
      const m = box(r, maxX - minX, 0.04, len, 'cladding', (minX + maxX) / 2, (H + this.ridge) / 2 + 0.22, zc + (s * hd) / 2, { cast: false, receive: false });
      m.rotation.x = s * ang;
    });
    // oitões (triângulos) nas paredes laterais
    const tri = new THREE.Shape([new THREE.Vector2(minZ, H), new THREE.Vector2(maxZ, H), new THREE.Vector2(zc, this.ridge + 0.3)]);
    const tg = new THREE.ShapeGeometry(tri);
    [minX - 0.05, maxX + 0.05].forEach((x) => {
      const m = new THREE.Mesh(tg, materials.get('cladding'));
      m.position.x = x;
      m.rotation.y = -Math.PI / 2;
      m.material.side = THREE.DoubleSide;
      (x < 0 ? this.leftEnd : r).add(m);
    });
  }

  buildUtilities() {
    const { minX, maxX, minZ } = this.b;
    const r = this.root;
    // eletrocalha perimetral (parede do fundo)
    // (os ramais aéreos até os quadros QE-01/QE-02 — com tirantes e descida vertical — foram removidos:
    //  cruzavam o mezanino a 4,2 m, na altura do rosto de quem caminha no mezanino, e passavam sobre os painéis)
    const trayY = this.b.trayY ?? 4.2;   // acima do andar mais alto do buffer (plant.js)
    beam(r, V(minX + 0.6, trayY, minZ + 0.5), V(maxX - 0.6, trayY, minZ + 0.5), 0.4, 0.08, 'galvanized', { cast: false });
    // linha de ar comprimido (tubo azul) ao longo da parede do fundo
    const airY = this.b.airY ?? 4.6;   // acima da linha de caixas que atravessa a parede do fundo (3,3–3,65 m)
    beam(r, V(minX + 0.4, airY, minZ + 0.25), V(maxX - 0.4, airY, minZ + 0.25), 0.04, 0.04, 'plasticBlue', { cast: false });
    for (let x = minX + 1; x < maxX; x += 3) {
      box(r, 0.06, 0.12, 0.08, 'galvanized', x, airY, minZ + 0.2, { cast: false });
    }
    // unidade de tratamento de ar (FRL) junto às descidas
    [-1, 1].forEach((s) => {
      const x = s * 6.0;
      beam(r, V(x, airY, minZ + 0.25), V(x, 1.4, minZ + 0.25), 0.03, 0.03, 'plasticBlue', { cast: false });
      cyl(r, 0.05, 0.22, 'plasticGray', x, 1.3, minZ + 0.3);
    });
  }

  /** Sem placas de texto: só o LOGOTIPO TEKNIKE em 3D na parede do fundo, no vão central entre pilares. */
  buildSignage() {
    const { minZ, minX, maxX } = this.b;
    const xs = this.trussXs, mid = (minX + maxX) / 2;
    const i = Math.max(0, xs.findIndex((x, k) => x <= mid && (xs[k + 1] ?? Infinity) > mid));
    const a = xs[i], b = xs[i + 1] ?? a + 8;
    const img = labelAtlas.images?.get('logoFull');
    if (img) wallLogo3D(this.root, img, { x: (a + b) / 2, y: 6.0, z: minZ, width: Math.min(7.0, b - a - 1.0) });
  }

  /**
   * Iluminação LED moderna: PERFIS LINEARES CONTÍNUOS de alumínio (5 cm) fixados direto sob as terças
   * — sem pendentes nem tirantes no campo de visão (o logo do fundo fica livre) e difusor de brilho
   * suave. Um perfil por vão entre tesouras, em cada terça intermediária das duas águas.
   */
  buildLamps() {
    const rows = this.purlinZs.filter((_, i) => i % 2 === 1);   // terças intermediárias de cada água
    const seg = [];
    for (let i = 0; i < this.trussXs.length - 1; i++) {
      const xa = this.trussXs[i] + 0.35, xb = this.trussXs[i + 1] - 0.35;
      for (const z of rows) seg.push({ x0: xa, x1: xb, z, y: this.roofY(z) + 0.1 - 0.04 - 0.03 });   // rente à face inferior da terça
    }
    const housing = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.05, 0.1), materials.get('aluminium'), seg.length);
    const diffuser = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.006, 0.07), materials.get('lampEmissive'), seg.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    seg.forEach((s, i) => {
      const len = s.x1 - s.x0, x = (s.x0 + s.x1) / 2;
      housing.setMatrixAt(i, m.compose(p.set(x, s.y, s.z), q, sc.set(len, 1, 1)));
      diffuser.setMatrixAt(i, m.compose(p.set(x, s.y - 0.027, s.z), q, sc.set(len - 0.04, 1, 1)));
    });
    [housing, diffuser].forEach((im) => {
      im.castShadow = false;
      im.receiveShadow = false;
      im.computeBoundingSphere();
      this.root.add(im);
    });
    this.lampSegments = seg;
    const y = Math.min(...seg.map((s) => s.y));
    this.lampY = y;
  }
}
