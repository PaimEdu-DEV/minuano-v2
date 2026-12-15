import * as THREE from 'three'
import { OBB } from 'three/addons/math/OBB.js'
import type { Equipment, Project } from '../shared/model'
import { mergeLanes, offsetGeometry, sorterGeometry, type FlowGraph, type FlowNode } from '../sim/flowGraph'
import { resolveTransportGraph, looseOutlet, type TransportGraph } from './transportGraph'
import { FlowSim } from '../sim/simulation'
import { PalletizingSimulation } from './simulation'
import { ManualPalletizing, manualRole, manualStart, sorterSendsSide } from './manualPalletizing'
import { Conveyor, MergeConveyor, boxTraffic, resetSimRandom, productBank, industrialConfig } from './vendor/index.js'
import { tunnelEntries, type TunnelStage } from './tunnelFlow'
import { originBox } from '../shared/boxTypes'

/** Reference dynamics, independent of the source plants' fixed coordinates and equipment IDs. */
export const TRANSPORT_PROFILES = {
  MINUANO: { speed: 1.2, spawn: 1.15 / 1.2, pitch: 1, gap: 0.15 },
  VIBRA: { speed: 1.15, spawn: 5.5, pitch: 1, gap: 0.15 },
  BOXPRINT: { speed: 1.5, spawn: 1.6, pitch: 0.84, gap: 0.15 }
} as const
type Target = { canAccept(b: any): boolean; accept(b: any): void }
type Loader = { id: string; L: any; feeders: { id: string; s: number; side: number }[]; active: string | null; phase: 'idle' | 'move' | 'fill' | 'push' | 'discharge'; row: any[]; count: number; along: number; pitch: number; bar: THREE.InstancedMesh; barS: number; rest: number; wait: number; pushed: number }
const _q = new THREE.Quaternion(), _e = new THREE.Euler()
/** Rumo da caixa no mundo (giro em torno de Y), qualquer que seja a esteira-mãe. */
const worldYaw = (o: THREE.Object3D) => { o.updateWorldMatrix(true, false); o.getWorldQuaternion(_q); return _e.setFromQuaternion(_q, 'YXZ').y }
interface Gate { count: number; pitch: number; released: number; cycles: number; train?: Train }
interface TrainNode extends FlowNode { startS?: number; transfer?: boolean }
/** Sorter: `exits` = saídas laterais ligadas (alvo e ponto de desvio), na ordem ao longo da esteira; `side` = a primeira. */
interface Sorter { id: string; geo: NonNullable<ReturnType<typeof sorterGeometry>>; side: string; exits: { target: string; divertS: number; k: number }[]; straight: string[]; obj?: any; count: number; moving: SortMove[] }
interface SortMove { b: any; pts: THREE.Vector3[]; d: number; total: number; dwell: number; target: string }
interface Train { gate: Gate; source: string; members: any[]; route: TrainNode[]; length: number; progress: number; pitch: number; delivered: number; boxprint: boolean; handoff?: string }

/** Uses the donor Conveyor/BoxTraffic controllers and real SKU boxes in editor and exported player. */
export class LayoutTransport {
  readonly root = new THREE.Group()
  readonly lines = new Map<string, any>()
  readonly gates = new Map<string, Gate>()
  readonly warnings: string[] = []
  private hanging: FlowSim
  private locks = new Map<string, Train>()
  private timers = new Map<string, number>()
  private turns = new Map<string, number>()
  private trains = new Set<Train>()
  private clock = 0
  private accumulator = 0
  private spawned = 0
  private burstLeft = new Map<string, number>()   // origem em rajada: caixas que ainda faltam sair desta rajada
  private delivered = 0
  private deliveredByNode: Record<string, number> = {}
  private deliveredBySource: Record<string, Record<string,number>> = {}
  private gateCursor=0
  private sorters = new Map<string, Sorter>()
  private tick = 0
  private easing = new Set<any>()    // caixas desfazendo o degrau da troca de esteira (easeFrom)
  private sliding = new Set<any>()   // caixas entrando pela lateral (slideIn)
  private sinking = new Set<{ b: any; stage: TunnelStage; th: number; speed: number; left: number; fresh?: boolean }>()   // entrando no túnel
  /** Túneis de congelamento: caixas dentro (somem na entrada, saem congeladas pelas saídas em rodízio). */
  readonly tunnels: TunnelStage[] = []
  /** Paletização manual (coleta na mão + paletes ao lado), igual ao FabricaVirtual. */
  readonly manual: ManualPalletizing
  readonly graph: TransportGraph

