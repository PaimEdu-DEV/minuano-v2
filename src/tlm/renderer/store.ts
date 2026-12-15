import { PROJECT_FORMAT_VERSION, type CellPart, type Equipment, type Group, type Project, type Vec3 } from '../shared/model'
import { isTunnel, makePort, portWidth, snapToWall, tunnelPorts } from '../shared/tunnel'
import { link, localPoints, pruneConnections, rotate, worldPoint } from './connect'
import { cellLayout, closeLegacyOpenings, isPalletizing, snapTransfer, mosaicMinHeight } from '../shared/palletizing'
import { linkedCell, mosaicReach } from '../industrial/kinematics'
import { industrialAssets } from '../industrial/assets'

type Listener = () => void

const uid = () => crypto.randomUUID()
/** Tira as ligações (dos dois lados) presas à porta `portId` do equipamento `id`. */
function dropPortLinks(p: Project, id: string, portId: string) {
  const e = p.equipment[id]
  if (e) e.connections = e.connections.filter(c => c.pointId !== portId)
  for (const o of Object.values(p.equipment)) if (o.id !== id) o.connections = o.connections.filter(c => c.targetId !== id || c.targetPointId !== portId)
}

export function newProject(name = 'Novo projeto'): Project {
  const root: Group = { id: uid(), name: 'Planta', kind: 'sector', hidden: false, locked: false, children: [] }
  const now = new Date().toISOString()
  return {
    formatVersion: PROJECT_FORMAT_VERSION, id: uid(), name, createdAt: now, updatedAt: now,
    rootId: root.id, groups: { [root.id]: root }, equipment: {}, resources: []
  }
}

/** Dá à empilhadeira `e` o próximo id de KUKA livre e acerta o nome ("… · id N"), sem "(cópia)". */
export function renumberVehicle(project: Project, e: Equipment, pending: Equipment[] = [], base?: string) {
  const others = [...Object.values(project.equipment), ...pending].filter(q => q.type === 'vehicle' && q.id !== e.id)
  const next = String(Math.max(0, ...others.map(q => Number(q.attributes?.KUKA_ID) || 0)) + 1)
  e.attributes = { ...e.attributes, KUKA_ID: next }
  const name = base ?? e.name.replace(/ \(cópia\)/g, '').replace(/\s*·\s*id\s*\S+$/, '')
  e.name = `${name} · id ${next}`
}

