import * as THREE from 'three';
import { box, boxOn, beam, V } from '../scene/Prims.js';
import { mergeStatic } from '../systems/Optimizer.js';

// Linha3D-Batatas/src/environment/Mezzanine.js (veja provenance.json): mesmas peças (piso em chapa xadrez, vigas de
// borda, pilares HEB com sapata, guarda-corpo amarelo com travessa e rodapé, escada industrial com faixa no pé).
// Adaptação: o original lê o layout fixo daquela planta; aqui recebe o plano gerado das esteiras elevadas
// (src/industrial/mezzanine.ts), com guarda-corpos e pilares já resolvidos.

const RAIL_H = 1.1;      // guarda-corpo
const DECK_T = 0.12;     // espessura do piso (grade + vigas)
const BEAM_D = 0.26;     // altura das vigas de borda

/**
 * @param {{ height: number, decks: Rect[], walkways: Rect[], stairs: Stair[], rails: [{x:number,z:number},{x:number,z:number}][], columns: {x:number,z:number}[] }} def
 * Rect = { minX, maxX, minZ, maxZ }; Stair = Rect & { axis: 'x'|'z', bottom: 'min'|'max' }
 */
export function buildMezzanine(def) {
  const root = new THREE.Group();
  root.name = 'Mezzanine';
  const H = def.height;
  for (const d of def.decks) buildDeck(root, d, H);
  for (const w of def.walkways) buildDeck(root, w, H);
  for (const c of def.columns) {
    boxOn(root, 0.15, H - 0.04 - DECK_T, 0.15, 'structure', c.x, 0, c.z);
    boxOn(root, 0.3, 0.015, 0.3, 'steelDark', c.x, 0, c.z, { cast: false });
  }
  for (const [a, b] of def.rails) rail(root, a, b, H);
  for (const s of def.stairs) buildStairs(root, s, H);
  // linha de teto (VibraFoods3D): faixas e escadas giradas, seguindo a esteira
  (def.strips ?? []).forEach((o, i) => buildStrip(root, o, H, i));
  for (const s of def.ostairs ?? []) buildOStairs(root, s, H);
  mergeStatic(root, { name: 'mezzanine' });
  root.userData.mezzanine = true;
  return root;
}

function buildDeck(r, d, H) {
  const w = d.maxX - d.minX, l = d.maxZ - d.minZ, cx = (d.minX + d.maxX) / 2, cz = (d.minZ + d.maxZ) / 2;
  box(r, w, 0.04, l, 'checkerPlate', cx, H - 0.02, cz, { cast: false });                    // piso em grade/chapa
  for (const s of [-1, 1]) {
    if (w > 0.2) box(r, w, BEAM_D, 0.12, 'structure', cx, H - 0.04 - BEAM_D / 2, cz + s * (l / 2 - 0.06)); // vigas de borda
    if (l > 0.2) box(r, 0.12, BEAM_D, l, 'structure', cx + s * (w / 2 - 0.06), H - 0.04 - BEAM_D / 2, cz);
  }
  const along = l > w;
  const n = Math.floor((along ? l : w) / 1.2);
  for (let i = 1; i < n; i++) {
    const t = -0.5 + i / n;
    if (along) box(r, w - 0.1, DECK_T * 0.8, 0.06, 'structure', cx, H - 0.1, cz + t * l, { cast: false });
    else box(r, 0.06, DECK_T * 0.8, l - 0.1, 'structure', cx + t * w, H - 0.1, cz, { cast: false });
  }
}

/** Trecho de guarda-corpo (corrimão, travessa intermediária, rodapé e montantes) entre a e b. */
function rail(root, a, b, y) {
  beam(root, V(a.x, y + RAIL_H, a.z), V(b.x, y + RAIL_H, b.z), 0.045, 0.045, 'safetyYellow', { cast: false });
  beam(root, V(a.x, y + RAIL_H / 2, a.z), V(b.x, y + RAIL_H / 2, b.z), 0.035, 0.035, 'safetyYellow', { cast: false });
  beam(root, V(a.x, y + 0.05, a.z), V(b.x, y + 0.05, b.z), 0.012, 0.1, 'safetyYellow', { cast: false });
  const len = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.round(len / 1.2));
  for (let i = 0; i <= n; i++) {
    boxOn(root, 0.045, RAIL_H, 0.045, 'safetyYellow', a.x + ((b.x - a.x) * i) / n, y, a.z + ((b.z - a.z) * i) / n, { cast: false });
  }
}

