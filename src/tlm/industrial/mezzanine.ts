// Mezanino gerado das esteiras elevadas de um DWG Teknike Layout, como o da Linha3D-Batatas (referência):
//  - piso estrutural sob cada linha alta (sorters, entradas, coletor, linha das células);
//  - passarela de 1 m ao lado de cada trecho reto, no lado livre (fora das células, das mesas e de outras linhas);
//  - guarda-corpo amarelo nas bordas livres das passarelas, escadas até o piso nas pontas livres;
//  - pilares nos cantos e a cada ~3,6 m, desviando do que está no piso.
// Tudo sai da posição das esteiras: nada fixo por projeto. Só vale para peças do plugin (TKL_*), para não mudar
// os layouts do Miudos (esteiras de teto penduradas em tirantes).
// Linha de TETO (pendurada): só com attributes.MEZANINO = 'SIM' (opção no painel). Aí não há piso sob a esteira
// (ela continua nos tirantes): passarela ao lado, ~1 m abaixo do topo da esteira (a esteira fica na cintura), com
// escadas, guarda-corpo e pilares — como as passarelas do VibraFoods3D. 'NAO' desliga o mezanino de qualquer linha.
import * as THREE from 'three'
import type { Equipment } from '../shared/model'
import { worldPoint } from '../renderer/connect'
import { buildMezzanine } from './vendor/environment/Mezzanine.js'
import { planHanging, type OBB, type OStair } from './mezzanineHanging'
import { equipmentFootprints, hitsFootprint } from '../player/walkObstacles'

export interface Rect { minX: number; maxX: number; minZ: number; maxZ: number }
export interface Stair extends Rect { axis: 'x' | 'z'; bottom: 'min' | 'max' }
export interface XZ { x: number; z: number }
export interface MezzaninePlan { height: number; decks: Rect[]; walkways: Rect[]; stairs: Stair[]; rails: [XZ, XZ][]; columns: XZ[]; hanging?: boolean
  /** linha de teto: faixas e escadas giradas (seguem a esteira) */
  strips?: OBB[]; ostairs?: OStair[]; parts?: number }

const MIN_TOP = 1.8      // esteira com topo acima disso passa por cima de gente: precisa de mezanino
const UNDER_BELT = 0.3   // piso do mezanino fica sob a estrutura da esteira
const WALK = 1.0         // largura da passarela
const CELL = 0.1         // resolução da grade de ocupação
const COL_SPAN = 3.6, COL_MERGE = 2.0
const HANG_SPAN = 7.2, HANG_MERGE = 2.8   // passarela de linha de teto: vãos do VibraFoods3D (vigas de borda reforçadas)
const BELT_ABOVE = 1.0   // linha de teto: topo da esteira fica ~1 m acima do piso da passarela

const isTkl = (e: Equipment) => !!(e.attributes?.TKL_TIPO || e.attributes?.TKL_SPEC)
const flowTop = (e: Equipment) => e.params.height ?? 0
export const hanging = (e: Equipment) => e.attributes?.MOUNT === 'TETO'
/** Esteira que ganha mezanino: alta, plana, do plugin; as de teto só quando o usuário liga (MEZANINO = 'SIM'). */
export const elevated = (e: Equipment) => (e.type === 'conveyor' || e.type === 'curve') && e.attributes?.MEZANINO !== 'NAO' &&
  !hanging(e) && isTkl(e) &&   // linha de teto: sem mezanino (o de teto foi removido a pedido do usuário)
  !e.params.rise && e.attributes?.TKF5_TIPO !== 'TDP' && flowTop(e) >= MIN_TOP
/** Pode ter mezanino (para mostrar a opção no painel): esteira alta e plana. */
export const canHaveMezzanine = (e: Equipment) => (e.type === 'conveyor' || e.type === 'curve') && !e.params.rise && e.attributes?.TKF5_TIPO !== 'TDP' && flowTop(e) >= MIN_TOP
const dir = (yaw: number): [number, number] => [Math.cos(yaw), -Math.sin(yaw)]

