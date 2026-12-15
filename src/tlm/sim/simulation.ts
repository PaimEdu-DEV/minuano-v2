import type { Vec3 } from '../shared/model'
import type { FlowGraph, FlowNode, FlowPose, ProductKind } from './flowGraph'

export interface ProductState { id: string; node: string; s: number; kind: ProductKind }
export interface RenderProduct extends ProductState { position: Vec3; heading: number }
export interface FlowSimOptions {
  exitHandler?: (product: RenderProduct) => boolean | undefined
  spawnEvery?: number; maxProducts?: number; autoSpawn?: boolean
  blockedExits?: readonly string[]; blockExits?: boolean
  initialProducts?: readonly { id: string; node: string; s: number }[]
}
interface Item extends ProductState { x: number; y: number; z: number; heading: number; key: number; tick: number; ox: number; oz: number; latLen: number }
const spacing = (kind: ProductKind) => kind === 'hanging' ? 0.6 : 0.45
const CELL = 0.61, EPS = 1e-9
const hash = (x: number, z: number) => Math.imul(x, 73856093) ^ Math.imul(z, 19349663)

/** Deterministic fixed-tick kinematic traffic (no random, wall clock, DOM or Three).
 * Centers keep >=0.45m (box) /0.6m (hanging), including physical junctions, via
 * a numeric spatial hash. Conservative circular footprints, not rigid-body SAT.
 * Tick<=1/60s and travel<=0.15m: large step(dt) is subdivided, never teleports
 * past another product. Render poses use belt top/rail; renderer adds mesh offset.
 * Merges rotate priority on successful entry; forks rotate only after transfer.
 */
export class FlowSim {
  private readonly items = new Map<string, Item>()
  private readonly queues = new Map<string, Item[]>()
  private readonly grid = new Map<number, Item[]>()
  private readonly routes = new Map<string, number>()
  private readonly mergeTurns = new Map<string, number>()
  private readonly owners = new Map<string, string>()
  private readonly timers = new Map<string, number>()
  private readonly blocked: Set<string>
  private readonly order: FlowNode[] = []
  private readonly scratch: FlowPose = { position: [0, 0, 0], heading: 0 }
  private readonly spawnEvery: number
  private readonly limit: number
  private readonly tickDt: number
  private readonly autoSpawn: boolean
  private readonly arrivals: Record<string, number> = Object.create(null)
  private readonly exits: Record<string, number> = Object.create(null)
  private accumulator = 0
  private clock = 0
  private tick = 0
  private sequence = 0
  private spawned = 0
  private delivered = 0
  private stopped = 0
  private readonly exitHandler?: FlowSimOptions['exitHandler']

  constructor(readonly graph: FlowGraph, opts: FlowSimOptions = {}) {
    this.exitHandler = opts.exitHandler
    this.spawnEvery = opts.spawnEvery ?? 4; this.limit = opts.maxProducts ?? 1000; this.autoSpawn = opts.autoSpawn ?? true
    if (!Number.isFinite(this.spawnEvery) || this.spawnEvery <= 0 || !Number.isInteger(this.limit) || this.limit < 1) throw new Error('Opções de simulação inválidas')
    this.blocked = new Set(opts.blockedExits ?? (opts.blockExits ? graph.exits : []))
    let maxSpeed = 0
    for (const n of graph.nodes.values()) { this.queues.set(n.id, []); maxSpeed = Math.max(maxSpeed, n.speed) }
    this.tickDt = Math.min(1 / 60, maxSpeed ? 0.15 / maxSpeed : 1 / 60)
    // Downstream first; cycles have a stable order, with each item processed once.
    const seen = new Set<string>()
    const visit = (id: string) => {
      if (seen.has(id)) return
      seen.add(id); const n = graph.nodes.get(id)!
      for (const next of n.outgoing) visit(next)
      this.order.push(n)
    }
    for (const id of graph.nodes.keys()) visit(id)
    for (const id of graph.sources) this.timers.set(id, 0)
    for (const p of opts.initialProducts ?? []) {
      const n = graph.nodes.get(p.node)
      if (!n || !Number.isFinite(p.s) || p.s < 0 || p.s > n.length || this.items.has(p.id) || this.items.size >= this.limit) throw new Error('Produto inicial inválido')
      n.pose(p.s, this.scratch)
      if (!this.clear(this.scratch.position, n.kind)) throw new Error('Produtos iniciais sobrepostos')
      this.insert(p.id, n, p.s)
    }
  }

