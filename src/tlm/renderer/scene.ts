import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { buildFactory, disposeFactory } from './building'
import { buildMezzanines, mezzanineKey } from '../industrial/mezzanine'
import { buildRouteMesh, type RouteKey } from '../industrial/vehicleRoute'
import { jairoModel } from '../industrial/jairo'
import { loadPavilionLogo, setPavilionCutaway } from '../industrial/miudos/Pavilion.js'
import { PLAYER, Walker, keyInput } from '../player/walker'
import { walkSpaceFor, type WalkSpace } from '../player/navigation'
import { buildEquipment } from './equipment3d'
import { tunnelPortsGroup } from '../industrial/teknikeDwg'
import { isTunnel, tunnelPorts } from '../shared/tunnel'
import { hasModel } from './model3d'
import type { Equipment } from '../shared/model'
import type { FlattenedDxf } from '../import/dxf'
import { findSnap, inferLinks, link, localPoints, pruneConnections, sideFeedGaps, worldPoint, type Snap } from './connect'
import { applyHandle, axisDir, closestOnAxis, gizmoState, handleLabel, handlesFor, snapDelta, type GizmoMode, type Handle } from './gizmo'
import { store } from './store'
import { buildFlowGraph } from '../sim/flowGraph'
import { FlowSim } from '../sim/simulation'
import { LayoutTransport } from '../industrial/transport'
import { warmStart } from '../industrial/warmStart'
import { cellLayout, snapTransfer } from '../shared/palletizing'
import { initProductBank, updateProducts } from '../industrial/assets'
import { equipmentRig, disposeIndustrial, syncIndustrialParts, sorterExitMiter } from '../industrial/equipment'
import { PalletizingSimulation } from '../industrial/simulation'
import { productBank } from '../industrial/vendor/index.js'

import { ConveyorBatches } from './conveyorBatches'

const UP_Y = new THREE.Vector3(0, 1, 0)

const BELT = new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.9 })
const FRAME = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.6, roughness: 0.4 })
const LEG = new THREE.MeshStandardMaterial({ color: 0x6f7885, metalness: 0.5, roughness: 0.5 })
const HILITE = new THREE.Color(0x12b565)
const REF_NEUTRAL = new THREE.Color(0x9aa3ad)

/** Libera geometrias que não sejam compartilhadas (userData.shared) por builders com cache. */
function disposeObject(o: THREE.Object3D) {
  disposeIndustrial(o)
  o.traverse((c) => {
    const m = c as THREE.Mesh
    if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose() // só buffers de instância
    if (m.isMesh && !m.userData.shared) m.geometry.dispose()
  })
}

/** Esteira paramétrica: comprimento (X), largura (Z), altura do topo (Y). Origem no centro, no chão. */
export function buildConveyor(p: { length: number; width: number; height: number }): THREE.Group {
  const { length: L, width: W, height: H } = p
  const g = new THREE.Group()
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    g.add(mesh)
  }
  const rail = 0.05, beltT = 0.04
  box(L, beltT, W - 2 * rail, 0, H - beltT / 2, 0, BELT)
  for (const s of [-1, 1]) box(L, 0.12, rail, 0, H - 0.06, s * (W / 2 - rail / 2), FRAME)
  const legs = Math.max(2, Math.round(L / 1.5) + 1)
  for (let i = 0; i < legs; i++) {
    const x = -L / 2 + 0.1 + (i * (L - 0.2)) / (legs - 1)
    for (const s of [-1, 1]) box(0.05, H - 0.12, 0.05, x, (H - 0.12) / 2, s * (W / 2 - rail / 2), LEG)
  }
  return g
}

const ELEV = new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.4, roughness: 0.6 })

/** Curva (convenção do importador): início na origem local, entra por +X; ponto(t) = (r·sin t, sg·r·(1−cos t)); sg = sinal do ângulo. */
export function buildCurve(p: { radius: number; angle: number; width: number; height: number }): THREE.Group {
  const { radius: r, angle, width: W, height: H } = p
  const sg = Math.sign(angle) || 1, A = Math.abs(angle)
  const g = new THREE.Group(), rail = 0.05, beltT = 0.04
  const n = Math.max(2, Math.ceil(A / (Math.PI / 24)))
  // faixa a distância lateral d do eixo (d > 0 = lado de fora); centro do arco em (0, sg·r)
  const strip = (d: number, w: number, h: number, y: number, m: THREE.Material) => {
    const rr = r + d
    const at = (t: number) => [rr * Math.sin(t), sg * (r - rr * Math.cos(t))] as const
    for (let i = 0; i < n; i++) {
      const t0 = (A * i) / n, t1 = (A * (i + 1)) / n
      const a = at(t0), b = at(t1)
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.02, h, w), m)
      mesh.position.set((a[0] + b[0]) / 2, y, (a[1] + b[1]) / 2)
      mesh.rotation.y = (-sg * (t0 + t1)) / 2 // tangente (cos t, sg·sin t) = direção de rotation.y = −sg·t
      g.add(mesh)
    }
  }
  strip(0, W - 2 * rail, beltT, H - beltT / 2, BELT)
  for (const d of [-1, 1]) strip(d * (W / 2 - rail / 2), rail, 0.12, H - 0.06, FRAME)
  return g
}

// setas e alças de edição no 3D (gizmo.ts): vermelho = comprimento (x), azul = largura (z), verde = cima (y)
const GIZMO_COLOR: Record<string, number> = { x: 0xe5484d, z: 0x3e7bfa, y: 0x2fb36b }
const gizmoMats = new Map<string, THREE.Material>()
const gizmoMat = (axis: string) => {
  let m = gizmoMats.get(axis)
  if (!m) { m = new THREE.MeshBasicMaterial({ color: GIZMO_COLOR[axis], depthTest: false, transparent: true, opacity: 0.95 }); m.userData.shared = true; gizmoMats.set(axis, m) }
  return m
}
const GIZMO_PICK = new THREE.MeshBasicMaterial({ visible: false }); GIZMO_PICK.userData.shared = true
const GIZMO_GEO = {
  shaft: new THREE.CylinderGeometry(0.025, 0.025, 0.8, 10).translate(0, 0.4, 0),
  cone: new THREE.ConeGeometry(0.08, 0.24, 16).translate(0, 0.92, 0),
  arrowPick: new THREE.CylinderGeometry(0.11, 0.11, 1.1, 8).translate(0, 0.55, 0),
  cube: new THREE.BoxGeometry(0.16, 0.16, 0.16),
  cubePick: new THREE.BoxGeometry(0.34, 0.34, 0.34),
}
function gizmoHandle(h: Handle): THREE.Group {
  const g = new THREE.Group(), m = gizmoMat(h.axis)
  g.userData.handle = h
  const parts = h.mode === 'move'
    ? [new THREE.Mesh(GIZMO_GEO.shaft, m), new THREE.Mesh(GIZMO_GEO.cone, m), new THREE.Mesh(GIZMO_GEO.arrowPick, GIZMO_PICK)]
    : [new THREE.Mesh(GIZMO_GEO.cube, m), new THREE.Mesh(GIZMO_GEO.cubePick, GIZMO_PICK)]
  const inner = new THREE.Group()
  // seta é feita em +Y: deita para +X (comprimento) ou +Z (largura)
  if (h.mode === 'move' && h.axis === 'x') inner.rotation.z = -Math.PI / 2
  if (h.mode === 'move' && h.axis === 'z') inner.rotation.x = Math.PI / 2
  for (const p of parts) { p.renderOrder = 1000; inner.add(p) }
  g.add(inner)
  return g
}

/** Chave da ponta em diagonal de uma saída de sorter (reconstrói a esteira quando o sorter ou a ligação mudam). */
function sorterExitMiterKey(e: Equipment): string | false {
  if (!e.connections?.some(c => c.pointId === 'in') && !Object.values(store.project.equipment).some(q => q.connections?.some(c => c.targetId === e.id && c.pointId.startsWith('side')))) return false
  const m = sorterExitMiter(e, store.project)
  return !!m && [...m.point, ...m.dir, m.x0].map(v => v.toFixed(3)).join(',') + `@${e.position.map(v => v.toFixed(3))},${e.yaw.toFixed(4)}`
}

