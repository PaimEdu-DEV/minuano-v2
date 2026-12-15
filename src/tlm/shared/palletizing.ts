import type { CellLayout, CellPart, Equipment, Project, Vec3 } from './model'

// Local directions, clockwise in plan (+X towards +Z). Placement rotates with the cell.
export const CELL_SIDES = ['Direita', 'Diagonal direita/frente', 'Frente', 'Diagonal esquerda/frente', 'Esquerda', 'Diagonal esquerda/fundo', 'Fundo', 'Diagonal direita/fundo']
export const GRIPPERS = [['GC-01', 'Garra de cortina de roletes'], ['GV-01', 'Garra de camada a vácuo'], ['none', 'Sem garra']] as const
export const PATTERNS = ['3+2', '3x2', '4+2', '4+3'] as const
export const isPalletizing = (e: Equipment) => ['carousel', 'mosaic', 'robopac'].includes(e.type)
export const cellHalf = 4.8
export const palletTop = 0.66
/** Camadas do palete cheio (mesmo padrão do painel). */
export const mosaicLayers = (table: Equipment) => table.params.layers ?? Math.max(2, Math.round(1.2 / table.params.boxHeight))
/**
 * Altura mínima da mesa de mosaico por cima do carrossel: o palete CHEIO (palete + camadas) tem que passar por baixo
 * da estrutura da mesa (~0,25 m abaixo do tampo) com 0,15 m de folga. Ex.: 4 camadas de 0,30 m → 2,41 m.
 */
export const mosaicMinHeight = (table: Equipment) => palletTop + 0.15 + mosaicLayers(table) * table.params.boxHeight + 0.15 + 0.25
// BoxPrint's table lies beyond the pallet sweep, not above a carousel position.
export const pickRadius = 3.11
// Robô exatamente como no modelo oficial das plantas (BaseRobo do PMI.vr.glb sobre a coluna central):
// sem pedestal extra, sem elevação e sem deslocamento lateral.
export const robotBaseLift = (_cell: Equipment) => 0
export const palletPositionRadius = (cell: Equipment) => cell.params.positions===8?2.03:2.65
export const robotBaseOffset = (_cell: Equipment): Vec3 => [0, 0, 0]
export const feederWidth = 1.4

/** Actual rail path between a freely placed magazine/discharge and the carousel annulus. */
export function transferGeometry(part: CellPart, ring = 3.3) {
  const dx = Math.cos(part.yaw) * part.length / 2, dz = -Math.sin(part.yaw) * part.length / 2
  const inner: CellPart['position'] = [part.position[0] - dx, part.position[1] + part.height, part.position[2] - dz]
  const outer: CellPart['position'] = [part.position[0] + dx, part.position[1] + part.height, part.position[2] + dz]
  const angle = Math.atan2(inner[2], inner[0])
  const edge: CellPart['position'] = [ring * Math.cos(angle), inner[1], ring * Math.sin(angle)]
  return { inner, outer, ring: edge, angle }
}

export const ringRadius = 3.3
/** Borda externa da plataforma, onde a esteira de transferência encosta: o carrossel de 8 posições é menor que o de 12. */
export const platformEdge = (cell: Equipment) => cell.params.positions === 8 ? 2.6 : ringRadius
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
/** Distance from the cell centre to the default square fence along a direction. */
export const fenceRadius = (a: number) => cellHalf / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)))

/**
 * Snaps a dragged magazine/discharge to a straight radial run from the nearest free carousel position.
 * The mouse distance only sets how far out the magazine/discharge sits; the bridge stretches to it.
 * Every carousel position is allowed (robot station included); only the other transfer's position is taken.
 * `blocked` holds extra local angles a caller wants to keep free.
 */