  constructor(readonly project: Project, graph: FlowGraph, parent: THREE.Object3D, private pallets?: PalletizingSimulation, objects?: Map<string, THREE.Object3D>, opts: { explicitSources?: boolean } = {}) {
    this.graph=resolveTransportGraph(project,graph);graph=this.graph
    this.root.name = 'LayoutTransport'; parent.add(this.root); resetSimRandom()
    const nodes = new Map([...graph.nodes].filter(([, n]) => n.kind === 'hanging'))
    this.hanging = new FlowSim({ ...graph, nodes, sources: graph.sources.filter(id => nodes.has(id)), exits: graph.exits.filter(id => nodes.has(id)), merges: graph.merges.filter(id => nodes.has(id)), diversions: graph.diversions.filter(id => nodes.has(id)) })
    for (const node of graph.nodes.values()) {
      if (node.kind !== 'box') continue
      const e = project.equipment[node.id], cfg = this.profile(e)
      // tipo de caixa da origem (normal / frigorífica / personalizada do projeto): vira um SKU com as medidas dela
      const ob = originBox(project, e)
      if (ob) industrialConfig.products.skus[ob.key] = { size: [...ob.size], weight: 8, color: 0xb88a55, label: ob.label, code: ob.key }
      const requested=ob?.key ?? e.attributes?.SPAWN_SKU?.trim(), sku=requested&&industrialConfig.products.skus[requested]?requested:this.findSku(node.id), p = node.entry.position, q = node.exit.position
      if(requested&&!industrialConfig.products.skus[requested])this.warnings.push(`${e.name}: SKU de origem desconhecido (${requested}); usando o SKU do mosaico.`)
      const sGeo = offsetGeometry(e)
      const curved = e.type === 'curve', angle = (node.reversed ? -1 : 1) * (e.params.angle ?? 0)
      const line = new Conveyor({ def: {
        id: node.id, start: { x: p[0], z: p[2] }, startHeading: -node.entry.heading * 180 / Math.PI,
        sections: sGeo ? [1, -1].map(k => ({ type: 'curve', radius: sGeo.r, angle: k * sGeo.sg * sGeo.th * 180 / Math.PI })) // S: dois arcos (o S invertido é o mesmo S)
          : [curved ? { type: 'curve', radius: e.params.radius, angle: angle * 180 / Math.PI } : { type: 'belt', length: node.length }],
        topHeight: p[1], width: e.params.width, speed: e.attributes?.VEL?.trim() ? node.speed : cfg.speed,
        spawn: false, customGeometry: true, sensors: [], endStop: false, wallPass: false, elevated: true,
        maxBoxes: 1000
      }, parent: this.root, skuProvider: () => sku })
      // Geometry is already owned by the equipment; avoid rebuilding an InclineBelt in the donor.
      if (Math.abs(q[1] - p[1]) > 1e-6) line.incline = { to: q[1] }
      const pose = line.poseBox.bind(line)
      line.poseBox = (b: any, at?: any) => {
        // a caixa gira junto com a esteira nas curvas (lona e roletes): segue sempre o sentido do transporte
        {
          const theta = line.path.getPose(Math.max(0, b.s)).theta
          if (b._layoutLine === line) b.yaw -= theta - b._layoutTheta
          b._layoutLine = line; b._layoutTheta = theta
        }
        pose(b, at)
        if (b._ease) b.mesh.position.add(b._ease)   // resto da diferença de altura/posição da troca de esteira (easeFrom)
        if (b._easeYaw) b.mesh.rotation.y += b._easeYaw   // resto do giro da troca (curva → reta desalinhadas): gira aos poucos
      }
      line.def.boxGapAt = () => cfg.gap
      if(cfg===TRANSPORT_PROFILES.BOXPRINT)line.def.boxGapAt=(a:any,b:any)=>Math.max(.03,cfg.pitch-(line.extent(a,a.s)+line.extent(b,b.s))/2)
      if (cfg===TRANSPORT_PROFILES.MINUANO && e.params.accumulateSku !== 1) line.spawnClear = () => !line.boxes.length || line.boxes.at(-1).s > 1.15
      if (e.attributes?.JUNCAO) line.def.boxGapAt = (a: any, b: any) => Math.max(cfg.gap, 1 - (line.extent(a, a.s) + line.extent(b, b.s)) / 2)
      // esteira larga (≥ 1,1 m): duas pistas, caixas lado a lado (ex.: a que recebe várias linhas e leva ao túnel)
      if (e.type === 'conveyor' && !e.params.angle && (e.params.width ?? 0) >= 1.1) line.lanes = [-e.params.width / 4, e.params.width / 4]
      this.lines.set(node.id, line)
      if (e.params.accumulateSku === 1) {
        const count = e.params.accumulateCount ?? 5
        const gate: Gate = { count, pitch: cfg.pitch, released: 0, cycles: 0 }
        this.gates.set(node.id, gate)
        line.def.boxGapAt = (a: any, b: any) => Math.max(cfg.gap, gate.pitch - (line.extent(a, a.s) + line.extent(b, b.s)) / 2)
        line.def.limitAt = (b: any) => {
          const i = line.boxes.indexOf(b)
          return node.length - Math.max(0.36, line.extent(b, b.s) / 2 + 0.06) - i * gate.pitch
        }
        const size = line.extent({ size: [0.6, 0.4], yaw: node.entry.heading }, 0)
        if (node.length < (count - 1) * gate.pitch + size) this.warnings.push(`${e.name}: comprimento insuficiente para acumular ${count} caixas; aumente a esteira.`)
      }
    }
    for (const node of graph.nodes.values()) {
      const line = this.lines.get(node.id); if (!line) continue
      const e = project.equipment[node.id]
      if (mergeLanes(e)) {
        // Merges (Vibra e os do kit 2→1/3→1): zíper e trajetória em curva até a saída única no meio.
        // Preserve the donor's trajectory/orientation/physical queue, with the modern Vibra footprint.
        const merge = Object.create(MergeConveyor.prototype)
        Object.assign(merge, { id: node.id, def: {}, root: new THREE.Group(), items: [], inputs: [], merged: 0, speed: line.speed, halfLength: node.length / 2,
          outTheta: -e.yaw, queue: [], waiting: new Set(), committed: new WeakSet(), last: -Infinity, sensor: { setDetected() {} }, beltMat: { map: { offset: { x: 0 } } } })
        merge.root.position.set(e.position[0], e.position[1] + e.params.height, e.position[2]); merge.root.rotation.y = e.yaw; this.root.add(merge.root)
        merge.next = this.destination(node)
        line.merge = merge
      }
      line.output = () => this.destination(node)
      line.peekOutput = line.output
      // fim da paletização manual: as caixas param no batente (pegáveis) e somem depois de 3 s (ManualPalletizing)
      if (manualRole(e) === 'FIM') { line.output = null; line.peekOutput = null; continue }
      // sorter do kit (pop-up 90° / shoe 45°): a porta lateral sai no ponto de desvio, não na ponta
      const geo = sorterGeometry(e)
      if (geo && /^DIV_/i.test(e.attributes?.JUNCAO ?? '')) {
        const s = /_E$/i.test(e.attributes!.JUNCAO!) ? -1 : 1, c = Math.cos(e.yaw), sn = Math.sin(e.yaw)
        // cada saída lateral: a esteira cuja entrada está na porta daquela saída
        const exits = geo.exits.map((x, k) => {
          const [lx, lz] = [x.port[0], s * x.port[1]], port = [e.position[0] + c * lx + sn * lz, e.position[2] - sn * lx + c * lz]
          const target = node.outgoing.find(id => { const q = this.graph.nodes.get(id)!.entry.position; return Math.hypot(q[0] - port[0], q[2] - port[1]) <= 0.35 })
          return target ? { target, divertS: x.divertS, k } : null
        }).filter((x): x is { target: string; divertS: number; k: number } => !!x)
        const side = exits[0]?.target
        if (side) {
          const sorter: Sorter = { id: node.id, geo, side, exits, straight: node.outgoing.filter(id => !exits.some(x => x.target === id)), obj: objects?.get(node.id)?.userData.sorter ?? (objects?.get(node.id) as any)?.children?.find?.((o: any) => o.userData?.sorter)?.userData.sorter, count: 0, moving: [] }
          this.sorters.set(node.id, sorter)
          const straightNode = { ...node, outgoing: sorter.straight }
          line.output = (b: any) => b?._sortSide ? null : this.destination(straightNode)
          line.peekOutput = line.output
          const previous = line.def.limitAt
          line.def.limitAt = (b: any) => {
            if (b._sortAt !== node.id) {
              b._sortAt = node.id
              if (exits.length === 1) b._sortSide = sorterSendsSide(e, sorter.count++, sorter.straight.length > 0) ? 1 : 0   // meio a meio, ou 1 a cada N para a paletização manual
              else { const k = sorter.count++ % (exits.length + (sorter.straight.length ? 1 : 0)); b._sortSide = k < exits.length ? k + 1 : 0 } // várias saídas: uma caixa para cada, em rodízio
            }
            return Math.min(previous?.(b) ?? Infinity, b._sortSide ? exits[b._sortSide - 1].divertS : Infinity)
          }
        }
      }
    }
    // Vibra zipper: reserve arrival time, retain physical order in each lane, then serve FIFO.
    for (const node of graph.nodes.values()) {
      const line = this.lines.get(node.id), target = node.outgoing.map(id => this.lines.get(id)).find(t => t?.merge)?.merge
      if (!line || !target || this.gates.has(node.id)) continue
      line.def.limitAt = (b: any) => {
        const s = node.length, half = 0.75, extent = line.extent(b, b.s) / 2, stop = Math.max(b.s, s - half - extent - 0.16)
        if (b.s + line.speed / 72 + 0.04 + 1.5 < s - half - extent) return s
        if (!target.committed.has(b)) {
          target.waiting.add(line.id)
          if (line.boxes.some((q: any) => q !== b && q.s > b.s && !target.committed.has(q))) return stop
          if (target.lastLane === line.id && [...target.waiting].some(id => id !== line.id)) return stop
          const arrival = this.clock + Math.max(0, s - b.s) / line.speed
          const gap = (Math.max(b.size[0], b.size[1]) + 0.16) / line.speed
          if (arrival < target.last + gap) return stop
          target.last = arrival; target.lastLane = line.id; target.waiting.delete(line.id); target.committed.add(b); target.queue.push(b); b.ghostMerge = 1
        }
        return target.queue.indexOf(b) > 0 ? stop : s
      }
    }
    this.manual = new ManualPalletizing(project, this.lines, this.root)
    for (const id of this.lines.keys()) {
      const e = project.equipment[id]
      if (manualStart(e) && !this.manual.stations.length) this.warnings.push(`${e.name}: início da paletização manual marcado, mas nenhuma esteira está como "Coleta manual".`)
      if (manualStart(e) && !this.sorters.has(id)) this.warnings.push(`${e.name}: início da paletização manual precisa de um sorter com a saída lateral ligada.`)
    }
    const marked=[...this.lines.keys()].filter(id=>project.equipment[id].params.spawn===1)
    // editor: caixas só nascem onde o usuário marcou "Origem de caixas" (nada de origem adivinhada no meio da linha)
    if (opts.explicitSources && !marked.length && this.lines.size) this.warnings.push('Nenhuma origem de caixas: selecione a esteira onde as caixas entram na linha e marque "Origem de caixas".')
    for (const id of marked.length||opts.explicitSources?marked:graph.sources) if (this.lines.has(id)) this.timers.set(id, 0)
    this.setupTunnels(project)
    for(const node of graph.nodes.values())if(looseOutlet(project,node.id,this.graph)&&!this.tunnels.some(t=>t.entries.includes(node.id)))this.warnings.push(`${project.equipment[node.id].name}: ponta de saída solta; conecte ao destino ou à lateral de outra esteira.`)
  }

