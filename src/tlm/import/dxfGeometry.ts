export type V3 = [number, number, number]
export type Pair = [number, string]
export type Matrix = number[] // row-major affine 3x4, double precision
export const identity = (): Matrix => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]
export const cross = (a: V3, b: V3): V3 => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
export function normalize(v: V3): V3 {
  const length = Math.hypot(...v)
  if (!length || !Number.isFinite(length)) throw new Error('Vetor DXF inválido')
  return v.map(n => n / length) as V3
}
export const value = (pairs: Pair[], code: number, fallback = '') => pairs.find(p => p[0] === code)?.[1] ?? fallback
export function number(pairs: Pair[], code: number, fallback = 0): number {
  const text = value(pairs, code)
  const n = text === '' ? fallback : Number(text)
  if (!Number.isFinite(n)) throw new Error(`Código DXF ${code} não finito`)
  return n
}
export const point = (p: Pair[], code = 10): V3 => [number(p, code), number(p, code + 10), number(p, code + 20)]
export const normal = (p: Pair[]): V3 => [number(p, 210), number(p, 220), number(p, 230, 1)]
export function ocs(n: V3): Matrix {
  const z = normalize(n)
  const x = normalize(cross(Math.abs(z[0]) < 1/64 && Math.abs(z[1]) < 1/64 ? [0,1,0] : [0,0,1], z))
  const y = cross(z, x)
  return [x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0]
}
export function transform(m: Matrix, p: V3): V3 {
  return [m[0]*p[0]+m[1]*p[1]+m[2]*p[2]+m[3],m[4]*p[0]+m[5]*p[1]+m[6]*p[2]+m[7],m[8]*p[0]+m[9]*p[1]+m[10]*p[2]+m[11]]
}
export function multiply(a: Matrix, b: Matrix): Matrix {
  const m = new Array<number>(12)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) m[r*4+c] = a[r*4]*b[c]+a[r*4+1]*b[4+c]+a[r*4+2]*b[8+c]
    m[r*4+3] = a[r*4]*b[3]+a[r*4+1]*b[7]+a[r*4+2]*b[11]+a[r*4+3]
  }
  return m
}
export function repeatedPoints(pairs: Pair[], xCode: number): V3[] {
  const result: V3[] = []
  for (const [code, text] of pairs) {
    const last = result[result.length - 1]
    if (code === xCode) result.push([Number(text),0,0])
    else if (last && code === xCode+10) last[1] = Number(text)
    else if (last && code === xCode+20) last[2] = Number(text)
  }
  if (result.some(p => !p.every(Number.isFinite))) throw new Error('Pontos DXF inválidos')
  return result
}

// Display tessellation: at most 5° for conics, 12 samples per nonempty knot span
// for NURBS. This is a preview, not an engineering tolerance or a solid model.
export function conic(center: V3, a: V3, b: V3, start: number, angle: number): V3[] {
  const count = Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 36)))
  if (count > 4096) throw new Error('Arco DXF excessivo')
  return Array.from({length: count+1}, (_, i) => {
    const t = start + angle*i/count
    return center.map((n,j) => n+a[j]*Math.cos(t)+b[j]*Math.sin(t)) as V3
  })
}
export function spline(pairs: Pair[]): V3[] {
  const control = repeatedPoints(pairs, 10), degree = number(pairs, 71)
  const knots = pairs.filter(p => p[0] === 40).map(p => Number(p[1]))
  const weights = pairs.filter(p => p[0] === 41).map(p => Number(p[1]))
  if (!Number.isInteger(degree) || degree < 1 || degree > 16 || control.length <= degree ||
    knots.length !== control.length+degree+1 || !knots.every(Number.isFinite) ||
    knots.some((k,i) => i > 0 && k < knots[i-1]) ||
    (weights.length && (weights.length !== control.length || !weights.every(w => Number.isFinite(w) && w > 0)))) {
    throw new Error('SPLINE sem controles/nós/pesos suportados')
  }
  const evaluate = (span: number, t: number): V3 => {
    const d = Array.from({length:degree+1}, (_,j) => {
      const k = span-degree+j, w = weights[k] ?? 1
      return [...control[k].map(n => n*w), w]
    })
    for (let r=1;r<=degree;r++) for (let j=degree;j>=r;j--) {
      const k=span-degree+j, denominator=knots[k+degree-r+1]-knots[k]
      const a=denominator ? (t-knots[k])/denominator : 0
      for (let c=0;c<4;c++) d[j][c]=(1-a)*d[j-1][c]+a*d[j][c]
    }
    return [d[degree][0]/d[degree][3],d[degree][1]/d[degree][3],d[degree][2]/d[degree][3]]
  }
  const points: V3[] = []
  for (let span=degree;span<control.length;span++) {
    if (knots[span+1] <= knots[span]) continue
    // Duplicate boundary points deliberately preserve full-multiplicity knots;
    // parser emits separate spans so no invented bridge across discontinuities.
    for (let j=0;j<=12;j++) points.push(evaluate(span,knots[span]+(knots[span+1]-knots[span])*j/12))
    if (points.length > 100000) throw new Error('SPLINE excessivo')
  }
  if (!points.length) throw new Error('SPLINE vazio')
  return points
}
