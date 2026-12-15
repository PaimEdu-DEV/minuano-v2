import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'
import { buildIndustrialEquipment } from '../industrial/equipment'
import { buildModel } from './model3d'
import { buildMachine } from '../industrial/teknikeDwg'
import { buildKukaModel, syncKukaChains } from '../industrial/vendor/vehicles/KukaForklift.js'
import { jairoModel } from '../industrial/jairo'
import { cellHalf, feederPlacements, feederWidth, layerSlots, palletTop } from '../shared/palletizing'

type Surface = 'steel' | 'rubber' | 'pvc'
const textures = new Map<Surface, THREE.CanvasTexture | null>()
const materials = new Map<string, THREE.MeshStandardMaterial>()
const geometries = new Map<string, THREE.BufferGeometry>()
const UP = new THREE.Vector3(0, 1, 0)

/** Cache owns shared geometry/material/texture resources for the app lifetime.
 * Scene cleanup MUST NOT dispose them. InstancedMesh instance buffers belong to
 * each returned object and can be released independently with mesh.dispose().
 * No world position/yaw is applied here: scene owns Equipment placement.
 */
function shared<T extends { userData: Record<string, unknown> }>(resource: T): T {
  resource.userData.shared = true
  return resource
}

/** Browser-only canvas, deterministic grain; safe fallback for Node/no 2D context. */
function texture(kind: Surface): THREE.CanvasTexture | null {
  if (textures.has(kind)) return textures.get(kind)!
  if (typeof document === 'undefined') return null // do not cache a missing DOM
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  let ctx: CanvasRenderingContext2D | null = null
  try { ctx = canvas.getContext('2d') } catch { /* material without map */ }
  if (!ctx) { textures.set(kind, null); return null }
  ctx.fillStyle = kind === 'steel' ? '#d6dce0' : kind === 'rubber' ? '#777b7f' : '#eff4f2'
  ctx.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 1024; i++) {
    const x = (i * 73) % 256, y = (i * 151) % 256
    const alpha = kind === 'steel' ? 0.03 + (i % 7) * 0.008 : 0.035
    ctx.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},${alpha})`
    if (kind === 'steel') ctx.fillRect(x, y, 25 + i % 90, 1)
    else ctx.fillRect(x, y, kind === 'rubber' ? 2 : 1, 1)
  }
  if (kind === 'rubber') {
    ctx.fillStyle = 'rgba(0,0,0,0.1)'
    for (let x = 0; x < 256; x += 32) ctx.fillRect(x, 0, 1, 256)
  }
  const map = shared(new THREE.CanvasTexture(canvas))
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 4
  textures.set(kind, map)
  return map
}

function material(kind: 'steel' | 'roller' | 'rubber' | 'pvc' | 'blue' | 'motor' | 'foot' | 'arrowLight' | 'arrowDark'): THREE.MeshStandardMaterial {
  const cached = materials.get(kind)
  if (cached) return cached
  const settings = {
    steel: { color: 0xc6cdd2, metalness: 0.8, roughness: 0.36, map: texture('steel') },
    roller: { color: 0xd5dce0, metalness: 0.85, roughness: 0.26, map: texture('steel') },
    rubber: { color: 0x458baf, metalness: 0.02, roughness: 0.91, map: texture('rubber') },
    pvc: { color: 0xe7eeea, metalness: 0, roughness: 0.47, map: texture('pvc') },
    blue: { color: 0x458baf, metalness: 0.02, roughness: 0.49, map: texture('pvc') },
    motor: { color: 0x435e70, metalness: 0.45, roughness: 0.47 },
    foot: { color: 0x353b41, metalness: 0.15, roughness: 0.79 },
    arrowLight: { color: 0x606469, metalness: 0.02, roughness: 0.85 },
    arrowDark: { color: 0x9aa5a7, metalness: 0.02, roughness: 0.85 }
  }
  const mat = shared(new THREE.MeshStandardMaterial(settings[kind]))
  mat.name = `equipment:${kind}`
  materials.set(kind, mat)
  return mat
}

function geometry(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const cached = geometries.get(key)
  if (cached) return cached
  const result = shared(build())
  result.name = `equipment:${key}`
  // One material per draw, including cylinders (Three defaults to three groups).
  result.clearGroups()
  geometries.set(key, result)
  return result
}
const boxGeometry = () => geometry('box', () => new THREE.BoxGeometry(1, 1, 1))
const cylinderGeometry = (ratio = 1) => geometry(`cylinder:${ratio.toFixed(5)}`, () => new THREE.CylinderGeometry(0.5, ratio / 2, 1, 12))

type Batch = { geometry: THREE.BufferGeometry; material: THREE.Material; matrices: THREE.Matrix4[]; details?: Set<number> }
class Parts {
  readonly batches = new Map<string, Batch>()
  add(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, pos: THREE.Vector3, scale: THREE.Vector3, rotation = new THREE.Quaternion()) {
    let batch = this.batches.get(name)
    if (!batch) { batch = { geometry: geo, material: mat, matrices: [] }; this.batches.set(name, batch) }
    batch.matrices.push(new THREE.Matrix4().compose(pos, rotation, scale))
  }
  box(name: string, mat: THREE.Material, x: number, y: number, z: number, l: number, h: number, w: number, yaw = 0) {
    if (Math.min(l, h, w) <= 0) return
    this.add(name, boxGeometry(), mat, new THREE.Vector3(x, y, z), new THREE.Vector3(l, h, w), new THREE.Quaternion().setFromAxisAngle(UP, yaw))
  }
  cylinder(name: string, mat: THREE.Material, pos: THREE.Vector3, axis: THREE.Vector3, length: number, diameter: number, ratio = 1) {
    this.add(name, cylinderGeometry(ratio), mat, pos, new THREE.Vector3(diameter, length, diameter), new THREE.Quaternion().setFromUnitVectors(UP, axis.clone().normalize()))
  }
  detailLast(name: string) {
    const batch = this.batches.get(name)!
    batch.details ??= new Set()
    batch.details.add(batch.matrices.length - 1)
  }
  finish(group: THREE.Group, details: readonly string[] = []) {
    for (const [name, b] of this.batches) {
      const mesh = shared(new THREE.InstancedMesh(b.geometry, b.material, b.matrices.length))
      mesh.name = name
      b.matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
      mesh.instanceMatrix.needsUpdate = true
      // Transform actual vertices: rotating a cylinder's local AABB inflates
      // the top by ~1cm for skewed rollers. Tight bounds also improve picking.
      const bounds = new THREE.Box3(), actual = new THREE.Box3(), vertex = new THREE.Vector3(), positions = b.geometry.getAttribute('position')
      for (const [j, matrix] of b.matrices.entries()) for (let i = 0; i < positions.count; i++) {
        vertex.fromBufferAttribute(positions, i).applyMatrix4(matrix)
        actual.expandByPoint(vertex)
        if (!b.details?.has(j)) bounds.expandByPoint(vertex)
      }
      mesh.boundingBox = bounds
      mesh.boundingSphere = actual.getBoundingSphere(new THREE.Sphere())
      // BoxHelper/selection keep the nominal conveyor footprint and height.
      // The actual sphere still includes lateral drives/2mm decals for culling
      // and raycasting; shared geometry bounds are never mutated.
      if (details.includes(name)) mesh.boundingBox.makeEmpty()
      group.add(mesh)
    }
  }
}

function beltGeometry(length: number, width: number, thickness: number): THREE.BufferGeometry {
  return geometry(`belt:${length}:${width}:${thickness}`, () => {
    const geo = new THREE.BoxGeometry(length, thickness, width)
    const uv = geo.getAttribute('uv'), p = geo.getAttribute('position')
    // Physical UV density: the SAME cached texture repeats every 0.25m along
    // the belt, 0.20m across it. No per-equipment texture clone/repeat mutation.
    for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / 0.25, p.getZ(i) / 0.20)
    return geo
  })
}

/** Annular prism, entry center at origin and local tangent +X. UV U follows
 * centerline arc length, V follows width. No straight chord masquerading as belt.
 */
function curvedBelt(radius: number, angle: number, width: number, thickness: number, gap = 0): THREE.BufferGeometry {
  return geometry(`arc:${radius}:${angle}:${width}:${thickness}:${gap}`, () => {
    const sg = Math.sign(angle), a = Math.abs(angle), n = Math.max(8, Math.min(512, Math.ceil(a * radius / 0.08)))
    const positions: number[] = [], uv: number[] = []
    const at = (t: number, d: number, y: number) => [(radius + d) * Math.sin(t), y, sg * (radius - (radius + d) * Math.cos(t))]
    const quad = (p: number[][], u0: number, u1: number) => {
      for (const i of [0, 1, 2, 0, 2, 3]) { positions.push(...p[i]); uv.push(i === 0 || i === 3 ? u0 : u1, i < 2 ? 0 : width / 0.2) }
    }
    for (let i = 0; i < n; i++) {
      const t0 = gap / radius + (a - 2 * gap / radius) * i / n, t1 = gap / radius + (a - 2 * gap / radius) * (i + 1) / n
      const u0 = radius * t0 / 0.25, u1 = radius * t1 / 0.25
      const o0 = at(t0, width / 2, 0), o1 = at(t1, width / 2, 0), i0 = at(t0, -width / 2, 0), i1 = at(t1, -width / 2, 0)
      const bo0 = at(t0, width / 2, -thickness), bo1 = at(t1, width / 2, -thickness), bi0 = at(t0, -width / 2, -thickness), bi1 = at(t1, -width / 2, -thickness)
      quad(sg > 0 ? [i0, i1, o1, o0] : [o0, o1, i1, i0], u0, u1)
      quad(sg > 0 ? [bo0, bo1, bi1, bi0] : [bi0, bi1, bo1, bo0], u0, u1)
      quad(sg > 0 ? [o0, o1, bo1, bo0] : [bo0, bo1, o1, o0], u0, u1)
      quad(sg > 0 ? [bi0, bi1, i1, i0] : [i0, i1, bi1, bi0], u0, u1)
      if (i === 0) quad([i0, o0, bo0, bi0], 0, 0)
      if (i === n - 1) quad([o1, i1, bi1, bo1], u1, u1)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geo.computeVertexNormals()
    return geo
  })
}

/** Two thin planar strokes forming >, forward along local +X; one shared
 * geometry and one InstancedMesh draw for every arrow on a piece. */
function chevronGeometry(run: number, opening: number, stroke: number): THREE.BufferGeometry {
  return geometry(`chevron:${run}:${opening}:${stroke}`, () => {
    const positions: number[] = []
    for (const side of [-1, 1]) {
      const ax = -run / 2, az = side * opening / 2, bx = run / 2, bz = 0
      const length = Math.hypot(bx - ax, bz - az), dx = -(bz - az) / length * stroke / 2, dz = (bx - ax) / length * stroke / 2
      const points = [[ax - dx, 0, az - dz], [ax + dx, 0, az + dz], [bx + dx, 0, bz + dz], [bx - dx, 0, bz - dz]]
      for (const i of [0, 1, 2, 0, 2, 3]) positions.push(...points[i])
    }
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.computeVertexNormals()
    return geo
  })
}

const dimension = (v: number | undefined, fallback: number) => {
  if (v === undefined) return fallback
  if (!Number.isFinite(v) || v <= 0 || v > 10000) throw new RangeError('Dimensão de equipamento inválida')
  return v
}

// Cell-centered stations: no end supports on tiny polyline pieces, <=1/1.5m.
// A conveyor station contains a pair of legs.
function supportDistances(length: number, spacing: number): number[] {
  const count = Math.min(512, Math.floor(length / 1.5), Math.ceil(length / spacing))
  return Array.from({ length: count }, (_, i) => length * (i + 0.5) / count)
}

/** Frigorífico overhead rail/chain, not a bucket elevator. Same ground pivot and
 * X/Z centerline as conveyors/curves; height is the rail elevation. All repeated
 * hardware is instanced, including the horizontal turn wheel on >=90° arcs.
 */
function buildNoria(group: THREE.Group, length: number, width: number, height: number, radius: number, angle: number) {
  const railY = height >= 1.8 ? height : 3, curved = radius > 0, sg = Math.sign(angle)
  const span = curved ? radius * Math.abs(angle) : length
  const steel = material('steel'), chain = material('foot'), wheels = material('roller'), parts = new Parts()
  const at = (d: number) => curved
    ? { x: radius * Math.sin(d / radius), z: sg * radius * (1 - Math.cos(d / radius)), yaw: -sg * d / radius }
    : { x: d - length / 2, z: 0, yaw: 0 }
  const sections = curved ? Math.max(8, Math.min(1024, Math.ceil(span / 0.12))) : 1
  for (let i = 0; i < sections; i++) {
    const a = at(span * i / sections), b = at(span * (i + 1) / sections), p = at(span * (i + 0.5) / sections)
    const l = Math.hypot(b.x - a.x, b.z - a.z) * 1.002
    for (const dy of [-0.06, 0.06]) parts.box('noria-frame', steel, (a.x + b.x) / 2, railY + dy, (a.z + b.z) / 2, l, 0.018, 0.11, p.yaw)
    parts.box('noria-frame', steel, (a.x + b.x) / 2, railY, (a.z + b.z) / 2, l, 0.11, 0.018, p.yaw)
  }
  const links = Math.max(1, Math.min(8192, Math.ceil(span / 0.15)))
  for (let i = 0; i < links; i++) {
    const p = at(span * (i + 0.5) / links)
    parts.box('noria-chain', chain, p.x, railY - 0.08, p.z, Math.min(0.11, span / links), 0.025, 0.04, p.yaw)
  }
  const hookRadius = width * 0.18
  const hookGeo = geometry('noria-hook', () => new THREE.TorusGeometry(1, 0.13, 6, 16, Math.PI * 1.5).rotateZ(Math.PI / 2))
  const hooks = span < 0.3 ? 0 : Math.max(1, Math.min(2048, Math.floor(span / 0.6)))
  for (let i = 0; i < hooks; i++) {
    const p = at(span * (i + 0.5) / hooks)
    parts.box('noria-frame', steel, p.x, railY - 0.08, p.z, 0.10, 0.04, 0.11, p.yaw)
    for (const side of [-1, 1]) {
      const d = side * 0.045
      parts.cylinder('noria-wheels', wheels, new THREE.Vector3(p.x + Math.sin(p.yaw) * d, railY + 0.005, p.z + Math.cos(p.yaw) * d),
        new THREE.Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw)), 0.025, 0.085)
    }
    parts.cylinder('noria-hangers', steel, new THREE.Vector3(p.x, railY - 0.48, p.z), UP, 0.8, 0.018)
    parts.add('noria-hooks', hookGeo, steel, new THREE.Vector3(p.x, railY - 0.88 - hookRadius, p.z),
      new THREE.Vector3(hookRadius, hookRadius, hookRadius), new THREE.Quaternion().setFromAxisAngle(UP, p.yaw))
  }
  const supports = supportDistances(span, 3), offset = width / 2 + 0.12
  for (const distance of supports) {
    const p = at(distance)
    const x = p.x + Math.sin(p.yaw) * offset, z = p.z + Math.cos(p.yaw) * offset
    parts.box('noria-frame', steel, x, railY / 2, z, 0.07, railY, 0.07, p.yaw)
    parts.box('noria-frame', steel, x, 0.015, z, 0.18, 0.03, 0.18, p.yaw)
    parts.box('noria-frame', steel, (x + p.x) / 2, railY + 0.09, (z + p.z) / 2, 0.065, 0.065, offset + 0.1, p.yaw)
    const from = new THREE.Vector3(x, railY - 0.45, z), to = new THREE.Vector3(p.x, railY + 0.07, p.z)
    const delta = to.clone().sub(from)
    parts.add('noria-frame', boxGeometry(), steel, from.add(to).multiplyScalar(0.5), new THREE.Vector3(0.035, delta.length(), 0.035), new THREE.Quaternion().setFromUnitVectors(UP, delta.normalize()))
  }
  if (curved && Math.abs(angle) >= Math.PI / 2 - 1e-10) {
    const wheelRadius = Math.max(0.05, radius - 0.07)
    // roda vazada (cubo + 6 raios + coroa dentada), não um disco cheio: em raios grandes o disco virava uma "mesa"
    parts.cylinder('noria-wheels', wheels, new THREE.Vector3(0, railY - 0.035, sg * radius), UP, 0.08, Math.min(0.36, wheelRadius))
    for (let i = 0; i < 6 && wheelRadius > 0.25; i++) {
      const t = (Math.PI * i) / 3, r = (wheelRadius + 0.12) / 2
      parts.box('noria-frame', steel, r * Math.sin(t), railY - 0.035, sg * radius - r * Math.cos(t), 0.035, 0.035, wheelRadius - 0.12, -t)
    }
    parts.cylinder('noria-hangers', steel, new THREE.Vector3(0, railY + 0.07, sg * radius), UP, 0.23, 0.13)
    const teeth = Math.max(16, Math.min(256, Math.ceil(2 * Math.PI * wheelRadius / 0.12)))
    for (let i = 0; i < teeth; i++) {
      const t = 2 * Math.PI * i / teeth
      parts.box('noria-frame', steel, wheelRadius * Math.sin(t), railY - 0.035, sg * radius - wheelRadius * Math.cos(t), 0.065, 0.07, 0.09, -t)
    }
    group.userData.turnWheel = { center: [0, railY - 0.035, sg * radius], radius: wheelRadius }
  }
  parts.finish(group)
  const a = at(0), b = at(span)
  group.userData.entry = [a.x || 0, 0, a.z || 0]
  group.userData.exit = [b.x || 0, 0, b.z || 0]
  group.userData.kind = 'NOR'
  group.userData.railY = railY
  group.userData.supportCount = supports.length
  return group
}

/** Local industrial preview, normally 6–7 draws per equipment; opaque materials,
 * no lights/shadows added. Selection bounds retain the nominal frame envelope;
 * lateral drive and surface decals have separate conservative culling spheres.
 */
/** Rampa: leito inclinado (comprimento real da inclinação) sobre pernas verticais que acompanham o desnível. */
function buildRamp(e: Equipment, rise: number): THREE.Group {
  const L = dimension(e.params.length, 4), h = dimension(e.params.height, 0.8), w = dimension(e.params.width, 0.6)
  const hm = h + rise / 2, bed = buildEquipment({ ...e, params: { ...e.params, rise: 0, length: Math.hypot(L, rise), height: hm } }, false)
  const group = shared(new THREE.Group()), pivot = new THREE.Group()
  group.name = bed.name
  pivot.position.y = hm; pivot.rotation.z = Math.atan2(rise, L); bed.position.y = -hm
  pivot.add(bed); group.add(pivot)
  const parts = new Parts(), frame = material('steel'), foot = material('foot'), leg = Math.min(0.045, w * 0.09), depth = 0.14
  for (const d of supportDistances(L, 1.5)) {
    const x = d - L / 2, top = Math.max(0.05, h + (rise * d) / L - depth)
    for (const s of [-1, 1]) {
      parts.box('frame', frame, x, top / 2, s * (w / 2 - leg), leg, top, leg)
      parts.box('feet', foot, x, 0.0125, s * (w / 2 - leg), leg * 2, 0.025, leg * 2)
    }
    parts.box('frame', frame, x, Math.max(0.06, top * 0.3), 0, leg, leg, w - 2 * leg)
  }
  parts.finish(group)
  Object.assign(group.userData, bed.userData, { entry: [-L / 2, 0, 0], exit: [L / 2, 0, 0], rise, shared: true })
  return group
}

/** Empilhadeira autônoma KUKA KMF 1500P-CB (modelo do Miudos3D): parada onde estaciona; garfos para +X local. */
function buildVehicle(e: Equipment): THREE.Group {
  const g = new THREE.Group(); g.name = `equipment:${e.id}`
  const jairo = e.attributes?.VEHICLE === 'JAIRO' ? jairoModel() : null
  const model = jairo ? jairo.scene.clone(true) : buildKukaModel().scene
  model.traverse(o => { if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true })
  g.add(model)
  // garfos na altura de transporte (como ela fica parada esperando missão)
  const stage = model.getObjectByName('Estagio_interno'), carriage = model.getObjectByName('Carro_porta_garfos')
  if (stage && carriage) { stage.position.y += 0.146 * 0.78 / 1.65; carriage.position.y += 0.146 * 0.87 / 1.65; if (!jairo) syncKukaChains(model) }
  g.userData.kind = 'vehicle'
  return g
}

export function buildEquipment(e: Equipment, legs = true, project?: Project): THREE.Group {
  const official = legs ? buildIndustrialEquipment(e, project) : null
  if (official) return official
  if (e.type === 'carousel' || e.type === 'mosaic' || e.type === 'robopac') return buildPalletizing(e)
  if (e.type === 'model') return buildModel(e)
  if (e.type === 'machine') return buildMachine(e)
  if (e.type === 'vehicle') return buildVehicle(e)
  const group = shared(new THREE.Group())
  group.name = `equipment:${e.id}`
  const attrs = e.attributes ?? {}, kind = (attrs.TKF5_TIPO ?? attrs.TKF_TIPO ?? '').trim().toUpperCase()
  const noria = kind === 'NOR' && e.type !== 'elevator'
  const h = dimension(e.params.height, 0.8), w = noria ? Math.max(0.2, Math.min(0.6, dimension(e.params.width, 0.4))) : dimension(e.params.width, 0.6)
  const curved = e.type === 'curve', r = curved ? dimension(e.params.radius, 1) : 0
  const angle = curved ? e.params.angle : 0
  if (curved && (!Number.isFinite(angle) || angle === 0 || Math.abs(angle) > Math.PI * 2 || r <= (noria ? 0.06 : w / 2))) throw new RangeError('Arco de equipamento inválido')
  const length = curved ? r * Math.abs(angle) : dimension(e.params.length, 4)
  if (noria) return buildNoria(group, length, w, h, r, angle)
  const rise = !curved && e.type === 'conveyor' && legs ? Number(e.params.rise) || 0 : 0
  if (rise) return buildRamp(e, rise)
  const sg = Math.sign(angle)
  const rollers = kind === 'ROL' || kind === 'PAL' || kind.startsWith('ARB')
  const skew = kind === 'ARB30' ? Math.PI / 6 : kind === 'ARB45' ? Math.PI / 4 : 0
  const frame = material('steel'), foot = material('foot'), metal = material('roller'), motor = material('motor')
  const belt = material(kind === 'EMB' ? 'rubber' : /AZUL|BLUE/i.test(`${attrs.TKF_DESC ?? attrs.DESC ?? ''} ${e.name}`) ? 'blue' : 'pvc')
  const parts = new Parts(), rail = Math.min(0.035, w * 0.08), depth = Math.min(0.14, h * 0.23, length * 0.12)
  const footH = Math.min(0.025, h * 0.08), topLeg = h - depth
  const at = (distance: number) => curved
    ? { x: r * Math.sin(distance / r), z: sg * r * (1 - Math.cos(distance / r)), yaw: -sg * distance / r }
    : { x: distance - length / 2, z: 0, yaw: 0 }
  const offset = (p: ReturnType<typeof at>, d: number) => ({ x: p.x + Math.sin(p.yaw) * d, z: p.z + Math.cos(p.yaw) * d })

  if (e.type === 'elevator') {
    // Enclosed bucket-elevator casing, corner uprights, ribbed inspection panels.
    parts.box('casing', belt, 0, h / 2, 0, length * 0.76, h * 0.98, w * 0.76)
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      parts.box('frame', frame, x * (length / 2 - rail / 2), h / 2, z * (w / 2 - rail / 2), rail, h, rail)
      parts.box('feet', foot, x * (length / 2 - rail), footH / 2, z * (w / 2 - rail), rail * 2, footH, rail * 2)
    }
    const panels = Math.min(100, Math.max(2, Math.ceil(h / 0.6)))
    for (let i = 0; i <= panels; i++) parts.box('frame', frame, 0, Math.max(rail / 2, Math.min(h - rail / 2, h * i / panels)), 0, length, rail, w)
    parts.box('drive', motor, length * 0.25, h * 0.83, 0, length * 0.3, h * 0.15, w * 0.6)
    parts.finish(group)
    group.userData.entry = [-length / 2, 0, 0]
    group.userData.exit = [length / 2, 0, 0]
    return group
  }

  // Chord rails are instanced in one draw together with all legs/crossmembers.
  const railSections = curved ? Math.max(8, Math.min(512, Math.ceil(length / 0.12))) : 1
  for (let i = 0; i < railSections; i++) {
    const d0 = length * i / railSections, d1 = length * (i + 1) / railSections
    const p0 = at(d0), p1 = at(d1), pm = at((d0 + d1) / 2)
    for (const side of [-1, 1]) {
      const a = offset(p0, side * (w / 2 - rail / 2)), b = offset(p1, side * (w / 2 - rail / 2))
      parts.box('frame', frame, (a.x + b.x) / 2, h - depth / 2, (a.z + b.z) / 2, Math.hypot(b.x - a.x, b.z - a.z), depth, rail, pm.yaw)
      parts.box('frame', frame, (a.x + b.x) / 2, h - rail / 2, (a.z + b.z) / 2, Math.hypot(b.x - a.x, b.z - a.z), rail * 0.55, rail * 0.7, pm.yaw)
    }
  }
  const stations: number[] = [], margin = Math.min(0.12, length * 0.18) // esteiras sempre sem pés
  group.userData.supportCount = stations.length
  for (const distance of stations) {
    const p = at(distance)
    const leg = Math.min(0.045, w * 0.09, length * 0.1, h * 0.1), plate = Math.min(0.09, w * 0.19, length * 0.2)
    for (const side of [-1, 1]) {
      const q = offset(p, side * (w / 2 - plate / 2))
      parts.box('frame', frame, q.x, (topLeg + footH) / 2, q.z, leg, topLeg - footH, leg, p.yaw)
      parts.box('feet', foot, q.x, footH / 2, q.z, plate, footH, plate, p.yaw)
      parts.box('frame', frame, q.x, footH + footH / 4, q.z, plate, footH / 2, plate, p.yaw)
    }
    parts.box('frame', frame, p.x, Math.max(footH * 2, h * 0.28), p.z, leg, leg, Math.max(rail, w - plate), p.yaw)
  }

  const gap = Math.min(0.01, length * 0.1)
  group.userData.surfaceRange = [gap, length - gap]
  // Full-width dark headers share the existing foot-plate material/batch.
  // Short unsupported pieces use a separate header batch, without adding legs.
  const headerDepth = Math.min(0.03, length * 0.15), headerHeight = Math.min(0.03, depth * 0.8)
  const headerInset = headerDepth / 2 * (curved ? r / (r - w / 2) : 1)
  for (const distance of [headerInset, length - headerInset]) {
    const p = at(distance)
    const batch = stations.length ? 'feet' : 'headers'
    parts.box(batch, foot, p.x, h - headerHeight / 2 - Math.min(0.003, h * 0.01), p.z, headerDepth, headerHeight, w, p.yaw)
    parts.detailLast(batch)
  }

  const diameter = Math.min(0.05, length / 8, h * 0.12)
  if (rollers) {
    const available = Math.max(w * 0.4, w - 2 * rail - 0.012)
    const rollerLength = Math.min(available / Math.cos(skew), skew ? length * 0.75 / Math.sin(skew) : available)
    const halfExtent = (Math.abs(Math.sin(skew)) * rollerLength + diameter * Math.cos(skew)) / 2
    const inset = Math.min(length * 0.45, (gap + halfExtent) * (curved ? r / (r - w / 2) : 1))
    const count = Math.max(2, Math.min(4096, Math.floor((length - 2 * inset) / 0.1) + 1))
    const ratio = curved ? (r - available / 2) / (r + available / 2) : 1
    for (let i = 0; i < count; i++) {
      const p = at(inset + (length - 2 * inset) * i / (count - 1))
      const alpha = skew + p.yaw, axis = new THREE.Vector3(Math.sin(alpha), 0, Math.cos(alpha))
      if (curved) axis.multiplyScalar(-sg) // cone's larger end faces the outer radius
      parts.cylinder('rollers', metal, new THREE.Vector3(p.x, h - diameter / 2, p.z), axis, rollerLength, diameter, ratio)
    }
  } else {
    const thickness = Math.min(0.025, h * 0.1), beltWidth = Math.max(w * 0.4, w - 2 * rail)
    const geo = curved ? curvedBelt(r, angle, beltWidth, thickness, gap) : beltGeometry(length - 2 * gap, beltWidth, thickness)
    const mesh = shared(new THREE.Mesh(geo, belt))
    mesh.name = 'belt'
    mesh.position.y = curved ? h : h - thickness / 2
    group.add(mesh)
  }

  const run = Math.min(0.22, length * 0.3, w * 0.35), opening = w * 0.25
  const arrowGeo = chevronGeometry(run, opening, Math.min(0.025, run * 0.15, opening * 0.2))
  const arrowCount = Math.max(1, Math.min(4096, Math.round(length / 1.5)))
  const arrowMat = material(kind === 'EMB' ? 'arrowLight' : 'arrowDark')
  for (let i = 0; i < arrowCount; i++) {
    const p = at(length * (i + 0.5) / arrowCount)
    parts.add('flow-arrows', arrowGeo, arrowMat, new THREE.Vector3(p.x, h + 0.002, p.z), new THREE.Vector3(1, 1, 1),
      new THREE.Quaternion().setFromAxisAngle(UP, p.yaw + (attrs.FLUXO === 'INVERSO' ? Math.PI : 0)))
  }

  // Lateral motor/gearbox, horizontal shaft across the belt (drum Z axis).
  // LADO/POSM describe
  // motor placement, not conveyor movement or a reversed curve convention.
  // Polyline fragments do not need their own motor/gearbox either.
  if (length >= 1.5) {
    const side = (attrs.TKF_LADO ?? attrs.LADO ?? 'D').toUpperCase() === 'E' ? -1 : 1
    const input = /ENTRADA|INICIO|INÍCIO/i.test(attrs.TKF_POSM ?? attrs.POSM ?? '')
    const size = Math.min(0.16, w * 0.3, h * 0.22, length * 0.15)
    const p = at(input ? margin : length - margin), q = offset(p, side * (w / 2 + size / 2 + 0.004))
    const y = Math.max(size / 2, h - Math.min(depth * 0.65, size * 0.6))
    parts.box('drive', motor, q.x, y, q.z, size, size, size, p.yaw)
    const axis = new THREE.Vector3(Math.sin(p.yaw) * side, 0, Math.cos(p.yaw) * side)
    const motorPos = new THREE.Vector3(q.x, y, q.z).addScaledVector(axis, size * 1.175)
    parts.cylinder('motor', motor, motorPos, axis, size * 1.35, size * 0.9)
    for (let i = 0; i < 5; i++) {
      const d = (i - 2) * size * 0.2
      parts.box('drive', motor, motorPos.x + axis.x * d, y, motorPos.z + axis.z * d, size * 0.95, size * 0.95, size * 0.035, p.yaw)
    }
  }
  parts.finish(group, ['drive', 'motor', 'flow-arrows'])
  const entry = at(0), exit = at(length)
  group.userData.entry = [entry.x || 0, 0, entry.z || 0]
  group.userData.exit = [exit.x || 0, 0, exit.z || 0]
  group.userData.kind = kind || 'default'
  return group
}

function industrialMaterial(name: string, color: number) {
  const key = `cell:${name}`
  if (!materials.has(key)) materials.set(key, shared(new THREE.MeshStandardMaterial({ color, metalness: 0.25, roughness: 0.55 })))
  return materials.get(key)!
}

/** Procedural counterparts of the reference cell, sharing app/player geometry. */
function buildPalletizing(e: Equipment): THREE.Group {
  const g = shared(new THREE.Group()), p = new Parts(), steel = material('steel'), dark = material('foot')
  const yellow = industrialMaterial('yellow', 0xe4b820), robot = industrialMaterial('robot', 0xe9e9e4)
  const wood = industrialMaterial('wood', 0xb98a52), carton = industrialMaterial('carton', 0xbf935e)
  g.name = `equipment:${e.id}`
  const cylinder = (name: string, mat: THREE.Material, x: number, y: number, z: number, h: number, d: number) => {
    if (d > 1) p.add(name, geometry('round-platform', () => new THREE.CylinderGeometry(0.5, 0.5, 1, 64)), mat, new THREE.Vector3(x, y, z), new THREE.Vector3(d, h, d))
    else p.cylinder(name, mat, new THREE.Vector3(x, y, z), UP, h, d)
  }
  const beam = (name: string, mat: THREE.Material, a: number[], b: number[], width: number) => {
    const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b), delta = to.clone().sub(from)
    p.add(name, boxGeometry(), mat, from.add(to).multiplyScalar(0.5), new THREE.Vector3(width, delta.length(), width), new THREE.Quaternion().setFromUnitVectors(UP, delta.normalize()))
  }
  const pallet = (x: number, y: number, z: number, yaw: number, batch = 'pallets') => {
    const box = (dx: number, dy: number, dz: number, l: number, h: number, w: number) =>
      p.box(batch, wood, x + dx * Math.cos(yaw) + dz * Math.sin(yaw), y + dy, z - dx * Math.sin(yaw) + dz * Math.cos(yaw), l, h, w, yaw)
    for (const dz of [-0.4, 0, 0.4]) box(0, 0.07, dz, 1.2, 0.1, 0.10)
    for (let i = 0; i < 7; i++) box(-0.525 + i * 0.175, 0.132, 0, 0.15, 0.024, 1)
  }
  const top = e.params.height
  if (e.type === 'mosaic') {
    const bed = buildEquipment({ ...e, type: 'conveyor', attributes: { TKF5_TIPO: 'ROL' } })
    g.add(bed)
    p.box('stop', dark, e.params.length / 2 - 0.02, top + 0.12, 0, 0.04, 0.24, e.params.width)
    p.box('pusher', steel, -e.params.length / 2 + 0.08, top + 0.06, 0, 0.04, 0.12, e.params.width - 0.08)
    for (const s of layerSlots(e)) p.box('layer-boxes', carton, s.x, top + e.params.boxHeight / 2, s.z, e.params.boxLength, e.params.boxHeight, e.params.boxWidth, s.yaw)
    g.userData.layerSlots = layerSlots(e)
    g.userData.cellId = e.connections.find(c => c.pointId === 'out' && c.targetPointId.startsWith('pick-'))?.targetId
  } else if (e.type === 'robopac') {
    cylinder('turntable-base', dark, 0, top / 2, 0, top, 1.9)
    cylinder('turntable', steel, 0, top - 0.025, 0, 0.05, 1.9)
    for (let i = 0; i < 15; i++) {
      const x = -0.84 + i * 0.12, width = 2 * Math.sqrt(Math.max(0, 0.9 ** 2 - x ** 2))
      p.cylinder('turntable-rollers', steel, new THREE.Vector3(x, top - 0.025, 0), new THREE.Vector3(0, 0, 1), width, 0.05)
    }
    p.box('mast-base', yellow, 0, 0.08, -1.3, 0.8, 0.16, 0.65)
    p.box('mast', yellow, 0, 1.6, -1.3, 0.30, 3.2, 0.30)
    p.box('mast-track', dark, 0, 1.6, -1.13, 0.16, 2.95, 0.06)
    p.box('film-carriage', yellow, 0, 1.1, -1.05, 0.5, 0.65, 0.35)
    cylinder('stretch-film', robot, 0.31, 1.1, -0.93, 0.5, 0.17)
    p.box('control-panel', dark, 0.22, 1.5, -1.3, 0.16, 0.25, 0.23)
    pallet(0, top, 0, 0)
  } else {
    // OfficialCarousel: outer radius 3.38 m, pallet centres 2.65 m.
    const count = e.params.positions === 8 ? 8 : 12
    cylinder('carousel-base', dark, 0, 0.14, 0, 0.28, 6.76)
    cylinder('carousel-deck', steel, 0, 0.30, 0, 0.04, 6.76)
    for (let i = 0; i < count; i++) {
      const a = i * 2 * Math.PI / count, x = 2.65 * Math.cos(a), z = 2.65 * Math.sin(a), yaw = -a
      p.box('pallet-stations', dark, x, 0.37, z, 1.3, 0.1, 1.1, yaw)
      for (let j = 0; j < 10; j++) {
        const d = (j - 4.5) * 0.125
        p.cylinder('station-rollers', steel, new THREE.Vector3(x + d * Math.cos(a), palletTop - 0.025, z + d * Math.sin(a)), new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)), 1.08, 0.05)
      }
      pallet(x, palletTop, z, yaw)
    }
    // Four-axis palletizer, including pedestal, shoulder, links and tool flange.
    cylinder('robot-base', dark, 0, 0.48, 0, 0.32, 1.05)
    cylinder('robot-pedestal', robot, 0, 1.0, 0, 0.8, 0.65)
    beam('robot-arm', robot, [0, 1.3, 0], [0.65, 2.8, 0], 0.38)
    beam('robot-arm', robot, [0.65, 2.8, 0], [2.4, 3.95, 0], 0.30)
    beam('robot-link', dark, [0.15, 1.6, -0.24], [0.8, 2.95, -0.24], 0.09)
    beam('robot-link', dark, [0.8, 2.95, -0.24], [2.4, 4.1, -0.24], 0.09)
    for (const [x, y] of [[0, 1.3], [0.65, 2.8], [2.4, 3.95]]) p.cylinder('robot-joints', dark, new THREE.Vector3(x, y, 0), new THREE.Vector3(0, 0, 1), 0.5, 0.42)
    cylinder('robot-wrist', steel, 2.4, 3.72, 0, 0.45, 0.22)
    const tool = e.attributes?.GRIPPER ?? 'GC-01'
    if (tool !== 'none') {
      p.box('gripper-frame', steel, 2.4, 3.45, 0, 1.25, 0.10, 1.05)
      if (tool === 'GV-01') p.box('gripper-vacuum', dark, 2.4, 3.36, 0, 1.2, 0.08, 1)
      else {
        for (const z of [-0.53, 0.53]) p.box('gripper-clamps', dark, 2.4, 3.26, z, 1.25, 0.3, 0.04)
        if (tool === 'GC-01') for (let i = 0; i < 12; i++) p.cylinder('gripper-curtain', steel, new THREE.Vector3(1.85 + i * 0.1, 3.13, 0), new THREE.Vector3(0, 0, 1), 1.05, 0.045)
      }
    }
    const feeders = e.attributes?.CELL_DWG === '1' ? [] : feederPlacements(e)
    for (const f of feeders) {
      const magazine = new THREE.Group()
      const bed = buildEquipment({ ...e, type: 'conveyor', params: { length: 2, width: feederWidth, height: palletTop }, attributes: { TKF5_TIPO: 'PAL' } })
      bed.getObjectByName('drive')?.removeFromParent()
      bed.getObjectByName('motor')?.removeFromParent()
      magazine.add(bed)
      const m = new Parts()
      for (const x of [-0.7, 0.7]) for (const z of [-0.63, 0.63]) m.box('magazine-posts', yellow, x, 1.35, z, 0.07, 2.7, 0.07)
      m.finish(magazine)
      magazine.position.set(f.x, 0, f.z); magazine.rotation.y = f.yaw; g.add(magazine)
      for (let i = 0; i < 10; i++) pallet(f.x, palletTop + i * 0.144, f.z, f.yaw, 'magazine-pallets')
      const a = -f.yaw, inner = cellHalf / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))), run = inner - 3.3
      p.box('infeed-bridge', steel, f.x - (1 + run / 2) * Math.cos(a), 0.38, f.z - (1 + run / 2) * Math.sin(a), run, 0.12, 1.1, f.yaw)
    }
    // Mesh fence with floor-level gaps for magazines and pallet discharge.
    for (let side = 0; side < 4; side++) {
      const a = side * Math.PI / 2, c = Math.cos(a), s = Math.sin(a)
      const occupied = feeders.filter(f => Math.abs((f.x * c + f.z * s) - cellHalf) < 2.1)
      for (let j = 0; j <= 64; j++) {
        const t = -cellHalf + j * 2 * cellHalf / 64
        const gap = (side === 3 && Math.abs(t) < 0.8) || occupied.some(f => Math.abs(t - (-f.x * s + f.z * c)) < 0.85)
        if (gap) continue
        const post = j % 8 === 0
        p.box(post ? 'fence-posts' : 'fence-mesh', post ? yellow : dark, cellHalf * c - t * s, 1.1, cellHalf * s + t * c, post ? 0.065 : 0.012, 2.2, post ? 0.065 : 0.012)
      }
      for (let row = 1; row <= 14; row++) for (let j = 0; j < 64; j++) {
        const t = -cellHalf + (j + 0.5) * 2 * cellHalf / 64
        if ((side === 3 && Math.abs(t) < 0.8) || occupied.some(f => Math.abs(t - (-f.x * s + f.z * c)) < 0.85)) continue
        p.box('fence-mesh', dark, cellHalf * c - t * s, row * 0.15, cellHalf * s + t * c, 0.012, 0.012, 0.15, -a)
      }
    }
    p.box('outfeed-bridge', steel, 0, 0.38, -4.05, 1.1, 0.16, 1.5)
    Object.assign(g.userData, { positions: count, gripper: tool, feederCount: feeders.length })
  }
  p.finish(g)
  g.userData.kind = e.type
  return g
}
