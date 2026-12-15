// Mezanino de linha de TETO (estilo VibraFoods3D): uma plataforma contínua que acompanha a linha inteira — piso sob a
// esteira (ela continua nos tirantes, ~0,65 m acima dele) e 1 m de passarela de cada lado — feita de faixas que seguem
// cada esteira no ângulo dela (retas, diagonais e curvas em gomos). As faixas se emendam: dá para andar a linha toda.
// Guarda-corpo nas bordas livres, escadas nas duas pontas da plataforma e pilares a cada ~7,2 m.
import type { Equipment } from '../shared/model'
import { worldPoint } from '../renderer/connect'

/** Retângulo girado no piso: centro, eixo u (unitário), meias medidas ao longo de u (hl) e na transversal (hw). */
export interface OBB { cx: number; cz: number; ux: number; uz: number; hl: number; hw: number; src?: string }
/** Escada girada: sobe no sentido de u (pé em centro − u·hl, topo em centro + u·hl). */
export type OStair = OBB
export interface XZ { x: number; z: number }
export interface HangingPlan { height: number; strips: OBB[]; ostairs: OStair[]; rails: [XZ, XZ][]; columns: XZ[]; parts: number }
interface Rect { minX: number; maxX: number; minZ: number; maxZ: number }

const WALK = 1.0, GAP = 0.12, STAIR_W = 1.0, COL_SPAN = 7.2, COL_MERGE = 2.8

export function inside(o: OBB, x: number, z: number, grow = 0) {
  const dx = x - o.cx, dz = z - o.cz
  return Math.abs(dx * o.ux + dz * o.uz) <= o.hl + grow && Math.abs(-dx * o.uz + dz * o.ux) <= o.hw + grow
}
/** Ponto do retângulo em coordenadas locais (a ao longo de u, b na transversal). */
const at = (o: OBB, a: number, b: number): XZ => ({ x: o.cx + o.ux * a - o.uz * b, z: o.cz + o.uz * a + o.ux * b })

/** Faixas de uma esteira: reta = uma; curva = gomos de até 15°. Largura = esteira + folga + passarela dos dois lados. */
function stripsOf(e: Equipment, lanes: boolean): OBB[] {
  const full = stripsFull(e)
  if (!lanes) return full
  // só as passarelas dos dois lados (a esteira passa abaixo/acima do piso, ou sobe/desce): faixa de 1 m de cada lado
  const bw = (e.params.width ?? 0.5) / 2 + GAP
  return full.flatMap(o => [-1, 1].map(s => ({ ...o, cx: o.cx - o.uz * s * (bw + WALK / 2), cz: o.cz + o.ux * s * (bw + WALK / 2), hw: WALK / 2 })))
}
function stripsFull(e: Equipment): OBB[] {
  const half = (e.params.width ?? 0.5) / 2 + GAP + WALK
  if (e.type === 'curve') {
    const r = e.params.radius ?? 1, A = Math.abs(e.params.angle ?? Math.PI / 2), sg = Math.sign(e.params.angle ?? 1) || 1
    const n = Math.max(1, Math.ceil(A / (Math.PI / 12))), out: OBB[] = []
    const p = (t: number) => { const q = worldPoint(e, { id: '', position: [r * Math.sin(t), 0, sg * r * (1 - Math.cos(t))], yaw: 0 }); return { x: q[0], z: q[2] } }
    for (let i = 0; i < n; i++) {
      const a = p((A * i) / n), b = p((A * (i + 1)) / n), len = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6
      // gomo um pouco mais comprido que a corda: cobre a cunha de fora entre gomos vizinhos
      out.push({ cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, hl: len / 2 + half * Math.tan(A / n / 2) + 0.02, hw: half })
    }
    return out
  }
  const L = e.params.length ?? 1
  return [{ cx: e.position[0], cz: e.position[2], ux: Math.cos(e.yaw), uz: -Math.sin(e.yaw), hl: L / 2, hw: half }]
}

/**
 * @param group  esteiras de teto da linha (mesma altura)
 * @param H      altura do piso da plataforma
 * @param tall   caixas (mundo) do que ocupa a altura da plataforma (túnel, máquinas altas, outras linhas): a faixa é
 *               cortada ali
 * @param floor  caixas do que está no piso no caminho de escadas (até a cabeça de quem chega lá em cima)
 * @param ground caixas do que está no piso onde não pode cair pilar
 */
