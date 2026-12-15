import * as THREE from 'three'
import type { Equipment, Project } from '../shared/model'
import { resolveTransportGraph } from './transportGraph'

/** BoxPrint transfer bed/rollers; local placement lets the editor and player own the same static model. */
export function transferMark(e: Equipment, project?: Project): THREE.Group | null {
  if(!project)return null
  const graph=resolveTransportGraph(project),entry=graph.lateralEntries.get(e.id)
  if(!entry)return null
  const target=graph.nodes.get(entry.target)!,p=entry.position,x=p[0]-e.position[0],z=p[2]-e.position[2]
  const group=new THREE.Group();group.name=`LateralTransfer:${e.id}`
  group.position.set(x*Math.cos(e.yaw)-z*Math.sin(e.yaw),p[1]-e.position[1],x*Math.sin(e.yaw)+z*Math.cos(e.yaw));group.rotation.y=target.entry.heading+Math.PI/2-e.yaw
  const mat=new THREE.MeshStandardMaterial({color:0xbac3cb,metalness:.8,roughness:.3})
  const bed=new THREE.Mesh(new THREE.BoxGeometry(.55,.12,.55),mat);bed.position.y=-.09;group.add(bed)
  for(let s=-.24;s<=.24;s+=.06){const roller=new THREE.Mesh(new THREE.CylinderGeometry(.025,.025,.53,8),mat);roller.rotation.z=Math.PI/2;roller.position.set(0,-.025,s);group.add(roller)}
  return group
}

const marks=new WeakMap<THREE.Object3D,{key:string;group?:THREE.Group}>()
export function syncTransferMark(root:THREE.Object3D,e:Equipment,project?:Project) {
  if(!project||!['conveyor','curve'].includes(e.type))return
  // Most conveyors already have an outlet port; only unconnected outlets need a physical contact search.
  const connected=e.connections.some(c=>c.pointId==='out'&&project.equipment[c.targetId])
  const key=connected?'connected':JSON.stringify([e.position,e.yaw,e.params,e.connections,Object.values(project.equipment).map(q=>[q.id,q.position,q.yaw,q.params,q.connections,q.hidden]),project.groups])
  if(marks.get(root)?.key===key)return
  const previous=marks.get(root)?.group
  if(previous){previous.removeFromParent();previous.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose();for(const m of [o.material].flat())m.dispose()}})}
  const group=connected?undefined:transferMark(e,project)??undefined
  if(group)root.add(group)
  marks.set(root,{key,group})
}
