import * as THREE from 'three';

/**
 * Banco instanciado de produtos — TODOS os paletes e TODAS as caixas da cena:
 *   • 1 InstancedMesh para a madeira dos paletes (tom por instância: novo / usado)
 *   • 1 InstancedMesh por SKU para as caixas (soltas na esteira, na garra e paletizadas)
 *
 * Paletes e caixas continuam sendo Object3D comuns (âncoras) que o resto do código move,
 * reparenta e anima normalmente. A cada quadro o banco copia as matrizes de mundo.
 */
const MAX_PALLETS = 2048;
const MAX_BOXES_PER_SKU = 600;
const _m = new THREE.Matrix4();

/** Envia à GPU apenas a faixa usada do buffer de instâncias. */
function upload(attr, count) {
  attr.clearUpdateRanges();
  if (count > 0) attr.addUpdateRange(0, count);
  attr.needsUpdate = true;
}

class ProductBankImpl {
  constructor() {
    this.pallets = new Set();
    this.boxes = new Set();
    this.skuMeshes = new Map();
    this.palletMesh = null;
    this.scene = null;
  }

  /** Chamado uma vez no bootstrap (precisa da cena). */
  init(scene) {
    this.scene = scene;
  }

  setPalletAssets(geometry, material) {
    if (this.palletMesh) return;
    this.palletMesh = new THREE.InstancedMesh(geometry, material, MAX_PALLETS);
    this.palletMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PALLETS * 3), 3);
    this.prepare(this.palletMesh, 'pallets');
  }

  skuMesh(sku, geometry, material) {
    if (!this.skuMeshes.has(sku)) {
      const im = new THREE.InstancedMesh(geometry, material, MAX_BOXES_PER_SKU);
      this.prepare(im, `boxes:${sku}`);
      this.skuMeshes.set(sku, im);
    }
    return this.skuMeshes.get(sku);
  }

  prepare(im, name) {
    im.name = name;
    im.count = 0;
    im.frustumCulled = false;
    im.castShadow = true;
    im.receiveShadow = true;
    im.userData.noBake = true;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(im);
  }

  addPallet(p) { this.pallets.add(p); }
  removePallet(p) { this.pallets.delete(p); }
  addBox(b) { this.boxes.add(b); }
  removeBox(b) { this.boxes.delete(b); }

  /** Só desenha o que está na cena do banco: paletes e caixas de outra cena (ex.: tela inicial) ou já removidos ficam de fora. */
  live(o) {
    if (!o.parent) return false;
    let top = o;
    while (top.parent) top = top.parent;
    return !this.scene || top === this.scene || top === this.sceneTop();
  }
  sceneTop() {
    let top = this.scene;
    while (top?.parent) top = top.parent;
    return top;
  }

  /** Chamar após scene.updateMatrixWorld() e antes de renderizar. */
  update() {
    // contadores reutilizados (sem alocação por quadro — evita pausas de coleta de lixo no VR)
    for (const im of this.skuMeshes.values()) im.userData.n = 0;
    for (const b of this.boxes) if (this.live(b.mesh)) this.push(b.frozen ? b.sku + FROZEN : b.sku, b.mesh.matrixWorld);

    let w = 0;
    for (const p of this.pallets) {
      if (!this.live(p.group) || w >= MAX_PALLETS) continue;
      const mw = p.group.matrixWorld;
      this.palletMesh.setMatrixAt(w, mw);
      this.palletMesh.setColorAt(w, p.tint);
      w++;
      for (let i = 0; i < p.loadCount; i++) this.push(p.slotSkus?.[i]??p.sku, _m.multiplyMatrices(mw, p.slotMatrices[i]));
    }
    if (this.palletMesh) {
      this.palletMesh.count = w;
      upload(this.palletMesh.instanceMatrix, w * 16);
      upload(this.palletMesh.instanceColor, w * 3);
    }
    for (const im of this.skuMeshes.values()) {
      im.count = im.userData.n;
      upload(im.instanceMatrix, im.userData.n * 16);
    }
  }

  /** Variante congelada do SKU (saída do túnel): mesma geometria, papelão esbranquiçado com geada e impressão apagada,
   * como a caixa congelada do Prima Foods (Miudos3D). Criada na primeira vez que aparece. */
  frozenMesh(key) {
    const base = this.skuMeshes.get(key.slice(0, -FROZEN.length));
    if (!base) return null;
    const material = base.material.clone();
    material.name = `${base.material.name}:frozen`;
    material.map = frostedMap(base.material.map);
    material.color = new THREE.Color(0xe4eef8);
    material.roughness = 0.55;
    material.emissive = new THREE.Color(0x1a2633);
    material.emissiveIntensity = 0.35;
    return this.skuMesh(key, base.geometry, material);
  }

  push(sku, matrix) {
    const im = this.skuMeshes.get(sku) ?? (sku.endsWith(FROZEN) ? this.frozenMesh(sku) : null);
    if (!im) return;
    const n = im.userData.n;
    if (n >= MAX_BOXES_PER_SKU) return;
    im.setMatrixAt(n, matrix);
    im.userData.n = n + 1;
  }
}

const FROZEN = '#frozen';

/** Textura do papelão com geada por cima: impressão esmaecida, véu branco, cristais e quinas mais brancas por face. */
function frostedMap(map) {
  const src = map?.image;
  if (!src || typeof document === 'undefined') return map ?? null;
  const W = src.width, H = src.height, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.drawImage(src, 0, 0);
  g.fillStyle = 'rgba(236,244,252,0.42)'; g.fillRect(0, 0, W, H);   // véu de gelo: tinta e papelão desbotam
  const tw = 256 * W / 512, th = 128 * H / 512;                      // grade de faces (BOX_FACE_ATLAS 2 × 3)
  for (let fy = 0; fy < H; fy += th) for (let fx = 0; fx < W; fx += tw) {
    for (const [x0, y0, x1, y1] of [[fx, fy, fx, fy + th * 0.22], [fx, fy + th, fx, fy + th * 0.78], [fx, fy, fx + tw * 0.12, fy], [fx + tw, fy, fx + tw * 0.88, fy]]) {
      const gr = g.createLinearGradient(x0, y0, x1, y1);
      gr.addColorStop(0, 'rgba(255,255,255,0.75)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(fx, fy, tw, th);
    }
  }
  for (let i = 0; i < W * H * 0.03; i++) {   // cristais de geada
    g.fillStyle = `rgba(255,255,255,${0.25 + Math.random() * 0.5})`;
    const s = Math.random() < 0.85 ? 1 : 2; g.fillRect(Math.random() * W, Math.random() * H, s, s);
  }
  for (let i = 0; i < 160; i++) {
    g.strokeStyle = `rgba(235,245,255,${0.25 + Math.random() * 0.35})`; g.lineWidth = 0.8;
    const x = Math.random() * W, y = Math.random() * H, r = 2 + Math.random() * 5;
    g.beginPath(); for (let k = 0; k < 3; k++) { const a = k * Math.PI / 3; g.moveTo(x - Math.cos(a) * r, y - Math.sin(a) * r); g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = map.colorSpace; t.anisotropy = map.anisotropy; t.wrapS = map.wrapS; t.wrapT = map.wrapT; t.flipY = map.flipY;
  return t;
}

export const productBank = new ProductBankImpl();
