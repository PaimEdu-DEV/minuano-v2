// PALETIZAÇÃO MANUAL — mesma operação do FabricaVirtual (src/conveyors/RejectStation.js), ligada ao layout:
//
//   Sorter (pop-up/shoe) marcado como INÍCIO: escolhe quais caixas vão para a manual (as desviadas ou as que
//   seguem reto) e quantas (1 a cada N).
//   Esteira marcada como COLETA MANUAL: as caixas passam por ela e podem ser pegas na mão; 2 paletes ficam ao
//   lado. Desktop/Caminhar: [E] pega a caixa mais próxima e [E] perto de um palete a coloca. VR: grip pega e,
//   soltando perto de um palete, coloca (senão volta para a esteira). Palete com 8 caixas fecha e some; entra
//   um vazio. Sem ninguém operando, um operador automático paletiza a cada 8 s (desligável).
//   Esteira marcada como FIM DA PALETIZAÇÃO MANUAL: as caixas param no fim dela, continuam pegáveis na mão e,
//   depois de 3 s paradas, saem da simulação.
//
// Atributos: sorter MANUAL_PAL = 'LATERAL' | 'RETO', MANUAL_CADA = N (padrão 2);
//            esteira MANUAL = 'COLETA' | 'FIM', MANUAL_LADO = 'E' | 'D' (paletes), MANUAL_AUTO = '0' (sem operador automático).
import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'
import { Pallet, tween, ease, boxTraffic } from './vendor/index.js'

export const MANUAL_PER_LAYER = 4      // 2 × 2 por camada
export const MANUAL_LAYERS = 2
export const MANUAL_CAPACITY = MANUAL_PER_LAYER * MANUAL_LAYERS
export const MANUAL_REACH = 3.0         // m: alcance para pegar/colocar
const AUTO_EVERY = 8                    // s: operador automático
export const FIM_WAIT = 3               // s: a caixa espera parada no fim antes de sumir
const PAD_GAP = 1.0                     // m: corredor entre a esteira e o palete (dá para passar)

export type ManualRole = 'COLETA' | 'FIM'
export const manualRole = (e?: Equipment): ManualRole | null => e?.attributes?.MANUAL === 'COLETA' || e?.attributes?.MANUAL === 'FIM' ? e.attributes.MANUAL : null
/** Sorter marcado como início da paletização manual: qual saída leva para lá. */
export const manualStart = (e?: Equipment): 'LATERAL' | 'RETO' | null => e?.attributes?.MANUAL_PAL === 'LATERAL' || e?.attributes?.MANUAL_PAL === 'RETO' ? e.attributes.MANUAL_PAL : null
export const manualEvery = (e?: Equipment) => Math.max(1, Math.round(Number(e?.attributes?.MANUAL_CADA) || 2))

/**
 * Decide se a n-ésima caixa (0, 1, 2…) que chega ao sorter sai pela lateral.
 * Sem marcação: meio a meio (rodízio), como sempre. Com início da manual: 1 a cada N vai para o lado escolhido.
 */
export function sorterSendsSide(e: Equipment, n: number, hasStraight: boolean): boolean {
  if (!hasStraight) return true
  const start = manualStart(e)
  if (!start) return n % 2 === 0
  const manual = n % manualEvery(e) === 0
  return start === 'LATERAL' ? manual : !manual
}

interface Pad { i: number; g: THREE.Group; pallet: any; boxes: any[]; closing: boolean }
interface Station { id: string; role: ManualRole; line: any; pads: Pad[]; auto: boolean; autoTimer: number }

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler()
const HOLD_DESKTOP = new THREE.Vector3(0, -0.32, -0.85), HOLD_HAND = new THREE.Vector3(0, -0.06, -0.2)

export class ManualPalletizing {
  readonly stations: Station[] = []
  readonly root = new THREE.Group()
  /** Quem está carregando o quê: 'desktop' | 'left' | 'right' → { caixa, objeto que segura }. */
  private carry = new Map<string, { b: any; holder: THREE.Object3D }>()
  private tasks: Generator<unknown, void, number>[] = []
  picked = 0
  placed = 0
  closed = 0
  discarded = 0

