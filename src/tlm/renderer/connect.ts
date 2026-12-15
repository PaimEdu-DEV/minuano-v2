import type { ConnectionPoint, Equipment, Project, Vec3 } from '../shared/model'
import { junctionSide, mergeLanes, offsetGeometry, sidePorts } from '../sim/flowGraph'
import { CELL_SIDES, cellLayout, pickRadius } from '../shared/palletizing'
import { isTunnel, portWidth, tunnelPorts } from '../shared/tunnel'

// Convenção: yaw positivo gira em torno de +Y como no Three.js (x' = x·cos + z·sin; z' = −x·sin + z·cos).
// Ângulo de direção `a` no plano XZ aponta para (cos a, −sin a), igual a yaw = −atan2(dZ, dX).

export const SNAP_RADIUS = 1.0 // m — "ímã": a ponta puxa para a ponta vizinha a até 1 m
const HEIGHT_TOL = 0.5
const LAYER_SNAP_RADIUS = 0 // mosaico não encaixa por ímã: "Trazer ao alcance do robô" (ou Simular) põe a mesa na posição do Vibra
const PALLET_SNAP_RADIUS = 2.5 // Robopac/esteira de palete: ímã mais forte para grudar na saída da célula // alturas de topo diferentes (DWG/IHM) ainda encaixam; nória (3 m) × esteira não

/** Pontos de conexão locais (altura = topo da esteira). */
export function localPoints(e: Equipment): ConnectionPoint[] {
  const { length = 4, height = 0.8 } = e.params
  // túnel de congelamento: as entradas/saídas que o usuário marcou (shared/tunnel.ts)
  if (isTunnel(e)) return tunnelPorts(e).map(p => ({ id: p.id, position: [...p.position] as Vec3, yaw: p.yaw, span: portWidth(p) }))
  if (e.type === 'model' || e.type === 'machine' || e.type === 'vehicle') return [] // modelo importado / máquina do DWG: sem pontas de esteira
  if (e.type === 'carousel') return [
    ...cellLayout(e).parts.filter(p => p.kind !== 'fence').map(p => ({ id: p.kind === 'outfeed' ? 'out' : 'in',
      position: [p.position[0] + p.length / 2 * Math.cos(p.yaw), p.position[1] + p.height, p.position[2] - p.length / 2 * Math.sin(p.yaw)] as Vec3, yaw: p.yaw })),
    ...CELL_SIDES.map((_, side) => {
      const a = side * Math.PI / 4
      const r=e.params.positions===8?pickRadius:3.6
      return { id: `pick-${side}`, position: [r * Math.cos(a)-.26*Math.sin(a), height,r * Math.sin(a)+.26*Math.cos(a)] as Vec3, yaw: -a }
    })
  ]
  if(e.type==='mosaic')return [
    {id:'in',position:[0,height,-(e.params.width??1.3)/2],yaw:Math.PI/2},
    {id:'out',position:[0,height,(e.params.width??1.3)/2],yaw:-Math.PI/2}
  ]
  if (e.type === 'curve') {
    // convenção do importador: início na origem (entra por +X); saída em (r·sin A, sg·r·(1−cos A)) com direção −angle
    const { radius: r, angle: a } = e.params, sg = Math.sign(a) || 1, A = Math.abs(a)
    return [
      { id: 'in', position: [0, height, 0], yaw: Math.PI },
      { id: 'out', position: [r * Math.sin(A), height, sg * r * (1 - Math.cos(A))], yaw: -a }
    ]
  }
  const sGeo = offsetGeometry(e) // esteira em S: entrada e saída retas, deslocadas d para o lado
  if (sGeo) return [
    { id: 'in', position: [-length / 2, height, -sGeo.d / 2], yaw: Math.PI },
    { id: 'out', position: [length / 2, height, sGeo.d / 2], yaw: 0 }
  ]
  const lanes = mergeLanes(e) // merge: uma entrada por pista na cauda (a primeira é a 'in'), saída única no meio
  const pts: ConnectionPoint[] = [
    { id: 'in', position: [-length / 2, height, lanes?.[0].z ?? 0], yaw: Math.PI },
    { id: 'out', position: [length / 2, height + (Number(e.params.rise) || 0), 0], yaw: 0 } // rampa: saída mais alta/baixa
  ]
  for (const sp of sidePorts(e)) pts.push({ id: sp.id, position: sp.position, yaw: sp.yaw }) // mesa de junção / sorter: portas laterais
  for (const l of lanes?.slice(1) ?? []) pts.push({ id: l.id, position: [-length / 2, height, l.z], yaw: Math.PI })
  return pts
}

