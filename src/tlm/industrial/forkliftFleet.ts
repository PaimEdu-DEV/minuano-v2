import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'
import { localPoints, worldPoint } from '../renderer/connect'
import { KukaForklift } from './vendor/vehicles/KukaForklift.js'
import { Forklift } from './vendor/vehicles/KukaForklift.js'
import { jairoModel } from './jairo'
import { isKuka, isPalletConveyor, kukaId, routeSource, projectOnRoute, routeBetween, smoothRoute } from './vehicleRoute'
import { markedIds, palletChain, generatesPallets, hasPalletSource, type PalletFlow, type PalletStation } from './palletFlow'

/**
 * Empilhadeiras KUKA autônomas (adaptado do ForkliftOps do Miudos3D): cada uma tem um id; as esteiras de paletes
 * marcadas "Coleta KUKA id" entregam paletes para ela e as marcadas "Depósito KUKA id" recebem. Ela anda pela rota
 * desenhada, sai da rota só para encaixar os garfos (alinhada no eixo da esteira), decide sozinha a altura dos garfos
 * pela altura da esteira e atende primeiro o palete que espera há mais tempo.
 */
const HEEL = 1.338          // calcanhar dos garfos, à frente da origem do veículo
const PICK = 0.09           // topo do garfo acima do fundo do palete, dentro da abertura
const LIFT = 0.15           // folga acima dos roletes ao tirar/colocar
const CARRY = 0.34          // garfos (topo) andando carregada
const AXLE = 1.24           // eixo das rodas de carga (fixas, sob os garfos): é em volta dele que ela gira; a traseira é que esterça
const APPROACH = 2.0        // recuo da pose de encaixe até onde ela chega alinhada
const LEAD = 1.6            // reta de chegada no eixo da esteira antes da pose de aproximação
const REVERSE_MAX = 3.5     // ré só em trajetos curtos (m); o resto é de frente
const QUEUE = 4.5           // fila: espera carregada esta distância antes do ponto de chegada do depósito ocupado
const CLEAR = 1.1           // distância mínima do eixo de carga até uma esteira fora do encaixe (corpo/garfos não invadem)
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const world = (e: Equipment, point: string) => worldPoint(e, localPoints(e).find(p => p.id === point)!)

/** Ponto de encaixe numa ponta de esteira de paletes: onde fica o palete, para onde a ponta abre e a altura do topo. */
interface Dock { e: Equipment; center: THREE.Vector3; outward: THREE.Vector3; top: number }
function dockAt(e: Equipment, end: 'in' | 'out'): Dock {
  const p = world(e, end), dir = new THREE.Vector3(Math.cos(e.yaw), 0, -Math.sin(e.yaw)), outward = end === 'out' ? dir : dir.clone().negate()
  return { e, outward, top: p[1], center: new THREE.Vector3(p[0], 0, p[2]).addScaledVector(outward, -0.65) }
}

type P = { x: number; z: number }
const VMAX = 2.0, VLOADED = 1.25, VDOCK = 0.45, ACC = 0.6, WMAX = 0.6   // m/s, m/s², rad/s
const A_LAT = 0.45          // m/s²: aceleração lateral máxima nas curvas (palete não escorrega)
const STEER_V = 2.0         // rad/s de esterço que a frota usa no planejamento (a roda faz 2,4: sobra margem)
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.z - b.z)
const fwd = (th: number): P => ({ x: Math.cos(th), z: -Math.sin(th) })
/** Retângulo de uma esteira no chão (centro, eixo, meio comprimento e meia largura). */
interface Rect { x: number; z: number; c: number; s: number; hl: number; hw: number }
const rectOf = (e: Equipment): Rect => ({ x: e.position[0], z: e.position[2], c: Math.cos(e.yaw), s: Math.sin(e.yaw), hl: (e.params.length ?? 1) / 2, hw: (e.params.width ?? 1) / 2 })
/** Medidas do veículo (origem = a mesma da KUKA; garfos para +X): traseira, frente (com palete) e meia largura. */
export interface VehicleDims { rear: number; front: number; half: number }
export const KUKA_DIMS: VehicleDims = { rear: 0.45, front: 2.6, half: 0.55 }
/** Empilhadeira do Jaíro (contrapeso): corpo vai 1,45 m para trás e tem 1,42 m de largura. */
export const JAIRO_DIMS: VehicleDims = { rear: 1.5, front: 2.6, half: 0.73 }
export const vehicleDims = (e: Equipment) => e.attributes?.VEHICLE === 'JAIRO' ? JAIRO_DIMS : KUKA_DIMS
/** Área ocupada pelo veículo (corpo, garfos e palete) com a origem em (x, z) e rumo th: 4 cantos. */
export function footprint(x: number, z: number, th: number, pad = 0, d: VehicleDims = KUKA_DIMS): P[] {
  const f = fwd(th), n = { x: -f.z, z: f.x }
  return [[-d.rear - pad, -d.half - pad], [d.front + pad, -d.half - pad], [d.front + pad, d.half + pad], [-d.rear - pad, d.half + pad]]
    .map(([l, w]) => ({ x: x + f.x * l + n.x * w, z: z + f.z * l + n.z * w }))
}
/** Dois polígonos convexos se sobrepõem? (eixos separadores) */
export function overlap(a: P[], b: P[]) {
  for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], nx = q.z - p.z, nz = p.x - q.x
    const pa = a.map(v => v.x * nx + v.z * nz), pb = b.map(v => v.x * nx + v.z * nz)
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false
  }
  return true
}
/** Distância de um ponto até o retângulo (0 dentro). */
function rectDist(r: Rect, p: P) {
  const dx = p.x - r.x, dz = p.z - r.z, u = dx * r.c - dz * r.s, w = dx * r.s + dz * r.c
  return Math.hypot(Math.max(0, Math.abs(u) - r.hl), Math.max(0, Math.abs(w) - r.hw))
}

/** Arredonda os cantos (Chaikin) mantendo as pontas: o caminho que a empilhadeira percorre fica liso. */
function smoothPath(pts: P[], passes = 3): P[] {
  let out = pts
  for (let k = 0; k < passes && out.length > 2; k++) {
    const next: P[] = [out[0]]
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i], b = out[i + 1]
      if (i > 0) next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 })
      if (i + 2 < out.length) next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 })
    }
    next.push(out.at(-1)!); out = next
  }
  return out
}