class Store {
  project: Project = newProject()
  filePath: string | null = null
  selection: string | null = null
  partSelection: string | null = null
  activePart(): CellPart | undefined { const e = this.selection && this.project.equipment[this.selection]; if (!e || !this.partSelection) return; const layout = cellLayout(e), part = layout.parts.find(p => p.id === this.partSelection); return part?.kind !== 'fence' || layout.editFences ? part : undefined }
  selectPart(id: string, partId: string) { this.selection = id; this.partSelection = partId; this.multi = []; this.emit() }
  removePart() {
    const id = this.selection, part = this.activePart()
    if (!id || part?.kind !== 'fence') return
    this.commit(p => { const e = p.equipment[id]; e.cell = structuredClone(cellLayout(e)); e.cell.parts = e.cell.parts.filter(q => q.id !== part.id) })
    this.partSelection = null; this.emit()
  }
  addFence() {
    const id = this.selection
    if (!id || this.project.equipment[id]?.type !== 'carousel' || !cellLayout(this.project.equipment[id]).editFences) return
    const part: CellPart = { id: uid(), kind: 'fence', position: [0, 0, 4.8], yaw: 0, length: 1.6, height: 2.2 }
    this.commit(p => { const e = p.equipment[id]; e.cell = structuredClone(cellLayout(e)); e.cell.parts.push(part) })
    this.selectPart(id, part.id)
  }
  editPart(mutate: (part: CellPart) => void, key?: string) {
    const id = this.selection, partId = this.partSelection
    if (!id || !partId) return
    this.commit(p => {
      const e = p.equipment[id], before = new Map(localPoints(e).map(q => [q.id, q]))
      e.cell = structuredClone(closeLegacyOpenings(cellLayout(e))); const part = e.cell.parts.find(q => q.id === partId); if (part) mutate(part)
      // A Robopac/esteira ligada à entrada ou saída de paletes acompanha a ponta (fica grudada e alinhada).
      for (const point of localPoints(e)) {
        const old = before.get(point.id)
        if (!old || (old.yaw === point.yaw && old.position.every((v, i) => v === point.position[i]))) continue
        for (const c of e.connections.filter(k => k.pointId === point.id)) {
          const t = p.equipment[c.targetId], tp = t && localPoints(t).find(q => q.id === c.targetPointId)
          if (!t || !tp || this.inherited(t.id, 'locked')) continue
          t.yaw += point.yaw - old.yaw
          const w = worldPoint(e, point), r = rotate(tp.position, t.yaw)
          t.position = [w[0] - r[0], w[1] - r[1], w[2] - r[2]]
          pruneConnections(p, t.id)
        }
      }
      pruneConnections(p, id)
    }, key)
  }
  /** Túnel: nova entrada/saída no ponto local clicado (vai para a parede mais próxima). Devolve o id criado. */
  addTunnelPort(id: string, kind: 'in' | 'out', local: Vec3): string | null {
    const e = this.project.equipment[id]
    if (!isTunnel(e)) return null
    const port = makePort(e, kind, local[0], local[1], local[2])
    this.commit(p => { const q = p.equipment[id]; q.ports = [...tunnelPorts(q), port] })
    return port.id
  }
  /** Arrasta a porta pela parede (x, z locais); solta as esteiras que estavam ligadas nela. */
  moveTunnelPort(id: string, portId: string, x: number, z: number, key?: string) {
    const e = this.project.equipment[id]
    if (!isTunnel(e) || !tunnelPorts(e).some(q => q.id === portId)) return
    const port = tunnelPorts(e).find(q => q.id === portId)!
    const w = snapToWall(e, x, z, portWidth(port)), r = (v: number) => Math.round(v * 100) / 100
    this.commit(p => {
      const q = p.equipment[id]
      q.ports = tunnelPorts(q).map(o => o.id === portId ? { ...o, position: [r(w.x), o.position[1], r(w.z)] as Vec3, yaw: w.yaw } : o)
      dropPortLinks(p, id, portId)
    }, key)
  }
  setTunnelPortHeight(id: string, portId: string, y: number) {
    if (!(y > 0)) return
    this.commit(p => { const q = p.equipment[id]; q.ports = tunnelPorts(q).map(o => o.id === portId ? { ...o, position: [o.position[0], y, o.position[2]] as Vec3 } : o); dropPortLinks(p, id, portId) })
  }
  /** Largura do vão (m): uma porta larga recebe várias esteiras. O vão continua inteiro na parede; esteiras que
   * ficaram fora dele se soltam. */
  setTunnelPortWidth(id: string, portId: string, width: number) {
    const e = this.project.equipment[id]
    const port = isTunnel(e) ? tunnelPorts(e).find(q => q.id === portId) : undefined
    if (!port || !(width > 0)) return
    const wall = Math.abs(Math.sin(port.yaw)) > 0.5 ? (e.params.length ?? 1) : (e.params.width ?? 1)
    const w = Math.round(Math.max(0.4, Math.min(wall - 0.1, width)) * 100) / 100
    const s = snapToWall(e, port.position[0], port.position[2], w), r = (v: number) => Math.round(v * 100) / 100
    this.commit(p => {
      const q = p.equipment[id]
      q.ports = tunnelPorts(q).map(o => o.id === portId ? { ...o, w, position: [r(s.x), o.position[1], r(s.z)] as Vec3, yaw: s.yaw } : o)
      pruneConnections(p, id)
    })
  }
  removeTunnelPort(id: string, portId: string) {
    this.commit(p => { const q = p.equipment[id]; q.ports = tunnelPorts(q).filter(o => o.id !== portId); dropPortLinks(p, id, portId) })
  }
  dirty = false
  revision = 0
  private undoStack: string[] = []
  private redoStack: string[] = []
  private listeners = new Set<Listener>()
  private lastKey: string | undefined

  subscribe(fn: Listener) { this.listeners.add(fn) }
  /** Redesenha sem mudar o projeto (ex.: modelo 3D terminou de carregar). */
  refresh() { this.emit() }
  private emit() { this.listeners.forEach((l) => l()) }

  load(project: Project, filePath: string | null) {
    this.revision++; this.partSelection = null
    this.project = project; this.filePath = filePath; this.selection = null
    this.undoStack = []; this.redoStack = []; this.lastKey = undefined; this.dirty = false; this.emit()
  }
  markSaved(filePath: string) { this.filePath = filePath; this.dirty = false; this.emit() }
  /** Seleção múltipla (Shift+área / Shift+clique). Vazia quando há 0 ou 1 item; `selection` é sempre o primeiro. */
  multi: string[] = []
  select(id: string | null) { this.selection = id; this.partSelection = null; this.multi = []; this.emit() }
  selectMany(ids: string[]) {
    this.partSelection = null
    const u = [...new Set(ids)].filter((i) => i !== this.project.rootId && this.find(i))
    this.selection = u[0] ?? null
    this.multi = u.length > 1 ? u : []
    this.emit()
  }
  /** Adiciona/remove um item da seleção atual. */
  toggleSelect(id: string) {
    const cur = this.selectedIds()
    this.selectMany(cur.includes(id) ? cur.filter((i) => i !== id) : [...cur, id])
  }
  selectedIds(): string[] { return this.multi.length ? this.multi : this.selection ? [this.selection] : [] }
  /** Equipamentos selecionados, expandindo grupos. */
  selectedEquipment(): string[] {
    return [...new Set(this.selectedIds().flatMap((i) => this.descendants(i)))].filter((i) => this.project.equipment[i])
  }

  /** Aplica a mutação guardando snapshot p/ desfazer. Com `coalesceKey`, edições seguidas da mesma chave viram um passo. */
  commit(mutate: (p: Project) => void, coalesceKey?: string) {
    if (!coalesceKey || coalesceKey !== this.lastKey) {
      this.undoStack.push(JSON.stringify(this.project))
      if (this.undoStack.length > 100) this.undoStack.shift()
    }
    this.lastKey = coalesceKey
    this.redoStack = []
    mutate(this.project)
    this.revision++
    this.project.updatedAt = new Date().toISOString()
    this.dirty = true
    this.emit()
  }
  endCoalesce() { this.lastKey = undefined }