  /** Liga as esteiras que encostam nas entradas/saídas marcadas do túnel (shared/tunnel.ts). */
  private setupTunnels(project: Project) {
    for (const t of tunnelEntries(project, this.graph)) {
      const entries = t.entries.filter(id => this.lines.has(id)), exits = t.exits.filter(id => this.lines.has(id))
      const e = project.equipment[t.id]
      if (!entries.length && !exits.length) continue
      if (!exits.length) this.warnings.push(`${e.name}: nenhuma esteira começa numa saída do túnel; as caixas ficam lá dentro.`)
      if (!entries.length) this.warnings.push(`${e.name}: nenhuma esteira termina numa entrada do túnel.`)
      const stage: TunnelStage = { id: t.id, entries, exits, dwell: t.dwell, inside: [], cursor: 0, frozen: 0 }
      this.tunnels.push(stage)
      for (const id of entries) {
        const line = this.lines.get(id), th = line.path.getPose(line.path.length).theta
        // a caixa entra no túnel: anda para dentro da parede até sumir inteira e fica lá até a hora de sair
        const into = {
          canAccept: () => stage.inside.length < 5000,
          accept: (b: any) => { boxTraffic.remove(b); b.onConveyor = null; this.sinking.add({ b, stage, th, speed: line.speed, left: line.extent(b, line.path.length) / 2 + 0.12, fresh: true }) }
        }
        line.output = () => into; line.peekOutput = () => null
      }
      // a saída do túnel não é origem de caixas (a não ser que o usuário marque)
      for (const id of exits) if (project.equipment[id].params.spawn !== 1) this.timers.delete(id)
    }
    this.setupLoaders()
  }

