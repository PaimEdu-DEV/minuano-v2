import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'

/** Empilhadeira autônoma KUKA (equipamento 'vehicle'): id da frota e marcações das esteiras de paletes. */
export const isKuka = (e: Equipment) => e.type === 'vehicle'
export const kukaId = (e: Equipment) => (e.attributes?.KUKA_ID ?? '1').trim() || '1'
/** De qual KUKA vem a rota: attributes.ROUTE_FROM = id (equipamento) de outra KUKA; sem escolha (ou inválida), a própria. */
export function routeSource(project: Project, e: Equipment): Equipment {
  const src = e.attributes?.ROUTE_FROM ? project.equipment[e.attributes.ROUTE_FROM] : undefined
  return src && src !== e && src.type === 'vehicle' && !src.attributes?.ROUTE_FROM ? src : e
}
export const kukaIds = (project: Project) => [...new Set(Object.values(project.equipment).filter(isKuka).map(kukaId))].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b))
/** Esteira de paletes (roletada) — a única onde a empilhadeira pega/larga e onde o palete pode ser excluído. */
export const isPalletConveyor = (e: Equipment) => e.type === 'conveyor' && e.attributes?.TKF5_TIPO === 'PAL'
export const LANE = 1.3          // largura da faixa pintada (corpo da KUKA: 0,9 m)

/** A rota é fechada (circuito, sentido único) quando a última ponta volta perto da primeira. */
export function routeClosed(route: [number, number][]) {
  return route.length >= 3 && Math.hypot(route[0][0] - route.at(-1)![0], route[0][1] - route.at(-1)![1]) < 0.8
}

/** Rota suavizada (Catmull-Rom centrípeta) amostrada a cada `step` m: é a que a empilhadeira segue e a que é pintada. */
export function smoothRoute(route: [number, number][] | undefined, step = 0.2): { points: [number, number][]; closed: boolean } {
  const raw = (route ?? []).filter((p, i, a) => !i || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.05)
  if (raw.length < 2) return { points: raw, closed: false }
  const closed = routeClosed(raw), pts = closed ? raw.slice(0, -1) : raw
  if (pts.length === 2) {
    const L = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]), n = Math.max(1, Math.ceil(L / step))
    return { points: Array.from({ length: n + 1 }, (_, i) => [pts[0][0] + (pts[1][0] - pts[0][0]) * i / n, pts[0][1] + (pts[1][1] - pts[0][1]) * i / n] as [number, number]), closed: false }
  }
  // cantos viram arcos (raio até 1,2 m) tangentes às retas desenhadas: a linha nunca sai para fora do desenho
  const n = pts.length, poly: [number, number][] = []
  const corner = (i: number) => {
    const p = pts[(i - 1 + n) % n], c = pts[i], q = pts[(i + 1) % n]
    const ax = p[0] - c[0], az = p[1] - c[1], bx = q[0] - c[0], bz = q[1] - c[1], la = Math.hypot(ax, az), lb = Math.hypot(bx, bz)
    const cos = (ax * bx + az * bz) / (la * lb), half = Math.acos(THREE.MathUtils.clamp(cos, -1, 1)) / 2
    if (half > Math.PI / 2 - 0.02) { poly.push(c); return }                           // quase reto: sem arco
    const t = Math.min(0.45 * Math.min(la, lb), 1.2 / Math.tan(half))                // recuo do vértice até a tangente
    const r = t * Math.tan(half), ux = ax / la, uz = az / la, vx = bx / lb, vz = bz / lb
    const s0: [number, number] = [c[0] + ux * t, c[1] + uz * t], s1: [number, number] = [c[0] + vx * t, c[1] + vz * t]
    const bxs = ux + vx, bzs = uz + vz, bl = Math.hypot(bxs, bzs) || 1, d = r / Math.sin(half)
    const o: [number, number] = [c[0] + bxs / bl * d, c[1] + bzs / bl * d]
    let a0 = Math.atan2(s0[1] - o[1], s0[0] - o[0]), a1 = Math.atan2(s1[1] - o[1], s1[0] - o[0])
    let da = a1 - a0; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI
    const k = Math.max(2, Math.ceil(Math.abs(da) * r / step))
    for (let j = 0; j <= k; j++) { const ang = a0 + da * j / k; poly.push([o[0] + r * Math.cos(ang), o[1] + r * Math.sin(ang)]) }
  }
  if (!closed) poly.push(pts[0])
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) corner(i)
  if (!closed) poly.push(pts[n - 1])
  // reamostra a cada `step` m
  const out: [number, number][] = [poly[0]]
  const ring = closed ? [...poly, poly[0]] : poly
  let carry = 0
  for (let i = 1; i < ring.length; i++) {
    const a2 = ring[i - 1], b2 = ring[i], L = Math.hypot(b2[0] - a2[0], b2[1] - a2[1])
    let d2 = step - carry
    while (d2 <= L) { out.push([a2[0] + (b2[0] - a2[0]) * d2 / L, a2[1] + (b2[1] - a2[1]) * d2 / L]); d2 += step }
    carry = L - (d2 - step)
  }
  const last = ring.at(-1)!
  if (!closed && Math.hypot(out.at(-1)![0] - last[0], out.at(-1)![1] - last[1]) > 0.02) out.push(last)
  if (closed && Math.hypot(out.at(-1)![0] - out[0][0], out.at(-1)![1] - out[0][1]) < step * 0.5) out.pop()
  return { points: out, closed }
}

