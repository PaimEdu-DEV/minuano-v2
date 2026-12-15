import * as THREE from 'three';
import { mergeGroups } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const DEPTH = 0.09;     // espessura das letras (m)
const GAP = 0.05;       // afastamento da parede (pinos de fixação)
const TOL = 1.15;       // simplificação do contorno (px da imagem): tira os degraus dos pixels nas diagonais

/** Máscara binária (alfa > 50%) da imagem, recortada sem a margem transparente. */
function mask(img, pick = null) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, img.width, img.height).data;
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
    if (px[(j * img.width + i) * 4 + 3] > 127) { x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j); }
  }
  const W = x1 - x0 + 3, H = y1 - y0 + 3, m = new Uint8Array(W * H);   // 1 px de folga em volta
  // pick (opcional): só os pixels de uma cor (logo em 2 cores = 2 extrusões); o recorte continua o da logo inteira
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const k = (j * img.width + i) * 4;
    m[(j - y0 + 1) * W + (i - x0 + 1)] = px[k + 3] > 127 && (!pick || pick(px[k], px[k + 1], px[k + 2])) ? 1 : 0; }
  return { m, W, H };
}

/**
 * Contornos da máscara: arestas entre pixel cheio e vazio encadeadas em laços fechados (o interior
 * sempre do mesmo lado — os furos saem com orientação oposta), depois simplificados.
 */
function contours({ m, W, H }) {
  const at = (i, j) => (i >= 0 && j >= 0 && i < W && j < H ? m[j * W + i] : 0);
  const out = new Map();   // vértice → arestas que saem dele
  const add = (ax, ay, bx, by) => {
    const k = ay * (W + 1) + ax;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ ax, ay, bx, by, used: false });
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (!at(i, j)) continue;
    if (!at(i, j - 1)) add(i, j, i + 1, j);
    if (!at(i + 1, j)) add(i + 1, j, i + 1, j + 1);
    if (!at(i, j + 1)) add(i + 1, j + 1, i, j + 1);
    if (!at(i - 1, j)) add(i, j + 1, i, j);
  }
  const loops = [];
  for (const list of out.values()) for (const e0 of list) {
    if (e0.used) continue;
    const pts = [];
    let e = e0;
    while (e && !e.used) {
      e.used = true;
      pts.push([e.ax, e.ay]);
      const nxt = (out.get(e.by * (W + 1) + e.bx) ?? []).filter((n) => !n.used);
      if (nxt.length > 1) {
        // vértice em diagonal (dois laços se tocam): segue a curva à direita para não unir os laços
        const dx = e.bx - e.ax, dy = e.by - e.ay;
        e = nxt.find((n) => n.bx - n.ax === -dy && n.by - n.ay === dx) ?? nxt[0];
      } else e = nxt[0];
    }
    if (pts.length >= 4) loops.push(simplify(pts));
  }
  return loops.filter((l) => l.length >= 3);
}

/** Remove pontos colineares e simplifica (Ramer–Douglas–Peucker) um laço fechado. */
function simplify(pts) {
  const rdp = (p, a, b, keep) => {
    let best = -1, dmax = 0;
    const [ax, ay] = p[a], [bx, by] = p[b], L = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (ay - p[i][1]) - (ax - p[i][0]) * (by - ay)) / L;
      if (d > dmax) { dmax = d; best = i; }
    }
    if (dmax > TOL) { keep[best] = 1; rdp(p, a, best, keep); rdp(p, best, b, keep); }
  };
  const n = pts.length, h = Math.floor(n / 2), p = [...pts, pts[0]], keep = new Uint8Array(n + 1);
  keep[0] = keep[h] = keep[n] = 1;
  rdp(p, 0, h, keep);
  rdp(p, h, n, keep);
  return pts.filter((_, i) => keep[i]);
}

const area = (l) => l.reduce((s, [x, y], i) => { const [u, v] = l[(i + 1) % l.length]; return s + x * v - u * y; }, 0) / 2;
function inside([x, y], l) {
  let c = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const [xi, yi] = l[i], [xj, yj] = l[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * LOGOTIPO TEKNIKE EM 3D na parede: o contorno da logo OFICIAL (símbolo, "teknike", slogan e ®) é
 * extraído da imagem e EXTRUDADO (geometria sólida de 9 cm: frente na cor da logo, laterais em verde
 * mais escuro), afastado da parede por pinos — projeta sombra na parede. Sem camadas sobrepostas nem
 * transparência: aparece igual no PC e no VR (perfil leve).
 */
export function wallLogo3D(parent, img, { x, y, z, width, pick = null, color = 0x1fae4b, sideColor = 0x12773a, emissive = 0.06, depth = DEPTH }) {
  const mk = mask(img, pick), loops = contours(mk);
  if (!loops.length) return null;
  const s = width / mk.W, ox = mk.W / 2, oy = mk.H / 2;
  const withArea = loops.map((l) => ({ l, a: area(l) }));
  const outerSign = Math.sign(withArea.reduce((p, q) => (Math.abs(q.a) > Math.abs(p.a) ? q : p)).a);
  const outers = withArea.filter((o) => Math.sign(o.a) === outerSign).map((o) => ({ ...o, holes: [] }));
  for (const h of withArea.filter((o) => Math.sign(o.a) !== outerSign)) {
    const c = h.l.reduce((p, q) => [p[0] + q[0] / h.l.length, p[1] + q[1] / h.l.length], [0, 0]);
    const host = outers.filter((o) => Math.abs(o.a) > Math.abs(h.a) && inside(c, o.l)).sort((p, q) => Math.abs(p.a) - Math.abs(q.a))[0];
    host?.holes.push(h.l);
  }
  const P = ([px, py]) => new THREE.Vector2((px - ox) * s, (oy - py) * s);
  const shapes = outers.map((o) => {
    const sh = new THREE.Shape(o.l.map(P));
    sh.holes = o.holes.map((hl) => new THREE.Path(hl.map(P)));
    return sh;
  });
  const geo = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 1 });
  const front = new THREE.MeshStandardMaterial({ name: 'logo3dFront', color, roughness: 0.4, metalness: 0.05, emissive: color, emissiveIntensity: emissive });
  const side = new THREE.MeshStandardMaterial({ name: 'logo3dSide', color: sideColor, roughness: 0.55, metalness: 0.05 });
  // grupos da ExtrudeGeometry: 0 = faces (frente e fundo), 1 = laterais
  const mesh = new THREE.Mesh(mergeGroups(geo), [front, side]);
  mesh.name = 'TeknikeLogo3D';
  mesh.position.set(x, y, z + GAP);
  mesh.castShadow = true;
  mesh.userData.noBake = true;
  parent.add(mesh);
  return mesh;
}