  constructor(project: Project, lines: Map<string, any>, parent: THREE.Object3D) {
    this.root.name = 'ManualPalletizing'; parent.add(this.root)
    for (const [id, line] of lines) {
      const e = project.equipment[id]
      const role = manualRole(e)
      if (role === 'FIM') { this.stations.push({ id, role, line, pads: [], auto: false, autoTimer: 0 }); continue }
      if (role !== 'COLETA') continue
      const L = line.path.length, side = e.attributes?.MANUAL_LADO === 'E' ? -1 : 1
      const off = (e.params.width ?? 0.6) / 2 + PAD_GAP + 0.5 // meia largura do palete (1,0 m) + corredor
      const pads = [0, 1].map(i => {
        const s = Math.max(0, Math.min(L, L / 2 + (i - 0.5) * 1.5)), p = line.path.getPose(s), th = p.theta
        // normal à direita do sentido do fluxo (vista de cima)
        const g = new THREE.Group()
        g.position.set(p.x - Math.sin(th) * off * side, 0, p.z + Math.cos(th) * off * side)
        g.rotation.y = -th
        this.root.add(g)
        const pad: Pad = { i, g, pallet: null, boxes: [], closing: false }
        this.newPallet(pad)
        return pad
      })
      this.stations.push({ id, role, line, pads, auto: e.attributes?.MANUAL_AUTO !== '0', autoTimer: 0 })
    }
  }

  get carrying() { return this.carry.size > 0 }

  private newPallet(pad: Pad) {
    const p = new Pallet()
    pad.g.add(p.group); p.group.position.set(0, 0, 0)
    pad.pallet = p; pad.boxes = []; pad.closing = false
  }

  /** Lugar n do palete (2 × 2 por camada; a de cima apoia na mais alta de baixo). */
  private slot(pad: Pad, n: number, b: any) {
    const layer = Math.floor(n / MANUAL_PER_LAYER), k = n % MANUAL_PER_LAYER
    let base = pad.pallet.height
    if (layer > 0) for (const q of pad.boxes.slice(0, MANUAL_PER_LAYER)) base = Math.max(base, pad.pallet.height + q.size[2])
    return new THREE.Vector3(k % 2 ? 0.3 : -0.3, base + b.size[2] / 2 + 0.002, k < 2 ? -0.25 : 0.25)
  }

  /** Caixa mais próxima de `at` numa esteira de coleta manual, até `reach` m. */
  private nearestBox(at: THREE.Vector3, reach = MANUAL_REACH) {
    let best: { st: Station; b: any } | null = null, bd = reach
    for (const st of this.stations) for (const b of st.line.boxes) {
      b.mesh.getWorldPosition(_v)
      const d = Math.hypot(_v.x - at.x, _v.z - at.z)
      if (d < bd) { bd = d; best = { st, b } }
    }
    return best
  }

  private nearestPad(at: THREE.Vector3, reach: number) {
    let best: Pad | null = null, bd = reach
    for (const st of this.stations) for (const pad of st.pads) {
      if (pad.closing || pad.boxes.length >= MANUAL_CAPACITY) continue
      pad.g.getWorldPosition(_w)
      const d = Math.hypot(_w.x - at.x, _w.z - at.z)
      if (d < bd) { bd = d; best = pad }
    }
    return best
  }

  /** O que [E] / gatilho faria agora (para a dica na tela). */
  hint(holder: THREE.Object3D, src = 'desktop'): string | null {
    holder.getWorldPosition(_v)
    if (this.carry.has(src)) return this.nearestPad(_v, MANUAL_REACH) ? '[E] colocar a caixa no palete' : '[E] devolver a caixa à esteira'
    return this.nearestBox(_v) ? '[E] pegar caixa (paletização manual)' : null
  }

  /** [E] / gatilho: pega se a mão está vazia; senão coloca no palete mais perto (ou devolve). */
  interact(holder: THREE.Object3D, src = 'desktop'): string | null {
    return this.carry.has(src) ? this.drop(src, MANUAL_REACH) : this.pick(holder, src)
  }

  pick(holder: THREE.Object3D, src = 'desktop'): string | null {
    if (this.carry.has(src)) return null
    holder.getWorldPosition(_v)
    const hit = this.nearestBox(_v)
    if (!hit) return null
    const { st, b } = hit
    st.line.boxes.splice(st.line.boxes.indexOf(b), 1)
    boxTraffic.remove(b); b.onConveyor = null
    this.root.attach(b.mesh)
    b.mesh.rotation.x = b.mesh.rotation.z = 0
    this.carry.set(src, { b, holder })
    this.picked++
    return 'Caixa na mão: [E] perto de um palete para colocar.'
  }

  /** Solta: no palete mais próximo (até `reach` m da mão); senão volta para a esteira. */
  drop(src = 'desktop', reach = 1.4): string | null {
    const c = this.carry.get(src)
    if (!c) return null
    c.b.mesh.getWorldPosition(_v)
    const pad = this.nearestPad(_v, reach)
    this.carry.delete(src)
    if (pad) { this.putOnPallet(c.b, pad, 0.35); this.placed++; return `Caixa no palete (${pad.boxes.length}/${MANUAL_CAPACITY}).` }
    this.returnToLine(c.b, _v)
    return 'Caixa devolvida à esteira.'
  }

