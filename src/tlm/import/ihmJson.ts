import type { Equipment, Group, IhmDocument } from '../shared/model'
import { ihmSnapshot } from './ihmExport'
import { cubicGeometry, svgArcGeometry, type Geometry } from './ihmGeometry'

export interface IhmImportResult {
  document?: { id: string; value: IhmDocument }
  equipment: Equipment[]
  groups?: Group[]
  warnings: string[]
  /** Counts source drawing entries, not unique indexMotor values. M only moves the pen. */
  stats: { motores: number; porTipo: Record<string, number>; ignorados: number }
  /** Source C/A entries; fitted includes arc chains. Chain errorMax is sampled
   * distance in meters, not a guaranteed bound (single arcs keep their old metric). */
  curves: { exact: number; fitted: number; polylines: number; omitted: number; errorMax: number }
}

type Point = [number, number]
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** beltType: visual das peças tipo 'esteira' (padrão EMB = correia emborrachada); norias viram NOR (transportador aéreo, trilho a 3 m). */
export interface IhmImportOptions { metersPerUnit: number; useNivelAsElevation?: boolean; beltType?: string }

/** Trechos do layout: versões da IHM usam "motores" (atual) ou "data" (formato antigo, com containerDimensions). */
function ihmSegments(json: unknown): unknown[] | null {
  if (!record(json)) return null
  if (Array.isArray(json.motores)) return json.motores
  if (Array.isArray(json.data)) return json.data
  return null
}

/** Display-scale suggestion, not a measured physical calibration. Only finite,
 * positive numeric widths of tipo=esteira contribute; noria widths do not.
 * parseIhmLayout still uses the scale explicitly supplied by its caller.
 */
export function suggestMetersPerUnit(json: unknown): number {
  const segments = ihmSegments(json)
  if (!segments) return 0.1
  const widths = segments.filter((entry): entry is Record<string, unknown> =>
    record(entry) && entry.tipo === 'esteira' && finite(entry.largura) && entry.largura > 0)
    .map(entry => entry.largura as number).sort((a, b) => a - b)
  if (!widths.length) return 0.1
  const middle = Math.floor(widths.length / 2)
  const median = widths.length % 2 ? widths[middle] : widths[middle - 1] / 2 + widths[middle] / 2
  const scale = Math.round((0.5 / median) * 1000) / 1000
  return finite(scale) && scale > 0 ? scale : 0.1
}

/**
 * No IO, mutation of input, or inferred scale. UUIDs are the only nondeterministic output.
 * SVG screen (x,y) maps to world (X,Z), preserving screen Y toward positive Z.
 * Conveyor length lies on local X; yaw = -atan2(dZ,dX), matching Three.js rotation Y.
 * Width is a screen stroke width, so it uses metersPerUnit.
 * Default base Y=0: nivel is preserved as IHM_NIVEL, not inferred as physical height.
 * useNivelAsElevation=true opts into the legacy signed nivel-in-meters assumption
 * (NOT multiplied by screen scale). params.height remains 0.8m.
 * Curve convention (radius r > 0, signed angle a): position = START, local entry
 * tangent = +X (incoming material approaches from -X); yaw = -entry heading.
 * Local center = (0, sign(a)*r) in X/Z. At progress t in [0,abs(a)]:
 * local X=r*sin(t), Z=sign(a)*r*(1-cos(t)); exit yaw=yaw-a.
 * World X=posX+cos(yaw)*X+sin(yaw)*Z, Z=posZ-sin(yaw)*X+cos(yaw)*Z.
 * Noria follows exactly the same planar conveyor/curve geometry as esteira, named
 * "Nória ..." and preserved as IHM_TIPO=noria. No vertical geometry is inferred.
 * All pieces are source=ihm; TKF5_TIPO = opts.beltType ?? EMB for esteira, NOR (overhead, height 3 m) for noria; original width in IHM_LARGURA.
 * Disabled entries are omitted; their endpoints still advance the pen.
 */
