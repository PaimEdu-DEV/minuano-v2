// Camada de comandos do MCP: cada ferramenta de src/agent/tools.json ("where" ≠ "server") tem um handler aqui.
// Roda dentro da aba do editor (ponte em bridge.ts). Toda edição passa por store.commit → entra no Ctrl+Z.
// É a mesma camada que o MCP remoto (Vercel) vai usar: o transporte muda, os comandos não.
import type { Equipment, Group, Project } from '../shared/model'
import type { View3D } from '../renderer/scene'
import type { Actions } from '../renderer/ui'
import { newProject, renumberVehicle, type store as storeInstance } from '../renderer/store'
import { CATALOG, chain, type Piece } from '../renderer/catalog'
import * as connect from '../renderer/connect'
import { layoutIssues } from '../renderer/issues'
import { parseProject } from '../renderer/projectFiles'
import { cellLayout } from '../shared/palletizing'
import toolDefs from './tools.json'

const { link, localPoints, pruneConnections, rotate, worldPoint } = connect

export interface AgentContext {
  store: typeof storeInstance
  view: () => View3D | null
  actions?: Actions
  enter: (project: Project, filePath: string | null) => void
  /** true quando há um projeto aberto no editor (não na tela inicial). */
  inEditor: () => boolean
  /** Clica num botão da barra de ferramentas (mantém a interface em sincronia). */
  click?: (selector: string) => void
}

type Args = Record<string, any>
type Handler = (a: Args, ctx: AgentContext) => unknown | Promise<unknown>

const DEG = Math.PI / 180
const r3 = (v: number) => Math.round(v * 1000) / 1000
const deg = (rad: number) => Math.round((rad / DEG) * 100) / 100
const uid = () => crypto.randomUUID()
const KITS = ['belt', 'modular', 'roller'] as const

export class AgentError extends Error {}
const fail = (msg: string): never => { throw new AgentError(msg) }

function needEditor(ctx: AgentContext) {
  if (!ctx.inEditor()) fail('Nenhum projeto aberto no editor (tela inicial). Use new_project, load_project_json ou open_project_file.')
}
function needView(ctx: AgentContext): View3D {
  needEditor(ctx)
  return ctx.view() ?? fail('A cena 3D ainda não está pronta.')
}
function eq(ctx: AgentContext, id: string): Equipment {
  return ctx.store.project.equipment[id] ?? fail(`Equipamento não encontrado: ${id}`)
}
function group(ctx: AgentContext, id?: string): Group {
  const p = ctx.store.project
  if (!id) return p.groups[p.rootId]
  return p.groups[id] ?? fail(`Grupo não encontrado: ${id}`)
}
function pointOf(e: Equipment, id = 'out') {
  const pts = localPoints(e), p = pts.find(q => q.id === id)
  if (!p) fail(`"${e.name}" não tem o ponto "${id}". Pontos: ${pts.map(q => q.id).join(', ') || 'nenhum'}`)
  return { world: worldPoint(e, p!), dir: e.yaw + p!.yaw, local: p! }
}

/** Equipamento em formato compacto e legível (graus, metros arredondados). */
export function describe(e: Equipment, o: { attributes?: boolean; points?: boolean } = {}) {
  const params: Record<string, number> = {}
  for (const [k, v] of Object.entries(e.params)) if (e.type === 'curve' && k === 'angle') params.angle_deg = deg(v); else params[k] = r3(v)
  return {
    id: e.id, name: e.name, type: e.type, ...(e.tag ? { tag: e.tag } : {}),
    x: r3(e.position[0]), y: r3(e.position[1]), z: r3(e.position[2]), yaw_deg: deg(e.yaw), params,
    ...(e.hidden ? { hidden: true } : {}), ...(e.locked ? { locked: true } : {}), ...(e.source && e.source !== 'manual' ? { source: e.source } : {}),
    links: e.connections.map(c => ({ point: c.pointId, to: c.targetId, to_point: c.targetPointId })),
    ...(o.points === false ? {} : { points: localPoints(e).map(p => { const w = worldPoint(e, p); return { id: p.id, x: r3(w[0]), y: r3(w[1]), z: r3(w[2]), dir_deg: deg(e.yaw + p.yaw) } }) }),
    ...(o.attributes && e.attributes ? { attributes: e.attributes } : {})
  }
}