/** Pontos do contorno de uma peça no piso (mundo), para caixas envolventes. */
function outline(e: Equipment): [number, number][] {
  const w = (e.params.width ?? 0.5) / 2
  if (e.type === 'curve') {
    const { radius: r = 1, angle: a = Math.PI / 2 } = e.params, sg = Math.sign(a) || 1, A = Math.abs(a), pts: [number, number][] = []
    for (let i = 0; i <= 12; i++) {
      const t = (A * i) / 12
      for (const rr of [r - w, r + w]) {
        const p = worldPoint(e, { id: '', position: [rr * Math.sin(t), 0, sg * (r - rr * Math.cos(t))], yaw: 0 })
        pts.push([p[0], p[2]])
      }
    }
    return pts
  }
  if (e.type === 'carousel') {
    const fences = (e.cell?.parts ?? []).filter(p => p.kind === 'fence')
    if (fences.length) return fences.flatMap(p => [-1, 1].map(s => {
      const q = worldPoint(e, { id: '', position: [p.position[0] + s * p.length / 2 * Math.cos(p.yaw), 0, p.position[2] - s * p.length / 2 * Math.sin(p.yaw)], yaw: 0 })
      return [q[0], q[2]] as [number, number]
    }))
  }
  const L = (e.params.length ?? 1) / 2, W = (e.params.width ?? 1) / 2
  return [[-L, -W], [L, -W], [L, W], [-L, W]].map(([x, z]) => { const p = worldPoint(e, { id: '', position: [x, 0, z], yaw: 0 }); return [p[0], p[2]] })
}
const bounds = (pts: [number, number][]): Rect => ({
  minX: Math.min(...pts.map(p => p[0])), maxX: Math.max(...pts.map(p => p[0])),
  minZ: Math.min(...pts.map(p => p[1])), maxZ: Math.max(...pts.map(p => p[1])),
})
/** Altura do topo de uma peça (para saber se uma passarela/pilar conflita com ela). */
function topOf(e: Equipment): number {
  if (e.type === 'carousel' || e.type === 'mosaic') return 99 // robô e garra: área livre até o teto
  if (e.type === 'robopac') return 3.2
  return Math.max(flowTop(e), flowTop(e) + (e.params.rise ?? 0))
}

/** Altura de baixo de uma peça: esteira suspensa ocupa só a faixa da estrutura sob o topo. */
function bottomOf(e: Equipment): number {
  if (e.type === 'conveyor' || e.type === 'curve') return e.position[1] + flowTop(e) - 0.35
  return e.position[1]
}

const FREE = 0, DECK = 1, WALKC = 2, BLOCK = 3, STAIR = 4, LINEC = 5

/** Planos de mezanino (um por altura de linha) para as esteiras elevadas do layout. */
export function planMezzanines(list: Equipment[]): MezzaninePlan[] {
  const high = list.filter(elevated)
  if (!high.length) return []
  const run = (e: Equipment) => e.type === 'curve' ? Math.abs(e.params.angle ?? 0) * (e.params.radius ?? 1) : e.params.length ?? 0
  // linha de teto primeiro: junta a ela tudo que é esteira alta encostada (merges, sorter, rampas, trechos baixos)
  const used = new Set<Equipment>(), plans: MezzaninePlan[] = []
  let rest = high.filter(hanging)
  while (rest.length) {
    const byTop = new Map<number, number>()
    for (const e of rest) { const k = Math.round(flowTop(e) * 20) / 20; byTop.set(k, (byTop.get(k) ?? 0) + run(e)) }
    const top = [...byTop].sort((a, b) => b[1] - a[1])[0][0]
    const main = rest.filter(e => Math.abs(flowTop(e) - top) <= 0.8)
    rest = rest.filter(e => !main.includes(e))
    if (main.reduce((n, e) => n + run(e), 0) < 6) continue
    // esteira da linha: alta o trecho todo (acima de 1,2 m), presa no teto ou apoiada no piso
    const belt = (e: Equipment) => (e.type === 'conveyor' || e.type === 'curve') && e.attributes?.MEZANINO !== 'NAO' && !used.has(e)
    const minTop = (e: Equipment) => Math.min(flowTop(e), flowTop(e) + (e.params.rise ?? 0))
    const group = [...main]
    for (let grew = true; grew;) {   // esteiras altas encostadas na linha (até 1,5 m), em cadeia
      grew = false
      for (const e of list) {
        if (group.includes(e) || !belt(e) || minTop(e) < 1.2) continue
        const r = pad(bounds(outline(e)), 1.5)
        if (group.some(g => overlaps(r, bounds(outline(g))))) { group.push(e); grew = true }
      }
    }
    for (const e of group) used.add(e)
    rest = rest.filter(e => !used.has(e))
    plans.push(planHangLevel(group, top, list))
  }
  const levels = new Map<number, Equipment[]>()
  for (const e of high.filter(q => !hanging(q) && !used.has(q))) { const k = Math.round(flowTop(e) * 4) / 4; levels.set(k, [...(levels.get(k) ?? []), e]) }
  // linha de teto: alturas parecidas (até 0,8 m de diferença: trechos de subida/descida) são a mesma passarela;
  // grupo com menos de 6 m de esteira (peça solta) não ganha mezanino próprio
  return [...plans, ...[...levels.values()].map(group => planLevel(group, list))]
}

/** Linha de teto: plataforma contínua de faixas giradas (mezzanineHanging), piso ~1 m abaixo do topo da esteira. */
function planHangLevel(group: Equipment[], top: number, all: Equipment[]): MezzaninePlan {
  // piso ~1 m abaixo da linha principal, e 0,6 m abaixo das esteiras planas perto dessa altura (não bate na estrutura)
  const near = group.filter(e => !e.params.rise && Math.abs(flowTop(e) - top) <= 0.8)
  const H = Math.max(1.5, Math.min(top - BELT_ABOVE, Math.min(...near.map(flowTop)) - 0.6))
  // piso sob a esteira só onde ela passa acima dele (0,55 a 1,6 m); rampas e trechos baixos: só as passarelas laterais
  const lanes = new Set(group.filter(e => e.params.rise || flowTop(e) - H < 0.55 || flowTop(e) - H > 1.6))
  const others = all.filter(e => !group.includes(e) && e.type !== 'model' && e.type !== 'vehicle').map(e => ({ e, r: bounds(outline(e)) }))
  const tall = others.filter(({ e }) => topOf(e) > H - 0.4 && bottomOf(e) < H + 2).map(q => q.r)
  const floor = others.filter(({ e }) => bottomOf(e) < H + 1.9).map(q => q.r)
  const ground = others.filter(({ e }) => bottomOf(e) < H).map(q => q.r)
  const p = planHanging(group, H, tall, floor, ground, lanes)
  return { height: H, decks: [], walkways: [], stairs: [], rails: p.rails, columns: p.columns, hanging: true, strips: p.strips, ostairs: p.ostairs, parts: p.parts }
}