  /** Mesa de carga do túnel: esteira larga (2 pistas) que recebe várias linhas de lado. As linhas acumulam; a mais
   * cheia solta 2 caixas por vez (uma em cada pista), uma barra de metal empurra a dupla um passo à frente, e quando a
   * mesa enche (até ~24 caixas) a esteira anda e o lote inteiro entra no túnel. Depois vem a próxima linha mais cheia. */
  private loaders: Loader[] = []
  private setupLoaders() {
    for (const [id, L] of this.lines) {
      if (!L.lanes || L.merge) continue
      const node = this.graph.nodes.get(id)!
      const feeders = node.incoming.map(f => {
        const fn = this.graph.nodes.get(f)!, s = this.nearestS(node, fn.exit.position)
        const p = L.path.getPose(s), lat = (fn.exit.position[0] - p.x) * -Math.sin(p.theta) + (fn.exit.position[2] - p.z) * Math.cos(p.theta)
        return { id: f, s, side: Math.sign(lat) || 1 }
      }).filter(f => f.s >= 0.05 && this.lines.get(f.id) && !this.lines.get(f.id).merge)
      if (feeders.length < 2) continue
      const w = this.project.equipment[id].params.width
      // corrente de barras (taliscas): uma barra atrás de cada fileira; a corrente só anda para a frente e as barras
      // voltam por baixo da mesa. Passo = caixa (no sentido da esteira) + espessura da barra.
      const along = 0.405, C = 2 * L.path.length, n = Math.max(2, Math.floor(C / (along + 0.025))), pitch = C / n
      const bar = new THREE.InstancedMesh(new THREE.BoxGeometry(0.02, 0.07, w - 0.08).translate(0, 0.035, 0), new THREE.MeshStandardMaterial({ color: 0x9aa3a8, metalness: 0.85, roughness: 0.35 }), n)
      bar.name = 'corrente-de-barras'; bar.frustumCulled = false; L.boxGroup.add(bar)
      const ld: Loader = { id, L, feeders, active: null, phase: 'idle', row: [], count: 0, along, pitch, bar, barS: 0, rest: 0, wait: 0, pushed: 0 }
      L.loader = ld; L.loaderHold = true   // a mesa só anda pela corrente (nunca pela lona)
      // a caixa que espera na ponta da alimentadora para ANTES da borda da mesa (não invade as fileiras empurradas);
      // só avança até a ponta quando é a vez da linha dela
      for (const f of feeders) {
        const FL = this.lines.get(f.id), prev = FL.def.limitAt
        FL.def.limitAt = (b: any) => Math.min(prev?.(b) ?? Infinity, b !== FL.boxes[0] || this.loaderCanTake(ld, f.id) ? Infinity : FL.path.length - FL.extent(b, b.s) / 2 - 0.03)
      }
      this.loaders.push(ld); this.poseBar(ld)
    }
  }
  /** Caixas acumuladas na alimentadora e nas esteiras antes dela (linha única para trás). */
  private queued(id: string) {
    let n = 0, cur: string | undefined = id
    for (let k = 0; cur && k < 8; k++) { n += this.lines.get(cur)?.boxes?.length ?? 0; const inc: string[] = this.graph.nodes.get(cur)?.incoming ?? []; cur = inc.length === 1 ? inc[0] : undefined }
    return n
  }
  private poseBar(ld: Loader) {
    const L = ld.L, len = L.path.length, C = 2 * len, n = ld.bar.count, at = { x: 0, y: 0, z: 0, theta: 0 } as any
    const fake = { lateral: 0, size: [0.4, 0.6, 0.15], yaw: 0 }, o = new THREE.Object3D()
    for (let i = 0; i < n; i++) {
      const u = (((ld.barS + i * ld.pitch) % C) + C) % C, top = u < len, s = top ? u : C - u
      L.poseAt(fake, Math.min(len, Math.max(0, s)), at)
      o.position.set(at.x, at.y - (top ? 0 : 0.16), at.z); o.rotation.set(top ? 0 : Math.PI, -L.path.getPose(Math.min(len, Math.max(0, s))).theta, 0)
      o.updateMatrix(); ld.bar.setMatrixAt(i, o.matrix)
    }
    ld.bar.instanceMatrix.needsUpdate = true
  }
  /** Quanto a corrente ainda anda (só para a frente) até ter uma barra logo atrás do ponto de entrada da linha. */
  private chainTo(ld: Loader, s: number) {
    const target = s - ld.pitch / 2, d = (((target - ld.barS) % ld.pitch) + ld.pitch) % ld.pitch
    return d < 1e-4 ? 0 : d
  }
  private loaderCanTake(ld: Loader, feeder: string) {
    if (ld.phase !== 'fill' || ld.active !== feeder || ld.row.length >= 2) return false
    return !ld.row.length || !ld.row[0]._slide   // a segunda só entra depois que a primeira chegou na pista dela
  }
  private loaderLane(ld: Loader, feeder: string) {
    const f = ld.feeders.find(x => x.id === feeder)!, lanes: number[] = ld.L.lanes
    const far = lanes.find(l => Math.sign(l) === -f.side) ?? lanes[0], near = lanes.find(l => l !== far) ?? lanes[1]
    return ld.row.length ? near : far   // a primeira vai para a pista de lá, a segunda fica na de cá
  }
  private stepLoaders(dt: number) {
    for (const ld of this.loaders) {
      const L = ld.L
      if (ld.phase === 'idle') {
        // escolhe a linha mais cheia; a corrente anda (para a frente) até uma barra ficar atrás da entrada dela
        const best = ld.feeders.map(f => ({ f, n: this.queued(f.id) })).sort((a, b) => b.n - a.n)[0]
        if (!best || best.n === 0) continue
        ld.active = best.f.id; ld.rest = ld.barS + this.chainTo(ld, best.f.s); ld.phase = 'move'
      }
      if (ld.phase === 'move') {
        const d = Math.min(ld.rest - ld.barS, 1.5 * dt)
        ld.barS += d; this.poseBar(ld)
        if (ld.rest - ld.barS < 1e-4) { ld.barS = ld.rest; ld.phase = 'fill'; ld.wait = 0 }
        continue
      }
      if (ld.phase === 'fill') {
        const ready = ld.row.length === 2 && ld.row.every(b => !b._slide)
        ld.wait = ready ? 0 : ld.wait + dt
        if (!ld.row.length && this.queued(ld.active!)) ld.wait = 0
        // dupla pronta (ou uma sozinha quando a linha acabou): a corrente anda um passo
        if (ready || (ld.row.length === 1 && !ld.row[0]._slide && ld.wait > 4 && !this.queued(ld.active!))) { ld.phase = 'push'; ld.pushed = 0; continue }
        if (!ld.row.length && ld.count && ld.wait > 5) { ld.phase = 'discharge'; continue }
        else if (!ld.row.length && !ld.count && ld.wait > 3) { ld.phase = 'idle'; ld.active = null; ld.wait = 0 }
        continue
      }
      if (ld.phase === 'push') {
        const d = Math.min(ld.pitch - ld.pushed, (ld.pitch / 0.35) * dt)
        ld.pushed += d; ld.barS += d; this.poseBar(ld)
        for (const b of L.boxes) { b.s += d; L.poseBox(b) }
        if (ld.pushed >= ld.pitch - 1e-6) {
          ld.count += ld.row.length; ld.row = []
          const front = Math.max(...L.boxes.map((b: any) => b.s))
          if (front + ld.pitch + ld.along / 2 > L.path.length - 0.02 || ld.count >= 24) ld.phase = 'discharge'
          else { ld.phase = 'fill'; ld.wait = 0 }
        }
        continue
      }
      if (ld.phase === 'discharge') {
        // o lote vai inteiro, do jeito que está (grudado, sem abrir espaço), levado pela corrente para dentro do túnel
        const d = L.speed * dt
        ld.barS += d; this.poseBar(ld)
        for (const b of L.boxes) { b.s += d; L.poseBox(b) }
        L.boxes.sort((x: any, y: any) => y.s - x.s)
        while (L.boxes.length && L.boxes[0].s >= L.path.length) { const b = L.boxes[0], t = L.output?.(b); L.takeFront(); b.s = L.path.length; t?.accept(b) }
        if (!L.boxes.length) { ld.count = 0; ld.phase = 'idle'; ld.active = null }
      }
    }
  }


  /** Solta as caixas que já congelaram, em rodízio pelas saídas (se a saída da vez está cheia, tenta a próxima). */
  private stepTunnels() {
    for (const t of this.tunnels) {
      while (t.inside.length && t.inside[0].due <= this.clock + 1e-9 && t.exits.length) {
        const { b } = t.inside[0]
        let done = false
        for (let k = 0; k < t.exits.length && !done; k++) {
          const i = (t.cursor + k) % t.exits.length, line = this.lines.get(t.exits[i])
          b.yaw = undefined; b._layoutLine = null   // assume o rumo da esteira de saída
          if (!line.canAccept(b)) continue
          // sai de dentro da parede andando (nasce atrás do início da esteira, como a origem de caixas)
          b.frozen = true; line.accept(b); b.s = -line.extent(b, 0) / 2 - 0.05; line.poseBox(b)
          t.inside.shift(); t.cursor = i + 1; t.frozen++; done = true
        }
        if (!done) break
      }
    }
  }