/**
 * Curva suave pelos pontos (Catmull-Rom centrípeta: sem laços nem bicos), amostrada a cada `step` m. Com ela o rumo do
 * veículo é a tangente exata da trajetória do eixo de carga: as rodas fixas só rolam, não escorregam de lado.
 */
function splinePath(raw: P[], step = 0.05): P[] {
  const pts = raw.filter((p, i) => !i || dist(p, raw[i - 1]) > 1e-4)
  if (pts.length < 3) return pts
  const out: P[] = [pts[0]], n = pts.length
  const ext = (a: P, b: P): P => ({ x: 2 * a.x - b.x, z: 2 * a.z - b.z })
  for (let i = 0; i + 1 < n; i++) {
    const p0 = i ? pts[i - 1] : ext(pts[0], pts[1]), p1 = pts[i], p2 = pts[i + 1], p3 = i + 2 < n ? pts[i + 2] : ext(pts[n - 1], pts[n - 2])
    const t1 = Math.sqrt(Math.max(dist(p0, p1), 1e-6)), t2 = t1 + Math.sqrt(Math.max(dist(p1, p2), 1e-6)), t3 = t2 + Math.sqrt(Math.max(dist(p2, p3), 1e-6))
    const lerp = (a: P, b: P, ta: number, tb: number, t: number): P => { const w = (t - ta) / (tb - ta); return { x: a.x + (b.x - a.x) * w, z: a.z + (b.z - a.z) * w } }
    const k = Math.max(1, Math.ceil(dist(p1, p2) / step))
    for (let j = 1; j <= k; j++) {
      const t = t1 + (t2 - t1) * j / k
      const a1 = lerp(p0, p1, 0, t1, t), a2 = lerp(p1, p2, t1, t2, t), a3 = lerp(p2, p3, t2, t3, t)
      const b1 = lerp(a1, a2, 0, t2, t), b2 = lerp(a2, a3, t1, t3, t)
      out.push(lerp(b1, b2, t1, t2, t))
    }
  }
  return out
}

/**
 * Curvatura contínua: alisa a curva amostrada como um veículo real faz (a roda de tração esterça com velocidade
 * finita, a curvatura não muda de um salto). Três médias móveis de ±0,7 m (≈ gaussiana, tempo linear); a janela
 * encolhe simétrica perto das pontas: chega exatamente no alvo, no rumo certo, e retas continuam retas.
 */
function fairPath(pts: P[], radius = 14, passes = 3): P[] {
  const n = pts.length
  if (n < 7) return pts
  // estende além das pontas refletindo em volta delas (p[-k] = 2·p[0] − p[k]): a média em volta da ponta é a própria
  // ponta (ela não sai do lugar) e a janela fica igual até o fim, sem dobrinha nas saídas e chegadas
  const pad = radius * passes, idx = (i: number) => Math.min(n - 1, Math.max(0, i))
  const ext = (get: (k: number) => number) => {
    const a = get(0), b = get(n - 1), out: number[] = []
    for (let i = -pad; i < n + pad; i++) out.push(i < 0 ? 2 * a - get(idx(-i)) : i >= n ? 2 * b - get(idx(2 * (n - 1) - i)) : get(i))
    return out
  }
  let xs = ext(i => pts[i].x), zs = ext(i => pts[i].z)
  const m = xs.length
  for (let k = 0; k < passes; k++) {
    const sx = [0], sz = [0]
    for (let i = 0; i < m; i++) { sx.push(sx[i] + xs[i]); sz.push(sz[i] + zs[i]) }
    const nx = xs.slice(), nz = zs.slice()
    for (let i = 0; i < m; i++) {
      const r = Math.min(radius, i, m - 1 - i), w = 2 * r + 1
      nx[i] = (sx[i + r + 1] - sx[i - r]) / w; nz[i] = (sz[i + r + 1] - sz[i - r]) / w
    }
    xs = nx; zs = nz
  }
  const out: P[] = []
  for (let i = 0; i < n; i++) out.push({ x: xs[i + pad], z: zs[i + pad] })
  out[0] = { ...pts[0] }; out[n - 1] = { ...pts[n - 1] }
  return out
}

/** Caminho percorrível: pontas com arco-comprimento, posição e rumo (tangente) em qualquer distância. */
class Path {
  readonly cum: number[] = [0]
  readonly pts: P[]
  private readonly dirs: number[] = []
  constructor(raw: P[]) {
    this.pts = fairPath(splinePath(raw))
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1], b = this.pts[i]
      this.cum.push(this.cum[i - 1] + dist(a, b)); this.dirs.push(Math.atan2(-(b.z - a.z), b.x - a.x))
    }
  }
  get length() { return this.cum.at(-1)! }
  /** Trecho que contém `s` (busca binária: o caminho tem um ponto a cada 5 cm). */
  private seg(s: number) {
    let lo = 0, hi = Math.max(0, this.cum.length - 2)
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.cum[m] <= s) lo = m; else hi = m - 1 }
    return lo
  }
  at(s: number): P {
    s = THREE.MathUtils.clamp(s, 0, this.length)
    const i = this.seg(s), t = (s - this.cum[i]) / ((this.cum[i + 1] - this.cum[i]) || 1), a = this.pts[i], b = this.pts[i + 1] ?? a
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }
  }
  /** Curvatura (rad de rumo por metro) em `s`. */
  curvature(s: number) {
    const a = Math.max(0, s - 0.15), b = Math.min(this.length, s + 0.15)
    return b - a > 1e-6 ? wrap(this.heading(b) - this.heading(a)) / (b - a) : 0
  }
  /** Rumo (tangente) em `s`: interpolado entre os meios dos trechos de 5 cm, sem degraus. */
  heading(s: number) {
    if (!this.dirs.length) return 0
    s = THREE.MathUtils.clamp(s, 0, this.length)
    const i = this.seg(s), mid = (k: number) => (this.cum[k] + this.cum[k + 1]) / 2
    const j = s >= mid(i) ? Math.min(i + 1, this.dirs.length - 1) : Math.max(i - 1, 0)
    if (j === i) return this.dirs[i]
    const [p, q] = j > i ? [i, j] : [j, i], w = THREE.MathUtils.clamp((s - mid(p)) / ((mid(q) - mid(p)) || 1), 0, 1)
    return this.dirs[p] + wrap(this.dirs[q] - this.dirs[p]) * w
  }
}

