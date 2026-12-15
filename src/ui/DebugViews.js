import * as THREE from 'three';
import { cellLayout } from '../config/cellLayout.js';

// Planta oficial (se existir): imagens/planta.png | .jpg | .jpeg | .webp
const PLAN_FILES = import.meta.glob('../../imagens/planta.{png,jpg,jpeg,webp}', { eager: true, query: '?url', import: 'default' });
const PLAN_URL = import.meta.env.BASE_URL + 'plan/planta_piso.png';

/**
 * Ferramentas de CALIBRAÇÃO do layout (desligadas no modo final):
 *   T — vista superior ortográfica (TOP VIEW) para comparar com a planta
 *   P — planta 2D sobreposta no piso (imagens/planta.png), semitransparente
 *   M — marcadores de escala 1 m / 2 m / 3 m (mezanino, robô, paletes)
 *   C (ou botão "Mostrar cotas", na vista superior) — medidas reais em metros da planta atual
 * Primeira pessoa (FIRST PERSON) e VR continuam sendo os modos normais.
 */
export class DebugViews {
  constructor({ scene, renderer, onChange }) {
    this.scene = scene;
    this.renderer = renderer;
    this.onChange = onChange;
    this.top = false;
    const b = cellLayout.building;
    this.topCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 60);
    this.topCam.up.set(0, 0, -1);
    this.topCenter = new THREE.Vector2((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
    this.topZoom = 29;
    this.keys = new Set();

    this.buildPlanOverlay();
    this.markers = new THREE.Group(); this.markers.visible = false;
    this.dims = new THREE.Group(); this.dims.visible = false;

    window.addEventListener('wheel', (e) => {
      if (!this.top) return;
      this.topZoom = THREE.MathUtils.clamp(this.topZoom * (e.deltaY > 0 ? 1.1 : 0.9), 3, 30);
    }, { passive: true });
    window.addEventListener('keydown', (e) => this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
  }

  get planAvailable() {
    return !!PLAN_URL;
  }

  buildPlanOverlay() {
    const o = cellLayout.planOverlay;
    const geo = new THREE.PlaneGeometry(o.width, o.depth).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: o.opacity, depthWrite: false, toneMapped: false });
    if (PLAN_URL) {
      new THREE.TextureLoader().load(PLAN_URL, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        mat.map = t;
        mat.needsUpdate = true;
      });
    } else {
      mat.map = placeholderTexture();
    }
    this.plan = new THREE.Mesh(geo, mat);
    this.plan.position.set(o.center.x, 0.03, o.center.z);
    this.plan.rotation.y = THREE.MathUtils.degToRad(o.rotation);
    this.plan.renderOrder = 5;
    this.plan.visible = false;
    this.plan.userData.noBake = true;
    this.scene.add(this.plan);
  }

  buildScaleMarkers() {
    this.markers = new THREE.Group();
    this.markers.visible = false;
    this.markers.userData.noBake = true;
    const pole = new THREE.MeshBasicMaterial({ color: 0xffd400, toneMapped: false });
    const tick = new THREE.MeshBasicMaterial({ color: 0x111111, toneMapped: false });
    const c0 = cellLayout.cells[0].carousel.center;
    const spots = [...cellLayout.scaleMarkers, { x: c0.x, z: c0.z + 2.65, label: 'palete' }];
    for (const s of spots) {
      const g = new THREE.Group();
      g.position.set(s.x, 0, s.z);
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.04, 3.0, 0.04), pole);
      p.position.y = 1.5;
      g.add(p);
      for (let m = 1; m <= 3; m++) {
        const t = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.02, 0.06), tick);
        t.position.y = m;
        g.add(t);
        const lbl = sprite(`${m} m`, '#111', '#ffd400');
        lbl.position.set(0.32, m, 0);
        g.add(lbl);
      }
      const name = sprite(s.label, '#fff', '#1d3b2a');
      name.position.set(0, 3.25, 0);
      g.add(name);
      this.markers.add(g);
    }
    this.scene.add(this.markers);
  }

