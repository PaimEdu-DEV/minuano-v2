import * as THREE from 'three';

const SIZE = 512;       // resolução da imagem ampliada (baixa: sem travar os óculos)
const FOV = 18;         // ≈ 3× de aproximação (mais confortável)
const DIST = 2.6;       // distância da lente aos olhos (m): longe, o olho acomoda o foco sem esforço
const R = 0.6;          // raio da lente (≈ 13° de raio visual a 2,6 m)

/**
 * BINÓCULO do VR: enquanto o botão é segurado, uma lente circular a 1,4 m dos olhos mostra a vista
 * ampliada (~3×) na direção em que se olha, a 2,6 m dos olhos — câmera estreita renderizada num render target (só enquanto
 * ativo, uma renderização extra por quadro).
 */
export class VRBinoculars {
  constructor({ renderer, scene, camera }) {
    Object.assign(this, { renderer, scene, camera });
    this.rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { colorSpace: THREE.SRGBColorSpace });
    this.rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.cam = new THREE.PerspectiveCamera(FOV, 1, 0.3, 60);
    this.view = new THREE.Group();
    this.view.position.set(0, 0, -DIST);
    this.view.visible = false;
    const lens = new THREE.Mesh(new THREE.CircleGeometry(R, 64), new THREE.MeshBasicMaterial({ map: this.rt.texture, depthTest: false, depthWrite: false }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(R, R + 0.03, 64), new THREE.MeshBasicMaterial({ color: 0x15191e, depthTest: false, depthWrite: false }));
    for (const m of [lens, ring]) { m.renderOrder = 1001; m.raycast = () => {}; m.frustumCulled = false; this.view.add(m); }
    camera.add(this.view);
    this.active = false;
  }

  set(on) {
    const xr = this.renderer.xr;
    // fora da lente quase não se olha: foveação máxima (periferia mais leve) enquanto o binóculo está aberto
    if (on && !this.active) { this.fov0 = xr.getFoveation?.() ?? 0; xr.setFoveation?.(1); }
    else if (!on && this.active) xr.setFoveation?.(this.fov0 ?? 0);
    this.active = !!on;
    this.skip = false;
    this.view.visible = this.active;
  }

  go() {}   // (gatilho com o binóculo aberto: sem ação)

  /** Renderiza a vista ampliada (antes do quadro principal). */
  render() {
    if (!this.active) return;
    // imagem ampliada a cada 2 quadros (metade do custo; a lente continua presa ao olhar em todo quadro)
    this.skip = !this.skip;
    if (!this.skip) return;
    const R = this.renderer;
    const head = R.xr.isPresenting ? R.xr.getCamera() : this.camera;
    head.matrixWorld.decompose(this.cam.position, this.cam.quaternion, this.cam.scale);
    this.cam.scale.set(1, 1, 1);
    this.cam.updateMatrixWorld(true);
    const xr = R.xr.enabled, prev = R.getRenderTarget(), au = R.shadowMap.autoUpdate;
    this.view.visible = false;
    R.xr.enabled = false;
    R.shadowMap.autoUpdate = false;
    R.setRenderTarget(this.rt);
    R.render(this.scene, this.cam);
    R.setRenderTarget(prev);
    R.xr.enabled = xr;
    R.shadowMap.autoUpdate = au;
    this.view.visible = true;
  }
}
