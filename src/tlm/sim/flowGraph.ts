import type { Equipment, Project, Vec3 } from '../shared/model'

export type ProductKind = 'box' | 'hanging'
export interface FlowPose { position: Vec3; heading: number }
export interface FlowNode {
  inputPoints?: Vec3[]
  id: string; kind: ProductKind; length: number; speed: number; reversed: boolean
  incoming: string[]; outgoing: string[]; entry: FlowPose; exit: FlowPose
  /** s in meters, clamped to [0,length]; heading is Three.js positive Y yaw.
   * A supplied output object avoids allocations in simulation ticks. Hanging
   * poses are at the rail, not the carcass center; renderer owns the hook drop.
   */
  pose(s: number, out?: FlowPose): FlowPose
}
export interface FlowGraph {
  nodes: Map<string, FlowNode>; edges: { from: string; to: string; explicit: boolean }[]
  sources: string[]; exits: string[]; merges: string[]; diversions: string[]; warnings: string[]
}

/** Real TKF5 fixture has TKF_SENT=E/D (curve handedness), NOT a reverse-flow
 * flag. Never infer reversal from these values, motor LADO, or TKF_SENT.
 * Only an explicit SENT reversal marker is trusted; SVG/IHM stays in->out.
 */
/** Porta lateral da mesa de junção (attributes.JUNCAO = MERGE_E|MERGE_D|DIV_E|DIV_D; E = esquerda do fluxo, −Z local).
 * Posição local no topo, direção para fora (convenção de connect.ts) e se é saída (desvio) ou entrada (merge). */
export function junctionSide(e: Pick<Equipment, 'type' | 'params' | 'attributes'>): { position: Vec3; yaw: number; div: boolean } | null {
  const m = /^(MERGE|DIV)_(E|D)$/.exec((e.attributes?.JUNCAO ?? '').trim().toUpperCase())
  if (!m || e.type !== 'conveyor') return null
  const L = e.params.length ?? 4, W = e.params.width ?? 0.6, h = e.params.height ?? 0.8, div = m[1] === 'DIV', s = m[2] === 'E' ? -1 : 1
  const sorter = div ? sorterGeometry(e) : null
  if (sorter) return { position: [sorter.port[0], h, s * sorter.port[1]], yaw: -s * sorter.angle, div }
  return { position: [div ? L / 2 - 0.35 : -L / 2 + 0.35, h, (s * W) / 2], yaw: (-s * Math.PI) / 2, div }
}

/** Merges com várias entradas na cauda (attributes.MODULE): Vibra (3 entradas) e os merges do kit esteiras-3d
 * (KIT_MERGE2 = 2→1, KIT_MERGE3 = 3→1). Devolve as entradas na ordem das portas (a primeira é a 'in'), com o
 * deslocamento lateral (z local) de cada pista; a saída é única, no meio da ponta. null = não é merge. */
export function mergeLanes(e: Pick<Equipment, 'type' | 'params' | 'attributes'>): { id: string; z: number }[] | null {
  if (e.type !== 'conveyor') return null
  const W = e.params.width ?? 1, m = e.attributes?.MODULE
  if (m === 'VIBRA_MERGE') return [{ id: 'in', z: 0 }, { id: 'in-left', z: -W / 3 }, { id: 'in-right', z: W / 3 }]
  if (m === 'KIT_MERGE2') return [{ id: 'in', z: -W / 4 }, { id: 'in-2', z: W / 4 }]
  if (m === 'KIT_MERGE3') return [{ id: 'in', z: 0 }, { id: 'in-2', z: -W / 3 }, { id: 'in-3', z: W / 3 }]
  return null
}

/** Esteira em S (attributes.MODULE = KIT_OFFSET): uma esteira só, com as duas pontas retas no sentido do fluxo, que
 * desloca a linha `params.offset` m para o lado (+ = +Z local) ao longo de `params.length` m. Dois arcos iguais e
 * opostos ocupam todo o comprimento: θ = 2·atan(|d|/L), r = L/(2·sen θ). Entrada em (−L/2, −d/2), saída em (L/2, d/2).
 * null = não é S (ou desvio ~0: vira reta comum). */
export function offsetGeometry(e: Pick<Equipment, 'type' | 'params' | 'attributes'>): { L: number; d: number; r: number; th: number; sg: number; len: number } | null {
  if (e.type !== 'conveyor' || e.attributes?.MODULE !== 'KIT_OFFSET') return null
  const L = e.params.length ?? 2, d = Number(e.params.offset) || 0
  if (Math.abs(d) < 1e-3 || L <= 0) return null
  const th = 2 * Math.atan(Math.abs(d) / L), r = L / (2 * Math.sin(th))
  return { L, d, r, th, sg: Math.sign(d), len: 2 * r * th }
}