/** Escada industrial (ao longo de X ou Z): longarinas, degraus em chapa, corrimãos e faixa no pé. */
function buildStairs(r, s, H) {
  const alongZ = s.axis === 'z';
  const len = alongZ ? s.maxZ - s.minZ : s.maxX - s.minX;
  const wid = alongZ ? s.maxX - s.minX : s.maxZ - s.minZ;
  const c = alongZ ? (s.minX + s.maxX) / 2 : (s.minZ + s.maxZ) / 2;
  const foot = s.bottom === 'max' ? (alongZ ? s.maxZ : s.maxX) : (alongZ ? s.minZ : s.minX);
  const head = s.bottom === 'max' ? (alongZ ? s.minZ : s.minX) : (alongZ ? s.maxZ : s.maxX);
  const P = (u, side, y) => (alongZ ? V(c + side, y, u) : V(u, y, c + side));
  for (const sd of [-1, 1]) {
    const o = sd * (wid / 2 - 0.04);
    beam(r, P(foot, o, 0.02), P(head, o, H - 0.05), 0.08, 0.22, 'structure');
    beam(r, P(foot, o, RAIL_H), P(head, o, H + RAIL_H), 0.045, 0.045, 'safetyYellow', { cast: false });
    beam(r, P(foot, o, RAIL_H / 2), P(head, o, H + RAIL_H / 2), 0.035, 0.035, 'safetyYellow', { cast: false });
    for (let i = 0; i < 4; i++) {
      const t = i / 4, u = foot + (head - foot) * t;
      const p = P(u, o, H * t);
      boxOn(r, 0.045, RAIL_H, 0.045, 'safetyYellow', p.x, p.y, p.z, { cast: false });
    }
  }
  const steps = Math.round(H / 0.18), rise = H / steps, tread = len / steps;
  for (let i = 0; i < steps; i++) {
    const u = foot + (head - foot) * ((i + 0.5) / steps), y = rise * (i + 1);
    const p = P(u, 0, y - 0.018);
    box(r, alongZ ? wid - 0.12 : tread + 0.02, 0.035, alongZ ? tread + 0.02 : wid - 0.12, 'checkerPlate', p.x, p.y, p.z, { cast: false });
  }
  const f = P(foot + Math.sign(foot - head) * 0.35, 0, 0);
  boxOn(r, alongZ ? wid + 0.2 : 0.6, 0.012, alongZ ? 0.6 : wid + 0.2, 'hazardFloor', f.x, 0, f.z, { cast: false });
}

/** Grupo girado com origem no centro do retângulo (eixo local X = u). */
function frame(root, o, y = 0) {
  const g = new THREE.Group();
  g.position.set(o.cx, y, o.cz);
  g.rotation.y = -Math.atan2(o.uz, o.ux);
  root.add(g);
  return g;
}

/** Faixa de piso girada: chapa xadrez, vigas de borda e travessas (como buildDeck). Faixas vizinhas se sobrepõem nas
 * emendas: cada uma fica um tico mais alta que a anterior para a chapa não piscar. */
function buildStrip(root, o, H, i) {
  const g = frame(root, o), L = 2 * o.hl, W = 2 * o.hw, top = H - 0.02 + (i % 4) * 0.0015;
  box(g, L, 0.04, W, 'checkerPlate', 0, top, 0, { cast: false });
  for (const s of [-1, 1]) box(g, L, BEAM_D, 0.12, 'structure', 0, H - 0.04 - BEAM_D / 2, s * (o.hw - 0.06));
  for (const s of [-1, 1]) box(g, 0.12, BEAM_D, W - 0.24, 'structure', s * (o.hl - 0.06), H - 0.04 - BEAM_D / 2, 0);
  const n = Math.floor(L / 1.2);
  for (let k = 1; k < n; k++) box(g, 0.06, DECK_T * 0.8, W - 0.1, 'structure', -o.hl + (L * k) / n, H - 0.1, 0, { cast: false });
}

/** Escada girada (sobe no sentido de u): longarinas, degraus em chapa, corrimãos, patamar no topo e faixa no pé. */
function buildOStairs(root, s, H) {
  const g = frame(root, s), len = 2 * s.hl, wid = 2 * s.hw, foot = -s.hl, head = s.hl;
  const P = (u, side, y) => V(u, y, side);
  for (const sd of [-1, 1]) {
    const o = sd * (wid / 2 - 0.04);
    beam(g, P(foot, o, 0.02), P(head, o, H - 0.05), 0.08, 0.22, 'structure');
    beam(g, P(foot, o, RAIL_H), P(head, o, H + RAIL_H), 0.045, 0.045, 'safetyYellow', { cast: false });
    beam(g, P(foot, o, RAIL_H / 2), P(head, o, H + RAIL_H / 2), 0.035, 0.035, 'safetyYellow', { cast: false });
    for (let i = 0; i < 4; i++) { const t = i / 4; boxOn(g, 0.045, RAIL_H, 0.045, 'safetyYellow', foot + len * t, H * t, o, { cast: false }); }
  }
  const steps = Math.round(H / 0.18), rise = H / steps, tread = len / steps;
  for (let i = 0; i < steps; i++) box(g, tread + 0.02, 0.035, wid - 0.12, 'checkerPlate', foot + len * ((i + 0.5) / steps), rise * (i + 1) - 0.018, 0, { cast: false });
  box(g, 0.24, 0.04, wid, 'checkerPlate', head + 0.12, H - 0.02, 0, { cast: false });   // patamar (VibraFoods3D)
  boxOn(g, 0.6, 0.012, wid + 0.2, 'hazardFloor', foot - 0.35, 0, 0, { cast: false });
}
