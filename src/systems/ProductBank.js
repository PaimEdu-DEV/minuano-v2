import * as THREE from 'three';

/**
 * Banco instanciado de produtos — TODOS os paletes e TODAS as caixas da cena:
 *   • 1 InstancedMesh para a madeira dos paletes (tom por instância: novo / usado)
 *   • 1 InstancedMesh por SKU para as caixas (soltas na esteira, na garra e paletizadas)
 *
 * Paletes e caixas continuam sendo Object3D comuns (âncoras) que o resto do código move,
 * reparenta e anima normalmente. A cada quadro o banco copia as matrizes de mundo.
 */
const MAX_PALLETS = 96;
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

  /** Chamar após scene.updateMatrixWorld() e antes de renderizar. */
  update() {
    // contadores reutilizados (sem alocação por quadro — evita pausas de coleta de lixo no VR)
    for (const im of this.skuMeshes.values()) im.userData.n = 0;
    for (const b of this.boxes) if (b.mesh.parent) this.push(b.sku, b.mesh.matrixWorld);

    let w = 0;
    for (const p of this.pallets) {
      if (!p.group.parent || w >= MAX_PALLETS) continue;
      const mw = p.group.matrixWorld;
      this.palletMesh.setMatrixAt(w, mw);
      this.palletMesh.setColorAt(w, p.tint);
      w++;
      for (let i = 0; i < p.loadCount; i++) this.push(p.sku, _m.multiplyMatrices(mw, p.slotMatrices[i]));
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

  push(sku, matrix) {
    const im = this.skuMeshes.get(sku);
    const n = im.userData.n;
    if (n >= MAX_BOXES_PER_SKU) return;
    im.setMatrixAt(n, matrix);
    im.userData.n = n + 1;
  }
}

export const productBank = new ProductBankImpl();
