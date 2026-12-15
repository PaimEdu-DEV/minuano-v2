import * as THREE from 'three'
import { syncTransferMark } from './transferMark'
import type { Equipment, CellPart, Project } from '../shared/model'
import { cellLayout, fenceRuns, layerSlots, transferGeometry, platformEdge, palletPositionRadius, mosaicCorridors, type FenceCorridor } from '../shared/palletizing'
import { linkedCell } from './kinematics'
import type { CellLayout } from '../shared/model'
import { industrialAssets, initProductBank, markShared } from './assets'
import { ConveyorPath as KitPath } from './kit/VideoConveyor.js'
import { sideFeedGaps } from '../renderer/connect'
import { dwgAccessories, dwgKitOptions } from './teknikeDwg'
import { createFunnelGuide, createPopUp90, createShoeSorter, createWheelDivert } from './kit/LineEquipment.js'
import { mergeLanes, offsetGeometry, sorterGeometry } from '../sim/flowGraph'
import { OfficialCarousel, PalletizerController, LayerFormingTable, PalletMagazine, PalletConveyor, Pallet, SafetyFence, RotoplatWrapper, industrialConfig, productBank, materials, ConveyorPath, buildMergeBed } from './vendor/index.js'

export interface IndustrialRig { equipment: Equipment; root: THREE.Group; carousel?: any; robot?: any; table?: any; magazine?: any; infeed?: any; outfeed?: any; wrapper?: any; instance?: any; corridors?: FenceCorridor[]; merge?: any; parts: Map<string, THREE.Group>; definitions?: Map<string, string>; bridges?: Map<string, THREE.Group> }
const rigs = new WeakMap<THREE.Object3D, IndustrialRig>()
export const equipmentRig = (root: THREE.Object3D) => rigs.get(root)
const variants = new Map<number, Record<string, unknown>>()

function instance(count: number) {
  const a = industrialAssets.official
  if (!variants.has(count)) {
    a.buildCarouselVariant(count)
    variants.set(count, Object.fromEntries(['carouselMeshes','logoMeshes','numberPatch','numberPlacement','variantCount'].map(k => [k, a[k]])))
  }
  Object.assign(a, variants.get(count))
  const inst = a.createInstance()
  markShared(inst.staticRoot); markShared(inst.rotating)
  return inst
}

export function registerTableSku(e: Equipment): string {
  const sku = `layout-${e.params.boxLength}-${e.params.boxWidth}-${e.params.boxHeight}`
  industrialConfig.products.skus[sku] ??= { size: [e.params.boxLength, e.params.boxWidth, e.params.boxHeight], weight: 6, color: 0xb88a55, label: 'BOXPRINT L1', code: 'L1' }
  return sku
}

export function tableJob(e: Equipment) {
  const slots = layerSlots(e), h = e.params.boxHeight, layers = Math.max(1, Math.round(e.params.layers ?? Math.max(2,Math.round(1.2/h)))), sku = registerTableSku(e)
  const palletSlots = Array.from({ length: layers }, (_, layer) => slots.map(s => ({ x: layer % 2 && e.attributes?.PATTERN !== '3x2' ? -s.x : s.x, z: layer % 2 && e.attributes?.PATTERN !== '3x2' ? -s.z : s.z, yaw: s.yaw + (layer % 2 && e.attributes?.PATTERN !== '3x2' ? Math.PI : 0), y: layer * h + h / 2 }))).flat()
  const half=slots.reduce((a,s)=>({x:Math.max(a.x,Math.abs(s.x)+(s.yaw?e.params.boxWidth:e.params.boxLength)/2),z:Math.max(a.z,Math.abs(s.z)+(s.yaw?e.params.boxLength:e.params.boxWidth)/2)}),{x:0,z:0})
  const palletPattern = { slots: palletSlots, perLayer: slots.length, half, layers,efficiency:slots.length*e.params.boxLength*e.params.boxWidth/1.2*100 }
  const product = { sku, pattern: e.attributes?.PATTERN ?? '3+2', size: [e.params.boxLength, e.params.boxWidth, h], layers, palletPattern, code: 'CAMADA' }
  return { product, palletPattern, tableSlots: slots, capacity: slots.length, half, h }
}

