export type Point = [number, number]
export interface Arc { radius: number; angle: number; heading: number }
export type GeometrySegment = ({ kind: 'arc'; start: Point } & Arc) | { kind: 'line'; a: Point; b: Point }
export interface Geometry { arc?: Arc; points?: Point[]; segments?: GeometrySegment[]; error: number; reason: string }
export const TOLERANCE = 0.05 // screen units; independent of the user-provided physical scale
const TAU = Math.PI * 2
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]]
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0]
const norm = (a: Point) => Math.hypot(...a)
const mid = (a: Point, b: Point): Point => [a[0] / 2 + b[0] / 2, a[1] / 2 + b[1] / 2]
const wrap = (a: number) => ((a % TAU) + TAU) % TAU
const angleBetween = (a: Point, b: Point) => Math.atan2(cross(a, b), a[0] * b[0] + a[1] * b[1])
const distanceToSegment = (p: Point, a: Point, b: Point) => {
  const d = sub(b, a), v = sub(p, a), l2 = d[0] ** 2 + d[1] ** 2
  const t = l2 ? Math.max(0, Math.min(1, (v[0] * d[0] + v[1] * d[1]) / l2)) : 0
  return Math.hypot(v[0] - t * d[0], v[1] - t * d[1])
}

function cubicPoints(p: Point[], t: number): Point {
  const u = 1 - t
  return [0, 1].map(i => u ** 3 * p[0][i] + 3 * u * u * t * p[1][i] + 3 * u * t * t * p[2][i] + t ** 3 * p[3][i]) as Point
}

/** Convex-hull flatness bounds distance from each cubic subcurve to its chord. */
function flattenCubic(p: Point[]): Geometry {
  const points: Point[] = [p[0]]
  let error = 0
  const visit = (q: Point[], depth: number) => {
    const flat = Math.max(distanceToSegment(q[1], q[0], q[3]), distanceToSegment(q[2], q[0], q[3]))
    if (flat <= TOLERANCE) { points.push(q[3]); error = Math.max(error, flat); return }
    if (depth >= 16 || points.length > 4096) throw new Error('limite de subdivisão excedido')
    const a = mid(q[0], q[1]), b = mid(q[1], q[2]), c = mid(q[2], q[3])
    const d = mid(a, b), e = mid(b, c), f = mid(d, e)
    visit([q[0], a, d, f], depth + 1); visit([f, e, c, q[3]], depth + 1)
  }
  visit(p, 0)
  return { points, error, reason: 'C polilinha' }
}

const tangentVector = (h: number): Point => [Math.cos(h), Math.sin(h)]
function segmentEnd(s: GeometrySegment): Point {
  if (s.kind === 'line') return s.b
  const t = Math.abs(s.angle), sg = Math.sign(s.angle), x = s.radius * Math.sin(t), y = sg * s.radius * (1 - Math.cos(t))
  return [s.start[0] + Math.cos(s.heading) * x - Math.sin(s.heading) * y,
    s.start[1] + Math.sin(s.heading) * x + Math.cos(s.heading) * y]
}
function segmentDistance(p: Point, s: GeometrySegment): number {
  if (s.kind === 'line') return distanceToSegment(p, s.a, s.b)
  const sg = Math.sign(s.angle), n: Point = [-Math.sin(s.heading), Math.cos(s.heading)]
  const center: Point = [s.start[0] + sg * s.radius * n[0], s.start[1] + sg * s.radius * n[1]]
  const radial = sub(p, center), start = sub(s.start, center)
  const progress = wrap(sg * angleBetween(start, radial))
  return progress <= Math.abs(s.angle) + 1e-10 ? Math.abs(norm(radial) - s.radius)
    : Math.min(norm(sub(p, s.start)), norm(sub(p, segmentEnd(s))))
}
function tangentArc(a: Point, direction: Point, b: Point): GeometrySegment | null {
  const v = sub(b, a), len = norm(direction), n: Point = [-direction[1] / len, direction[0] / len]
  const denominator = 2 * (v[0] * n[0] + v[1] * n[1])
  if (!len || norm(v) < 1e-10) return null
  if (Math.abs(denominator) < 1e-10 * norm(v)) return { kind: 'line', a, b }
  const signedRadius = norm(v) ** 2 / denominator, sg = Math.sign(signedRadius)
  const center: Point = [a[0] + signedRadius * n[0], a[1] + signedRadius * n[1]]
  const angle = sg * wrap(sg * angleBetween(sub(a, center), sub(b, center)))
  return { kind: 'arc', start: a, radius: Math.abs(signedRadius), angle, heading: Math.atan2(direction[1], direction[0]) }
}