class Agent {
  fork: KukaForklift
  job: Generator<any, void, number>
  home: { x: number; z: number; th: number }
  route!: { points: [number, number][]; closed: boolean }
  routeLoaded!: { points: [number, number][]; closed: boolean }
  /** Linhas de comportamento (como debug de NPC): o caminho que ela vai fazer agora e o alvo. */
  private plan = new THREE.Group()
  blockedFor = 0
  stopped = false          // anticolisão: parada esperando a outra passar
  moving = false
  reversing = false        // andando de ré pela rota (corpo na frente)
  /** Intenção de movimento neste passo (mesmo parada esperando): sentido do deslocamento e do giro. */
  intent: { dx: number; dz: number; spin: number; poses?: { x: number; z: number; th: number }[] } | null = null
  busy = false
  carrying: any = null
  dims: VehicleDims = KUKA_DIMS
  queued = false           // carregada, esperando o depósito liberar
  delivered = 0
  status = 'parada'
  private v = 0

  constructor(readonly e: Equipment, root: THREE.Object3D, private fleet: ForkliftFleet) {
    this.dims = vehicleDims(e)
    // mesmo comportamento da KUKA; só muda o modelo (Jaíro = empilhadeira do Miudos com ele dirigindo)
    this.fork = e.attributes?.VEHICLE === 'JAIRO' && jairoModel() ? new Forklift({ gltf: jairoModel()!, scene: root, name: `JAIRO-${kukaId(e)}` }) as any : new KukaForklift({ scene: root, name: `KUKA-${kukaId(e)}` })
    this.home = { x: e.position[0], z: e.position[2], th: e.yaw }
    this.fork.setPose(this.home.x, this.home.z, this.home.th)
    this.fork.setForkHeight(CARRY)
    this.setRoutes(e)
    this.plan.name = `plano-KUKA-${kukaId(e)}`; root.add(this.plan)
    this.job = this.mission(); this.job.next(0)
  }
  get id() { return kukaId(this.e) }
  /** Estaciona no P1 da rota amarela, virada no sentido da rota (eixo de carga no P1). Volta para lá sem serviço. */
  placeAtStart(taken: P[]) {
    // primeiro ponto da rota onde ela cabe (a ponta desenhada encostada na esteira não serve)
    const pts = this.freeRoute(this.route.points)
    if (pts.length < 2) return
    // P1; se outra KUKA já está nele (ou não cabe com o rumo de saída), o próximo ponto da rota que sirva
    const pose = (k: number) => {
      const a = { x: pts[k][0], z: pts[k][1] }
      const next = pts.slice(k + 1).find(([x, z]) => Math.hypot(x - a.x, z - a.z) > 0.8), prev = pts[Math.max(0, k - 1)]
      const th = next ? Math.atan2(-(next[1] - a.z), next[0] - a.x) : Math.atan2(-(a.z - prev[1]), a.x - prev[0])
      return { a, th }
    }
    let k = pts.findIndex((_, i) => { const q = pose(i); return this.free(q.a, q.th) && taken.every(t => dist(t, q.a) >= 3.4) })
    if (k < 0) k = 0
    const { a, th } = pose(k)
    taken.push(a)
    this.setAxle(a, th)
    this.home = { x: this.fork.x, z: this.fork.z, th }
  }
  /** Rotas (sem palete / com palete) desenhadas em `src`: a da própria KUKA ou, sem rota, a de outra da frota. */
  setRoutes(src: Equipment) {
    this.route = smoothRoute(src.route, 0.25)
    this.routeLoaded = src.routeLoaded && src.routeLoaded.length >= 2 ? smoothRoute(src.routeLoaded, 0.25) : this.route
  }
  get pose(): P { return { x: this.fork.x, z: this.fork.z } }
  /** Centro do eixo das rodas de carga: é este ponto que segue a linha; a traseira acompanha (esterçamento traseiro). */
  get axle(): P { const f = fwd(this.fork.th); return { x: this.fork.x + AXLE * f.x, z: this.fork.z + AXLE * f.z } }
  private setAxle(a: P, th: number) { const f = fwd(th); this.fork.setPose(a.x - AXLE * f.x, a.z - AXLE * f.z, th) }
  private axleOf(p: P, th: number): P { const f = fwd(th); return { x: p.x + AXLE * f.x, z: p.z + AXLE * f.z } }
  /** Com o eixo de carga em `p` e rumo `h`, corpo, garfos e palete ficam longe das esteiras? */
  private free(p: P, h: number) {
    const f = fwd(h), n = { x: -f.z, z: f.x }
    return this.fleet.obstacles.every(r => {
      if (rectDist(r, p) < CLEAR) return false
      const d = this.dims
      for (let l = -AXLE - d.rear + 0.05; l <= d.front - AXLE + 0.1; l += 0.25) for (const w of [-d.half, 0, d.half])
        if (rectDist(r, { x: p.x + f.x * l + n.x * w, z: p.z + f.z * l + n.z * w }) < 0.2) return false
      return true
    })
  }
  /**
   * Caminho percorrível a partir de `pts` (início → rota → alvo). Tenta, nesta ordem, até achar um em que corpo e
   * garfos não raspam em esteira: ligação direta suavizada; sem suavizar; entrando mais adiante na rota; e, saindo
   * colada numa esteira, afastando-se dela em reta antes de virar. Sem nenhum livre, o primeiro.
   */
  private bestPath(pts: P[]): Path {
    const cands: P[][] = [pts]
    const trimmed = (start: P[]) => {
      const out: P[][] = []
      const step = Math.max(1, Math.floor(start.length / 10))       // até ~10 entradas na rota (planejar é rápido)
      for (let k = 1; k < start.length - 1; k += step) out.push([start[0], ...start.slice(k)])
      return out
    }
    cands.push(...trimmed(pts))
    const away = this.awayFromObstacle(pts[0])
    for (const d of [1, 1.6, 2.4, 3.2]) {
      const via = { x: pts[0].x + away.x * d, z: pts[0].z + away.z * d }
      cands.push([pts[0], via, ...pts.slice(1)], ...trimmed([via, ...pts.slice(1)]).map(c => [pts[0], ...c]))
    }
    let first: Path | null = null
    for (const c of cands) for (const smooth of [true, false]) {
      const p = new Path(smooth && c.length > 2 ? smoothPath(c) : c)
      first ??= p
      if (this.pathFree(p)) return p
    }
    return first!
  }