export function rotate(v: Vec3, yaw: number): Vec3 {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
}

export function worldPoint(e: { position: Vec3; yaw: number }, p: ConnectionPoint): Vec3 {
  const r = rotate(p.position, e.yaw)
  return [e.position[0] + r[0], e.position[1] + r[1], e.position[2] + r[2]]
}

/** side = encaixe pela lateral (ponta de uma esteira encostada na lateral de outra, em T): não grava ligação, a
 * simulação reconhece o contato; at = onde fica o ímã (ponto de contato). */
export interface Snap { position: Vec3; yaw: number; pointId: string; targetId: string; targetPointId: string; params?: Equipment['params']; targetParams?: Equipment['params']; side?: boolean; at?: Vec3 }

export const isRamp = (e: Equipment) => e.type === 'conveyor' && !!(e.params.ramp || e.params.rise)
function rampHeight(e: Equipment, endpoint: string, worldHeight: number): Equipment['params'] | undefined {
  const h = worldHeight - e.position[1], end = e.params.height + (e.params.rise ?? 0)
  if (h <= 0.05) return
  return endpoint === 'in' ? { ...e.params, ramp: 1, height: h, rise: end - h } : { ...e.params, ramp: 1, rise: h - e.params.height }
}

function portKind(e: Equipment, id: string) {
  if (e.type === 'carousel') return id.startsWith('pick-') ? 'layer' : 'pallet'
  if (e.type === 'mosaic') return id === 'out' ? 'layer' : 'box'
  if (e.type === 'robopac' || e.attributes?.TKF5_TIPO === 'PAL') return 'pallet'
  return e.attributes?.TKF5_TIPO === 'NOR' ? 'hanging' : 'box'
}

/** Melhor encaixe de `moving` (na posição candidata) contra os demais equipamentos visíveis; null se nenhum ponto está no raio. */
export function findSnap(project: Project, moving: Equipment, position: Vec3, isHidden: (id: string) => boolean): Snap | null {
  let best: (Snap & { d: number }) | null = null
  const mine = localPoints(moving)
  for (const o of Object.values(project.equipment)) {
    if (o.id === moving.id || isHidden(o.id)) continue
    for (const po of localPoints(o)) {
      // porta larga (túnel) recebe várias esteiras; ponta comum, só uma
      if (!po.span && o.connections.some(c => c.pointId === po.id && c.targetId !== moving.id)) continue
      const originalTarget = worldPoint(o, po)
      for (const pm of mine) {
        if (portKind(moving, pm.id) !== portKind(o, po.id)) continue
        if (portKind(moving, pm.id) === 'layer' && moving.type === o.type) continue
        // Process ports are directional; preserve the existing conveyor editing convention.
        if ((['carousel', 'mosaic', 'robopac', 'machine'].includes(moving.type) || ['carousel', 'mosaic', 'robopac', 'machine'].includes(o.type)) &&
          ((pm.id.startsWith('in') && po.id.startsWith('in')) || (pm.id.startsWith('out') && po.id.startsWith('out')))) continue
        const wm = worldPoint({ position, yaw: moving.yaw }, pm)
        const wo = [...originalTarget] as Vec3
        if (po.span) {
          // porta larga: a esteira encaixa onde estiver ao longo do vão, inteira dentro dele
          const a = o.yaw + po.yaw, ax = Math.sin(a), az = Math.cos(a)
          const lim = Math.max(0, po.span / 2 - (moving.params.width ?? 0.6) / 2)
          const along = Math.max(-lim, Math.min(lim, (wm[0] - wo[0]) * ax + (wm[2] - wo[2]) * az))
          wo[0] += along * ax; wo[2] += along * az
        }
        const adaptive = (isRamp(moving) || isRamp(o)) && ['in', 'out'].includes(pm.id) && ['in', 'out'].includes(po.id)
        const d = Math.hypot(wm[0] - wo[0], wm[2] - wo[2])
        const kind = portKind(moving, pm.id)
        if (d > (kind === 'pallet' ? PALLET_SNAP_RADIUS : kind === 'layer' ? LAYER_SNAP_RADIUS : SNAP_RADIUS) || (!adaptive && Math.abs(wm[1] - wo[1]) > HEIGHT_TOL) || (best && d >= best.d)) continue
        // direções devem se opor: yaw do móvel = (yaw_o + φ_o + π) − φ_m
        const yaw = o.yaw + po.yaw + Math.PI - pm.yaw
        // esteira atravessada (~90°) em relação à outra: não gira para emendar ponta com ponta (é encaixe lateral)
        if (belt(moving) && belt(o) && across(yaw - moving.yaw)) continue
        let params: Equipment['params'] | undefined, targetParams: Equipment['params'] | undefined
        if (adaptive) {
          if (isRamp(moving)) params = rampHeight({ ...moving, position }, pm.id, wo[1])
          else { targetParams = rampHeight(o, po.id, wm[1]); wo[1] = wm[1] }
          if (!params && !targetParams) continue
        }
        const point = params ? localPoints({ ...moving, params }).find(p => p.id === pm.id)! : pm
        const r = rotate(point.position, yaw)
        best = {
          d, yaw, pointId: pm.id, targetId: o.id, targetPointId: po.id, params, targetParams,
          position: [wo[0] - r[0], wo[1] - r[1], wo[2] - r[2]]
        }
      }
    }
  }
  for (const c of sideSnaps(project, moving, position, isHidden)) if (!best || c.d < best.d) best = c
  return best
}

