import { PROJECT_FORMAT_VERSION, type Project } from './model'
import { GRIPPERS, PATTERNS, cellLayout, closeLegacyOpenings, validLayer } from './palletizing'
import type { CellLayout, Equipment } from './model'
import { cleanBrand } from './brand'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const vec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(num)
const flags = (v: Record<string, unknown>) => typeof v.hidden === 'boolean' && typeof v.locked === 'boolean'
const positive = (v: unknown): v is number => num(v) && v > 0
const idString = (v: unknown): v is string => str(v) && v.trim().length > 0

/** Version dispatch is explicit: unknown versions must never be silently rewritten. */
export function migrate(formatVersion: unknown, data: unknown): Project {
  if (formatVersion !== PROJECT_FORMAT_VERSION) throw new Error('Versão de projeto não suportada')
  if (!record(data) || data.formatVersion !== formatVersion ||
    !['id', 'name', 'createdAt', 'updatedAt', 'rootId'].every(k => str(data[k])) ||
    !record(data.groups) || !record(data.equipment) || !Array.isArray(data.resources)) {
    throw new Error('Arquivo de projeto inválido')
  }
  const groups = data.groups
  const equipment = data.equipment
  if (data.ihmDocuments !== undefined && (!record(data.ihmDocuments) ||
    !Object.values(data.ihmDocuments).every(d => record(d) && record(d.json) && positive(d.metersPerUnit) &&
      Array.isArray(d.importedIndices) && d.importedIndices.every(i => Number.isInteger(i) && Number(i) >= 0)))) {
    throw new Error('Documento original da IHM inválido')
  }
  if (data.boxTypes !== undefined && (!Array.isArray(data.boxTypes) || data.boxTypes.length > 500 ||
    !data.boxTypes.every(b => record(b) && str(b.id) && str(b.name) && Array.isArray(b.size) && b.size.length === 3 && b.size.every(v => positive(v) && Number(v) <= 10)))) {
    throw new Error('Caixa personalizada inválida')
  }
  const owns = (map: Record<string, unknown>, id: string) => Object.hasOwn(map, id)
  for (const [id, g] of Object.entries(groups)) {
    if (!idString(id) || owns(equipment, id) || !record(g) || g.id !== id || !str(g.name) || !['sector', 'line', 'group'].includes(String(g.kind)) ||
      !flags(g) || !Array.isArray(g.children) || !g.children.every(c => str(c) && (owns(groups, c) || owns(equipment, c)))) {
      throw new Error('Grupo inválido')
    }
  }
  if (!owns(groups, data.rootId as string)) throw new Error('Grupo raiz inválido')
  for (const g of Object.values(groups) as { name: string }[]) g.name = cleanBrand(g.name)
  for (const [id, e] of Object.entries(equipment)) {
    if (record(e) && e.ihm !== undefined && (!record(e.ihm) || !str(e.ihm.documentId) || !str(e.ihm.snapshot) ||
      ![e.ihm.index, e.ihm.piece].every(i => Number.isInteger(i) && Number(i) >= 0) || !positive(e.ihm.count) ||
      (e.ihm.indices !== undefined && (!Array.isArray(e.ihm.indices) || !e.ihm.indices.every(i => Number.isInteger(i) && Number(i) >= 0))))) {
      throw new Error('Referência original da IHM inválida')
    }
    if (!idString(id) || !record(e) || e.id !== id || !['conveyor', 'curve', 'elevator', 'carousel', 'mosaic', 'robopac', 'model', 'machine', 'vehicle'].includes(String(e.type)) || !str(e.name) ||
      (e.tag !== undefined && !str(e.tag)) || !vec(e.position) || !num(e.yaw) || !flags(e) ||
      (e.source !== undefined && !['manual', 'ihm', 'dwg'].includes(String(e.source))) ||
      (e.attributes !== undefined && (!record(e.attributes) || !Object.values(e.attributes).every(str))) ||
      !record(e.params) || !Object.values(e.params).every(num) || !Array.isArray(e.connections) ||
      !e.connections.every(c => record(c) && idString(c.pointId) && idString(c.targetId) &&
        owns(equipment, c.targetId) && idString(c.targetPointId))) {
      throw new Error('Equipamento inválido')
    }
    for (const r of [e.route, e.routeLoaded]) if (r !== undefined && (e.type !== 'vehicle' || !Array.isArray(r) || r.length > 5000 ||
      !r.every(q => Array.isArray(q) && q.length === 2 && q.every(num)))) throw new Error('Rota de veículo inválida')
    if (e.ports !== undefined && (e.type !== 'machine' || !Array.isArray(e.ports) || e.ports.length > 64 ||
      !e.ports.every(q => record(q) && idString(q.id) && /^(in|out)-\d+$/.test(String(q.id)) && ['in', 'out'].includes(String(q.kind)) &&
        String(q.id).startsWith(String(q.kind)) && vec(q.position) && num(q.yaw) && (q.w === undefined || (positive(q.w) && Number(q.w) <= 100))) ||
      new Set(e.ports.map(q => (q as { id: string }).id)).size !== e.ports.length)) throw new Error('Entradas/saídas do túnel inválidas')
    // túnel: o nome do catálogo não leva mais o nome do cliente
    if (record(e.attributes) && e.attributes.MACHINE === 'TUNEL') e.name = String(e.name).replace(/\s*·\s*Prima Foods\s*$/i, '') || 'Túnel de congelamento'
    // projetos antigos: tira a marca do fornecedor das mesas (nome, atributos) e troca o código interno
    e.name = cleanBrand(String(e.name))
    if (record(e.attributes)) for (const [k, v] of Object.entries(e.attributes)) {
      const val = String(v)
      e.attributes[k] = (k === 'MACHINE' || k === 'TKF5_TIPO') && val === 'TORF' ? 'MESA_PAL' : cleanBrand(val)
    }
    const p = e.params
    if ((p.spawn !== undefined && ![0,1].includes(Number(p.spawn))) || (p.spawnInterval !== undefined && !positive(p.spawnInterval))) throw new Error('Origem de caixas inválida')
    if ((p.accumulateSku !== undefined && ![0, 1].includes(Number(p.accumulateSku))) ||
      (p.accumulateCount !== undefined && (!Number.isInteger(p.accumulateCount) || Number(p.accumulateCount) < 1 || Number(p.accumulateCount) > 1000))) throw new Error('Acúmulo de SKU inválido')
    if (e.type === 'carousel' && record(e.attributes) && e.attributes.GRIPPER === 'clamp') e.attributes.GRIPPER = 'GC-01'
    if (e.type === 'carousel' && (![8, 12].includes(Number(p.positions)) ||
      !GRIPPERS.some(([id]) => id === (e.attributes as Record<string, string> | undefined)?.GRIPPER))) {
      throw new Error('Configuração de carrossel inválida')
    }
    if (e.type === 'carousel') {
      if (e.cell === undefined) e.cell = cellLayout(e as unknown as Equipment)
      const c = e.cell
      if (!record(c) || typeof c.editFences !== 'boolean' || !Array.isArray(c.parts) || c.parts.length > 256 ||
        !c.parts.every(q => record(q) && idString(q.id) && ['infeed','outfeed','fence'].includes(String(q.kind)) && vec(q.position) && num(q.yaw) && positive(q.length) && q.length <= 1000 && positive(q.height) && q.height <= 1000) ||
        new Set(c.parts.map(q => q.id)).size !== c.parts.length || c.parts.filter(q => q.kind === 'infeed').length !== 1 || c.parts.filter(q => q.kind === 'outfeed').length !== 1) throw new Error('Peças da célula inválidas')
      e.cell = closeLegacyOpenings(c as unknown as CellLayout)
      for (let i = 0; i < 8; i++) delete p[`feeder${i}`]
    }
    if (e.type === 'mosaic' && (![p.boxLength, p.boxWidth, p.boxHeight].every(positive) ||
      !PATTERNS.some(id => id === (e.attributes as Record<string, string> | undefined)?.PATTERN) || !validLayer(e as unknown as Equipment))) {
      throw new Error('Mosaico inválido: caixas fora do palete ou sobrepostas')
    }
    if (!positive(p.width) || !positive(p.height) || (e.type === 'curve'
      ? !positive(p.radius) || p.width >= 2 * p.radius || !num(p.angle) || p.angle === 0
      : !positive(p.length))) throw new Error('Dimensões de equipamento inválidas')
  }
  // A single connected tree, including equipment leaves. Count edges before a
  // breadth-first traversal: rejects repeated children, shared parents, root as a
  // child and disconnected cycles. Iterative so deep/untrusted files cannot
  // overflow the JS call stack. IDs cannot be shared by groups and equipment.
  const rootId = data.rootId as string
  const allIds = [...Object.keys(groups), ...Object.keys(equipment)]
  const parents = new Map<string, number>()
  for (const g of Object.values(groups)) for (const child of (g as { children: string[] }).children) {
    const count = (parents.get(child) ?? 0) + 1
    if (child === rootId || count > 1) throw new Error('Árvore inválida: raiz como filho ou múltiplos pais')
    parents.set(child, count)
  }
  if (allIds.some(id => id !== rootId && !parents.has(id))) throw new Error('Árvore inválida: item sem pai')
  const queue = [rootId], visited = new Set<string>()
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (visited.has(id)) throw new Error('Árvore inválida: ciclo')
    visited.add(id)
    if (owns(groups, id)) for (const child of (groups[id] as { children: string[] }).children) queue.push(child)
  }
  if (visited.size !== allIds.length) throw new Error('Árvore inválida: ciclo ou grupo desconectado')
  if (!data.resources.every(r => record(r) && str(r.id) && ['json', 'dwg', 'model'].includes(String(r.kind)) && str(r.relativePath) && (r.data === undefined || str(r.data)))) {
    throw new Error('Recurso inválido')
  }
  return data as unknown as Project
}