  undo() { this.step(this.undoStack, this.redoStack) }
  redo() { this.step(this.redoStack, this.undoStack) }
  private step(from: string[], to: string[]) {
    const s = from.pop()
    if (!s) return
    to.push(JSON.stringify(this.project))
    this.project = JSON.parse(s)
    this.revision++
    if (!this.activePart()) this.partSelection = null
    this.lastKey = undefined
    if (this.selection && !this.find(this.selection)) this.selection = null
    this.multi = this.multi.filter((i) => this.find(i))
    if (this.multi.length < 2) this.multi = []
    this.dirty = true
    this.emit()
  }
  get canUndo() { return this.undoStack.length > 0 }
  get canRedo() { return this.redoStack.length > 0 }

  find(id: string): Equipment | Group | undefined { return this.project.equipment[id] ?? this.project.groups[id] }
  parentOf(id: string): Group | undefined {
    return Object.values(this.project.groups).find((g) => g.children.includes(id))
  }

  /** Destino de novos itens: grupo selecionado, pai do equipamento selecionado ou raiz. */
  targetGroup(): Group {
    const s = this.selection
    if (s && this.project.groups[s]) return this.project.groups[s]
    if (s) { const p = this.parentOf(s); if (p) return p }
    return this.project.groups[this.project.rootId]
  }

  addConveyor(at?: [number, number, number]) {
    const parent = this.targetGroup()
    const n = Object.keys(this.project.equipment).length + 1
    const eq: Equipment = {
      id: uid(), type: 'conveyor', name: `Esteira ${n}`, position: at ?? [0, 0, (n - 1) * 1.2], yaw: 0,
      params: { length: 4, width: 0.6, height: 0.8 }, hidden: false, locked: false, connections: []
    }
    this.commit((p) => { p.equipment[eq.id] = eq; p.groups[parent.id].children.push(eq.id) })
    this.select(eq.id)
  }

  /** Insere peças de catálogo deslocadas para `at` (mesmo passo de desfazer) e seleciona todas. */
  addPieces(name: string, pieces: Omit<Equipment, 'id' | 'name' | 'hidden' | 'locked' | 'connections' | 'source'>[], at: [number, number, number], autoLink = false) {
    const parent = this.targetGroup()
    const eqs: Equipment[] = pieces.map((p, i) => ({
      ...p, id: uid(), name: pieces.length > 1 ? `${name} ${i + 1}` : name, source: 'manual', hidden: false, locked: false, connections: [],
      position: [p.position[0] + at[0], p.position[1] + at[1], p.position[2] + at[2]]
    }))
    for (const e of eqs) if (e.type === 'carousel') { e.cell = structuredClone(cellLayout(e)); for (let i = 0; i < 8; i++) delete e.params[`feeder${i}`] }
    // cada empilhadeira nova ganha o próximo id livre (KUKA 1, 2, 3…); várias podem dividir o mesmo id depois
    for (const e of eqs) if (e.type === 'vehicle') renumberVehicle(this.project, e, eqs, name)
    this.commit((p) => {
      for (const e of eqs) { p.equipment[e.id] = e; p.groups[parent.id].children.push(e.id) }
      if (autoLink) for (const a of eqs) for (const b of eqs) { // pontas lado a lado (mesa de junção): ligação gravada
        if (a === b) continue
        const o = worldPoint(a, localPoints(a)[1]), i = worldPoint(b, localPoints(b)[0])
        if (Math.hypot(o[0] - i[0], o[2] - i[2]) <= 0.7) link(p, a.id, 'out', b.id, 'in')
      }
    })
    for (const e of eqs) if (e.type === 'mosaic') this.dockMosaic(e.id) // ímã: inserido perto de uma célula vai à posição de trabalho (sem criar curva)
    this.selectMany(eqs.map((e) => e.id))
  }