  /** Direção para longe da esteira mais próxima. */
  private awayFromObstacle(p: P): P {
    let best: Rect | null = null, bd = Infinity
    for (const r of this.fleet.obstacles) { const d = rectDist(r, p); if (d < bd) { bd = d; best = r } }
    if (!best) return fwd(this.fork.th + Math.PI)
    const dx = p.x - best.x, dz = p.z - best.z, u = dx * best.c - dz * best.s, w = dx * best.s + dz * best.c
    // ponto mais perto no retângulo → afastar a partir dele (no referencial da esteira, depois de volta ao mundo)
    const cu = THREE.MathUtils.clamp(u, -best.hl, best.hl), cw = THREE.MathUtils.clamp(w, -best.hw, best.hw)
    const lu = u - cu, lw = w - cw, L = Math.hypot(lu, lw) || 1
    return { x: (lu * best.c + lw * best.s) / L, z: (-lu * best.s + lw * best.c) / L }
  }
  /** Reta de p a q livre (eixo de carga a cada 0,25 m, rumo da reta). */
  private segFree(p: P, q: P) {
    const d = dist(p, q), h = Math.atan2(-(q.z - p.z), q.x - p.x)
    for (let t = 0.25; t < d; t += 0.25) if (!this.free({ x: p.x + (q.x - p.x) * t / d, z: p.z + (q.z - p.z) * t / d }, h)) return false
    return this.free(q, h)
  }
  private pathFree(path: Path) {
    for (let s = 0.5; s < path.length - 0.5; s += 0.25) if (!this.free(path.at(s), path.heading(s))) return false
    return true
  }
  /** Pontos da rota onde a empilhadeira cabe (as pontas desenhadas encostadas nas esteiras saem). */
  private freeRoute(pts: [number, number][]) {
    return pts.filter(([x, z], i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]
      return this.free({ x, z }, Math.atan2(-(b[1] - a[1]), b[0] - a[0]))
    })
  }

  private *wait(c: () => boolean): Generator<any, void, number> { while (!c()) yield }
  /** Esterça a roda de tração PARADA para o próximo movimento (como a KUKA real: não sai arrastando a roda de lado). */
  private *steerFor(dir: number, omega: number): Generator<any, void, number> {
    const f = this.fork as any
    if (typeof f.presteer !== 'function') return
    const a = f.driveAngleFor(dir, omega)
    yield* this.wait(() => f.presteer(a))
  }
  /**
   * Perfil de velocidade do trecho, calculado antes de sair (como o planejador de uma AGV real): em cada ponto, o
   * máximo pela aceleração lateral, pelo giro do corpo e pela velocidade de esterço da tração; depois, de trás para
   * frente, garante que dá para frear até cada limite. Seguindo o perfil a tração sempre acompanha a curva: sem
   * para-e-anda. Devolve a velocidade máxima em `s`.
   */
  private speedProfile(path: Path, dir: number, vmax: number, endAt: number): (s: number) => number {
    const f = this.fork as any, steer = typeof f.driveAngleFor === 'function', h = 0.05
    const n = Math.max(1, Math.ceil(endAt / h)), v = new Array<number>(n + 1)
    let prev = steer ? f.driveAngleFor(dir, path.curvature(0), f.steer) as number : 0
    for (let i = 0; i <= n; i++) {
      const at = Math.min(endAt, i * h), kap = Math.abs(path.curvature(at))
      let cap = kap > 1e-3 ? Math.min(vmax, Math.sqrt(A_LAT / kap), WMAX / kap) : vmax
      if (steer && i < n) {
        const next = f.driveAngleFor(dir, path.curvature(Math.min(endAt, at + h)), prev) as number
        const rate = Math.abs(next - prev) / h                       // rad de esterço por metro andado
        if (rate > 1e-3) cap = Math.min(cap, STEER_V / rate)
        prev = next
      }
      v[i] = cap
    }
    for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * ACC * h))
    return (x: number) => { const k = THREE.MathUtils.clamp(x / h, 0, n), i = Math.floor(k), j = Math.min(n, i + 1); return v[i] + (v[j] - v[i]) * (k - i) }
  }
  private *forks(h: number): Generator<any, void, number> {
    const target = THREE.MathUtils.clamp(h, 0.05, 3)
    this.fork.setForkHeight(target); yield* this.wait(() => Math.abs(this.fork.forkHeight - target) < 0.005)
  }

  /** Gira até `th` em volta do eixo das rodas de carga (a traseira é que varre o arco), acelerando e freando. */
  private *pivot(th: number): Generator<any, void, number> {
    let w = 0
    const A = this.axle
    let left = wrap(th - this.fork.th)          // giro que falta (com sinal); pode virar "pelo outro lado"
    if (Math.abs(left) >= 0.004) yield* this.steerFor(0, Math.sign(left))   // tração a 90°: gira em volta do eixo de carga
    for (;;) {
      if (Math.abs(left) < 0.004) { this.setAxle(A, th); (this.fork as any).resync?.(); return }   // acerto numérico: não é movimento das rodas
      this.intent = { dx: 0, dz: 0, spin: Math.sign(left) }
      const dt: number = yield
      // bloqueio mútuo: a frota pediu para girar pelo outro lado (o lado livre)
      if (this.flipSpin) { this.flipSpin = false; left -= Math.sign(left) * Math.PI * 2; w = 0; continue }
      if (this.stopped) { w = 0; continue }
      w = Math.min(WMAX, w + 0.6 * dt, Math.sqrt(2 * 0.6 * Math.abs(left)) + 0.02)
      this.moving = true
      const d = Math.sign(left) * Math.min(Math.abs(left), w * dt)
      left -= d
      this.setAxle(A, this.fork.th + d)
    }
  }

  /** O eixo de carga percorre `path` exatamente, tangente à linha. dir 1: garfos na frente; -1: de ré (corpo na frente). */
  private *run(path: Path, dir: 1 | -1, vmax: number, keepHeading?: number, endAt = path.length): Generator<any, void, number> {
    // reta de encaixe com rumo fixo: anda exatamente no rumo (diferença de milímetros fica no ponto final, não vira
    // um arrasto de lado; uma empilhadeira real não anda de lado)
    if (keepHeading !== undefined && path.pts.length === 2) {
      const [a, b] = path.pts, f = fwd(keepHeading), dx = b.x - a.x, dz = b.z - a.z, along = dx * f.x + dz * f.z
      if (Math.abs(dx * f.z - dz * f.x) < 0.05) { path = new Path([a, { x: a.x + f.x * along, z: a.z + f.z * along }]); endAt = Math.min(endAt, path.length) }
    }
    let s = 0; this.v = 0
    const profile = keepHeading === undefined ? this.speedProfile(path, dir, vmax, endAt) : null
    if (endAt > 1e-4) yield* this.steerFor(dir, keepHeading === undefined ? path.curvature(0) : 0)
    while (s < endAt - 1e-4) {
      {
        // próximas poses pelo próprio caminho (com o giro da curva): é o que a anticolisão confere
        const md = fwd(path.heading(s)), poses = [0.3, 0.7, 1.1, 1.6].map(k => {
          const q = path.at(Math.min(endAt, s + k)), h = keepHeading ?? path.heading(Math.min(endAt, s + k)) + (dir < 0 ? Math.PI : 0), f = fwd(h)
          return { x: q.x - AXLE * f.x, z: q.z - AXLE * f.z, th: h }
        })
        this.intent = { dx: md.x, dz: md.z, spin: 0, poses }
      }
      const dt: number = yield
      // impasse com outra KUKA: recua devagar pelo caminho que já fez (livre) até abrir espaço
      if (this.backOff) {
        this.backOff = false; this.v = 0
        if (s > 0) { s = Math.max(0, s - 0.3 * dt); const q = path.at(s); this.setAxle(q, keepHeading ?? path.heading(s) + (dir < 0 ? Math.PI : 0)); this.moving = true }
        continue
      }
      const left = endAt - s, brake = Math.sqrt(2 * ACC * left)
      // o perfil vale para o próximo trecho que ela vai andar neste quadro (não só o ponto onde está)
      const ahead = profile ? Math.min(profile(s), profile(s + this.v * dt)) : Infinity
      const want = this.stopped ? 0 : Math.min(vmax, brake + 0.03, ahead)
      this.v = want < this.v ? Math.max(want, this.v - (this.stopped ? 4 : ACC * 2) * dt) : Math.min(want, this.v + ACC * dt)   // parada de segurança: freia forte
      const ds = Math.min(endAt, s + this.v * dt) - s
      s += ds
      const q = path.at(s), th = keepHeading ?? path.heading(s) + (dir < 0 ? Math.PI : 0)
      this.moving = this.v > 0.01; this.reversing = dir < 0 && this.moving
      this.setAxle(q, th)
    }
    this.v = 0
  }

  /** Mostra o caminho planejado: verde = indo vazia, laranja = carregada, branco = encaixe na esteira; losango no alvo. */
  private showPlan(pts: P[], kind: 'empty' | 'loaded' | 'dock') {
    this.clearPlan()
    const color = kind === 'loaded' ? 0xff7a00 : kind === 'dock' ? 0xffffff : 0x18c964
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p.x, 0.03, p.z))), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }))
    line.renderOrder = 998
    const end = pts.at(-1)!, mark = new THREE.Mesh(new THREE.OctahedronGeometry(0.18), new THREE.MeshBasicMaterial({ color, depthTest: false }))
    mark.position.set(end.x, 0.4, end.z); mark.renderOrder = 998
    this.plan.add(line, mark)
  }
  clearPlan() { for (const c of [...this.plan.children]) { this.plan.remove(c); const m = c as THREE.Mesh; m.geometry.dispose(); (m.material as THREE.Material).dispose() } }
  disposePlan() { this.clearPlan(); this.plan.removeFromParent() }

  /** Vai até `target` pela rota desenhada (entra nela no ponto mais perto e sai no mais perto do destino). */
  private *travel(target: P, th: number, dock = false, stopShort = 0): Generator<any, void, number> {
    const R = this.carrying ? this.routeLoaded : this.route, here = this.axle, goal = this.axleOf(target, th)
    // encaixe: vai pela rota até um ponto LEAD m afastado no eixo da esteira, gira ali (com folga) e entra em reta
    const aim = dock ? { x: goal.x - fwd(th).x * LEAD, z: goal.z - fwd(th).z * LEAD } : goal
    // e chega no ponto de manobra já vindo no eixo da esteira (não de lado, com os garfos varrendo a faixa vizinha)
    const pre = dock ? { x: aim.x - fwd(th).x * 1.8, z: aim.z - fwd(th).z * 1.8 } : null
    const route = this.freeRoute(R.points)
    let pts: P[] = [here]
    if (route.length >= 2) {
      const a = projectOnRoute(route, here.x, here.z), b = projectOnRoute(route, aim.x, aim.z)
      pts.push(...routeBetween(route, R.closed && route.length === R.points.length, a.s, b.s).map(([x, z]) => ({ x, z })))
    }
    if (pre && this.free(pre, th)) {
      // descarta pontos da rota que já passam do "pre" no sentido da chegada (evita voltar)
      const f = fwd(th)
      pts = pts.filter((p, i) => i === 0 || (p.x - pre.x) * f.x + (p.z - pre.z) * f.z < -0.3)
      pts.push(pre)
    }
    pts.push(aim)
    // pontos da rota colados nas pontas fariam um "S" curto: converge para a rota / para o alvo com folga
    const first = pts[0]
    pts = pts.filter((p, i) => i === 0 || i === pts.length - 1 || (dist(p, first) > 0.6 && dist(p, aim) > 1.0))
    pts = pts.filter((p, i) => !i || dist(p, pts[i - 1]) > 0.15)
    // entra/sai da rota onde o caminho inteiro (do jeito que ela percorre, com as curvas) fica longe das esteiras
    if (pts.length >= 2 && dist(pts[0], pts.at(-1)!) > 0.05) {
      const path = this.bestPath(pts)
      this.showPlan(dock ? [...path.pts, goal] : path.pts, this.carrying ? 'loaded' : 'empty')
      // anda de frente (garfos na frente) pela rota; de ré só em manobra curta, quando poupa muito giro
      const h0 = path.heading(0), h1 = path.heading(path.length)
      const turn = (off: number) => Math.abs(wrap(h0 + off - this.fork.th)) + Math.abs(wrap(h1 + off - th))
      const dir: 1 | -1 = path.length < REVERSE_MAX && turn(Math.PI) + Math.PI / 2 < turn(0) ? -1 : 1
      yield* this.pivot(h0 + (dir < 0 ? Math.PI : 0))
      // fila: para `stopShort` m antes (na própria rota), sem girar nem encaixar
      if (stopShort) { if (path.length > stopShort + 0.5) yield* this.run(path, dir, this.carrying ? VLOADED : VMAX, undefined, path.length - stopShort); return }
      yield* this.run(path, dir, this.carrying ? VLOADED : VMAX)
    } else if (stopShort) return
    yield* this.pivot(th)
    if (dock) { this.showPlan([this.axle, goal], 'dock'); yield* this.run(new Path([this.axle, goal]), 1, VDOCK + 0.3, th) }
  }

  /** Reta curta mantendo o rumo (encaixar / tirar os garfos). */
  private *straight(to: P, vmax: number): Generator<any, void, number> {
    const th = this.fork.th, here = this.axle, goal = this.axleOf(to, th)
    this.showPlan([here, goal], 'dock')
    yield* this.run(new Path([here, goal]), 1, vmax, th)
  }

  /** Pose do veículo para encaixar os garfos no palete do `dock` (meio palete à frente do calcanhar). */
  private dockPose(d: Dock, pallet?: any) {
    const th = Math.atan2(d.outward.z, -d.outward.x)                    // garfos para dentro da esteira (contra `outward`)
    let half = 0.6
    if (pallet) {
      const q = pallet.group.getWorldQuaternion(new THREE.Quaternion()), ax = new THREE.Vector3(1, 0, 0).applyQuaternion(q)
      const rel = Math.atan2(-ax.z, ax.x) - th
      half = Math.abs(Math.cos(rel)) * 0.6 + Math.abs(Math.sin(rel)) * 0.5
    }
    const reach = HEEL + half + 0.03
    const at = d.center.clone().addScaledVector(d.outward, reach), approach = at.clone().addScaledVector(d.outward, APPROACH)
    return { th, at: { x: at.x, z: at.z }, approach: { x: approach.x, z: approach.z } }
  }

  /** Ponta do depósito onde larga: a mais perto da rota desenhada (sem rota, a mais perto da coleta). */
  dropEnd(deposit: Equipment, from: P): 'in' | 'out' {
    const R = this.routeLoaded
    const score = (end: 'in' | 'out') => {
      const ap = this.dockPose(dockAt(deposit, end)).approach
      return R.points.length >= 2 ? projectOnRoute(R.points, ap.x, ap.z).d : dist(ap, from)
    }
    return score('out') + 0.3 < score('in') ? 'out' : 'in'
  }

  /** Área de manobra da ponta de esteira `e`: uma KUKA por vez. Ocupada: espera na fila, QUEUE m antes, na rota. */
  private *enterZone(e: Equipment, pose: { approach: P; th: number }, waiting: string): Generator<any, void, number> {
    if (this.fleet.zoneFree(e.id, this)) { this.fleet.zones.set(e.id, this); return }
    const before = this.status; this.status = waiting
    yield* this.travel(pose.approach, pose.th, true, QUEUE)
    this.clearPlan()
    yield* this.waitYielding(() => this.fleet.zoneFree(e.id, this))
    this.fleet.zones.set(e.id, this); this.status = before
  }
  /** Libera a área quando o eixo de carga estiver a 3,5 m de onde saiu (já não atrapalha quem vem). */
  private leaving: { id: string; at: P }[] = []
  private leaveZone(e: Equipment) { this.leaving.push({ id: e.id, at: this.axle }) }
  private checkLeaving() {
    this.leaving = this.leaving.filter(l => {
      if (dist(this.axle, l.at) < 3.5) return true
      if (this.fleet.zones.get(l.id) === this) this.fleet.zones.delete(l.id)
      return false
    })
  }

  /** Outra KUKA precisa passar por onde esta está parada sem serviço: encosta para o lado (como dar passagem). */
  makeWay = false
  flipSpin = false
  backOff = false          // impasse andando: recua pelo próprio caminho
  canYield = false         // parada esperando (sem serviço, na fila): pode encostar para dar passagem
  /** Espera `c`, mas se estiver no caminho de outra KUKA encosta para o lado e continua esperando. */
  private *waitYielding(c: () => boolean): Generator<any, void, number> {
    while (!c()) {
      this.canYield = true
      if (this.makeWay) { this.canYield = false; const st = this.status; yield* this.pullOver(); this.status = st; continue }
      yield
    }
    this.canYield = false
  }
  private *pullOver(): Generator<any, void, number> {
    this.makeWay = false
    const th = this.fork.th, f = fwd(th), n = { x: -f.z, z: f.x }, ax = this.axle
    const others = this.fleet.agents.filter(o => o !== this)
    const spots = [2.8, -2.8, 4, -4, 5.5, -5.5].flatMap(w => [0, 2, -2].map(l => ({ x: ax.x + n.x * w + f.x * l, z: ax.z + n.z * w + f.z * l })))
      .filter(p => this.free(p, th) && others.every(o => dist(o.axle, p) > 3.4))
    const p = spots[0]
    if (!p) { yield; return }
    this.status = 'dando passagem'
    const o = { x: p.x - AXLE * f.x, z: p.z - AXLE * f.z }
    yield* this.travel(o, th)
    this.home = { x: this.fork.x, z: this.fork.z, th: this.fork.th }   // fica ali até ter serviço
    this.clearPlan()
  }

  private *mission(): Generator<any, void, number> {
    for (;;) {
      this.status = 'aguardando palete'; this.clearPlan()
      // 1) pega o palete assim que ele estiver na ponta da coleta (não espera o depósito liberar)
      let job: ReturnType<ForkliftFleet['claimPick']> = null
      this.canYield = true
      yield* this.wait(() => !!(job = this.fleet.claimPick(this)) || this.makeWay)
      this.canYield = false
      const got = job as ReturnType<ForkliftFleet['claimPick']>
      if (!got) { yield* this.pullOver(); continue }
      const { station, item } = got
      this.busy = true; this.status = 'indo buscar'
      // ---- coleta: chega alinhada no eixo da esteira, garfos na altura das aberturas do palete, entra, levanta, sai ----
      const pick = dockAt(station.e, 'out'), pp = this.dockPose(pick, item.pallet)
      yield* this.enterZone(station.e, pp, 'na fila da coleta')
      yield* this.travel(pp.approach, pp.th, true)
      yield* this.forks(pick.top + PICK)
      yield* this.straight(pp.at, VDOCK)
      const pallet = station.take(item); this.carrying = pallet
      this.fork.attach(pallet.group)
      yield* this.forks(pick.top + PICK + LIFT)
      yield* this.straight(pp.approach, VDOCK)
      this.leaveZone(station.e)
      yield* this.forks(CARRY)
      // 2) depósito: se estiver ocupado, leva até a fila (QUEUE m antes, na rota) e espera liberar
      this.status = 'levando palete'
      const o = world(station.e, 'out'), from = { x: o[0], z: o[2] }
      let drop = this.fleet.claimDrop(this, from)
      if (!drop) {
        this.queued = true; this.status = 'aguardando depósito livre'
        const d0 = this.fleet.nearestDeposit(this, from)
        if (d0) { const hp = this.dockPose(dockAt(d0, this.dropEnd(d0, from)), pallet); yield* this.travel(hp.approach, hp.th, true, QUEUE) }
        this.clearPlan()
        yield* this.waitYielding(() => !!(drop = this.fleet.claimDrop(this, from)))
        this.queued = false; this.status = 'levando palete'
      }
      const { deposit, chain, end } = drop!
      const dk = dockAt(deposit, end), dp = this.dockPose(dk, pallet)
      yield* this.enterZone(deposit, dp, 'aguardando depósito livre')
      yield* this.travel(dp.approach, dp.th, true)
      yield* this.forks(dk.top + PICK + LIFT)
      yield* this.straight(dp.at, VDOCK)
      yield* this.forks(dk.top + PICK)
      this.fork.detach(this.fleet.flow.root); this.carrying = null
      pallet.group.position.y = dk.top
      yield* this.forks(dk.top + 0.04)
      yield* this.straight(dp.approach, VDOCK)
      this.leaveZone(deposit)
      if (end === 'out') this.fleet.flow.stations.get(deposit.id)!.arrive(pallet)   // larga já na ponta de saída
      else this.fleet.flow.send(pallet, chain, true)
      this.fleet.release(this, deposit)
      this.delivered++; this.busy = false
      yield* this.forks(CARRY)
      // sem outro palete esperando: volta para onde estaciona
      if (!this.fleet.hasWork(this)) { this.status = 'voltando'; yield* this.travel(this.home, this.home.th) }
      this.clearPlan()
    }
  }

  step(dt: number) { this.moving = false; this.reversing = false; this.intent = null; this.job.next(dt); this.checkLeaving(); this.fork.update(dt) }
}