/** Gira as peças (construídas na origem, fluxo +X) por `yaw` e as leva a (x, z). */
function place(pieces: Piece[], x: number, z: number, yaw: number): Piece[] {
  return pieces.map(p => {
    const r = rotate(p.position, yaw)
    return { ...structuredClone(p), position: [x + r[0], p.position[1], z + r[2]], yaw: p.yaw + yaw }
  })
}

/** Altura do topo na entrada da peça (onde ela encaixa). */
const inHeight = (p: Piece) => p.params.height ?? 0.8

/**
 * Insere peças num passo de desfazer: liga em sequência as pontas encostadas (saída i → entrada i+1) e,
 * com `attach`, liga a entrada da primeira peça ao ponto do equipamento existente.
 */
function insert(ctx: AgentContext, name: string, pieces: Piece[], o: { groupId?: string; newGroup?: string; attach?: { id: string; point: string } } = {}) {
  const { store } = ctx
  let parent = group(ctx, o.groupId)
  const eqs: Equipment[] = pieces.map((p, i) => ({
    ...structuredClone(p), id: uid(), name: pieces.length > 1 ? `${name} ${i + 1}` : name,
    source: 'manual', hidden: false, locked: false, connections: []
  }))
  for (const e of eqs) if (e.type === 'carousel') { e.cell = structuredClone(cellLayout(e)); for (let i = 0; i < 8; i++) delete e.params[`feeder${i}`] }
  for (const e of eqs) if (e.type === 'vehicle') renumberVehicle(store.project, e, eqs, name)
  let newGroupId: string | undefined
  store.commit(p => {
    if (o.newGroup) {
      const g: Group = { id: uid(), name: o.newGroup, kind: 'line', hidden: false, locked: false, children: [] }
      p.groups[g.id] = g; p.groups[parent.id].children.push(g.id); parent = g; newGroupId = g.id
    }
    for (const e of eqs) { p.equipment[e.id] = e; p.groups[parent.id].children.push(e.id) }
    for (let i = 0; i + 1 < eqs.length; i++) {
      const a = eqs[i], b = eqs[i + 1], ao = localPoints(a).find(q => q.id === 'out'), bi = localPoints(b).find(q => q.id === 'in')
      if (!ao || !bi) continue
      const wa = worldPoint(a, ao), wb = worldPoint(b, bi)
      if (Math.hypot(wa[0] - wb[0], wa[2] - wb[2]) <= 0.05 && Math.abs(wa[1] - wb[1]) <= 0.1) link(p, a.id, 'out', b.id, 'in')
    }
    if (o.attach && eqs[0] && localPoints(eqs[0]).some(q => q.id === 'in')) link(p, o.attach.id, o.attach.point, eqs[0].id, 'in')
  })
  for (const e of eqs) if (e.type === 'mosaic') store.dockMosaic(e.id)
  store.selectMany(eqs.map(e => e.id))
  return { created: eqs.map(e => describe(store.project.equipment[e.id] ?? e)), ...(newGroupId ? { group_id: newGroupId } : {}) }
}

/** Ponto de partida: x/z/yaw dados, ou a ponta de um equipamento existente (attach_to). */
function start(ctx: AgentContext, a: Args) {
  if (a.attach_to?.id) {
    const e = eq(ctx, a.attach_to.id), point = a.attach_to.point ?? 'out', p = pointOf(e, point)
    return { x: p.world[0], z: p.world[2], yaw: p.dir, height: p.world[1], attach: { id: e.id, point } }
  }
  return { x: Number(a.x) || 0, z: Number(a.z) || 0, yaw: (Number(a.yaw_deg) || 0) * DEG, height: undefined as number | undefined, attach: undefined }
}