  private returnToLine(b: any, at: THREE.Vector3) {
    let st: Station | null = null, bd = Infinity
    for (const s of this.stations) { if (s.role !== 'COLETA') continue; const p = s.line.path.getPose(0); const d = Math.hypot(p.x - at.x, p.z - at.z); if (d < bd) { bd = d; st = s } }
    if (st && st.line.canAccept(b)) { st.line.accept(b); return }
    const pad = this.stations.flatMap(s => s.pads).find(p => !p.closing && p.boxes.length < MANUAL_CAPACITY)
    if (pad) this.putOnPallet(b, pad, 0.4); else b.dispose()
  }

  private putOnPallet(b: any, pad: Pad, time: number) {
    const n = pad.boxes.length
    pad.boxes.push(b)
    pad.pallet.group.attach(b.mesh)
    b.mesh.scale.setScalar(1)
    const from = b.mesh.position.clone(), to = this.slot(pad, n, b), r0 = b.mesh.rotation.y
    b.mesh.rotation.x = 0; b.mesh.rotation.z = 0
    this.run(tween(time, (k: number) => { b.mesh.position.lerpVectors(from, to, k); b.mesh.rotation.y = r0 * (1 - k) }, ease.inOutSine))
    if (pad.boxes.length >= MANUAL_CAPACITY) this.run(this.close(pad))
  }

  /** Palete completo: fecha (some com as caixas) e um vazio cresce no lugar. */
  private *close(pad: Pad): Generator<unknown, void, number> {
    pad.closing = true
    let t = 0
    while (t < 1.2) t += yield
    const g = pad.pallet.group
    yield* tween(0.9, (k: number) => g.scale.setScalar(1 - k * 0.98), ease.inOutQuad)
    for (const b of pad.boxes) b.dispose()
    pad.pallet.dispose(); g.removeFromParent()
    this.closed++
    t = 0
    while (t < 0.8) t += yield
    this.newPallet(pad)
    pad.closing = true // só recebe caixas depois de crescer (caixa presa em escala reduzida ficaria gigante)
    const ng = pad.pallet.group
    yield* tween(0.5, (k: number) => ng.scale.setScalar(0.02 + k * 0.98), ease.outCubic)
    ng.scale.setScalar(1)
    pad.closing = false
  }

  private run(gen: Generator<unknown, void, number>) { gen.next(0); this.tasks.push(gen) }

  update(dt: number) {
    this.tasks = this.tasks.filter(t => !t.next(dt).done)
    // caixa na mão acompanha quem segura (câmera no desktop, controle no VR)
    for (const [src, { b, holder }] of this.carry) {
      holder.updateWorldMatrix(true, false)
      _v.copy(src === 'desktop' ? HOLD_DESKTOP : HOLD_HAND).applyMatrix4(holder.matrixWorld)
      this.root.worldToLocal(_v)
      b.mesh.position.copy(_v)
      holder.getWorldQuaternion(_q); _e.setFromQuaternion(_q, 'YXZ')
      b.mesh.rotation.set(0, _e.y, 0)
    }
    // fim: a caixa da frente para no batente, fica pegável e some depois de FIM_WAIT s parada
    for (const st of this.stations) {
      if (st.role !== 'FIM') continue
      const b = st.line.boxes[0]
      if (!b || b.s < st.line.endStop - st.line.extent(b, b.s) / 2 - 0.01) continue
      b._fimWait = (b._fimWait ?? 0) + dt
      if (b._fimWait < FIM_WAIT) continue
      st.line.takeFront(); this.root.attach(b.mesh)
      const g = b.mesh, s0 = g.scale.x
      this.run((function* () { yield* tween(0.25, (k: number) => g.scale.setScalar(s0 * (1 - k)), ease.inOutQuad); b.dispose() })())
      this.discarded++
    }
    // operador automático: ninguém carregando e já há caixa na coleta
    for (const st of this.stations) {
      if (st.role !== 'COLETA' || !st.auto || this.carry.size || !st.line.boxes.length) { st.autoTimer = 0; continue }
      st.autoTimer += dt
      if (st.autoTimer < AUTO_EVERY) continue
      st.autoTimer = 0
      const pad = st.pads.find(p => !p.closing && p.boxes.length < MANUAL_CAPACITY)
      const b = pad && st.line.takeFront()
      if (b) { this.putOnPallet(b, pad, 0.9); this.placed++ }
    }
  }

  stats() { return { picked: this.picked, placed: this.placed, palletsClosed: this.closed, discarded: this.discarded, carrying: this.carry.size } }

  dispose() {
    for (const { b } of this.carry.values()) b.dispose()
    this.carry.clear()
    for (const st of this.stations) for (const pad of st.pads) { for (const b of pad.boxes) b.dispose(); pad.pallet?.dispose() }
    this.root.removeFromParent()
  }
}
