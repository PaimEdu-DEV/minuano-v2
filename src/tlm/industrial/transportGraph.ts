import type { Project } from '../shared/model'
import { buildFlowGraph, type FlowGraph } from '../sim/flowGraph'
import { isTunnel, onPort, tunnelPorts } from '../shared/tunnel'

interface LateralEntry { target: string; s: number; position: [number,number,number] }
export interface TransportGraph extends FlowGraph { lateralEntries: Map<string,LateralEntry> }

/** Physical lateral contacts supplement saved ports, without modifying the project or the caller's graph. */
export function resolveTransportGraph(project: Project, input: FlowGraph = buildFlowGraph(project)): TransportGraph {
  const graph: TransportGraph = {...input,nodes:new Map([...input.nodes].map(([id,n])=>[id,{...n,incoming:[...n.incoming],outgoing:[...n.outgoing]}])),edges:[...input.edges],warnings:[...input.warnings],lateralEntries:new Map()}
  for(const source of graph.nodes.values()) {
    if(source.kind!=='box'||source.outgoing.length||!looseOutlet(project,source.id,graph))continue
    let best: (LateralEntry & {distance:number})|undefined
    for(const target of graph.nodes.values()) {
      if(source.id===target.id||target.kind!=='box'||project.equipment[target.id].type!=='conveyor')continue
      const a=target.entry.position, p=source.exit.position, c=Math.cos(target.entry.heading),s=-Math.sin(target.entry.heading)
      const along=(p[0]-a[0])*c+(p[2]-a[2])*s
      // Mid-span contacts only; ordinary end-to-end connections retain precedence.
      if(along<=.15||along>=target.length-.15||Math.abs(Math.cos(source.exit.heading-target.entry.heading))>.5)continue
      const at=target.pose(along).position, distance=Math.hypot(p[0]-at[0],p[2]-at[2]),half=project.equipment[target.id].params.width/2
      if(distance>half+.5||Math.abs(p[1]-at[1])>.5)continue
      // The outlet must point towards, rather than away from, the main line.
      if((at[0]-p[0])*Math.cos(source.exit.heading)-(at[2]-p[2])*Math.sin(source.exit.heading)<-.02)continue
      if(!best||distance<best.distance)best={target:target.id,s:along,position:at,distance}
    }
    if(best){graph.lateralEntries.set(source.id,best);source.outgoing.push(best.target);graph.nodes.get(best.target)!.incoming.push(source.id);graph.edges.push({from:source.id,to:best.target,explicit:false})}
  }
  graph.sources=[...graph.nodes.values()].filter(n=>!n.incoming.length).map(n=>n.id)
  graph.exits=[...graph.nodes.values()].filter(n=>!n.outgoing.length).map(n=>n.id)
  graph.merges=[...graph.nodes.values()].filter(n=>n.incoming.length>1).map(n=>n.id)
  return graph
}

export function looseOutlet(project: Project, id: string, graph=resolveTransportGraph(project)): boolean {
  const node=graph.nodes.get(id)
  if(!node||node.kind!=='box'||node.outgoing.length)return false
  if(project.equipment[id]?.attributes?.MANUAL==='FIM')return false // fim da paletização manual: a ponta solta é proposital
  // entrega numa entrada do túnel de congelamento (ponta no vão, até 3 m túnel adentro)
  if(Object.values(project.equipment).some(t=>isTunnel(t)&&!t.hidden&&tunnelPorts(t).some(q=>q.kind==='in'&&onPort(t,q,node.exit.position as [number,number,number],.05,.6,.6,3))))return false
  return !Object.values(project.equipment).some(e=>e.type==='mosaic'&&!e.hidden&&(e.connections.some(c=>c.pointId==='in'&&c.targetId===id)||project.equipment[id].connections.some(c=>c.pointId==='out'&&c.targetId===e.id)||(()=>{
    const p:[number,number,number]=[e.position[0]-Math.sin(e.yaw)*e.params.width/2,e.position[1]+e.params.height,e.position[2]-Math.cos(e.yaw)*e.params.width/2]
    return Math.hypot(p[0]-node.exit.position[0],p[2]-node.exit.position[2])<=.2&&Math.abs(p[1]-node.exit.position[1])<=.5
  })()))
}

