// Regras genéricas de montagem de um DWG Teknike (as mesmas do Miudos3D, sem nada fixo por projeto):
//  - mesa de paletização vira mesa de roletes livres que começa na ponta da esteira que chega nela;
//  - máquina de terceiro dentro de um vão da linha ganha uma esteira de lona por baixo (detector, arqueadora, portal);
//  - fim de mesa de paletização sem continuação recebe um palete no piso (paletização manual).
// Tudo que não se encaixa fica como está e aparece nas pendências (renderer/issues.ts).
import type { Equipment, Vec3 } from '../shared/model'
import { localPoints, worldPoint } from '../renderer/connect'

const flowTypes = new Set(['conveyor', 'curve'])
type End = { e: Equipment; p: Vec3; yaw: number }
const ends = (list: Equipment[], id: 'in' | 'out'): End[] => list.filter(e => flowTypes.has(e.type)).flatMap(e => {
  const pt = localPoints(e).find(q => q.id === id)
  return pt ? [{ e, p: worldPoint(e, pt), yaw: e.yaw + pt.yaw }] : []
})
const dir = (yaw: number): [number, number] => [Math.cos(yaw), -Math.sin(yaw)] // yaw do app: +X gira para −Z
const yawOf = (dx: number, dz: number) => -Math.atan2(dz, dx)
const sorterBody = (e: Equipment) => /^SORTER|^ARBM/.test(e.attributes?.TKF5_TIPO ?? '')

/** Distância de (x,z) ao eixo de uma reta (equipamento centrado), com a coordenada ao longo do eixo. */
function alongAxis(e: Equipment, x: number, z: number) {
  const [dx, dz] = dir(e.yaw), rx = x - e.position[0], rz = z - e.position[2]
  return { s: rx * dx + rz * dz, lat: -rx * dz + rz * dx }
}