function planLevel(group: Equipment[], all: Equipment[]): MezzaninePlan {
  const hang = group.every(hanging)
  // linha de teto: altura da maior parte da linha (metros de esteira em cada altura), não a do trecho mais baixo
  const byTop = new Map<number, number>()
  for (const e of group) { const k = Math.round(flowTop(e) * 20) / 20; byTop.set(k, (byTop.get(k) ?? 0) + (e.params.length ?? 1)) }
  const top = hang ? [...byTop].sort((a, b) => b[1] - a[1])[0][0] : Math.min(...group.map(flowTop)), H = hang ? Math.max(1.5, top - BELT_ABOVE) : Math.max(1.5, top - UNDER_BELT)
  const LINE = DECK   // piso sob a linha (na de teto, a esteira fica nos tirantes ~0,65 m acima dele)
  const isLine = (c: number) => c === DECK || c === LINEC
  const boxes = group.map(e => ({ e, r: bounds(outline(e)) }))
  const span = boxes.reduce((a, b) => ({ minX: Math.min(a.minX, b.r.minX), maxX: Math.max(a.maxX, b.r.maxX), minZ: Math.min(a.minZ, b.r.minZ), maxZ: Math.max(a.maxZ, b.r.maxZ) }), { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity })
  const margin = WALK + H * 1.3 + 1, x0 = span.minX - margin, z0 = span.minZ - margin
  const nx = Math.ceil((span.maxX - span.minX + 2 * margin) / CELL), nz = Math.ceil((span.maxZ - span.minZ + 2 * margin) / CELL)
  const grid = new Uint8Array(nx * nz)
  const ix = (x: number) => Math.floor((x - x0) / CELL), iz = (z: number) => Math.floor((z - z0) / CELL)
  const fill = (r: Rect, v: number, only?: (c: number) => boolean) => {
    for (let j = Math.max(0, iz(r.minZ + 1e-6)); j <= Math.min(nz - 1, iz(r.maxZ - 1e-6)); j++)
      for (let i = Math.max(0, ix(r.minX + 1e-6)); i <= Math.min(nx - 1, ix(r.maxX - 1e-6)); i++)
        if (!only || only(grid[j * nx + i])) grid[j * nx + i] = v
  }
  // retângulo alinhado à grade (para fora): passarela começa exatamente onde o piso da linha termina
  const snap = (r: Rect): Rect => ({ minX: x0 + Math.floor((r.minX - x0) / CELL + 1e-6) * CELL, maxX: x0 + Math.ceil((r.maxX - x0) / CELL - 1e-6) * CELL,
    minZ: z0 + Math.floor((r.minZ - z0) / CELL + 1e-6) * CELL, maxZ: z0 + Math.ceil((r.maxZ - z0) / CELL - 1e-6) * CELL })
  const count = (r: Rect, ok: (c: number) => boolean) => {
    let n = 0, good = 0
    for (let j = iz(r.minZ + 1e-6); j <= iz(r.maxZ - 1e-6); j++) for (let i = ix(r.minX + 1e-6); i <= ix(r.maxX - 1e-6); i++) {
      n++; if (i >= 0 && j >= 0 && i < nx && j < nz && ok(grid[j * nx + i])) good++
    }
    return n ? good / n : 0
  }
  // 1. o que já ocupa o espaço: outras peças cuja altura invade o mezanino (células, mesas, linhas de outro nível)
  const others = all.filter(e => !group.includes(e) && e.type !== 'model' && e.type !== 'vehicle')
  const allBoxes = others.map(e => ({ e, r: bounds(outline(e)) }))
  for (const { e, r } of allBoxes) if (topOf(e) > H - 0.4 && bottomOf(e) < H + 2) fill(pad(r, 0.15), BLOCK)
  // o que está no caminho de escadas e pilares (do piso até a cabeça de quem chega lá em cima)
  const floorBoxes = allBoxes.filter(({ e }) => bottomOf(e) < H + 1.9)
  // 2. piso estrutural sob as linhas (curvas pelo contorno real, em células)
  for (const { e } of boxes) {
    if (e.type === 'curve') {
      const pts = outline(e) // pares (interno, externo) ao longo do arco: cada quadrilátero vira um pedaço de piso
      for (let k = 0; k + 2 < pts.length; k += 2) fill(snap(pad(bounds(pts.slice(k, k + 4)), 0.12)), LINE)
    } else fill(snap(pad(bounds(outline(e)), 0.12)), LINE)
  }
  const stairs: Stair[] = []
  const run = Math.max(2.4, H * 1.3)
  if (hang) planHangingWalk()
  else {
  // 3. passarela de 1 m ao lado de cada reta alinhada aos eixos, no lado mais livre
  const strips: { r: Rect; axis: 'x' | 'z'; e: Equipment }[] = []
  for (const { e, r } of boxes) {
    if (e.type !== 'conveyor' || (e.params.length ?? 0) < 0.9) continue
    const [dx, dz] = dir(e.yaw)
    const axis: 'x' | 'z' | null = Math.abs(dx) > 0.99 ? 'x' : Math.abs(dz) > 0.99 ? 'z' : null
    if (!axis) continue
    const d = snap(pad(r, 0.12))
    const sides: Rect[] = axis === 'x'
      ? [{ ...d, minZ: d.maxZ, maxZ: d.maxZ + WALK }, { ...d, maxZ: d.minZ, minZ: d.minZ - WALK }]
      : [{ ...d, minX: d.maxX, maxX: d.maxX + WALK }, { ...d, maxX: d.minX, minX: d.minX - WALK }]
    const scored = sides.map(s => ({ s, free: count(s, c => c === FREE || c === WALKC) })).sort((a, b) => b.free - a.free)
    if (scored[0].free < 0.97) continue
    fill(scored[0].s, WALKC, c => c === FREE)
    strips.push({ r: scored[0].s, axis, e })
  }
  // 3b. cantos das curvas: a passarela contorna a curva por fora, ligando as retas vizinhas
  for (const { e, r } of boxes) {
    if (e.type !== 'curve') continue
    const area = pad(r, WALK + 0.15)
    for (let pass = 0; pass < Math.ceil(WALK / CELL) + 2; pass++) {
      const add: number[] = []
      for (let j = Math.max(1, iz(area.minZ)); j <= Math.min(nz - 2, iz(area.maxZ)); j++) for (let i = Math.max(1, ix(area.minX)); i <= Math.min(nx - 2, ix(area.maxX)); i++) {
        const k = j * nx + i
        if (grid[k] !== FREE) continue
        const nb = [grid[k - 1], grid[k + 1], grid[k - nx], grid[k + nx]]
        if (nb.filter(c => c === WALKC).length >= 2 || (nb.includes(WALKC) && nb.some(isLine))) add.push(k)
      }
      if (!add.length) break
      for (const k of add) grid[k] = WALKC
    }
  }
  // 4. escadas: nas pontas das passarelas, seguindo o eixo da linha, onde o piso estiver livre até o pé
  // passarelas ligadas entre si formam um conjunto; cada conjunto precisa de pelo menos uma escada
  const comp = new Int32Array(nx * nz).fill(-1)
  let comps = 0
  for (let k0 = 0; k0 < grid.length; k0++) {
    if (grid[k0] !== WALKC || comp[k0] >= 0) continue
    const stack = [k0]; comp[k0] = comps
    while (stack.length) {
      const k = stack.pop()!, i = k % nx
      for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) if (n >= 0 && n < grid.length && grid[n] === WALKC && comp[n] < 0) { comp[n] = comps; stack.push(n) }
    }
    comps++
  }
  const compOf = (r: Rect) => comp[Math.min(nz - 1, Math.max(0, iz((r.minZ + r.maxZ) / 2))) * nx + Math.min(nx - 1, Math.max(0, ix((r.minX + r.maxX) / 2)))]
  const usable = (st: Rect) => count(st, c => c === FREE) >= 1 && !floorBoxes.some(({ r }) => overlaps(r, pad(st, 0.3)))
  const cands: { st: Stair; c: number; side: boolean }[] = []
  for (const s of strips) {
    const c = compOf(s.r)
    if (c < 0) continue
    for (const end of ['min', 'max'] as const) {
      // na ponta da passarela, seguindo a linha (a passarela não pode continuar dali)
      const st: Stair = s.axis === 'x'
        ? { minZ: s.r.minZ, maxZ: s.r.maxZ, minX: end === 'max' ? s.r.maxX : s.r.minX - run, maxX: end === 'max' ? s.r.maxX + run : s.r.minX, axis: 'x', bottom: end }
        : { minX: s.r.minX, maxX: s.r.maxX, minZ: end === 'max' ? s.r.maxZ : s.r.minZ - run, maxZ: end === 'max' ? s.r.maxZ + run : s.r.minZ, axis: 'z', bottom: end }
      const tip = s.axis === 'x' ? { ...st, minX: end === 'max' ? st.minX : st.maxX - CELL * 2, maxX: end === 'max' ? st.minX + CELL * 2 : st.maxX } : { ...st, minZ: end === 'max' ? st.minZ : st.maxZ - CELL * 2, maxZ: end === 'max' ? st.minZ + CELL * 2 : st.maxZ }
      if (count(tip, q => q === WALKC) <= 0.1 && usable(st)) cands.push({ st, c, side: false })
      // ou encostada na lateral livre, descendo para a ponta (como a ESC-04 da referência)
      const len = s.axis === 'x' ? s.r.maxX - s.r.minX : s.r.maxZ - s.r.minZ
      if (len < run + 0.2) continue
      const lineSide = s.axis === 'x' ? (count({ ...s.r, minZ: s.r.minZ - CELL, maxZ: s.r.minZ }, isLine) > 0.5 ? 1 : -1) : (count({ ...s.r, minX: s.r.minX - CELL, maxX: s.r.minX }, isLine) > 0.5 ? 1 : -1)
      const off = lineSide > 0 ? 'max' : 'min' // lado da passarela oposto à linha
      const side: Stair = s.axis === 'x'
        ? { minX: end === 'max' ? s.r.maxX - run : s.r.minX, maxX: end === 'max' ? s.r.maxX : s.r.minX + run, minZ: off === 'max' ? s.r.maxZ : s.r.minZ - WALK, maxZ: off === 'max' ? s.r.maxZ + WALK : s.r.minZ, axis: 'x', bottom: end === 'max' ? 'min' : 'max' }
        : { minZ: end === 'max' ? s.r.maxZ - run : s.r.minZ, maxZ: end === 'max' ? s.r.maxZ : s.r.minZ + run, minX: off === 'max' ? s.r.maxX : s.r.minX - WALK, maxX: off === 'max' ? s.r.maxX + WALK : s.r.minX, axis: 'z', bottom: end === 'max' ? 'min' : 'max' }
      if (usable(side)) cands.push({ st: side, c, side: true })
    }
  }
  const mid = (r: Rect) => [(r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2]
  for (let c = 0; c < comps; c++) {
    const mine = cands.filter(q => q.c === c && !stairs.some(s => overlaps(s, pad(q.st, 0.2))))
    // preferência: escada na ponta; lateral só se não houver ponta livre
    const pool = mine.some(q => !q.side) ? mine.filter(q => !q.side) : mine
    if (!pool.length) continue
    const first = pool.reduce((a, b) => (mid(a.st)[0] + mid(a.st)[1] <= mid(b.st)[0] + mid(b.st)[1] ? a : b)).st
    stairs.push(first)
    // conjunto comprido: segunda escada (rota de fuga) na ponta mais distante
    const far = mine.filter(q => !overlaps(q.st, pad(first, 0.2))).sort((a, b) => dist(mid(b.st), mid(first)) - dist(mid(a.st), mid(first)))[0]
    if (far && dist(mid(far.st), mid(first)) > 15) stairs.push(far.st)
  }
  }
  for (const s of stairs) fill(s, STAIR)

  /** Linha de teto (estilo VibraFoods3D): plataforma contínua acompanhando a linha inteira — o piso sob a esteira
   * mais 1 m de passarela em volta, inclusive nas curvas — e escadas só nas pontas de cada plataforma (as duas mais
   * distantes entre si; uma só se a plataforma for curta), saindo da borda livre para o piso. */
  function planHangingWalk() {
    const R = Math.round(WALK / CELL), disk: number[][] = []
    for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) if (di * di + dj * dj <= R * R) disk.push([di, dj])
    const lineCells: number[] = []
    for (let k = 0; k < grid.length; k++) if (grid[k] === DECK) lineCells.push(k)
    for (const k of lineCells) {
      const i = k % nx, j = (k - i) / nx
      for (const [di, dj] of disk) {
        const a = i + di, b = j + dj
        if (a < 0 || b < 0 || a >= nx || b >= nz) continue
        if (grid[b * nx + a] === FREE) grid[b * nx + a] = WALKC
      }
    }
    // retalhos soltos (passarela presa entre bloqueios, < 1,5 m²) somem
    const seen = new Uint8Array(grid.length), comps: number[][] = []
    for (let k0 = 0; k0 < grid.length; k0++) {
      if (seen[k0] || (grid[k0] !== WALKC && grid[k0] !== DECK)) continue
      const list = [k0], stack = [k0]; seen[k0] = 1
      while (stack.length) {
        const k = stack.pop()!, i = k % nx
        for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) if (n >= 0 && n < grid.length && !seen[n] && (grid[n] === WALKC || grid[n] === DECK)) { seen[n] = 1; stack.push(n); list.push(n) }
      }
      if (list.length * CELL * CELL < 1.5) { for (const k of list) if (grid[k] === WALKC) grid[k] = FREE } else comps.push(list)
    }
    // escadas: perpendiculares à borda livre da passarela, descendo para fora, com o vão até o pé livre
    const W = Math.round(WALK / CELL), stairCells = Math.round(run / CELL)
    const free = (i0: number, j0: number, i1: number, j1: number) => {
      for (let j = Math.min(j0, j1); j <= Math.max(j0, j1); j++) for (let i = Math.min(i0, i1); i <= Math.max(i0, i1); i++) if (i < 0 || j < 0 || i >= nx || j >= nz || grid[j * nx + i] !== FREE) return false
      return true
    }
    for (const list of comps) {
      const cand: { st: Stair; x: number; z: number }[] = []
      const isW = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < nz && grid[j * nx + i] === WALKC
      for (const k of list) {
        if (grid[k] !== WALKC) continue
        const i = k % nx, j = (k - i) / nx
        if ((i + j) % 3) continue   // amostra a borda (passo de 0,3 m)
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (isW(i + di, j + dj)) continue   // não é borda nesse sentido
          // degrau de largura W ao longo da borda: as W células da borda têm de ser passarela, e o vão para fora livre
          const ti = dj !== 0 ? 1 : 0, tj = di !== 0 ? 1 : 0
          let ok = true
          for (let t = 0; t < W && ok; t++) ok = isW(i + ti * t, j + tj * t) && !isW(i + ti * t + di, j + tj * t + dj)
          if (!ok) continue
          const a0 = i + di, b0 = j + dj, a1 = i + di * stairCells + ti * (W - 1), b1 = j + dj * stairCells + tj * (W - 1)
          if (!free(a0, b0, a1, b1)) continue
          const r: Rect = { minX: x0 + Math.min(a0, a1) * CELL, maxX: x0 + (Math.max(a0, a1) + 1) * CELL, minZ: z0 + Math.min(b0, b1) * CELL, maxZ: z0 + (Math.max(b0, b1) + 1) * CELL }
          if (floorBoxes.some(({ r: q }) => overlaps(q, pad(r, 0.3)))) continue
          const st: Stair = { ...r, axis: di ? 'x' : 'z', bottom: (di || dj) > 0 ? 'max' : 'min' }
          cand.push({ st, x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2 })
        }
      }
      if (!cand.length) continue
      // as duas escadas mais distantes entre si (pontas da plataforma); uma só se ela for curta
      let best: [number, number] = [0, 0], dmax = -1
      for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
        const d = Math.hypot(cand[a].x - cand[b].x, cand[a].z - cand[b].z)
        if (d > dmax) { dmax = d; best = [a, b] }
      }
      stairs.push(cand[best[0]].st)
      if (dmax > 12) stairs.push(cand[best[1]].st)
      for (const s of stairs) fill(s, STAIR)
    }
  }
  // 5. retângulos (decomposição gulosa da grade) e guarda-corpos nas bordas livres das passarelas
  const decks = rects(grid, nx, nz, DECK, x0, z0), walkways = rects(grid, nx, nz, WALKC, x0, z0)
  const rails: [XZ, XZ][] = []
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= nx || j >= nz ? FREE : grid[j * nx + i])
  const open = (c: number) => c === FREE || c === BLOCK
  // bordas horizontais (constante em z) e verticais (constante em x), juntando células vizinhas
  for (let j = 0; j <= nz; j++) for (const below of [true, false]) {
    let start = -1
    for (let i = 0; i <= nx; i++) {
      const on = i < nx && (below ? at(i, j - 1) === WALKC && open(at(i, j)) : at(i, j) === WALKC && open(at(i, j - 1)))
      if (on && start < 0) start = i
      if (!on && start >= 0) {
        if (i - start >= 3) { const z = z0 + j * CELL + (below ? -0.03 : 0.03); rails.push([{ x: x0 + start * CELL, z }, { x: x0 + i * CELL, z }]) }
        start = -1
      }
    }
  }
  for (let i = 0; i <= nx; i++) for (const left of [true, false]) {
    let start = -1
    for (let j = 0; j <= nz; j++) {
      const on = j < nz && (left ? at(i - 1, j) === WALKC && open(at(i, j)) : at(i, j) === WALKC && open(at(i - 1, j)))
      if (on && start < 0) start = j
      if (!on && start >= 0) {
        if (j - start >= 3) { const x = x0 + i * CELL + (left ? -0.03 : 0.03); rails.push([{ x, z: z0 + start * CELL }, { x, z: z0 + j * CELL }]) }
        start = -1
      }
    }
  }
  // 6. pilares: cantos e vãos de ~3,6 m de cada retângulo; não caem sobre o que está no piso
  const columns: XZ[] = []
  const colBoxes = floorBoxes.filter(({ e }) => bottomOf(e) < H)   // pilar vai do piso ao mezanino
  const blocked = (x: number, z: number) => colBoxes.some(({ r }) => x > r.minX - 0.2 && x < r.maxX + 0.2 && z > r.minZ - 0.2 && z < r.maxZ + 0.2) ||
    stairs.some(s => x > s.minX - 0.1 && x < s.maxX + 0.1 && z > s.minZ - 0.1 && z < s.maxZ + 0.1)
  const candidates: { x: number; z: number; corner: boolean; ax: number; az: number; r: Rect }[] = []
  for (const r of [...walkways, ...decks]) {
    const w = r.maxX - r.minX, l = r.maxZ - r.minZ
    if (w < 0.25 || l < 0.25) continue
    const along = l > w, len = along ? l : w, k = Math.max(1, Math.round(len / (hang ? HANG_SPAN : COL_SPAN)))
    for (let i = 0; i <= k; i++) {
      const t = -0.5 + i / k, mx = (r.minX + r.maxX) / 2, mz = (r.minZ + r.maxZ) / 2
      for (const s of [-1, 1]) {
        const x = along ? mx + s * (w / 2 - 0.1) : mx + t * (w - 0.2), z = along ? mz + t * (l - 0.2) : mz + s * (l / 2 - 0.1)
        candidates.push({ x, z, corner: i === 0 || i === k, ax: along ? 0 : 1, az: along ? 1 : 0, r })
      }
    }
  }
  for (const c of [...candidates.filter(c => c.corner), ...candidates.filter(c => !c.corner)]) {
    let { x, z } = c
    if (blocked(x, z)) {
      const off = [0.6, -0.6, 1.2, -1.2, 1.8, -1.8].find(o => { const px = x + c.ax * o, pz = z + c.az * o; return px >= c.r.minX && px <= c.r.maxX && pz >= c.r.minZ && pz <= c.r.maxZ && !blocked(px, pz) })
      if (off === undefined) continue
      x += c.ax * off; z += c.az * off
    }
    if (columns.some(p => Math.hypot(p.x - x, p.z - z) < (hang ? HANG_MERGE : COL_MERGE))) continue
    columns.push({ x, z })
  }
  return { height: H, decks, walkways, stairs, rails, columns, hanging: hang }
}