/**
 * Pés da mesa de mosaico: ela trabalha ALTA por cima do carrossel (paletes passam por baixo), então nenhum pé pode
 * cair no anel de paletes. Os pés que cairiam dentro vão para fora, no sentido de quem se afasta da célula, e a
 * mesa fica em balanço sobre vigas. Coordenadas locais da mesa. null = 4 pés nos cantos (sem célula por perto).
 */
export function mosaicLegs(e: Equipment, project: Project): [number, number][] | null {
  const cell = linkedCell(project, e)
  if (!cell) return null
  const L = e.params.length, W = e.params.width
  const c = Math.cos(e.yaw), s = Math.sin(e.yaw), dx = cell.position[0] - e.position[0], dz = cell.position[2] - e.position[2]
  const C: [number, number] = [c * dx - s * dz, s * dx + c * dz]          // centro da célula no local da mesa
  const clear = Math.max(platformEdge(cell), palletPositionRadius(cell) + 0.7) + 0.1   // logo fora da plataforma, como no Vibra
  const d0 = Math.hypot(C[0], C[1]); if (d0 < 1e-6) return null
  const u: [number, number] = [-C[0] / d0, -C[1] / d0]                 // para fora da célula
  const corners: [number, number][] = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sz]) => [sx * (L / 2 - 0.1), sz * (W / 2 + 0.03)])
  if (corners.every(p => Math.hypot(p[0] - C[0], p[1] - C[1]) >= clear)) return null
  // 2 pórticos fora do anel: ao longo de u, nas duas laterais da mesa (perpendicular a u)
  const v: [number, number] = [-u[1], u[0]], half = Math.max(...corners.map(p => Math.abs(p[0] * v[0] + p[1] * v[1])))
  const out = (side: number, extra: number): [number, number] => {
    // menor t com |base + u t − C| ≥ clear
    const bx = side * half * v[0], bz = side * half * v[1], px = bx - C[0], pz = bz - C[1]
    const b = px * u[0] + pz * u[1], k = px * px + pz * pz - clear * clear
    const t = Math.max(0, -b + Math.sqrt(Math.max(0, b * b - k))) + extra
    return [bx + u[0] * t, bz + u[1] * t]
  }
  // par externo: no canto da mesa se já estiver fora; senão 0,6 m além do par interno (pórtico firme)
  const outer = (side: number): [number, number] => {
    const inner = out(side, 0), corner = corners.filter(p => Math.sign(p[0] * v[0] + p[1] * v[1]) === side).sort((a, b) => (b[0] * u[0] + b[1] * u[1]) - (a[0] * u[0] + a[1] * u[1]))[0]
    const along = (p: [number, number]) => p[0] * u[0] + p[1] * u[1]
    return along(corner) - along(inner) >= 0.6 ? corner : out(side, 0.6)
  }
  return [out(-1, 0), out(1, 0), outer(-1), outer(1)]
}

