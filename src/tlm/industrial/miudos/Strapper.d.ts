import type * as THREE from 'three'
export function createStrapper(o?: { lineWidth?: number; beltTop?: number; box?: number[] }): { group: THREE.Group; duration: number; setTime: (t: number) => void }