  /**
   * "Substituir por": troca o equipamento `id` pelas peças de um item do inventário, num único passo de desfazer.
   * Esteira/curva por esteira/curva: a entrada da peça nova fica na entrada (por onde as caixas chegam) da antiga, na
   * mesma direção e altura de topo. Outros tipos: mesmo centro e giro. A peça nova herda grupo, posição na árvore, tag e
   * origem de caixas, e as ligações da antiga são refeitas nas portas novas que caírem a até 0,5 m da porta vizinha.
   */
  replaceWith(id: string, name: string, pieces: Omit<Equipment, 'id' | 'name' | 'hidden' | 'locked' | 'connections' | 'source'>[], autoLink = false): string[] {
    const old = this.project.equipment[id]
    if (!old || !pieces.length) return []
    const flow = (t: Equipment['type']) => t === 'conveyor' || t === 'curve'
    const first = { ...pieces[0], connections: [] } as unknown as Equipment
    let place: (p: (typeof pieces)[number]) => { position: Equipment['position']; yaw: number; dh: number }
    if (flow(old.type) && pieces.every((p) => flow(p.type))) {
      const pts = localPoints(old), port = old.attributes?.FLUXO === 'INVERSO' ? pts[1] : pts[0]
      const at = worldPoint(old, port), dir = Math.atan2(Math.sin(old.yaw + port.yaw + Math.PI), Math.cos(old.yaw + port.yaw + Math.PI)) // direção em que as caixas entram (−180°…180°)
      const p0 = localPoints(first)[0], e0 = worldPoint(first, p0), dh = port.position[1] - p0.position[1]
      place = (p) => {
        const v = rotate([p.position[0] - e0[0], 0, p.position[2] - e0[2]], dir)
        return { position: [at[0] + v[0], old.position[1], at[2] + v[2]], yaw: Math.atan2(Math.sin(p.yaw + dir), Math.cos(p.yaw + dir)), dh }
      }
    } else {
      place = (p) => {
        const v = rotate([p.position[0] - first.position[0], 0, p.position[2] - first.position[2]], old.yaw)
        return { position: [old.position[0] + v[0], old.position[1], old.position[2] + v[2]], yaw: p.yaw + old.yaw, dh: 0 }
      }
    }
    const eqs: Equipment[] = pieces.map((p, i) => {
      const { position, yaw, dh } = place(p)
      const params = { ...p.params }
      if (dh && params.height != null) params.height = Math.max(0.1, params.height + dh)
      return { ...structuredClone(p), params, position, yaw, id: uid(), name: pieces.length > 1 ? `${name} ${i + 1}` : name, source: 'manual', hidden: false, locked: false, connections: [] }
    })
    const head = eqs[0]
    if (old.tag) head.tag = old.tag
    if (flow(old.type) && flow(head.type) && old.params.spawn === 1) {
      for (const k of ['spawn', 'spawnBurst', 'spawnInterval']) if (old.params[k] != null) head.params[k] = old.params[k]
      if (old.attributes?.SPAWN_SKU) head.attributes = { ...head.attributes, SPAWN_SKU: old.attributes.SPAWN_SKU }
    }
    for (const e of eqs) if (e.type === 'carousel') { e.cell = structuredClone(cellLayout(e)); for (let i = 0; i < 8; i++) delete e.params[`feeder${i}`] }
    for (const e of eqs) if (e.type === 'vehicle') renumberVehicle(this.project, e, eqs, name)
    this.commit((p) => {
      const was = p.equipment[id], parent = Object.values(p.groups).find((g) => g.children.includes(id))
      // ligações da antiga: [vizinho, porta do vizinho]
      const links: [string, string][] = []
      const keep = (t: string, tp: string) => { if (t !== id && !links.some(([a, b]) => a === t && b === tp)) links.push([t, tp]) }
      for (const c of was.connections) keep(c.targetId, c.targetPointId)
      for (const q of Object.values(p.equipment)) for (const c of q.connections) if (c.targetId === id) keep(q.id, c.pointId)
      delete p.equipment[id]
      for (const q of Object.values(p.equipment)) q.connections = q.connections.filter((c) => c.targetId !== id)
      for (const e of eqs) p.equipment[e.id] = e
      if (parent) parent.children.splice(parent.children.indexOf(id), 1, ...eqs.map((e) => e.id))
      else p.groups[p.rootId].children.push(...eqs.map((e) => e.id))
      for (const [qid, qp] of links) {
        const q = p.equipment[qid], qPoint = q && localPoints(q).find((x) => x.id === qp)
        if (!qPoint) continue
        // pela geometria (vale também para fluxo invertido): a porta nova mais perto da porta do vizinho
        const w = worldPoint(q, qPoint)
        let best: [Equipment, string, number] | null = null
        for (const e of eqs) for (const pt of localPoints(e)) {
          const v = worldPoint(e, pt), d = Math.hypot(v[0] - w[0], v[2] - w[2])
          if (d <= 0.5 && Math.abs(v[1] - w[1]) <= 0.5 && (!best || d < best[2])) best = [e, pt.id, d]
        }
        if (best) link(p, best[0].id, best[1], qid, qp)
      }
      if (autoLink) for (const a of eqs) for (const b of eqs) {
        if (a === b) continue
        const o = worldPoint(a, localPoints(a)[1]), i = worldPoint(b, localPoints(b)[0])
        if (Math.hypot(o[0] - i[0], o[2] - i[2]) <= 0.7) link(p, a.id, 'out', b.id, 'in')
      }
    })
    for (const e of eqs) if (e.type === 'mosaic') this.dockMosaic(e.id)
    this.selectMany(eqs.map((e) => e.id))
    return eqs.map((e) => e.id)
  }