export function snapTransfer(e: Equipment, kind: 'infeed' | 'outfeed', x: number, z: number, blocked: number[] = []): Pick<CellPart, 'position' | 'yaw'> {
  const layout = cellLayout(e), part = layout.parts.find(p => p.kind === kind)!, other = layout.parts.find(p => p.kind !== 'fence' && p.kind !== kind)
  const n = e.params.positions === 8 ? 8 : 12, step = 2 * Math.PI / n, wanted = Math.atan2(z, x)
  const taken = [...blocked, ...(other ? [transferGeometry(other).angle] : [])]
  const candidates = Array.from({ length: n }, (_, k) => wrap(k * step)).sort((a, b) => Math.abs(wrap(a - wanted)) - Math.abs(wrap(b - wanted)))
  const angle = candidates.find(c => taken.every(t => Math.abs(wrap(c - t)) > step / 2 - 1e-6)) ?? candidates[0]
  const r = Math.max(Math.hypot(x, z), fenceRadius(angle) + 0.05 + part.length / 2)
  const round = (v: number) => Math.abs(v) < 1e-9 ? 0 : v
  return { position: [round(r * Math.cos(angle)), part.position[1], round(r * Math.sin(angle))], yaw: round(wrap(-angle)) }
}

/** Fence intervals (local to the fence run) left after cutting openings where pallet transfers cross it. */
export interface FenceCorridor { start: Vec3; end: Vec3; width: number }
export function fenceRuns(fence: CellPart, layout: CellLayout, gap = 0.85, corridors: FenceCorridor[] = []): [number, number][] {
  const c = Math.cos(fence.yaw), s = -Math.sin(fence.yaw), half = fence.length / 2
  const cuts: [number, number][] = []
  for (const t of layout.parts) {
    if (t.kind === 'fence') continue
    const g = transferGeometry(t), ux = Math.cos(g.angle), uz = Math.sin(g.angle)
    // origin + r·u = fence.position + q·d  →  solve for r (along the transfer) and q (along the fence)
    const det = c * uz - s * ux
    if (Math.abs(det) < 1e-6) continue
    const px = fence.position[0], pz = fence.position[2]
    const r = (c * pz - s * px) / det, q = (ux * pz - uz * px) / det
    const reach = Math.hypot(g.outer[0], g.outer[2])
    if (r < ringRadius - 0.2 || r > reach + 0.2) continue
    const w = gap / Math.abs(det)
    if (q + w < -half || q - w > half) continue
    cuts.push([q - w, q + w])
  }
  for (const corridor of corridors) {
    const a = corridor.start, b = corridor.end, length = Math.hypot(b[0]-a[0],b[2]-a[2])
    if (length < 1e-6) continue
    const ux=(b[0]-a[0])/length, uz=(b[2]-a[2])/length, det=c*uz-s*ux
    if (Math.abs(det)<1e-6) continue
    const px=fence.position[0]-a[0],pz=fence.position[2]-a[2]
    const r=(c*pz-s*px)/det,q=(ux*pz-uz*px)/det,w=(corridor.width/2+.06)/Math.abs(det)
    if(r < -.1 || r > length+.1 || q+w < -half || q-w > half) continue
    cuts.push([q-w,q+w])
  }
  cuts.sort((a, b) => a[0] - b[0])
  const runs: [number, number][] = []
  let from = -half
  for (const [a, b] of cuts) { if (a > from + 0.05) runs.push([from, Math.min(a, half)]); from = Math.max(from, b) }
  if (half > from + 0.05) runs.push([from, half])
  return runs
}