/** Ponto local do S a `u` m da entrada (x, z) e a variação do rumo (mesma convenção das curvas: rumo = yaw − sg·t). */
export function offsetLocal(g: NonNullable<ReturnType<typeof offsetGeometry>>, u: number): { x: number; z: number; h: number } {
  const half = g.len / 2
  if (u > half) { const m = offsetLocal(g, g.len - u); return { x: -m.x, z: -m.z, h: m.h } } // o S é simétrico pelo centro
  const t = Math.max(0, u) / g.r
  return { x: -g.L / 2 + g.r * Math.sin(t), z: -g.d / 2 + g.sg * g.r * (1 - Math.cos(t)), h: -g.sg * t }
}

/** Sorters do kit (attributes.SORTER): ponto de desvio `divertS` (m desde a entrada), porta lateral em coordenadas locais
 * para o lado +Z (x, z) e ângulo da saída. POPUP: a caixa para no meio e sai a 90°. SHOE: chave a 0,6 m da cauda e
 * fileira de sapatas a 45° (mesmas medidas de createShoeSorter do kit). */
export type SorterExit = { divertS: number; port: [number, number]; switchS?: number }
export function sorterGeometry(e: Pick<Equipment, 'params' | 'attributes'>): { kind: 'POPUP' | 'SHOE' | 'WHEEL'; divertS: number; port: [number, number]; angle: number; switchS: number; exits: SorterExit[]; run: number } | null {
  const kind = (e.attributes?.SORTER ?? '').toUpperCase(), L = e.params.length ?? 1.2, W = e.params.width ?? 0.6
  if (kind === 'POPUP') return { kind, divertS: L / 2, switchS: L / 2, port: [0, W / 2], angle: Math.PI / 2, exits: [{ divertS: L / 2, port: [0, W / 2] }], run: 0 }
  if (kind === 'WHEEL') {
    // sorter de rodinhas (kit createWheelDivert): em cada saída as rodas sobem e levam a caixa em diagonal (30° no DWG
    // "SORTER 30° 3 SAÍDAS") do centro até a lateral; params.exit1..exit6 = onde começa cada desvio (m desde a entrada)
    const angle = ((Number(e.params.divertAngle) || 30) * Math.PI) / 180, face = W / 2, run = face / Math.tan(angle)
    const exits: SorterExit[] = [1, 2, 3, 4, 5, 6].map(k => Number(e.params[`exit${k}`])).filter(v => Number.isFinite(v) && v >= 0 && v + run <= L + 1e-6)
      .sort((a, b) => a - b).map(v => ({ divertS: v, port: [-L / 2 + v + run, face] as [number, number] }))
    if (!exits.length) return null
    return { kind, divertS: exits[0].divertS, switchS: exits[0].divertS, port: exits[0].port, angle, exits, run }
  }
  if (kind !== 'SHOE') return null
  if (e.params.exit1 != null) {
    // shoe sorter grande com várias saídas (mesmo formato do de rodinhas: exit1..exit6 = onde a caixa começa a sair do
    // eixo; divertAngle = ângulo do trilho, padrão 45°). A porta fica na lateral da esteira (W/2), igual ao de rodinhas,
    // para trocar um pelo outro sem mexer nas saídas. switchS de cada saída = onde fica a chave do kit (createShoeSorter).
    const angle = ((Number(e.params.divertAngle) || 45) * Math.PI) / 180, k = Math.tan(angle), face = W / 2
    const zHome = -W / 2 + 0.056, off = 0.046 + 0.16 + 0.012, run = face / k
    const exits: SorterExit[] = [1, 2, 3, 4, 5, 6].map(i => Number(e.params[`exit${i}`])).filter(v => Number.isFinite(v) && v >= 0 && v + run <= L + 1e-6)
      .sort((a, b) => a - b).map(v => ({ divertS: v, port: [-L / 2 + v + run, face] as [number, number], switchS: v + zHome / k + off / Math.sin(angle) }))
      .filter(x => x.switchS! >= 0.05)
    if (!exits.length) return null
    return { kind, divertS: exits[0].divertS, switchS: exits[0].switchS!, port: exits[0].port, angle, exits, run }
  }
  const sw =Math.min(0.6, L / 3), face = W / 2 + 0.065, zHome = -W / 2 + 0.056, off = (0.046 + 0.16 + 0.012) * Math.SQRT2
  const diagX = (z: number) => sw + z - zHome - off
  const port: [number, number] = [-L / 2 + diagX(face), face], divertS = Math.max(0, diagX(0))
  return { kind, divertS, switchS: sw, port, angle: Math.PI / 4, exits: [{ divertS, port }], run: 0 }
}