const belt = (e: Equipment) => e.type === 'conveyor' || e.type === 'curve'
/** Esteira reta comum (recebe ponta de outra na lateral): sem rampa, S, merge de pistas nem sorter. */
const straightBelt = (e: Equipment) => e.type === 'conveyor' && !e.params.rise && !e.params.ramp && !offsetGeometry(e) && !mergeLanes(e) && !e.attributes?.SORTER
const across = (a: number) => Math.abs(Math.cos(a)) < 0.5   // perpendicular, ±30°
const SIDE_SNAP = 0.6   // ímã lateral: alcance da ponta até a lateral (m)
const SIDE_GAP = 0.01   // folga entre a ponta e a borda da lona
const ends = (e: Equipment) => localPoints(e).filter(q => q.id === 'in' || q.id === 'out')
const clampAbs = (v: number, lim: number) => Math.max(-Math.max(0, lim), Math.min(Math.max(0, lim), v))
/** Ponto do mundo no referencial local de `e` (x ao longo, z de lado). */
function toLocal(e: { position: Vec3; yaw: number }, w: Vec3) {
  const c = Math.cos(e.yaw), s = Math.sin(e.yaw), dx = w[0] - e.position[0], dz = w[2] - e.position[2]
  return { x: c * dx - s * dz, z: s * dx + c * dz }
}

/** Ímã lateral (T): a ponta da esteira que se move encosta na lateral de uma reta, ou a lateral da reta que se move
 * encosta na ponta de outra. A esteira fica a 90°, rente à lona, onde estiver ao longo da lateral. */
