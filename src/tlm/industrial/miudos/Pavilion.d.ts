import type * as THREE from 'three'
export function loadPavilionLogo(): Promise<HTMLCanvasElement | null>
export function buildPavilion(inner: { minX: number; maxX: number; minZ: number; maxZ: number; height?: number }): THREE.Group
export function setPavilionCutaway(root: THREE.Object3D, camera: THREE.Vector3): void
