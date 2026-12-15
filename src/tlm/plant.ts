// Planta do Teknike Layout Manager dentro do casco da Vibra: as mesmas peças, simulação de caixas,
// mezanino, túnel e paletização que o TLM exporta (src/player/main.ts), sem câmera/renderer/controles —
// esses ficam com a Vibra (andar, VR, menu, sala de controle).
import * as THREE from 'three'
import { buildEquipment } from './renderer/equipment3d'
import { loadProjectModels } from './renderer/model3d'
import { buildFactory } from './renderer/building'
import { walkPlans, buildMezzanines, type MezzaninePlan } from './industrial/mezzanine'
import { inside as inOBB, type OBB } from './industrial/mezzanineHanging'
import { loadPavilionLogo } from './industrial/miudos/Pavilion.js'
import { buildFlowGraph } from './sim/flowGraph'
import { inferLinks } from './renderer/connect'
import { LayoutTransport } from './industrial/transport'
import { warmStart } from './industrial/warmStart'
import { parseScenario } from './player/scenario'
import { batchEquipment } from './player/batch'
import { WalkSpace } from './player/navigation'
import { equipmentFootprints, type Footprint } from './player/walkObstacles'
import { initProductBank, loadIndustrialAssets, updateProducts } from './industrial/assets'
import { PalletizingSimulation } from './industrial/simulation'
import type { Project } from './shared/model'

export interface TlmPlant {
  project: Project
  bounds: THREE.Box3
  /** chão andável e mezanino: interface do terreno da Vibra (DesktopControls.terrain / VR) */
  terrain: { resolveMove(p: { x: number; y: number; z: number }, next: { x: number; z: number }, radius?: number, cols?: unknown): { x: number; y: number; z: number }; teleportSurfaces(): unknown[]; baseAt(x: number, z: number): number }
  /** obstáculos do chão (para colisores/teleporte da Vibra) */
  groundFootprints: Footprint[]
  spawn: { x: number; z: number; lookAt: { x: number; y: number; z: number } }
  teleportPoints: { id: string; name: string; x: number; z: number; lookAt: { x: number; y: number; z: number } }[]
  sim: LayoutTransport
  palletSim: PalletizingSimulation
  update(dt: number): void
  /** desenho das caixas, depois de a cena atualizar as matrizes (uma vez por quadro) */
  afterFrame(): void
  stats(): { products: number; pallets: number; layers: number; warnings: string[] }
  interact(camera: THREE.Object3D): string | null
}

