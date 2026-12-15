// Edição direta no 3D: setas para mover (frente = comprimento, lado = largura, cima) e alças para esticar.
// As direções são as do próprio item (giradas com ele). Esticar uma ponta deixa a ponta oposta parada.
// Só cálculo aqui (sem three.js); a cena desenha as setas/alças e chama applyHandle enquanto o usuário arrasta.
import type { Equipment, Vec3 } from '../shared/model'

export type GizmoMode = 'off' | 'move' | 'size'
export type Axis = 'x' | 'y' | 'z'
/** sign: para que lado a alça aponta (+1/−1 no eixo do item). */
export interface Handle { mode: 'move' | 'size'; axis: Axis; sign: 1 | -1 }

/** Modo atual (painel liga/desliga; a cena desenha). Vale até o usuário desligar, mesmo trocando de item. */
export const gizmoState: { mode: GizmoMode } = { mode: 'off' }

/** Direção (mundo) do eixo do item: x = comprimento, z = largura, y = cima. Mesmo giro de connect.rotate. */
export function axisDir(yaw: number, axis: Axis): Vec3 {
  if (axis === 'y') return [0, 1, 0]
  const c = Math.cos(yaw), s = Math.sin(yaw)
  return axis === 'x' ? [c, 0, -s] : [s, 0, c]
}

const PARAM: Record<Axis, 'length' | 'width' | 'height'> = { x: 'length', z: 'width', y: 'height' }
export const MIN_SIZE: Record<Axis, number> = { x: 0.2, z: 0.1, y: 0.1 }

/** Medidas que dá para esticar no 3D. Curva: só largura (simétrica, pelo meio do arco) e altura. */
export function sizeAxes(e: Equipment): Axis[] {
  if (e.type === 'curve') return ['z', 'y']
  if (e.type === 'conveyor') return e.attributes?.TKF5_TIPO === 'NOR' ? ['x'] : ['x', 'z', 'y']
  if (e.type === 'machine' || e.type === 'model') return ['x', 'z', 'y']
  return []
}

export function handlesFor(e: Equipment, mode: GizmoMode): Handle[] {
  if (mode === 'move') return (['x', 'z', 'y'] as Axis[]).map(axis => ({ mode, axis, sign: 1 }))
  if (mode === 'size') return sizeAxes(e).flatMap((axis): Handle[] => axis === 'y' ? [{ mode, axis, sign: 1 as const }] : [1, -1].map(sign => ({ mode, axis, sign: sign as 1 | -1 })))
  return []
}

/** Rótulo do que a alça muda, para o aviso junto do cursor. */
export function handleLabel(h: Handle, e: Equipment): string {
  const n = (v: number) => v.toFixed(2).replace('.', ',')
  if (h.mode === 'move') return h.axis === 'y' ? `Y ${n(e.position[1])} m` : `X ${n(e.position[0])} · Z ${n(e.position[2])} m`
  const k = PARAM[h.axis]
  return `${{ length: 'Comprimento', width: 'Largura', height: 'Altura' }[k]} ${n(Number(e.params[k]))} m`
}

const r = (v: number, step: number) => Math.round(v / step) * step
const cm = (v: number) => Math.round(v * 100) / 100
const mm = (v: number) => Math.round(v * 1000) / 1000

/** Novo estado do item depois de arrastar a alça `delta` metros na direção dela (a partir do estado de antes, e0).
 * Mover: anda delta no eixo. Esticar: a medida cresce delta e o centro anda metade, então a ponta oposta fica parada
 * (curva: largura cresce 2×delta pelos dois lados, sem andar). */
export function applyHandle(e0: Equipment, h: Handle, delta: number): { position: Vec3; params: Equipment['params'] } {
  const position = [...e0.position] as Vec3, params = { ...e0.params }
  const d = axisDir(e0.yaw, h.axis)
  if (h.mode === 'move') {
    for (let i = 0; i < 3; i++) position[i] = mm(e0.position[i] + d[i] * delta)
    if (h.axis === 'y') position[1] = Math.max(0, position[1])
    return { position, params }
  }
  const k = PARAM[h.axis], v0 = Number(e0.params[k]) || 0
  if (e0.type === 'curve' && h.axis === 'z') {
    params.width = cm(Math.max(MIN_SIZE.z, Math.min(2 * e0.params.radius - 0.02, v0 + 2 * delta)))
    return { position, params }
  }
  const v = cm(Math.max(MIN_SIZE[h.axis], v0 + delta))
  params[k] = v
  if (h.axis !== 'y') for (let i = 0; i < 3; i += 2) position[i] = mm(e0.position[i] + d[i] * h.sign * (v - v0) / 2)
  return { position, params }
}

/** Arredonda o arraste: 5 cm (ou 1 cm com Shift). */
export const snapDelta = (delta: number, fine: boolean) => r(delta, fine ? 0.01 : 0.05)

/** Parâmetro t do ponto da reta (o + t·d) mais perto do raio do mouse (ro + s·rd). null = olhando quase ao longo da reta. */
export function closestOnAxis(o: Vec3, d: Vec3, ro: Vec3, rd: Vec3): number | null {
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const w: Vec3 = [o[0] - ro[0], o[1] - ro[1], o[2] - ro[2]]
  const a = dot(d, d), b = dot(d, rd), c = dot(rd, rd), dd = dot(d, w), e = dot(rd, w)
  const den = a * c - b * b
  if (den < 1e-4 * a * c) return null
  return (b * e - c * dd) / den
}