export class ForkliftFleet {
  readonly agents: Agent[] = []
  readonly warnings: string[] = []
  private hiddenObjects: THREE.Object3D[] = []
  private dropping = new Map<string, Agent>()        // depósito → empilhadeira a caminho (uma por vez)
 readonly zones = new Map<string, Agent>()          // ponta de esteira → KUKA manobrando nela
  zoneFree(id: string, a: Agent) { const o = this.zones.get(id); return !o || o === a }
  readonly obstacles: Rect[]                         // esteiras no chão: a rota não passa encostada nelas

  constructor(private project: Project, objects: Map<string, THREE.Object3D>, readonly flow: PalletFlow) {
    this.obstacles = Object.values(project.equipment).filter(e => e.type === 'conveyor' && !e.hidden).map(rectOf)
    const vehicles = Object.values(project.equipment).filter(e => isKuka(e) && !e.hidden)
    for (const e of vehicles) {
      const obj = objects.get(e.id); if (obj?.visible) { obj.visible = false; this.hiddenObjects.push(obj) }   // a parada some; anda a da simulação
      this.agents.push(new Agent(e, flow.root, this))
      const id = kukaId(e), pal = Object.values(project.equipment).filter(isPalletConveyor)
      const picks = pal.filter(q => markedIds(q, 'PAL_COLETA').includes(id))
      for (const q of picks) if (!generatesPallets(q) && !hasPalletSource(project, q)) this.warnings.push(`${q.name}: coleta da KUKA id ${id} não recebe paletes; ligue um carrossel/Robopac na entrada ou marque "Gerar paletes".`)
      if (!picks.length) this.warnings.push(`${e.name}: nenhuma esteira de paletes marcada como Coleta da KUKA id ${id}.`)
      else if (!pal.some(q => markedIds(q, 'PAL_DEPOSITO').includes(id))) this.warnings.push(`${e.name}: nenhuma esteira de paletes marcada como Depósito da KUKA id ${id}.`)
      if (routeSource(project, e) !== e) { /* rota herdada: avisos abaixo */ }
      else if ((e.route?.length ?? 0) < 2 && (e.routeLoaded?.length ?? 0) >= 2) this.warnings.push(`${e.name}: só tem rota com palete; desenhe também a rota sem palete (amarela).`)
    }
    // rota herdada (opção "Herdar rota de" na KUKA); sem rota própria nem escolha, usa a de outra KUKA da frota
    for (const a of this.agents) {
      const chosen = routeSource(project, a.e)
      if (chosen !== a.e) {
        if ((chosen.route?.length ?? 0) >= 2) { a.setRoutes(chosen); continue }
        this.warnings.push(`${a.e.name}: herda a rota de ${chosen.name}, que não tem rota desenhada.`)
      }
      if ((a.e.route?.length ?? 0) >= 2 || (a.e.routeLoaded?.length ?? 0) >= 2) continue
      const src = vehicles.filter(o => o !== a.e && (o.route?.length ?? 0) >= 2).sort((x, y) => Number(kukaId(y) === a.id) - Number(kukaId(x) === a.id))[0]
      if (src) { a.setRoutes(src); this.warnings.push(`${a.e.name}: sem rota própria; usa a rota de ${src.name}.`) }
      else this.warnings.push(`${a.e.name}: sem rota desenhada; anda em linha reta entre os pontos.`)
    }
    // começa no P1 da rota (sem a ida feia de onde foi colocada no layout); a 2ª no mesmo P1 fica logo atrás
    const taken: P[] = []
    for (const a of this.agents) a.placeAtStart(taken)
  }