const pad = (r: Rect, d: number): Rect => ({ minX: r.minX - d, maxX: r.maxX + d, minZ: r.minZ - d, maxZ: r.maxZ + d })
const overlaps = (a: Rect, b: Rect) => a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Decomposição gulosa: trechos de linha com o mesmo valor, empilhados enquanto a linha seguinte repete o trecho. */
function rects(grid: Uint8Array, nx: number, nz: number, v: number, x0: number, z0: number): Rect[] {
  const used = new Uint8Array(grid.length), out: Rect[] = []
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i
    if (grid[k] !== v || used[k]) continue
    let i1 = i
    while (i1 + 1 < nx && grid[j * nx + i1 + 1] === v && !used[j * nx + i1 + 1]) i1++
    let j1 = j
    for (;;) {
      if (j1 + 1 >= nz) break
      let ok = true
      for (let q = i; q <= i1 && ok; q++) ok = grid[(j1 + 1) * nx + q] === v && !used[(j1 + 1) * nx + q]
      if (!ok) break
      j1++
    }
    for (let jj = j; jj <= j1; jj++) for (let q = i; q <= i1; q++) used[jj * nx + q] = 1
    out.push({ minX: x0 + i * CELL, maxX: x0 + (i1 + 1) * CELL, minZ: z0 + j * CELL, maxZ: z0 + (j1 + 1) * CELL })
  }
  return out
}

