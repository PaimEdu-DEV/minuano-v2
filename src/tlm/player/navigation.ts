import * as THREE from 'three'
import { PLAYER, Walker, keyInput } from './walker'
import { blocksAt, equipmentFootprints, hitsFootprint, type Footprint } from './walkObstacles'
import type { Equipment } from '../shared/model'
import { walkPlans, type MezzaninePlan } from '../industrial/mezzanine'
import { inside as inOBB, type OBB } from '../industrial/mezzanineHanging'

const STEP = 0.35   // desnível vencido num passo (degrau / rampa da escada), como no VibraFoods3D
/** Região onde dá para pisar: retângulo girado e a altura do piso em cada ponto (plano ou rampa de escada). */
interface Region { o: OBB; h: (x: number, z: number) => number; stair: boolean }
const rectOBB = (r: { minX: number; maxX: number; minZ: number; maxZ: number }): OBB => ({ cx: (r.minX + r.maxX) / 2, cz: (r.minZ + r.maxZ) / 2, ux: 1, uz: 0, hl: (r.maxX - r.minX) / 2, hw: (r.maxZ - r.minZ) / 2 })
/** Regiões do mezanino: pisos planos (passarelas, decks, faixas) e rampas equivalentes às escadas. */
function regionsOf(plans: MezzaninePlan[]): Region[] {
  const out: Region[] = []
  for (const p of plans) {
    const H = p.height, flat = () => H
    for (const r of [...p.decks, ...p.walkways]) out.push({ o: rectOBB(r), h: flat, stair: false })
    for (const o of p.strips ?? []) out.push({ o, h: flat, stair: false })
    for (const s of p.stairs) {
      const o = rectOBB(s), len = s.axis === 'x' ? s.maxX - s.minX : s.maxZ - s.minZ
      const t = (x: number, z: number) => { const u = s.axis === 'x' ? x : z, foot = s.bottom === 'max' ? (s.axis === 'x' ? s.maxX : s.maxZ) : (s.axis === 'x' ? s.minX : s.minZ); return Math.abs(u - foot) / len }
      out.push({ o, h: (x, z) => H * Math.min(1, Math.max(0, t(x, z))), stair: true })
    }
    for (const s of p.ostairs ?? []) out.push({ o: s, h: (x, z) => H * Math.min(1, Math.max(0, ((x - s.cx) * s.ux + (z - s.cz) * s.uz + s.hl) / (2 * s.hl))), stair: true })
  }
  return out
}

/** Conservative world AABBs for floor equipment; overhead rails are excluded.
 * Axis-separated swept substeps avoid walking through narrow conveyors.
 */
export class WalkSpace {
  /** altura dos pés (0 = piso do galpão; no mezanino, a altura do piso dele) */
  feet = 0
  private regions: Region[]
  /**
   * @param plans mezaninos (passarelas e escadas onde dá para subir)
   * @param eye   quanto o ponto movido está acima dos pés (câmera do editor: altura dos olhos; rig do player: 0)
   */
  constructor(readonly bounds: THREE.Box3, readonly obstacles: THREE.Box3[], readonly footprints: Footprint[] = [], plans: MezzaninePlan[] = [], readonly eye = 0) {
    this.regions = regionsOf(plans)
    for (const p of plans) for (const c of p.columns) this.footprints.push({ cx: c.x, cz: c.z, ux: 1, uz: 0, hl: 0.08, hw: 0.08, bottom: 0, top: p.height })
  }
  /** Altura dos pés ao pisar em (x, z) vindo da altura `feet`; null = não dá (beirada, lateral de escada, parede). */
  levelAt(x: number, z: number, feet = this.feet): number | null {
    const r = PLAYER.radius
    if (x < this.bounds.min.x + r || x > this.bounds.max.x - r || z < this.bounds.min.z + r || z > this.bounds.max.z - r) return null
    let best: number | null = null, stairBody = false
    for (const g of this.regions) {
      if (!inOBB(g.o, x, z)) continue
      const h = g.h(x, z)
      if (Math.abs(h - feet) <= STEP) { if (best === null || h > best) best = h }
      else if (g.stair && h > feet) stairBody = true
    }
    // no chão: anda normalmente (por baixo do mezanino também), menos através do corpo de uma escada
    if (best === null && feet <= STEP && !stairBody) best = 0
    if (best === null) return null
    const lvl = best
    if (this.obstacles.some(b => x > b.min.x - r && x < b.max.x + r && z > b.min.z - r && z < b.max.z + r)) return null
    if (this.footprints.some(f => blocksAt(f, lvl) && hitsFootprint(f, x, z, r))) return null
    return lvl
  }
  allowed(x: number, z: number): boolean { return this.levelAt(x, z) !== null }
  move(p: THREE.Vector3, dx: number, dz: number) {
    // começou dentro de algo (ex.: equipamento movido para cima do personagem): deixa sair andando
    if (this.levelAt(p.x, p.z) === null) { p.x += dx; p.z += dz; return }
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.1))
    for (let i = 0; i < steps; i++) {
      let h = this.levelAt(p.x + dx / steps, p.z)
      if (h !== null) { p.x += dx / steps; this.feet = h }
      h = this.levelAt(p.x, p.z + dz / steps)
      if (h !== null) { p.z += dz / steps; this.feet = h }
    }
    if (this.regions.length) p.y = this.feet + this.eye
  }
}

