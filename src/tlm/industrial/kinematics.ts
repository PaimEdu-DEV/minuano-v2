import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'
import { industrialAssets } from './assets'
import { robotBaseLift,robotBaseOffset,palletPositionRadius,mosaicMinHeight } from '../shared/palletizing'

export function linkedCell(project: Project, table: Equipment): Equipment | undefined {
  const id = table.attributes?.CELL_ID ?? table.connections.find(c => c.pointId === 'out' && c.targetPointId.startsWith('pick-'))?.targetId
  if (id && project.equipment[id]?.type === 'carousel') return project.equipment[id]
  // Sem associação explícita: a célula mais próxima (até 8 m do centro) atende o mosaico.
  let best: Equipment | undefined, bestD = 8
  for (const e of Object.values(project.equipment)) {
    if (e.type !== 'carousel' || e.hidden) continue
    const d = Math.hypot(e.position[0] - table.position[0], e.position[2] - table.position[2])
    if (d < bestD) { best = e; bestD = d }
  }
  return best
}

/** Same shoulder offsets and two-link workspace as the preserved official solver. */
export function robotTargetReach(cell: Equipment, tcp: THREE.Vector3, toolId = cell.attributes?.GRIPPER ?? 'GC-01') {
  if (!industrialAssets.ready) return { reachable: false, distance: Infinity, reach: 0 }
  const base = industrialAssets.official.nodes.baseRobot as THREE.Object3D
  base.updateWorldMatrix(true, true)
  const j = (k: string) => base.getObjectByName(`Robo_${k}`)!
  const A1 = j('A1'), A2 = j('A2'), A3 = j('A3'), A4 = j('A4'), A5 = j('A5'), A6 = j('A6')
  const o = A1.getWorldPosition(new THREE.Vector3()); o.y += 0.81+robotBaseLift(cell)
  o.add(new THREE.Vector3(...robotBaseOffset(cell)))
  o.applyAxisAngle(new THREE.Vector3(0, 1, 0), cell.yaw).add(new THREE.Vector3(...cell.position))
  const lateral = A2.position.x + A3.position.x + A4.position.x + A5.position.x + A6.position.x
  const r = Math.hypot(tcp.x - o.x, tcp.z - o.z)
  const u = Math.sqrt(Math.max(r * r - lateral * lateral, 0)) + A2.position.z
  const toolLength = toolId === 'GC-01' || toolId === 'clamp' ? 0.97 : 0.62
  const v = tcp.y + toolLength - A6.position.y - o.y - A2.position.y
  const L2 = Math.hypot(A3.position.z, A3.position.y), L3 = Math.hypot(A4.position.z + A5.position.z, A4.position.y + A5.position.y)
  const distance = Math.hypot(u, v), reach = L2 + L3 - 0.01
  return { reachable: r > Math.abs(lateral) && distance <= reach && distance >= Math.abs(L2 - L3) + 0.05, distance, reach }
}

export function mosaicReach(cell: Equipment, table: Equipment) {
  const tcp = new THREE.Vector3(0, table.params.height + table.params.boxHeight + 0.004, 0)
    .applyAxisAngle(new THREE.Vector3(0, 1, 0), table.yaw).add(new THREE.Vector3(...table.position))
  const targets = [tcp]
  let approachYaw = table.yaw
  let scoopClearance = 0.57
  if (['GC-01','clamp'].includes(cell.attributes?.GRIPPER ?? 'GC-01')) {
    // REGRA: a garra de cortina SEMPRE entra pela lateral da mesa, nunca pela frente/trás. O fluxo do mosaico é o eixo
    // Z local (entrada −Z, batente +Z — ver connect.ts), então as laterais são ±X: aproximação com yaw = giro da mesa (+π).
    const options = [table.yaw + Math.PI, table.yaw] // 1º: pela lateral livre (+X), a voltada para o robô
    const candidates = options.flatMap(yaw => [0.57, 0.47, 0.37, 0.27, 0.17, 0.12].map(clearance => {
      const point = tcp.clone().add(new THREE.Vector3(-1.36, clearance, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw))
      return { yaw, clearance, ...robotTargetReach(cell, point) }
    })).sort((a, b) => Number(b.reachable) - Number(a.reachable) || b.clearance - a.clearance || a.distance - b.distance)
    approachYaw = candidates[0].yaw; scoopClearance = candidates[0].clearance
    const side = new THREE.Vector3(-1.36, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), approachYaw)
    // espera em cima da camada e desce na vertical; sai de lado (ponto `side`, na altura da camada)
    targets.push(tcp.clone().add(new THREE.Vector3(0, Math.max(0.45, table.params.boxHeight + 0.15), 0)), tcp.clone().add(side))
  } else targets.push(tcp.clone().add(new THREE.Vector3(0, 0.35, 0)))
  const checks = targets.map(p => robotTargetReach(cell, p))
  const dx=cell.position[0]-table.position[0],dz=cell.position[2]-table.position[2],c=Math.cos(table.yaw),s=Math.sin(table.yaw)
  const nearX=Math.max(0,Math.abs(c*dx-s*dz)-table.params.length/2),nearZ=Math.max(0,Math.abs(s*dx+c*dz)-table.params.width/2)
  // Como no Vibra (mesa a 3,09 m do centro, topo 3,3 m): a mesa pode avançar sobre o anel do carrossel, ALTA, com os
  // paletes passando por baixo; só não pode invadir o corpo do robô nem ficar baixa a ponto de bater na carga.
  const robotBody=1.35,clearance=Math.hypot(nearX,nearZ)-robotBody
  const placementClear=clearance>=0&&(Math.hypot(nearX,nearZ)>=palletPositionRadius(cell)+Math.hypot(.6,.5)||table.params.height>=mosaicMinHeight(table)-1e-9)
  return { reachable: placementClear&&checks.every(c => c.reachable),placementClear,clearance, distance: Math.max(...checks.map(c => c.distance)), reach: checks[0].reach, approachYaw, scoopClearance }
}
