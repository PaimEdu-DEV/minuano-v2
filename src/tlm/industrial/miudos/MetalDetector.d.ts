import type * as THREE from 'three'
export function createMetalDetector(o?: { lineWidth?: number; beltTop?: number; length?: number }): { group: THREE.Group; update: (dt: number, boxInside?: boolean) => void }
