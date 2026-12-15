import * as THREE from 'three'
import type { Equipment, Project, Vec3 } from '../shared/model'
import { cellLayout, transferGeometry,validLayer } from '../shared/palletizing'
import type { FlowGraph } from '../sim/flowGraph'
import type { RenderProduct } from '../sim/simulation'
import { localPoints, worldPoint } from '../renderer/connect'
import { disposeIndustrial, equipmentRig, tableJob, type IndustrialRig } from './equipment'
import { linkedCell, mosaicReach } from './kinematics'
import { PalletFlow, palletChain } from './palletFlow'
import { ForkliftFleet } from './forkliftFleet'
import { LayerCellController, Box, tween, wait, waitUntil, ease, angleDelta, materials, industrialConfig, palletConveyorOf } from './vendor/index.js'

const v = (a: Vec3) => new THREE.Vector3(...a)
const world = (e: Equipment, point: string) => worldPoint(e, localPoints(e).find(p => p.id === point)!)
const near = (a: Vec3, b: Vec3) => Math.hypot(...a.map((n, i) => n - b[i])) <= 0.2

/** Caminho até a primeira Robopac (null se não houver); o palete pode seguir depois dela — ver palletChain. */
export function palletRoute(project: Project, cell: Equipment): Equipment[] | null {
  const chain = palletChain(project, cell), i = chain.findIndex(e => e.type === 'robopac')
  return i < 0 ? null : chain.slice(0, i + 1)
}

/** Shared editor/player adapter: donor robot/gripper/table/wrapper controllers, layout-driven I/O. */
export class PalletizingSimulation {
  readonly root = new THREE.Group()
  readonly warnings: string[] = []
  readonly controllers: any[] = []
  private tables = new Map<string, { rig: IndustrialRig; queue: any[]; job: any; reserved: number }>()
  private exits = new Map<string, string>()
  private rigs = new Map<string, IndustrialRig>()
  private palletConveyors = new Set<any>()    // correntes andando com os paletes
  readonly flow: PalletFlow
  readonly fleet: ForkliftFleet

  constructor(private project: Project, objects: Map<string, THREE.Object3D>, graph: FlowGraph, parent: THREE.Object3D) {
    this.root.name = 'PalletizingSimulation'; parent.add(this.root)
    for (const [id, object] of objects) { const rig = equipmentRig(object); if (rig) this.rigs.set(id, rig) }
    for (const object of objects.values()) object.traverse(o => { const c = palletConveyorOf(o); if (c) this.palletConveyors.add(c) })
    for (const [id, rig] of this.rigs) if (rig.table) {
      const t = rig.table
      for (const box of t.slots.splice(0)) box.dispose()
      t.ready = false; t.job = null; t.res = { job: null, n: 0 }; t.sensor.setDetected(false)
      const state = { rig, queue: [] as any[], job: tableJob(rig.equipment), reserved: 0 }
      t.feed = { boxAtPick: () => state.queue[0], takeFront: () => state.queue.shift() }
      const originalTake = t.takeLayer.bind(t)
      t.takeLayer = () => { const layer = originalTake(); state.reserved = 0; return layer }
      this.tables.set(id, state)
      for (const node of graph.nodes.values()) {
        if (node.outgoing.length || node.kind !== 'box') continue
        const linked = rig.equipment.connections.some(c => c.pointId === 'in' && c.targetId === node.id && c.targetPointId === 'out')
        if (linked || near(node.exit.position, world(rig.equipment, 'in'))) this.exits.set(node.id, id)
      }
      if (![...this.exits.values()].includes(id)) this.warnings.push(`${rig.equipment.name}: conecte uma esteira à entrada do mosaico.`)
    }
    const wrappers = new Map([...this.rigs].filter(([, r]) => r.wrapper).map(([id, r]) => [id, { equipment: r.equipment, wrapper: r.wrapper }]))
    this.flow = new PalletFlow(project, wrappers, this.root)
    for (const rig of this.rigs.values()) if (rig.carousel) this.startCell(rig)
    this.fleet = new ForkliftFleet(project, objects, this.flow)
    this.warnings.push(...this.fleet.warnings)
  }

  skuForFeed(feed: string): string | undefined {
    const id = this.exits.get(feed)
    return id ? this.tables.get(id)?.job.product.sku : undefined
  }

