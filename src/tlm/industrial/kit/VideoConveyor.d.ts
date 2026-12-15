import type * as THREE from 'three'

export interface KitConveyorOptions {
  type?: 'belt' | 'modular' | 'roller'
  points?: number[][]
  path?: unknown
  width?: number
  height?: number
  heights?: number[] | null
  radius?: number
  legs?: boolean
  motor?: boolean | 'start' | 'end'
  motorCover?: boolean
  motorSide?: 'left' | 'right'
  estop?: boolean | number
  guides?: boolean
  frameGaps?: { side: 1 | -1; s0: number; s1: number }[]
  speed?: number
  lite?: boolean
  [key: string]: unknown
}
export class ConveyorPath {
  constructor(points: number[][], opts?: { radius?: number; heights?: number[] | null; height?: number })
  segments: any[]
  knots: [number, number][]
  length: number
}
export class VideoConveyorKit {
  static load(url?: string): Promise<VideoConveyorKit>
  createConveyor(opts?: KitConveyorOptions): THREE.Group
  update(dt: number): void
  setSpeed(v: number): void
  speed: number
}
export function optimizeScene(root: THREE.Object3D, opts?: Record<string, unknown>): void
export function optimizeConveyors(root: THREE.Object3D): void