/** Todas as portas laterais (mesa de junção/desvio: 'side'; sorter com várias saídas: 'side', 'side-2', 'side-3'…). */
export function sidePorts(e: Pick<Equipment, 'type' | 'params' | 'attributes'>): { id: string; position: Vec3; yaw: number; div: boolean }[] {
  const js = junctionSide(e)
  if (!js) return []
  const geo = js.div ? sorterGeometry(e) : null, s = /_E$/i.test(e.attributes?.JUNCAO ?? '') ? -1 : 1, h = e.params.height ?? 0.8
  if (!geo || geo.exits.length < 2) return [{ id: 'side', ...js }]
  return geo.exits.map((x, i) => ({ id: i ? `side-${i + 1}` : 'side', position: [x.port[0], h, s * x.port[1]] as Vec3, yaw: -s * geo.angle, div: true }))
}

export function isReversed(e: Equipment): boolean {
  if (e.attributes?.FLUXO === 'INVERSO') return true // definido pelo usuário (botão "Inverter sentido"), vale para qualquer origem
  if (e.source === 'ihm') return false
  return ['INVERSO', 'INVERTIDO', 'REVERSO', 'REVERSE', 'REVERSED', '-1', 'OUT->IN'].includes((e.attributes?.SENT ?? '').trim().toUpperCase())
}

/** Snapshot of visible equipment; rebuild after editing. No Three/renderer import.
 * Automatic edges: XZ gap<=0.15m, |dy|<=0.5m. Saved logical out->in connections
 * also count even when far apart (warning); kinds never connect across NOR/belt.
 */
