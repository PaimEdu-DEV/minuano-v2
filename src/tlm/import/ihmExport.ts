import type { Equipment, Project } from '../shared/model'

type Json = Record<string, unknown>
type Point = [number, number]
const clone = <T>(value: T): T => structuredClone(value)
const object = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const entries = (j: Json): unknown[] => (Array.isArray(j.motores) ? j.motores : Array.isArray(j.data) ? j.data : [])

/** Only user-editable export fields, excluding IDs, locks, selection and provenance. */
export function ihmSnapshot(e: Equipment): string {
  return JSON.stringify({ type: e.type, position: e.position, yaw: e.yaw, params: e.params, name: e.name,
    tag: e.tag, attributes: e.attributes })
}

function planar(e: Equipment): string {
  return JSON.stringify([e.type, e.position[0], e.position[2], e.yaw,
    e.params.length, e.params.radius, e.params.angle])
}

function endpoint(start: Point, entry: Json): Point {
  const v = entry.values
  if (!Array.isArray(v) || !v.every(n => typeof n === 'number' && Number.isFinite(n))) return start
  if (entry.command === 'H') return [v[0], start[1]]
  if (entry.command === 'V') return [start[0], v[0]]
  return v.length >= 2 ? [v.at(-2)!, v.at(-1)!] : start
}

/** SVG XY = app XZ, heading = -yaw. Native nivel is kept verbatim unless edited.
 * TwinCAT's planar schema has no physical base/height/rise/scale: generated or
 * geometrically edited entries carry optional teknike3d metadata for lossless
 * reimport. Their actual SVG commands remain usable without that metadata.
 * Unchanged source entries (including disabled entries/sensors/config) are copied
 * verbatim, preserving insertion order and unknown fields. Export never mutates.
 */