function sideSnaps(project: Project, moving: Equipment, position: Vec3, isHidden: (id: string) => boolean): (Snap & { d: number })[] {
  if (!belt(moving)) return []
  const out: (Snap & { d: number })[] = [], mw = moving.params.width ?? 0.6
  for (const o of Object.values(project.equipment)) {
    if (o.id === moving.id || !belt(o) || isHidden(o.id)) continue
    // A: ponta da que se move → lateral de o
    if (straightBelt(o)) {
      const L = o.params.length, W = o.params.width, top = o.position[1] + o.params.height
      for (const pm of ends(moving)) {
        const a = moving.yaw + pm.yaw
        if (!across(a - o.yaw)) continue
        const wm = worldPoint({ position, yaw: moving.yaw }, pm), q = toLocal(o, wm)
        if (Math.abs(q.x) > L / 2 - 0.1 || Math.abs(q.z) < W * 0.2 || Math.abs(q.z) - W / 2 > SIDE_SNAP || Math.abs(wm[1] - top) > HEIGHT_TOL) continue
        if (Math.cos(a) * (o.position[0] - wm[0]) - Math.sin(a) * (o.position[2] - wm[2]) <= 0) continue   // aponta para a esteira
        const sg = Math.sign(q.z), yaw = (sg > 0 ? o.yaw + Math.PI / 2 : o.yaw - Math.PI / 2) - pm.yaw
        const at = worldPoint(o, { id: '', yaw: 0, position: [clampAbs(q.x, L / 2 - mw / 2 - 0.05), o.params.height, sg * (W / 2 + SIDE_GAP)] })
        const r = rotate(pm.position, yaw)
        out.push({ d: Math.hypot(wm[0] - at[0], wm[2] - at[2]), yaw, position: [at[0] - r[0], at[1] - r[1], at[2] - r[2]], pointId: pm.id, targetId: o.id, targetPointId: '', side: true, at })
      }
    }
    // B: lateral da reta que se move → ponta de o
    if (straightBelt(moving)) {
      const L = moving.params.length, W = moving.params.width, h = moving.params.height
      for (const po of ends(o)) {
        const a = o.yaw + po.yaw
        if (!across(a - moving.yaw)) continue
        const wo = worldPoint(o, po)
        if (Math.abs(wo[1] - (position[1] + h)) > HEIGHT_TOL) continue
        if (Math.cos(a) * (position[0] - wo[0]) - Math.sin(a) * (position[2] - wo[2]) <= 0) continue   // ponta aponta para cá
        const yaw = [a + Math.PI / 2, a - Math.PI / 2].reduce((b, y) => Math.cos(y - moving.yaw) > Math.cos(b - moving.yaw) ? y : b)
        const q = toLocal({ position, yaw }, wo)
        if (Math.abs(q.x) > L / 2 - 0.1 || Math.abs(q.z) < W * 0.2 || Math.abs(q.z) - W / 2 > SIDE_SNAP) continue
        const r = rotate([clampAbs(q.x, L / 2 - (o.params.width ?? 0.6) / 2 - 0.05), h, Math.sign(q.z) * (W / 2 + SIDE_GAP)], yaw)
        const pos: Vec3 = [wo[0] - r[0], wo[1] - r[1], wo[2] - r[2]]
        out.push({ d: Math.hypot(pos[0] - position[0], pos[2] - position[2]), yaw, position: pos, pointId: '', targetId: o.id, targetPointId: po.id, side: true, at: wo })
      }
    }
  }
  return out
}

/** Onde outras esteiras encostam a ponta na lateral de cada reta (T): trechos do perfil lateral a abrir para a caixa
 * passar. side = lado local (+1 = +Z, −1 = −Z), s0..s1 = metros desde a ponta de trás (x = −L/2). */
export type FrameGap = { side: 1 | -1; s0: number; s1: number }
const gapCache = new WeakMap<Project, { stamp: string; map: Map<string, FrameGap[]> }>()
export function sideFeedGaps(project: Project): Map<string, FrameGap[]> {
  const stamp = `${project.updatedAt}|${Object.keys(project.equipment).length}`, hit = gapCache.get(project)
  if (hit?.stamp === stamp) return hit.map
  const map = new Map<string, FrameGap[]>(), CELL = 4
  const list = Object.values(project.equipment).filter(e => belt(e) && !e.hidden)
  const grid = new Map<string, { e: Equipment; w: Vec3; a: number }[]>()
  for (const e of list) for (const p of ends(e)) {
    const w = worldPoint(e, p), k = `${Math.floor(w[0] / CELL)},${Math.floor(w[2] / CELL)}`
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k)!.push({ e, w, a: e.yaw + p.yaw })
  }
  for (const t of list) {
    if (!straightBelt(t)) continue
    const L = t.params.length, W = t.params.width, top = t.position[1] + t.params.height, R = L / 2 + W / 2 + 0.5
    const gaps: FrameGap[] = []
    for (let i = Math.floor((t.position[0] - R) / CELL); i <= Math.floor((t.position[0] + R) / CELL); i++)
      for (let j = Math.floor((t.position[2] - R) / CELL); j <= Math.floor((t.position[2] + R) / CELL); j++)
        for (const end of grid.get(`${i},${j}`) ?? []) {
          if (end.e.id === t.id || !across(end.a - t.yaw) || Math.abs(end.w[1] - top) > 0.3) continue
          const q = toLocal(t, end.w)
          if (Math.abs(q.x) > L / 2 - 0.05 || Math.abs(q.z) < W / 2 - 0.15 || Math.abs(q.z) > W / 2 + 0.3) continue
          if (Math.cos(end.a) * (t.position[0] - end.w[0]) - Math.sin(end.a) * (t.position[2] - end.w[2]) <= 0) continue
          const half = (end.e.params.width ?? 0.6) / 2 + 0.08
          gaps.push({ side: q.z > 0 ? 1 : -1, s0: Math.max(0, q.x + L / 2 - half), s1: Math.min(L, q.x + L / 2 + half) })
        }
    if (!gaps.length) continue
    // trechos vizinhos (menos de 0,3 m de perfil entre eles) viram uma abertura só
    gaps.sort((a, b) => a.side - b.side || a.s0 - b.s0)
    const merged: FrameGap[] = []
    for (const g of gaps) {
      const last = merged.at(-1)
      if (last && last.side === g.side && g.s0 - last.s1 < 0.3) last.s1 = Math.max(last.s1, g.s1)
      else merged.push({ ...g })
    }
    map.set(t.id, merged.map(g => ({ side: g.side, s0: +g.s0.toFixed(3), s1: +g.s1.toFixed(3) })))
  }
  gapCache.set(project, { stamp, map })
  return map
}

