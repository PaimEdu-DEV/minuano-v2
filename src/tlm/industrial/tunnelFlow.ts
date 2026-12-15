// Túnel de congelamento na simulação: quais esteiras entregam nas entradas e quais começam nas saídas marcadas.
// A esteira vale pela ligação gravada (ímã) ou por estar com a ponta no vão da porta (largura w; até 0,6 m da parede).
import type { Project, Vec3 } from '../shared/model'
import type { FlowNode } from '../sim/flowGraph'
import { freezeTime, isTunnel, onPort, tunnelPorts } from '../shared/tunnel'

export interface TunnelStage {
  id: string; entries: string[]; exits: string[]; dwell: number
  inside: { b: any; due: number }[]; cursor: number; frozen: number
}


export function tunnelEntries(project: Project, graph: { nodes: Map<string, FlowNode> }): { id: string; entries: string[]; exits: string[]; dwell: number }[] {
  const out: { id: string; entries: string[]; exits: string[]; dwell: number }[] = []
  for (const e of Object.values(project.equipment)) {
    if (!isTunnel(e) || e.hidden) continue
    const ports = tunnelPorts(e)
    if (!ports.length) continue
    const linked = (portId: string) => [
      ...e.connections.filter(c => c.pointId === portId).map(c => c.targetId),
      ...Object.values(project.equipment).filter(o => o.connections.some(c => c.targetId === e.id && c.targetPointId === portId)).map(o => o.id)
    ]
    const entries: string[] = [], exits: string[] = []
    for (const p of ports) {
      const list = p.kind === 'in' ? entries : exits
      for (const node of graph.nodes.values()) {
        if (node.kind !== 'box' || list.includes(node.id)) continue
        const end = p.kind === 'in' ? node.exit.position : node.entry.position
        // porta larga: vale toda esteira com a ponta em qualquer lugar do vão (até 0,6 m da parede)
        if (linked(p.id).includes(node.id) || onPort(e, p, end as Vec3, 0.05, 0.6, 0.6, 3)) list.push(node.id)   // a ponta pode estar até 3 m túnel adentro
      }
    }
    out.push({ id: e.id, entries, exits: exits.filter(id => !entries.includes(id)), dwell: freezeTime(e) })
  }
  return out
}