  canAcceptBox(feed: string,box?:any): boolean | undefined {
    const id = this.exits.get(feed), state = id && this.tables.get(id)
    if (!state) return undefined
    if(box) {
      const e=state.rig.equipment,configured={...e,params:{...e.params,boxLength:box.size[0],boxWidth:box.size[1],boxHeight:box.size[2]}}
      if(!validLayer(configured))return false
      if(state.reserved&&box.size.some((s:number,i:number)=>Math.abs(s-state.job.product.size[i])>1e-6))return false
    }
    return !state.rig.table.ready && !state.rig.table.hold && state.reserved < state.job.capacity
  }

  acceptBox(feed: string, box: any): boolean {
    if (!this.canAcceptBox(feed,box)) return false
    const state = this.tables.get(this.exits.get(feed)!)!
    if(!state.reserved&&box.size.some((s:number,i:number)=>Math.abs(s-state.job.product.size[i])>1e-6)) {
      const e=state.rig.equipment
      state.job=tableJob({...e,params:{...e.params,boxLength:box.size[0],boxWidth:box.size[1],boxHeight:box.size[2]}})
    }
    if(!state.reserved)state.job={...state.job,product:{...state.job.product,sku:box.sku}}
    box.job = state.job; box.slotIndex = state.reserved++
    this.root.attach(box.mesh); state.queue.push(box)
    return true
  }

  readonly acceptExit = (product: RenderProduct): boolean | undefined => {
    const id = this.exits.get(product.node), state = id && this.tables.get(id)
    if (!state) return undefined
    const t = state.rig.table
    if (t.ready || t.hold || state.reserved >= state.job.capacity) return false
    const box = new Box(state.job.product.sku)
    box.mesh.position.fromArray(product.position); box.mesh.position.y += state.job.h / 2
    box.mesh.rotation.y = product.heading
    box.job = state.job; box.slotIndex = state.reserved++
    this.root.add(box.mesh); state.queue.push(box)
    return true
  }

  private startCell(rig: IndustrialRig) {
    const cellEquipment = rig.equipment
    const tables = [...this.tables.values()].filter(t => linkedCell(this.project, t.rig.equipment)?.id === cellEquipment.id)
    if (!tables.length) { this.warnings.push(`${cellEquipment.name}: robô parado — não há esteira de mosaico perto desta célula. Coloque uma da Biblioteca (Paletização) junto dela.`); return }
    if (tables.length > 1) this.warnings.push(`${cellEquipment.name}: há mais de um mosaico associado; usando ${tables[0].rig.equipment.name}.`)
    const table = tables[0].rig.equipment
    if (!mosaicReach(cellEquipment, table).reachable) { this.warnings.push(`${cellEquipment.name}: robô parado — ${table.name} está longe demais do robô. Selecione o mosaico e clique em "Trazer ao alcance do robô".`); return }
    // caminho do palete cheio: esteiras de paletes e Robopac, até a ponta (coleta da empilhadeira, exclusão ou acúmulo)
    const chain = palletChain(this.project, cellEquipment)
    if (!chain.length) this.warnings.push(`${cellEquipment.name}: conecte a saída de paletes à Robopac ou a uma esteira de paletes.`)
    const outfeed = cellLayout(cellEquipment).parts.find(p => p.kind === 'outfeed')!
    const pick = world(cellEquipment, 'out')
    const cell: any = { id: cellEquipment.id, root: this.root, estopLatched: false, robot: rig.robot, carousel: rig.carousel, pickTable: tables[0].rig.table, magazine: rig.magazine, infeed: rig.infeed, outfeed: rig.outfeed,
      def: { interleave: true, boxprint:true, scoopClearance: mosaicReach(cellEquipment, table).scoopClearance, safeTcpHeight: cellEquipment.position[1] + 4.3, pickTable: { approachYaw: mosaicReach(cellEquipment, table).approachYaw }, palletOutfeed: { pickupAt: { x: pick[0], z: pick[2] } }, fence: { minX: cellEquipment.position[0] - 4.8, maxX: cellEquipment.position[0] + 4.8, minZ: cellEquipment.position[2] - 4.8, maxZ: cellEquipment.position[2] + 4.8 } } }
    // Transfer interfaces remain those used by the donor CellController.
    cell.lateral = {
      canReceive: () => this.flow.canEnter(chain),
      reserve: () => this.flow.reserve(chain),
      accept: (pallet: any) => this.flow.send(pallet, chain)
    }
    const controller = new LayerCellController(cell)
    cell.controller = controller
    rig.carousel.cell=cell
    cell.controller=controller
    // Source interleaving/placement lock; the layout adapter only solves non-grid transfer angles.
    const sourceCarouselLoop=controller.carouselLoop.bind(controller)
    controller.carouselLoop=()=>[cell.carousel.stations.infeed,cell.carousel.stations.outfeed].every(a=>Math.abs((a-cell.carousel.stations.robot)/cell.carousel.step-Math.round((a-cell.carousel.stations.robot)/cell.carousel.step))<1e-6)?sourceCarouselLoop():this.carouselLoop(rig,controller)
    controller.start(); this.controllers.push(controller)
    rig.outfeed.top = outfeed.height
  }