export function planHanging(group: Equipment[], H: number, tall: Rect[], floor: Rect[], ground: Rect[], lanes: Set<Equipment> = new Set()): HangingPlan {
  const hitTall = (x: number, z: number) => tall.some(r => x > r.minX - 0.15 && x < r.maxX + 0.15 && z > r.minZ - 0.15 && z < r.maxZ + 0.15)
  // 1. faixas, cortadas onde batem em algo alto (ex.: a parede do túnel onde a linha entra)
  const strips: OBB[] = []
  for (const e of group) for (const o0 of stripsOf(e, lanes.has(e))) {
    const o = { ...o0, src: e.name }
    const n = Math.max(2, Math.ceil((2 * o.hl) / 0.1)), ok: boolean[] = []
    for (let i = 0; i <= n; i++) {
      const a = -o.hl + (2 * o.hl * i) / n
      ok.push(![-1, -0.5, 0, 0.5, 1].some(k => { const p = at(o, a, k * o.hw); return hitTall(p.x, p.z) }))
    }
    let start = -1
    for (let i = 0; i <= n + 1; i++) {
      const on = i <= n && ok[i]
      if (on && start < 0) start = i
      if (!on && start >= 0) {
        const a0 = -o.hl + (2 * o.hl * start) / n, a1 = -o.hl + (2 * o.hl * (i - 1)) / n
        if (a1 - a0 > 0.3) { const c = at(o, (a0 + a1) / 2, 0); strips.push({ ...o, cx: c.x, cz: c.z, hl: (a1 - a0) / 2 }) }
        start = -1
      }
    }
  }
  const onDeck = (x: number, z: number, skip?: OBB, grow = 0) => strips.some(s => s !== skip && inside(s, x, z, grow))

  // 2. conjuntos ligados (faixas que se tocam)
  const parent = strips.map((_, i) => i), find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  /** Encostam? (bordas e eixo de cada uma, a cada 25 cm, dentro da outra) */
  const touch = (a: OBB, b: OBB) => {
    if (Math.hypot(a.cx - b.cx, a.cz - b.cz) > a.hl + a.hw + b.hl + b.hw + 0.1) return false
    for (const [p, q] of [[a, b], [b, a]] as const) {
      const na = Math.max(2, Math.ceil(p.hl / 0.125)), nb = Math.max(2, Math.ceil(p.hw / 0.125))
      for (let i = 0; i <= na; i++) for (const sb of [-1, 0, 1]) { const c = at(p, -p.hl + (2 * p.hl * i) / na, sb * p.hw); if (inside(q, c.x, c.z, 0.05)) return true }
      for (let j = 0; j <= nb; j++) for (const sa of [-1, 1]) { const c = at(p, sa * p.hl, -p.hw + (2 * p.hw * j) / nb); if (inside(q, c.x, c.z, 0.05)) return true }
    }
    return false
  }
  for (let i = 0; i < strips.length; i++) for (let j = i + 1; j < strips.length; j++) if (touch(strips[i], strips[j])) parent[find(i)] = find(j)

  // 3. escadas: nas pontas livres (seguindo a esteira, numa das passarelas) ou na borda livre (perpendicular)
  const run = Math.max(2.4, H * 1.3)
  const stairOk = (s: OStair) => {
    for (let a = -s.hl + 0.05; a <= s.hl; a += 0.25) for (const b of [-s.hw, 0, s.hw]) {
      const p = at(s, a, b)
      if (a < s.hl - 0.15 && onDeck(p.x, p.z, undefined, 0.02)) return false   // só a cabeça encosta na plataforma
      if (hitTall(p.x, p.z) || floor.some(r => p.x > r.minX - 0.3 && p.x < r.maxX + 0.3 && p.z > r.minZ - 0.3 && p.z < r.maxZ + 0.3)) return false
    }
    return true
  }
  const cands: { st: OStair; c: number; end: boolean }[] = []
  strips.forEach((o, i) => {
    const c = find(i), lane = o.hw - WALK / 2
    for (const sgn of [-1, 1]) {
      // ponta: a faixa não continua dali
      const tip = at(o, sgn * (o.hl + 0.2), 0)
      if (!onDeck(tip.x, tip.z, o)) for (const side of [-1, 1]) {
        const head = at(o, sgn * o.hl, side * lane), ux = o.ux * -sgn, uz = o.uz * -sgn   // sobe vindo de fora
        const st: OStair = { cx: head.x - ux * run / 2, cz: head.z - uz * run / 2, ux, uz, hl: run / 2, hw: STAIR_W / 2 }
        if (stairOk(st)) cands.push({ st, c, end: true })
      }
      // borda comprida: escada perpendicular, a cada 1,5 m
      for (let a = -o.hl + STAIR_W; a <= o.hl - STAIR_W; a += 1.5) {
        const head = at(o, a, sgn * o.hw), nx = -o.uz * sgn, nz = o.ux * sgn   // normal para fora
        const st: OStair = { cx: head.x + nx * run / 2, cz: head.z + nz * run / 2, ux: -nx, uz: -nz, hl: run / 2, hw: STAIR_W / 2 }
        if (stairOk(st)) cands.push({ st, c, end: false })
      }
    }
  })
  const ostairs: OStair[] = []
  for (const c of new Set(strips.map((_, i) => find(i)))) {
    const mine = cands.filter(q => q.c === c), ends = mine.filter(q => q.end), pool = ends.length ? ends : mine
    if (!pool.length) continue
    let best: [number, number] = [0, 0], dmax = -1
    for (let a = 0; a < pool.length; a++) for (let b = a; b < pool.length; b++) {
      const d = Math.hypot(pool[a].st.cx - pool[b].st.cx, pool[a].st.cz - pool[b].st.cz)
      if (d > dmax) { dmax = d; best = [a, b] }
    }
    ostairs.push(pool[best[0]].st)
    if (dmax > 12) ostairs.push(pool[best[1]].st)
  }
  const onStair = (x: number, z: number, grow = 0) => ostairs.some(s => inside(s, x, z, grow))

  // 4. guarda-corpo: bordas das faixas que não continuam em outra faixa nem numa escada
  const rails: [XZ, XZ][] = []
  for (const o of strips) {
    const edges: [number, number, number, number][] = [[-o.hl, -o.hw, o.hl, -o.hw], [-o.hl, o.hw, o.hl, o.hw], [-o.hl, -o.hw, -o.hl, o.hw], [o.hl, -o.hw, o.hl, o.hw]]
    for (const [a0, b0, a1, b1] of edges) {
      const len = Math.hypot(a1 - a0, b1 - b0), n = Math.max(1, Math.ceil(len / 0.1)), inA = Math.sign(-a0 - a1) * 0.03, inB = Math.sign(-b0 - b1) * 0.03
      let start = -1
      for (let i = 0; i <= n + 1; i++) {
        let open = false
        if (i <= n) {
          const t = i / n, p = at(o, a0 + (a1 - a0) * t, b0 + (b1 - b0) * t), q = at(o, a0 + (a1 - a0) * t - inA * 4, b0 + (b1 - b0) * t - inB * 4)
          open = !onDeck(q.x, q.z, o) && !onStair(q.x, q.z, 0.05) && !onDeck(p.x, p.z, o, -0.05)
        }
        if (open && start < 0) start = i
        if (!open && start >= 0) {
          const e0 = (start) / n, e1 = (i - 1) / n
          if ((e1 - e0) * len >= 0.3) rails.push([at(o, a0 + (a1 - a0) * e0 + inA, b0 + (b1 - b0) * e0 + inB), at(o, a0 + (a1 - a0) * e1 + inA, b0 + (b1 - b0) * e1 + inB)])
          start = -1
        }
      }
    }
  }

  // 5. pilares nas bordas compridas, a cada ~7,2 m; desviam do que está no piso e das escadas
  const columns: XZ[] = []
  const blocked = (p: XZ) => ground.some(r => p.x > r.minX - 0.2 && p.x < r.maxX + 0.2 && p.z > r.minZ - 0.2 && p.z < r.maxZ + 0.2) || onStair(p.x, p.z, 0.15)
  const cand: { o: OBB; a: number; b: number; corner: boolean }[] = []
  for (const o of strips) {
    const k = Math.max(1, Math.ceil((2 * o.hl) / COL_SPAN))
    for (let i = 0; i <= k; i++) for (const s of [-1, 1]) cand.push({ o, a: -o.hl + 0.1 + ((2 * o.hl - 0.2) * i) / k, b: s * (o.hw - 0.1), corner: i === 0 || i === k })
  }
  for (const c of [...cand.filter(q => q.corner), ...cand.filter(q => !q.corner)]) {
    let p = at(c.o, c.a, c.b)
    if (blocked(p)) {
      const off = [0.6, -0.6, 1.2, -1.2, 1.8, -1.8].find(d => Math.abs(c.a + d) <= c.o.hl - 0.1 && !blocked(at(c.o, c.a + d, c.b)))
      if (off === undefined) continue
      p = at(c.o, c.a + off, c.b)
    }
    if (columns.some(q => Math.hypot(q.x - p.x, q.z - p.z) < COL_MERGE)) continue
    columns.push(p)
  }
  return { height: H, strips, ostairs, rails, columns, parts: new Set(strips.map((_, i) => find(i))).size }
}