export function buildIndustrialEquipment(e: Equipment, project?: Project): THREE.Group | null {
  if (!industrialAssets.ready) return null
  if (!['carousel','mosaic','robopac','conveyor','curve'].includes(e.type)) return null
  if (e.attributes?.TKF5_TIPO === 'NOR') return null
  for (const key of ['length','width','height','radius']) {
    const value = e.params[key]
    if (value !== undefined && (!Number.isFinite(value) || value <= 0 || value > 10000)) throw new RangeError('Dimensão de equipamento inválida')
  }
  if (e.type === 'conveyor' && (!(e.params.height + (e.params.rise ?? 0) > 0) || e.params.height + (e.params.rise ?? 0) > 10000)) throw new RangeError('Alturas de entrada/saída inválidas')
  const g = new THREE.Group(), rig: IndustrialRig = { equipment: e, root: g, parts: new Map(), corridors: mosaicCorridors(e, project) }
  g.name = `equipment:${e.id}`
  if (!productBank.scene) initProductBank(new THREE.Group())
  if (e.type === 'carousel') {
    const layout = cellLayout(e), incoming = layout.parts.find(p => p.kind === 'infeed')!, outgoing = layout.parts.find(p => p.kind === 'outfeed')!
    const inst = instance(e.params.positions === 8 ? 8 : 12)
    rig.instance = inst
    const cell = { controller: {}, estopLatched: false }
    const ids = { positions: Array.from({ length: e.params.positions }, (_, i) => `${e.id}-p${i}`), index: `${e.id}-index` }
    rig.carousel = new OfficialCarousel({ cell, parent: g, sensorIds: ids, def: { configKey: 'carousel01', positionCount: e.params.positions, official: inst, officialAsset: industrialAssets.official, center: { x: 0, z: 0 }, robotStationAngle: e.params.positions === 8 ? 135 : 150, pickStationAngle:270, infeedStationAngle: transferGeometry(incoming).angle * 180 / Math.PI, outfeedStationAngle: transferGeometry(outgoing).angle * 180 / Math.PI, direction: -1, visual: 'official', ...(e.params.positions===8?{radialScale:2.65/3.38,palletYaw:0,radialWarp:{rc:2.06,kc:.68,kr:1.098},geometry:{platformRadius:2.85,positionRadius:2.03}}:{}) } })
    rig.robot = new PalletizerController({ id: `${e.id}-robot`, name: e.name, instance: inst, carouselName: e.name, parent: rig.carousel.root, toolId: e.attributes?.GRIPPER === 'clamp' ? 'GC-01' : e.attributes?.GRIPPER ?? 'GC-01' })
    rig.carousel.cell={...cell,robot:rig.robot}
    // The original solver returns an absolute base yaw; Layout Manager can rotate the cell.
    const solve = rig.robot.solve.bind(rig.robot)
    rig.robot.solve = (tcp: THREE.Vector3, toolYaw: number) => {
      const answer = solve(tcp, toolYaw)
      const q = rig.robot.J.A1.parent.getWorldQuaternion(new THREE.Quaternion())
      const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(q)
      answer.yaw -= Math.atan2(-axis.z, axis.x)
      return answer
    }
    for (const pos of rig.carousel.palletPositions) pos.setPallet(new Pallet())
    for (const part of layout.parts) buildPart(rig, part, layout)
    Object.assign(g.userData, { positions: e.params.positions, gripper: e.attributes?.GRIPPER, feederCount: 1 })
  } else if (e.type === 'mosaic') {
    // Mesa da BoxPrint: caixas entram pelo −Z local e param no batente em +Z (igual às conexões do mosaico em connect.ts);
    // as laterais ±X ficam livres para a garra de cortina.
    rig.table = new LayerFormingTable({ id: e.id, name: e.name, parent: g, center: { x: 0, z: 0 }, heading: 0, top: e.params.height, feed: null, sensorId: `${e.id}-layer`, supportY: 0, scoop: true, legPoints: project ? mosaicLegs(e, project) : null, bounds:{minX:-e.params.length/2,maxX:e.params.length/2,minZ:-e.params.width/2,maxZ:e.params.width/2} })
    rig.table.pickPose = () => {
      rig.table.root.updateWorldMatrix(true, false)
      const center = new THREE.Vector3(0, (rig.table.job?.h ?? e.params.boxHeight) + 0.004, 0).applyMatrix4(rig.table.root.matrixWorld)
      const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(rig.table.root.getWorldQuaternion(new THREE.Quaternion()))
      return { center, yaw: Math.atan2(-axis.z, axis.x) }
    }
    // a mesa começa VAZIA: as caixas chegam pela linha (pedido do usuário, 2026-12-11)
  } else if (e.type === 'robopac') {
    rig.wrapper = new RotoplatWrapper({ gltf: industrialAssets.wrapper, logo: industrialAssets.robopacLogo, parent: g, x: 0, z: 0, top: e.params.height, yaw: 0, id: e.id })
  } else if (e.attributes?.TKF5_TIPO === 'PAL') {
    new PalletConveyor({ id: e.id, name: e.name, from: { x: -e.params.length / 2, z: 0 }, to: { x: e.params.length / 2, z: 0 }, parent: g, top: e.params.height, width: e.params.width })
  } else if(e.attributes?.MODULE==='VIBRA_MERGE') {
    const raw=new THREE.Group();buildMergeBed(raw);raw.rotation.y=-Math.PI/2;
    raw.position.set(-21.43,e.params.height-3.3,4.665);g.add(raw)
    g.userData.profile='VIBRA_MERGE'
  } else if (/^KIT_MERGE[23]$/.test(e.attributes?.MODULE ?? '') && mergeLanes(e) && industrialAssets.kit) {
    // merges do kit esteiras-3d (linha.html): lona larga + DUAS guias diagonais laranja simétricas, presas por braços
    // laterais, afunilando as pistas para a saída ÚNICA NO MEIO (largura de saída = attributes/params.outWidth, 0,6 m)
    const L = e.params.length, W = e.params.width, conv = buildKitConveyor(e, { sensors: [] })
    g.add(conv)
    const lat0 = W / 2 - 0.08, lat1 = Math.min(lat0, (e.params.outWidth || 0.6) / 2 + 0.01)
    for (const k of [1, -1]) g.add(createFunnelGuide(conv, Math.min(0.25, L * 0.1), k * lat0, L - Math.min(0.25, L * 0.1), k * lat1))
    g.userData.kind = 'EMB'; g.userData.profile = 'TEKNIKE'
  } else if (e.type === 'conveyor' && sorterGeometry(e)?.kind === 'WHEEL' && industrialAssets.kit) {
    // sorter de rodinhas (kit: createWheelDivert), como o "SORTER 30° 3 SAÍDAS" do DWG: esteira de roletes com um
    // quadro de rodas em cada saída; as rodas apontam para a saída e sobem só quando a caixa vai desviar
    const geo = sorterGeometry(e)!, side = /_E$/i.test(e.attributes?.JUNCAO ?? '') ? -1 : 1
    const conv = buildKitConveyor(e, { type: 'roller', rollerPitch: 0.1, sensors: [], colors: { roller: null, rollerFrame: 0x393e44 } })
    g.add(conv)
    const diverts = geo.exits.map(x => {
      const d = createWheelDivert(conv, { s0: Math.max(0.05, x.divertS - 0.1), s1: Math.min(e.params.length - 0.05, x.divertS + geo.run + 0.25), angle: (geo.angle * 180) / Math.PI, side })
      g.add(d); return d
    })
    g.userData.sorter = { kind: 'WHEEL', diverts }; g.userData.kind = 'ROL'; g.userData.profile = 'SORTER'
  } else if (e.type === 'conveyor' && e.attributes?.SORTER && sorterGeometry(e) && industrialAssets.kit) {
    // sorters do kit oficial (skill esteiras-3d): pop-up 90° e shoe sorter 45°, animados na simulação
    const L = e.params.length, W = e.params.width, H = e.params.height, side = /_E$/i.test(e.attributes?.JUNCAO ?? '') ? -1 : 1
    const geo = sorterGeometry(e)!
    let sorter: THREE.Group & { update(dt: number, ...a: unknown[]): void }, bottom: number
    if (geo.kind === 'POPUP') {
      sorter = createPopUp90({ from: [-L / 2, 0], to: [L / 2, 0], width: W, height: H, side, kit: industrialAssets.kit }); bottom = H - 0.21
    } else {
      sorter = createShoeSorter({ origin: [-L / 2, 0], length: L, width: W, height: H, diverts: geo.exits.map(x => x.switchS ?? geo.switchS), angle: (geo.angle * 180) / Math.PI, kit: industrialAssets.kit }); bottom = H - 0.4
      if (side < 0) sorter.scale.z = -1   // o kit desvia para +Z; para a esquerda, espelhado
    }
    // sem pés, como todas as esteiras do projeto (pedido do usuário, 2026-12-10)
    sorter.updateMatrixWorld(true)
    const box = new THREE.Box3(), drop: THREE.Object3D[] = []
    sorter.traverse(o => { if ((o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh) { box.setFromObject(o); if (box.max.y <= bottom + 0.006) drop.push(o) } })
    for (const o of drop) o.removeFromParent()
    g.add(sorter)
    g.userData.sorter = sorter; g.userData.kind = 'EMB'; g.userData.profile = 'SORTER'
  } else if (e.attributes?.MODEL === 'TEKNIKE_DWG' && industrialAssets.kit) {
    // peça de DWG Teknike: igual ao Miudos3D (kit oficial, cor por bloco, sorters, mesas, tirantes)
    const conv = buildKitConveyor(e, { ...dwgKitOptions(e), exitMiter: sorterExitMiter(e, project), frameGaps: project && sideFeedGaps(project).get(e.id) })
    g.add(conv); dwgAccessories(e, conv, g)
    g.userData.kind = e.attributes?.TKF5_TIPO ?? 'EMB'; g.userData.profile = 'TEKNIKE_DWG'
  } else if (e.attributes?.MODEL === 'TEKNIKE' && industrialAssets.kit) {
    g.add(buildKitConveyor(e, { exitMiter: sorterExitMiter(e, project), frameGaps: project && sideFeedGaps(project).get(e.id) }))
    g.userData.kind = e.attributes?.KIT_TIPO === 'roller' ? 'ROL' : 'EMB'; g.userData.profile = 'TEKNIKE'
  } else {
    const curved=e.type==='curve', rollers=e.attributes?.TKF5_TIPO==='ROL'||e.attributes?.TKF5_TIPO?.startsWith('ARB');
    const path=new ConveyorPath({x:curved?0:-e.params.length/2,z:0},0,[curved?{type:'curve',radius:e.params.radius,angle:e.params.angle*180/Math.PI}:{type:'belt',length:e.params.length}]);
    industrialAssets.minuano.clonePathBelt({id:e.id,parent:g,path,top0:e.params.height,top1:e.params.height+(e.params.rise??0),width:e.params.width,rollers,frameGaps:!curved&&project?sideFeedGaps(project).get(e.id)??null:null});
    g.userData.kind=rollers?'ROL':'EMB';g.userData.profile='MINUANO';
  }
  syncTransferMark(g,e,project)
  rigs.set(g, rig)
  return g
}

/** Fences re-render when a transfer moves across them, so the key includes their openings. */
const partKey = (part: CellPart, layout: CellLayout, corridors: FenceCorridor[] = []) => JSON.stringify(part) + (part.kind === 'fence' ? JSON.stringify(fenceRuns(part, layout, .85, corridors)) : '')

function buildPart(rig: IndustrialRig, part: CellPart, layout: CellLayout) {
  rig.definitions ??= new Map()
  rig.definitions.set(part.id, partKey(part, layout, rig.corridors))
  const g = new THREE.Group()
  g.position.fromArray(part.position); g.rotation.y = part.yaw
  g.userData.partId = part.id; g.name = `${part.kind}:${part.id}`
  rig.root.add(g); rig.parts.set(part.id, g)
  // célula vinda do DWG: as esteiras de palete reais estão no desenho; as do app só servem à simulação
  if (rig.equipment.attributes?.CELL_DWG === '1' && part.kind !== 'fence') g.visible = false
  if (part.kind === 'fence') {
    const fence = Object.create(SafetyFence.prototype)
    fence.root = g; fence.H = part.height
    for (const [a, b] of fenceRuns(part, layout, .85, rig.corridors)) fence.buildRun({ dir: [1, 0], at: (u: number) => [u, 0] }, a, b)
    return
  }
  const conveyor = new PalletConveyor({ id: `${rig.equipment.id}-${part.id}`, name: part.kind, from: { x: -part.length / 2, z: 0 }, to: { x: part.length / 2, z: 0 }, parent: g, top: part.height })
  if (part.kind === 'infeed') {
    rig.infeed = conveyor
    rig.magazine = new PalletMagazine({ id: `${rig.equipment.id}-magazine`, parent: g, position: new THREE.Vector3(), yaw: 0, sensorId: `${rig.equipment.id}-level`, capacity: 6, top: part.height })
  } else rig.outfeed = conveyor
  buildBridge(rig, part)
}

function buildBridge(rig: IndustrialRig, part: CellPart) {
  rig.bridges ??= new Map()
  const old = rig.bridges.get(part.id)
  if (old) { old.removeFromParent(); releaseGeometry(old); rig.bridges.delete(part.id) }
  const r = Math.hypot(part.position[0], part.position[2])
  if (r > 3.5 && rig.equipment.attributes?.CELL_DWG !== '1') {
    const path = transferGeometry(part, platformEdge(rig.equipment))
    const bridge = new PalletConveyor({ id: `${rig.equipment.id}-${part.id}-bridge`, name: 'Transferência', from: { x: path.ring[0], z: path.ring[2] }, to: { x: path.inner[0], z: path.inner[2] }, parent: rig.root, top: part.height })
    bridge.root.userData.partId = part.id
    rig.bridges.set(part.id, bridge.root)
  }
}

function releaseGeometry(root: THREE.Object3D) {
  root.traverse(o => { if (o instanceof THREE.Mesh && !o.geometry.userData.shared && !o.userData.shared) o.geometry.dispose(); if (o instanceof THREE.InstancedMesh) o.dispose() })
}

/** Moving a magazine/fence must not recreate the robot and thousands of GLB vertices. */
export function syncIndustrialParts(root: THREE.Object3D, e: Equipment, project?: Project) {
  syncTransferMark(root,e,project)
  const rig = rigs.get(root)
  if (!rig?.carousel) return
  rig.equipment = e
  rig.corridors = mosaicCorridors(e, project)
  const layout = cellLayout(e), wanted = new Set(layout.parts.map(p => p.id))
  for (const [id, obj] of rig.parts) if (!wanted.has(id)) {
    disposeIndustrial(obj); obj.removeFromParent(); releaseGeometry(obj)
    rig.parts.delete(id); rig.definitions?.delete(id)
  }
  for (const p of layout.parts) {
    const old = rig.definitions?.get(p.id), encoded = partKey(p, layout, rig.corridors)
    if (old === encoded) continue
    const obj = rig.parts.get(p.id), before = old && p.kind !== 'fence' ? JSON.parse(old) as CellPart : null
    if (obj && before?.length === p.length && before.height === p.height) {
      obj.position.fromArray(p.position); obj.rotation.y = p.yaw
      if (p.kind !== 'fence') buildBridge(rig, p)
      rig.definitions!.set(p.id, encoded)
    } else {
      if (obj) { disposeIndustrial(obj); obj.removeFromParent(); releaseGeometry(obj) }
      buildPart(rig, p, layout)
    }
    if (p.kind !== 'fence') {
      const key = p.kind === 'infeed' ? 'infeed' : 'outfeed', angle = transferGeometry(p).angle
      rig.instance.stations[key === 'infeed' ? 'load' : 'remove'].rotation.y += rig.carousel.stations[key] - angle
      rig.carousel.stations[key] = angle
    }
  }
}

export function disposeIndustrial(root: THREE.Object3D) {
  const inside = (o: THREE.Object3D) => { for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true; return false }
  for (const p of [...productBank.pallets]) if (inside(p.group)) p.dispose()
  for (const b of [...productBank.boxes]) if (inside(b.mesh)) b.dispose()
}

/** Esteira do kit Teknike (lona, tapete modular ou roletes) no mesmo referencial das demais: reta centrada na origem, curva com a entrada na origem e fluxo para +X. */
function buildKitConveyor(e: Equipment, extra: Record<string, unknown> = {}): THREE.Object3D {
  const type = (['belt', 'modular', 'roller'] as const).find(t => t === e.attributes?.KIT_TIPO) ?? 'belt'
  const width = e.params.width, top = e.params.height, rise = e.params.rise ?? 0
  const opts = { type, width, height: top, motor: true, motorCover: true, motorSide: 'right' as const, estop: false, guides: false, legSpacing: 2, ...extra, legs: false } // esteiras sempre sem pés (pedido do usuário, 2026-12-10)
  if (e.type === 'curve') {
    const r = e.params.radius, a = e.params.angle, sg = Math.sign(a)
    // um único arco, como nas demais curvas do projeto: começa na origem, de frente para +X, e vira para o lado de sg
    const path = new KitPath([[0, 0], [1, 0]], { height: top })
    path.segments = [{ kind: 'arc', s0: 0, len: r * Math.abs(a), cx: 0, cz: sg * r, r, sg, th1: 0, phi: a }]
    path.length = r * Math.abs(a); path.knots = [[0, top], [path.length, top]]
    return industrialAssets.kit!.createConveyor({ ...opts, path, motor: 'end' })
  }
  const sGeo = offsetGeometry(e)
  if (sGeo) {
    // esteira em S: dois arcos iguais e opostos (mesmo caminho das caixas em flowGraph.offsetLocal)
    const { L, d, r, th, sg } = sGeo, len = r * th, phi = sg * th
    const path = new KitPath([[0, 0], [1, 0]], { height: top })
    const A = [-L / 2, -d / 2], c2 = [-Math.sin(phi) * -sg * r, Math.cos(phi) * -sg * r]
    path.segments = [
      { kind: 'arc', s0: 0, len, cx: A[0], cz: A[1] + sg * r, r, sg, th1: 0, phi },
      { kind: 'arc', s0: len, len, cx: c2[0], cz: c2[1], r, sg: -sg, th1: phi, phi: -phi }
    ]
    path.length = 2 * len; path.knots = [[0, top], [path.length, top]]
    return industrialAssets.kit!.createConveyor({ ...opts, path, motor: 'end' })
  }
  const half = e.params.length / 2, m = extra.exitMiter as ExitMiter | null | undefined
  delete (opts as Record<string, unknown>).exitMiter
  // ponta de outra esteira encostada na lateral (T): abre o perfil daquele lado no trecho, para a caixa passar
  if (m || !Array.isArray(extra.frameGaps)) delete (opts as Record<string, unknown>).frameGaps
  if (m && !rise) {
    // saída de sorter (regra do kit): começa em correias com a ponta cortada em diagonal, rente à lateral do sorter,
    // e depois segue no tipo normal da esteira
    const ext = (width / 2 + 0.06) / m.tan, a = m.x0 - ext - 0.02, b = Math.min(half - 0.3, m.x0 + ext + 0.25)
    const main = industrialAssets.kit!.createConveyor({ ...opts, points: [[b, 0], [half, 0]] })
    main.add(industrialAssets.kit!.createConveyor({ ...opts, type: 'strips' as never, points: [[a, 0], [b, 0]], miterStart: { point: m.point, dir: m.dir }, motor: false, sensors: [] }))
    return main
  }
  return industrialAssets.kit!.createConveyor({ ...opts, points: [[-half, 0], [half, 0]], heights: rise ? [top, top + rise] : null })
}

type ExitMiter = { point: [number, number]; dir: [number, number]; x0: number; tan: number }
/** Esteira que sai pela lateral de um sorter (shoe/rodinhas): a reta da lateral do sorter no sistema local dela. */
export function sorterExitMiter(e: Equipment, project?: Project): ExitMiter | null {
  if (!project || e.type !== 'conveyor' || e.params.rise) return null
  let so: Equipment | undefined
  const own = e.connections?.find(c => c.pointId === 'in' && c.targetPointId?.startsWith('side'))
  if (own) so = project.equipment[own.targetId]
  if (!so) so = Object.values(project.equipment).find(q => q.connections?.some(c => c.targetId === e.id && c.targetPointId === 'in' && c.pointId.startsWith('side')))
  const geo = so && sorterGeometry(so)
  if (!so || !geo || geo.kind === 'POPUP') return null
  const sg = /_E$/i.test(so.attributes?.JUNCAO ?? '') ? -1 : 1, face = sg * (so.params.width / 2 + 0.055)
  const cs = Math.cos(so.yaw), ss = Math.sin(so.yaw), ce = Math.cos(e.yaw), se = Math.sin(e.yaw)
  const wx = so.position[0] + ss * face, wz = so.position[2] + cs * face            // ponto da lateral (x local 0)
  const dx = wx - e.position[0], dz = wz - e.position[2]
  const point: [number, number] = [ce * dx - se * dz, se * dx + ce * dz]
  const dir: [number, number] = [ce * cs - se * -ss, se * cs + ce * -ss]           // direção do sorter no local da esteira
  if (Math.abs(dir[1]) < 0.17) return null                                          // praticamente paralela: não é saída
  const x0 = point[0] - (point[1] / dir[1]) * dir[0], tan = Math.abs(dir[1] / dir[0] || 1e9)
  if (Math.abs(x0 + e.params.length / 2) > 0.6) return null                         // a entrada não está na lateral
  return { point, dir, x0, tan }
}