export function exportIhmJson(project: Project): Json {
  const documents = Object.entries(project.ihmDocuments ?? {})
  const root: Json = documents.length ? clone(documents[0][1].json) : {
    viewConfig: { zoomScale: 1, panX: 0, panY: 0 }, motores: [], sensores: []
  }
  const key = Array.isArray(root.motores) ? 'motores' : 'data'
  const output: unknown[] = [], consumed = new Set<string>()
  const all = Object.values(project.equipment)
  let nextIndex = 0, nextMotor = 1
  const reserve = (raw: unknown): void => {
    if (Array.isArray(raw)) { raw.forEach(reserve); return }
    if (!object(raw)) return
    if (typeof raw.index === 'number' && Number.isSafeInteger(raw.index)) nextIndex = Math.max(nextIndex, raw.index + 1)
    if (typeof raw.indexMotor === 'number' && Number.isSafeInteger(raw.indexMotor)) nextMotor = Math.max(nextMotor, raw.indexMotor + 1)
    Object.values(raw).forEach(reserve)
  }
  for (const [, doc] of documents) reserve(doc.json)
  let pen: Point | undefined
  const move = (p: Point) => {
    if (!pen || Math.hypot(p[0] - pen[0], p[1] - pen[1]) > 1e-9) {
      output.push({ index: nextIndex++, command: 'M', values: p }); pen = p
    }
  }
  const emit = (e: Equipment, scale: number, raw?: Json, original?: Equipment) => {
    if (object(raw?.teknike3d) && typeof raw.teknike3d.metersPerUnit === 'number' && raw.teknike3d.metersPerUnit > 0) {
      scale = raw.teknike3d.metersPerUnit
    }
    if (![...e.position, e.yaw, ...Object.values(e.params)].every(Number.isFinite) || !(scale > 0) ||
      !(e.params.width > 0) || !(e.params.height > 0) || (e.type === 'curve'
        ? !(e.params.radius > 0) || !e.params.angle || e.params.width >= 2 * e.params.radius
        : !(e.params.length > 0))) throw new Error(`Geometria IHM inválida: ${e.tag || e.name}`)
    const co = Math.cos(e.yaw), si = Math.sin(e.yaw), p = e.params
    const world = (x: number, z: number): Point => [(e.position[0] + co * x + si * z) / scale,
      (e.position[2] - si * x + co * z) / scale]
    const start = e.type === 'curve' ? world(0, 0) : world(-p.length / 2, 0)
    const angle = p.angle, end = e.type === 'curve'
      ? world(p.radius * Math.sin(Math.abs(angle)), Math.sign(angle) * p.radius * (1 - Math.cos(angle)))
      : world(p.length / 2, 0)
    const unchangedGeometry = original && planar(e) === planar(original)
    move(start)
    const entry: Json = raw ? clone(raw) : { index: nextIndex++, command: 'L', values: [], indexMotor: nextMotor++,
      desabilitada: false, tipo: 'esteira', largura: p.width / scale, nivel: 0,
      text: { x: start[0], y: start[1], dx: 1, dy: -3, textAnchor: 'start', rotation: 0, content: e.tag ?? '' } }
    if (!unchangedGeometry) {
      if (e.type === 'curve') {
        // SVG cannot encode a closed/full (>=360°) arc in one A.
        const count = Math.max(1, Math.ceil(Math.abs(angle) / (2 * Math.PI - 1e-8)))
        for (let i = 1; i <= count; i++) {
          const a = Math.abs(angle) * i / count
          const q = world(p.radius * Math.sin(a), Math.sign(angle) * p.radius * (1 - Math.cos(a)))
          const part: Json = { ...entry, ...(i > 1 ? { index: nextIndex++ } : {}), command: 'A',
            values: [p.radius / scale, p.radius / scale, 0, Math.abs(angle) / count > Math.PI ? 1 : 0, angle > 0 ? 1 : 0, ...q] }
          decorate(part, e, scale, original, start, i === 1 ? 0 : (i - 1) / count, i / count)
          if (count > 1 && object(part.teknike3d)) part.teknike3d.arcGroup = { id: e.id, part: i - 1, count }
          output.push(part)
        }
        pen = end; return
      }
      entry.command = raw?.command === 'H' && Math.abs(end[1] - start[1]) < 1e-9 ? 'H'
        : raw?.command === 'V' && Math.abs(end[0] - start[0]) < 1e-9 ? 'V' : 'L'
      entry.values = entry.command === 'H' ? [end[0]] : entry.command === 'V' ? [end[1]] : end
    }
    decorate(entry, e, scale, original, start)
    output.push(entry); pen = end
  }
  for (const [documentId, doc] of documents) {
    const outputStart = output.length
    let sourcePen: Point = [0, 0]
    const imported = new Set(doc.importedIndices)
    for (const [index, value] of entries(doc.json).entries()) {
      if (!object(value)) { output.push(clone(value)); continue }
      const start = sourcePen
      sourcePen = endpoint(start, value)
      const seen = new Set<number>()
      const pieces = all.filter(e => e.ihm?.documentId === documentId && (e.ihm.index === index || e.ihm.indices?.includes(index)))
        .sort((a, b) => a.ihm!.piece - b.ihm!.piece).filter(e => {
          if (seen.has(e.ihm!.piece)) return false // app duplicate: export as a fresh motor at the end
          seen.add(e.ihm!.piece); return true
        })
      pieces.forEach(e => consumed.add(e.id))
      if (imported.has(index) && !pieces.length) continue // explicitly deleted equipment
      if (!imported.has(index) || (pieces.length === pieces[0]?.ihm?.count && pieces.every(e => ihmSnapshot(e) === e.ihm!.snapshot))) {
        if (value.command !== 'M') move(start)
        const copy = clone(value)
        if (pieces.length && doc.metersPerUnit !== documents[0][1].metersPerUnit) {
          copy.teknike3d = { ...(object(copy.teknike3d) ? copy.teknike3d : {}), metersPerUnit: doc.metersPerUnit }
        }
        output.push(copy); pen = sourcePen
      } else for (const e of pieces) {
        if (e.ihm!.index !== index) continue // another SVG arc of the same full-circle equipment
        let original: Equipment | undefined
        try { original = JSON.parse(e.ihm!.snapshot) as Equipment } catch { /* old/invalid provenance: generate geometry */ }
        const raw = e.ihm!.piece ? { ...value, index: nextIndex++ } : value
        emit(e, doc.metersPerUnit, raw, pieces.length === 1 && !e.ihm!.indices ? original : undefined)
      }
    }
    if (documentId !== documents[0][0]) {
      // A second source can use the same native numbers; remap consistently,
      // including sensor references, while keeping the first document untouched.
      const motors = new Map<number, number>()
      const remap = (v: unknown): void => {
        if (Array.isArray(v)) { v.forEach(remap); return }
        if (!object(v)) return
        if (typeof v.index === 'number') v.index = nextIndex++
        if (typeof v.indexMotor === 'number') {
          const old = v.indexMotor
          if (!motors.has(old)) motors.set(old, nextMotor++)
          v.indexMotor = motors.get(old)!
        }
        Object.values(v).forEach(remap)
      }
      output.slice(outputStart).forEach(remap)
      for (const [k, value] of Object.entries(doc.json)) {
        if (k === 'motores' || k === 'data') continue
        const copy = clone(value); remap(copy)
        if (Array.isArray(root[k]) && Array.isArray(copy)) (root[k] as unknown[]).push(...copy)
        else if (!(k in root)) root[k] = copy
      }
    }
  }
  const scale = documents[0]?.[1].metersPerUnit ?? 0.1
  for (const e of all) if (!consumed.has(e.id) && e.type !== 'model' && e.type !== 'machine' && e.type !== 'vehicle') emit(e, scale) // modelo 3D importado não é esteira da IHM
  root[key] = output
  return root
}

