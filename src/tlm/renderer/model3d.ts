// Modelos 3D importados (STEP, IGES, OBJ, STL, GLB, FBX…): conversão toda dentro do app.
// Cada arquivo vira um GLB normalizado (metros, Y para cima, centro no chão), guardado no projeto
// como recurso `model`. O equipamento `model` só aponta para ele (attributes.MODEL) e escala pelas medidas.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { Equipment, Project } from '../shared/model'

export const MODEL_EXTENSIONS = ['.step', '.stp', '.iges', '.igs', '.brep', '.brp', '.glb', '.gltf', '.obj', '.stl', '.ply', '.fbx', '.3mf', '.dae', '.amf', '.wrl', '.vrml', '.usdz']
export type ModelUnit = 'mm' | 'cm' | 'm' | 'in'
export const UNIT_SCALE: Record<ModelUnit, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254 }

export const ext = (name: string) => (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase()
export const cadFormat = (e: string): 'step' | 'iges' | 'brep' | null => e === 'step' || e === 'stp' ? 'step' : e === 'iges' || e === 'igs' ? 'iges' : e === 'brep' || e === 'brp' ? 'brep' : null

/** Formato lido do arquivo: CAD (STEP/IGES) já sai em metros; glTF é sempre metro; o resto é sem unidade. */
export function unitKnown(fileName: string): boolean { const e = ext(fileName); return !!cadFormat(e) || e === 'glb' || e === 'gltf' || e === 'usdz' }
/** CAD e STL costumam vir com Z para cima; glTF/OBJ/FBX/DAE já vêm em Y. */
export function defaultZUp(fileName: string): boolean { return ['step', 'stp', 'iges', 'igs', 'brep', 'brp', 'stl', '3mf', 'ply', 'amf'].includes(ext(fileName)) }
/** Sem unidade no arquivo: peça maior que 50 "unidades" quase sempre está em milímetros. */
export function guessUnit(fileName: string, rawSize: THREE.Vector3): ModelUnit {
  if (unitKnown(fileName)) return 'm'
  const max = Math.max(rawSize.x, rawSize.y, rawSize.z)
  return max > 50 ? 'mm' : 'm'
}

export function meshOf(geo: THREE.BufferGeometry): THREE.Mesh {
  const colors = !!geo.getAttribute('color')
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: colors ? 0xffffff : 0xb8bcc2, vertexColors: colors, metalness: 0.2, roughness: 0.6 }))
}

export function rawSize(o: THREE.Object3D, zUp: boolean): THREE.Vector3 {
  o.updateMatrixWorld(true)
  const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3())
  return zUp ? new THREE.Vector3(s.x, s.z, s.y) : s
}

/**
 * Normaliza para metros e Y para cima, centro (X/Z) na origem e base no chão, e junta as malhas por material:
 * uma montagem STEP com milhares de peças vira poucas malhas (poucas chamadas de desenho).
 */
export function normalizeModel(o: THREE.Object3D, unit: ModelUnit, zUp: boolean): { object: THREE.Group; warnings: string[] } {
  const warnings: string[] = [], s = UNIT_SCALE[unit]
  const fix = new THREE.Matrix4().makeScale(s, s, s)
  if (zUp) fix.premultiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
  o.updateMatrixWorld(true)
  type Bucket = { mat: THREE.MeshStandardMaterial; geos: THREE.BufferGeometry[] }
  const buckets = new Map<string, Bucket>()
  let skipped = 0
  o.traverse(c => {
    const m = c as THREE.Mesh
    if (!m.isMesh) { if ((c as THREE.Line).isLine || (c as THREE.Points).isPoints) skipped++; return }
    if (!c.visible) return
    const srcMats = Array.isArray(m.material) ? m.material : [m.material]
    const world = fix.clone().multiply(m.matrixWorld)
    const flip = world.determinant() < 0
    const groups = Array.isArray(m.material) && m.geometry.groups.length ? m.geometry.groups : [{ start: 0, count: Infinity, materialIndex: 0 }]
    for (const gr of groups) {
      const src = srcMats[gr.materialIndex ?? 0] ?? srcMats[0]
      const std = toStandard(src)
      const hasMap = !!std.map, hasColor = std.vertexColors && !!m.geometry.getAttribute('color')
      let geo = pickTriangles(m.geometry, gr.start, gr.count)
      const keep = ['position', 'normal', ...(hasMap ? ['uv'] : []), ...(hasColor ? ['color'] : [])]
      for (const name of Object.keys(geo.attributes)) if (!keep.includes(name)) geo.deleteAttribute(name)
      geo.morphAttributes = {}
      geo.applyMatrix4(world)
      if (flip) flipWinding(geo)
      if (!geo.getAttribute('normal')) geo.computeVertexNormals()
      if (hasMap && !geo.getAttribute('uv')) { std.map = null; std.needsUpdate = true }
      if (hasColor && geo.getAttribute('color').itemSize !== 3) geo.deleteAttribute('color')
      const key = `${std.color.getHexString()}|${std.map?.uuid ?? ''}|${std.vertexColors && !!geo.getAttribute('color')}|${std.opacity}|${std.metalness}|${std.roughness}`
      let b = buckets.get(key); if (!b) buckets.set(key, b = { mat: std, geos: [] })
      b.geos.push(geo)
    }
  })
  if (skipped) warnings.push(`${skipped} linhas/pontos do arquivo ignorados (só superfícies viram 3D).`)
  const out = new THREE.Group()
  for (const b of buckets.values()) {
    // mergeGeometries exige os mesmos atributos e índice em todas.
    const names = Object.keys(b.geos[0].attributes)
    const same = b.geos.filter(g => names.every(n => g.getAttribute(n)) && Object.keys(g.attributes).length === names.length)
    for (const g of same) if (!g.index) g.setIndex([...Array(g.getAttribute('position').count).keys()])
    for (let i = 0; i < same.length; i += 2000) {
      const merged = mergeGeometries(same.slice(i, i + 2000), false)
      if (merged) out.add(new THREE.Mesh(merged, b.mat))
    }
    if (same.length < b.geos.length) for (const g of b.geos) if (!same.includes(g)) out.add(new THREE.Mesh(g, b.mat))
  }
  if (!out.children.length) throw new Error('O arquivo não tem nenhuma superfície 3D para mostrar.')
  const box = new THREE.Box3().setFromObject(out), c = box.getCenter(new THREE.Vector3())
  for (const ch of out.children) (ch as THREE.Mesh).geometry.translate(-c.x, -box.min.y, -c.z)
  for (const ch of out.children) (ch as THREE.Mesh).geometry.computeBoundingBox()
  out.userData.size = box.getSize(new THREE.Vector3()).toArray()
  return { object: out, warnings }
}