const kitAttrs = (kind: string): Record<string, string> => (KITS as readonly string[]).includes(kind)
  ? { TKF5_TIPO: kind === 'roller' ? 'ROL' : 'LIS', MODEL: 'TEKNIKE', KIT_TIPO: kind }
  : { TKF5_TIPO: kind, MODEL: 'MINUANO' }

export const handlers: Record<string, Handler> = {
  __status(_a, ctx) {
    const p = ctx.store.project
    return { url: location.href, in_editor: ctx.inEditor(), project: ctx.inEditor() ? { id: p.id, name: p.name, equipment: Object.keys(p.equipment).length, groups: Object.keys(p.groups).length, dirty: ctx.store.dirty, file: ctx.store.filePath } : null }
  },

  get_layout(a, ctx) {
    needEditor(ctx)
    const p = ctx.store.project, root = a.group_id ? group(ctx, a.group_id) : p.groups[p.rootId]
    const opts = { attributes: !!a.attributes, points: a.points !== false }
    const tree = (g: Group): unknown => ({
      id: g.id, name: g.name, kind: g.kind, ...(g.hidden ? { hidden: true } : {}), ...(g.locked ? { locked: true } : {}),
      children: g.children.map(c => p.groups[c] ? tree(p.groups[c]) : p.equipment[c] ? describe(p.equipment[c], opts) : null).filter(Boolean)
    })
    return { project: { id: p.id, name: p.name, dirty: ctx.store.dirty, file: ctx.store.filePath }, selection: ctx.store.selectedIds(), equipment_count: Object.keys(p.equipment).length, tree: tree(root) }
  },

  get_equipment(a, ctx) {
    needEditor(ctx)
    const ids = Array.isArray(a.ids) ? a.ids as string[] : typeof a.id === 'string' ? [a.id] : fail('Informe ids (lista de ids de equipamentos).')
    return ids.map(id => ctx.store.find(id) ?? { id, error: 'não encontrado' })
  },

  list_catalog(a) {
    return CATALOG.filter(i => !a.group || i.group.toLowerCase() === String(a.group).toLowerCase())
      .map(i => ({ id: i.id, group: i.group, name: i.name, desc: i.desc }))
  },

  add_catalog_item(a, ctx) {
    needEditor(ctx)
    const item = CATALOG.find(i => i.id === a.item) ?? fail(`Item de catálogo desconhecido: ${a.item}. Veja list_catalog.`)
    const s = start(ctx, a)
    let pieces = item.build()
    if (s.height !== undefined) { // encaixe: a peça sobe/desce para o topo coincidir com a ponta
      const dh = s.height - inHeight(pieces[0])
      pieces = pieces.map(p => p.type === 'conveyor' || p.type === 'curve' ? { ...p, params: { ...p.params, height: p.params.height + dh } } : p)
    }
    return insert(ctx, a.name ?? item.name, place(pieces, s.x, s.z, s.yaw), { groupId: a.group_id, attach: s.attach })
  },

  replace_equipment(a, ctx) {
    needEditor(ctx)
    const id = String(a.id ?? '')
    if (!ctx.store.project.equipment[id]) fail(`Equipamento não encontrado: ${id}. Veja get_layout.`)
    const item = CATALOG.find(i => i.id === a.item) ?? fail(`Item de catálogo desconhecido: ${a.item}. Veja list_catalog.`)
    const ids = ctx.store.replaceWith(id, a.name ?? item.name, item.build(), item.links)
    return { replaced: id, by: item.id, new_ids: ids }
  },

  build_line(a, ctx) {
    needEditor(ctx)
    const steps = (a.steps as Args[]) ?? []
    if (!steps.length) fail('steps vazio: informe ao menos uma reta {straight: m} ou curva {curve: graus}.')
    const s = start(ctx, a), kind = String(a.kind ?? 'belt')
    let { x, z, yaw } = s, height = s.height ?? Number(a.height ?? 0.8)
    const width = Number(a.width ?? (kind === 'PAL' ? 1.1 : kind === 'NOR' ? 0.4 : 0.6)), attrs = kitAttrs(kind)
    const pieces: Piece[] = []
    for (const st of steps) {
      const step = st.curve !== undefined ? { kind: 'curve' as const, angle: Number(st.curve) * DEG, radius: st.radius !== undefined ? Number(st.radius) : undefined }
        : st.straight !== undefined ? { kind: 'straight' as const, length: Number(st.straight) } : fail(`Passo inválido: ${JSON.stringify(st)}`)
      if (step.kind === 'straight' && !(step.length > 0)) fail('Reta precisa de comprimento > 0.')
      if (step.kind === 'curve' && !step.angle) fail('Curva precisa de ângulo ≠ 0.')
      const rise = step.kind === 'straight' ? Number(st.rise) || 0 : 0
      const r = chain(x, z, yaw, [step], { width, height, rise: rise || undefined })
      for (const p of r.pieces) pieces.push({ ...p, attributes: { ...attrs } })
      ;({ x, z, yaw } = r.end); height += rise
    }
    if (a.source && pieces[0]) pieces[0] = { ...pieces[0], params: { ...pieces[0].params, spawn: 1 } }
    return insert(ctx, a.name ?? 'Esteira', pieces, { groupId: a.group_id, newGroup: a.new_group, attach: s.attach })
  },

  add_equipment(a, ctx) {
    needEditor(ctx)
    const params: Record<string, number> = {}
    for (const [k, v] of Object.entries((a.params ?? {}) as Record<string, number>)) if (k === 'angle_deg') params.angle = Number(v) * DEG; else params[k] = Number(v)
    const defaults: Record<string, Record<string, number>> = {
      conveyor: { length: 3, width: 0.6, height: 0.8 }, curve: { radius: 1.2, angle: Math.PI / 2, width: 0.6, height: 0.8 },
      elevator: { length: 1.5, width: 1, height: 4 }, carousel: { length: 9.6, width: 9.6, height: 3.3, positions: 12 },
      mosaic: { length: 1.2, width: 1.3, height: 3.3, boxLength: 0.6, boxWidth: 0.4, boxHeight: 0.3 }, robopac: { length: 1.9, width: 1.9, height: 0.66 },
      machine: { length: 1.5, width: 1, height: 1.5 }, vehicle: { length: 2.6, width: 0.95, height: 2.5 }, model: { length: 1, width: 1, height: 1 }
    }
    const piece: Piece = {
      type: a.type, position: [0, Number(a.y) || 0, 0], yaw: 0, params: { ...defaults[a.type], ...params },
      attributes: { ...(a.type === 'vehicle' ? { VEHICLE: 'KUKA', KUKA_ID: '1' } : {}), ...((a.attributes ?? {}) as Record<string, string>) }
    }
    return insert(ctx, a.name ?? a.type, place([piece], Number(a.x) || 0, Number(a.z) || 0, (Number(a.yaw_deg) || 0) * DEG), { groupId: a.group_id })
  },

  update_equipment(a, ctx) {
    needEditor(ctx)
    const { store } = ctx, e = eq(ctx, a.id)
    const geometry = ['x', 'y', 'z', 'yaw_deg', 'params'].some(k => a[k] !== undefined)
    if (geometry && store.inherited(e.id, 'locked') && a.locked !== false) fail(`"${e.name}" está bloqueado. Passe locked:false para desbloquear e editar.`)
    store.commit(p => {
      const t = p.equipment[e.id]
      if (a.name !== undefined) t.name = String(a.name)
      if (a.tag !== undefined) t.tag = a.tag ? String(a.tag) : undefined
      if (a.hidden !== undefined) t.hidden = !!a.hidden
      if (a.locked !== undefined) t.locked = !!a.locked
      if (a.x !== undefined || a.y !== undefined || a.z !== undefined)
        t.position = [a.x !== undefined ? Number(a.x) : t.position[0], a.y !== undefined ? Number(a.y) : t.position[1], a.z !== undefined ? Number(a.z) : t.position[2]]
      if (a.yaw_deg !== undefined) t.yaw = Number(a.yaw_deg) * DEG
      if (a.params) {
        t.params = { ...t.params }
        for (const [k, v] of Object.entries(a.params as Record<string, number | null>)) {
          const key = k === 'angle_deg' ? 'angle' : k
          if (v === null) delete t.params[key]; else t.params[key] = k === 'angle_deg' ? Number(v) * DEG : Number(v)
        }
      }
      if (a.attributes) {
        t.attributes = { ...t.attributes }
        for (const [k, v] of Object.entries(a.attributes as Record<string, string | null>)) if (v === null) delete t.attributes[k]; else t.attributes[k] = String(v)
      }
      if (geometry) pruneConnections(p, t.id) // ligação que não encosta mais é desfeita
    })
    return describe(store.project.equipment[e.id], { attributes: true })
  },

  update_group(a, ctx) {
    needEditor(ctx)
    const g = group(ctx, a.id)
    ctx.store.commit(p => {
      const t = p.groups[g.id]
      if (a.name !== undefined) t.name = String(a.name)
      if (a.hidden !== undefined) t.hidden = !!a.hidden
      if (a.locked !== undefined) t.locked = !!a.locked
    })
    const t = ctx.store.project.groups[g.id]
    return { id: t.id, name: t.name, kind: t.kind, hidden: t.hidden, locked: t.locked }
  },

  transform(a, ctx) {
    needEditor(ctx)
    const ids = [...new Set((a.ids as string[]).flatMap(i => ctx.store.descendants(i)))].filter(i => ctx.store.project.equipment[i])
    if (!ids.length) fail('Nenhum equipamento encontrado nos ids.')
    const prevPart = ctx.store.partSelection; ctx.store.partSelection = null // transformMany edita a peça da célula se houver uma ativa
    ctx.store.transformMany(ids, Number(a.dx) || 0, Number(a.dz) || 0, (Number(a.rotate_deg) || 0) * DEG, 1, false)
    ctx.store.partSelection = prevPart
    const locked = ids.filter(i => ctx.store.inherited(i, 'locked'))
    return { moved: ids.length - locked.length, ...(locked.length ? { skipped_locked: locked } : {}), items: ids.filter(i => !locked.includes(i)).map(i => describe(ctx.store.project.equipment[i], { points: false })) }
  },

  delete(a, ctx) {
    needEditor(ctx)
    const ids = (a.ids as string[]).filter(i => ctx.store.find(i) && i !== ctx.store.project.rootId)
    if (!ids.length) fail('Nada para excluir (ids não encontrados ou raiz).')
    ctx.store.removeMany(ids)
    return { deleted: ids }
  },

  duplicate(a, ctx) {
    needEditor(ctx)
    const ids = (a.ids as string[]).filter(i => ctx.store.find(i))
    if (!ids.length) fail('Nenhum id encontrado.')
    ctx.store.duplicateMany(ids)
    return { new_ids: ctx.store.selectedIds() }
  },

  connect(a, ctx) {
    needEditor(ctx)
    const { store } = ctx, from = eq(ctx, a.from_id), to = eq(ctx, a.to_id)
    if (from.id === to.id) fail('Não dá para ligar um equipamento nele mesmo.')
    const fp = a.from_point ?? 'out', tp = a.to_point ?? 'in', src = pointOf(from, fp), dst = pointOf(to, tp)
    if (a.move !== false && store.inherited(to.id, 'locked')) fail(`"${to.name}" está bloqueado; use move:false ou desbloqueie.`)
    store.commit(p => {
      const t = p.equipment[to.id]
      if (a.move !== false) {
        t.yaw = Math.atan2(Math.sin(src.dir + Math.PI - dst.local.yaw), Math.cos(src.dir + Math.PI - dst.local.yaw)) // pontas de frente
        const dy = src.world[1] - (t.position[1] + dst.local.position[1])
        if ((t.type === 'conveyor' || t.type === 'curve') && t.position[1] === 0 && t.params.height + dy > 0.05) t.params = { ...t.params, height: t.params.height + dy }
        else t.position = [t.position[0], t.position[1] + dy, t.position[2]]
        const lp = localPoints(t).find(q => q.id === tp)!, r = rotate(lp.position, t.yaw)
        t.position = [src.world[0] - r[0], t.position[1], src.world[2] - r[2]]
        pruneConnections(p, t.id)
      }
      link(p, from.id, fp, to.id, tp)
    })
    const gap = Math.hypot(...pointOf(store.project.equipment[from.id], fp).world.map((v, i) => v - pointOf(store.project.equipment[to.id], tp).world[i]) as [number, number, number])
    return { linked: true, gap_m: r3(gap), ...(gap > 0.05 ? { warning: 'As pontas não estão encostadas; a simulação pode não passar produto. Use move:true.' } : {}), to: describe(store.project.equipment[to.id]) }
  },

  disconnect(a, ctx) {
    needEditor(ctx)
    const e = eq(ctx, a.id), other = a.other_id as string | undefined
    let removed = 0
    ctx.store.commit(p => {
      const t = p.equipment[e.id], before = t.connections.length
      t.connections = t.connections.filter(c => other && c.targetId !== other)
      removed = before - t.connections.length
      for (const o of Object.values(p.equipment)) if (o.id !== e.id && (!other || o.id === other)) o.connections = o.connections.filter(c => c.targetId !== e.id)
    })
    return { removed }
  },

  create_group(a, ctx) {
    needEditor(ctx)
    const parent = group(ctx, a.parent_id), g: Group = { id: uid(), name: String(a.name), kind: a.kind ?? 'line', hidden: false, locked: false, children: [] }
    const kids = ((a.children ?? []) as string[]).filter(i => ctx.store.find(i) && i !== ctx.store.project.rootId)
    ctx.store.commit(p => {
      p.groups[g.id] = g; p.groups[parent.id].children.push(g.id)
      for (const k of kids) { for (const o of Object.values(p.groups)) o.children = o.children.filter(c => c !== k); g.children.push(k) }
    })
    return { id: g.id, name: g.name, kind: g.kind, children: kids }
  },

  move_to_group(a, ctx) {
    needEditor(ctx)
    const target = group(ctx, a.group_id), ids = (a.ids as string[]).filter(i => ctx.store.find(i) && i !== ctx.store.project.rootId)
    const groups = ctx.store.project.groups
    const inside = (g: string): boolean => g === target.id || (groups[g]?.children ?? []).some(c => groups[c] && inside(c))
    const loops = ids.filter(i => groups[i] && inside(i))
    if (loops.length) fail('Não dá para mover um grupo para dentro dele mesmo.')
    ctx.store.commit(p => { for (const i of ids) { for (const o of Object.values(p.groups)) o.children = o.children.filter(c => c !== i); p.groups[target.id].children.push(i) } })
    return { moved: ids, group_id: target.id }
  },

  select(a, ctx) {
    needEditor(ctx)
    const ids = ((a.ids ?? []) as string[]).filter(i => ctx.store.find(i))
    ctx.store.selectMany(ids)
    if (a.focus && ids.length) ctx.view()?.revealItems(ids.flatMap(i => ctx.store.descendants(i)))
    return { selected: ctx.store.selectedIds() }
  },

  camera(a, ctx) {
    const view = needView(ctx)
    if (a.top !== undefined && !!a.top !== view.topView) ctx.click ? ctx.click('[data-a="top"]') : view.toggleTop()
    if (a.frame === 'layout') view.frameProject()
    else if (a.frame === 'items') view.revealItems(((a.ids ?? []) as string[]).flatMap(i => ctx.store.descendants(i)))
    else if (a.frame === 'point') view.focusPoint([Number(a.x) || 0, 0, Number(a.z) || 0], Number(a.span) || 8)
    return { top: view.topView }
  },

  async screenshot(a, ctx) {
    const view = needView(ctx)
    await new Promise(r => { requestAnimationFrame(() => r(null)); setTimeout(r, 120) }) // um quadro (aba em 2º plano não tem rAF)
    const image = await view.snapshot({ view: a.view, ids: a.ids, width: a.width, height: a.height })
    return { image, view: a.view ?? 'current', note: document.hidden ? 'A aba do editor está em segundo plano; a captura funciona, mas animações/simulação ficam pausadas pelo navegador.' : undefined }
  },

  async simulation(a, ctx) {
    const view = needView(ctx)
    const toggle = () => ctx.click ? ctx.click('[data-a="sim"]') : ctx.actions?.toggleSim()
    if (a.action === 'start' && !view.simulating) toggle()
    if (a.action === 'stop' && view.simulating) toggle()
    if (a.speed !== undefined && view.simulating) {
      const n = [1, 2, 4, 8, 16].reduce((b, v) => Math.abs(v - Number(a.speed)) < Math.abs(b - Number(a.speed)) ? v : b, 1)
      ctx.click ? ctx.click(`[data-speed="${n}"]`) : view.setSimSpeed(n)
    }
    const wait = Math.min(60, Math.max(0, Number(a.seconds) || 0))
    if (wait && view.simulating) await new Promise(r => setTimeout(r, wait * 1000))
    return { ...view.simStatus(), ...(document.hidden && view.simulating ? { note: 'A aba está em segundo plano: o navegador pausa a simulação. Traga a aba para frente.' } : {}) }
  },

  layout_issues(_a, ctx) {
    needEditor(ctx)
    const p = ctx.store.project, issues = layoutIssues(p).map(i => ({ kind: i.kind, message: i.message, equipment_id: i.equipmentId, x: r3(i.position[0]), z: r3(i.position[2]) }))
    const broken: { id: string; name: string; point: string; to: string }[] = []
    for (const e of Object.values(p.equipment)) for (const c of e.connections) if (!p.equipment[c.targetId]) broken.push({ id: e.id, name: e.name, point: c.pointId, to: c.targetId })
    const loose = Object.values(p.equipment).filter(e => (e.type === 'conveyor' || e.type === 'curve') && !e.hidden && !e.connections.length).map(e => ({ id: e.id, name: e.name }))
    return { issues, broken_links: broken, unconnected_conveyors: loose }
  },

  view_options(a, ctx) {
    const view = needView(ctx)
    if (a.building !== undefined && !!a.building !== view.buildingOn) ctx.click ? ctx.click('[data-a="bld"]') : view.setBuilding(!!a.building)
    if (a.markers !== undefined && ctx.actions) { if (ctx.actions.toggleMarkers() !== !!a.markers) ctx.actions.toggleMarkers() }
    return { building: view.buildingOn, top: view.topView }
  },

  history(a, ctx) {
    needEditor(ctx)
    const n = Math.max(1, Math.min(100, Number(a.steps) || 1))
    let done = 0
    for (let i = 0; i < n; i++) {
      if (a.action === 'undo' ? !ctx.store.canUndo : !ctx.store.canRedo) break
      a.action === 'undo' ? ctx.store.undo() : ctx.store.redo(); done++
    }
    return { [a.action]: done, can_undo: ctx.store.canUndo, can_redo: ctx.store.canRedo }
  },

  new_project(a, ctx) {
    if (ctx.inEditor() && ctx.store.dirty && !a.discard) fail('Há alterações não salvas. Salve (save_project_file) ou passe discard:true.')
    ctx.enter(newProject(a.name ?? 'Novo projeto'), null)
    return { project_id: ctx.store.project.id, name: ctx.store.project.name }
  },

  set_project_name(a, ctx) {
    needEditor(ctx)
    ctx.store.commit(p => { p.name = String(a.name) })
    return { name: ctx.store.project.name }
  },

  get_project_json(_a, ctx) {
    needEditor(ctx)
    return { name: ctx.store.project.name, file: ctx.store.filePath, json: JSON.stringify(ctx.store.project, null, 2) }
  },

  load_project_json(a, ctx) {
    if (ctx.inEditor() && ctx.store.dirty && !a.discard) fail('Há alterações não salvas. Salve (save_project_file) ou passe discard:true.')
    let project: Project
    try { project = parseProject(String(a.json)) } catch (e) { return fail(`JSON de projeto inválido: ${(e as Error).message}`) }
    ctx.enter(project, a.file_name ?? null)
    return { project_id: project.id, name: project.name, equipment: Object.keys(project.equipment).length }
  },

  patch_project(a, ctx) {
    needEditor(ctx)
    const ops = (a.ops ?? []) as { op: string; path: string; value?: unknown }[]
    if (!ops.length) fail('ops vazio.')
    // aplica numa cópia e valida antes de gravar: patch inválido não chega ao projeto
    const draft = structuredClone(ctx.store.project) as unknown as Record<string, unknown>
    for (const [n, o] of ops.entries()) {
      const keys = String(o.path).split('/').slice(1).map(k => k.replace(/~1/g, '/').replace(/~0/g, '~'))
      if (!keys.length || keys[0] === '') fail(`op ${n}: caminho inválido "${o.path}" (use /equipment/<id>/params/length).`)
      if (['__proto__', 'prototype', 'constructor'].some(k => keys.includes(k))) fail(`op ${n}: caminho proibido.`)
      let parent: any = draft
      for (const k of keys.slice(0, -1)) { parent = parent?.[k]; if (parent === null || typeof parent !== 'object') fail(`op ${n}: caminho não existe: ${o.path}`) }
      const last = keys[keys.length - 1], isArr = Array.isArray(parent)
      const idx = isArr ? (last === '-' ? parent.length : Number(last)) : -1
      if (o.op === 'test') { if (JSON.stringify(parent[last]) !== JSON.stringify(o.value)) fail(`op ${n}: test falhou em ${o.path}`) }
      else if (o.op === 'remove') { if (!(last in parent)) fail(`op ${n}: nada em ${o.path}`); isArr ? parent.splice(idx, 1) : delete parent[last] }
      else if (o.op === 'add') { isArr ? parent.splice(idx, 0, structuredClone(o.value)) : (parent[last] = structuredClone(o.value)) }
      else if (o.op === 'replace') { if (!(last in parent)) fail(`op ${n}: nada para substituir em ${o.path}`); parent[last] = structuredClone(o.value) }
      else fail(`op ${n}: operação não suportada "${o.op}"`)
    }
    let valid: Project
    try { valid = parseProject(JSON.stringify(draft)) } catch (e) { return fail(`O projeto ficaria inválido: ${(e as Error).message}. Nada foi alterado.`) }
    ctx.store.commit(p => { for (const k of Object.keys(p) as (keyof Project)[]) delete p[k]; Object.assign(p, valid) })
    for (const id of Object.keys(ctx.store.project.equipment)) pruneConnections(ctx.store.project, id)
    return { applied: ops.length, equipment: Object.keys(ctx.store.project.equipment).length }
  }
}

/** Ferramentas que rodam na aba (as demais o servidor MCP resolve sozinho). */
export const browserTools = toolDefs.tools.filter(t => (t as { where?: string }).where !== 'server').map(t => t.name)

export async function runCommand(ctx: AgentContext, name: string, args: Args = {}) {
  const h = handlers[name] ?? fail(`Ferramenta desconhecida: ${name}`)
  return h(args ?? {}, ctx)
}
