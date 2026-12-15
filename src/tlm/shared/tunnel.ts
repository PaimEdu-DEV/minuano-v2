// Túnel de congelamento: entradas e saídas escolhidas pelo usuário (Equipment.ports).
// Cada porta fica numa parede do túnel (corpo L × W, comprimento em X e largura em Z, centrado na origem) e aponta
// para fora: a esteira de entrada encosta a ponta de saída nela, e a esteira de saída começa nela.
// Ids: entradas 'in-1', 'in-2'…; saídas 'out-1', 'out-2'… (as mesmas pontas de conexão do editor, connect.ts).
// Na simulação a caixa some na entrada, fica `params.freezeTime` s dentro do túnel e sai congelada pelas saídas em rodízio.
import type { Equipment, Vec3 } from './model'

/** w = largura do vão (m): uma porta larga recebe várias esteiras lado a lado. */
export interface TunnelPort { id: string; kind: 'in' | 'out'; position: Vec3; yaw: number; w?: number }

export const DEFAULT_PORT_W = 0.9
export const portWidth = (p: Pick<TunnelPort, 'w'>) => (Number(p.w) > 0 ? Number(p.w) : DEFAULT_PORT_W)

export const DEFAULT_FREEZE_TIME = 60
export const isTunnel = (e: Pick<Equipment, 'type' | 'attributes'> | undefined) => e?.type === 'machine' && e.attributes?.MACHINE === 'TUNEL'
export const tunnelPorts = (e: Equipment): TunnelPort[] => (isTunnel(e) && Array.isArray(e.ports) ? e.ports : [])
export const freezeTime = (e: Equipment) => { const t = Number(e.params.freezeTime); return Number.isFinite(t) && t >= 0 ? t : DEFAULT_FREEZE_TIME }

/** Ponto (x, z) local qualquer → ponto na parede mais próxima, com o rumo para fora dela (convenção de connect.ts:
 * yaw 0 = +X, π = −X, −π/2 = +Z, π/2 = −Z). As pontas ficam a 5 cm dos cantos. */
export function snapToWall(e: Pick<Equipment, 'params'>, x: number, z: number, width = 0): { x: number; z: number; yaw: number } {
  const hl = (e.params.length ?? 1) / 2, hw = (e.params.width ?? 1) / 2, m = 0.05 + width / 2   // o vão inteiro cabe na parede
  const cx = Math.max(-hl + Math.min(m, hl), Math.min(hl - Math.min(m, hl), x)), cz = Math.max(-hw + Math.min(m, hw), Math.min(hw - Math.min(m, hw), z))
  const d = [hl - x, hl + x, hw - z, hw + z].map(Math.abs)
  const i = d.indexOf(Math.min(...d))
  if (i === 0) return { x: hl, z: cz, yaw: 0 }
  if (i === 1) return { x: -hl, z: cz, yaw: Math.PI }
  if (i === 2) return { x: cx, z: hw, yaw: -Math.PI / 2 }
  return { x: cx, z: -hw, yaw: Math.PI / 2 }
}

/** Próximo id livre: 'in-1', 'in-2'… / 'out-1', 'out-2'… */
export function nextPortId(e: Equipment, kind: 'in' | 'out'): string {
  const used = new Set(tunnelPorts(e).map(p => p.id))
  for (let i = 1; ; i++) if (!used.has(`${kind}-${i}`)) return `${kind}-${i}`
}

/** Cria a porta onde o usuário clicou (local x, y, z): na parede mais próxima, na altura do clique. */
export function makePort(e: Equipment, kind: 'in' | 'out', x: number, y: number, z: number): TunnelPort {
  const w = snapToWall(e, x, z, DEFAULT_PORT_W), r = (v: number) => Math.round(v * 100) / 100
  return { id: nextPortId(e, kind), kind, position: [r(w.x), r(Math.max(0.2, y)), r(w.z)], yaw: w.yaw, w: DEFAULT_PORT_W }
}

/** Ponto do mundo em relação à porta: `along` = ao longo da parede, `out` = para fora, `dy` = altura (m). */
export function portOffset(t: { position: Vec3; yaw: number }, p: TunnelPort, world: Vec3) {
  const a = t.yaw + p.yaw, c = Math.cos(t.yaw), s = Math.sin(t.yaw)
  const px = t.position[0] + p.position[0] * c + p.position[2] * s, pz = t.position[2] - p.position[0] * s + p.position[2] * c
  const dx = world[0] - px, dz = world[2] - pz
  // para fora = (cos a, −sin a); ao longo da parede = (sin a, cos a)
  return { along: dx * Math.sin(a) + dz * Math.cos(a), out: dx * Math.cos(a) - dz * Math.sin(a), dy: world[1] - t.position[1] - p.position[1] }
}
/** A ponta (mundo) está no vão da porta? `slack` = folga além da largura; `depth` = até quanto fora da parede;
 * `inside` = até quanto para dentro do túnel (a esteira pode entrar pelo vão e terminar lá dentro); `height` = tolerância. */
export function onPort(t: { position: Vec3; yaw: number }, p: TunnelPort, world: Vec3, slack = 0.05, depth = 0.6, height = 0.6, inside = depth) {
  const o = portOffset(t, p, world)
  return Math.abs(o.along) <= portWidth(p) / 2 + slack && o.out <= depth && o.out >= -inside && Math.abs(o.dy) <= height
}

/** Nome curto da porta para o painel: "Entrada 1", "Saída 2". */
export const portLabel = (p: TunnelPort) => `${p.kind === 'in' ? 'Entrada' : 'Saída'} ${p.id.split('-')[1] ?? ''}`.trim()
