import * as THREE from 'three';
import { plantCells } from '../config/plant.js';

/**
 * Atlas único para TODAS as placas de texto estáticas (sinalização, IDs, botões...).
 * Cada rótulo ocupa um retângulo do atlas; os planos recebem UVs remapeados e
 * compartilham UM material → após o Batcher, todas as placas custam 1 draw call.
 */
const SIZE = 2048;
const SIZE_V = plantCells > 4 ? 4096 : 2048;   // plantas com mais de 4 células: o dobro de placas (altura do atlas)
const PAD = 6;

class LabelAtlasImpl {
  constructor() {
    this.canvas = null;
    this.entries = new Map();
    this.x = PAD;
    this.y = PAD;
    this.rowH = 0;
  }

  init() {
    if (this.canvas) return;
    this.canvas = document.createElement('canvas');
    this.canvas.width = SIZE;
    this.canvas.height = SIZE_V;
    this.g = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.texture.flipY = true;
    this.material = new THREE.MeshStandardMaterial({ name: 'labelAtlas', map: this.texture, roughness: 0.6 });
  }

  /** Reserva/desenha um rótulo e devolve seu retângulo em UV. */
  rect(key, lines, { width = 512, height = 128, bg = '#f2f2f2', fg = '#111', font = 'bold 56px Arial', border = null, align = 'center' } = {}) {
    this.init();
    if (this.entries.has(key)) return this.entries.get(key);
    if (this.x + width + PAD > SIZE) {
      this.x = PAD;
      this.y += this.rowH + PAD;
      this.rowH = 0;
    }
    if (this.y + height + PAD > SIZE_V) throw new Error('LabelAtlas cheio — aumente SIZE');
    const x0 = this.x, y0 = this.y, g = this.g;
    g.save();
    g.beginPath();
    g.rect(x0, y0, width, height);
    g.clip();
    g.fillStyle = bg;
    g.fillRect(x0 - PAD / 2, y0 - PAD / 2, width + PAD, height + PAD); // sangria evita bordas nos mipmaps
    if (border) {
      const lw = Math.max(4, height * 0.05);
      g.strokeStyle = border;
      g.lineWidth = lw;
      g.strokeRect(x0 + lw / 2, y0 + lw / 2, width - lw, height - lw);
    }
    g.fillStyle = fg;
    g.font = font;
    g.textAlign = align;
    g.textBaseline = 'middle';
    const arr = Array.isArray(lines) ? lines : [lines];
    const lh = height / (arr.length + 0.6);
    arr.forEach((l, i) => g.fillText(l, align === 'center' ? x0 + width / 2 : x0 + width * 0.06, y0 + lh * (i + 0.8)));
    g.restore();
    this.x += width + PAD;
    this.rowH = Math.max(this.rowH, height);
    const r = { u0: x0 / SIZE, u1: (x0 + width) / SIZE, v0: 1 - (y0 + height) / SIZE_V, v1: 1 - y0 / SIZE_V };
    this.entries.set(key, r);
    this.texture.needsUpdate = true;
    return r;
  }

  /** Plano w×h (m) com o rótulo `key`. Mesma API das placas antigas (PlaneGeometry voltada para +Z). */
  plane(w, h, key, lines, opts) {
    const r = this.rect(key, lines, opts);
    const g = new THREE.PlaneGeometry(w, h);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, r.u0 + uv.getX(i) * (r.u1 - r.u0), r.v0 + uv.getY(i) * (r.v1 - r.v0));
    }
    const m = new THREE.Mesh(g, this.material);
    m.castShadow = false;
    m.receiveShadow = false;
    return m;
  }

  /** Registra uma imagem já carregada (ex.: logos oficiais Teknike) para uso em placas. */
  registerImage(name, image) {
    this.images = this.images ?? new Map();
    this.images.set(name, image);
  }

  /**
   * Placa com IMAGEM (logo oficial) centralizada sobre fundo `bg`, proporção preservada.
   * A resolução no atlas acompanha a proporção da placa (largura máx. 1024 px).
   */
  imagePlane(w, h, key, imageName, { bg = '#ffffff', pad = 0.06, px = 1024 } = {}) {
    const img = this.images?.get(imageName);
    const pxW = px, pxH = Math.max(32, Math.round((px * h) / w));
    if (!img) return this.plane(w, h, key, ['teknike'], { width: pxW, height: pxH, bg, fg: '#2fcf5c', font: `bold ${Math.round(pxH * 0.6)}px Arial` });
    this.init();
    if (!this.entries.has(key)) {
      const r = this.rect(key, [''], { width: pxW, height: pxH, bg });
      const x0 = r.u0 * SIZE, y0 = (1 - r.v1) * SIZE_V;
      const bw = pxW * (1 - 2 * pad), bh = pxH * (1 - 2 * pad);
      const s = Math.min(bw / img.width, bh / img.height);
      const dw = img.width * s, dh = img.height * s;
      this.g.drawImage(img, x0 + (pxW - dw) / 2, y0 + (pxH - dh) / 2, dw, dh);
      this.texture.needsUpdate = true;
    }
    return this.plane(w, h, key, [''], {});
  }
}

export const labelAtlas = new LabelAtlasImpl();
