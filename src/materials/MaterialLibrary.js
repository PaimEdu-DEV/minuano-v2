import * as THREE from 'three';
import * as tex from './textures.js';

/**
 * Biblioteca central de materiais compartilhados (um material = um shader/estado reutilizado).
 * Componentes NUNCA criam materiais "soltos" para peças estáticas — sempre `materials.get(nome)`.
 * Isso reduz trocas de estado e permite fundir geometrias por material (ver Optimizer).
 */
class MaterialLibrary {
  constructor() {
    this.cache = new Map();
    this.textures = {};
  }

  init() {
    const T = this.textures;
    T.concrete = tex.concreteTextures();
    T.brushed = tex.brushedRoughness();
    T.paint = tex.paintRoughness();
    T.wood = tex.woodTexture('#b48d5c');
    T.woodOld = tex.woodTexture('#9c7c55');
    T.checker = tex.checkerPlateTexture();
    T.fence = tex.meshFenceTexture();
    T.hazard = tex.hazardTexture();
    T.roller = tex.rollerTexture();
    T.belt = tex.beltTexture();
    T.cladding = tex.claddingTexture();

    const std = (name, params) => this.cache.set(name, new THREE.MeshStandardMaterial({ name, ...params }));

    // Piso e edificação
    std('concrete', { map: T.concrete.map, roughnessMap: T.concrete.roughnessMap, roughness: 0.85, metalness: 0, vertexColors: true });
    std('wallPaint', { color: 0xd9dbd8, roughness: 0.9, roughnessMap: T.paint });
    std('wallBase', { color: 0x8f9396, roughness: 0.92 });
    std('cladding', { map: T.cladding, color: 0xe4e7ea, roughness: 0.6, metalness: 0.35 });
    std('structure', { color: 0x4d5560, roughness: 0.55, metalness: 0.55, roughnessMap: T.paint }); // estrutura do galpão
    const decal = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
    std('floorPaintYellow', { color: 0xe3b11c, roughness: 0.6, ...decal });
    std('floorPaintWhite', { color: 0xe6e6e2, roughness: 0.6, ...decal });
    std('floorPaintGreen', { color: 0x3b8f4f, roughness: 0.6, ...decal });
    std('floorPaintGray', { color: 0x6f7377, roughness: 0.7, ...decal });

    // Metais
    std('steelPainted', { color: 0xc6cbc8, roughness: 0.48, metalness: 0.25, roughnessMap: T.paint }); // RAL 7035
    std('steelDark', { color: 0x3a3f44, roughness: 0.5, metalness: 0.35, roughnessMap: T.paint });      // RAL 7016
    std('galvanized', { color: 0xa7acb0, roughness: 0.42, metalness: 0.85, roughnessMap: T.paint });
    std('stainless', { color: 0xc9cdd1, roughness: 0.3, metalness: 1.0, roughnessMap: T.brushed });
    std('aluminium', { color: 0xd3d6d9, roughness: 0.36, metalness: 0.9, roughnessMap: T.brushed });
    std('checkerPlate', { map: T.checker, roughness: 0.42, metalness: 0.75 });
    std('safetyYellow', { color: 0xe2ad16, roughness: 0.5, metalness: 0.15, roughnessMap: T.paint });
    std('hazard', { map: T.hazard, roughness: 0.55 });
    std('hazardFloor', { map: T.hazard, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    std('chain', { color: 0x4a4c4f, roughness: 0.45, metalness: 0.9 });

    // Robô
    std('robotOrange', { color: 0xe86a1c, roughness: 0.38, metalness: 0.1, roughnessMap: T.paint });
    std('robotDark', { color: 0x2c2f33, roughness: 0.45, metalness: 0.3 });
    std('motorGray', { color: 0x6b7075, roughness: 0.4, metalness: 0.6 });

    // Plásticos / borrachas / cabos
    std('rubber', { color: 0x1c1d1f, roughness: 0.92 });
    std('plasticBlack', { color: 0x222327, roughness: 0.55 });
    std('plasticGray', { color: 0x8a8f94, roughness: 0.5 });
    std('plasticBlue', { color: 0x1f5fa8, roughness: 0.45 });     // mangueira pneumática PU
    std('cable', { color: 0x161718, roughness: 0.7 });
    std('cableOrange', { color: 0xd8641a, roughness: 0.6 });

    // Madeira
    std('wood', { map: T.wood, roughness: 0.88 });
    std('woodOld', { map: T.woodOld, roughness: 0.92 });

    // Segurança
    const fence = new THREE.MeshStandardMaterial({
      name: 'fenceMesh', map: T.fence, color: 0xffffff, roughness: 0.6, metalness: 0.4,
      transparent: false, alphaTest: 0.35, alphaToCoverage: true, side: THREE.DoubleSide,
    });
    this.cache.set('fenceMesh', fence);
    std('fencePost', { color: 0xe2ad16, roughness: 0.5, metalness: 0.15 });
    std('fenceFrame', { color: 0x26282b, roughness: 0.5, metalness: 0.3 });

    // Vidro / acrílico (somente onde necessário: visor de painel, cortina de luz)
    this.cache.set('glass', new THREE.MeshStandardMaterial({ name: 'glass', color: 0x9fb4c0, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.28, depthWrite: false }));
    // Luminária
    std('lampEmissive', { color: 0xffffff, emissive: 0xf4f6ff, emissiveIntensity: 1.3, roughness: 0.4 });   // difusor suave (sem ofuscar)
    std('screen', { color: 0x0b0f14, roughness: 0.25, metalness: 0.2, emissive: 0x0a1a28, emissiveIntensity: 0.6 });
    std('labelWhite', { color: 0xf3f3f0, roughness: 0.6 });
    std('teknikeGreen', { color: 0x2fcf5c, roughness: 0.45 });
  }

  get(name) {
    const m = this.cache.get(name);
    if (!m) throw new Error(`Material não encontrado: ${name}`);
    return m;
  }

  /**
   * Rolete dos transportadores: material ÚNICO compartilhado (todas as linhas viram 1 draw call).
   * O giro é animado globalmente (offset da textura) enquanto o sistema está em marcha.
   */
  rollerMaterial() {
    if (!this.cache.has('roller')) {
      this.cache.set('roller', new THREE.MeshStandardMaterial({ name: 'roller', map: this.textures.roller, roughness: 0.28, metalness: 0.95 }));
    }
    return this.cache.get('roller');
  }

  /** Roletes das posições do carrossel (não giram com a esteira). */
  rollerStillMaterial() {
    if (!this.cache.has('rollerStill')) {
      const t = this.textures.roller.clone();
      t.needsUpdate = true;
      this.cache.set('rollerStill', new THREE.MeshStandardMaterial({ name: 'rollerStill', map: t, roughness: 0.28, metalness: 0.95 }));
    }
    return this.cache.get('rollerStill');
  }

  /** Correia: material único compartilhado (animação global). */
  beltMaterial() {
    if (!this.cache.has('belt')) {
      this.cache.set('belt', new THREE.MeshStandardMaterial({ name: 'belt', map: this.textures.belt, roughness: 0.82, metalness: 0 }));
    }
    return this.cache.get('belt');
  }

  /** Lâmpada de sinalização (cada uma precisa do próprio emissive). */
  signalLamp(color) {
    return new THREE.MeshStandardMaterial({ name: 'signalLamp', color, emissive: color, emissiveIntensity: 0, roughness: 0.3, transparent: true, opacity: 0.92 });
  }
}

export const materials = new MaterialLibrary();