  /** Área de transferência interna (Ctrl+C / Ctrl+V): cópias sem id nem conexões. */
  clipboard: Equipment[] = []
  /** Cerca copiada com a edição de cercas ativa: colar cria só a cerca, não o carrossel inteiro. */
  fenceClipboard: { cellId: string; part: CellPart } | null = null
  /**
   * Leva o mosaico para a posição de pega da célula (ao alcance do robô) mais alinhada com ele e estica a
   * esteira reta que o alimenta para continuar encostada. Retorna se ficou ao alcance.
   */
  /**
   * Montagem: ao soltar/inserir um mosaico a até 6 m do centro de uma célula, ele já vai para a posição de trabalho
   * (a mesma que a simulação usa), no mesmo passo de desfazer do arrasto. Fora disso fica onde o usuário pôs.
   */
  /** Ao abrir um projeto: mesas de mosaico perto de uma célula que o robô não alcança vão para a posição de trabalho. */
  dockStrayMosaics(curve = false): string[] {
    if (!industrialAssets.ready) return []
    const moved: string[] = []
    for (const m of Object.values(this.project.equipment)) {
      if (m.type !== 'mosaic') continue
      const cell = linkedCell(this.project, m)
      if (cell && !mosaicReach(cell, m).reachable && this.dockMosaic(m.id, undefined, curve)) moved.push(m.name)
    }
    return moved
  }

  dockMosaic(id: string, coalesceKey?: string, curve = false): boolean {
    const m = this.project.equipment[id]
    if (!m || m.type !== 'mosaic' || this.inherited(id, 'locked')) return false
    const near = Object.values(this.project.equipment).some(c => c.type === 'carousel' && !this.inherited(c.id, 'hidden') &&
      Math.hypot(c.position[0] - m.position[0], c.position[2] - m.position[2]) <= 6)
    return near && this.bringMosaicIntoReach(id, false, coalesceKey, curve)
  }

  /**
   * Posição de trabalho do mosaico (igual BoxPrint/Vibra): ~3 m do centro, alta (a carga passa por baixo), com a
   * LATERAL LIVRE (+X local) voltada para o robô — por onde a garra de cortina entra — e o batente preto (+Z) numa ponta.
   * A esteira que alimentava a mesa continua saindo do mesmo lugar e chega ALINHADA na entrada (−Z): reta, se já vem
   * no eixo, ou com uma curva alta de 90° colocada automaticamente, se vem de lado. Caixa chegando torta não entra
   * na mesa (trava a simulação), por isso nunca se liga em diagonal. Ctrl+Z desfaz tudo.
   */
  /** `curve`: criaria a curva alta de entrada quando a esteira vem de lado. O usuário não quer curva criada sozinha
   *  (2026-12-11): o ímã encaixa a mesa, mas nunca cria esteira. Só fica ligado onde for pedido explicitamente. */
  bringMosaicIntoReach(id: string, select = true, coalesceKey?: string, curve = false): boolean {
    const m = this.project.equipment[id], cell = m?.type === 'mosaic' ? linkedCell(this.project, m) : undefined
    if (!m || !cell || !industrialAssets.ready) return false
    const feedLink = m.connections.find(k => k.pointId === 'in'), feedEq = feedLink && this.project.equipment[feedLink.targetId]
    const feed = feedEq && feedEq.type === 'conveyor' && feedLink!.targetPointId === 'out' && !feedEq.params.rise ? feedEq : undefined
    const height = Math.max(m.params.height, mosaicMinHeight(m)) // mesa alta: a carga dos paletes (até 2,35 m) passa por baixo; respeita a altura escolhida
    const phi = Math.atan2(m.position[2] - cell.position[2], m.position[0] - cell.position[0])
    const R = 1.2 // raio da curva alta Minuano
    const S = feed && worldPoint(feed, localPoints(feed).find(q => q.id === 'in')!)
    const f: [number, number] | undefined = feed && [Math.cos(feed.yaw), -Math.sin(feed.yaw)]
    type Goal = { position: Equipment['position']; yaw: number; route?: { kind: 'straight' | 'curve'; length: number; c0?: [number, number]; angle?: number } }
    let goal: Goal | undefined, best = Infinity
    const consider = (a: number, d: number, needRoute: boolean) => {
      const position: Equipment['position'] = [cell.position[0] + d * Math.cos(a), m.position[1], cell.position[2] + d * Math.sin(a)]
      const yaw = Math.PI - a // X local (lateral livre) aponta para o centro do carrossel
      const t = { ...m, position, yaw, params: { ...m.params, height } }
      let route: Goal['route']
      if (needRoute) {
        const E = worldPoint(t, localPoints(t).find(q => q.id === 'in')!), e: [number, number] = [Math.sin(yaw), Math.cos(yaw)] // sentido das caixas ao entrar
        const dot = f![0] * e[0] + f![1] * e[1]
        const onLine = (x: number, z: number) => ({ off: f![0] * (z - S![2]) - f![1] * (x - S![0]), t: (x - S![0]) * f![0] + (z - S![2]) * f![1] })
        if (dot > 0.9995) { const q = onLine(E[0], E[2]); if (Math.abs(q.off) > 0.01 || q.t < 0.3) return; route = { kind: 'straight', length: q.t } }
        else {
          if (!curve) return
          // curva alta com o ângulo que fizer falta (até 100°) entre a direção da esteira e a da entrada da mesa
          const A = Math.acos(Math.max(-1, Math.min(1, dot)))
          if (A > 1.75) return
          let c0: [number, number] | undefined, angle = 0
          for (const sgn of [1, -1]) {
            const c = { type: 'curve', position: [0, 0, 0], yaw: feed!.yaw, params: { radius: R, angle: sgn * A, width: 0.6, height } } as unknown as Equipment
            const o = localPoints(c)[1], w = worldPoint(c, o), h = c.yaw + o.yaw
            if (Math.cos(h) * e[0] - Math.sin(h) * e[1] < 0.99999) continue
            c0 = [E[0] - w[0], E[2] - w[2]]; angle = sgn * A
          }
          if (!c0) return
          const q = onLine(c0[0], c0[1])
          if (Math.abs(q.off) > 0.01 || q.t < 0.3) return
          route = { kind: 'curve', length: q.t, c0, angle }
        }
      }
      const score = Math.abs(a - phi) * 2 + Math.abs(d - 3)
      if (score >= best || !mosaicReach(cell, t).reachable) return
      best = score; goal = { position, yaw, route }
    }
    if (feed) for (const d of [3.0, 2.9, 3.1, 2.8, 3.2, 2.7, 2.6]) for (let a = phi - 0.7; a <= phi + 0.7; a += 0.0015) consider(a, d, true)
    if (!goal) for (let k = -8; k <= 8; k++) for (const d of [3.0, 2.9, 3.1, 2.8, 3.2, 2.7, 2.6, 2.5, 2.4]) consider(phi + k * Math.PI / 36, d, false)
    if (!goal) return false
    const target: Goal = goal
    this.commit(p => {
      const t = p.equipment[id]
      t.position = target.position; t.yaw = target.yaw; t.params = { ...t.params, height }
      t.attributes = { ...t.attributes, CELL_ID: cell.id }
      const fe = feed && p.equipment[feed.id]
      if (fe && target.route) {
        // a esteira mantém o começo e a direção; só muda o comprimento
        fe.params = { ...fe.params, length: target.route.length }
        fe.position = [S![0] + f![0] * target.route.length / 2, fe.position[1], S![2] + f![1] * target.route.length / 2]
        fe.connections = fe.connections.filter(k => k.targetId !== id); t.connections = t.connections.filter(k => k.targetId !== fe.id)
        // encaixe exato: a entrada da mesa vai para a ponta final, no mesmo sentido das caixas
        const seat = (end: Equipment['position'], e: [number, number]) => {
          t.yaw = Math.atan2(e[0], e[1])
          const r = rotate(localPoints(t).find(q => q.id === 'in')!.position, t.yaw)
          t.position = [end[0] - r[0], end[1] - r[1], end[2] - r[2]] // topo da mesa na altura da esteira
        }
        if (target.route.kind === 'straight') { seat(worldPoint(fe, localPoints(fe).find(q => q.id === 'out')!), f!); link(p, fe.id, 'out', id, 'in') }
        else {
          const tin = worldPoint(t, localPoints(t).find(q => q.id === 'in')!)
          const make = (angle: number): Equipment => ({ id: uid(), type: 'curve', name: 'Curva alta (entrada do mosaico)', source: 'manual', hidden: false, locked: false, connections: [],
            position: [target.route!.c0![0], fe.position[1], target.route!.c0![1]], yaw: fe.yaw, params: { radius: R, angle, width: fe.params.width, height: fe.params.height }, attributes: { ...fe.attributes } })
          const curve = make(target.route.angle!); void tin
          const out = worldPoint(curve, localPoints(curve)[1]), c0 = target.route!.c0!
          const h = curve.yaw + localPoints(curve)[1].yaw; void c0
          seat(out, [Math.cos(h), -Math.sin(h)])
          p.equipment[curve.id] = curve
          const parent = this.parentOf(fe.id) ?? p.groups[p.rootId]
          p.groups[parent.id].children.push(curve.id)
          link(p, fe.id, 'out', curve.id, 'in'); link(p, curve.id, 'out', id, 'in')
        }
      }
      pruneConnections(p, id)
    }, coalesceKey)
    if (select) this.select(id)
    return mosaicReach(cell, this.project.equipment[id]).reachable
  }

