import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { rand } from '../materials/textures.js';
import { getSkuAssets } from '../products/Box.js';
import { computePattern } from './PalletPattern.js';
import { productBank } from '../systems/ProductBank.js';

/**
 * Palete PBR 1,20 × 1,00 × 0,144 m (madeira), uma malha fundida por palete.
 * Eixo local X = comprimento (1,2 m), Z = largura (1,0 m), Y = altura (base em y=0).
 *
 * A carga é desenhada pelo ProductBank (instâncias por SKU).
 */
const PC = industrialConfig.pallet;
let geoVariants = null;

function board(list, w, h, d, x, y, z, jitter = 0.004) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.rotateY((rand() - 0.5) * 0.01);
  g.translate(x + (rand() - 0.5) * jitter, y + h / 2, z + (rand() - 0.5) * jitter);
  // UV proporcional ao comprimento para veios coerentes
  const uv = g.attributes.uv;
  const u0 = rand(), v0 = rand();
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * Math.max(w, d) * 0.9, v0 + uv.getY(i) * 0.25);
  list.push(g.toNonIndexed());
}

function buildPalletGeometry() {
  const L = PC.length, W = PC.width;
  const parts = [];
  const tB = 0.022, hBlk = 0.078;
  // tábuas inferiores (ao longo de X)
  [-W / 2 + 0.05, 0, W / 2 - 0.05].forEach((z) => board(parts, L, tB, 0.1, 0, 0, z));
  // 9 blocos
  [-L / 2 + 0.05, 0, L / 2 - 0.05].forEach((x) => [-W / 2 + 0.05, 0, W / 2 - 0.05].forEach((z) => board(parts, 0.1, hBlk, 0.1, x, tB, z, 0.006)));
  // travessas (ao longo de Z)
  [-L / 2 + 0.05, 0, L / 2 - 0.05].forEach((x) => board(parts, 0.1, tB, W, x, tB + hBlk, 0));
  // tábuas superiores (ao longo de X) — 7 tábuas, bordas mais largas
  const n = 7;
  for (let i = 0; i < n; i++) {
    const edge = i === 0 || i === n - 1;
    const wB = edge ? 0.14 : 0.1;
    const z = -W / 2 + wB / 2 + (i * (W - wB)) / (n - 1) * 1.0;
    board(parts, L, tB, wB, 0, tB * 2 + hBlk, THREE.MathUtils.clamp(z, -W / 2 + wB / 2, W / 2 - wB / 2));
  }
  const g = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  g.computeBoundingSphere();
  return g;
}

function getVariants() {
  if (!geoVariants) geoVariants = [buildPalletGeometry()];
  return geoVariants;
}

let serial = 0;
const TINT_NEW = new THREE.Color(1, 1, 1);
const TINT_OLD = new THREE.Color(0.82, 0.78, 0.72);

export const PalletState = Object.freeze({ EMPTY: 'EMPTY', LOADING: 'LOADING', FULL: 'FULL' });

/**
 * Palete = âncora (Object3D) + estado de carga. O DESENHO é feito pelo ProductBank
 * (madeira instanciada + caixas instanciadas por SKU) — custo fixo de poucas draw calls.
 */
/** Paletes existentes (as correntes dos transportadores andam com os que estão em cima). */
export const livePallets = new Set();

export class Pallet {
  constructor({ sku = null } = {}) {
    serial += 1;
    this.id = `PL-${String(serial).padStart(4, '0')}`;
    this.group = new THREE.Group();
    this.group.name = this.id;
    this.group.userData.dynamic = true;
    livePallets.add(this);
    productBank.setPalletAssets(getVariants()[0], materials.get('wood'));
    this.tint = rand() > 0.6 ? TINT_OLD : TINT_NEW;
    this.height = PC.height;
    this.loadCount = 0;
    this.slotMatrices = [];
    this.sku = null;
    if (sku) this.assignSku(sku);
    productBank.addPallet(this);
  }

  /** Define o produto que será paletizado (mosaico e matrizes dos slots). */
  assignSku(sku, pattern = null) {
    this.sku = sku;
    const { def, geometry, material } = getSkuAssets(sku);
    productBank.skuMesh(sku, geometry, material);
    this.pattern = pattern ?? computePattern(PC.length, PC.width, def.size, industrialConfig.products.layersPerPallet);
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    this.slotMatrices = this.pattern.slots.map((s) => new THREE.Matrix4().compose(new THREE.Vector3(s.x, this.height + s.y, s.z), q.setFromAxisAngle(up, s.yaw), one));
    this.slotSkus=this.pattern.slots.map(()=>sku);
    this.loadCount = 0;
  }

  get capacity() {
    return this.pattern ? this.pattern.slots.length : 0;
  }
  get isFull() {
    return this.capacity > 0 && this.loadCount >= this.capacity;
  }
  get state() {
    if (!this.loadCount) return PalletState.EMPTY;
    return this.isFull ? PalletState.FULL : PalletState.LOADING;
  }

  /** Transformação local (no palete) do próximo slot. */
  slotLocal(i = this.loadCount) {
    const s = this.pattern.slots[i];
    return { position: new THREE.Vector3(s.x, this.height + s.y, s.z), yaw: s.yaw };
  }

  /** Caixa entregue pelo robô passa a fazer parte da carga (instância). */
  addBox() {
    if (!this.pattern || this.isFull) return false;
    this.loadCount += 1;
    return true;
  }

  /** Camada inteira entregue pela garra de camada. */
  addLayer(n = this.pattern?.perLayer ?? 0) {
    for (let i = 0; i < n; i++) this.addBox();
  }

  /** Hand off the actual delivered poses to the instancing bank without snapping to preset slots. */
  acceptLayer(boxes) {
    if(this.capacity-this.loadCount<boxes.length)throw new Error(`${this.id}: no room for delivered layer`);
    this.group.updateWorldMatrix(true,false);
    for(const b of boxes){
      // Commit the same rigid slot used by table/gripper: remove numerical IK seating drift.
      // Mixed SKU dimensions are validated by the host before accepting a layer.
      const s=this.pattern.slots[this.loadCount];
      this.slotMatrices[this.loadCount]=new THREE.Matrix4().compose(new THREE.Vector3(s.x,this.height+s.y,s.z),new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),s.yaw),new THREE.Vector3(1,1,1));
      this.slotSkus[this.loadCount]=b.frozen?b.sku+'#frozen':b.sku;   // caixa congelada no túnel continua com geada no palete
      this.addBox();
    }
    for(const b of boxes)b.dispose();
  }

  /** Preenche instantaneamente (estado inicial da demonstração). */
  fill(n) {
    while (this.loadCount < Math.min(n, this.capacity)) this.addBox();
  }

  clearLoad() {
    this.loadCount = 0;
  }

  /** Remove o palete da cena (retirada pela empilhadeira). */
  dispose() {
    livePallets.delete(this);
    this.group.removeFromParent();
    productBank.removePallet(this);
  }
}