/** Two circles with a shared tangent at their join. Equal tangent offsets d solve
 * 2(1-dot(t0,t1))*d² + 2*dot(chord,t0+t1)*d - |chord|² = 0.
 * Endpoints and endpoint tangents are preserved, unlike independent circle fits.
 */
function biarc(a: Point, b: Point, t0: Point, t1: Point): GeometrySegment[] | null {
  const l0 = norm(t0), l1 = norm(t1)
  if (!l0 || !l1) return null
  t0 = t0.map(v => v / l0) as Point; t1 = t1.map(v => v / l1) as Point
  const v = sub(b, a), dot = Math.max(-1, Math.min(1, t0[0] * t1[0] + t0[1] * t1[1]))
  const projection = v[0] * (t0[0] + t1[0]) + v[1] * (t0[1] + t1[1])
  const radical = Math.sqrt(projection ** 2 + 2 * (1 - dot) * norm(v) ** 2)
  const denominator = projection + radical
  const d = denominator > 1e-12 ? norm(v) ** 2 / denominator : NaN
  if (!Number.isFinite(d) || d <= 0) return null
  const joint: Point = [(a[0] + b[0] + d * (t0[0] - t1[0])) / 2, (a[1] + b[1] + d * (t0[1] - t1[1])) / 2]
  const first = tangentArc(a, t0, joint), reverse = tangentArc(b, [-t1[0], -t1[1]], joint)
  if (!first || !reverse) return null
  const second: GeometrySegment = reverse.kind === 'line' ? { kind: 'line', a: joint, b } : {
    kind: 'arc', start: joint, radius: reverse.radius, angle: -reverse.angle, heading: reverse.heading + reverse.angle + Math.PI
  }
  return [first, second]
}

/** Display approximation: sampled error (65 points per interval), NOT a physical
 * error bound. tol=max(0.25 screen units,2% source-command chord), kept through
 * subdivision so extra splits do not silently tighten the visual tolerance. Try
 * one circle, then
 * a G1 biarc before subdividing. At most 8 pieces and depth 6: pathological paths
 * retain a measured, explicitly warned approximation instead of dozens of strips.
 */
function arcChain(evaluate: (t: number) => Point, tangent: (t: number) => Point, label: string): Geometry {
  const segments: GeometrySegment[] = []
  let error = 0, limited = false
  const tol = Math.max(0.25, norm(sub(evaluate(1), evaluate(0))) * 0.02)
  const heading = (s: GeometrySegment, exit: boolean) => s.kind === 'line'
    ? Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]) : s.heading + (exit ? s.angle : 0)
  const visit = (lo: number, hi: number, depth: number, budget: number) => {
    const a = evaluate(lo), b = evaluate(hi), m = evaluate((lo + hi) / 2), t0 = tangent(lo), t1 = tangent(hi)
    const samples = Array.from({ length: 65 }, (_, i) => evaluate(lo + (hi - lo) * i / 64))
    const candidates: GeometrySegment[][] = [[{ kind: 'line', a, b }]]
    const v = sub(m, a), w = sub(b, a), det = 2 * cross(v, w)
    if (Math.abs(det) > 1e-10 * Math.max(1, norm(v) * norm(w))) {
      const vv = norm(v) ** 2, ww = norm(w) ** 2
      const offset: Point = [(vv * w[1] - ww * v[1]) / det, (v[0] * ww - w[0] * vv) / det]
      const sg = Math.sign(cross(v, w)), center: Point = [a[0] + offset[0], a[1] + offset[1]]
      candidates.push([{ kind: 'arc', start: a, radius: norm(offset), angle: sg * wrap(sg * angleBetween(sub(a, center), sub(b, center))),
        heading: Math.atan2(-offset[1], -offset[0]) + sg * Math.PI / 2 }])
    }
    const pair = biarc(a, b, t0, t1)
    if (pair && budget >= 2) candidates.push(pair)
    const scored = candidates.map(parts => {
      const distances = samples.map(p => Math.min(...parts.map(s => segmentDistance(p, s))))
      return { parts, deviation: Math.max(...distances) }
    })
    const smooth = (parts: GeometrySegment[]) => {
      if (Math.abs(angleBetween(tangentVector(heading(parts[0], false)), t0)) > Math.PI / 120 ||
        Math.abs(angleBetween(tangentVector(heading(parts.at(-1)!, true)), t1)) > Math.PI / 120) return false
      return parts.every((s, i) => !i || Math.abs(angleBetween(tangentVector(heading(parts[i - 1], true)), tangentVector(heading(s, false)))) <= Math.PI / 60)
    }
    const accepted = scored.find(c => c.deviation <= tol && smooth(c.parts))
    if (accepted) { segments.push(...accepted.parts); error = Math.max(error, accepted.deviation); return }
    if (depth < 6 && budget >= 2) {
      const half = Math.floor(budget / 2)
      visit(lo, (lo + hi) / 2, depth + 1, half); visit((lo + hi) / 2, hi, depth + 1, budget - half)
      return
    }
    // Keep G1 where possible; never hide a tolerance/budget failure in the label.
    const best = scored.filter(c => smooth(c.parts)).sort((x, y) => x.deviation - y.deviation)[0] ?? scored.sort((x, y) => x.deviation - y.deviation)[0]
    segments.push(...best.parts); error = Math.max(error, best.deviation); limited = true
  }
  visit(0, 1, 0, 8)
  return { segments, error, reason: `${label} cadeia de arcos (${segments.length} peças, erro amostrado)${limited ? '; limite de peças/tangência ou tolerância não satisfeita' : ''}` }
}

