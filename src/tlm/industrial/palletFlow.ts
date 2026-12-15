import * as THREE from 'three'
import type { Equipment, Project, Vec3 } from '../shared/model'
import { localPoints, worldPoint } from '../renderer/connect'
import { tween, wait, waitUntil, ease, Pallet } from './vendor/index.js'
import { isPalletConveyor } from './vehicleRoute'

const world = (e: Equipment, point: string) => worldPoint(e, localPoints(e).find(p => p.id === point)!)
const near = (a: Vec3, b: Vec3) => Math.hypot(...a.map((n, i) => n - b[i])) <= 0.2
const v = (a: Vec3) => new THREE.Vector3(...a)
const SPEED = 0.25                 // m/s, roletes de palete (igual ao transporte carrossel → Robopac)
export const PALLET_PITCH = 1.3    // m entre paletes acumulados numa esteira
export const DEFAULT_DELETE_AFTER = 20

/** Ids marcados numa esteira de paletes (attributes.PAL_COLETA / PAL_DEPOSITO = "1" ou "1,2"). */
export const markedIds = (e: Equipment, key: 'PAL_COLETA' | 'PAL_DEPOSITO') => (e.attributes?.[key] ?? '').split(',').map(s => s.trim()).filter(Boolean)
export const deletesPallets = (e: Equipment) => e.attributes?.PAL_EXCLUIR === '1'
/** Esteira que cria paletes cheios sozinha (para testar a empilhadeira sem carrossel/Robopac). */
export const generatesPallets = (e: Equipment) => e.attributes?.PAL_GERAR === '1'
export const DEFAULT_SPAWN_EVERY = 30

/** Alguma peça (carrossel, Robopac ou outra esteira de paletes) manda paletes para `e`? */
export function hasPalletSource(project: Project, e: Equipment) {
  return Object.values(project.equipment).some(src => src.id !== e.id && !src.hidden && (src.type === 'carousel' || src.type === 'robopac' || isPalletConveyor(src)) && palletChain(project, src)[0]?.id === e.id)
}

/** Próxima peça de palete depois de `e` (saída → entrada, gravada ou encostada): esteira de paletes ou Robopac. */
function nextPallet(project: Project, e: Equipment, seen: Set<string>): Equipment | undefined {
  for (const target of Object.values(project.equipment)) {
    if (seen.has(target.id) || target.hidden || !(target.type === 'robopac' || isPalletConveyor(target))) continue
    const linked = e.connections.some(c => c.pointId === 'out' && c.targetId === target.id && c.targetPointId === 'in')
    if (linked || near(world(e, 'out'), world(target, 'in'))) return target
  }
}

/** Caminho do palete a partir da saída de `from`: esteiras de paletes e Robopac encadeadas até a última peça. */
export function palletChain(project: Project, from: Equipment): Equipment[] {
  const chain: Equipment[] = [], seen = new Set([from.id])
  for (let e = nextPallet(project, from, seen); e; e = nextPallet(project, e, seen)) { seen.add(e.id); chain.push(e) }
  return chain
}

/** Ponta final de uma esteira de paletes: fila de paletes parados no fim (coleta, exclusão ou só acúmulo). */
export class PalletStation {
  readonly items: { pallet: any; t: number; arrived: boolean; claimed: boolean; since: number }[] = []
  reserved = 0
  constructor(readonly e: Equipment, private clock: () => number) {}
  get capacity() { return Math.max(1, Math.floor((this.e.params.length + 0.1) / PALLET_PITCH)) }
  hasRoom() { return this.items.length + this.reserved < this.capacity }
  get out() { return v(world(this.e, 'out')) }
  get dir() { return new THREE.Vector3(Math.cos(this.e.yaw), 0, -Math.sin(this.e.yaw)) }
  /** Centro do palete na vaga k (0 = na ponta, com 5 cm de folga para fora da esteira). */
  slot(k: number) { return this.out.addScaledVector(this.dir, -(0.65 + k * PALLET_PITCH)) }
  arrive(pallet: any) { this.reserved = Math.max(0, this.reserved - 1); this.items.push({ pallet, t: 0, arrived: false, claimed: false, since: this.clock() }) }
  /** Palete da ponta, parado e livre, pronto para a empilhadeira. */
  front() { const f = this.items[0]; return f && f.arrived && !f.claimed ? f : null }
  take(item: PalletStation['items'][number]) { this.items.splice(this.items.indexOf(item), 1); return item.pallet }
  /** Gerador: cria um palete cheio na entrada a cada `palletSpawnEvery` s, quando há vaga e a entrada está livre. */
  private spawnT = Infinity
  spawn(dt: number, root: THREE.Object3D) {
    if (!generatesPallets(this.e)) return
    const every = Number(this.e.params.palletSpawnEvery) > 0 ? Number(this.e.params.palletSpawnEvery) : DEFAULT_SPAWN_EVERY
    this.spawnT += dt
    const last = this.items.at(-1), entryFree = !last || last.pallet.group.position.distanceTo(this.entry) > PALLET_PITCH - 0.05
    if (this.spawnT < every || !this.hasRoom() || !entryFree) return
    this.spawnT = 0
    const pallet = new Pallet({ sku: 'SKU-T' }); pallet.fill(pallet.capacity)
    root.add(pallet.group); pallet.group.position.copy(this.entry); pallet.group.rotation.y = this.e.yaw
    this.reserved++; this.arrive(pallet)
  }
  /** Centro do palete logo depois da ponta de entrada. */
  get entry() { return v(world(this.e, 'in')).addScaledVector(this.dir, 0.65) }
  update(dt: number) {
    const after = Number(this.e.params.palletDeleteAfter) > 0 ? Number(this.e.params.palletDeleteAfter) : DEFAULT_DELETE_AFTER
    this.items.forEach((it, k) => {
      const target = this.slot(k), p = it.pallet.group.position, d = target.distanceTo(p)
      if (!it.claimed && d > 1e-3) p.addScaledVector(target.clone().sub(p), Math.min(1, SPEED * dt / d))
      it.arrived = d <= 0.01
      if (k === 0 && it.arrived && !it.claimed && deletesPallets(this.e) && (it.t += dt) >= after) { it.pallet.dispose(); this.items.shift() }
    })
  }
}

