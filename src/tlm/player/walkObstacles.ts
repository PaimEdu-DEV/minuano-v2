import * as THREE from 'three'
import type { Equipment } from '../shared/model'
import { PLAYER } from './walker'

/** Retângulo girado no piso (centro, eixo, meias medidas): parte de um equipamento que bloqueia o corpo. */
export interface Footprint { cx: number; cz: number; ux: number; uz: number; hl: number; hw: number
  /** faixa de altura que a peça ocupa (sem: do chão até o alto). Lá em cima do mezanino vale outra altura do corpo. */
  bottom?: number; top?: number }
/** A pegada bate num corpo com os pés na altura `feet`? */
export const blocksAt = (f: Footprint, feet: number) => (f.bottom ?? -1) < feet + HEADROOM && (f.top ?? 99) > feet + 0.15

/** Altura livre que o corpo precisa: por baixo de algo mais alto que isto dá para passar (esteiras sem pés). */
export const HEADROOM = 1.85
const FRAME = 0.3     // profundidade da estrutura sob o topo da esteira (sem pés)
const STEP = 0.5      // trecho de rampa/curva representado por um retângulo

const world = (e: Equipment, x: number, z: number) => {
  const c = Math.cos(e.yaw), s = Math.sin(e.yaw)
  return [e.position[0] + x * c + z * s, e.position[2] - x * s + z * c] as const
}

/** Pedaço de esteira entre s0 e s1: só entra se, naquele trecho, a estrutura descer abaixo da cabeça. */
function piece(out: Footprint[], e: Equipment, a: [number, number], b: [number, number], top: number, hw: number) {
  const y0 = e.position[1] + top - FRAME, y1 = e.position[1] + top
  if (y1 <= 0.15) return
  const [ax, az] = world(e, a[0], a[1]), [bx, bz] = world(e, b[0], b[1]), len = Math.hypot(bx - ax, bz - az) || 1e-6
  out.push({ cx: (ax + bx) / 2, cz: (az + bz) / 2, ux: (bx - ax) / len, uz: (bz - az) / len, hl: len / 2, hw, bottom: y0, top: y1 })
}

/**
 * Pegadas de colisão pela forma real de cada equipamento (não pela caixa alinhada aos eixos, que numa esteira
 * diagonal, numa rampa ou num lote de esteiras fundidas cobre o vão livre por baixo):
 *  - esteira reta: trechos ao longo do comprimento, cada um na sua altura (rampas sobem por cima da cabeça);
 *  - curva: trechos ao longo do arco;
 *  - outros (máquina, palete, modelo…): caixa local do objeto 3D, girada com o equipamento.
 */
export function equipmentFootprints(equipment: Equipment[], objectOf: (id: string) => THREE.Object3D | undefined): Footprint[] {
  const out: Footprint[] = []
  for (const e of equipment) {
    const p = e.params, hw = (p.width ?? 0.6) / 2 + 0.05
    if (e.type === 'conveyor' && !e.attributes?.TKF5_TIPO?.match(/^NOR$/i)) {
      const L = p.length ?? 4, n = p.rise ? Math.max(1, Math.ceil(L / STEP)) : 1
      for (let i = 0; i < n; i++) {
        const s0 = -L / 2 + (L * i) / n, s1 = -L / 2 + (L * (i + 1)) / n
        // trecho de rampa: vale a ponta mais baixa (é ela que pode bater na cabeça)
        const h = p.height ?? 0.85, rise = p.rise ?? 0
        piece(out, e, [s0, 0], [s1, 0], Math.min(h + (rise * i) / n, h + (rise * (i + 1)) / n), hw)
      }
      continue
    }
    if (e.type === 'curve') {
      const r = p.radius ?? 1, A = Math.abs(p.angle ?? Math.PI / 2), sg = Math.sign(p.angle ?? 1) || 1
      const n = Math.max(1, Math.ceil((r * A) / STEP)), at = (t: number): [number, number] => [r * Math.sin(t), sg * r * (1 - Math.cos(t))]
      for (let i = 0; i < n; i++) piece(out, e, at((A * i) / n), at((A * (i + 1)) / n), p.height ?? 0.85, hw)
      continue
    }
    if (e.type === 'machine' && e.attributes?.MACHINE === 'MEZANINO') continue   // pilares e escadas vêm do plano do mezanino
    const obj = objectOf(e.id)
    let box: THREE.Box3 | null = null
    if (obj) {
      // caixa no referencial do próprio equipamento (sem a rotação): fica justa mesmo girada
      const pos = obj.position.clone(), rot = obj.rotation.y
      obj.position.set(0, 0, 0); obj.rotation.y = 0; obj.updateMatrixWorld(true)
      box = new THREE.Box3().setFromObject(obj)
      obj.position.copy(pos); obj.rotation.y = rot; obj.updateMatrixWorld(true)
      if (box.isEmpty()) box = null
    }
    const L = p.length ?? 1, W = p.width ?? 1
    const lo = box ? box.min : new THREE.Vector3(-L / 2, 0, -W / 2), hi = box ? box.max : new THREE.Vector3(L / 2, p.height ?? 1, W / 2)
    if (e.position[1] + hi.y <= 0.15) continue
    const [cx, cz] = world(e, (lo.x + hi.x) / 2, (lo.z + hi.z) / 2)
    out.push({ cx, cz, ux: Math.cos(e.yaw), uz: -Math.sin(e.yaw), hl: (hi.x - lo.x) / 2, hw: (hi.z - lo.z) / 2, bottom: e.position[1] + lo.y, top: e.position[1] + hi.y })
  }
  return out
}

/** O ponto (com o raio do corpo) invade a pegada? */
export function hitsFootprint(f: Footprint, x: number, z: number, r = PLAYER.radius) {
  const dx = x - f.cx, dz = z - f.cz
  return Math.abs(dx * f.ux + dz * f.uz) < f.hl + r && Math.abs(-dx * f.uz + dz * f.ux) < f.hw + r
}
