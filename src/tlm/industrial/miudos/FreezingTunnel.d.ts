import type * as THREE from 'three'
export type TunnelOpening = { x?: number; z?: number; y: number; w: number; h?: number; side: 'north' | 'south' | 'east' | 'west' }
export function createFreezingTunnel(o: { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number; splitY: number; cap?: number; inlets?: { z: number; y: number; w: number; h?: number; side?: 'west' }[]; outlets?: TunnelOpening[]; blocked?: (...a: number[]) => boolean; wallSides?: string[] }): THREE.Group