/** Physical mosaic/feeding-belt footprints, expressed in the owning cell's local coordinates. */
export function mosaicCorridors(cell: Equipment, project?: Project): FenceCorridor[] {
  if (!project) return []
  const result: FenceCorridor[] = [], seen = new Set<string>()
  const parent = new Map<string,string>();for(const g of Object.values(project.groups))for(const id of g.children)parent.set(id,g.id)
  const hidden=(e:Equipment)=>{let id:string|undefined=e.id;while(id){if((project.equipment[id]??project.groups[id])?.hidden)return true;id=parent.get(id)}return false}
  const world=(e:Equipment,p:Vec3):Vec3=>[e.position[0]+p[0]*Math.cos(e.yaw)+p[2]*Math.sin(e.yaw),e.position[1]+p[1],e.position[2]-p[0]*Math.sin(e.yaw)+p[2]*Math.cos(e.yaw)]
  const points=(e:Equipment):Vec3[]=>e.type==='mosaic'?[world(e,[0,e.params.height,-e.params.width/2]),world(e,[0,e.params.height,e.params.width/2])]:e.type==='curve'?Array.from({length:25},(_,i)=>{const a=Math.abs(e.params.angle)*i/24,r=e.params.radius;return world(e,[r*Math.sin(a),e.params.height,Math.sign(e.params.angle)*r*(1-Math.cos(a))])}):[world(e,[-e.params.length/2,e.params.height,0]),world(e,[e.params.length/2,e.params.height+(e.params.rise??0),0])]
  const local=(p:Vec3):Vec3=>{const x=p[0]-cell.position[0],z=p[2]-cell.position[2];return [x*Math.cos(cell.yaw)-z*Math.sin(cell.yaw),p[1]-cell.position[1],x*Math.sin(cell.yaw)+z*Math.cos(cell.yaw)]}
  const queue=Object.values(project.equipment).filter(e=>e.type==='mosaic'&&!hidden(e)&&(e.attributes?.CELL_ID??e.connections.find(c=>c.pointId==='out')?.targetId)===cell.id)
  for(let i=0;i<queue.length;i++) {
    const e=queue[i];if(seen.has(e.id))continue;seen.add(e.id)
    const ps=points(e);for(let j=1;j<ps.length;j++)result.push({start:local(ps[j-1]),end:local(ps[j]),width:e.params.width})
    for(const other of Object.values(project.equipment)) {
      if(seen.has(other.id)||hidden(other)||!['conveyor','curve'].includes(other.type)||['PAL','NOR'].includes(other.attributes?.TKF5_TIPO??''))continue
      const end=points(other).at(-1)!,start=ps[0]
      // A stale logical link must not keep a hole open after the mosaic is dragged away.
      if(Math.hypot(end[0]-start[0],end[2]-start[2])<.2&&Math.abs(end[1]-start[1])<.5)queue.push(other)
    }
  }
  return result
}

/** Legacy quantities collapse to one magazine at the first configured direction. */
export function cellLayout(e: Equipment): CellLayout {
  if (e.cell) return e.cell
  const legacySide = CELL_SIDES.findIndex((_, i) => e.params[`feeder${i}`] > 0), side = legacySide<0?1:legacySide
  const a = side * Math.PI / 4, r = cellHalf / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))) + 1
  return { editFences: false, parts: [
    { id: 'infeed', kind: 'infeed', position: [r * Math.cos(a), 0, r * Math.sin(a)], yaw: -a || 0, length: 2, height: palletTop },
    { id: 'outfeed', kind: 'outfeed', position: [0, 0, 4.2], yaw: -Math.PI / 2, length: 1.8, height: palletTop },
    ...defaultFences()
  ] }
}

/** Closed square fence, one run per side; openings are cut only where a pallet transfer crosses it (fenceRuns). */
export function defaultFences(): CellPart[] {
  return Array.from({ length: 4 }, (_, side) => {
    const a = side * Math.PI / 2
    return { id: `fence-${side}`, kind: 'fence' as const, position: [round(cellHalf * Math.cos(a)), 0, round(cellHalf * Math.sin(a))] as CellPart['position'],
      yaw: -a - Math.PI / 2, length: 2 * cellHalf, height: 2.2 }
  })
}
const round = (v: number) => Math.abs(v) < 1e-9 ? 0 : v

