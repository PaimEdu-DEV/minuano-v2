import type * as THREE from 'three'
export function createLabeler(o?: { labelY?: number; maxStroke?: number }): { group: THREE.Group; duration: number; setTime: (t: number) => void }