export function parseIhmLayout(json: unknown, opts: IhmImportOptions): IhmImportResult {
  if (!opts || !finite(opts.metersPerUnit) || opts.metersPerUnit <= 0) {
    throw new Error('metersPerUnit deve ser finito e maior que zero; informe a escala explicitamente.')
  }
  const segments = ihmSegments(json)
  if (!segments) throw new Error('Layout IHM inválido: esperado um array "motores" (ou "data").')
  const scale = opts.metersPerUnit
  const useNivelAsElevation = opts.useNivelAsElevation === true
  const result: IhmImportResult = {
    document: { id: crypto.randomUUID(), value: { json: structuredClone(json) as Record<string, unknown>, metersPerUnit: scale, importedIndices: [] } },
    equipment: [], warnings: [
      useNivelAsElevation
        ? 'nivel usado como cota da base em metros por opção; unidade física não declarada na IHM. Confirme as cotas.'
        : 'Peças apoiadas no chão (Y=0); nivel original preservado em IHM_NIVEL, sem inferir cota física.',
      'params.height = 0.8 m é uma altura padrão provisória, não medida no JSON.',
      'Coordenadas de tela X/Y mapeadas para X/Z; largura escalada por metersPerUnit. viewConfig não define escala física.',
      'Somente motores são importados; sensores, textos soltos, emergências e demais elementos da IHM não são representados.',
      'Conexões e animação não são convertidas; sentidoReverso vira FLUXO=INVERSO sem alterar o yaw geométrico.'
    ],
    stats: { motores: 0, porTipo: Object.create(null) as Record<string, number>, ignorados: 0 },
    curves: { exact: 0, fitted: 0, polylines: 0, omitted: 0, errorMax: 0 }
  }
  let pen: Point | undefined
  let previousElevation: number | undefined
  const arcGroups = new Map<string, Equipment>()
  for (const [index, entry] of segments.entries()) {
    const label = `motores[${index}]`
    const isMove = record(entry) && entry.command === 'M'
    const type = record(entry) && typeof entry.tipo === 'string' ? entry.tipo : 'semTipo'
    if (!isMove) {
      result.stats.motores++
      result.stats.porTipo[type] = (result.stats.porTipo[type] ?? 0) + 1
    }
    const ignore = (reason: string) => {
      if (!isMove) result.stats.ignorados++
      if (record(entry) && (entry.command === 'A' || entry.command === 'C')) result.curves.omitted++
      result.warnings.push(`${label}: ${reason}`)
    }
    if (!record(entry) || typeof entry.command !== 'string' || !Array.isArray(entry.values) || !entry.values.every(finite)) {
      ignore('comando/valores inválidos; posição SVG perdida até o próximo M.')
      pen = undefined
      continue
    }
    const command = entry.command
    const values = entry.values as number[]
    const arity: Record<string, number> = { M: 2, H: 1, V: 1, L: 2, C: 6, A: 7 }
    if (!Object.hasOwn(arity, command) || values.length !== arity[command]) {
      ignore(`comando ${command} não suportado ou quantidade de valores inválida; posição perdida até o próximo M.`)
      pen = undefined
      continue
    }
    if (command === 'M') { pen = [values[0], values[1]]; previousElevation = undefined; continue }
    const start = pen
    let end: Point | undefined
    if (command === 'H') end = start ? [values[0], start[1]] : undefined
    else if (command === 'V') end = start ? [start[0], values[0]] : undefined
    else end = [values[values.length - 2], values[values.length - 1]]
    pen = end
    if (entry.desabilitada === true) { ignore('desabilitada: trecho omitido, ponto final preservado.'); continue }
    if (entry.desabilitada !== undefined && typeof entry.desabilitada !== 'boolean') {
      ignore('desabilitada inválida; trecho omitido.'); continue
    }
    if (!start || !end) { ignore('sem ponto inicial SVG conhecido.'); continue }
    if (type !== 'esteira' && type !== 'noria') { ignore(`tipo ${type} não suportado.`); continue }
    if (!finite(entry.largura) || entry.largura <= 0 || !finite(entry.nivel)) {
      ignore('largura deve ser positiva e nivel deve ser finito.'); continue
    }
    const extra = record(entry.teknike3d) ? entry.teknike3d : {}
    const scale = finite(extra.metersPerUnit) && extra.metersPerUnit > 0 ? extra.metersPerUnit : opts.metersPerUnit
    const width = entry.largura * scale
    if (![...start, ...end].map(n => n * scale).every(finite) || !finite(width) || width <= 0) {
      ignore('dimensões nulas ou fora do intervalo numérico após aplicar escala.'); continue
    }
    const tag = record(entry.text) && typeof entry.text.content === 'string' ? entry.text.content : undefined
    // Optional exporter metadata carries physical dimensions unavailable in SVG.
    const elevation = finite(extra.positionY) ? extra.positionY : useNivelAsElevation ? entry.nivel : 0
    const railH = finite(extra.height) && extra.height > 0 ? extra.height : type === 'noria' ? 3 : 0.8
    if (!tag) result.warnings.push(`${label}: tag text.content ausente ou vazia; nenhum identificador foi inventado.`)
    const base = () => ({
      id: crypto.randomUUID(), name: `${type === 'noria' ? 'Nória ' : ''}${tag || `Trecho IHM ${index + 1}`}`,
      source: 'ihm' as const,
      attributes: { IHM_TIPO: type, IHM_NIVEL: String(entry.nivel), IHM_LARGURA: String(entry.largura), TKF5_TIPO: type === 'noria' ? 'NOR' : opts.beltType ?? 'EMB' },
      ...(tag !== undefined ? { tag } : {}), hidden: false, locked: false, connections: []
    })
    let geometry: Geometry = { points: [start, end], error: 0, reason: '' }
    const curved = command === 'C' || command === 'A'
    if (curved) {
      try {
        geometry = command === 'C' ? cubicGeometry(start, values, false) : svgArcGeometry(start, values, false)
      } catch (error) { ignore(`${command} omitido: ${(error as Error).message}.`); continue }
    }
    const generated: Equipment[] = []
    if (geometry.arc) {
      const { radius, angle, heading } = geometry.arc
      generated.push({ ...base(), type: 'curve', position: [start[0] * scale, elevation, start[1] * scale],
        yaw: -heading, params: { radius: radius * scale, angle, width, height: railH } })
    } else if (geometry.segments) {
      for (const segment of geometry.segments) {
        if (segment.kind === 'arc') {
          generated.push({ ...base(), type: 'curve', position: [segment.start[0] * scale, elevation, segment.start[1] * scale],
            yaw: -segment.heading, params: { radius: segment.radius * scale, angle: segment.angle, width, height: railH } })
        } else {
          const { a, b } = segment, dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz) * scale
          if (!length) continue
          generated.push({ ...base(), type: 'conveyor', position: [(a[0] / 2 + b[0] / 2) * scale, elevation, (a[1] / 2 + b[1] / 2) * scale],
            yaw: -Math.atan2(dz, dx), params: { length, width, height: railH } })
        }
      }
    } else {
      const points = geometry.points!
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], dx = b[0] - a[0], dz = b[1] - a[1]
        const length = Math.hypot(dx, dz) * scale
        if (length === 0) continue
        generated.push({ ...base(), type: 'conveyor',
          position: [(a[0] / 2 + b[0] / 2) * scale, elevation, (a[1] / 2 + b[1] / 2) * scale],
          yaw: -Math.atan2(dz, dx), params: { length, width, height: railH } })
      }
    }
    if (!generated.length || !generated.every(e => [...e.position, e.yaw, ...Object.values(e.params)].every(finite) &&
      (e.type === 'curve' ? e.params.radius > 0 && Math.abs(e.params.angle) > 0 : e.params.length > 0))) {
      ignore('geometria nula ou fora do intervalo numérico.'); continue
    }
    for (const [piece, e] of generated.entries()) {
      if (extra.type === 'elevator' && e.type === 'conveyor') e.type = 'elevator'
      if (finite(extra.rise) && extra.rise !== 0) e.params.rise = extra.rise
      if (typeof extra.name === 'string') e.name = extra.name
      if (record(extra.attributes)) for (const [key, value] of Object.entries(extra.attributes)) {
        if (typeof value === 'string') e.attributes![key] = value
      }
      for (const key of ['TKF5_TIPO', 'TKF_TIPO', 'TKF_SENT']) {
        if (typeof entry[key] === 'string') e.attributes![key] = entry[key]
      }
      if (entry.sentidoReverso === true) e.attributes!.FLUXO = 'INVERSO'
      else if (entry.sentidoReverso === false) delete e.attributes!.FLUXO
      e.ihm = { documentId: result.document!.id, index, piece, count: generated.length, snapshot: ihmSnapshot(e) }
    }
    result.document!.value.importedIndices.push(index)
    const group = record(extra.arcGroup) ? extra.arcGroup : undefined
    const previous = group && typeof group.id === 'string' ? arcGroups.get(group.id) : undefined
    const part = generated[0]
    // A full turn needs multiple SVG A commands. Coalesce only our explicit
    // group marker and matching adjacent circular arcs, never unrelated motors.
    if (group && previous && generated.length === 1 && part.type === 'curve' && previous.type === 'curve' &&
      group.part === previous.ihm!.indices!.length && Math.abs(part.params.radius - previous.params.radius) < 1e-8 &&
      Math.sign(part.params.angle) === Math.sign(previous.params.angle) &&
      Math.abs(Math.atan2(Math.sin(part.yaw - previous.yaw + previous.params.angle),
        Math.cos(part.yaw - previous.yaw + previous.params.angle))) < 1e-8) {
      const r = previous.params.radius, a = previous.params.angle, co = Math.cos(previous.yaw), si = Math.sin(previous.yaw)
      const x = r * Math.sin(Math.abs(a)), z = Math.sign(a) * r * (1 - Math.cos(a))
      if (Math.hypot(part.position[0] - previous.position[0] - co * x - si * z,
        part.position[2] - previous.position[2] + si * x - co * z) < 1e-6) {
        previous.params.angle += part.params.angle
        if (previous.params.rise || part.params.rise) previous.params.rise = (previous.params.rise ?? 0) + (part.params.rise ?? 0)
        previous.ihm!.indices!.push(index)
        previous.ihm!.snapshot = ihmSnapshot(previous)
      } else result.equipment.push(...generated)
    } else {
      result.equipment.push(...generated)
      if (group && typeof group.id === 'string' && group.part === 0 && generated.length === 1 && part.type === 'curve') {
        part.ihm!.indices = [index]
        arcGroups.set(group.id, part)
      }
    }
    if (previousElevation !== undefined && previousElevation !== elevation) {
      result.warnings.push(`${label}: salto de nivel ${previousElevation} → ${elevation} m; sem rampa no JSON.`)
    }
    previousElevation = elevation
    if (curved) {
      if (geometry.arc) result.curves[command === 'A' ? 'exact' : 'fitted']++
      else if (geometry.segments?.some(s => s.kind === 'arc')) result.curves.fitted++
      else result.curves.polylines++
      result.curves.errorMax = Math.max(result.curves.errorMax, geometry.error * scale)
      if (!geometry.arc || command === 'C') {
        result.warnings.push(`${label}: ${geometry.reason}; ${geometry.segments ? 'desvio máx amostrado' : 'erro máx ≤'} ${(geometry.error * scale).toPrecision(6)} m.`)
      }
    }
  }
  return result
}