/**
 * Older cells were created with two runs per side and a fixed central opening, which stayed as a hole after
 * the transfer moved away. Untouched pairs are merged back into one closed side; edited runs are kept.
 */
export function closeLegacyOpenings(layout: CellLayout): CellLayout {
  const same = (p: CellPart | undefined, side: number, sign: number) => {
    if (!p) return false
    const a = side * Math.PI / 2, want = [cellHalf * Math.cos(a) - sign * 2.8 * Math.sin(a), 0, cellHalf * Math.sin(a) + sign * 2.8 * Math.cos(a)]
    return p.position.every((v, i) => Math.abs(v - want[i]) < 1e-6) && Math.abs(p.yaw - (-a - Math.PI / 2)) < 1e-6 && Math.abs(p.length - 4) < 1e-6
  }
  let parts = layout.parts
  for (let side = 0; side < 4; side++) {
    const left = parts.find(p => p.id === `fence-${side}--1`), right = parts.find(p => p.id === `fence-${side}-1`)
    if (!same(left, side, -1) || !same(right, side, 1) || parts.some(p => p.id === `fence-${side}`)) continue
    const full = { ...defaultFences()[side], height: left!.height }
    parts = parts.flatMap(p => p === left ? [full] : p === right ? [] : [p])
  }
  return parts === layout.parts ? layout : { ...layout, parts }
}

/** Compatibility footprint for the headless/initial preview; one magazine per cell. */
export function feederPlacements(e: Equipment) {
  const p = cellLayout(e).parts.find(p => p.kind === 'infeed')!
  return [{ side: 0, index: 0, x: p.position[0], z: p.position[2], yaw: p.yaw }]
}

/** Reference layer patterns, box centres relative to a 1.20 × 1.00 m pallet. */
export function layerSlots(e: Equipment): { x: number; z: number; yaw: number }[] {
  const l = e.params.boxLength ?? 0.52, w = e.params.boxWidth ?? 0.36
  const pattern = e.attributes?.PATTERN ?? '3+2'
  const slots: { x: number; z: number; yaw: number }[] = []
  const spread = (n: number, size: number, _half: number) => Array.from({ length: n }, (_, i) => (i-(n-1)/2)*size)
  if (pattern === '3+2') {
    for (const x of spread(3, w, 0.6)) slots.push({ x, z: -w/2, yaw: Math.PI / 2 })
    for (const x of spread(2, l, 0.6)) slots.push({ x, z: l/2, yaw: 0 })
  } else if (pattern === '3x2') {
    for (const x of spread(3, w, 0.6)) for (const z of spread(2, l, 0.5)) slots.push({ x, z, yaw: Math.PI / 2 })
  } else if (pattern === '4+2' || pattern === '4+3') {
    for (let j = 0; j < 2; j++) for (const z of spread(2, l, 0.5)) slots.push({ x: -(w+l)/2+j*w, z, yaw: Math.PI / 2 })
    for (const z of spread(pattern === '4+2' ? 2 : 3, w, 0.5)) slots.push({ x: w, z, yaw: 0 })
  }
  return slots
}

export function validLayer(e: Equipment): boolean {
  if (!(e.params.length >= 1.2 && e.params.width >= 1 && e.params.boxLength > 0 && e.params.boxWidth > 0)) return false
  const slots = layerSlots(e), l = e.params.boxLength, w = e.params.boxWidth
  const rects = slots.map(s => ({ x: s.x, z: s.z, hx: (s.yaw ? w : l) / 2, hz: (s.yaw ? l : w) / 2 }))
  return slots.length > 0 && rects.every((r, i) => Math.abs(r.x) + r.hx <= 0.600001 && Math.abs(r.z) + r.hz <= 0.500001 &&
    rects.every((q, j) => i === j || Math.abs(r.x - q.x) >= r.hx + q.hx - 1e-6 || Math.abs(r.z - q.z) >= r.hz + q.hz - 1e-6))
}
