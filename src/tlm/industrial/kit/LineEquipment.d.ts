import type * as THREE from 'three'
export function createWheelDivert(conv: THREE.Object3D, o?: { s0?: number; s1?: number | null; angle?: number; side?: number; pitch?: number; rollerStart?: number }): THREE.Group
export function createMetalDetector(conv: THREE.Object3D, s: number, o?: { label?: string }): THREE.Group
export function createFunnelGuide(conv: THREE.Object3D, s0: number, lat0: number, s1: number, lat1: number, o?: { color?: number }): THREE.Group
export interface PopUp90 extends THREE.Group { update(dt: number, speed?: number): void; setPop(k: number): void; getPop(): number; setDir(d: number): void; center(): [number, number] }
export function createPopUp90(o: { from: [number, number]; to: [number, number]; width?: number; height?: number; side?: number; kit?: unknown; colors?: Record<string, number> }): PopUp90
export interface ShoeSorter extends THREE.Group {
  update(dt: number, speed?: number, items?: { x: number; dest: number; half: [number, number, number] }[]): void
  divertPoints(k: number, halfW: number): { points: [number, number][]; radius: number }
  spurPoints(k: number, len?: number): [[number, number], [number, number]]
  face: { point: [number, number]; dir: [number, number] }
  setOpacity(a: number): void
}
export function createShoeSorter(o: { origin?: [number, number]; length?: number; width?: number; height?: number; diverts?: number[]; angle?: number; kit?: unknown }): ShoeSorter
