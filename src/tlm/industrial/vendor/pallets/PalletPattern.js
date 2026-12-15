/**
 * Mosaico de paletização simples (camadas iguais), escolhendo a orientação que
 * acomoda mais caixas. Ordem de colocação: do lado interno do carrossel (−X local)
 * para o externo (+X, lado do robô), evitando colisão do robô com caixas já colocadas.
 *
 * Retorna { perLayer, layers, slots: [{x, y, z, yaw}] } — y = CENTRO da caixa relativo ao topo do palete.
 */
/**
 * Padrão de CAMADA explícito (PickGroup): fileiras ao longo de X (comprimento da caixa),
 * colunas ao longo de Z (largura). Mesmo arranjo usado pela mesa de camada e pela garra.
 */
export function layerPattern(rows, cols, boxSize, layers) {
  const [l, w, h] = boxSize;
  const slots = [];
  for (let layer = 0; layer < layers; layer++) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        slots.push({ x: (r - (rows - 1) / 2) * l, y: layer * h + h / 2, z: (c - (cols - 1) / 2) * w, yaw: 0 });
      }
    }
  }
  return { perLayer: rows * cols, layers, slots };
}

export function computePattern(palletL, palletW, boxSize, layers) {
  const [l, w, h] = boxSize;
  const fit = (a, b) => Math.floor(a / b + 1e-6); // evita 1.2/0.4 = 2.9999…
  const a = { nx: fit(palletL, l), nz: fit(palletW, w), bx: l, bz: w, yaw: 0 };
  const b = { nx: fit(palletL, w), nz: fit(palletW, l), bx: w, bz: l, yaw: Math.PI / 2 };
  const o = a.nx * a.nz >= b.nx * b.nz ? a : b;
  const slots = [];
  for (let layer = 0; layer < layers; layer++) {
    for (let i = 0; i < o.nx; i++) {
      for (let k = 0; k < o.nz; k++) {
        slots.push({
          x: -((o.nx - 1) * o.bx) / 2 + i * o.bx,
          y: layer * h + h / 2,
          z: -((o.nz - 1) * o.bz) / 2 + k * o.bz,
          yaw: o.yaw,
        });
      }
    }
  }
  return { perLayer: o.nx * o.nz, layers, slots };
}

/**
 * PADRÕES OFICIAIS DE CAMADA (quadro de referência). Palete no referencial local:
 * X = 1,20 m, Z = 1,00 m. Caixa: l = comprimento, w = largura; yaw 0 → comprimento ao longo de X.
 * "Cruzado": camadas ímpares giradas 180° (amarração da carga). "Colunar": camadas iguais.
 */
export const PALLET_PATTERNS = {
  '3+2': { id: '3+2', name: '3 + 2 — CRUZADO', card: 'SB 36/1', perLayer: 5, officialEfficiency: 78.0, pallet: '1200 × 1000 mm', crossed: true },
  '3x2': { id: '3x2', name: '3 × 2 — COLUNAR', card: 'SB 36', perLayer: 6, officialEfficiency: 85.8, pallet: '1200 × 1000 mm', crossed: false },
  '4+2': { id: '4+2', name: '4 + 2 — CRUZADO', card: 'SB 38', perLayer: 6, officialEfficiency: 74.2, pallet: '1200 × 1000 mm', crossed: true },
  '4+3': { id: '4+3', name: '4 + 3 — CRUZADO', card: 'SB 32', perLayer: 7, officialEfficiency: 90.5, pallet: '1000 × 1200 mm', crossed: true },
};

const PL = 1.2, PW = 1.0;
const H = Math.PI / 2;

/**
 * Slots de UMA camada {x, z, yaw} (centro da caixa) para o padrão e a caixa dados.
 * Caixas da borda RENTES às bordas do palete (1200 × 1000 mm) em todos os lados; a sobra fica em vãos
 * no meio da camada. Assim todas as camadas (inclusive as cruzadas, giradas 180°) têm o mesmo contorno.
 */