  /** Entrada pela lateral (T): a caixa entra na linha onde está (fora do eixo, sobre a borda) e escorrega de lado até
   * o meio enquanto a linha a leva, girando para a posição que cabe na largura da esteira — sem salto nem atravessar
   * a lateral. stepSlides termina o movimento. */
  /** Entrada de lado: em que pista da esteira a caixa cabe agora (0 = esteira comum; null = nenhuma livre).
   * Na esteira de duas pistas fica a que tem mais espaço livre em volta do ponto de entrada. */
  private laneFor(target: any, b: any, entryS: number): number | null {
    const lanes: number[] = target.lanes ?? [0], keep = b.lateral
    let best: number | null = null, bestRoom = -Infinity
    for (const lane of lanes) {
      const near = target.boxes.filter((q: any) => q !== b && (!target.lanes || Math.abs((q._slide?.to ?? q.lateral ?? 0) - lane) < 0.3))
      const room = Math.min(Infinity, ...near.map((q: any) => Math.abs(q.s - entryS) - (target.extent(q, q.s) + target.extent(b, entryS)) / 2))
      if (room < 0.15) continue
      b.lateral = lane; const at = { x: 0, y: 0, z: 0 }; target.poseAt(b, entryS, at); b.lateral = keep
      if (boxTraffic.blocked(b, at.x, at.y, at.z, target.psi(b))) continue
      if (room > bestRoom) { bestRoom = room; best = lane }
    }
    return best
  }
  private slideIn(b: any, line: any, from: THREE.Vector3, speed: number, to = 0) {
    const p = line.path.getPose(Math.max(0, b.s)), th = p.theta
    const lat = (from.x - p.x) * -Math.sin(th) + (from.z - p.z) * Math.cos(th)
    if (Math.abs(lat - to) < 0.01) { b.lateral = to; return }
    const across = (yaw: number) => Math.abs(Math.sin(th + yaw)) * b.size[0] + Math.abs(Math.cos(th + yaw)) * b.size[1]
    const yaw0 = b.yaw ?? -th
    const options = [0, Math.PI / 2, -Math.PI / 2].map(k => yaw0 + k)
    const room = line.lanes ? line.width / 2 : line.width   // esteira de duas pistas: a caixa cabe na pista dela
    const fits = options.filter(y => across(y) <= room - 0.02)
    const yaw1 = (fits.length ? fits : [options.reduce((a, y) => across(y) < across(a) ? y : a)])[0]
    b.lateral = lat; b.yaw = yaw0
    b._slide = { lat0: lat, to, yaw0, yaw1, speed: Math.max(0.1, speed), fresh: true }   // fresh: neste quadro a alimentadora já andou
    this.sliding.add(b)
  }
  private stepSlides(dt: number) {
    for (const b of this.sliding) {
      const m = b._slide, line = b.onConveyor
      if (!m || !line) { this.sliding.delete(b); continue }
      if (m.fresh) { m.fresh = false; continue }
      const to = m.to ?? 0, rest = b.lateral - to
      const lat = to + Math.sign(rest) * Math.max(0, Math.abs(rest) - m.speed * dt)
      // o giro tem ritmo próprio (até 120°/s, suave no começo e no fim): preso ao deslize curto, a caixa rodopiava
      const span = Math.abs(m.yaw1 - m.yaw0)
      m.t = Math.min(1, (m.t ?? 0) + (span > 1e-4 ? dt * THREE.MathUtils.degToRad(120) / (span * 1.5) : 1))
      const ease = m.t * m.t * (3 - 2 * m.t)
      b.lateral = lat; b.yaw = m.yaw0 + (m.yaw1 - m.yaw0) * ease
      if (lat === to && m.t >= 1) { b.lateral = to; b.yaw = m.yaw1; delete b._slide; this.sliding.delete(b) }
      b._layoutLine = null   // giro da transferência é o novo rumo da caixa nesta linha
      line.poseBox(b)
    }
  }

  /** Troca de esteira com degrau (uma mais alta que a outra, pontas desencontradas): em vez de a caixa saltar para a
   * pose da nova esteira num quadro, ela guarda a diferença e a desfaz aos poucos (stepEases), a até 0,5 m/s. */
  private easeFrom(b: any, from: THREE.Vector3, fromYaw?: number) {
    const line = b.onConveyor
    if (typeof line?.poseBox !== 'function' || !b.mesh) return   // merge: tem trajeto próprio
    // a caixa já andou neste quadro na esteira de antes: se a nova ainda vai andar neste quadro, ela espera o próximo
    // (senão anda duas vezes num quadro só e parece um salto)
    if (line._tick !== this.tick && !(b.yieldT > 0)) b.yieldT = 1e-9
    delete b._ease; delete b._easeYaw
    if (fromYaw !== undefined && line.path) {
      // a caixa se endireita no sentido da nova esteira (lado comprido ou curto, o que estiver mais perto)
      const rel = (b.yaw ?? 0) + line.path.getPose(Math.max(0, b.s)).theta, q = Math.PI / 2
      b.yaw -= rel - Math.round(rel / q) * q
    }
    line.poseBox(b)
    if (fromYaw !== undefined) {
      // a caixa chega girada do jeito que estava; o giro que falta para a nova esteira é feito aos poucos
      const dy = Math.atan2(Math.sin(fromYaw - worldYaw(b.mesh)), Math.cos(fromYaw - worldYaw(b.mesh)))
      if (Math.abs(dy) > 0.005 && Math.abs(dy) < Math.PI / 3) { b._easeYaw = dy; this.easing.add(b) }
    }
    const off = from.clone().sub(b.mesh.position), d = off.length()
    if (d >= 0.004 && d <= 0.4) { b._ease = off; this.easing.add(b) }
    line.poseBox(b)
  }
  private stepEases(dt: number) {
    for (const b of this.easing) {
      const line = b.onConveyor
      if ((!b._ease && !b._easeYaw) || typeof line?.poseBox !== 'function') { delete b._ease; delete b._easeYaw; this.easing.delete(b); continue }
      if (b._ease) { const d = b._ease.length(), left = Math.max(0, d - 0.5 * dt); if (left < 1e-4) delete b._ease; else b._ease.multiplyScalar(left / d) }
      if (b._easeYaw) { const y = b._easeYaw, left = Math.max(0, Math.abs(y) - THREE.MathUtils.degToRad(90) * dt); if (left < 1e-4) delete b._easeYaw; else b._easeYaw = Math.sign(y) * left }
      if (!b._ease && !b._easeYaw) this.easing.delete(b)
      line.poseBox(b)
    }
  }

  /** Caixa chegando ao fim da esteira de entrada do túnel: segue andando para dentro da parede até sumir inteira. */
  private stepSinking(dt: number) {
    for (const k of [...this.sinking]) {
      if (k.fresh) { k.fresh = false; continue }   // neste passo a esteira já levou a caixa até a ponta
      const step = Math.min(k.left, k.speed * dt)
      k.left -= step
      k.b.mesh.position.x += Math.cos(k.th) * step; k.b.mesh.position.z += Math.sin(k.th) * step
      if (k.left <= 1e-6) {
        k.b.mesh.removeFromParent(); this.sinking.delete(k)
        k.stage.inside.push({ b: k.b, due: this.clock + k.stage.dwell })
      }
    }
  }

  private profile(e: Equipment) {
    const name = e.params.accumulateSku === 1 ? 'BOXPRINT' : e.attributes?.PROFILE ?? (e.attributes?.MODULE === 'VIBRA_MERGE' ? 'VIBRA' : 'BOXPRINT')
    return TRANSPORT_PROFILES[name as keyof typeof TRANSPORT_PROFILES] ?? TRANSPORT_PROFILES.MINUANO
  }

  private findSku(start: string): string {
    const todo = [start], seen = new Set<string>()
    for (let i = 0; i < todo.length; i++) {
      const id = todo[i]; if (seen.has(id)) continue; seen.add(id)
      const sku = this.pallets?.skuForFeed(id); if (sku) return sku
      todo.push(...(this.graph.nodes.get(id)?.outgoing ?? []))
    }
    return 'SKU-A'
  }