const tapeMat = (color = ROUTE_EMPTY) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
const arrowMat = () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, side: THREE.DoubleSide, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })

/** Faixa paralela à linha central, `offset` m para a esquerda (+) ou direita (−), com largura `w`. */
function ribbon(points: [number, number][], closed: boolean, offset: number, w: number, y: number): THREE.BufferGeometry {
  const pts = closed ? [...points, points[0]] : points, pos: number[] = [], idx: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]
    let tx = b[0] - a[0], tz = b[1] - a[1]
    if (closed && (i === 0 || i === pts.length - 1)) { const p = points.at(-1)!, q = points[1]; tx = q[0] - p[0]; tz = q[1] - p[1] }
    const L = Math.hypot(tx, tz) || 1, nx = tz / L, nz = -tx / L          // normal à esquerda
    for (const d of [offset - w / 2, offset + w / 2]) pos.push(pts[i][0] + nx * d, y, pts[i][1] + nz * d)
    if (i) { const k = 2 * i; idx.push(k - 2, k - 1, k, k - 1, k + 1, k) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3))   // piso: normal para cima
  return g
}

/** Faixa pintada no piso: bordas amarelas e setas brancas no sentido da rota (no circuito fechado, sentido único). */
/** Cores das faixas: amarela = sem palete; laranja = com palete. */
export const ROUTE_EMPTY = 0xf2c200, ROUTE_LOADED = 0xf06a00
export type RouteKey = 'route' | 'routeLoaded'
export function buildRouteMesh(route: [number, number][] | undefined, opts: { preview?: boolean; loaded?: boolean } = {}): THREE.Group {
  const g = new THREE.Group(); g.name = 'rota-empilhadeira'; g.userData.route = true
  const { points, closed } = smoothRoute(route, 0.15)
  if (points.length < 2) return g
  const tape = tapeMat(opts.loaded ? ROUTE_LOADED : ROUTE_EMPTY)
  if (opts.preview) { tape.transparent = true; tape.opacity = 0.75 }
  for (const s of [1, -1]) g.add(new THREE.Mesh(ribbon(points, closed, s * (LANE / 2 - 0.04), 0.08, 0.006), tape))
  // setas a cada ~2,5 m
  const arrow = new THREE.Shape(); arrow.moveTo(0.28, 0); arrow.lineTo(-0.12, 0.22); arrow.lineTo(-0.02, 0); arrow.lineTo(-0.12, -0.22); arrow.closePath()
  const aGeo = new THREE.ShapeGeometry(arrow); aGeo.rotateX(-Math.PI / 2)
  const mat = arrowMat()
  let acc = 1.2
  for (let i = 1; i < points.length; i++) {
    const [x0, z0] = points[i - 1], [x1, z1] = points[i], d = Math.hypot(x1 - x0, z1 - z0)
    acc += d
    if (acc < 2.5) continue
    acc = 0
    const m = new THREE.Mesh(aGeo, mat); m.position.set(x1, 0.007, z1); m.rotation.y = Math.atan2(-(z1 - z0), x1 - x0); g.add(m)
  }
  return g
}

/** Ponto mais perto (projeção) na polilinha: índice do trecho, fração e distância acumulada desde o início. */
export function projectOnRoute(points: [number, number][], x: number, z: number) {
  let best = { i: 0, t: 0, d: Infinity, s: 0 }, s = 0
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, az] = points[i], ux = points[i + 1][0] - ax, uz = points[i + 1][1] - az, L2 = ux * ux + uz * uz || 1e-9
    const t = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / L2)), d = Math.hypot(ax + ux * t - x, az + uz * t - z)
    if (d < best.d) best = { i, t, d, s: s + t * Math.sqrt(L2) }
    s += Math.sqrt(L2)
  }
  return best
}

/** Trecho da rota de `from` até `to` (distâncias acumuladas). Aberta: no sentido necessário; fechada: só no sentido desenhado. */
export function routeBetween(points: [number, number][], closed: boolean, from: number, to: number): [number, number][] {
  const cum = [0]
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]))
  const total = cum.at(-1)!, out: [number, number][] = []
  const at = (s: number): [number, number] => {
    s = Math.max(0, Math.min(total, s)); let i = 0
    while (i < cum.length - 2 && cum[i + 1] < s) i++
    const t = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1)
    return [points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t]
  }
  if (!closed || to >= from) {
    const dir = to >= from ? 1 : -1
    out.push(at(from))
    for (let i = dir > 0 ? 0 : cum.length - 1; dir > 0 ? i < cum.length : i >= 0; i += dir) if ((cum[i] - from) * dir > 0.01 && (to - cum[i]) * dir > 0.01) out.push(points[i])
    out.push(at(to))
    return out
  }
  // circuito: segue até o fim e recomeça do início
  return [...routeBetween(points, false, from, total), ...routeBetween(points, false, 0, to).slice(1)]
}