export class View3D {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private persp = new THREE.PerspectiveCamera(50, 1, 0.05, 3000)
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 3000)
  private top = false
  private controls: OrbitControls
  private content = new THREE.Group()
  private nodes = new Map<string, { key: string; obj: THREE.Object3D }>() // cache: só reconstrói quando tipo/medidas mudam
  private selBoxes = new THREE.Group()
  /** setas (mover) / alças (esticar) do item selecionado; fora de `content` para não serem "o item" no clique */
  private gizmo = new THREE.Group()
  private gizmoKey = ''
  private gizmoDrag: { id: string; h: Handle; e0: Equipment; o: [number, number, number]; d: [number, number, number]; t0: number; last: number; label: HTMLDivElement } | null = null
  // contorno sempre visível (sem teste de profundidade), compartilhado por todas as caixas de seleção
  private selMat = new THREE.LineBasicMaterial({ color: HILITE, depthTest: false, transparent: true })
  private building: THREE.Group | null = null
  private mezz: THREE.Group | null = null // mezanino gerado das esteiras elevadas (DWG Teknike Layout)
  private mezzKey = ''
  private routes = new THREE.Group()
  private routesKey = ''
  /** Desenho da rota de uma empilhadeira: pontos clicados no piso (mundo) e a prévia suavizada. */
  private routeDraw: { id: string; key: RouteKey; pts: [number, number][]; hover: [number, number] | null; preview: THREE.Group | null; hint: HTMLDivElement; down: { x: number; y: number } | null } | null = null
  private refNeutral = true // malha do DWG em cinza neutro (true) ou com as cores do desenho
  private walk: PointerLockControls | null = null
  private keys = new Set<string>()
  private walker = new Walker()
  private walkSpace: WalkSpace | null = null
  private dragLook: { x: number; y: number } | null = null
  private clock = new THREE.Clock()
  onWalkEnd: (() => void) | null = null
  private grid = new THREE.GridHelper(60, 60, 0x3a4350, 0x242b34)
  private ref = new THREE.Group() // referência importada (DWG): não selecionável
  private issueMarks = new THREE.Group() // pendências do layout: anéis vermelhos no chão
  private refData: FlattenedDxf | null = null
  private refLines: THREE.Group | null = null
  private hiddenLayers = new Set<string>()
  private markers: THREE.Group | null = null
  private markersOn = true
  private ray = new THREE.Raycaster()
  private batchPosition = new THREE.Vector3()
  private batches = new ConveyorBatches(this.ray)
  private portPlace: { id: string; kind: 'in' | 'out'; hint: HTMLDivElement } | null = null
  private dragPorts: unknown = null   // portas do túnel no início do arraste (o modelo só é refeito ao soltar)
  private drag: { id: string; partId?: string; portId?: string; yaw0: number; sx: number; sy: number; moved: boolean; offset: THREE.Vector3; start: THREE.Vector3; group: Map<string, [number, number, number]> | null } | null = null
  private box: { x: number; y: number; el: HTMLDivElement } | null = null
  private rotTimer = 0
  private snap: Snap | null = null
  private ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    // Conferir o log de cada shader obriga o driver a terminar a compilação na hora (1,5 s travado ao importar
    // uma planta); os shaders são os do three, então a checagem só fica ligada no desenvolvimento.
    this.renderer.debug.checkShaderErrors = !!(import.meta as { env?: { DEV?: boolean } }).env?.DEV
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.scene.background = new THREE.Color(0x14171c)
    // iluminação: ambiente de estúdio (reflexos do inox) + sol + céu
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    this.scene.environmentIntensity = 0.6
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404650, 0.9))
    const sun = new THREE.DirectionalLight(0xffffff, 1.4)
    sun.position.set(30, 60, 20)
    this.scene.add(sun)
    this.scene.add(this.batches.root, this.grid, this.content, this.ref, this.selBoxes, this.issueMarks, this.gizmo)
    initProductBank(this.scene)
    window.addEventListener('keydown', (e) => {
      if (!this.walk) return
      this.keys.add(e.code)
      // paletização manual: [E] pega a caixa da esteira de coleta / coloca no palete (igual ao FabricaVirtual)
      if (e.code === 'KeyE' && !e.repeat && this.sim) { const msg = this.sim.manual.interact(this.persp); if (msg) this.onManualHint?.(msg) }
    })
    window.addEventListener('blur', () => this.keys.clear())
    // logo oficial do galpão: carrega uma vez; se o galpão já estiver ligado, refaz com a logo
    void loadPavilionLogo().then((logo) => { if (logo && this.building) this.setBuilding(true) })
    window.addEventListener('keyup', (e) => this.keys.delete(e.code))
    this.persp.position.set(8, 7, 9)
    this.ortho.position.set(0, 50, 0)
    this.ortho.up.set(0, 0, -1)
    this.controls = this.makeControls(this.persp)
    this.controls.target.set(0, 0, 1)
    // Shift+arrastar = seleção por área; Ctrl+roda = girar seleção. Captura no pai para vir antes do OrbitControls.
    const host = canvas.parentElement!
    host.addEventListener('pointerdown', (e) => this.onBoxDown(e), { capture: true })
    host.addEventListener('wheel', (e) => { this.fly = null; this.onWheel(e) }, { capture: true, passive: false })
    window.addEventListener('pointermove', (e) => this.onBoxMove(e))
    window.addEventListener('pointerup', (e) => this.onBoxUp(e))
    canvas.addEventListener('pointerdown', (e) => this.onDown(e))
    canvas.addEventListener('pointermove', (e) => this.onMove(e))
    canvas.addEventListener('pointerup', (e) => this.onRouteUp(e))
    window.addEventListener('pointerup', () => this.endDrag())
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!)
    let revision = store.revision
    store.subscribe(() => { this.sync(); if (revision !== store.revision) { revision = store.revision; this.simStale = true } })
    this.sync()
    this.resize()
    this.renderer.setAnimationLoop(() => this.frame())
  }

  /** Theme only the viewport and helpers; equipment/material colors stay intact. */
  setTheme(dark: boolean) {
    const css = getComputedStyle(document.documentElement)
    const color = (token: string, fallback: string) => new THREE.Color(css.getPropertyValue(token).trim() || fallback)
    this.scene.background = color('--viewport-bg', dark ? '#1B1C1F' : '#E3EBE5')
    const major = color('--grid-major', dark ? '#5E626A' : '#7C9383'), minor = color('--grid-minor', dark ? '#303237' : '#C3D0C6')
    const p = this.grid.geometry.getAttribute('position'), colors = this.grid.geometry.getAttribute('color')
    for (let i = 0; i < p.count; i += 2) {
      const axis = (Math.abs(p.getX(i)) < 1e-6 && Math.abs(p.getX(i + 1)) < 1e-6) ||
        (Math.abs(p.getZ(i)) < 1e-6 && Math.abs(p.getZ(i + 1)) < 1e-6)
      const c = axis ? major : minor
      colors.setXYZ(i, c.r, c.g, c.b); colors.setXYZ(i + 1, c.r, c.g, c.b)
    }
    colors.needsUpdate = true
    const focus = color('--select', dark ? '#3DDC84' : '#12B565') // verde vivo: legível sobre o piso claro e o escuro
    HILITE.copy(focus)
    this.selBoxes.traverse(o => {
      const line = o as THREE.Line
      if (line.isLine && !Array.isArray(line.material)) (line.material as THREE.LineBasicMaterial).color.copy(focus)
    })
    if (this.magnet) (this.magnet.material as THREE.MeshBasicMaterial).color.copy(color('--ok', dark ? '#80D5AA' : '#03623E'))
  }

  /** Exibe a malha do DWG como referência. */
  setReference(d: FlattenedDxf | null) {
    const geometries=new Set<THREE.BufferGeometry>(),materials=new Set<THREE.Material>()
    for(const c of [...this.ref.children]){
      c.traverse(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.LineSegments){geometries.add(o.geometry);for(const m of ([] as THREE.Material[]).concat(o.material))materials.add(m);if(o instanceof THREE.InstancedMesh)o.dispose()}})
      this.ref.remove(c)
    }
    geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose())
    this.refData = d
    this.refLines = null
    this.hiddenLayers.clear()
    this.setGrid(0, 0, 60)
    if (!d) return
    // um Mesh por grupo layer+cor (poucos); sRGB -> espaço de trabalho do Three
    const box = new THREE.Box3()
    for (const g of d.meshes) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
      geo.computeVertexNormals()
      geo.computeBoundingBox()
      box.union(geo.boundingBox!)
      const col = new THREE.Color().setRGB(g.color[0], g.color[1], g.color[2], THREE.SRGBColorSpace)
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: this.refNeutral ? REF_NEUTRAL : col, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 }))
      mesh.userData.layer = g.layer
      mesh.userData.color = col
      this.ref.add(mesh)
    }
    for(const g of d.instances??[]){
      const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(g.positions,3));geo.computeVertexNormals()
      const col=new THREE.Color().setRGB(...g.color,THREE.SRGBColorSpace)
      const mesh=new THREE.InstancedMesh(geo,new THREE.MeshStandardMaterial({color:this.refNeutral?REF_NEUTRAL:col,side:THREE.DoubleSide,roughness:0.6,metalness:0.3}),g.matrices.length/16)
      mesh.instanceMatrix.array.set(g.matrices);mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingBox();mesh.computeBoundingSphere()
      mesh.userData.layer=g.layer;mesh.userData.color=col;this.ref.add(mesh);box.union(mesh.boundingBox!)
    }
    if(d.bounds&&d.bounds.min.every(Number.isFinite)&&d.bounds.max.every(Number.isFinite))box.set(new THREE.Vector3(...d.bounds.min),new THREE.Vector3(...d.bounds.max))
    if(box.isEmpty())for(const g of d.lines){const geo=new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(g.positions,3));geo.computeBoundingBox();box.union(geo.boundingBox!);geo.dispose()}
    if(box.isEmpty())box.set(new THREE.Vector3(-1,0,-1),new THREE.Vector3(1,1,1))
    const mark = (hex: number) => new THREE.MeshBasicMaterial({ color: hex })
    const mk = { M: mark(0x2f8cff), S: mark(0x2fd06b) } as Record<string, THREE.Material>
    const ball = new THREE.SphereGeometry(0.09, 10, 8)
    this.markers = new THREE.Group()
    this.markers.visible = this.markersOn
    for(const k of ['M','S']){
      const points=d.inserts.filter(i=>(i.attribs.NOME??'').toUpperCase().startsWith(k))
      if(!points.length)continue
      const mesh=new THREE.InstancedMesh(ball,mk[k],points.length),m=new THREE.Matrix4()
      points.forEach((p,i)=>mesh.setMatrixAt(i,m.makeTranslation(...p.position)));mesh.instanceMatrix.needsUpdate=true;this.markers.add(mesh)
    }
    this.ref.add(this.markers)
    if(!d.meshes.length&&!d.instances?.length)this.setReferenceLines(true)
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3())
    // Unspecified DXF drawing units can produce very large extents. Fit the
    // camera clipping range as well as its position; do not silently clip a CAD.
    const diagonal=sz.length()
    this.persp.far=Math.max(2000,diagonal*6);this.persp.near=Math.max(0.01,diagonal/1000000);this.persp.updateProjectionMatrix()
    this.ortho.far=Math.max(2000,diagonal*6);this.controls.maxDistance=Math.max(5000,diagonal*4)
    this.setGrid(c.x, c.z, Math.max(sz.x, sz.z) * 1.4)
    this.controls.target.copy(c)
    this.persp.position.set(c.x, c.y + Math.max(sz.x, sz.z) * 0.6, c.z + Math.max(sz.x, sz.z) * 0.7)
    this.ortho.position.set(c.x, 50, c.z)
    this.ortho.zoom = 16 / Math.max(sz.x / (this.canvas.clientWidth / this.canvas.clientHeight), sz.z)
    this.ortho.updateProjectionMatrix()
  }

  /** Caixa no chão que cobre todo o layout (peças + rotas), pelos dados do projeto. */
  private layoutBox(filter?: (e: Equipment) => boolean) {
    const box = new THREE.Box3()
    for (const e of Object.values(store.project.equipment)) {
      if (filter && !filter(e)) continue
      const r = Math.max(e.params.length ?? 1, e.params.width ?? 1, 2 * (e.params.radius ?? 0), e.type === 'carousel' ? 13 : 0) / 2
      box.expandByPoint(new THREE.Vector3(e.position[0] - r, 0, e.position[2] - r)).expandByPoint(new THREE.Vector3(e.position[0] + r, 0, e.position[2] + r))
      for (const [x, z] of [...(e.route ?? []), ...(e.routeLoaded ?? [])]) box.expandByPoint(new THREE.Vector3(x, 0, z))
      if (filter) box.expandByPoint(new THREE.Vector3(e.position[0], e.position[1] + Math.max(e.params.height ?? 1, (e.params.height ?? 0) + (e.params.rise ?? 0)), e.position[2]))
    }
    return box
  }

  /** Ao abrir um projeto: câmera e grade vão para onde o layout está (DWG importado costuma ficar longe da origem). */
  frameProject() {
    const box = this.layoutBox()
    if (box.isEmpty()) return
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3())
    const span = Math.max(sz.x, sz.z, 4)
    this.setGrid(c.x, c.z, span + 30)
    this.controls.target.copy(c)
    this.persp.position.set(c.x, span * 0.6, c.z + span * 0.7)
    this.ortho.position.set(c.x, 50, c.z)
    this.ortho.zoom = 16 / (span * 0.6)
    this.ortho.updateProjectionMatrix()
    this.controls.update()
  }

  /** O terreno (grade) cresce sozinho: cobre todo o layout com 15 m de folga para cada lado. Nunca encolhe sozinho. */
  private growGrid() {
    const box = this.layoutBox()
    if (box.isEmpty()) return
    const half = (this.grid.geometry.boundingSphere ?? (this.grid.geometry.computeBoundingSphere(), this.grid.geometry.boundingSphere!)).radius / Math.SQRT2
    const g = this.grid.position, margin = 8
    if (box.min.x >= g.x - half + margin && box.max.x <= g.x + half - margin && box.min.z >= g.z - half + margin && box.max.z <= g.z + half - margin) return
    // nova grade: une a área atual com o layout + 15 m (não "pula" para longe do que já estava)
    const cur = new THREE.Box3(new THREE.Vector3(g.x - half, 0, g.z - half), new THREE.Vector3(g.x + half, 0, g.z + half))
    box.expandByScalar(15)
    if (box.intersectsBox(cur)) box.union(cur)   // longe da grade atual (ex.: DWG longe da origem): recomeça no layout
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3())
    this.setGrid(c.x, c.z, Math.max(sz.x, sz.z))
  }

  /** Grade de 1 m cobrindo a área de interesse (alinhada ao metro inteiro mais próximo do centro). */
  private setGrid(cx: number, cz: number, size: number) {
    const n = Math.min(600, Math.max(20, Math.ceil(size)))
    this.scene.remove(this.grid)
    this.grid.geometry.dispose()
    this.grid = new THREE.GridHelper(n, n, 0x3a4350, 0x242b34)
    this.grid.position.set(Math.round(cx), 0, Math.round(cz))
    this.grid.visible = !this.building
    this.scene.add(this.grid)
    this.setTheme(document.documentElement.dataset.theme === 'dark')
  }

  get reference() { return this.refData }

  /** Marcadores de motores (azul) e sensores (verde) do DWG. */
  /** Pendências do layout (pontas soltas, vãos, máquinas não identificadas): anel vermelho no chão em cada uma. */
  setIssues(points: [number, number, number][]) {
    for (const c of [...this.issueMarks.children]) { this.issueMarks.remove(c); const im = c as THREE.InstancedMesh; im.geometry.dispose(); (im.material as THREE.Material).dispose(); im.dispose() }
    if (!points.length) return
    const ring = new THREE.RingGeometry(0.45, 0.62, 32).rotateX(-Math.PI / 2)
    const mesh = new THREE.InstancedMesh(ring, new THREE.MeshBasicMaterial({ color: 0xe0302a, transparent: true, opacity: 0.9, depthWrite: false }), points.length)
    const m = new THREE.Matrix4()
    points.forEach((p, i) => mesh.setMatrixAt(i, m.makeTranslation(p[0], 0.02, p[2])))
    mesh.instanceMatrix.needsUpdate = true; mesh.renderOrder = 997
    this.issueMarks.add(mesh)
  }
  /** Leva a câmera até um ponto da planta (pendência). */
  /**
   * Leva a câmera até os equipamentos (item escolhido na lista): mantém o ângulo de visão e aproxima ou afasta só o
   * necessário para o item caber na tela; transição curta.
   */
  revealItems(ids: string[]) {
    if (this.walk) return
    const box = new THREE.Box3()
    for (const id of ids) { const n = this.nodes.get(id); if (n) box.union(new THREE.Box3().setFromObject(n.obj)) }
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3()), radius = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2)
    const target = this.controls.target, offset = this.persp.position.clone().sub(target)
    const fit = radius / Math.sin(THREE.MathUtils.degToRad(this.persp.fov) / 2)
    const dist = THREE.MathUtils.clamp(offset.length(), fit * 1.15, Math.max(fit * 3, 12))
    offset.setLength(dist)
    // ortográfica (vista de cima): mesmo centro; zoom para caber com folga, sem aproximar demais
    const ortho = this.ortho, need = (2 * radius * 1.3) / Math.min(ortho.right - ortho.left, ortho.top - ortho.bottom)
    this.fly = { t: 0, from: { target: target.clone(), persp: this.persp.position.clone(), ortho: ortho.position.clone(), zoom: ortho.zoom },
      to: { target: center.clone(), persp: center.clone().add(offset), ortho: new THREE.Vector3(center.x, ortho.position.y, center.z), zoom: THREE.MathUtils.clamp(ortho.zoom, 1 / (need * 3), 1 / need) } }
  }
  private fly: { t: number; from: { target: THREE.Vector3; persp: THREE.Vector3; ortho: THREE.Vector3; zoom: number }; to: { target: THREE.Vector3; persp: THREE.Vector3; ortho: THREE.Vector3; zoom: number } } | null = null
  private stepFly(dt: number) {
    const f = this.fly!
    f.t = Math.min(1, f.t + dt / 0.45)
    const k = f.t * f.t * (3 - 2 * f.t)
    this.controls.target.lerpVectors(f.from.target, f.to.target, k)
    this.persp.position.lerpVectors(f.from.persp, f.to.persp, k)
    this.ortho.position.lerpVectors(f.from.ortho, f.to.ortho, k)
    this.ortho.zoom = f.from.zoom + (f.to.zoom - f.from.zoom) * k; this.ortho.updateProjectionMatrix()
    if (f.t >= 1) this.fly = null
  }

  focusPoint(p: [number, number, number], span = 8) {
    this.controls.target.set(p[0], 0.8, p[2])
    this.persp.position.set(p[0] + span * 0.5, span * 0.7, p[2] + span * 0.7)
    this.ortho.position.set(p[0], 50, p[2]); this.ortho.zoom = 16 / span; this.ortho.updateProjectionMatrix()
  }

  setMarkers(on: boolean) {
    this.markersOn = on
    if (this.markers) this.markers.visible = on
  }

  /** Malha do DWG em cinza neutro ou com as cores originais do desenho. */
  setReferenceColors(original: boolean) {
    this.refNeutral = !original
    for (const o of this.ref.children) {
      const m = o as THREE.Mesh
      if (m.isMesh && m.userData.color) (m.material as THREE.MeshStandardMaterial).color.copy(original ? m.userData.color : REF_NEUTRAL)
    }
  }

  /** Caixa envolvente do que há na cena (equipamentos + malha do DWG visível). */
  private sceneBox(): THREE.Box3 {
    const box = new THREE.Box3().setFromObject(this.content)
    for (const o of this.ref.children) if ((o as THREE.Mesh).isMesh && o.visible && o.userData.layer !== undefined) box.union(new THREE.Box3().setFromObject(o))
    return box
  }

  /** Liga/desliga o pavilhão em volta do layout; ele se ajusta ao tamanho atual do layout. */
  setBuilding(on: boolean) {
    if (this.building) { this.scene.remove(this.building); disposeFactory(this.building); this.building = null }
    this.grid.visible = !on // o piso do pavilhão substitui a grade
    if (!on) return
    // com equipamentos, o galpão envolve só eles (o desenho 2D no chão pode estar a dezenas de metros)
    const equipment = new THREE.Box3().setFromObject(this.content)
    const box = equipment.isEmpty() ? this.sceneBox() : equipment
    if (box.isEmpty()) box.set(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 3, 10))
    this.building = buildFactory({ minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z, topY: box.max.y })
    this.scene.add(this.building)
  }
  get buildingOn() { return !!this.building }

  /** Modo caminhar (personagem do Miudos3D): olhos a 1,65 m, WASD/setas, Shift corre, colisão com galpão e equipamentos, Esc sai. */
  /** Liga/desliga o modo caminhar. Entra no pavilhão (liga se estiver desligado), de frente para o layout. */
  startWalk() {
    if (this.walk) { this.stopWalk(); return }
    if (this.top) this.toggleTop()
    this.walkBuilt = !this.building
    if (!this.building) this.setBuilding(true)
    const box = this.sceneBox()
    if (box.isEmpty()) box.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 2, 5))
    const c = box.getCenter(new THREE.Vector3())
    // na frente do layout, dentro do pavilhão (a parede fica 6 m além do layout)
    // personagem do Miudos: entra pela frente do galpão, na altura dos olhos, olhando para o layout
    const size = this.building!.userData.size as { minX: number; maxX: number; minZ: number; maxZ: number }
    this.walkSpace = walkSpaceFor(new THREE.Box3(new THREE.Vector3(size.minX, 0, size.minZ), new THREE.Vector3(size.maxX, 20, size.maxZ)),
      Object.values(store.project.equipment).filter(e => !store.inherited(e.id, 'hidden')), id => this.nodes.get(id)?.obj, PLAYER.eyeHeight)
    this.walker.stop()
    this.persp.position.set(c.x, PLAYER.eyeHeight, Math.min(box.max.z + 3, size.maxZ - 1))
    this.persp.lookAt(c.x, 1.2, c.z)
    this.persp.fov = 75 // visão mais aberta em 1ª pessoa (50° parecia zoom)
    this.persp.updateProjectionMatrix()
    this.controls.enabled = false
    this.routes.visible = false   // caminhando no pavilhão: a fita da rota das empilhadeiras some (é só ferramenta de edição)
    this.walk = new PointerLockControls(this.persp, this.canvas)
    this.walk.addEventListener('unlock', () => this.stopWalk())
    this.lockWalk()
  }
  /** Captura o mouse. O navegador recusa logo após um Esc (ou sem gesto do usuário): aí o modo
   *  continua ativo e o próximo clique na cena captura — nunca fica preso sem controle. */
  private lockWalk() {
    const req = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined
    const fail = () => { if (this.walk && !this.walk.isLocked) this.onWalkPending?.() }
    req?.catch?.(fail)
    document.addEventListener('pointerlockerror', fail, { once: true })
  }
  /** Chamado quando a captura do mouse foi recusada (UI pede um clique na cena). */
  onWalkPending: (() => void) | null = null
  private walkBuilt = false
  /** Dica da paletização manual enquanto caminha ([E] pegar / colocar); null = sem caixa ao alcance. */
  onManualHint: ((text: string | null) => void) | null = null
  private manualHintT = 0
  private manualHintText: string | null = null
  stopWalk() {
    if (!this.walk) return
    this.sim?.manual.drop('desktop', 0) // caixa na mão volta para a esteira
    const w = this.walk
    this.walk = null
    this.routes.visible = true
    this.keys.clear()
    this.walkSpace = null
    this.dragLook = null
    if (w.isLocked) w.unlock()
    w.dispose()
    this.persp.fov = 50
    this.persp.updateProjectionMatrix()
    if (this.walkBuilt) this.setBuilding(false) // o pavilhão foi ligado só para caminhar
    this.walkBuilt = false
    // devolve a órbita a partir de onde a pessoa parou
    const dir = new THREE.Vector3()
    this.persp.getWorldDirection(dir)
    this.controls.target.copy(this.persp.position).addScaledVector(dir, 5)
    this.controls.enabled = true
    this.onWalkEnd?.()
  }
  get walking() { return !!this.walk }

  /** Exporta equipamentos, pavilhão e malha do DWG (sem linhas nem marcadores) como GLB binário. */
  async exportGlb(): Promise<ArrayBuffer> {
    updateProducts(this.scene)
    const root = new THREE.Scene()
    root.add(this.content.clone())
    for (const mesh of [productBank.palletMesh, ...productBank.skuMeshes.values()]) if (mesh?.count) root.add(mesh.clone())
    if (this.building) root.add(this.building.clone())
    if (this.mezz) root.add(this.mezz.clone())
    if (this.routes.children.length) root.add(this.routes.clone())
    for (const o of this.ref.children) if ((o as THREE.Mesh).isMesh && o.visible && o.userData.layer !== undefined) root.add(o.clone())
    return (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer
  }

  /** Enquadra a câmera e a grade nos equipamentos da cena (usado quando não há malha de referência). */
  frameContent() {
    const box = new THREE.Box3().setFromObject(this.content)
    if (box.isEmpty()) return
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3())
    const span = Math.max(sz.x, sz.z, 4)
    this.setGrid(c.x, c.z, span * 1.4)
    this.controls.target.copy(c)
    this.persp.position.set(c.x, span * 0.6, c.z + span * 0.7)
    this.ortho.position.set(c.x, 50, c.z)
    this.ortho.zoom = 16 / (span * 0.6)
    this.ortho.updateProjectionMatrix()
  }

  /** Estado da simulação para o MCP (ferramenta `simulation`). */
  simStatus() {
    return { running: !!this.sim, speed: this.simSpeed, stats: this.sim?.stats() ?? null, warnings: [...this.simWarnings], palletizing: this.palletSim?.stats() ?? null }
  }

  get topView() { return this.top }

  /**
   * Captura a cena como imagem JPEG (data URL) para o MCP "enxergar" o layout. `current` usa a câmera do usuário;
   * os demais usam uma câmera temporária enquadrando `ids` (ou o layout todo). A vista do usuário não muda.
   */
  async snapshot(o: { view?: 'current' | 'iso' | 'top' | 'front' | 'side'; ids?: string[]; width?: number; height?: number } = {}): Promise<string> {
    if (this.compiling) await this.compiling
    const w = Math.round(THREE.MathUtils.clamp(o.width ?? 1280, 320, 2560)), h = Math.round(THREE.MathUtils.clamp(o.height ?? 800, 240, 1600))
    const aspect = w / h, mode = o.view ?? 'current'
    let cam: THREE.Camera
    if (mode === 'current') {
      if (this.top) {
        const c = this.ortho.clone(), half = (this.ortho.top - this.ortho.bottom) / 2
        c.left = -half * aspect; c.right = half * aspect; c.updateProjectionMatrix(); cam = c
      } else { const c = this.persp.clone(); c.aspect = aspect; c.updateProjectionMatrix(); cam = c }
    } else {
      // enquadra pelas medidas do projeto (malhas industriais têm partes invisíveis/auxiliares que inflam a caixa)
      const wanted = o.ids?.length ? new Set(o.ids.flatMap(id => store.descendants(id))) : null
      const box = this.layoutBox(e => (!wanted || wanted.has(e.id)) && !store.inherited(e.id, 'hidden'))
      if (box.isEmpty()) box.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 2, 5))
      const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3())
      if (mode === 'top') {
        const halfZ = Math.max(sz.z, sz.x / aspect, 2) / 2 * 1.12
        const oc = new THREE.OrthographicCamera(-halfZ * aspect, halfZ * aspect, halfZ, -halfZ, 0.1, 5000)
        oc.position.set(c.x, box.max.y + 100, c.z); oc.up.set(0, 0, -1); oc.lookAt(c.x, 0, c.z); oc.updateProjectionMatrix(); cam = oc
      } else {
        const pc = new THREE.PerspectiveCamera(40, aspect, 0.05, 5000)
        const dir = mode === 'front' ? new THREE.Vector3(0, 0.35, 1) : mode === 'side' ? new THREE.Vector3(1, 0.35, 0) : new THREE.Vector3(1, 0.9, 1.2)
        const radius = Math.max(1, sz.length() / 2)
        const fov = THREE.MathUtils.degToRad(pc.fov) / 2, fit = radius / Math.sin(Math.min(fov, Math.atan(Math.tan(fov) * aspect)))
        dir.normalize()
        let dist = fit
        // aproxima até os 8 cantos da caixa ocuparem ~90% da imagem (a esfera envolvente deixa sobra demais)
        for (let it = 0; it < 4; it++) {
          pc.position.copy(c).addScaledVector(dir, dist); pc.lookAt(c); pc.updateMatrixWorld(); pc.updateProjectionMatrix()
          let m = 0
          for (let k = 0; k < 8; k++) {
            const v = new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).project(pc)
            m = Math.max(m, Math.abs(v.x), Math.abs(v.y))
          }
          dist = Math.max(1.5, dist * (0.4 + 0.6 * m / 0.9))
        }
        pc.position.copy(c).addScaledVector(dir, dist); pc.lookAt(c); pc.updateProjectionMatrix(); cam = pc
      }
    }
    const ratio = this.renderer.getPixelRatio()
    try {
      this.renderer.setPixelRatio(1)
      this.renderer.setSize(w, h, false)
      this.renderer.render(this.scene, cam)
      return this.canvas.toDataURL('image/jpeg', 0.85) // mesmo quadro do render: o buffer ainda está válido
    } finally {
      this.renderer.setPixelRatio(ratio)
      this.resize()
      this.renderer.render(this.scene, this.camera)
    }
  }

  /** Camadas do DWG com nº de grupos de malha/linha e estado de visibilidade. */
  layers(): { name: string; visible: boolean }[] {
    const names = new Set<string>()
    for (const g of [...(this.refData?.meshes ?? []), ...(this.refData?.lines ?? [])]) names.add(g.layer)
    return [...names].sort().map((name) => ({ name, visible: !this.hiddenLayers.has(name) }))
  }

  setLayerVisible(name: string, on: boolean) {
    if (on) this.hiddenLayers.delete(name); else this.hiddenLayers.add(name)
    const apply = (o: THREE.Object3D) => { if (o.userData.layer === name) o.visible = on }
    this.ref.children.forEach(apply)
    this.refLines?.children.forEach(apply)
  }

  /** Mostra/oculta as linhas 2D do DWG. */
  setReferenceLines(on: boolean) {
    if (on && !this.refLines && this.refData) {
      this.refLines = new THREE.Group()
      for (const p of this.refData.lines) {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3))
        const col = new THREE.Color().setRGB(p.color[0], p.color[1], p.color[2], THREE.SRGBColorSpace)
        const ls = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col }))
        ls.userData.layer = p.layer
        ls.visible = !this.hiddenLayers.has(p.layer)
        this.refLines.add(ls)
      }
      this.ref.add(this.refLines)
    }
    if (this.refLines) this.refLines.visible = on
  }

  get camera(): THREE.Camera { return this.top ? this.ortho : this.persp }

  /** Navegação: zoom vai em direção ao cursor (não "trava" no alvo), pan mais rápido, inércia leve. */
  private makeControls(cam: THREE.Camera) {
    const c = new OrbitControls(cam, this.canvas)
    c.zoomToCursor = true
    c.enableDamping = true
    c.dampingFactor = 0.2
    c.panSpeed = 1.6
    c.zoomSpeed = 1.2
    c.minDistance = 0.3
    c.maxDistance = 5000
    return c
  }

  /** Direção no piso para uma seta do teclado (dx: direita da tela, dy: baixo da tela), presa ao eixo X ou Z mais próximo. */
  screenAxis(dx: number, dy: number): [number, number] {
    const f = new THREE.Vector3()
    this.camera.getWorldDirection(f)
    if (this.top) f.set(0, 0, -1) // vista superior: "cima" da tela é −Z
    f.y = 0
    if (f.lengthSq() < 1e-6) f.set(0, 0, -1)
    f.normalize()
    const r = new THREE.Vector3(-f.z, 0, f.x) // direita da tela no piso
    const v = r.multiplyScalar(dx).add(f.multiplyScalar(-dy))
    return Math.abs(v.x) >= Math.abs(v.z) ? [Math.sign(v.x), 0] : [0, Math.sign(v.z)]
  }

  /** Ponto no chão no centro da vista (onde novas peças aparecem), afastado de peças já existentes. */
  spawnPoint(): [number, number, number] {
    const t = this.controls.target, r = (v: number) => Math.round(v * 10) / 10
    const p: [number, number, number] = [r(t.x), 0, r(t.z)]
    const busy = () => Object.values(store.project.equipment).some((e) => Math.hypot(e.position[0] - p[0], e.position[2] - p[2]) < 0.6)
    for (let i = 0; i < 50 && busy(); i++) p[2] = r(p[2] + 1.2)
    return p
  }

  /** Alterna 3D ↔ vista superior 2D; a mesma cena e o mesmo alvo são usados. */
  toggleTop() {
    const t = this.controls.target.clone()
    this.top = !this.top
    this.controls.dispose()
    this.controls = this.makeControls(this.camera as THREE.PerspectiveCamera)
    if (this.top) {
      this.ortho.position.set(t.x, 50, t.z)
      this.controls.enableRotate = false
      this.controls.mouseButtons.LEFT = THREE.MOUSE.PAN
    }
    this.controls.target.copy(t)
    this.resize()
    return this.top
  }

  private resize() {
    const p = this.canvas.parentElement!
    const w = p.clientWidth, h = p.clientHeight
    if (!w || !h) return
    this.renderer.setPixelRatio(window.devicePixelRatio)
    this.renderer.setSize(w, h, false)
    this.persp.aspect = w / h
    this.persp.updateProjectionMatrix()
    const half = 8
    this.ortho.left = -half * (w / h); this.ortho.right = half * (w / h)
    this.ortho.top = half; this.ortho.bottom = -half
    this.ortho.zoom = this.ortho.zoom || 1
    this.ortho.updateProjectionMatrix()
  }

  private frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1)
    if (this.walk) {
      // mesmo andar do Miudos3D: 1,6 m/s, Shift corre, aceleração suave, colisão com galpão e equipamentos
      this.walker.step(this.persp.position, this.persp, keyInput(this.keys), dt, this.walkSpace)
      this.persp.position.y = (this.walkSpace?.feet ?? 0) + PLAYER.eyeHeight   // no mezanino, os olhos sobem junto
      if (this.sim?.manual.stations.length && (this.manualHintT += dt) > 0.25) {
        this.manualHintT = 0
        const t = this.sim.manual.hint(this.persp)
        if (t !== this.manualHintText) { this.manualHintText = t; this.onManualHint?.(t) }
      }
    } else { if (this.fly) this.stepFly(dt); this.controls.update() }
    if (this.building) setPavilionCutaway(this.building, this.camera.position)
    this.scaleGizmo()
    if (this.sim) this.stepSim(dt)
    updateProducts(this.scene)
    // materiais novos (planta importada): compila em paralelo e mantém o último quadro, sem travar a tela
    if (this.compiling) return
    if (this.needsCompile) {
      this.needsCompile = false
      const done = () => { this.compiling = null }
      this.compiling = Promise.race([this.renderer.compileAsync(this.scene, this.camera), new Promise(r => setTimeout(r, 4000))]).then(done, done)
      return
    }
    this.renderer.render(this.scene, this.camera)
  }
  private compiling: Promise<unknown> | null = null
  private needsCompile = false

  /** Sincroniza a cena com o projeto. Objetos ficam em cache por equipamento e só são reconstruídos
   *  quando tipo/medidas/atributos mudam; mover/girar só atualiza a transformação. */
  private sync() {
    const selIds = new Set(store.selectedEquipment())
    const alive = new Set<string>(), gaps = sideFeedGaps(store.project)
    for (const e of Object.values(store.project.equipment)) {
      if (store.inherited(e.id, 'hidden')) continue
      alive.add(e.id)
      // mosaico: os pés dependem de onde está a célula (ficam fora do anel de paletes), então a posição entra na chave
      const cellPos = e.type === 'mosaic' ? Object.values(store.project.equipment).filter(c => c.type === 'carousel').map(c => [c.position, c.yaw]) : 0
      const key = JSON.stringify([e.type, e.params, e.attributes, e.type === 'model' && hasModel(e.attributes?.MODEL), e.type === 'vehicle' && !!jairoModel(), e.type === 'mosaic' && [e.position.map(v => Math.round(v * 20)), Math.round(e.yaw * 100), cellPos],
        // saída de sorter: a ponta cortada depende de onde está o sorter
        e.type === 'conveyor' && sorterExitMiterKey(e),
        // ponta de outra esteira na lateral (T): o perfil daquele lado abre no trecho
        gaps.get(e.id) ?? null,
        // túnel: os vãos das portas fazem parte do modelo; arrastando uma porta, só a seta anda (refaz ao soltar)
        isTunnel(e) && (this.drag?.portId && this.drag.id === e.id ? this.dragPorts : e.ports ?? null)])
      let n = this.nodes.get(e.id)
      const rebuilt = !n || n.key !== key
      if (!n || n.key !== key) {
        if (n) { this.batches.remove(n.obj); this.content.remove(n.obj); disposeObject(n.obj) }
        const obj = this.build(e)
        obj.userData.id = e.id
        this.content.add(obj); this.needsCompile = true
        n = { key, obj }
        this.nodes.set(e.id, n)
      }
      const moved = !n.obj.position.equals(this.batchPosition.fromArray(e.position)) || n.obj.rotation.y !== e.yaw
      n.obj.position.set(...e.position)
      n.obj.rotation.y = e.yaw
      if (rebuilt || moved) {
        if (this.drag?.id === e.id || this.drag?.group?.has(e.id)) this.batches.remove(n.obj)
        else this.batches.place(n.obj)
      }
      syncIndustrialParts(n.obj, e, store.project)
      if (isTunnel(e)) { // entradas/saídas do túnel: troca só o grupo dos marcadores (o túnel em si não é refeito)
        const old = n.obj.getObjectByName('tunnel-ports')
        if (old?.userData.portsKey !== JSON.stringify(e.ports ?? [])) {
          const host = old?.parent ?? n.obj
          if (old) { old.removeFromParent(); old.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() }) }
          host.add(tunnelPortsGroup(e))
        }
      }
    }
    for (const [id, n] of this.nodes) if (!alive.has(id)) { this.batches.remove(n.obj); this.content.remove(n.obj); disposeObject(n.obj); this.nodes.delete(id) }
    this.batches.flush()
    this.syncMezzanine()
    this.syncRoutes()
    this.growGrid()
    // seleção: caixas de contorno (sem clonar materiais)
    for (const c of [...this.selBoxes.children]) { this.selBoxes.remove(c); (c as THREE.LineSegments).geometry.dispose() }
    let gizmoBox: { id: string; center: THREE.Vector3; size: THREE.Vector3 } | null = null
    for (const [id, n] of this.nodes) {
      if (!selIds.has(id)) continue
      const part = store.partSelection && id === store.selection ? equipmentRig(n.obj)?.parts.get(store.partSelection) : undefined
      if (part) { const helper = new THREE.BoxHelper(part, 0x12b565); helper.renderOrder = 998; helper.userData.selId = id; helper.userData.selPart = store.partSelection; this.selBoxes.add(helper); continue }
      // caixa orientada com a peça: mede sem o giro e aplica o giro na caixa (BoxHelper seria alinhada ao mundo)
      const yaw = n.obj.rotation.y
      n.obj.rotation.y = 0
      n.obj.updateMatrixWorld(true)
      const box = new THREE.Box3().setFromObject(n.obj).expandByScalar(0.02)
      n.obj.rotation.y = yaw
      n.obj.updateMatrixWorld(true)
      const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()).sub(n.obj.position)
      if (selIds.size === 1) gizmoBox = { id, center: c.clone(), size: size.clone() }
      const b = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)), this.selMat)
      b.position.copy(n.obj.position).add(c.applyAxisAngle(UP_Y, yaw))
      b.rotation.y = yaw
      b.renderOrder = 998
      b.userData.selId = id
      this.selBoxes.add(b)
    }
    this.syncGizmo(gizmoBox)
  }

  /** Liga/desliga as setas (mover) ou as alças (esticar) no item selecionado. */
  setGizmo(mode: GizmoMode) { gizmoState.mode = mode; this.sync() }

  /** Desenha as setas/alças do item selecionado (só refaz quando item, modo ou medidas mudam). */
  private syncGizmo(sel: { id: string; center: THREE.Vector3; size: THREE.Vector3 } | null) {
    const e = sel ? store.project.equipment[sel.id] : undefined
    const handles = e && !store.inherited(e.id, 'locked') && !store.partSelection ? handlesFor(e, gizmoState.mode) : []
    const key = handles.length ? JSON.stringify([gizmoState.mode, e!.id, e!.position, e!.yaw, sel!.center.toArray().map(v => v.toFixed(3)), sel!.size.toArray().map(v => v.toFixed(3))]) : ''
    if (key === this.gizmoKey) return
    this.gizmoKey = key
    for (const c of [...this.gizmo.children]) this.gizmo.remove(c)
    if (!key || !e || !sel) return
    this.gizmo.position.set(...e.position); this.gizmo.rotation.y = e.yaw
    const c = sel.center, h = sel.size, top = c.y + h.y / 2
    for (const hd of handles) {
      const g = gizmoHandle(hd)
      if (hd.mode === 'move') g.position.set(c.x, top + 0.05, c.z)
      else if (hd.axis === 'y') g.position.set(c.x, top, c.z)
      else if (hd.axis === 'x') g.position.set(c.x + hd.sign * h.x / 2, c.y, c.z)
      else g.position.set(c.x, c.y, c.z + hd.sign * h.z / 2)
      this.gizmo.add(g)
    }
    this.needsCompile = true
  }

  /** Setas/alças com o mesmo tamanho na tela, perto ou longe. */
  private scaleGizmo() {
    if (!this.gizmo.children.length) return
    const at = new THREE.Vector3()
    for (const g of this.gizmo.children) {
      g.getWorldPosition(at)
      const k = this.top ? (this.ortho.top - this.ortho.bottom) / this.ortho.zoom * 0.045 : at.distanceTo(this.persp.position) * 0.09
      g.scale.setScalar(THREE.MathUtils.clamp(k, 0.15, 25))
    }
  }

  /** Clique numa seta/alça: começa a arrastar no eixo dela. */
  private gizmoDown(e: PointerEvent): boolean {
    if (!this.gizmo.children.length) return false
    this.setRay(e)
    let o: THREE.Object3D | null = this.ray.intersectObjects(this.gizmo.children, true)[0]?.object ?? null
    while (o && !o.userData.handle) o = o.parent
    const id = store.selection, eq = id ? store.project.equipment[id] : undefined
    if (!o || !id || !eq) return false
    const h = o.userData.handle as Handle, dir = axisDir(eq.yaw, h.axis), sg = h.mode === 'size' ? h.sign : 1
    const d: [number, number, number] = [dir[0] * sg, dir[1] * sg, dir[2] * sg]
    const w = o.getWorldPosition(new THREE.Vector3()).toArray() as [number, number, number]
    const t0 = closestOnAxis(w, d, this.ray.ray.origin.toArray() as [number, number, number], this.ray.ray.direction.toArray() as [number, number, number])
    if (t0 === null) return false
    const label = document.createElement('div')
    label.style.cssText = 'position:fixed;pointer-events:none;z-index:30;background:var(--surface,#fff);color:var(--fg,#111);padding:4px 8px;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.25);font-size:12px;font-variant-numeric:tabular-nums'
    document.body.append(label)
    this.gizmoDrag = { id, h, e0: structuredClone(eq), o: w, d, t0, last: NaN, label }
    this.controls.enabled = false
    this.moveGizmoLabel(e)
    return true
  }
  private moveGizmoLabel(e: PointerEvent) {
    const g = this.gizmoDrag; if (!g) return
    const eq = store.project.equipment[g.id]; if (eq) g.label.textContent = handleLabel(g.h, eq)
    g.label.style.left = `${e.clientX + 14}px`; g.label.style.top = `${e.clientY + 14}px`
  }
  private gizmoMove(e: PointerEvent) {
    const g = this.gizmoDrag!
    this.setRay(e)
    const t = closestOnAxis(g.o, g.d, this.ray.ray.origin.toArray() as [number, number, number], this.ray.ray.direction.toArray() as [number, number, number])
    if (t !== null) {
      const delta = snapDelta(t - g.t0, e.shiftKey)
      if (delta !== g.last) {
        g.last = delta
        const next = applyHandle(g.e0, g.h, delta), id = g.id
        store.commit((pr) => {
          const q = pr.equipment[id]; if (!q) return
          q.position = next.position; q.params = next.params
          if (g.h.mode === 'move') {   // andou: solta as ligações (como no arraste normal)
            for (const c of q.connections) { const o = pr.equipment[c.targetId]; if (o) o.connections = o.connections.filter(k => k.targetId !== id) }
            q.connections = []
          } else pruneConnections(pr, id)
        }, `gizmo:${id}`)
      }
    }
    this.moveGizmoLabel(e)
  }

  /** Refaz o mezanino só quando muda algo que o define (posição/medidas das peças); durante o arraste, espera soltar. */
  private syncMezzanine() {
    if (this.drag) return
    const list = Object.values(store.project.equipment).filter(e => !store.inherited(e.id, 'hidden'))
    const key = mezzanineKey(list)
    if (key === this.mezzKey) return
    this.mezzKey = key
    if (this.mezz) { this.scene.remove(this.mezz); this.mezz.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() }); this.mezz = null }
    if (!key) return
    this.mezz = buildMezzanines(list)
    if (this.mezz) { this.scene.add(this.mezz); this.needsCompile = true }
  }

  /** Faixas pintadas das rotas das empilhadeiras (não selecionáveis; ficam fora de `content`). */
  private syncRoutes() {
    const list = Object.values(store.project.equipment).filter(e => e.type === 'vehicle' && (e.route?.length || e.routeLoaded?.length) && !store.inherited(e.id, 'hidden'))
    const d = this.routeDraw, key = JSON.stringify([d?.id, d?.key, list.map(e => [e.id, e.route, e.routeLoaded])])
    if (key === this.routesKey) return
    this.routesKey = key
    for (const c of [...this.routes.children]) { this.routes.remove(c); c.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() }) }
    for (const e of list) {
      if (e.route?.length && !(d?.id === e.id && d.key === 'route')) this.routes.add(buildRouteMesh(e.route))
      if (e.routeLoaded?.length && !(d?.id === e.id && d.key === 'routeLoaded')) this.routes.add(buildRouteMesh(e.routeLoaded, { loaded: true }))
    }
    if (!this.routes.parent) this.scene.add(this.routes)
  }

  /** Túnel `id`: o próximo clique no túnel cria uma entrada/saída na parede mais próxima (na altura do clique). Esc cancela. */
  startPortPlace(id: string, kind: 'in' | 'out') {
    this.cancelPortPlace()
    const hint = document.createElement('div')
    hint.className = 'route-hint'
    hint.style.cssText = 'position:absolute;left:50%;top:12px;transform:translateX(-50%);background:var(--panel,#fff);color:var(--text,#111);padding:8px 14px;border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.25);font-size:13px;z-index:20;pointer-events:none'
    hint.textContent = `Clique na parede do túnel onde fica a ${kind === 'in' ? 'ENTRADA (verde)' : 'SAÍDA (azul)'}, na altura da esteira · Esc cancela`
    this.canvas.parentElement!.append(hint)
    this.portPlace = { id, kind, hint }
    window.addEventListener('keydown', this.onPortKey, true)
  }
  cancelPortPlace() {
    if (!this.portPlace) return
    this.portPlace.hint.remove(); this.portPlace = null
    window.removeEventListener('keydown', this.onPortKey, true)
  }
  private onPortKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { this.cancelPortPlace(); e.preventDefault(); e.stopPropagation() } }
  private placePortAt(e: PointerEvent) {
    const pp = this.portPlace!, eq = store.project.equipment[pp.id], n = this.nodes.get(pp.id)
    if (!eq || !n) { this.cancelPortPlace(); return }
    this.setRay(e)
    const hit = this.ray.intersectObject(n.obj, true)[0]
    if (!hit) return   // clicou fora do túnel: continua esperando (arrastar gira a câmera)
    const local = n.obj.worldToLocal(hit.point.clone())
    // altura: a da ponta de esteira mais próxima (até 4 m), que é a que vai entrar/sair por ali; senão, a do clique
    let best = 4, y = local.y
    for (const c of Object.values(store.project.equipment)) {
      if ((c.type !== 'conveyor' && c.type !== 'curve') || store.inherited(c.id, 'hidden')) continue
      for (const q of localPoints(c)) {
        if (q.id !== (pp.kind === 'in' ? 'out' : 'in')) continue
        const w = worldPoint(c, q), d = Math.hypot(w[0] - hit.point.x, w[2] - hit.point.z)
        if (d < best) { best = d; y = w[1] - eq.position[1] }
      }
    }
    store.addTunnelPort(pp.id, pp.kind, [local.x, y, local.z])
    this.cancelPortPlace()
  }

  /** Começa a desenhar a rota da empilhadeira `id`. Clique: ponto · clicar no 1º ponto: fecha o circuito ·
   * Enter/duplo clique: termina · Backspace: desfaz o último · Esc: cancela. */
  startRouteDraw(id: string, key: RouteKey = 'route') {
    this.cancelRouteDraw()
    const hint = document.createElement('div')
    hint.className = 'route-hint'
    hint.style.cssText = 'position:absolute;left:50%;top:12px;transform:translateX(-50%);background:var(--panel,#fff);color:var(--text,#111);padding:8px 14px;border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.25);font-size:13px;z-index:20;pointer-events:none'
    this.canvas.parentElement!.append(hint)
    this.routeDraw = { id, key, pts: [], hover: null, preview: null, hint, down: null }
    this.syncRoutes()   // esconde a rota antiga enquanto redesenha
    this.updateRouteDraw()
    window.addEventListener('keydown', this.onRouteKey, true)
  }

  private onRouteKey = (e: KeyboardEvent) => {
    const d = this.routeDraw; if (!d) return
    if (e.key === 'Escape') { this.cancelRouteDraw(); e.preventDefault(); e.stopPropagation() }
    else if (e.key === 'Enter') { this.finishRouteDraw(); e.preventDefault(); e.stopPropagation() }
    else if (e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) { d.pts.pop(); this.updateRouteDraw(); e.preventDefault(); e.stopPropagation() }
  }

  private updateRouteDraw() {
    const d = this.routeDraw; if (!d) return
    if (d.preview) { this.scene.remove(d.preview); d.preview.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() }) }
    const pts = d.hover && d.pts.length ? [...d.pts, d.hover] : d.pts
    d.preview = buildRouteMesh(pts, { preview: true, loaded: d.key === 'routeLoaded' })
    // pontos clicados (o primeiro maior: clicar nele fecha o circuito)
    const dot = new THREE.MeshBasicMaterial({ color: 0x1f6feb, depthTest: false })
    d.pts.forEach(([x, z], i) => { const m = new THREE.Mesh(new THREE.CircleGeometry(i ? 0.12 : 0.22, 20), dot); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.02, z); m.renderOrder = 999; d.preview!.add(m) })
    this.scene.add(d.preview)
    d.hint.textContent = d.pts.length < 2
      ? `Rota ${d.key === 'routeLoaded' ? 'COM palete (laranja)' : 'SEM palete (amarela)'}: clique no piso para marcar os pontos · Esc cancela`
      : 'Clique para continuar · clique no 1º ponto (azul) para fechar o circuito · Enter ou duplo clique termina · Backspace desfaz · Esc cancela'
  }

  private finishRouteDraw() {
    const d = this.routeDraw; if (!d) return
    const pts = d.pts
    this.cancelRouteDraw()
    if (pts.length >= 2 && store.project.equipment[d.id]) store.commit(p => { p.equipment[d.id][d.key] = pts.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100]) })
  }

  cancelRouteDraw() {
    const d = this.routeDraw; if (!d) return
    this.routeDraw = null
    window.removeEventListener('keydown', this.onRouteKey, true)
    d.hint.remove()
    if (d.preview) { this.scene.remove(d.preview); d.preview.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() }) }
    this.syncRoutes()
  }

  private routePoint(e: PointerEvent): [number, number] | null {
    this.setRay(e)
    const p = new THREE.Vector3()
    if (!this.ray.ray.intersectPlane(this.ground, p)) return null
    return [Math.round(p.x * 20) / 20, Math.round(p.z * 20) / 20]
  }

  private onRouteUp(e: PointerEvent) {
    const d = this.routeDraw; if (!d?.down) return
    const click = Math.hypot(e.clientX - d.down.x, e.clientY - d.down.y) < 6   // arrastar gira a câmera, não marca
    d.down = null
    if (!click || e.button !== 0) return
    const q = this.routePoint(e); if (!q) return
    if (d.pts.length >= 2 && Math.hypot(q[0] - d.pts[0][0], q[1] - d.pts[0][1]) < 0.6) {   // fecha o circuito
      d.pts.push([...d.pts[0]] as [number, number]); this.finishRouteDraw(); return
    }
    if (e.detail >= 2) { this.finishRouteDraw(); return }
    if (!d.pts.length || Math.hypot(q[0] - d.pts.at(-1)![0], q[1] - d.pts.at(-1)![1]) > 0.1) d.pts.push(q)
    this.updateRouteDraw()
  }

  private isDescendant(id: string, ancestor: string): boolean {
    for (let cur = store.parentOf(id); cur; cur = store.parentOf(cur.id)) if (cur.id === ancestor) return true
    return false
  }

  /** Visual do equipamento (roletes, correias, estrutura em inox): src/renderer/equipment3d.ts. */
  private build(e: Equipment): THREE.Object3D {
    return buildEquipment(e, true, store.project)
  }

  private setRay(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect()
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera)
  }

  private onDown(e: PointerEvent) {
    if (this.routeDraw) { this.routeDraw.down = { x: e.clientX, y: e.clientY }; return }
    if (this.portPlace && e.button === 0) { this.placePortAt(e); return }
    if (this.walk) {
      if (e.button === 0 && !this.walk.isLocked) { this.dragLook = { x: e.clientX, y: e.clientY }; this.lockWalk() }
      return
    }
    if (e.button !== 0) return
    if (this.gizmoDown(e)) return   // seta/alça do item selecionado vem antes de tudo
    this.setRay(e)
    const hit = this.ray.intersectObjects(this.content.children, true)[0]
    let o = hit?.object
    let partId: string | undefined
    while (o && !o.userData.id) { partId ??= o.userData.partId; o = o.parent as THREE.Object3D }
    let id: string | undefined = o?.userData.id
    let eq = id ? store.project.equipment[id] : undefined
    // entrada/saída do túnel: seleciona o túnel e arrasta a porta pela parede
    if (id && eq && partId?.startsWith('port:')) {
      store.select(id)
      if (!store.inherited(id, 'locked')) {
        const port = tunnelPorts(eq).find(q => `port:${q.id}` === partId), p = new THREE.Vector3()
        this.ray.ray.intersectPlane(this.ground, p)
        const w = port ? worldPoint(eq, { id: port.id, position: port.position, yaw: port.yaw }) : eq.position
        this.dragPorts = structuredClone(eq.ports ?? null)
        this.drag = { id, portId: partId.slice(5), yaw0: eq.yaw, sx: e.clientX, sy: e.clientY, moved: false, offset: new THREE.Vector3(w[0] - p.x, 0, w[2] - p.z), start: p.clone(), group: null }
        this.controls.enabled = false
      }
      return
    }
    let part = eq && partId ? cellLayout(eq).parts.find(p => p.id === partId) : undefined
    if (part?.kind === 'fence' && eq && !cellLayout(eq).editFences) partId = undefined
    // dentro da caixa verde da seleção vale pegar o que está selecionado: os paletes do magazine (desenhados à parte),
    // os vãos entre montantes e a cerca/corpo da célula atrás não são "clique no vazio" (que gira a câmera) nem a
    // célula inteira. Outro equipamento sob o cursor continua ganhando.
    const inBox = this.selectionUnderRay()
    if (inBox && (!id || (inBox.partId && id === inBox.id && partId === undefined))) {
      id = inBox.id; partId = inBox.partId; eq = store.project.equipment[id]
      part = partId ? cellLayout(eq).parts.find(p => p.id === partId) : undefined
    }
    // clicar num item já selecionado mantém a seleção múltipla (para arrastar tudo junto)
    const many = store.selectedEquipment()
    const keep = id && many.length > 1 && many.includes(id)
    if (id && partId) store.selectPart(id, partId)
    else if (!keep) store.select(id ?? null)
    if (id && !store.inherited(id, 'locked')) {
      const eq = store.project.equipment[id]
      const p = new THREE.Vector3()
      this.ray.ray.intersectPlane(this.ground, p)
      const group = keep ? new Map(many.filter((i) => !store.inherited(i, 'locked')).map((i) => [i, [...store.project.equipment[i].position] as [number, number, number]])) : null
      const origin = partId && part ? worldPoint(eq, { id: partId, position: part.position, yaw: part.yaw }) : eq.position
      this.drag = { id, partId, yaw0: eq.yaw, sx: e.clientX, sy: e.clientY, moved: false, offset: new THREE.Vector3(origin[0] - p.x, 0, origin[2] - p.z), start: p.clone(), group: partId ? null : group }
      this.controls.enabled = false
    }
  }

  /** Seleção atual cuja caixa de contorno o raio do cursor atravessa (peça da célula ou equipamento). */
  private selectionUnderRay(): { id: string; partId?: string } | null {
    const inv = new THREE.Matrix4(), local = new THREE.Ray(), at = new THREE.Vector3()
    for (const c of this.selBoxes.children as THREE.LineSegments[]) {
      const id: string | undefined = c.userData.selId
      if (!id || !store.project.equipment[id]) continue
      c.updateMatrixWorld()
      if (!c.geometry.boundingBox) c.geometry.computeBoundingBox()
      local.copy(this.ray.ray).applyMatrix4(inv.copy(c.matrixWorld).invert())
      if (local.intersectBox(c.geometry.boundingBox!, at)) return { id, partId: c.userData.selPart }
    }
    return null
  }

  private onMove(e: PointerEvent) {
    if (this.gizmoDrag) { this.gizmoMove(e); return }
    if (this.gizmo.children.length && !this.drag && !e.buttons) {   // cursor de "pegar" sobre seta/alça
      this.setRay(e)
      this.canvas.style.cursor = this.ray.intersectObjects(this.gizmo.children, true).length ? 'grab' : ''
    }
    if (this.routeDraw) {
      const q = this.routePoint(e), d = this.routeDraw
      if (q && (!d.hover || q[0] !== d.hover[0] || q[1] !== d.hover[1])) { d.hover = q; if (d.pts.length) this.updateRouteDraw() }
      return
    }
    if (this.walk && this.dragLook && !this.walk.isLocked) {
      // sem captura do mouse: arrastar com o botão esquerdo gira a visão (como no Miudos3D)
      if (!(e.buttons & 1)) { this.dragLook = null; return }
      const look = new THREE.Euler().setFromQuaternion(this.persp.quaternion, 'YXZ')
      look.y -= (e.clientX - this.dragLook.x) * 0.004
      look.x = THREE.MathUtils.clamp(look.x - (e.clientY - this.dragLook.y) * 0.004, -1.45, 1.45)
      this.persp.quaternion.setFromEuler(look)
      this.dragLook = { x: e.clientX, y: e.clientY }
      return
    }
    if (!this.drag) return
    // só começa a mover depois de 6 px: um clique simples seleciona sem deslocar nem acionar o ímã
    if (!this.drag.moved && Math.hypot(e.clientX - this.drag.sx, e.clientY - this.drag.sy) < 6) return
    this.drag.moved = true
    this.setRay(e)
    const p = new THREE.Vector3()
    if (!this.ray.ray.intersectPlane(this.ground, p)) return
    const { id, offset, start, group } = this.drag
    if (this.drag.portId) {
      const eq = store.project.equipment[id]
      const local = new THREE.Vector3(p.x + offset.x - eq.position[0], 0, p.z + offset.z - eq.position[2]).applyAxisAngle(UP_Y, -eq.yaw)
      store.moveTunnelPort(id, this.drag.portId, Math.round(local.x * 20) / 20, Math.round(local.z * 20) / 20, `drag:${id}:${this.drag.portId}`)
      return
    }
    if (this.drag.partId) {
      const eq = store.project.equipment[id]
      const local = new THREE.Vector3(p.x + offset.x - eq.position[0], 0, p.z + offset.z - eq.position[2]).applyAxisAngle(UP_Y, -eq.yaw)
      const kind = cellLayout(eq).parts.find(q => q.id === this.drag!.partId)?.kind
      if (kind === 'infeed' || kind === 'outfeed') {
        // Entrada/saída sempre reta e radial, em qualquer posição do carrossel (só não na mesma da outra).
        const snap = snapTransfer(eq, kind, local.x, local.z)
        store.editPart(part => { part.position = snap.position; part.yaw = snap.yaw }, `drag:${id}:${this.drag.partId}`)
      } else store.editPart(part => { part.position[0] = local.x; part.position[2] = local.z }, `drag:${id}:${this.drag.partId}`)
      return
    }
    const g = (v: number) => Math.round(v * 20) / 20 // grade de 5 cm
    if (group) { // vários itens: desloca todos pelo mesmo vetor, sem encaixe; solta conexões com quem ficou parado
      const dx = g(p.x - start.x), dz = g(p.z - start.z)
      store.commit((pr) => {
        for (const [i, p0] of group) {
          const q = pr.equipment[i]
          q.position = [p0[0] + dx, p0[1], p0[2] + dz]
          q.connections = q.connections.filter((c) => group.has(c.targetId))
          for (const o of Object.values(pr.equipment)) if (!group.has(o.id)) o.connections = o.connections.filter((c) => c.targetId !== i)
        }
      }, 'drag:many')
      return
    }
    const cand: [number, number, number] = [g(p.x + offset.x), store.project.equipment[id].position[1], g(p.z + offset.z)]
    const moving = { ...store.project.equipment[id], yaw: this.drag.yaw0 }
    this.snap = findSnap(store.project, moving, cand, (o) => store.inherited(o, 'hidden'))
    const s = this.snap
    this.showMagnet(s)
    store.commit((pr) => {
      const q = pr.equipment[id]
      q.position = s ? s.position : cand
      if (s?.params) q.params = s.params
      if (s?.targetParams) pr.equipment[s.targetId].params = s.targetParams
      q.yaw = s ? s.yaw : this.drag!.yaw0 // ao sair do ímã volta à rotação original
      // ao mover, desfaz conexões anteriores (inclusive no outro lado)
      for (const c of q.connections) {
        const o = pr.equipment[c.targetId]
        if (o) o.connections = o.connections.filter((k) => k.targetId !== id)
      }
      q.connections = []
    }, `drag:${id}`)
  }

  // ── simulação de fluxo (Fábrica Virtual, fase 2): produtos instanciados sobre o grafo de src/sim ──
  private sim: LayoutTransport | null = null
  private palletSim: PalletizingSimulation | null = null
  get palletizingStats() { return this.palletSim?.stats() }
  private simStale = false
  private simMeshes: THREE.InstancedMesh[] = []
  private simT = 0
  /** Multiplicador de tempo da simulação (1×…16×). */
  simSpeed = 1
  setSimSpeed(n: number) { this.simSpeed = Math.max(1, Math.min(16, n)) }
  get simulating() { return !!this.sim }
  private simM = new THREE.Matrix4()
  private simQ = new THREE.Quaternion()
  private simP = new THREE.Vector3()
  private simS = new THREE.Vector3(1, 1, 1)
  /** Recebe as estatísticas da simulação ~2× por segundo (UI). */
  onSimStats: ((s: ReturnType<FlowSim['stats']>, warnings: string[]) => void) | null = null
  private simWarnings: string[] = []

  setSimulation(on: boolean) {
    this.cancelRouteDraw()
    if (!on) {
      this.sim?.dispose()
      this.sim = null
      this.palletSim?.dispose(); this.palletSim = null
      this.resetIndustrialModels()
      for (const m of this.simMeshes) { this.scene.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose() }
      this.simMeshes = []
      return false
    }
    if (!this.simMeshes.length) {
      const N = 1000
      // caixa de papelão apoiada no topo da esteira (comprimento no sentido do fluxo)
      const box = new THREE.BoxGeometry(0.4, 0.25, 0.3).translate(0, 0.125, 0)
      // carcaça pendurada: abaixo do trilho, haste+gancho (~0,95 m) e corpo de ~1,15 m
      const body = new THREE.CapsuleGeometry(0.17, 0.8, 4, 10).translate(0, -1.53, 0)
      this.simMeshes = [
        new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0xb98a52, roughness: 0.85 }), N),
        new THREE.InstancedMesh(body, new THREE.MeshStandardMaterial({ color: 0xe3a594, roughness: 0.6 }), N)
      ]
      for (const m of this.simMeshes) { m.count = 0; m.frustumCulled = false; this.scene.add(m) }
    }
    this.rebuildSim()
    return true
  }

  private rebuildSim() {
    this.sim?.dispose()
    this.palletSim?.dispose()
    this.resetIndustrialModels()
    const project = inferLinks(store.project) // pontas encostadas sem ímã também conduzem
    const g = buildFlowGraph(project)
    const objects = new Map([...this.nodes].map(([id, n]) => [id, n.obj]))
    this.palletSim = new PalletizingSimulation(project, objects, g, this.scene)
    this.simWarnings = [...this.palletSim.warnings, ...g.warnings]
    this.sim = new LayoutTransport(project, g, this.scene, this.palletSim, objects, { explicitSources: true })
    this.simWarnings.push(...this.sim.warnings)
    warmStart(this.scene, this.sim, this.palletSim) // já abre com a linha em andamento (paletes saindo)
    this.simStale = false
  }

  private resetIndustrialModels() {
    for (const [id, node] of this.nodes) {
      const e = store.project.equipment[id]
      if (!e || !['carousel','mosaic','robopac'].includes(e.type)) continue
      this.content.remove(node.obj); disposeObject(node.obj)
      const obj = this.build(e); obj.position.fromArray(e.position); obj.rotation.y = e.yaw; obj.userData.id = id
      this.content.add(obj); node.obj = obj
    }
    this.scene.updateMatrixWorld(true)
  }

  private stepSim(dt: number) {
    if (this.simStale && !this.drag) this.rebuildSim() // layout mudou: recomeça o fluxo
    const sim = this.sim!
    // acelerada: o mesmo tempo dividido em passos de no máximo 0,1 s (nada atravessa nada, cálculo igual ao 1×)
    const total = dt * this.simSpeed, n = Math.max(1, Math.ceil(total / 0.1 - 1e-9)), h = total / n
    for (let i = 0; i < n; i++) {
      if (i) this.scene.updateMatrixWorld()
      sim.step(h)
      this.palletSim?.step(h)
    }
    const [boxes, hang] = this.simMeshes
    let nb = 0, nh = 0
    for (const p of sim.products()) {
      const m = p.kind === 'hanging' ? hang : boxes, i = p.kind === 'hanging' ? nh++ : nb++
      this.simQ.setFromAxisAngle(UP_Y, p.heading)
      m.setMatrixAt(i, this.simM.compose(this.simP.set(p.position[0], p.position[1], p.position[2]), this.simQ, this.simS))
    }
    boxes.count = nb; hang.count = nh
    boxes.instanceMatrix.needsUpdate = hang.instanceMatrix.needsUpdate = true
    if ((this.simT += dt) > 0.5) { this.simT = 0; this.onSimStats?.(sim.stats(), this.simWarnings) }
  }

  private magnet: THREE.Mesh | null = null
  /** Anel verde no ponto de encaixe enquanto o ímã está ativo. */
  private showMagnet(s: Snap | null) {
    if (!this.magnet) {
      this.magnet = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.03, 8, 32), new THREE.MeshBasicMaterial({ color: 0x35d07f, depthTest: false }))
      this.magnet.rotation.x = Math.PI / 2
      this.magnet.renderOrder = 999
      this.scene.add(this.magnet)
      this.setTheme(document.documentElement.dataset.theme === 'dark')
    }
    this.magnet.visible = !!s
    if (s?.at) this.magnet.position.set(...s.at)   // encaixe lateral: no ponto de contato
    else if (s) {
      const o = store.project.equipment[s.targetId], p = localPoints(o).find((q) => q.id === s.targetPointId)
      if (p) this.magnet.position.set(...worldPoint(o, p))
    }
  }

  /** Pan "agarra" o ponto sob o cursor: o OrbitControls move proporcional à distância até o alvo,
   *  então o alvo é levado (na mesma linha de visão) até a profundidade do que está sob o mouse. */
  private grabDepth(e: PointerEvent) {
    if (this.top) return
    this.setRay(e)
    const hit = this.ray.intersectObjects([this.content, this.ref], true)[0]
    let d: number | undefined = hit?.distance
    if (d === undefined) {
      const g = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3())
      d = g ? g.distanceTo(this.persp.position) : undefined
    }
    if (!d || !isFinite(d)) return
    const dir = this.persp.getWorldDirection(new THREE.Vector3())
    this.controls.target.copy(this.persp.position).addScaledVector(dir, Math.max(d * dir.dot(this.ray.ray.direction), 0.5))
    this.controls.update()
  }

  private onBoxDown(e: PointerEvent) {
    this.fly = null   // mexeu na câmera: a transição até o item para onde está
    // pan (direito) e órbita (esquerdo) usam a profundidade do que está sob o cursor
    if ((e.button === 2 || (e.button === 0 && !e.shiftKey)) && !this.walk) return this.grabDepth(e)
    if (e.button !== 0 || !e.shiftKey || this.walk) return
    e.stopPropagation() // nem OrbitControls (pan) nem o clique normal
    const r = this.canvas.getBoundingClientRect()
    const el = document.createElement('div')
    el.className = 'selbox'
    this.canvas.parentElement!.appendChild(el)
    this.box = { x: e.clientX - r.left, y: e.clientY - r.top, el }
    this.onBoxMove(e)
  }

  private onBoxMove(e: PointerEvent) {
    if (!this.box) return
    const r = this.canvas.getBoundingClientRect(), b = this.box
    const x = e.clientX - r.left, y = e.clientY - r.top
    Object.assign(b.el.style, { left: `${Math.min(x, b.x)}px`, top: `${Math.min(y, b.y)}px`, width: `${Math.abs(x - b.x)}px`, height: `${Math.abs(y - b.y)}px` })
  }

  /** Solta a área: itens cujo centro cai dentro dela entram na seleção; área minúscula = Shift+clique (alterna o item). */
  private onBoxUp(e: PointerEvent) {
    if (!this.box) return
    const r = this.canvas.getBoundingClientRect(), b = this.box
    b.el.remove()
    this.box = null
    const x = e.clientX - r.left, y = e.clientY - r.top
    if (Math.abs(x - b.x) < 4 && Math.abs(y - b.y) < 4) {
      this.setRay(e)
      let o: THREE.Object3D | undefined = this.ray.intersectObjects(this.content.children, true)[0]?.object
      while (o && !o.userData.id) o = o.parent as THREE.Object3D
      if (o) store.toggleSelect(o.userData.id)
      return
    }
    const [x0, x1, y0, y1] = [Math.min(x, b.x), Math.max(x, b.x), Math.min(y, b.y), Math.max(y, b.y)]
    const hits: string[] = []
    const c = new THREE.Vector3()
    for (const [id, n] of this.nodes) {
      new THREE.Box3().setFromObject(n.obj).getCenter(c).project(this.camera)
      const sx = ((c.x + 1) / 2) * r.width, sy = ((1 - c.y) / 2) * r.height
      if (c.z < 1 && sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) hits.push(id)
    }
    store.selectMany([...store.selectedIds(), ...hits])
  }

  /** Ctrl+roda: gira a seleção (5° por passo; com Shift, 1°). Um passo de desfazer por gesto. */
  private onWheel(e: WheelEvent) {
    if (!e.ctrlKey || this.walk) return
    e.preventDefault()
    e.stopPropagation()
    const ids = store.selectedEquipment()
    if (!ids.length) return
    const step = ((e.shiftKey ? 1 : 5) * Math.PI) / 180
    store.transformMany(ids, 0, 0, -Math.sign(e.deltaY) * step, 1, false, 'wheel-rotate')
    clearTimeout(this.rotTimer)
    this.rotTimer = window.setTimeout(() => store.endCoalesce(), 600)
  }

  private endDrag() {
    if (this.gizmoDrag) {
      this.gizmoDrag.label.remove(); this.gizmoDrag = null
      this.controls.enabled = true
      store.endCoalesce()
      return
    }
    if (!this.drag) return
    const sn = this.snap, id = this.drag.id
    if (sn && !sn.side && !this.drag.group) store.commit((pr) => link(pr, id, sn.pointId, sn.targetId, sn.targetPointId), `drag:${id}`)
    // mosaico solto perto de uma célula vai já para a posição de trabalho (igual à da simulação) — 1 Ctrl+Z desfaz tudo
    // ímã: mosaico solto perto de uma célula vai para a posição de trabalho (nunca cria esteira curva) — 1 Ctrl+Z desfaz
    if (this.drag.moved && !this.drag.partId && !this.drag.portId && !this.drag.group) store.dockMosaic(id, `drag:${id}`)
    this.snap = null
    this.showMagnet(null)
    if (this.drag.moved) {
      for (const movedId of this.drag.group?.keys() ?? [id]) {
        const node = this.nodes.get(movedId)
        if (node) this.batches.place(node.obj)
      }
      this.batches.flush()
    }
    const portDrag = this.drag.portId && this.drag.moved
    this.drag = null
    this.dragPorts = null
    if (portDrag) this.sync()   // soltou a porta do túnel: refaz o túnel com o vão no lugar novo
    this.syncMezzanine()
    this.controls.enabled = true
    store.endCoalesce()
  }
}