  private destination(node: FlowNode): Target | null {
    if (!node.outgoing.length) return {
      canAccept: b => this.pallets?.canAcceptBox(node.id,b) ?? true,
      accept: b => {
        boxTraffic.remove(b)
        if (!this.pallets?.acceptBox(node.id, b)) b.dispose()
        this.delivered++; this.deliveredByNode[node.id] = (this.deliveredByNode[node.id] ?? 0) + 1
        this.recordDelivery(b,node.id)
      }
    }
    const turn = this.turns.get(node.id) ?? 0, id = node.outgoing[turn % node.outgoing.length], target = this.lines.get(id)
    if (!target) return null
    const lock = () => !this.locks.has(id) && !this.locks.has(node.id)
    if (target.merge) return { canAccept: b => lock() && (!target.merge.queue.length || target.merge.queue[0] === b) && target.merge.canAccept(b), accept: b => { const from = b.mesh.position.clone(); target.merge.queue.shift(); b.ghostMerge = 0; target.merge.accept(b); if (target.merge._tick !== this.tick) { const it = target.merge.items.at(-1); if (it?.b === b) it.hold = true } this.easeFrom(b, from); this.turns.set(node.id, turn + 1) } }
    // Minuano lateral joins transfer at the real nearest trunk coordinate (acceptAt).
    const entryS = this.nearestS(this.graph.nodes.get(id)!, node.exit.position)
    { const src = this.lines.get(node.id); if (src) src.feedsSide = entryS >= 0.05 ? target : null }   // entra de lado: dá a preferência à principal (BoxTraffic)
    return {
      canAccept: b => {
        if (!lock()) return false
        if (entryS < 0.05) return target.canAccept(b)
        if (target.loader) return this.loaderCanTake(target.loader, node.id)
        return this.laneFor(target, b, entryS) !== null
      },
      accept: b => {
        const from = b.mesh.position.clone(), fromYaw = worldYaw(b.mesh), source = this.lines.get(node.id)
        target.accept(b)
        if (entryS >= 0.05) { const lane = target.loader ? this.loaderLane(target.loader, node.id) : this.laneFor(target, b, entryS) ?? 0; if (target.loader) target.loader.row.push(b); b.s = entryS; target.boxes.sort((a: any, q: any) => q.s - a.s); this.slideIn(b, target, from, source?.speed ?? target.speed, lane); target.poseBox(b) }
        else {
          // ponta com ponta sobrepostas (a de trás passa um pouco por cima do começo da seguinte): a caixa entra onde já
          // está, sem voltar para o começo da esteira
          const s0 = this.nearestS(this.graph.nodes.get(id)!, [from.x, from.y, from.z])
          if (s0 > 0.005 && s0 < 0.4 && target.boxes.every((q: any) => q === b || q.s - target.extent(q, q.s) / 2 > s0 + target.extent(b, s0) / 2)) { b.s = s0; target.boxes.sort((a: any, q: any) => q.s - a.s); target.poseBox(b) }
        }
        this.easeFrom(b, from, entryS >= 0.05 ? undefined : fromYaw)   // entrada lateral já gira no slideIn
        this.turns.set(node.id, turn + 1)
      }
    }
  }

  private nearestS(node: FlowNode, position: number[]): number {
    if (this.project.equipment[node.id].type === 'conveyor') {
      const p=node.entry.position
      return Math.max(0,Math.min(node.length,(position[0]-p[0])*Math.cos(node.entry.heading)-(position[2]-p[2])*Math.sin(node.entry.heading)))
    }
    let best = 0, distance = Infinity
    for (let i = 0; i <= 100; i++) {
      const s = node.length * i / 100, p = node.pose(s).position, d = Math.hypot(p[0] - position[0], p[2] - position[2])
      if (d < distance) { best = s; distance = d }
    }
    return best
  }

  private release(id: string, gate: Gate) {
    const line = this.lines.get(id), node = this.graph.nodes.get(id)!
    if (gate.train || line.boxes.length < gate.count) return
    const batch = line.boxes.slice(0, gate.count)
    if (batch.some((b: any) => b.s < line.def.limitAt(b) - 0.006 || b.sku !== batch[0].sku)) return
    const route:TrainNode[] = [node], seen = new Set([id]), usedSorters: Sorter[] = []
    let handoff: string | undefined
    for (;;) {
      const tail = route.at(-1)!, turn = this.turns.get(tail.id) ?? 0, sorter = this.sorters.get(tail.id), te = this.project.equipment[tail.id]
      let next = tail.outgoing[turn % Math.max(1, tail.outgoing.length)]
      // sorter marcado como início da paletização manual: o trem inteiro segue a regra do sorter (lateral ou reto, 1 a cada N)
      if (sorter && manualStart(te)) { next = sorterSendsSide(te, sorter.count, sorter.straight.length > 0) ? sorter.side : sorter.straight[turn % sorter.straight.length]; usedSorters.push(sorter) }
      if (!next) break
      // esteira da paletização manual: o trem termina aqui e entrega as caixas, uma a uma, à esteira (pegáveis com [E])
      if (manualRole(this.project.equipment[next])) { if (!this.lines.has(next)) return; handoff = next; break }
      if (seen.has(next) || !this.lines.has(next)) return
      const target=this.graph.nodes.get(next)!, lateral=this.graph.lateralEntries.get(tail.id)
      const entryS=lateral?.target===next?lateral.s:this.nearestS(target,tail.exit.position)
      if(entryS>.05) {
        const endS=Math.min(target.length,entryS+.4), a=new THREE.Vector3(...tail.exit.position),c=new THREE.Vector3(...target.pose(entryS).position),b=new THREE.Vector3(...target.pose(endS).position)
        const curve=new THREE.QuadraticBezierCurve3(a,c,b), length=curve.getLength()
        const pose=(s:number)=>{const t=length?Math.max(0,Math.min(1,s/length)):1,p=curve.getPointAt(t),v=curve.getTangentAt(t);return {position:p.toArray() as [number,number,number],heading:Math.atan2(-v.z,v.x)}}
        route.push({...target,length,transfer:true,entry:pose(0),exit:pose(length),pose})
        route.push({...target,startS:endS,length:target.length-endS,entry:target.pose(endS),pose:(s,out)=>target.pose(endS+s,out)})
      }else route.push(target)
      seen.add(next)
    }
    if (route.some(n => this.locks.has(n.id) || (n.id !== id && (this.lines.get(n.id).boxes.length || this.lines.get(n.id).merge?.items.length)))) return
    if (this.pallets?.canAcceptBox(route.at(-1)!.id,batch[0]) === false) return
    if (handoff && !this.lines.get(handoff).canAccept(batch[0])) return
    const train: Train = { gate, source: id, members: [], route, length: route.reduce((s, n) => s + n.length, 0), progress: batch[0].s, pitch: gate.pitch, delivered: 0, boxprint: true, handoff }
    for (const so of usedSorters) so.count++
    // Formation table takes ownership as the leading face enters its transfer zone.
    // Waiting for the centre at the endpoint would collide with an already formed near-side slot.
    if (this.pallets?.skuForFeed(route.at(-1)!.id)) train.length -= this.lines.get(route.at(-1)!.id).extent(batch[0],route.at(-1)!.length)/2 + 0.04
    for (let i = 0; i < gate.count; i++) {
      const b = line.takeFront(); b.layoutTrain = train; b._trainIndex = i
      b.layoutBatchSource=id
      b._trainNode = id; b._trainHeading = node.pose(b.s).heading
      this.root.attach(b.mesh); train.members.push(b)
    }
    gate.train = train; gate.released += gate.count; gate.cycles++
    for (const n of route) this.locks.set(n.id, train)
    this.trains.add(train)
    return true
  }