  copySelection() {
    const part = this.activePart()
    if (part?.kind === 'fence' && this.selection) { this.fenceClipboard = { cellId: this.selection, part: structuredClone(part) }; this.clipboard = []; return 1 }
    this.fenceClipboard = null
    this.clipboard = this.selectedEquipment().map((i) => structuredClone(this.project.equipment[i]))
    return this.clipboard.length
  }
  /** Nova cerca ao lado da original, continuando o mesmo alinhamento (como um painel a mais). */
  pasteFence(cellId: string, source: CellPart) {
    const e = this.project.equipment[cellId]
    if (!e || e.type !== 'carousel' || !cellLayout(e).editFences) return 0
    const part: CellPart = { ...structuredClone(source), id: uid(),
      position: [source.position[0] + source.length * Math.cos(source.yaw), source.position[1], source.position[2] - source.length * Math.sin(source.yaw)] }
    this.commit(p => { const c = p.equipment[cellId]; c.cell = structuredClone(closeLegacyOpenings(cellLayout(c))); c.cell.parts.push(part) })
    this.selectPart(cellId, part.id)
    return 1
  }
  /** Cola as cópias com o centro do conjunto em `at` (mesmo arranjo e alturas), com nomes novos; seleciona o colado. */
  paste(at: [number, number, number]) {
    if (this.fenceClipboard) {
      // colar de novo encadeia: cada cópia continua a partir da última colada
      const n = this.pasteFence(this.fenceClipboard.cellId, this.fenceClipboard.part), pasted = this.activePart()
      if (n && pasted) this.fenceClipboard = { cellId: this.fenceClipboard.cellId, part: structuredClone(pasted) }
      return n
    }
    if (!this.clipboard.length) return 0
    const cx = this.clipboard.reduce((a, e) => a + e.position[0], 0) / this.clipboard.length
    const cz = this.clipboard.reduce((a, e) => a + e.position[2], 0) / this.clipboard.length
    const parent = this.targetGroup()
    // Se o ponto de colagem cai em cima de algo já existente (ex.: colar no mesmo centro da vista), desloca para o lado.
    const reach = (e: Equipment) => e.type === 'carousel' ? 6.5 : Math.max(e.params.length ?? 1, e.params.width ?? 1, 2 * (e.params.radius ?? 0)) / 2 // célula: grade + magazine/saída
    const span = Math.max(...this.clipboard.map((e) => Math.abs(e.position[0] - cx) + reach(e))) * 2 + 1
    const blocked = (x: number, z: number) => Object.values(this.project.equipment).some((o) => !this.inherited(o.id, 'hidden') &&
      this.clipboard.some((e) => Math.hypot(o.position[0] - (e.position[0] - cx + x), o.position[2] - (e.position[2] - cz + z)) < (reach(o) + reach(e)) * 0.9))
    // Cola junto do original (não no meio da vista, que pode estar longe): ao lado, na 1ª vaga livre.
    at = [cx, at[1], cz]
    for (let i = 0; i < 50 && blocked(at[0], at[2]); i++) at[0] += span
    const eqs: Equipment[] = this.clipboard.map((e) => ({
      ...structuredClone(e), id: uid(), name: `${e.name} (cópia)`, locked: false, hidden: false, connections: [],
      position: [e.position[0] - cx + at[0], e.position[1], e.position[2] - cz + at[2]]
    }))
    for (const e of eqs) if (e.type === 'vehicle') renumberVehicle(this.project, e, eqs)   // a cópia da KUKA é outra KUKA (próximo id)
    this.commit((p) => { for (const e of eqs) { p.equipment[e.id] = e; p.groups[parent.id].children.push(e.id) } })
    this.selectMany(eqs.map((e) => e.id))
    return eqs.length
  }