function pickTriangles(geo: THREE.BufferGeometry, start: number, count: number): THREE.BufferGeometry {
  const total = geo.index ? geo.index.count : geo.getAttribute('position').count
  if (start === 0 && count >= total) return geo.clone()
  const g = geo.clone(), end = Math.min(total, start + count)
  if (g.index) g.setIndex(Array.from(g.index.array.slice(start, end)))
  else g.setIndex([...Array(end - start).keys()].map(i => i + start))
  g.clearGroups()
  return g
}

function flipWinding(geo: THREE.BufferGeometry) {
  if (!geo.index) geo.setIndex([...Array(geo.getAttribute('position').count).keys()])
  const idx = geo.index!.array
  for (let i = 0; i + 2 < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t }
  geo.index!.needsUpdate = true
}

function toStandard(src: THREE.Material): THREE.MeshStandardMaterial {
  const m = src as THREE.MeshStandardMaterial & { shininess?: number }
  if (m.isMeshStandardMaterial) { const c = m.clone(); c.side = THREE.DoubleSide; return c }
  const std = new THREE.MeshStandardMaterial({
    color: m.color ? m.color.clone() : new THREE.Color(0xb8bcc2), map: m.map ?? null,
    vertexColors: m.vertexColors, transparent: m.transparent, opacity: m.opacity ?? 1, side: THREE.DoubleSide,
    metalness: 0.2, roughness: m.shininess !== undefined ? Math.max(0.25, 1 - Math.min(m.shininess, 100) / 120) : 0.6
  })
  std.name = src.name
  return std
}

export async function toGlb(object: THREE.Object3D): Promise<Uint8Array> {
  return new Uint8Array(await new GLTFExporter().parseAsync(object, { binary: true }) as ArrayBuffer)
}

export function bytesToDataUrl(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error)
    r.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }))
  })
}

// ---- Registro dos modelos carregados (id do recurso → malha normalizada) ----
const templates = new Map<string, THREE.Group>()
const pending = new Map<string, Promise<void>>()

export function registerModel(id: string, object: THREE.Group) {
  object.traverse(c => { c.userData.shared = true }) // a cena não descarta geometria do molde
  object.userData.size ??= new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3()).toArray()
  templates.set(id, object)
}
export const hasModel = (id: string | undefined) => !!id && templates.has(id)

/** Carrega os GLBs guardados no projeto. Resolve quando todos estão prontos (falhas viram aviso). */
export async function loadProjectModels(project: Project): Promise<string[]> {
  const errors: string[] = []
  await Promise.all(project.resources.filter(r => r.kind === 'model' && r.data && !templates.has(r.id)).map(r => {
    let p = pending.get(r.id)
    if (!p) {
      p = (async () => {
        const buf = await (await fetch(r.data!)).arrayBuffer()
        const gltf = await new GLTFLoader().parseAsync(buf, '')
        const g = new THREE.Group(); g.add(...gltf.scene.children)
        registerModel(r.id, g)
      })().finally(() => pending.delete(r.id))
      pending.set(r.id, p)
    }
    return p.catch(e => { errors.push(`${r.relativePath}: ${(e as Error).message}`) })
  }))
  return errors
}

/** Equipamento `model`: cópia do molde (geometria compartilhada) esticada até length × height × width. */
export function buildModel(e: Equipment): THREE.Group {
  const g = new THREE.Group()
  g.name = `equipment:${e.id}`
  const t = templates.get(e.attributes?.MODEL ?? '')
  const L = e.params.length, H = e.params.height, W = e.params.width
  if (!t) {
    // Ainda carregando (ou recurso perdido): caixa translúcida com as medidas.
    const box = new THREE.Mesh(new THREE.BoxGeometry(L, H, W), new THREE.MeshStandardMaterial({ color: 0xf29a2e, transparent: true, opacity: 0.35 }))
    box.position.y = H / 2; g.add(box)
  } else {
    const [sx, sy, sz] = t.userData.size as number[]
    const inner = t.clone(true)
    inner.scale.set(sx > 1e-9 ? L / sx : 1, sy > 1e-9 ? H / sy : 1, sz > 1e-9 ? W / sz : 1)
    g.add(inner)
  }
  g.userData.kind = 'model'
  return g
}