  private moveTrain(train: Train, dt: number) {
    const routePose = (distance: number, b: any) => {
      let d = distance, node = train.route[0]
      for (const n of train.route) { node = n; if (d <= n.length) break; d -= n.length }
      const p = node.pose(d), e=this.project.equipment[node.id], line=this.lines.get(node.id)
      const turns = e.type === 'curve' && e.attributes?.TKF5_TIPO !== 'ROL'
      const yaw = b.yaw + (turns ? p.heading - (b._trainNode === node.id ? b._trainHeading : node.entry.heading) : 0)
      const at={x:0,y:0,z:0},s=d+(node.startS??0)
      if(node.transfer){at.x=p.position[0];at.y=p.position[1]+b.size[2]/2+.002;at.z=p.position[2]}
      else line.poseAt(b,s,at)
      return { node, d:s, p, at, yaw }
    }
    const remaining = train.length - train.progress + (train.members[0]?._trainIndex ?? 0) * train.pitch
    const speed = train.boxprint ? (remaining >= 5 ? 2 : 1.4) : this.lines.get(train.source).speed
    const next = train.progress + speed * dt
    const poses = train.members.map(b => ({ b, ...routePose(Math.min(train.length, next - b._trainIndex * train.pitch), b) }))
    // Shared progress: one blocked box stops the entire train, as in BoxPrintNetwork.
    if (poses.some(({ b, at, yaw }) => !this.trainClear(train,b,at,yaw))) return
    if (poses.some(({ b }) => next - b._trainIndex * train.pitch >= train.length && (train.handoff ? !this.lines.get(train.handoff).canAccept(b) : this.pallets?.canAcceptBox(train.route.at(-1)!.id,b)===false))) return
    train.progress = next
    for (const { b, node, d, p, at, yaw } of poses) {
      b.yaw = yaw; b.s = d; b._trainNode = node.id; b._trainHeading = p.heading
      // Same normal-to-belt height and incline quaternion as ordinary reference boxes.
      if(node.transfer){b.mesh.position.set(at.x,at.y,at.z);b.mesh.rotation.set(0,yaw,0);boxTraffic.set(b,at.x,at.y,at.z,yaw)}
      else Conveyor.prototype.poseBox.call(this.lines.get(node.id),b)
      if (next - b._trainIndex * train.pitch >= train.length) {
        const sink = train.route.at(-1)!.id
        boxTraffic.remove(b); b.layoutTrain = null
        if (train.handoff) { train.members.splice(train.members.indexOf(b), 1); train.delivered++; this.lines.get(train.handoff).accept(b); continue }
        if (!this.pallets?.acceptBox(sink, b)) b.dispose()
        train.members.splice(train.members.indexOf(b), 1); train.delivered++; this.delivered++
        this.deliveredByNode[sink] = (this.deliveredByNode[sink] ?? 0) + 1
        this.recordDelivery(b,sink)
      }
    }
    if (!train.members.length) {
      for (const id of new Set(train.route.map(n=>n.id))) { this.locks.delete(id); this.turns.set(id, (this.turns.get(id) ?? 0) + 1) }
      train.gate.train = undefined; this.trains.delete(train)
    }
  }

  private recordDelivery(box:any,sink:string) {
    const source=box.layoutBatchSource??box.layoutSource
    if(!source)return
    const mosaic=Object.values(this.project.equipment).find(e=>e.type==='mosaic'&&e.connections.some(c=>c.pointId==='in'&&c.targetId===sink))
    const key=mosaic?.id??sink, counts=this.deliveredBySource[source]??={}
    counts[key]=(counts[key]??0)+1
  }