function decorate(entry: Json, e: Equipment, scale: number, original: Equipment | undefined, start: Point, t0 = 0, t1 = 1) {
  const attrs = e.attributes ?? {}, prev = original?.attributes ?? {}
  const changed = (key: string) => !original || attrs[key] !== prev[key]
  if (!original || e.params.width !== original.params.width) entry.largura = e.params.width / scale
  if (changed('IHM_NIVEL')) entry.nivel = Number.isFinite(Number(attrs.IHM_NIVEL)) ? Number(attrs.IHM_NIVEL) : 0
  if (changed('IHM_TIPO') || changed('TKF5_TIPO') || changed('TKF_TIPO')) {
    const belt = attrs.TKF5_TIPO ?? attrs.TKF_TIPO
    entry.tipo = belt ? belt === 'NOR' ? 'noria' : 'esteira' : attrs.IHM_TIPO === 'noria' ? 'noria' : 'esteira'
    entry.IHM_TIPO = entry.tipo
  }
  for (const key of ['TKF5_TIPO', 'TKF_TIPO', 'TKF_SENT']) if (attrs[key] !== undefined && changed(key)) entry[key] = attrs[key]
  if (!original && entry.TKF5_TIPO === undefined) entry.TKF5_TIPO = attrs.TKF_TIPO ?? 'EMB'
  if (changed('FLUXO')) entry.sentidoReverso = attrs.FLUXO === 'INVERSO'
  if (!original || e.tag !== original.tag) entry.text = { ...(object(entry.text) ? entry.text : {}), content: e.tag ?? '' }
  if (!original || JSON.stringify([e.type, e.position, e.yaw, e.params, e.name]) !==
    JSON.stringify([original.type, original.position, original.yaw, original.params, original.name])) {
    entry.teknike3d = { ...(object(entry.teknike3d) ? entry.teknike3d : {}),
      metersPerUnit: scale, positionY: e.position[1] + (e.params.rise ?? 0) * t0,
      height: e.params.height, rise: (e.params.rise ?? 0) * (t1 - t0), type: e.type, name: e.name,
      attributes: clone(e.attributes ?? {}) }
    if (object(entry.text)) {
      if (!original) {
        entry.text.x = start[0]; entry.text.y = start[1]; entry.text.rotation = -e.yaw * 180 / Math.PI
      } else {
        const delta = e.yaw - original.yaw, co = Math.cos(delta), si = Math.sin(delta)
        if (typeof entry.text.x === 'number' && typeof entry.text.y === 'number') {
          const x = entry.text.x - original.position[0] / scale, y = entry.text.y - original.position[2] / scale
          entry.text.x = e.position[0] / scale + co * x + si * y
          entry.text.y = e.position[2] / scale - si * x + co * y
        }
        if (typeof entry.text.rotation === 'number') entry.text.rotation -= delta * 180 / Math.PI
      }
    }
  }
}