  private pickups(id: string) {
    return [...this.flow.stations.values()].filter(s => markedIds(s.e, 'PAL_COLETA').includes(id))
  }
  private deposits(id: string) {
    return Object.values(this.project.equipment).filter(e => isPalletConveyor(e) && !e.hidden && markedIds(e, 'PAL_DEPOSITO').includes(id))
  }
  hasWork(a: Agent) { return this.pickups(a.id).some(s => s.front()) }

  /** Palete para buscar: o que espera há mais tempo. Só pega se houver depósito para ele (no máximo 1 carregada na fila por depósito). */
  claimPick(a: Agent): { station: PalletStation; item: PalletStation['items'][number] } | null {
    const deps = this.deposits(a.id)
    if (!deps.length) return null
    const holding = this.agents.filter(o => o !== a && o.carrying && o.queued && deps.some(d => this.deposits(o.id).includes(d))).length
    if (holding >= deps.length) return null
    const ready = this.pickups(a.id).map(s => ({ s, it: s.front() })).filter(x => x.it).sort((x, y) => x.it!.since - y.it!.since)
    const best = ready[0]
    if (!best) return null
    best.it!.claimed = true
    return { station: best.s, item: best.it! }
  }

  /** Depósito livre mais perto (reserva). Na ponta de saída o palete fica ali: só com a esteira vazia. */
  claimDrop(a: Agent, from: P): { deposit: Equipment; chain: Equipment[]; end: 'in' | 'out' } | null {
    const options = this.deposits(a.id).filter(d => !this.dropping.has(d.id)).map(d => {
      const end = a.dropEnd(d, from), p = world(d, end), st = this.flow.stations.get(d.id)
      const free = end === 'out' ? !!st && !st.items.length && !st.reserved : this.flow.canEnter([d, ...palletChain(this.project, d)])
      return { d, end, free, chain: [d, ...palletChain(this.project, d)], dist: Math.hypot(p[0] - from.x, p[2] - from.z) }
    }).filter(o => o.free).sort((x, y) => x.dist - y.dist)
    const best = options[0]
    if (!best) return null
    if (best.end === 'in') this.flow.reserve(best.chain)
    else this.flow.stations.get(best.d.id)!.reserved++
    this.dropping.set(best.d.id, a)
    return { deposit: best.d, chain: best.chain, end: best.end }
  }
  nearestDeposit(a: Agent, from: P) {
    return this.deposits(a.id).map(d => { const p = world(d, a.dropEnd(d, from)); return { d, k: Math.hypot(p[0] - from.x, p[2] - from.z) } }).sort((x, y) => x.k - y.k)[0]?.d
  }
  release(a: Agent, deposit: Equipment) { if (this.dropping.get(deposit.id) === a) this.dropping.delete(deposit.id) }