/** Grupo 3D com todos os mezaninos do layout (null se não houver linha elevada do plugin). */
export function buildMezzanines(list: Equipment[]): THREE.Group | null {
  const plans = planMezzanines(list), placed = list.filter(isMezzanineEquipment)
  if (!plans.length && !placed.length) return null
  const g = new THREE.Group()
  g.name = 'mezaninos'
  for (const p of plans) g.add(buildMezzanine(p))
  for (const e of placed) g.add(buildMezzanine({ height: e.position[1] + (e.params.height ?? 2.5), decks: [], walkways: [], stairs: [], columns: [], rails: mezzanineRails(e, list) }))
  return g
}

/** Chave que muda só quando algo que define o mezanino muda (posição/medidas das peças). */
export function mezzanineKey(list: Equipment[]): string {
  if (!list.some(e => elevated(e) || isMezzanineEquipment(e))) return ''
  return JSON.stringify(list.filter(e => e.type !== 'model' && e.type !== 'vehicle').map(e => [e.type, e.position, e.yaw, e.params.length, e.params.width, e.params.height, e.params.rise, e.params.radius, e.params.angle, e.attributes?.MOUNT, e.attributes?.MEZANINO, e.attributes?.MACHINE, e.attributes?.STAIRS, e.attributes?.STAIR_X, e.cell?.parts.length]))
}