/** Carrega `plant.json` (cenário exportado do TLM) e monta tudo na cena. */
export async function buildTlmPlant(scene: THREE.Scene, url: string): Promise<TlmPlant> {
  const response = await fetch(url, { cache: 'no-cache' })
  if (!response.ok) throw new Error('plant.json ausente. Exporte o layout de novo pelo TLM.')
  const scenario = parseScenario(await response.json())
  const project = inferLinks(scenario.project)
  await loadIndustrialAssets()
  await loadProjectModels(project)
  initProductBank(scene)
  const graph = buildFlowGraph(project), original = new THREE.Group(), bounds = new THREE.Box3()
  const hidden = new Set<string>(), queue = [{ id: project.rootId, hidden: false }]
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i], obj = project.groups[item.id] ?? project.equipment[item.id], off = item.hidden || obj.hidden
    if (off) hidden.add(item.id)
    if ('children' in obj) for (const id of obj.children) queue.push({ id, hidden: off })
  }
  const visible = Object.values(project.equipment).filter(e => !hidden.has(e.id))
  const objects = new Map<string, THREE.Object3D>(), built = new Map<string, THREE.Object3D>()
  for (const e of visible) {
    const group = buildEquipment(e, true, project); group.position.fromArray(e.position); group.rotation.y = e.yaw; group.updateMatrixWorld(true)
    bounds.union(new THREE.Box3().setFromObject(group))
    built.set(e.id, group)
    if (['carousel', 'mosaic', 'robopac', 'vehicle'].includes(e.type) || e.attributes?.SORTER) { scene.add(group); objects.set(e.id, group) }
    else original.add(group)
  }
  if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 3, 5))
  const footprints = equipmentFootprints(visible, id => built.get(id))
  scene.add(batchEquipment(original))
  const mezz = buildMezzanines(visible)
  if (mezz) scene.add(mezz)
  if (scenario.building) {
    await loadPavilionLogo()
    scene.add(buildFactory({ minX: bounds.min.x, maxX: bounds.max.x, minZ: bounds.min.z, maxZ: bounds.max.z, topY: bounds.max.y }))
  }
  const plans = walkPlans(visible)
  const space = new WalkSpace(bounds.clone().expandByScalar(5.5), [], footprints.map(f => ({ ...f })), plans)
  const palletSim = new PalletizingSimulation(project, objects, graph, scene)
  const sim = new LayoutTransport(project, graph, scene, palletSim, objects)
  warmStart(scene, sim, palletSim)

  // caixas: instâncias, como no player do TLM
  const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.25, 0.3).translate(0, 0.125, 0), new THREE.MeshStandardMaterial({ color: 0xb98a52, roughness: 0.85 }), 1000)
  const hanging = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.17, 0.8, 4, 10).translate(0, -1.53, 0), new THREE.MeshStandardMaterial({ color: 0xe3a594, roughness: 0.6 }), 1000)
  boxes.count = hanging.count = 0; boxes.frustumCulled = hanging.frustumCulled = false
  boxes.instanceMatrix.setUsage(THREE.DynamicDrawUsage); hanging.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  boxes.name = 'tlm-boxes'; hanging.name = 'tlm-hanging'
  scene.add(boxes, hanging)
  const pose = new THREE.Object3D()

  const center = bounds.getCenter(new THREE.Vector3())
  const terrain = {
    // p.y = pés (Vibra); a WalkSpace do TLM decide a altura (chão, escada, mezanino) e as colisões
    resolveMove(p: { x: number; y: number; z: number }, next: { x: number; z: number }) {
      space.feet = p.y
      const q = new THREE.Vector3(p.x, p.y, p.z)
      space.move(q, next.x - p.x, next.z - p.z)
      return { x: q.x, y: space.feet, z: q.z }
    },
    teleportSurfaces() { return surfacesOf(plans, space) },
    baseAt(x: number, z: number) { return plans.some(p => (p.strips ?? []).some(o => inOBB(o, x, z))) ? plans[0].height : 0 },
  }
  // pontos de teleporte: começo de cada linha (origens de caixas), mezanino e visão geral
  const teleportPoints: TlmPlant['teleportPoints'] = []
  const origins = sim.graph.sources.map(id => project.equipment[id]).filter(Boolean)
  origins.slice(0, 6).forEach((e, i) => teleportPoints.push({ id: `origem-${i + 1}`, name: `Origem ${i + 1}`, x: e.position[0] + 2, z: e.position[2] + 2, lookAt: { x: e.position[0], y: 1, z: e.position[2] } }))
  for (const p of plans) for (const s of (p.ostairs ?? []).slice(0, 1)) teleportPoints.push({ id: 'mezanino', name: 'Escada do mezanino', x: s.cx - s.ux * (s.hl + 1.2), z: s.cz - s.uz * (s.hl + 1.2), lookAt: { x: s.cx, y: 1.5, z: s.cz } })
  // começa ao pé da escada do mezanino (se houver): não precisa atravessar o galpão a pé
  const stair = teleportPoints.find(t => t.id === 'mezanino')
  const spawn = stair ? { x: stair.x, z: stair.z, lookAt: stair.lookAt } : { x: bounds.min.x - 2, z: bounds.max.z + 2, lookAt: { x: center.x, y: 1.5, z: center.z } }
  teleportPoints.unshift({ id: 'entrada', name: 'Entrada', ...spawn })

  return {
    project, bounds, terrain, spawn, teleportPoints, sim, palletSim,
    groundFootprints: footprints.filter(f => (f.bottom ?? 0) < 1.85 && (f.top ?? 99) > 0.15),
    update(dt: number) {
      sim.step(dt); palletSim.step(dt)
    },
    afterFrame() {
      updateProducts(scene)
      let nb = 0, nh = 0
      for (const p of sim.products()) {
        pose.position.fromArray(p.position); pose.rotation.set(0, p.heading, 0); pose.updateMatrix()
        if (p.kind === 'hanging') hanging.setMatrixAt(nh++, pose.matrix)
        else boxes.setMatrixAt(nb++, pose.matrix)
      }
      boxes.count = nb; hanging.count = nh; boxes.instanceMatrix.needsUpdate = hanging.instanceMatrix.needsUpdate = true
      boxes.updateMatrixWorld(); hanging.updateMatrixWorld()
    },
    stats() { const s = palletSim.stats(); return { products: sim.stats().active, pallets: s.wrapped, layers: s.layers, warnings: [...palletSim.warnings, ...sim.warnings] } },
    interact(camera: THREE.Object3D) { return sim.manual.interact(camera as THREE.Camera) },
  }
}

/** Superfícies de teleporte no formato da Vibra (TeleportSystem): pisos planos e rampas das escadas. */
function surfacesOf(plans: MezzaninePlan[], space: WalkSpace) {
  const out: unknown[] = []
  for (const p of plans) {
    const H = p.height
    const flats: OBB[] = [...(p.strips ?? [])]
    for (const r of [...p.decks, ...p.walkways]) flats.push({ cx: (r.minX + r.maxX) / 2, cz: (r.minZ + r.maxZ) / 2, ux: 1, uz: 0, hl: (r.maxX - r.minX) / 2, hw: (r.maxZ - r.minZ) / 2 })
    out.push({ y: H, contains: (x: number, z: number) => flats.some(o => inOBB(o, x, z)), walkable: (x: number, z: number) => space.levelAt(x, z, H) === H })
    for (const s of p.ostairs ?? []) out.push({ heightAt: (x: number, z: number) => inOBB(s, x, z) ? H * Math.min(1, Math.max(0, ((x - s.cx) * s.ux + (z - s.cz) * s.uz + s.hl) / (2 * s.hl))) : null, walkable: () => true })
  }
  return out
}