/**
   * COTAS da vista superior (medidas reais em metros, calculadas do layout atual — crescem com a planta):
   * véu claro sobre a fábrica + linhas de cota com marcas nas pontas e o valor no meio.
   */
  buildDims() {
    const L = cellLayout, B = L.building, cells = L.cells, G = cells[0].fence, S = L.boxLine;
    const g = new THREE.Group();
    g.visible = false;
    g.userData.noBake = true;
    this.dimLabels = [];
    const Y = 6.75;   // acima de tudo o que a câmera superior enxerga (luminárias em 6,6)
    // véu: a fábrica fica esmaecida por baixo das cotas
    const veil = new THREE.Mesh(
      new THREE.PlaneGeometry(B.maxX - B.minX + 40, B.maxZ - B.minZ + 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xfbfbfa, transparent: true, opacity: 0.72, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    veil.position.set((B.minX + B.maxX) / 2, Y - 0.05, (B.minZ + B.maxZ) / 2);
    veil.renderOrder = 990;
    g.add(veil);
    const ink = new THREE.MeshBasicMaterial({ color: 0x18241d, depthTest: false, toneMapped: false });
    const accent = new THREE.MeshBasicMaterial({ color: 0x13803f, depthTest: false, toneMapped: false });
    const fmt = (v) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
    const bar = (x0, z0, x1, z1, w, mat) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, 0.01, w), mat);
      m.position.set((x0 + x1) / 2, Y, (z0 + z1) / 2);
      m.rotation.y = -Math.atan2(z1 - z0, x1 - x0);
      m.renderOrder = 993;
      g.add(m);
    };
    const label = (text, x, z, h = 0.5, mat = null) => {
      const s = dimLabel(text, h, mat === accent ? '#13803f' : '#18241d');
      s.position.set(x, Y + 0.02, z);
      g.add(s);
      this.dimLabels.push(s);
    };
    /** Cota entre a e b (planta), com linhas de chamada até a peça e o valor no meio. */
    const dim = (ax, az, bx, bz, { text = null, h = 0.5, mat = ink } = {}) => {
      const len = Math.hypot(bx - ax, bz - az);
      const ux = (bx - ax) / len, uz = (bz - az) / len, nx = -uz, nz = ux;
      bar(ax, az, bx, bz, 0.06, mat);
      for (const [x, z] of [[ax, az], [bx, bz]]) bar(x - nx * 0.35, z - nz * 0.35, x + nx * 0.35, z + nz * 0.35, 0.06, mat);   // marcas nas pontas
      label(text ?? fmt(len), (ax + bx) / 2 + nx * 0.45, (az + bz) / 2 + nz * 0.45, h, mat);
    };
    const xs = cells.map((c) => c.carousel.center.x), CZ = cells[0].carousel.center.z;
    const fMin = Math.min(...cells.map((c) => c.fence.minX)), fMax = Math.max(...cells.map((c) => c.fence.maxX));

    // galpão: comprimento (frente) e largura (lado esquerdo)
    dim(B.minX, B.maxZ + 1.6, B.maxX, B.maxZ + 1.6, { h: 0.9, text: `Planta · ${fmt(B.maxX - B.minX)}` });
    dim(B.minX - 1.6, B.maxZ, B.minX - 1.6, B.minZ, { h: 0.9, text: `${fmt(B.maxZ - B.minZ)}` });
    // células: área total cercada, passo entre carrosséis e área de cada célula
    dim(fMin, G.minZ - 0.9, fMax, G.minZ - 0.9, { mat: accent, h: 0.6, text: `${cells.length} célula${cells.length > 1 ? 's' : ''} · ${fmt(fMax - fMin)}` });
    dim(xs[0], cells[0].carousel.center.z, xs[1], cells[1].carousel.center.z, { h: 0.45 });
    const fL = cells[cells.length - 1].fence;   // profundidade da área cercada, no lado livre (esquerda)
    dim(fL.minX - 0.6, fL.minZ, fL.minX - 0.6, fL.maxZ, { h: 0.45 });
    // carrossel: diâmetro da plataforma
    const R = 2.65;
    dim(xs[0] - R, CZ - 1.2, xs[0] + R, CZ - 1.2, { h: 0.4, text: `Ø carrossel ${fmt(2 * R)}` });
    // mezanino (passarela da linha): comprimento e profundidade
    const mzd = L.mezzanine.walkways.find((w) => w.id === 'MZ-D');
    if (mzd) {
      dim(mzd.minX, mzd.maxZ + 0.5, mzd.maxX, mzd.maxZ + 0.5, { h: 0.5, text: `Mezanino · ${fmt(mzd.maxX - mzd.minX)}` });
      dim(mzd.minX - 0.5, mzd.maxZ, mzd.minX - 0.5, mzd.minZ, { h: 0.4 });
    }
    label('Vibra Foods — Sete Lagoas · transportadores 0,85 m', 4, -28, 0.55);
    this.dims = g;
    this.scene.add(g);

    // botão (só na vista superior)
    const btn = document.createElement('button');
    btn.id = 'dims-btn';
    btn.type = 'button';
    btn.textContent = 'Mostrar cotas';
    btn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleDims(); });
    document.body.appendChild(btn);
    this.dimsBtn = btn;
  }

  toggleDims() {
    if (!this.dims.parent) this.buildDims();
    this.dims.visible = !this.dims.visible;
    this.dimsBtn.textContent = this.dims.visible ? 'Ocultar cotas' : 'Mostrar cotas';
    this.dimsBtn.classList.toggle('on', this.dims.visible);
    return this.dims.visible;
  }

  togglePlan() {
    this.plan.visible = !this.plan.visible;
    this.onChange?.();
    return this.plan.visible;
  }

  toggleMarkers() {
    if (!this.markers.parent) this.buildScaleMarkers();
    this.markers.visible = !this.markers.visible;
    this.onChange?.();
    return this.markers.visible;
  }

  toggleTop() {
    if (!this.dims.parent) this.buildDims();
    this.top = !this.top;
    if (!this.top && this.dims.visible) this.toggleDims();   // cotas só na vista superior
    this.onChange?.();
    return this.top;
  }

  /** Câmera a usar no desktop (vista superior quando ativa). */
  camera(defaultCam) {
    if (!this.top) return defaultCam;
    const a = this.renderer.domElement.clientWidth / Math.max(1, this.renderer.domElement.clientHeight);
    const c = this.topCam;
    c.left = -this.topZoom * a; c.right = this.topZoom * a; c.top = this.topZoom; c.bottom = -this.topZoom;
    c.position.set(this.topCenter.x, 6.9, this.topCenter.y); // abaixo das luminárias e da cobertura
    c.lookAt(this.topCenter.x, 0, this.topCenter.y);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    // cotas: o texto acompanha o zoom (legível com a planta inteira na tela)
    if (this.dims.visible) {
      const k = Math.max(1, this.topZoom / 14);
      for (const l of this.dimLabels) l.scale.setScalar(k);
    }
    return c;
  }

  update(dt) {
    if (!this.top) return;
    const k = this.keys, v = this.topZoom * dt;
    if (k.has('KeyW')) this.topCenter.y -= v;
    if (k.has('KeyS')) this.topCenter.y += v;
    if (k.has('KeyA')) this.topCenter.x -= v;
    if (k.has('KeyD')) this.topCenter.x += v;
  }
}