/** Circle through endpoints and midpoint; both endpoint tangents must agree within 5°.
 * Error is max sampled distance to the finite arc + speedBound/(2*N), a conservative
 * bound between samples because distance to a set is 1-Lipschitz. Acceptance limit:
 * max(0.05 screen units, 2% of radius). This bounds source -> output distance,
 * not parameter-by-parameter equality. Not an exact fit.
 */
export function cubicGeometry(start: Point, v: number[], forcePolyline: boolean): Geometry {
  const p: Point[] = [start, [v[0], v[1]], [v[2], v[3]], [v[4], v[5]]]
  if (!forcePolyline) {
    const b = sub(cubicPoints(p, 0.5), start), c = sub(p[3], start)
    const det = 2 * cross(b, c)
    if (Math.abs(det) > 1e-10) {
      const bb = norm(b) ** 2, cc = norm(c) ** 2
      const offset: Point = [(bb * c[1] - cc * b[1]) / det, (b[0] * cc - c[0] * bb) / det]
      const center: Point = [start[0] + offset[0], start[1] + offset[1]]
      const radius = norm(offset), sign = Math.sign(cross(sub(start, center), sub(p[1], start)))
      const theta = Math.atan2(start[1] - center[1], start[0] - center[0])
      const endTheta = Math.atan2(p[3][1] - center[1], p[3][0] - center[0])
      const angle = sign * wrap(sign * (endTheta - theta))
      const heading = theta + sign * Math.PI / 2
      const tangent = (h: number): Point => [Math.cos(h), Math.sin(h)]
      const goodTangents = norm(sub(p[1], start)) > 0 && norm(sub(p[3], p[2])) > 0 &&
        Math.abs(angleBetween(tangent(heading), sub(p[1], start))) <= Math.PI / 36 &&
        Math.abs(angleBetween(tangent(heading + angle), sub(p[3], p[2]))) <= Math.PI / 36
      if (sign && goodTangents && Number.isFinite(radius)) {
        let sampled = 0
        const samples = 512
        for (let i = 0; i <= samples; i++) {
          const point = cubicPoints(p, i / samples), radial = sub(point, center)
          const progress = wrap(sign * (Math.atan2(radial[1], radial[0]) - theta))
          const distance = progress <= Math.abs(angle) ? Math.abs(norm(radial) - radius)
            : Math.min(norm(sub(point, start)), norm(sub(point, p[3])))
          sampled = Math.max(sampled, distance)
        }
        const speedBound = 3 * Math.max(norm(sub(p[1], p[0])), norm(sub(p[2], p[1])), norm(sub(p[3], p[2])))
        const error = sampled + speedBound / (2 * samples)
        if (error <= Math.max(TOLERANCE, radius * 0.02)) {
          return { arc: { radius, angle, heading }, error, reason: 'C arco ajustado' }
        }
      }
    }
  }
  if (forcePolyline) return flattenCubic(p)
  return arcChain(t => cubicPoints(p, t), t => {
    const u = 1 - t
    return [0, 1].map(i => 3 * (u * u * (p[1][i] - p[0][i]) + 2 * u * t * (p[2][i] - p[1][i]) + t * t * (p[3][i] - p[2][i]))) as Point
  }, 'C')
}