/** Área de caminhada: interior do galpão e a forma real dos equipamentos que ocupam a altura do corpo. */
export function walkSpaceFor(bounds: THREE.Box3, equipment: Equipment[], objectOf: (id: string) => THREE.Object3D | undefined, eye = 0): WalkSpace {
  return new WalkSpace(bounds, [], equipmentFootprints(equipment, objectOf), walkPlans(equipment), eye)
}

export function navigation(camera: THREE.PerspectiveCamera, rig: THREE.Group, canvas: HTMLCanvasElement, space: WalkSpace) {
  const keys = new Set<string>(), euler = new THREE.Euler(0, 0, 0, 'YXZ')
  const stick = { x: 0, y: 0 }, joystick = document.querySelector<HTMLElement>('#joystick')!
  let look: { id: number; x: number; y: number } | null = null
  const rotate = (dx: number, dy: number) => {
    euler.setFromQuaternion(camera.quaternion, 'YXZ'); euler.y -= dx * 0.0025
    euler.x = THREE.MathUtils.clamp(euler.x - dy * 0.0025, -1.45, 1.45); camera.quaternion.setFromEuler(euler)
  }
  document.addEventListener('keydown', ev => { if (/^(Key[WASD]|Arrow\w+|Shift\w+)$/.test(ev.code)) { keys.add(ev.code); ev.preventDefault() } })
  document.addEventListener('keyup', ev => keys.delete(ev.code))
  window.addEventListener('blur', () => { keys.clear(); stick.x = stick.y = 0 })
  document.addEventListener('mousemove', ev => { if (document.pointerLockElement === canvas) rotate(ev.movementX, ev.movementY) })
  document.querySelector('#walk')!.addEventListener('click', () => {
    if (matchMedia('(pointer: fine)').matches) void canvas.requestPointerLock()?.catch(() => {
      document.querySelector('#status')!.textContent = 'Clique na cena para capturar o mouse. Esc libera.'
    })
  })
  canvas.addEventListener('click', () => { if (matchMedia('(pointer: fine)').matches && !document.pointerLockElement) void canvas.requestPointerLock()?.catch(() => {}) })
  canvas.addEventListener('pointerdown', ev => {
    if (ev.pointerType === 'mouse') return
    look = { id: ev.pointerId, x: ev.clientX, y: ev.clientY }; canvas.setPointerCapture(ev.pointerId)
  })
  canvas.addEventListener('pointermove', ev => {
    if (look?.id !== ev.pointerId) return
    rotate(ev.clientX - look.x, ev.clientY - look.y); look.x = ev.clientX; look.y = ev.clientY
  })
  const endLook = () => { look = null }
  canvas.addEventListener('pointerup', endLook); canvas.addEventListener('pointercancel', endLook)
  const updateStick = (ev: PointerEvent) => {
    const b = joystick.getBoundingClientRect(), dx = (ev.clientX - b.left - b.width / 2) / 45, dy = (ev.clientY - b.top - b.height / 2) / 45
    const n = Math.max(1, Math.hypot(dx, dy)); stick.x = dx / n; stick.y = dy / n
    joystick.style.setProperty('--jx', `${stick.x * 32}px`); joystick.style.setProperty('--jy', `${stick.y * 32}px`)
  }
  joystick.addEventListener('pointerdown', ev => { joystick.setPointerCapture(ev.pointerId); updateStick(ev) })
  joystick.addEventListener('pointermove', ev => { if (joystick.hasPointerCapture(ev.pointerId)) updateStick(ev) })
  const endStick = () => { stick.x = stick.y = 0; joystick.style.setProperty('--jx', '0px'); joystick.style.setProperty('--jy', '0px') }
  joystick.addEventListener('pointerup', endStick); joystick.addEventListener('pointercancel', endStick)
  const walker = new Walker()
  return (dt: number) => {
    // joystick: para cima (y < 0 na tela) = para a frente
    walker.step(rig.position, camera, keyInput(keys, { x: stick.x, y: -stick.y }), Math.min(dt, 0.05), space)
  }
}