export function finishTeknikeLayout(input: Equipment[]): { equipment: Equipment[]; notes: string[] } {
  const list = input.map(e => ({ ...e, params: { ...e.params }, attributes: { ...e.attributes }, position: [...e.position] as Vec3 }))
  const notes: string[] = []
  // 1. mesas de paletização
  for (const t of list.filter(e => e.type === 'machine' && e.attributes?.MACHINE === 'MESA_PAL')) {
    const long = Math.max(t.params.length, t.params.width), short = Math.min(t.params.length, t.params.width)
    const axis = t.params.length >= t.params.width ? t.yaw : t.yaw + Math.PI / 2
    const [ax, az] = dir(axis), cx = t.position[0], cz = t.position[2]
    const tips: [number, number][] = [[cx - ax * long / 2, cz - az * long / 2], [cx + ax * long / 2, cz + az * long / 2]]
    let start: [number, number] | null = null, yaw = axis, top = 0.9
    // a) uma esteira termina numa das pontas (ou logo antes): a mesa continua dali, mesma direção da esteira
    let best = 1.6
    for (const o of ends(list, 'out')) {
      if (o.e.attributes?.TKF5_TIPO === 'MESA_PAL' || o.p[1] > 1.5) continue
      for (const tip of tips) {
        const d = Math.hypot(o.p[0] - tip[0], o.p[2] - tip[1])
        if (d < best && Math.abs(Math.cos(o.yaw - axis)) > 0.9) { best = d; start = [o.p[0], o.p[2]]; yaw = o.yaw; top = o.p[1] }
      }
    }
    // b) mesa encostada na lateral de um sorter: sai dele, perpendicular
    if (!start) for (const s of list.filter(e => sorterBody(e) && e.position[1] + e.params.height < 1.5)) {
      const r = alongAxis(s, cx, cz)
      if (Math.abs(r.s) > s.params.length / 2 + 0.3 || Math.abs(r.lat) > s.params.width / 2 + long + 0.3) continue
      if (Math.abs(Math.sin(axis - s.yaw)) < 0.9) continue
      const away = Math.sign(r.lat) || 1, [sx, sz] = dir(s.yaw)
      const nx = -sz * away, nz = sx * away // normal lateral, apontando para a mesa
      const near = tips.reduce((a, b) => Math.hypot(a[0] - s.position[0], a[1] - s.position[2]) < Math.hypot(b[0] - s.position[0], b[1] - s.position[2]) ? a : b)
      start = near; yaw = yawOf(nx, nz); top = s.params.height + s.position[1]
      break
    }
    if (!start) { start = tips[0]; notes.push(`${t.name}: mesa de paletização sem esteira chegando; mantida no lugar do desenho.`) }
    const [fx, fz] = dir(yaw)
    Object.assign(t, { type: 'conveyor', yaw, position: [start[0] + fx * long / 2, 0, start[1] + fz * long / 2] as Vec3,
      params: { length: long, width: Math.max(0.3, Math.min(short - 0.12, 0.9)), height: Math.max(0.3, top) } })
    t.attributes = { ...t.attributes, TKF5_TIPO: 'MESA_PAL', MODEL: 'TEKNIKE_DWG', MOUNT: 'PISO' }
  }
  // 2. máquinas no vão da linha: esteira de lona própria + máquina centrada no vão
  const outs = ends(list, 'out'), ins = ends(list, 'in')
  for (const m of list.filter(e => e.type === 'machine' && ['DETECTOR', 'ARQUEADORA', 'TERCEIRO', 'LIGACAO'].includes(e.attributes?.MACHINE ?? ''))) {
    let found: { a: End; b: End; gap: number } | null = null
    for (const a of outs) for (const b of ins) {
      if (a.e === b.e) continue
      const gx = b.p[0] - a.p[0], gz = b.p[2] - a.p[2], gap = Math.hypot(gx, gz), [dx, dz] = dir(a.yaw)
      if (gap < 0.3 || gap > 6 || Math.abs(b.p[1] - a.p[1]) > 0.15) continue
      if ((gx * dx + gz * dz) / gap < 0.98) continue
      const r = alongAxis({ ...m, yaw: a.yaw, position: [(a.p[0] + b.p[0]) / 2, 0, (a.p[2] + b.p[2]) / 2] } as Equipment, m.position[0], m.position[2])
      if (Math.abs(r.s) > gap / 2 + 0.4 || Math.abs(r.lat) > Math.max(m.params.length, m.params.width) / 2) continue
      if (!found || gap < found.gap) found = { a, b, gap }
    }
    if (!found) continue
    const { a, b, gap } = found, mid: Vec3 = [(a.p[0] + b.p[0]) / 2, 0, (a.p[2] + b.p[2]) / 2], top = a.p[1]
    const width = a.e.params.width
    list.push({ id: crypto.randomUUID(), type: 'conveyor', name: `Esteira do ${m.name}`, position: mid, yaw: a.yaw,
      params: { length: gap, width, height: top }, source: 'dwg', hidden: false, locked: false, connections: [],
      attributes: { TKF5_TIPO: 'LONA', MODEL: 'TEKNIKE_DWG', MOUNT: 'PISO', DWG_BLOCK: m.attributes?.DWG_BLOCK ?? '' } })
    Object.assign(m, { position: mid, yaw: a.yaw })
    m.params = { ...m.params, length: gap }
    m.attributes = { ...m.attributes, IN_LINE: '1', LINE_WIDTH: String(width), BELT_TOP: String(top) }
  }
  // esteira de ligação: o bloco era só a esteira; sem máquina por cima
  for (let i = list.length - 1; i >= 0; i--) if (list[i].type === 'machine' && list[i].attributes?.MACHINE === 'LIGACAO') {
    if (!list[i].attributes?.IN_LINE) notes.push(`${list[i].name}: esteira de ligação fora de um vão da linha; removida.`)
    list.splice(i, 1)
  }
  // 2b. etiquetadora (print & apply): ao lado da esteira mais próxima, tampão 12 cm fora da borda, virada para fora da linha
  for (const m of list.filter(e => e.type === 'machine' && e.attributes?.MACHINE === 'ETIQUETADORA' && !e.attributes?.IN_LINE)) {
    let best: { c: Equipment; s: number; lat: number } | null = null
    for (const c of list.filter(e => e.type === 'conveyor' && e.attributes?.TKF5_TIPO !== 'MESA_PAL')) {
      const r = alongAxis(c, m.position[0], m.position[2])
      if (Math.abs(r.s) > c.params.length / 2 - 0.3 || Math.abs(r.lat) > 2.2) continue
      if (!best || Math.abs(r.lat) < Math.abs(best.lat)) best = { c, ...r }
    }
    if (!best) continue
    const { c, s: along, lat } = best, side = Math.sign(lat) || 1, [dx, dz] = dir(c.yaw), off = c.params.width / 2 + 0.12
    const ox = -dz * side, oz = dx * side, top = c.position[1] + c.params.height + (c.params.rise ?? 0) * (0.5 + along / c.params.length)
    Object.assign(m, { position: [c.position[0] + dx * along + ox * off, 0, c.position[2] + dz * along + oz * off] as Vec3, yaw: Math.atan2(ox, oz) })
    m.attributes = { ...m.attributes, BESIDE_LINE: '1', LABEL_Y: String(top + 0.127) }
  }
  // 3. paletização manual: palete no piso depois de cada mesa de paletização de fim de linha
  const conveyorsNow = list.filter(e => flowTypes.has(e.type))
  const busy = (x: number, z: number, own: Equipment) => conveyorsNow.some(o => {
    if (o === own || o.type !== 'conveyor') return false
    const r = alongAxis(o, x, z)
    return Math.abs(r.s) < o.params.length / 2 + 0.6 && Math.abs(r.lat) < o.params.width / 2 + 0.75
  })
  for (const t of list.filter(e => e.attributes?.TKF5_TIPO === 'MESA_PAL')) {
    const out = worldPoint(t, localPoints(t).find(q => q.id === 'out')!)
    if (ins.some(i => Math.hypot(i.p[0] - out[0], i.p[2] - out[2]) < 0.5)) continue
    const [fx, fz] = dir(t.yaw), nx = -fz, nz = fx
    const spot = ([[fx * 0.95, fz * 0.95, 0], [nx * 1.15 - fx * 0.5, nz * 1.15 - fz * 0.5, Math.PI / 2], [-nx * 1.15 - fx * 0.5, -nz * 1.15 - fz * 0.5, Math.PI / 2]] as const)
      .find(([dx, dz]) => !busy(out[0] + dx, out[2] + dz, t))
    if (!spot) { notes.push(`${t.name}: sem espaço livre para o palete da paletização manual.`); continue }
    list.push({ id: crypto.randomUUID(), type: 'machine', name: 'Palete · paletização manual', position: [out[0] + spot[0], 0, out[2] + spot[1]],
      yaw: t.yaw + spot[2], params: { length: 1.2, width: 1.0, height: 1.05 }, source: 'dwg', hidden: false, locked: false, connections: [],
      attributes: { MACHINE: 'PALETE' } })
  }
  // 4. quadro elétrico de cada célula do DWG (como QE-01/QE-02 da Linha3D-Batatas): do lado de fora da cerca,
  //    encostado nela, porta virada para fora, com 1 m livre na frente; nunca sob linha elevada (a torre não cabe)
  const boxes = list.map(e => ({ e, r: footprint(e) }))
  for (const c of list.filter(e => e.type === 'carousel' && e.attributes?.CELL_DWG === '1')) {
    const fence = fenceBox(c)
    if (!fence) continue
    const mx = (fence.minX + fence.maxX) / 2, mz = (fence.minZ + fence.maxZ) / 2
    const cands: { x: number; z: number; yaw: number; along: 'x' | 'z'; score: number }[] = []
    for (const [nx, nz] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const along = nx === 0 ? 'x' : 'z', half = along === 'x' ? (fence.maxX - fence.minX) / 2 - 1 : (fence.maxZ - fence.minZ) / 2 - 1
      // encostado na cerca de preferência; se o lado estiver tomado, um pouco mais longe ou além do canto
      for (const gap of [0.4, 1.4, 2.4, 3.4]) for (let off = -half - 2; off <= half + 2; off += 0.5) {
        const x = nx ? (nx > 0 ? fence.maxX : fence.minX) + nx * gap : mx + off, z = nz ? (nz > 0 ? fence.maxZ : fence.minZ) + nz * gap : mz + off
        const body = along === 'x' ? { minX: x - 0.85, maxX: x + 0.85, minZ: z - 0.3, maxZ: z + 0.3 } : { minX: x - 0.3, maxX: x + 0.3, minZ: z - 0.85, maxZ: z + 0.85 }
        const front = { minX: Math.min(body.minX, body.minX + nx * 1.1), maxX: Math.max(body.maxX, body.maxX + nx * 1.1), minZ: Math.min(body.minZ, body.minZ + nz * 1.1), maxZ: Math.max(body.maxZ, body.maxZ + nz * 1.1) }
        // linha elevada: além da própria linha, a passarela de 1 m ao lado dela (mezanino) precisa ficar livre
        if (boxes.some(({ e, r }) => e !== c && hit(r, front, (e.params.height ?? 0) >= 1.8 && e.type !== 'carousel' && e.type !== 'mosaic' ? 1.3 : 0.15))) continue
        // quanto mais longe do resto, melhor (corredor livre); o centro da cerca desempata
        const near = boxes.filter(({ e, r }) => e !== c && hit(r, front, 2.5)).length
        cands.push({ x, z, yaw: Math.atan2(nx, nz), along, score: near * 10 + gap * 8 + Math.abs(off) + (Math.abs(off) > half ? 6 : 0) })
      }
    }
    // sem lugar junto da própria cerca: ao lado do quadro de outra célula (como QE-01/QE-02 lado a lado na referência)
    if (!cands.length) for (const q of list.filter(e => e.attributes?.MACHINE === 'QUADRO')) for (const sd of [1, -1]) {
      const x = q.position[0] + Math.cos(q.yaw) * 1.75 * sd, z = q.position[2] - Math.sin(q.yaw) * 1.75 * sd
      const fx = Math.sin(q.yaw), fz = Math.cos(q.yaw), along = Math.abs(fx) < 0.5 ? 'x' : 'z'
      const body = along === 'x' ? { minX: x - 0.85, maxX: x + 0.85, minZ: z - 0.3, maxZ: z + 0.3 } : { minX: x - 0.3, maxX: x + 0.3, minZ: z - 0.85, maxZ: z + 0.85 }
      const front = { minX: Math.min(body.minX, body.minX + fx * 1.1), maxX: Math.max(body.maxX, body.maxX + fx * 1.1), minZ: Math.min(body.minZ, body.minZ + fz * 1.1), maxZ: Math.max(body.maxZ, body.maxZ + fz * 1.1) }
      if (boxes.some(({ e, r }) => hit(r, front, (e.params.height ?? 0) >= 1.8 && e.type !== 'carousel' && e.type !== 'mosaic' && e.type !== 'machine' ? 1.3 : 0.02))) continue
      cands.push({ x, z, yaw: q.yaw, along, score: 0 })
    }
    const best = cands.sort((a, b) => a.score - b.score)[0]
    if (!best) { notes.push(`${c.name}: sem lugar livre junto da cerca para o quadro elétrico.`); continue }
    const panel: (typeof list)[number] = { id: crypto.randomUUID(), type: 'machine', name: 'Quadro elétrico', position: [best.x, 0, best.z], yaw: best.yaw,
      params: { length: 1.6, width: 0.5, height: 2.1 }, source: 'dwg', hidden: false, locked: false, connections: [], attributes: { MACHINE: 'QUADRO', PANEL_CELL: c.id } }
    list.push(panel); boxes.push({ e: panel, r: footprint(panel) })
  }
  return { equipment: list, notes }
}

