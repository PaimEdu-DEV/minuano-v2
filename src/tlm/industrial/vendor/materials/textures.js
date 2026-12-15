import * as THREE from 'three';

/**
 * Texturas procedurais (canvas) — evitam downloads e mantêm o pacote leve.
 * Todas as texturas de cor usam SRGBColorSpace; mapas de rugosidade ficam lineares.
 */

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// Ruído determinístico (para resultados estáveis entre recarregamentos)
let seed = 1337;
export function rand() {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
}

function toTexture(c, { srgb = true, repeat = null, anisotropy = 4 } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = anisotropy;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function speckle(ctx, w, h, count, colors, minR, maxR, alpha) {
  for (let i = 0; i < count; i++) {
    ctx.globalAlpha = alpha * (0.4 + rand() * 0.6);
    ctx.fillStyle = colors[(rand() * colors.length) | 0];
    const r = minR + rand() * (maxR - minR);
    ctx.beginPath();
    ctx.arc(rand() * w, rand() * h, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Concreto industrial polido — 1 tile = 4 × 4 m com junta de dilatação nas bordas. */
export function concreteTextures() {
  const S = 1024;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#9a9894';
  g.fillRect(0, 0, S, S);
  // manchas amplas
  for (let i = 0; i < 60; i++) {
    const x = rand() * S, y = rand() * S, r = 60 + rand() * 220;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = rand() > 0.5;
    grd.addColorStop(0, dark ? 'rgba(70,68,64,0.10)' : 'rgba(190,188,182,0.10)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // agregado fino
  speckle(g, S, S, 9000, ['#7d7b77', '#b2b0ab', '#6c6a66', '#c4c2bd'], 0.5, 1.6, 0.35);
  // marcas de desgaste / pneus
  g.strokeStyle = 'rgba(60,58,55,0.06)';
  for (let i = 0; i < 14; i++) {
    g.lineWidth = 6 + rand() * 18;
    g.beginPath();
    const y = rand() * S;
    g.moveTo(0, y);
    g.bezierCurveTo(S * 0.3, y + (rand() - 0.5) * 200, S * 0.7, y + (rand() - 0.5) * 200, S, y + (rand() - 0.5) * 100);
    g.stroke();
  }
  // micro trincas
  g.strokeStyle = 'rgba(55,53,50,0.25)';
  g.lineWidth = 0.8;
  for (let i = 0; i < 6; i++) {
    let x = rand() * S, y = rand() * S;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 8; k++) {
      x += (rand() - 0.5) * 40;
      y += (rand() - 0.5) * 40;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // junta de dilatação (borda do tile)
  g.fillStyle = 'rgba(40,40,40,0.55)';
  g.fillRect(0, 0, S, 3);
  g.fillRect(0, 0, 3, S);

  // rugosidade: concreto polido com variação
  const r = canvas(512, 512);
  const rg = r.getContext('2d');
  rg.fillStyle = '#a8a8a8';
  rg.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 40; i++) {
    const x = rand() * 512, y = rand() * 512, rad = 30 + rand() * 120;
    const grd = rg.createRadialGradient(x, y, 0, x, y, rad);
    grd.addColorStop(0, rand() > 0.5 ? 'rgba(90,90,90,0.35)' : 'rgba(230,230,230,0.3)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    rg.fillStyle = grd;
    rg.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  speckle(rg, 512, 512, 3000, ['#ffffff', '#666666'], 0.5, 1.2, 0.3);

  return { map: toTexture(c, { anisotropy: 8 }), roughnessMap: toTexture(r, { srgb: false, anisotropy: 8 }) };
}

/** Madeira de palete (pinus) — veios ao longo de X. */
export function woodTexture(base = '#b08a5a') {
  const W = 512, H = 128;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    const y = rand() * H;
    g.strokeStyle = `rgba(${90 + rand() * 40},${60 + rand() * 25},${30 + rand() * 20},${0.12 + rand() * 0.25})`;
    g.lineWidth = 0.6 + rand() * 2.2;
    g.beginPath();
    g.moveTo(0, y);
    for (let x = 0; x <= W; x += 32) g.lineTo(x, y + Math.sin(x * 0.02 + i) * (1 + rand() * 2.5));
    g.stroke();
  }
  // nós
  for (let i = 0; i < 3; i++) {
    const x = rand() * W, y = rand() * H;
    const grd = g.createRadialGradient(x, y, 0, x, y, 6 + rand() * 6);
    grd.addColorStop(0, 'rgba(70,45,20,0.7)');
    grd.addColorStop(1, 'rgba(70,45,20,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.ellipse(x, y, 14, 6, 0, 0, Math.PI * 2);
    g.fill();
  }
  // sujeira / desgaste
  speckle(g, W, H, 400, ['#5e4a33', '#c9a77a'], 0.5, 2.5, 0.25);
  return toTexture(c);
}

/** Fração do lado da textura ocupada pelo símbolo (centro) — o mapeamento UV da caixa usa o mesmo valor. */
export const BOX_ICON_FRAC = 0.3;

/**
 * Papelão ondulado liso com o SÍMBOLO TEKNIKE impresso em marrom no centro (sem fita, etiquetas ou
 * avisos). `icon`: imagem oficial do símbolo (verde sobre transparente) — recolorida como tinta.
 */
export function cardboardTexture(hex, icon = null) {
  const W = 512, H = 512;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  const col = new THREE.Color(hex);
  g.fillStyle = `#${col.getHexString()}`;
  g.fillRect(0, 0, W, H);
  speckle(g, W, H, 2500, ['#8a6538', '#cfa877', '#9c7646'], 0.5, 1.8, 0.25);
  g.globalAlpha = 1;
  if (icon) {
    const s = (W * BOX_ICON_FRAC) / Math.max(icon.width, icon.height);
    const iw = Math.round(icon.width * s), ih = Math.round(icon.height * s);
    const t = canvas(iw, ih), tg = t.getContext('2d');
    tg.drawImage(icon, 0, 0, iw, ih);
    const d = tg.getImageData(0, 0, iw, ih), p = d.data;
    for (let k = 0; k < p.length; k += 4) {
      // máscara = partes verdes do símbolo; tinta marrom escura levemente translúcida (impressão no papelão)
      const m = Math.min(1, Math.max(0, (p[k + 1] - Math.max(p[k], p[k + 2])) / 70)) * (p[k + 3] / 255);
      p[k] = 0x4a; p[k + 1] = 0x2c; p[k + 2] = 0x14; p[k + 3] = Math.round(m * 235);
    }
    tg.putImageData(d, 0, 0);
    g.drawImage(t, (W - iw) / 2, (H - ih) / 2);
  }
  return toTexture(c);
}

// Six face tiles in one 512² texture per SKU (same texture budget as the old carton).
// BoxGeometry order: +X, -X, +Y, -Y, +Z, -Z. The unused bottom row is padding.
export const BOX_FACE_ATLAS = { width: 512, height: 512, tileWidth: 256, tileHeight: 128, columns: 2 };

/** White informational labels baked into the carton, also used by pallet instances and under film. */
export function labelledCardboardTexture(def, sku, icon = null) {
  const a = BOX_FACE_ATLAS, c = canvas(a.width, a.height), g = c.getContext('2d');
  const paper = cardboardTexture(def.color, icon), source = paper.image;
  const [l, w, h] = def.size;
  const dims = [[w, h], [w, h], [l, w], [l, w], [l, h], [l, h]];
  g.fillStyle = `#${new THREE.Color(def.color).getHexString()}`;
  g.fillRect(0, 0, a.width, a.height);
  dims.forEach(([du, dv], face) => {
    const x = (face % a.columns) * a.tileWidth, y = Math.floor(face / a.columns) * a.tileHeight;
    // The top strip contains only paper; stamp the undistorted symbol separately.
    g.drawImage(source, 0, 0, 512, 128, x, y, a.tileWidth, a.tileHeight);
    if (face !== 0 && face !== 4) {
      if (icon) {
        const side = Math.min(du, dv) * 0.55, iw = side / du * a.tileWidth, ih = side / dv * a.tileHeight;
        const crop = 512 * BOX_ICON_FRAC;
        g.drawImage(source, (512 - crop) / 2, (512 - crop) / 2, crop, crop,
          x + (a.tileWidth - iw) / 2, y + (a.tileHeight - ih) / 2, iw, ih);
      }
      return;
    }
    // Draw in millimetres, then map to each face: 260×110 mm long label, 190×95 mm end label.
    g.save();
    g.translate(x + a.tileWidth / 2, y + a.tileHeight / 2);
    g.scale(a.tileWidth / (du * 1000), a.tileHeight / (dv * 1000));
    const lw = Math.min(face === 4 ? 260 : 190, du * 850);
    const lh = Math.min(face === 4 ? 110 : 95, dv * 850);
    g.fillStyle = '#fffef8'; g.fillRect(-lw / 2, -lh / 2, lw, lh);
    g.fillStyle = '#101010';
    // Fixed decorative barcode, with quiet zones. Not an encoded logistics identifier.
    const bars = '101101110010100110111001010011101001101001110101100101110010101101';
    const unit = (lw - 28) / bars.length;
    for (let i = 0; i < bars.length; i++) if (bars[i] === '1') {
      g.fillRect(-lw / 2 + 14 + i * unit, -lh / 2 + 10, unit, lh * 0.51);
    }
    g.font = `bold ${face === 4 ? 24 : 20}px monospace`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(def.code ?? sku, 0, lh * 0.28, lw - 20);
    g.restore();
  });
  paper.dispose();
  const t = toTexture(c, { anisotropy: 8 });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Chapa xadrez (antiderrapante) para a plataforma do carrossel. */
export function checkerPlateTexture() {
  const S = 256;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#7e8287';
  g.fillRect(0, 0, S, S);
  speckle(g, S, S, 900, ['#6e7277', '#91959a'], 0.5, 1.4, 0.4);
  const step = 32;
  for (let y = 0; y < S; y += step) {
    for (let x = 0; x < S; x += step) {
      const odd = ((x + y) / step) % 2;
      g.save();
      g.translate(x + step / 2, y + step / 2);
      g.rotate(odd ? Math.PI / 4 : -Math.PI / 4);
      g.fillStyle = '#9a9ea3';
      g.fillRect(-11, -2.5, 22, 5);
      g.fillStyle = '#5f6368';
      g.fillRect(-11, 1.5, 22, 1.5);
      g.restore();
    }
  }
  return toTexture(c);
}

/** Tela soldada da cerca de proteção (alpha para alphaToCoverage). */
export function meshFenceTexture() {
  const S = 256;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#1e1f21';
  g.lineWidth = 7;
  const n = 4; // 4 aberturas por tile
  for (let i = 0; i <= n; i++) {
    const p = (i / n) * S;
    g.beginPath();
    g.moveTo(p, 0); g.lineTo(p, S);
    g.moveTo(0, p); g.lineTo(S, p);
    g.stroke();
  }
  const t = toTexture(c);
  t.premultiplyAlpha = false;
  return t;
}

/** Faixas zebradas amarelo/preto. */
export function hazardTexture() {
  const S = 128;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#e8b40c';
  g.fillRect(0, 0, S, S);
  g.fillStyle = '#1a1a1a';
  for (let i = -S; i < S * 2; i += 48) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i + 24, 0);
    g.lineTo(i + 24 + S, S);
    g.lineTo(i + S, S);
    g.closePath();
    g.fill();
  }
  return toTexture(c);
}

/** Textura do rolete — linhas longitudinais tornam a rotação perceptível ao rolar o offset. */
export function rollerTexture() {
  const W = 64, H = 16;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, W, 0);
  grd.addColorStop(0, '#b9bdc2');
  grd.addColorStop(0.5, '#e3e6e9');
  grd.addColorStop(1, '#b9bdc2');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(60,64,70,0.55)';
  g.fillRect(6, 0, 3, H);
  g.fillRect(38, 0, 2, H);
  return toTexture(c, { anisotropy: 2 });
}

/** Correia de PVC/borracha com taliscas transversais sutis. */
export function beltTexture() {
  const W = 64, H = 256;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  // correia de borracha PRETA industrial (padrão da linha)
  g.fillStyle = '#151618';
  g.fillRect(0, 0, W, H);
  speckle(g, W, H, 600, ['#222427', '#0c0d0e'], 0.4, 1.0, 0.6);
  g.fillStyle = 'rgba(60,64,68,0.35)';
  for (let y = 0; y < H; y += 32) g.fillRect(0, y, W, 2);
  return toTexture(c, { anisotropy: 4 });
}

/** Aço escovado (rugosidade). */
export function brushedRoughness() {
  const W = 256, H = 256;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#6a6a6a';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 500; i++) {
    const v = 80 + rand() * 90;
    g.strokeStyle = `rgba(${v},${v},${v},0.35)`;
    g.lineWidth = 0.5 + rand();
    const y = rand() * H;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y + (rand() - 0.5) * 3);
    g.stroke();
  }
  return toTexture(c, { srgb: false });
}

/** Leve sujeira/variação para pinturas (rugosidade). */
export function paintRoughness() {
  const S = 256;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#8c8c8c';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 30; i++) {
    const x = rand() * S, y = rand() * S, r = 10 + rand() * 50;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, rand() > 0.5 ? 'rgba(200,200,200,0.35)' : 'rgba(60,60,60,0.3)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  speckle(g, S, S, 800, ['#bbbbbb', '#555555'], 0.4, 1.2, 0.3);
  return toTexture(c, { srgb: false });
}

/** Painel corrugado (telha/fechamento metálico). */
export function claddingTexture() {
  const W = 128, H = 128;
  const c = canvas(W, H);
  const g = c.getContext('2d');
  for (let x = 0; x < W; x++) {
    const v = 175 + Math.sin((x / W) * Math.PI * 8) * 22;
    g.fillStyle = `rgb(${v},${v + 3},${v + 6})`;
    g.fillRect(x, 0, 1, H);
  }
  speckle(g, W, H, 200, ['#9da3a8', '#c9ced2'], 0.4, 1.2, 0.25);
  return toTexture(c);
}

/** Texto genérico em uma textura (placas, identificações). */
export function textTexture(lines, { width = 512, height = 128, bg = '#f2f2f2', fg = '#111', font = 'bold 56px Arial', border = null, align = 'center' } = {}) {
  const c = canvas(width, height);
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, width, height);
  if (border) {
    g.strokeStyle = border;
    g.lineWidth = Math.max(4, height * 0.05);
    g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, width - g.lineWidth, height - g.lineWidth);
  }
  g.fillStyle = fg;
  g.font = font;
  g.textAlign = align;
  g.textBaseline = 'middle';
  const arr = Array.isArray(lines) ? lines : [lines];
  const lh = height / (arr.length + 0.6);
  arr.forEach((l, i) => g.fillText(l, align === 'center' ? width / 2 : width * 0.06, lh * (i + 0.8)));
  const t = toTexture(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