  /** BoxPrint's oriented-box clearance also sees boxes on the table, robot and loaded pallets. */
  private trainClear(train: Train, box: any, at: {x:number;y:number;z:number}, yaw: number): boolean {
    const candidate=new OBB(new THREE.Vector3(at.x,at.y,at.z),new THREE.Vector3(box.size[0]/2-.0005,box.size[2]/2-.0005,box.size[1]/2-.0005),new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationY(yaw)))
    for(const other of productBank.boxes) {
      if(other===box||other.layoutTrain===train||!other.mesh.parent)continue
      other.mesh.updateWorldMatrix(true,false)
      const center=new THREE.Vector3().setFromMatrixPosition(other.mesh.matrixWorld)
      if(center.distanceToSquared(candidate.center)>1.6)continue
      const shape=new OBB(center,new THREE.Vector3(other.size[0]/2-.0005,other.size[2]/2-.0005,other.size[1]/2-.0005),new THREE.Matrix3().setFromMatrix4(other.mesh.matrixWorld))
      if(candidate.intersectsOBB(shape))return false
    }
    return true
  }

  step(dt: number) {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('dt inválido')
    this.hanging.step(dt); this.accumulator += dt
    while (this.accumulator + 1e-9 >= 1 / 60) {
      this.accumulator -= 1 / 60; this.clock += 1 / 60; this.tick++
      for (const [id, time] of this.timers) {
        const line = this.lines.get(id), gate = this.gates.get(id), cfg = this.profile(this.project.equipment[id]), t = time + 1 / 60
        const requested=this.project.equipment[id].params.spawnInterval, interval=Number.isFinite(requested)&&requested>0?requested:cfg.spawn
        // rajada: N caixas seguidas (uma atrás da outra, assim que houver espaço) a cada `interval` s; N = 1 é o modo de sempre
        const burst = Math.max(1, Math.round(this.project.equipment[id].params.spawnBurst ?? 1))
        let left = this.burstLeft.get(id) ?? 0
        if (!left && t >= interval) { left = burst; this.timers.set(id, 0) } else this.timers.set(id, Math.min(t, interval))
        if (left && !this.locks.has(id) && (!gate || line.boxes.length < gate.count) && this.stats().active < 1000 && line.spawnClear()) { const box=line.spawn();box.layoutSource=id;this.spawned++; left-- }
        this.burstLeft.set(id, left)
      }
      for (const [id, line] of [...this.lines].reverse()) {
        if (line.merge) { line.merge.next = this.destination(this.graph.nodes.get(id)!); line.merge._tick = this.tick; line.merge.update(1 / 60, true) }
        else { line._tick = this.tick; line.update(1 / 60, !this.locks.has(id) && !line.loaderHold) }
      }
      const gates=[...this.gates],start=this.gateCursor
      for(let i=0;i<gates.length;i++){const index=(start+i)%gates.length,[id,gate]=gates[index];if(this.release(id,gate))this.gateCursor=(index+1)%gates.length}
      for (const train of this.trains) this.moveTrain(train, 1 / 60)
      for (const sorter of this.sorters.values()) this.stepSorter(sorter, 1 / 60)
      this.stepSlides(1 / 60)
      this.stepEases(1 / 60)
      this.stepSinking(1 / 60)
      this.stepLoaders(1 / 60)
      this.stepTunnels()
      this.manual.update(1 / 60)
    }
  }

  /** Desvio no sorter: a caixa marcada para a lateral para no ponto de desvio e sai de lado (pop-up: roletes sobem e
   * ela sai a 90° sem girar; shoe: a fileira de sapatas a empurra a 45°) até a entrada da esteira lateral. */
  private stepSorter(sorter: Sorter, dt: number) {
    const line = this.lines.get(sorter.id), node = this.graph.nodes.get(sorter.id)!
    if (!line) return
    const popup = sorter.geo.kind === 'POPUP', wheel = sorter.geo.kind === 'WHEEL'
    // caixa que chegou ao ponto de desvio da sua saída: sai da esteira e começa a transferência (uma por vez em cada saída)
    const ready = line.boxes.find((b: any) => b._sortSide && b.s >= sorter.exits[b._sortSide - 1].divertS - 0.006 && !sorter.moving.some(m => m.target === sorter.exits[b._sortSide - 1].target))
    const exitId = ready ? sorter.exits[ready._sortSide - 1].target : sorter.side, target = this.lines.get(exitId), targetNode = this.graph.nodes.get(exitId)!
    if (ready && target) {
      line.boxes.splice(line.boxes.indexOf(ready), 1); boxTraffic.remove(ready); ready.onConveyor = null
      this.root.attach(ready.mesh)
      const from = new THREE.Vector3(...node.pose(ready.s).position), to = new THREE.Vector3(...targetNode.entry.position)
      const pts = [from, to]
      if (!popup) { // shoe / rodinhas: diagonal até a porta e depois no eixo da saída
        const into = new THREE.Vector3(...targetNode.pose(Math.min(0.35, targetNode.length)).position)
        pts.push(into)
      }
      const total = pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0)
      sorter.moving.push({ b: ready, pts, d: 0, total, dwell: popup ? 0.35 : wheel ? 0.15 : 1e-9, target: exitId })   // shoe: 1 quadro (a caixa já andou neste no sorter)
      ready._sortSide = false
    }
    const speed = line.speed
    for (const m of [...sorter.moving]) {
      if (m.dwell > 0) { m.dwell -= dt; continue }   // pop-up: espera os roletes subirem
      if (m.d < m.total) m.d = Math.min(m.total, m.d + speed * dt)
      let d = m.d, i = 0
      while (i < m.pts.length - 2 && d > m.pts[i].distanceTo(m.pts[i + 1])) { d -= m.pts[i].distanceTo(m.pts[i + 1]); i++ }
      const p = m.pts[i].clone().lerp(m.pts[i + 1], Math.min(1, d / (m.pts[i].distanceTo(m.pts[i + 1]) || 1)))
      const y = p.y + m.b.size[2] / 2 + 0.002
      m.b.mesh.position.set(p.x, y, p.z); m.b.mesh.rotation.set(0, m.b.yaw, 0); boxTraffic.set(m.b, p.x, y, p.z, m.b.yaw)
      const target = this.lines.get(m.target), targetNode = this.graph.nodes.get(m.target)!
      if (m.d >= m.total - 1e-6) {
        const enter = popup ? 0 : Math.min(0.35, targetNode.length)
        if (enter < 0.05 ? target.canAccept(m.b) : target.boxes.every((q: any) => Math.abs(q.s - enter) >= (target.extent(q, q.s) + target.extent(m.b, enter)) / 2 + 0.1)) {
          const from = m.b.mesh.position.clone(), fromYaw = worldYaw(m.b.mesh)
          boxTraffic.remove(m.b); target.accept(m.b)
          if (enter >= 0.05) { m.b.s = enter; target.boxes.sort((a: any, q: any) => q.s - a.s); target.poseBox(m.b) }
          this.easeFrom(m.b, from, fromYaw)   // sai do sorter e se endireita no sentido da esteira de saída
          sorter.moving.splice(sorter.moving.indexOf(m), 1)
        }
      }
    }
    const obj = sorter.obj
    if (!obj) return
    if (wheel) { // rodas de cada saída sobem quando uma caixa vai sair por ela
      sorter.exits.forEach((x, i) => obj.diverts?.[i]?.setPop(sorter.moving.some(m => m.target === x.target) || line.boxes.some((b: any) => b._sortSide === i + 1 && b.s > x.divertS - 0.25) ? 1 : 0))
      return
    }
    if (popup) { obj.setPop(sorter.moving.length || line.boxes.some((b: any) => b._sortSide && b.s > sorter.geo.divertS - 0.25) ? 1 : 0); obj.update(dt, speed) }
    else {
      const L = node.length, half = (b: any) => [b.size[0] / 2, b.size[2] / 2, b.size[1] / 2]
      // dest = índice da saída (shoe grande tem uma chave por saída); a caixa em transferência anda na diagonal do ângulo
      const items = line.boxes.map((b: any) => ({ x: -L / 2 + b.s, dest: b._sortSide ? sorter.exits[b._sortSide - 1].k : -1, half: half(b) }))
      for (const m of sorter.moving) {
        const x = sorter.exits.find(q => q.target === m.target) ?? sorter.exits[0]
        items.push({ x: -L / 2 + x.divertS + m.d * Math.cos(sorter.geo.angle), dest: x.k, half: half(m.b) })
      }
      obj.update(dt, speed, items)
    }
  }

  // Real boxes render through the donor's ProductBank; the legacy renderer only draws nória products.
  products() { return this.hanging.products() }
  stats() {
    const h = this.hanging.stats()
    let active = h.active, blocked = h.blocked
    for (const line of this.lines.values()) { active += line.merge?.items.length ?? line.boxes.length; if (line.stillFor > 0.1) blocked += line.boxes.length }
    for (const train of this.trains) active += train.members.length
    for (const s of this.sorters.values()) active += s.moving.length
    for (const t of this.tunnels) active += t.inside.length
    active += this.sinking.size
    return { time: this.clock, active, spawned: this.spawned + h.spawned, delivered: this.delivered + h.delivered, blocked, arrivals: h.arrivals, deliveredByNode: { ...h.deliveredByNode, ...this.deliveredByNode },deliveredBySource:structuredClone(this.deliveredBySource), manual: this.manual.stats() }
  }
  dispose() {
    for (const line of this.lines.values()) for (const b of line.merge?.boxes ?? line.boxes) b.dispose()
    for (const train of this.trains) for (const b of train.members) b.dispose()
    for (const s of this.sorters.values()) for (const m of s.moving) m.b.dispose()
    for (const t of this.tunnels) for (const q of t.inside) q.b.dispose()
    for (const k of this.sinking) k.b.dispose()
    this.sinking.clear(); this.sliding.clear(); this.easing.clear()
    this.manual.dispose()
    this.root.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose();for(const m of [o.material].flat())m.dispose()}})
    this.root.removeFromParent(); this.lines.clear(); this.trains.clear(); this.locks.clear()
  }
}