type Wrapper = { equipment: Equipment; wrapper: any }

/** Paletes andando pelas esteiras de paletes: carrossel → (Robopac) → ponta final; depósitos da empilhadeira. */
export class PalletFlow {
  readonly stations = new Map<string, PalletStation>()
  private tasks: Generator<any, any, number>[] = []
  private reservations = new Set<string>()
  private chains = new Map<string, Equipment[]>()     // esteira → peças ligadas depois dela (para passar o palete adiante)
  time = 0
  disposed = 0

  constructor(private project: Project, private wrappers: Map<string, Wrapper>, readonly root: THREE.Object3D) {
    for (const e of Object.values(project.equipment)) if (isPalletConveyor(e) && !e.hidden) {
      this.stations.set(e.id, new PalletStation(e, () => this.time))
      this.chains.set(e.id, palletChain(project, e))
    }
  }

  /** Estação na ponta do caminho (a última esteira); null quando o caminho termina na Robopac. */
  terminal(chain: Equipment[]) { const last = chain.at(-1); return last && last.type !== 'robopac' ? this.stations.get(last.id) ?? null : null }

  /** Cabe mais um palete nesse caminho? Robopac livre e vaga na ponta. */
  canEnter(chain: Equipment[]) {
    if (!chain.length) return false
    const station = this.terminal(chain)
    for (const e of chain) if (e.type === 'robopac') { const w = this.wrappers.get(e.id); if (!w?.wrapper || w.wrapper.busy || this.reservations.has(e.id)) return false }
    return !station || station.hasRoom()
  }
  reserve(chain: Equipment[]) {
    for (const e of chain) if (e.type === 'robopac') this.reservations.add(e.id)
    const station = this.terminal(chain); if (station) station.reserved++
  }
  /** Palete entra no caminho (já reservado). `placed`: largado pela empilhadeira em cima da primeira esteira. */
  send(pallet: any, chain: Equipment[], placed = false) {
    const task = this.carry(pallet, chain, placed); task.next(0); this.tasks.push(task)
  }

  isWrapperReserved(id: string) { return this.reservations.has(id) }

  private *move(pallet: any, target: THREE.Vector3): Generator<any, void, number> {
    const from = pallet.group.position.clone(), distance = from.distanceTo(target)
    yield* tween(Math.max(0.1, distance / SPEED), (k: number) => pallet.group.position.lerpVectors(from, target, k), ease.inOutSine)
  }

  private *carry(pallet: any, chain: Equipment[], placed: boolean): Generator<any, void, number> {
    for (let i = 0; i < chain.length; i++) {
      const e = chain[i], last = i === chain.length - 1
      if (e.type === 'robopac') {
        const rig = this.wrappers.get(e.id)!
        yield* this.move(pallet, v(world(e, 'in')))
        yield* this.move(pallet, new THREE.Vector3(e.position[0], e.position[1] + e.params.height, e.position[2]))
        rig.wrapper.start(pallet)
        yield* waitUntil(() => !rig.wrapper.busy)
        if (last) {
          // Robopac no fim da linha (como antes): sai 1,4 m e some
          const out = v(world(e, 'out')).add(new THREE.Vector3(1.4, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), e.yaw))
          yield* this.move(pallet, out)
          this.reservations.delete(e.id)
          yield* wait(2); pallet.dispose(); this.disposed++
          return
        }
        yield* this.move(pallet, v(world(e, 'out')))
        this.reservations.delete(e.id)
        continue
      }
      if (!(placed && i === 0)) yield* this.move(pallet, v(world(e, 'in')))
      if (last) { this.stations.get(e.id)!.arrive(pallet); return }
      yield* this.move(pallet, v(world(e, 'out')))
    }
  }

  step(dt: number) {
    this.time += dt
    this.tasks = this.tasks.filter(task => !task.next(dt).done)
    for (const s of this.stations.values()) {
      s.spawn(dt, this.root)
      // tudo ligado anda: o palete parado na ponta segue para a próxima peça (esteira, Robopac…), menos na coleta da KUKA
      const chain = this.chains.get(s.e.id)!, it = s.front()
      if (it && chain.length && !markedIds(s.e, 'PAL_COLETA').length && this.canEnter(chain)) {
        s.take(it); this.reserve(chain); this.send(it.pallet, chain)
      }
      const before = s.items.length
      s.update(dt)
      this.disposed += before - s.items.length
    }
  }

  dispose() {
    for (const s of this.stations.values()) for (const it of s.items) it.pallet.dispose()
    this.tasks.length = 0
  }
}
