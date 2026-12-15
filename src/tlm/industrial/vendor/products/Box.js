import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { labelledCardboardTexture, BOX_FACE_ATLAS } from '../materials/textures.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { productBank } from '../systems/ProductBank.js';
import { boxTraffic } from '../conveyors/BoxTraffic.js';
import { filmMaterial } from '../pallets/StretchFilm.js';

/**
 * Caixa / produto.
 *   id, sku, size [comprimento, largura, altura], weight, position, rotation (via mesh)
 * Geometria e material compartilhados por SKU.
 */
const skuAssets = new Map();

export function getSkuAssets(sku) {
  if (!skuAssets.has(sku)) {
    const def = industrialConfig.products.skus[sku];
    if (!def) throw new Error(`SKU desconhecido: ${sku}`);
    const [l, w, h] = def.size;
    // leve chanfro visual: caixa ligeiramente "estufada" não compensa vértices extras — usa BoxGeometry simples
    const geometry = new THREE.BoxGeometry(l, h, w);
    faceUVs(geometry);
    const map=typeof document === 'undefined' ? null : labelledCardboardTexture(def, sku, labelAtlas.images?.get('logoIcon'));
    if(map){map.wrapS=map.wrapT=THREE.ClampToEdgeWrapping;map.needsUpdate=true;}
    const material = new THREE.MeshStandardMaterial({ name: `box:${sku}`, map, roughness: 0.9 });
    skuAssets.set(sku, { def, geometry, material });
  }
  return skuAssets.get(sku);
}

/** One material and texture for all six faces; labels exist only on local +X and +Z. */
function faceUVs(geometry) {
  const a = BOX_FACE_ATLAS;
  const uv = geometry.attributes.uv;
  for (let f = 0; f < 6; f++) {
    const x = (f % a.columns) * a.tileWidth, y = Math.floor(f / a.columns) * a.tileHeight;
    for (let k = f * 4; k < f * 4 + 4; k++) uv.setXY(k,
      (x + 0.5 + uv.getX(k) * (a.tileWidth - 1)) / a.width,
      1 - (y + 0.5 + (1 - uv.getY(k)) * (a.tileHeight - 1)) / a.height);
  }
  uv.needsUpdate = true;
}

let serial = 0;

export class Box {
  constructor(sku) {
    const { def, geometry, material } = getSkuAssets(sku);
    serial += 1;
    this.id = `BX-${String(serial).padStart(5, '0')}`;
    this.sku = sku;
    this.size = def.size.slice();
    this.weight = def.weight;
    // âncora de transformação — o desenho é feito pelo ProductBank (instância do SKU)
    this.mesh = new THREE.Object3D();
    this.mesh.name = this.id;
    this.mesh.userData.dynamic = true;
    // Host picking uses equipment/part IDs; do not put circular controller references in GLB metadata.
    productBank.skuMesh(sku, geometry, material);
    productBank.addBox(this);
    // estado de transporte (usado pelo transportador)
    this.s = 0;          // posição curvilínea no transportador (centro da caixa)
    this.onConveyor = null;
    this.shrinkFilm = null;
  }

  get position() {
    return this.mesh.position;
  }
  get rotation() {
    return this.mesh.rotation;
  }
  get length() {
    return this.size[0];
  }
  get height() {
    return this.size[2];
  }

  /** Thin heat-shrunk film shell added after this carton leaves a Vibra tunnel. */
  /** Capa de FILME TERMOENCOLHIDO (saída do túnel): justa na caixa, quinas arredondadas, brilho e rugas leves. */
  applyShrinkWrap() {
    if(this.shrinkFilm)return this.shrinkFilm;
    const shell=new THREE.Mesh(shrinkGeometry(this.size),shrinkMaterial());
    shell.name=`ShrinkFilm:${this.id}`;shell.renderOrder=4;shell.userData.noBake=true;
    shell.castShadow=false;shell.receiveShadow=false;this.mesh.add(shell);this.shrinkFilm=shell;return shell;
  }

  dispose() {
    boxTraffic.remove(this);
    this.mesh.removeFromParent();
    productBank.removeBox(this);
  }
}

// ───────────── filme termoencolhido (compartilhado entre caixas do mesmo tamanho) ─────────────
const _shrinkGeo = new Map();
function shrinkGeometry([l, w, h]) {
  const k = `${l}|${w}|${h}`;
  if (!_shrinkGeo.has(k)) _shrinkGeo.set(k, new RoundedBoxGeometry(l + 0.006, h + 0.006, w + 0.006, 3, 0.012));   // justo: 3 mm de folga
  return _shrinkGeo.get(k);
}
let _shrinkMat = null;
function shrinkMaterial() {
  if (_shrinkMat) return _shrinkMat;
  // rugas suaves do filme encolhido (normal map procedural) + realce leve onde o filme repuxa
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  g.fillStyle = 'rgb(128,128,255)'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 140; i++) {
    const x = (i * 97) % 256, y = (i * 53 + 17) % 256, len = 18 + (i * 29) % 60, a = ((i * 37) % 180) * Math.PI / 180;
    g.strokeStyle = `rgba(${150 + (i % 5) * 12},${110 + (i % 3) * 15},255,0.35)`; g.lineWidth = 1 + (i % 3);
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke();
  }
  const n = new THREE.CanvasTexture(c); n.wrapS = n.wrapT = THREE.RepeatWrapping; n.repeat.set(2, 2);
  _shrinkMat = new THREE.MeshPhysicalMaterial({
    name: 'FilmeTermoencolhido', color: 0xf2f8fb, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.2,
    clearcoat: 1, clearcoatRoughness: 0.04, normalMap: n, normalScale: new THREE.Vector2(0.35, 0.35),
    iridescence: 0.15, iridescenceIOR: 1.3, envMapIntensity: 1.8, depthWrite: false, side: THREE.FrontSide,
  });
  return _shrinkMat;
}