  private *rotateTo(rig: IndustrialRig, pos: any, targetAngle: number): Generator<any, void, number> {
    const c = rig.carousel, from = c.rotation, amount=((targetAngle-c.worldAngleOf(pos))*c.direction%(2*Math.PI)+2*Math.PI)%(2*Math.PI),delta=-c.direction*amount
    c.isRotating = true
    yield* tween(Math.max(0.5, Math.abs(delta) / c.step * c.geom.indexDuration), (k: number) => c.setRotation(from + delta * k), ease.inOutCubic)
    c.setRotation(from + delta); c.indexCount+=Math.abs(delta)/c.step; c.isRotating = false
  }

  private *carouselLoop(rig: IndustrialRig, controller: any): Generator<any, void, number> {
    const car = rig.carousel
    controller.indexLog=[]
    while (true) {
      yield* waitUntil(()=>controller.canIndex())
      controller.servicePorts()
      if(controller.canIndex()) {
        const reason=controller.rotationReason()
        if(reason){const pos=car.palletPositions.find((p:any)=>p.id===reason.position),target=car.stations[reason.reason];controller.indexLog.push({...reason,time:controller.time});yield* this.rotateTo(rig,pos,target);controller.servicePorts()}
      }
      yield* wait(.05)
    }
  }

  /**
   * Início adiantado: a linha já começa "rodando há um tempo". Os paletes do carrossel vêm carregados em níveis
   * diferentes (um cheio, pronto para sair para a Robopac, e os outros a 3/4, 1/2 e 1/4), em vez de vazios.
   * Chame antes do primeiro step.
   */
  prefill() {
    for (const controller of this.controllers) {
      const cell = controller.cell, state = [...this.tables.values()].find(t => t.rig.table === cell.pickTable)
      if (!state) continue
      const job = state.job, per = job.capacity, layers = job.palletPattern.layers
      const positions = cell.carousel.palletPositions.filter((p: any) => p.pallet && !p.pallet.loadCount)
      const levels = [layers, layers - 1, Math.ceil(layers / 2), 1]
      positions.slice(0, levels.length).forEach((p: any, i: number) => {
        const pallet = p.pallet, n = Math.max(0, Math.min(layers, levels[i]))
        if (!n) return
        pallet.assignSku(job.product.sku, job.palletPattern); pallet.product = job.product
        pallet.fill(n * per)
        pallet.lastLayerAt = -n; pallet.warm = true   // carregados recebem as próximas camadas primeiro (o mais cheio antes): completam logo
      })
    }
  }

  step(dt: number) {
    // Bound generator steps identically in editor/player, also after a long background frame.
    for (let remaining = Math.min(dt, 1); remaining > 1e-9;) {
      const step = Math.min(1 / 60, remaining); remaining -= step
      for (const state of this.tables.values()) state.rig.table.update(step, true)
      for (const controller of this.controllers) controller.update(step)
      for (const rig of this.rigs.values()) if (rig.wrapper) {
        rig.wrapper.update(step)
        if (!rig.wrapper.busy && this.flow.isWrapperReserved(rig.equipment.id)) rig.wrapper.spinRollers(step)
      }
      const travel = industrialConfig.conveyor.speed * step
      const rollerMap = materials.rollerMaterial().map, beltMap = materials.beltMaterial().map
      if (rollerMap) rollerMap.offset.x += travel / (Math.PI * industrialConfig.conveyor.rollerDiameter)
      if (beltMap) beltMap.offset.y -= travel
      this.flow.step(step)
      this.fleet.step(step)
      for (const c of this.palletConveyors) c.update(step)
    }
  }

  stats() { return { layers: this.controllers.reduce((n, c) => n + c.cell.robot.layers, 0), pallets: this.controllers.reduce((n, c) => n + c.palletsProduced, 0), wrapped: [...this.rigs.values()].reduce((n, r) => n + (r.wrapper?.cycles ?? 0), 0), forklift: this.fleet.stats().delivered, removed: this.flow.disposed } }
  dispose() { this.fleet.dispose(); this.flow.dispose(); disposeIndustrial(this.root); this.root.removeFromParent(); this.controllers.length = 0 }
}