export function layerSlots(patternId, [l, w]) {
  const s = [];
  const X = PL / 2, Z = PW / 2;
  /** n posições de tamanho `size` de −half a +half: as das pontas encostam nas bordas, vãos iguais no meio */
  const spread = (n, size, half) => Array.from({ length: n }, (_, i) => (n === 1 ? 0 : -half + size / 2 + (i * (2 * half - size)) / (n - 1)));
  if (patternId === '3+2') {
    // 3 caixas de pé (comprimento ao longo de Z) na borda −Z + 2 deitadas (comprimento ao longo de X) na borda +Z
    for (const x of spread(3, w, X)) s.push({ x, z: -Z + l / 2, yaw: H });
    for (const x of spread(2, l, X)) s.push({ x, z: Z - w / 2, yaw: 0 });
  } else if (patternId === '3x2') {
    // quadro oficial: 3 caixas de pé ao longo dos 1200 mm (X) × 2 fileiras (Z), todas na mesma orientação
    for (const x of spread(3, w, X)) for (const z of spread(2, l, Z)) s.push({ x, z, yaw: H });
  } else if (patternId === '4+2' || patternId === '4+3') {
    // bloco 2 × 2 de caixas de pé (borda −X) + coluna de 2 (ou 3) caixas deitadas (borda +X)
    const n = patternId === '4+2' ? 2 : 3;
    for (let j = 0; j < 2; j++) for (const z of spread(2, l, Z)) s.push({ x: -X + w / 2 + j * w, z, yaw: H });
    for (const z of spread(n, w, Z)) s.push({ x: X - l / 2, z, yaw: 0 });
  } else {
    throw new Error(`Padrão de camada desconhecido: ${patternId}`);
  }
  return s.map((p) => ({ ...p, yaw: outwardLabelYaw(p, [l, w]) }));
}

/** Choose only a half turn. Prefer the long labelled face (+Z), then the end (+X).
 * A corner can expose two sides; the long face takes priority. Interior boxes stay unchanged.
 * Rotating a crossed layer rotates both its slots and these normals, preserving the result.
 */
function outwardLabelYaw(p, [l, w]) {
  const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw), eps = 1e-6;
  const ex = (Math.abs(cos) * l + Math.abs(sin) * w) / 2;
  const ez = (Math.abs(sin) * l + Math.abs(cos) * w) / 2;
  const edges = [];
  if (Math.abs(p.x - ex + PL / 2) < eps) edges.push([-1, 0]);
  if (Math.abs(p.x + ex - PL / 2) < eps) edges.push([1, 0]);
  if (Math.abs(p.z - ez + PW / 2) < eps) edges.push([0, -1]);
  if (Math.abs(p.z + ez - PW / 2) < eps) edges.push([0, 1]);
  for (const [nx, nz] of [[sin, cos], [cos, -sin]]) {
    if (edges.some(([x, z]) => nx * x + nz * z > 1 - eps)) return p.yaw;
    if (edges.some(([x, z]) => nx * x + nz * z < -1 + eps)) return p.yaw + Math.PI;
  }
  return p.yaw;
}

/** Dimensões ocupadas pela camada (meia-largura em X e Z) — usadas pela garra de camada. */
export function layerHalfExtents(slots, [l, w]) {
  let hx = 0, hz = 0;
  for (const p of slots) {
    const c = Math.abs(Math.cos(p.yaw)), s = Math.abs(Math.sin(p.yaw));
    const ex = (c * l + s * w) / 2, ez = (s * l + c * w) / 2;
    hx = Math.max(hx, Math.abs(p.x) + ex);
    hz = Math.max(hz, Math.abs(p.z) + ez);
  }
  return { x: hx, z: hz };
}

/**
 * Padrão de PALETE completo para um produto { sku size, pattern, layers }:
 * { perLayer, layers, slots[{x, y, z, yaw}], efficiency } — y = centro da caixa sobre o palete.
 */
export function palletPattern(patternId, size, layers) {
  const [l, w, h] = size;
  const base = layerSlots(patternId, size);
  const half = layerHalfExtents(base, size);
  if (half.x > PL / 2 + 1e-6 || half.z > PW / 2 + 1e-6) throw new Error(`Padrão ${patternId} não cabe no palete com caixa ${l}×${w}`);
  const crossed = PALLET_PATTERNS[patternId].crossed;
  const slots = [];
  for (let layer = 0; layer < layers; layer++) {
    const flip = crossed && layer % 2 === 1;
    for (const p of base) slots.push({ x: flip ? -p.x : p.x, y: layer * h + h / 2, z: flip ? -p.z : p.z, yaw: p.yaw + (flip ? Math.PI : 0) });
  }
  return { id: patternId, perLayer: base.length, layers, slots, layerSlots: base, half, efficiency: (base.length * l * w) / (PL * PW) * 100 };
}