type Box2 = { minX: number; maxX: number; minZ: number; maxZ: number }
const hit = (a: Box2, b: Box2, pad: number) => a.minX - pad < b.maxX && a.maxX + pad > b.minX && a.minZ - pad < b.maxZ && a.maxZ + pad > b.minZ
/** Caixa da cerca da célula, em coordenadas do mundo. */
function fenceBox(c: Equipment): Box2 | null {
  const pts = (c.cell?.parts ?? []).filter(p => p.kind === 'fence').flatMap(p => [-1, 1].map(s => worldPoint(c, { id: '', position: [p.position[0] + s * p.length / 2 * Math.cos(p.yaw), 0, p.position[2] - s * p.length / 2 * Math.sin(p.yaw)], yaw: 0 })))
  if (!pts.length) return null
  return { minX: Math.min(...pts.map(p => p[0])), maxX: Math.max(...pts.map(p => p[0])), minZ: Math.min(...pts.map(p => p[2])), maxZ: Math.max(...pts.map(p => p[2])) }
}
/** Ocupação no piso (caixa no mundo) de uma peça, para achar lugar livre. */
function footprint(e: Equipment): Box2 {
  if (e.type === 'carousel') { const f = fenceBox(e); if (f) return f }
  if (e.type === 'curve') { const r = (e.params.radius ?? 1) + (e.params.width ?? 0.5); return { minX: e.position[0] - r, maxX: e.position[0] + r, minZ: e.position[2] - r, maxZ: e.position[2] + r } }
  const L = (e.params.length ?? 1) / 2, W = (e.params.width ?? 1) / 2
  const pts = [[-L, -W], [L, -W], [L, W], [-L, W]].map(([x, z]) => worldPoint(e, { id: '', position: [x, 0, z], yaw: 0 }))
  return { minX: Math.min(...pts.map(p => p[0])), maxX: Math.max(...pts.map(p => p[0])), minZ: Math.min(...pts.map(p => p[2])), maxZ: Math.max(...pts.map(p => p[2])) }
}
