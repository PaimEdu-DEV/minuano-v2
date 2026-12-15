import * as THREE from 'three'
import { optimizeConveyors } from '../industrial/kit/VideoConveyor.js'

// The editor keeps the original hierarchy for picking, bounds, export and undo.
// Only the camera sees the combined structure. Transport surfaces stay independent.
const PICK_LAYER = 1
type Cell = { members: Set<THREE.Object3D>; sources: THREE.Mesh[]; display: THREE.Group }

export class ConveyorBatches {
  readonly root = new THREE.Group()
  private cells = new Map<string, Cell>()
  private membership = new Map<THREE.Object3D, string>()
  private dirty = new Set<string>()

  constructor(ray: THREE.Raycaster) { ray.layers.enable(PICK_LAYER) }

  remove(obj: THREE.Object3D) {
    const key = this.membership.get(obj)
    if (key === undefined) return
    this.membership.delete(obj)
    this.cells.get(key)!.members.delete(obj)
    this.dirty.add(key)
  }

  place(obj: THREE.Object3D) {
    this.remove(obj)
    if (obj.userData.profile !== 'TEKNIKE_DWG') return
    const key = [obj.position.x, obj.position.z].map(x => Math.floor(x / 24)).join(',')
    let cell = this.cells.get(key)
    if (!cell) {
      cell = { members: new Set(), sources: [], display: new THREE.Group() }
      this.cells.set(key, cell)
      this.root.add(cell.display)
    }
    cell.members.add(obj)
    this.membership.set(obj, key)
    this.dirty.add(key)
  }

  flush() {
    // Restore all dirty cells first: an equipment may have crossed a cell boundary.
    for (const key of this.dirty) {
      const cell = this.cells.get(key)!
      for (const mesh of cell.sources) mesh.layers.set(0)
      cell.sources.length = 0
      cell.display.traverse(o => {
        if (o instanceof THREE.InstancedMesh) o.dispose()
        else if (o instanceof THREE.Mesh) o.geometry.dispose()
      })
      cell.display.clear()
    }
    for (const key of this.dirty) {
      const cell = this.cells.get(key)!
      if (!cell.members.size) {
        cell.display.removeFromParent()
        this.cells.delete(key)
        continue
      }
      for (const obj of cell.members) {
        obj.updateWorldMatrix(true, true)
        obj.traverseVisible(o => {
          if (!(o instanceof THREE.Mesh) || !o.userData.structure || Array.isArray(o.material) || o.material.transparent) return
          const proxy = o.clone(false)
          proxy.matrixAutoUpdate = false
          proxy.matrix.copy(o.matrixWorld)
          cell.display.add(proxy)
          cell.sources.push(o)
          o.layers.set(PICK_LAYER)
        })
      }
      optimizeConveyors(cell.display)
    }
    this.dirty.clear()
  }
}