  private clear([x, y, z]: Vec3, kind: ProductKind, self?: Item): boolean {
    const ix = Math.floor(x / CELL), iz = Math.floor(z / CELL), gap2 = spacing(kind) ** 2
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = this.grid.get(hash(ix + dx, iz + dz)); if (!bucket) continue
      for (const p of bucket) {
        if (p === self || p.kind !== kind || Math.abs(p.y - y) > 0.5) continue
        const a = p.x - x, b = p.z - z
        if (a * a + b * b < gap2 - 1e-12) return false
      }
    }
    return true
  }
  /** Pose no nó somada ao deslocamento de entrada (x, z), que some linearmente em `latLen` metros. */
  private poseAt(n: FlowNode, p: Item, s: number): FlowPose {
    n.pose(s, this.scratch)
    const k = Math.max(0, 1 - s / p.latLen)
    if (k && (p.ox || p.oz)) { this.scratch.position[0] += p.ox * k; this.scratch.position[2] += p.oz * k }
    return this.scratch
  }
  private place(p: Item, pose: FlowPose) {
    const [x, y, z] = pose.position, key = hash(Math.floor(x / CELL), Math.floor(z / CELL))
    if (key !== p.key) {
      const old = this.grid.get(p.key)
      if (old) { const i = old.indexOf(p); if (i >= 0) old.splice(i, 1) }
      let bucket = this.grid.get(key)
      if (!bucket) { bucket = []; this.grid.set(key, bucket) }
      bucket.push(p); p.key = key
    }
    p.x = x; p.y = y; p.z = z; p.heading = pose.heading
  }
  private insert(id: string, n: FlowNode, s: number) {
    const p: Item = { id, node: n.id, s, kind: n.kind, x: 0, y: 0, z: 0, heading: 0, key: NaN, tick: -1, ox: 0, oz: 0, latLen: 1 }
    this.items.set(id, p); this.queues.get(n.id)!.push(p)
    n.pose(s, this.scratch); this.place(p, this.scratch)
  }
  private route(p: Item): string | undefined {
    const n = this.graph.nodes.get(p.node)!
    if (!n.outgoing.length) return undefined
    return n.outgoing[(this.routes.get(n.id) ?? 0) % n.outgoing.length]
  }
  private owner(target: FlowNode): string | undefined {
    if (this.owners.has(target.id)) return this.owners.get(target.id)
    const start = this.mergeTurns.get(target.id) ?? 0
    for (let i = 0; i < target.incoming.length; i++) {
      const id = target.incoming[(start + i) % target.incoming.length], n = this.graph.nodes.get(id)!
      if (!n.speed) continue // a stopped feed must not reserve the whole merge
      const head = this.queues.get(id)![0]
      if (head && n.length - head.s <= 2 * spacing(head.kind) + EPS && this.route(head) === target.id) {
        this.owners.set(target.id, id); return id
      }
    }
    return undefined
  }
  private remove(p: Item) {
    this.items.delete(p.id)
    const q = this.queues.get(p.node)!, i = q.indexOf(p); if (i >= 0) q.splice(i, 1)
    const bucket = this.grid.get(p.key)!, j = bucket.indexOf(p); if (j >= 0) bucket.splice(j, 1)
  }
  private advance(p: Item) {
    let remaining = this.tickDt, hops = 0, moved = false
    while (remaining > EPS && hops++ < 4096) {
      const n = this.graph.nodes.get(p.node)!, nextId = this.route(p), target = nextId ? this.graph.nodes.get(nextId)! : undefined
      if (!n.speed) break
      let cap = n.length
      if (!target && this.blocked.has(n.id)) cap = Math.max(0, n.length - 0.2)
      if (target && target.incoming.length > 1 && this.owner(target) !== n.id) cap = Math.max(0, n.length - spacing(p.kind))
      const q = this.queues.get(n.id)!, index = q.indexOf(p)
      if (index > 0) cap = Math.min(cap, q[index - 1].s - spacing(p.kind))
      const s = Math.max(p.s, Math.min(p.s + n.speed * remaining, cap)), travel = s - p.s
      if (travel > EPS) {
        this.poseAt(n, p, s)
        if (!this.clear(this.scratch.position, p.kind, p)) break
        p.s = s; remaining -= travel / n.speed; this.place(p, this.scratch); moved = true
      }
      if (p.s < n.length - EPS || (!target && this.blocked.has(n.id))) break
      if (!target) {
        if (this.exitHandler?.({ id: p.id, node: p.node, kind: p.kind, s: p.s, position: [p.x, p.y, p.z], heading: p.heading }) === false) break
        this.delivered++; this.exits[n.id] = (this.exits[n.id] ?? 0) + 1; this.remove(p); return
      }
      if (target.incoming.length > 1 && this.owner(target) !== n.id) break
      // entrada lateral (mesa de junção, conexão gravada a até 1 m): o produto entra onde está, sem salto
      target.pose(0, this.scratch)
      const ox = p.x - this.scratch.position[0], oz = p.z - this.scratch.position[2], off = Math.hypot(ox, oz)
      const old = [p.ox, p.oz, p.latLen], keep = off > 0.01 && off <= 1.2
      p.ox = keep ? ox : 0; p.oz = keep ? oz : 0
      p.latLen = Math.max(0.3, Math.min(1, target.length * 0.7))
      this.poseAt(target, p, 0)
      if (!this.clear(this.scratch.position, p.kind, p)) { [p.ox, p.oz, p.latLen] = old; break }
      q.splice(q.indexOf(p), 1)
      this.routes.set(n.id, (this.routes.get(n.id) ?? 0) + 1)
      if (target.incoming.length > 1) this.mergeTurns.set(target.id, (target.incoming.indexOf(n.id) + 1) % target.incoming.length)
      p.node = target.id; p.s = 0
      // Entry goes behind the products already on this node.
      this.queues.get(target.id)!.push(p); this.place(p, this.scratch)
      this.arrivals[target.id] = (this.arrivals[target.id] ?? 0) + 1
    }
    if (!moved) this.stopped++
  }

  step(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('dt deve ser finito e não negativo')
    this.accumulator += dt
    while (this.accumulator + EPS >= this.tickDt) {
      this.accumulator -= this.tickDt; this.clock += this.tickDt; this.tick++; this.stopped = 0; this.owners.clear()
      for (const q of this.queues.values()) q.sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1))
      for (const id of this.graph.merges) this.owner(this.graph.nodes.get(id)!)
      for (const n of this.order) {
        // Transfers mutate queues; snapshot references, not products/poses.
        for (const p of this.queues.get(n.id)!.slice()) if (p.tick !== this.tick) { p.tick = this.tick; this.advance(p) }
      }
      if (this.autoSpawn) for (const id of this.graph.sources) {
        const timer = Math.min(this.spawnEvery, this.timers.get(id)! + this.tickDt)
        this.timers.set(id, timer)
        if (timer + EPS < this.spawnEvery || this.items.size >= this.limit) continue
        const n = this.graph.nodes.get(id)!; n.pose(0, this.scratch)
        if (!this.clear(this.scratch.position, n.kind)) continue
        let productId: string
        do { productId = `product-${++this.sequence}` } while (this.items.has(productId))
        this.insert(productId, n, 0); this.spawned++; this.timers.set(id, timer - this.spawnEvery)
      }
    }
  }
  setExitBlocked(id: string, blocked = true) { if (blocked) this.blocked.add(id); else this.blocked.delete(id) }
  products(): RenderProduct[] {
    return [...this.items.values()].map(p => ({ id: p.id, node: p.node, s: p.s, kind: p.kind, position: [p.x, p.y, p.z], heading: p.heading }))
  }
  stats() {
    return { time: this.clock, active: this.items.size, spawned: this.spawned, delivered: this.delivered, blocked: this.stopped,
      arrivals: { ...this.arrivals }, deliveredByNode: { ...this.exits } }
  }
}