  addGroup(kind: Group['kind']) {
    const parent = this.targetGroup()
    const name = kind === 'sector' ? 'Setor' : kind === 'line' ? 'Linha' : 'Grupo'
    const g: Group = { id: uid(), name, kind, hidden: false, locked: false, children: [] }
    this.commit((p) => { p.groups[g.id] = g; p.groups[parent.id].children.push(g.id) })
    this.select(g.id)
  }

  remove(id: string, coalesceKey?: string) {
    if (id === this.project.rootId || !this.find(id)) return
    this.commit((p) => {
      const kill = (i: string) => {
        const g = p.groups[i]
        if (g) { g.children.forEach(kill); delete p.groups[i] } else delete p.equipment[i]
      }
      const parent = Object.values(p.groups).find((g) => g.children.includes(id))
      if (parent) parent.children = parent.children.filter((c) => c !== id)
      kill(id)
      for (const e of Object.values(p.equipment)) e.connections = e.connections.filter((c) => p.equipment[c.targetId])
    }, coalesceKey)
    this.select(null)
  }

  /** Exclui/duplica vários itens num único passo de desfazer. */
  removeMany(ids: string[]) { ids.forEach((i) => this.remove(i, 'many')); this.endCoalesce() }
  duplicateMany(ids: string[]) {
    const out: string[] = []
    for (const i of ids) { this.duplicate(i, 'many'); if (this.selection) out.push(this.selection) }
    this.endCoalesce()
    this.selectMany(out)
  }

  /** Duplica equipamento ou grupo: IDs novos; conexões só entre itens copiados; tags preservadas (e sinalizadas). */
  duplicate(id: string, coalesceKey?: string) {
    if (id === this.project.rootId) return
    let newRoot = ''
    this.commit((p) => {
      const idMap = new Map<string, string>()
      const copy = (i: string): string => {
        const ni = uid()
        idMap.set(i, ni)
        const g = p.groups[i]
        if (g) {
          const c: Group = { ...g, id: ni, name: `${g.name} (cópia)`, children: [] }
          p.groups[ni] = c
          c.children = g.children.map(copy)
        } else {
          const e = p.equipment[i]
          p.equipment[ni] = {
            ...structuredClone(e), id: ni, name: `${e.name} (cópia)`,
            position: [e.position[0] + 0.6, e.position[1], e.position[2] + 0.6]
          }
        }
        return ni
      }
      newRoot = copy(id)
      for (const [old, nw] of idMap) {
        const e = p.equipment[nw]
        if (!e) continue
        e.connections = p.equipment[old].connections
          .filter((c) => idMap.has(c.targetId))
          .map((c) => ({ ...c, targetId: idMap.get(c.targetId)! }))
        if (e.attributes?.CELL_ID && idMap.has(e.attributes.CELL_ID)) e.attributes.CELL_ID = idMap.get(e.attributes.CELL_ID)!
        if (e.type === 'vehicle') renumberVehicle(p, e)
      }
      const parent = Object.values(p.groups).find((g) => g.children.includes(id))!
      parent.children.splice(parent.children.indexOf(id) + 1, 0, newRoot)
    }, coalesceKey)
    this.select(newRoot)
  }

