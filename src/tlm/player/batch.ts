import * as THREE from 'three'

/** Collapse equipment copies into geometry/material batches, including their
 * existing instance matrices. Shared resources belong to equipment3d's cache.
 * Curves with unique geometry still cost one draw per material/geometry pair.
 */
export function batchEquipment(source: THREE.Group): THREE.Group {
  source.updateMatrixWorld(true)
  const batches = new Map<string, { geometry: THREE.BufferGeometry; material: THREE.Material; matrices: THREE.Matrix4[] }>()
  const local = new THREE.Matrix4()
  source.traverse(obj => {
    if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material)) return
    const key = `${obj.geometry.uuid}:${obj.material.uuid}`
    let batch = batches.get(key)
    if (!batch) { batch = { geometry: obj.geometry, material: obj.material, matrices: [] }; batches.set(key, batch) }
    if (obj instanceof THREE.InstancedMesh) {
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, local)
        batch.matrices.push(new THREE.Matrix4().multiplyMatrices(obj.matrixWorld, local))
      }
    } else batch.matrices.push(obj.matrixWorld.clone())
  })
  const group = new THREE.Group()
  for (const b of batches.values()) {
    const mesh = new THREE.InstancedMesh(b.geometry, b.material, b.matrices.length)
    b.matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere(); mesh.userData.shared = true
    group.add(mesh)
  }
  // Release only the temporary per-object instance buffers, never shared assets.
  source.traverse(obj => { if (obj instanceof THREE.InstancedMesh) obj.dispose() })
  return group
}
