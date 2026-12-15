import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { layout } from '../config/layout.js';
import { industrialConfig } from '../config/industrialConfig.js';

/**
 * Iluminação industrial: luz branca neutra, uniforme, sombras suaves e baratas.
 *   - HemisphereLight: preenchimento do teto (luminárias LED) e rebatimento do piso.
 *   - DirectionalLight quase vertical: simula a soma das luminárias; ÚNICA luz com sombra.
 *   - Mapa de ambiente (RoomEnvironment via PMREM): reflexos plausíveis em metais.
 * Sem pós-processamento, sem bloom.
 */
export class Lighting {
  constructor(scene, renderer) {
    const { minX, maxX, minZ, maxZ } = layout.building;

    const hemi = new THREE.HemisphereLight(0xf4f6fb, 0x8a8780, 1.35);
    scene.add(hemi);
    this.hemi = hemi;

    const key = new THREE.DirectionalLight(0xfffcf5, 1.9);
    key.position.set(4, 14, 6);
    key.target.position.set(0, 0, 0);
    scene.add(key, key.target);
    if (industrialConfig.rendering.shadows) {
      key.castShadow = true;
      const s = industrialConfig.rendering.shadowMapSize;
      key.shadow.mapSize.set(s, s);
      const cam = key.shadow.camera;
      cam.left = minX - 1;
      cam.right = maxX + 1;
      cam.top = maxZ + 1;
      cam.bottom = minZ - 1;
      cam.near = 2;
      cam.far = 30;
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.025;
      key.shadow.radius = 2;
    }
    this.key = key;

    const fill = new THREE.DirectionalLight(0xe8eeff, 0.35);
    fill.position.set(-8, 10, -6);
    scene.add(fill);
    this.fill = fill;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.45;
    pmrem.dispose();

    scene.background = new THREE.Color(0xdce4e8);
  }

  setShadows(on) {
    this.key.castShadow = on;
  }

  /**
   * Perfil 'lite' (VR): só 2 luzes (hemisférica + direcional, sem sombra) — cada luz extra custa
   * em todos os pixels. A hemisférica sobe para compensar a falta do mapa de ambiente no Lambert.
   */
  setProfile(p) {
    const lite = p === 'lite';
    this.fill.visible = !lite;
    this.hemi.intensity = lite ? 2.1 : 1.35;
    this.key.intensity = lite ? 1.6 : 1.9;
  }
}