  /** Equipamentos descendentes de um grupo (ids). */
  descendants(id: string): string[] {
    const g = this.project.groups[id]
    return g ? g.children.flatMap((c) => (this.project.groups[c] ? this.descendants(c) : [c])) : [id]
  }

  /** Move/gira/escala um grupo em conjunto em torno do centro (XZ). Conexões mantêm-se; rotação segue a convenção yaw do Three. */
  applyGroupTransform(id: string, dx: number, dz: number, rot: number, scale: number, scaleSizes: boolean) {
    this.transformMany(this.descendants(id).filter((i) => this.project.equipment[i]), dx, dz, rot, scale, scaleSizes)
  }

  /** Move/gira/escala equipamentos em conjunto em torno do centro deles (1 item: gira no próprio lugar). */
  /** Sobe (+) ou desce (−) a seleção dy metros (PgUp/PgDn); não passa do chão. Ligações que deixam de encostar se soltam. */
  raiseMany(ids: string[], dy: number, coalesceKey?: string) {
    ids = ids.filter((i) => this.project.equipment[i] && !this.inherited(i, 'locked'))
    if (!ids.length || !dy) return
    this.commit((p) => {
      for (const i of ids) { const e = p.equipment[i]; e.position[1] = Math.max(0, Math.round((e.position[1] + dy) * 1000) / 1000) }
      for (const i of ids) pruneConnections(p, i)
    }, coalesceKey)
  }
  transformMany(ids: string[], dx: number, dz: number, rot: number, scale: number, scaleSizes: boolean, coalesceKey?: string) {
    if (this.activePart() && this.selection) {
      const local = rotate([dx, 0, dz], -this.project.equipment[this.selection].yaw)
      const e = this.project.equipment[this.selection]
      this.editPart(part => {
        if (part.kind === 'fence') { part.position[0] += local[0]; part.position[2] += local[2]; part.yaw += rot; return }
        // Entrada/saída: setas andam pela posição radial; o giro pula para a próxima posição do carrossel.
        const a = Math.atan2(part.position[2], part.position[0]) + Math.sign(rot) * 2 * Math.PI / (e.params.positions === 8 ? 8 : 12), r = Math.hypot(part.position[0], part.position[2])
        const snap = snapTransfer(e, part.kind, rot ? r * Math.cos(a) : part.position[0] + local[0], rot ? r * Math.sin(a) : part.position[2] + local[2])
        part.position = snap.position; part.yaw = snap.yaw
      }, coalesceKey)
      return
    }
    ids = ids.filter((i) => this.project.equipment[i] && !this.inherited(i, 'locked'))
    if (!ids.length || (!dx && !dz && !rot && scale === 1)) return
    // pivô = centro das peças (meio entre entrada e saída; numa curva não é a origem, que fica na entrada)
    // máquina (túnel), modelo importado e veículo não têm pontas: giram em torno da própria posição
    const mid = (e: Equipment) => {
      const pts = isPalletizing(e) || ['machine', 'model', 'vehicle'].includes(e.type) ? [] : localPoints(e).map((q) => worldPoint(e, q))
      if (pts.length < 2) return [e.position[0], e.position[2]]
      const [a, b] = pts; return [(a[0] + b[0]) / 2, (a[2] + b[2]) / 2]
    }
    const c = ids.reduce((a, i) => { const q = mid(this.project.equipment[i]); return [a[0] + q[0] / ids.length, a[1] + q[1] / ids.length] }, [0, 0])
    this.commit((p) => {
      for (const i of ids) {
        const e = p.equipment[i]
        const r = rotate([(e.position[0] - c[0]) * scale, 0, (e.position[2] - c[1]) * scale], rot)
        e.position = [c[0] + r[0] + dx, e.position[1], c[1] + r[2] + dz]
        e.yaw = Math.atan2(Math.sin(e.yaw + rot), Math.cos(e.yaw + rot))
        // Process assemblies retain their reference footprint and pallet geometry.
        if (scaleSizes && scale !== 1 && !isPalletizing(e)) for (const k of ['length', 'width', 'radius']) if (e.params[k] !== undefined) e.params[k] *= scale
      }
    }, coalesceKey)
  }

  /** Tags de IHM usadas por mais de um equipamento. */
  duplicateTags(): Set<string> {
    const seen = new Map<string, number>()
    for (const e of Object.values(this.project.equipment)) if (e.tag) seen.set(e.tag, (seen.get(e.tag) ?? 0) + 1)
    return new Set([...seen].filter(([, n]) => n > 1).map(([t]) => t))
  }

  /** Oculto/bloqueado considerando ancestrais. */
  inherited(id: string, flag: 'hidden' | 'locked'): boolean {
    for (let cur: string | undefined = id; cur; cur = this.parentOf(cur)?.id) {
      if (this.find(cur)?.[flag]) return true
    }
    return false
  }
}

export const store = new Store()