/** SVG endpoint -> center conversion, including mandatory radius correction.
 * Reference: https://www.w3.org/TR/SVG/implnote.html#ArcConversionEndpointToCenter
 * A circle is exact; a true ellipse uses a short arc chain unless forcePolyline.
 */
export function svgArcGeometry(start: Point, v: number[], forcePolyline: boolean): Geometry {
  let [rx, ry] = v.map(Math.abs)
  const [rotation, large, sweep, x, y] = v.slice(2), end: Point = [x, y]
  if (![0, 1].includes(large) || ![0, 1].includes(sweep)) throw new Error('flags A inválidos')
  if (norm(sub(start, end)) === 0) throw new Error('A sem extensão')
  if (rx === 0 || ry === 0) return { points: [start, end], error: 0, reason: 'A degenerado em reta' }
  const phi = rotation * Math.PI / 180, co = Math.cos(phi), si = Math.sin(phi)
  const d = sub(start, end), xp = (co * d[0] + si * d[1]) / 2, yp = (-si * d[0] + co * d[1]) / 2
  const lambda = (xp / rx) ** 2 + (yp / ry) ** 2
  if (lambda > 1) { const correction = Math.sqrt(lambda); rx *= correction; ry *= correction }
  const denominator = rx ** 2 * yp ** 2 + ry ** 2 * xp ** 2
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx ** 2 * ry ** 2 - denominator) / denominator))
  const cxp = factor * rx * yp / ry, cyp = -factor * ry * xp / rx
  const center: Point = [co * cxp - si * cyp + (start[0] + x) / 2, si * cxp + co * cyp + (start[1] + y) / 2]
  const u: Point = [(xp - cxp) / rx, (yp - cyp) / ry], w: Point = [(-xp - cxp) / rx, (-yp - cyp) / ry]
  const theta = Math.atan2(u[1], u[0])
  let angle = angleBetween(u, w)
  if (!sweep && angle > 0) angle -= TAU
  if (sweep && angle < 0) angle += TAU
  if (![rx, ry, ...center, angle].every(Number.isFinite)) throw new Error('A fora do intervalo numérico')
  if (!forcePolyline && rx === ry) {
    return { arc: { radius: rx, angle, heading: theta + phi + Math.sign(angle) * Math.PI / 2 }, error: 0, reason: 'A circular exato' }
  }
  if (!forcePolyline) return arcChain(t => {
    if (t === 0) return start
    if (t === 1) return end
    const h = theta + angle * t, a = rx * Math.cos(h), b = ry * Math.sin(h)
    return [center[0] + co * a - si * b, center[1] + si * a + co * b]
  }, t => {
    const h = theta + angle * t, a = -rx * Math.sin(h) * angle, b = ry * Math.cos(h) * angle
    return [co * a - si * b, si * a + co * b]
  }, 'A elíptico')
  // Linear interpolation error <= max|P''| * dt²/8 for the ellipse parameter.
  const count = Math.max(1, Math.ceil(Math.abs(angle) * Math.sqrt(Math.max(rx, ry) / (8 * TOLERANCE))))
  if (count > 4096) throw new Error('limite de subdivisão excedido')
  const points: Point[] = [start]
  for (let i = 1; i < count; i++) {
    const t = theta + angle * i / count, a = rx * Math.cos(t), b = ry * Math.sin(t)
    points.push([center[0] + co * a - si * b, center[1] + si * a + co * b])
  }
  points.push(end)
  return { points, error: Math.max(rx, ry) * (angle / count) ** 2 / 8, reason: 'A polilinha' }
}