  step(dt: number) {
    // anticolisão pela área real: para só se corpo+garfos(+palete), projetados à frente no sentido em que ela vai
    // andar ou girar, encostam na área da outra. Se as duas se bloqueiam, passa a de índice menor (sem alternar).
    const hits = (a: Agent, o: Agent) => {
      const it = a.intent
      if (!it) return false
      const other = footprint(o.fork.x, o.fork.z, o.fork.th, 0.15, o.dims)
      const look: [number, number, number][] = it.spin
        ? [[0, 0, it.spin * 0.12], [0, 0, it.spin * 0.25], [0, 0, it.spin * 0.4]]
        : [[it.dx * 0.4, it.dz * 0.4, 0], [it.dx * 0.8, it.dz * 0.8, 0], [it.dx * 1.2, it.dz * 1.2, 0]]
      if (it.poses) return it.poses.some(q => overlap(footprint(q.x, q.z, q.th, 0, a.dims), other))
      return look.some(([dx, dz, dth]) => {
        // giro em volta do eixo de carga
        const th = a.fork.th + dth, ax = a.axle, f = fwd(th)
        return overlap(footprint(ax.x - AXLE * f.x + dx, ax.z - AXLE * f.z + dz, th, 0, a.dims), other)
      })
    }
    for (const a of this.agents) {
      const i = this.agents.indexOf(a)
      // a outra está no caminho: espera (nunca avança por cima dela)
      const block = this.agents.filter(o => o !== a && hits(a, o))
      for (const o of block) {
        if (!o.intent && o.canYield) o.makeWay = true                    // parada esperando no caminho: encosta para dar passagem
        else if (hits(o, a) && i < this.agents.indexOf(o) && o.intent?.poses) o.backOff = true   // impasse andando: a de índice maior recua
        else if (hits(o, a) && i < this.agents.indexOf(o) && o.intent?.spin) {
          // bloqueio mútuo: a de índice maior gira pelo outro lado, se esse lado estiver livre
          const flipped = { ...o.intent, spin: -o.intent.spin }, keep = o.intent
          o.intent = flipped
          if (!hits(o, a)) o.flipSpin = true
          o.intent = keep
        }
      }
      const yields = block.length > 0
      a.blockedFor = yields ? a.blockedFor + dt : 0
      a.stopped = yields && a.blockedFor < 20
    }
    for (const a of this.agents) a.step(dt)
  }

  stats() { return { delivered: this.agents.reduce((n, a) => n + a.delivered, 0), agents: this.agents.map(a => ({ id: a.id, status: a.status })) } }

  dispose() {
    for (const a of this.agents) { a.carrying?.dispose(); a.fork.group.removeFromParent(); a.disposePlan() }
    for (const o of this.hiddenObjects) o.visible = true
  }
}