// ---------- mezanino como equipamento (machine MEZANINO): retângulo editável com escadas ----------
export const isMezzanineEquipment = (e: Pick<Equipment, 'type' | 'attributes'>) => e.type === 'machine' && e.attributes?.MACHINE === 'MEZANINO'
const STAIR_W = 1.0
/** Plano no referencial do equipamento (origem no centro, X = comprimento, Z = largura). Escadas descem pelo lado +Z,
 * uma perto de cada ponta (só uma se o mezanino for curto); STAIRS = 0/1/2 força a quantidade. */
export function mezzanineLocalPlan(L: number, W: number, H: number, stairs = L > 12 ? 2 : 1, at?: number[]): MezzaninePlan {
  const run = Math.max(1.2, (H / 0.18) * 0.25)
  const lim = (x: number) => Math.max(-L / 2 + STAIR_W / 2, Math.min(L / 2 - STAIR_W / 2, x))
  const xs = (at?.length ? at.slice(0, Math.max(0, stairs)) : stairs <= 0 ? [] : stairs === 1 ? [-L / 2 + 1.2] : [-L / 2 + 1.2, L / 2 - 1.2]).map(lim)
  const ostairs: OStair[] = xs.map(x => ({ cx: x, cz: W / 2 + run / 2, ux: 0, uz: -1, hl: run / 2, hw: STAIR_W / 2 }))
  const a = { x: -L / 2, z: -W / 2 }, b = { x: L / 2, z: -W / 2 }, c = { x: L / 2, z: W / 2 }, d = { x: -L / 2, z: W / 2 }
  const rails: [XZ, XZ][] = [[a, b], [b, c], [a, d]]
  // lado das escadas: guarda-corpo com vão na chegada de cada escada
  let x0 = -L / 2
  for (const x of [...xs].sort((p, q) => p - q)) { if (x - STAIR_W / 2 - x0 > 0.2) rails.push([{ x: x0, z: W / 2 }, { x: x - STAIR_W / 2, z: W / 2 }]); x0 = x + STAIR_W / 2 }
  if (L / 2 - x0 > 0.2) rails.push([{ x: x0, z: W / 2 }, { x: L / 2, z: W / 2 }])
  const columns: XZ[] = [], nx = Math.max(1, Math.ceil(L / COL_SPAN)), nz = Math.max(1, Math.ceil(W / COL_SPAN))
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) columns.push({ x: -L / 2 + 0.1 + ((L - 0.2) * i) / nx, z: -W / 2 + 0.1 + ((W - 0.2) * j) / nz })
  return { height: H, decks: [{ minX: -L / 2, maxX: L / 2, minZ: -W / 2, maxZ: W / 2 }], walkways: [], stairs: [], rails, columns, ostairs }
}
const mezzDims = (e: Equipment) => {
  const s = Number(e.attributes?.STAIRS)
  // STAIR_X: posição de cada escada ao longo do comprimento (m, a partir do centro), quando o lado da frente tem obstáculo
  const at = (e.attributes?.STAIR_X ?? '').split(',').map(v => parseFloat(v)).filter(Number.isFinite)
  return [e.params.length ?? 12, e.params.width ?? 6, e.params.height ?? 2.5, Number.isFinite(s) && e.attributes?.STAIRS !== undefined ? s : undefined, at] as const
}
export function buildMezzanineEquipment(e: Equipment): THREE.Object3D {
  const [L, W, H, n, at] = mezzDims(e)
  // guarda-corpo fica fora: depende das esteiras em volta (vãos onde elas cruzam a borda), vem de buildMezzanines
  return buildMezzanine({ ...mezzanineLocalPlan(L, W, H, n ?? (at.length || undefined), at), rails: [] })
}
/** O mesmo plano no mundo (para andar em cima no modo Caminhar). */
export function mezzanineWorldPlan(e: Equipment): MezzaninePlan {
  const [L, W, H, n, at] = mezzDims(e), p = mezzanineLocalPlan(L, W, H, n ?? (at.length || undefined), at)
  const cs = Math.cos(e.yaw), sn = Math.sin(e.yaw)
  const pt = (x: number, z: number): XZ => ({ x: e.position[0] + x * cs + z * sn, z: e.position[2] - x * sn + z * cs })
  const vec = (x: number, z: number) => ({ ux: x * cs + z * sn, uz: -x * sn + z * cs })
  const c = pt(0, 0)
  return { height: e.position[1] + H, decks: [], walkways: [], stairs: [], rails: p.rails.map(([a, b]) => [pt(a.x, a.z), pt(b.x, b.z)]),
    columns: p.columns.map(q => pt(q.x, q.z)),
    strips: [{ cx: c.x, cz: c.z, ...vec(1, 0), hl: L / 2, hw: W / 2 }],
    ostairs: (p.ostairs ?? []).map(s => { const q = pt(s.cx, s.cz); return { cx: q.x, cz: q.z, ...vec(s.ux, s.uz), hl: s.hl, hw: s.hw } }) }
}
/** Guarda-corpo do mezanino colocado, com vão onde uma esteira cruza a borda (a caixa não pode bater no corrimão). */
export function mezzanineRails(e: Equipment, list: Equipment[]): [XZ, XZ][] {
  const plan = mezzanineWorldPlan(e), H = plan.height, top = H + 1.15
  const belts = equipmentFootprints(list.filter(q => q.type === 'conveyor' || q.type === 'curve' || q.type === 'elevator'), () => undefined)
    .filter(f => (f.bottom ?? 0) < top && (f.top ?? 99) > H - 0.05)
  const out: [XZ, XZ][] = []
  for (const [a, b] of plan.rails) {
    const len = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(len / 0.05))
    const at = (t: number): XZ => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })
    let start: number | null = null
    for (let i = 0; i <= n; i++) {
      const p = at(i / n), free = !belts.some(f => hitsFootprint(f, p.x, p.z, 0.1))
      if (free && start === null) start = i / n
      if ((!free || i === n) && start !== null) {
        const end = free ? 1 : (i - 1) / n
        if ((end - start) * len >= 0.3) out.push([at(start), at(end)])
        start = null
      }
    }
  }
  return out
}
/** Tudo onde dá para subir: mezaninos gerados das linhas elevadas e os mezaninos colocados no projeto. */
export const walkPlans = (list: Equipment[]) => [...planMezzanines(list), ...list.filter(isMezzanineEquipment).map(mezzanineWorldPlan)]