function sprite(text, fg, bg) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = fg;
  g.font = 'bold 36px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  s.scale.set(0.5, 0.125, 1);
  s.renderOrder = 997;
  return s;
}

/** Valor da cota: texto escuro sobre fundo claro (tamanho em metros: altura h). */
function dimLabel(text, h, color) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = '600 44px Archivo, Arial, sans-serif';
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 36;
  c.height = 64;
  g.font = font;
  g.fillStyle = 'rgba(251,251,250,0.96)';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry((h * c.width) / c.height, h).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: t, depthTest: false, transparent: true, toneMapped: false }));
  m.renderOrder = 996;
  return m;
}

function placeholderTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 784;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(30,60,120,0.35)';
  g.fillRect(0, 0, 1024, 784);
  g.strokeStyle = 'rgba(255,255,255,0.5)';
  for (let x = 0; x <= 1024; x += 30) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 784); g.stroke(); }
  for (let y = 0; y <= 784; y += 30) { g.beginPath(); g.moveTo(0, y); g.lineTo(1024, y); g.stroke(); }
  g.fillStyle = '#fff';
  g.font = 'bold 40px Arial';
  g.textAlign = 'center';
  g.fillText('PLANTA NÃO ENCONTRADA', 512, 360);
  g.font = '28px Arial';
  g.fillText('salve a imagem em  imagens/planta.png  para calibrar', 512, 410);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
