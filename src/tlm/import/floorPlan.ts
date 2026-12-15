// O que do DWG não virou equipamento é desenhado em 2D, pintado no chão (túneis, paredes, áreas, textos de linha).
import type { FlattenedDxf } from './dxf'

const FLOOR_LINES = 0.006, FLOOR_FILL = 0.003
/** Branco/amarelo claro do CAD some no piso claro: vira grafite. Demais cores ficam como no desenho. */
const ink = (c: [number, number, number]): [number, number, number] => (c[0] + c[1] + c[2]) / 3 > 0.82 ? [0.28, 0.31, 0.34] : c

export function flattenToFloor(d: FlattenedDxf): FlattenedDxf {
  const flatY = (src: Float32Array, y: number) => { const p = src.slice(); for (let i = 1; i < p.length; i += 3) p[i] = y; return p }
  return {
    ...d,
    meshes: d.meshes.map(g => ({ ...g, positions: flatY(g.positions, FLOOR_FILL), color: ink(g.color as [number, number, number]) })),
    lines: d.lines.map(g => ({ ...g, positions: flatY(g.positions, FLOOR_LINES), color: ink(g.color as [number, number, number]) })),
    instances: d.instances?.map(g => {
      const m = g.matrices.slice()
      for (let i = 0; i < m.length; i += 16) { m[i + 1] = 0; m[i + 5] = 0; m[i + 9] = 0; m[i + 13] = FLOOR_FILL }
      return { ...g, matrices: m, color: ink(g.color as [number, number, number]) }
    }),
    inserts: d.inserts.map(i => ({ ...i, position: [i.position[0], 0, i.position[2]] })),
    bounds: d.bounds && { min: [d.bounds.min[0], 0, d.bounds.min[2]], max: [d.bounds.max[0], 0.01, d.bounds.max[2]] },
  }
}
