import type * as THREE from 'three'
export class Forklift {
  constructor(o: { gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }; scene: THREE.Object3D; name?: string })
  group: THREE.Group; model: THREE.Object3D; carriage: THREE.Object3D; queue: unknown[]; speed: number; speedCap?: number; payload: THREE.Object3D | null
  readonly x: number; readonly z: number; readonly th: number; readonly forkHeight: number; readonly forkReach: number
  setPose(x: number, z: number, th: number): void
  setForkHeight(h: number): void
  attach(obj: THREE.Object3D): THREE.Object3D
  detach(parent?: THREE.Object3D): THREE.Object3D | null
  drive(steps: ({ line: [number, number]; vmax?: number; through?: boolean; axis?: number } | { turn: number; dir?: number } | { follow: { x: number; z: number }[]; vmax?: number })[]): Promise<void>
  update(dt: number): void
}
export class KukaForklift extends Forklift {
  constructor(o: { scene: THREE.Object3D; name?: string })
  readonly axleX: number
  /** Ângulo da roda de tração para andar no sentido `dir` (1, −1; 0 = giro parado) girando `omega` rad por metro. */
  driveAngleFor(dir: number, omega: number, near?: number): number
  /** Esterça a tração com o veículo parado; true quando chegou. */
  presteer(angle: number): boolean
}
export function buildKukaModel(): { scene: THREE.Group; animations: THREE.AnimationClip[] }
export function syncKukaChains(model: THREE.Object3D): void