export function buildFlowGraph(project: Project): FlowGraph {
  const graph: FlowGraph = { nodes: new Map(), edges: [], sources: [], exits: [], merges: [], diversions: [], warnings: [] }
  const parents = new Map<string, string>(), sides = new Map<string, { pos: Vec3; div: boolean }[]>()
  for (const g of Object.values(project.groups)) for (const id of g.children) parents.set(id, g.id)
  const visible = (e: Equipment) => {
    let id: string | undefined = e.id
    const seen = new Set<string>()
    while (id) {
      if (seen.has(id)) return false
      seen.add(id)
      if ((project.equipment[id] ?? project.groups[id])?.hidden) return false
      id = parents.get(id)
    }
    return true
  }
  const equipment = Object.values(project.equipment).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (const e of equipment) {
    if ((e.type !== 'conveyor' && e.type !== 'curve') || !visible(e)) continue
    // Pallet handling uses the cell cycle, not the box transport simulation.
    if (e.attributes?.TKF5_TIPO === 'PAL') continue
    const p = e.params, curved = e.type === 'curve', radius = p.radius, angle = p.angle
    const sGeo = offsetGeometry(e) // esteira em S: comprimento do caminho = os dois arcos
    const length = curved ? radius * Math.abs(angle) : sGeo ? sGeo.len : p.length ?? 4
    const kind: ProductKind = (e.attributes?.TKF5_TIPO ?? e.attributes?.TKF_TIPO ?? '').trim().toUpperCase() === 'NOR' ? 'hanging' : 'box'
    const height = kind === 'hanging' ? (p.height >= 1.8 ? p.height : 3) : p.height ?? 0.8
    if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(height) || !e.position.every(Number.isFinite) || !Number.isFinite(e.yaw)) {
      graph.warnings.push(`${e.id}: caminho inválido, ignorado.`); continue
    }
    const position = [...e.position], yaw = e.yaw, c = Math.cos(yaw), s = Math.sin(yaw), reversed = isReversed(e)
    const rise = curved ? 0 : Number(p.rise) || 0 // rampa: topo sobe (ou desce) linearmente da entrada à saída
    const js = junctionSide(e)
    if (js) sides.set(e.id, sidePorts(e).map(({ position: [x, y, z], div }) => ({ pos: [position[0] + c * x + s * z, position[1] + y, position[2] - s * x + c * z] as Vec3, div })))
    const rawSpeed = e.attributes?.VEL, requestedSpeed = rawSpeed?.trim() ? Number(rawSpeed) : NaN
    const speed = Number.isFinite(requestedSpeed) && requestedSpeed >= 0 ? requestedSpeed : kind === 'hanging' ? 0.3 : 0.5
    const node: FlowNode = {
      id: e.id, kind, length, speed, reversed, incoming: [], outgoing: [], entry: null!, exit: null!,
      pose(distance, out = { position: [0, 0, 0], heading: 0 }) {
        const u = Math.max(0, Math.min(length, reversed ? length - distance : distance))
        if (sGeo) {
          const q = offsetLocal(sGeo, u)
          out.position[0] = position[0] + c * q.x + s * q.z
          out.position[1] = position[1] + height
          out.position[2] = position[2] - s * q.x + c * q.z
          out.heading = yaw + q.h + (reversed ? Math.PI : 0)
          return out
        }
        const t = curved ? u / radius : 0, sg = Math.sign(angle)
        const x = curved ? radius * Math.sin(t) : u - length / 2
        const z = curved ? sg * radius * (1 - Math.cos(t)) : 0
        out.position[0] = position[0] + c * x + s * z
        out.position[1] = position[1] + height + (rise * u) / length
        out.position[2] = position[2] - s * x + c * z
        out.heading = yaw - (curved ? sg * t : 0) + (reversed ? Math.PI : 0)
        return out
        
      }
    }
    node.entry = node.pose(0); node.exit = node.pose(length)
    const lanes = mergeLanes(e)
    if (lanes) node.inputPoints = lanes.map(({ z }) => [position[0] - c * length / 2 + s * z, position[1] + height, position[2] + s * length / 2 + c * z])
    graph.nodes.set(node.id, node)
  }
  const connected = new Set<string>()
  const add = (a: FlowNode, b: FlowNode, explicit: boolean) => {
    const key = JSON.stringify([a.id, b.id])
    if (a.kind !== b.kind || connected.has(key)) return
    connected.add(key); a.outgoing.push(b.id); b.incoming.push(a.id)
    graph.edges.push({ from: a.id, to: b.id, explicit })
  }
  const near = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[2] - q[2]) <= 0.15 + 1e-9 && Math.abs(p[1] - q[1]) <= 0.5 + 1e-9
  const close = (a: FlowNode, b: FlowNode) => (b.inputPoints??[b.entry.position]).some(p=>near(a.exit.position,p))
  /** a → b pela porta lateral: saída de a na entrada lateral do merge b, ou saída lateral do desvio a na entrada de b. */
  const viaSide = (a: FlowNode, b: FlowNode) => {
    const sa = sides.get(a.id), sb = sides.get(b.id)
    // porta lateral: a esteira encostada na lateral pega mesmo uns cm fora do centro da porta (até 0,3 m)
    const nearSide = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[2] - q[2]) <= 0.3 + 1e-9 && Math.abs(p[1] - q[1]) <= 0.5 + 1e-9
    return !!sb?.some(q => !q.div && nearSide(a.exit.position, q.pos)) || !!sa?.some(q => q.div && nearSide(q.pos, b.entry.position))
  }
  for (const e of equipment) {
    const a = graph.nodes.get(e.id); if (!a) continue
    for (const link of e.connections) {
      const b = graph.nodes.get(link.targetId)
      if (!b) continue
      const fromOk = link.pointId === (a.reversed ? 'in' : 'out') || (link.pointId.startsWith('side') && !!sides.get(a.id)?.[0]?.div)
      const toOk = link.targetPointId === (b.reversed ? 'out' : 'in') || (link.targetPointId.startsWith('in-') && !!b.inputPoints) || (link.targetPointId === 'side' && sides.get(b.id)?.[0]?.div === false)
      if (!fromOk || !toOk) continue
      add(a, b, true)
      if (link.pointId.startsWith('side') || link.targetPointId === 'side') continue // porta lateral: transferência suave na mesa
      const gap = Math.hypot(a.exit.position[0] - b.entry.position[0], a.exit.position[2] - b.entry.position[2])
      if (a.kind === b.kind && !close(a, b) && gap > 1) graph.warnings.push(`${a.id}->${b.id}: conexão gravada distante; transferência pode saltar.`)
    }
  }
  for (const a of graph.nodes.values()) for (const b of graph.nodes.values()) if (a !== b && (close(a, b) || viaSide(a, b))) add(a, b, false)
  for (const n of graph.nodes.values()) {
    n.incoming.sort(); n.outgoing.sort()
    if (!n.incoming.length) graph.sources.push(n.id)
    if (!n.outgoing.length) graph.exits.push(n.id)
    if (n.incoming.length > 1) graph.merges.push(n.id)
    if (n.outgoing.length > 1) graph.diversions.push(n.id)
  }
  return graph
}