export function link(project: Project, a: string, ap: string, b: string, bp: string) {
  const ae = project.equipment[a], be = project.equipment[b]
  if (ae.type === 'mosaic' && be.type === 'carousel') ae.attributes = { ...ae.attributes, CELL_ID: b }
  if (be.type === 'mosaic' && ae.type === 'carousel') be.attributes = { ...be.attributes, CELL_ID: a }
  const add = (x: string, xp: string, y: string, yp: string) => {
    const c = project.equipment[x].connections
    if (!c.some((k) => k.pointId === xp && k.targetId === y && k.targetPointId === yp)) c.push({ pointId: xp, targetId: y, targetPointId: yp })
  }
  add(a, ap, b, bp)
  add(b, bp, a, ap)
}

/** Drop obsolete physical links after changing dimensions or magazine positions. */
/**
 * Para simular: liga pontas que já estão encostadas (mesma posição, sentidos opostos) mas que o usuário
 * posicionou sem o ímã. Devolve uma cópia; o projeto salvo não muda.
 */
export function inferLinks(project: Project): Project {
  const p = structuredClone(project)
  const list = Object.values(p.equipment).filter(e => !e.hidden)
  const free = (e: Equipment, id: string) => isTunnel(e) || !e.connections.some(c => c.pointId === id)
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j]
    for (const pa of localPoints(a)) for (const pb of localPoints(b)) {
      if (!free(a, pa.id) || !free(b, pb.id) || portKind(a, pa.id) !== portKind(b, pb.id)) continue
      const isOut = (id: string) => id === 'out' || id.startsWith('out-')   // 'out-N' = saída do túnel
      if (!((isOut(pa.id) && pb.id.startsWith('in')) || (isOut(pb.id) && pa.id.startsWith('in')))) continue
      if (!touches(a, pa, b, pb, 0.05, 0.1)) continue
      if (Math.cos(a.yaw + pa.yaw - (b.yaw + pb.yaw)) > -0.9) continue // pontas precisam estar de frente
      link(p, a.id, pa.id, b.id, pb.id)
    }
  }
  return p
}

/** As pontas `pa` de `a` e `pb` de `b` estão encostadas? Numa porta larga (span), basta a outra ponta estar no vão. */
export function touches(a: Equipment, pa: ConnectionPoint, b: Equipment, pb: ConnectionPoint, tol: number, ytol: number): boolean {
  const wide = pb.span ? { e: b, p: pb, w: worldPoint(a, pa) } : pa.span ? { e: a, p: pa, w: worldPoint(b, pb) } : null
  if (!wide) {
    const wa = worldPoint(a, pa), wb = worldPoint(b, pb)
    return Math.hypot(wa[0] - wb[0], wa[2] - wb[2]) <= tol && Math.abs(wa[1] - wb[1]) <= ytol
  }
  const c = worldPoint(wide.e, wide.p), ang = wide.e.yaw + wide.p.yaw, dx = wide.w[0] - c[0], dz = wide.w[2] - c[2]
  const along = dx * Math.sin(ang) + dz * Math.cos(ang), out = dx * Math.cos(ang) - dz * Math.sin(ang)
  return Math.abs(along) <= wide.p.span! / 2 + tol && Math.abs(out) <= tol && Math.abs(wide.w[1] - c[1]) <= ytol
}

export function pruneConnections(project: Project, id: string) {
  const e = project.equipment[id]
  e.connections = e.connections.filter(c => {
    const target = project.equipment[c.targetId]
    const a = localPoints(e).find(p => p.id === c.pointId)
    const b = target && localPoints(target).find(p => p.id === c.targetPointId)
    return a && b && touches(e, a, target, b, 1e-3, 1e-3)
  })
  for (const target of Object.values(project.equipment)) target.connections = target.connections.filter(c => c.targetId !== id ||
    e.connections.some(k => k.targetId === target.id && k.pointId === c.targetPointId && k.targetPointId === c.pointId))
}
