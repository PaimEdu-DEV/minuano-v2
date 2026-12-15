import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { Equipment, Project } from '../shared/model'
import { buildEquipment } from './equipment3d'
import { worldPoint, localPoints } from './connect'
import { newProject } from './store'
import { buildFlowGraph } from '../sim/flowGraph'
import { FlowSim } from '../sim/simulation'

/** Linha de exemplo da tela inicial: peças encadeadas pelas convenções de connect.ts (a entrada de cada uma na saída da anterior). */
function sampleProject(): Project {
  const p = newProject('Exemplo')
  let n = 0
  const add = (e: Omit<Equipment, 'id' | 'name' | 'hidden' | 'locked' | 'connections' | 'source'>) => {
    const id = `hero${n++}`
    p.equipment[id] = { ...e, id, name: id, hidden: false, locked: false, connections: [], source: 'manual' }
    p.groups[p.rootId].children.push(id)
    return p.equipment[id]
  }
  const chain = (x: number, z: number, yaw: number, parts: [string, number, number?][]) => {
    for (const [kind, a, b] of parts) {
      if (kind === 'c') { // curva: origem na entrada
        const e = add({ type: 'curve', position: [x, 0, z], yaw, params: { radius: 1.2, angle: a, width: 0.6, height: 0.8 }, attributes: { TKF5_TIPO: 'LIS' } })
        const out = localPoints(e)[1], w = worldPoint(e, out)
        x = w[0]; z = w[2]; yaw = yaw + out.yaw
      } else { // reta: centrada
        const L = a, c = Math.cos(yaw), s = Math.sin(yaw)
        add({ type: 'conveyor', position: [x + (L / 2) * c, 0, z - (L / 2) * s], yaw, params: { length: L, width: 0.6, height: 0.8 }, attributes: { TKF5_TIPO: kind === 'r' ? 'ROL' : 'EMB' } })
        x += L * c; z -= L * s
      }
    }
  }
  chain(-6, 2.5, 0, [['r', 4], ['e', 3], ['c', Math.PI / 2], ['r', 2.5], ['c', -Math.PI / 2], ['e', 4]])
  chain(-6, -1.5, 0, [['e', 3], ['r', 3], ['e', 5]])
  return p
}

/**
 * Cena viva da tela inicial: uma linha de exemplo com caixas circulando (mesmo construtor e mesma
 * simulação do editor). Gira devagar; com "reduzir movimento" fica parada. Devolve a função que libera tudo.
 */
export function mountHero(canvas: HTMLCanvasElement): () => void {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.add(new THREE.HemisphereLight(0xffffff, 0x0b3a27, 0.6))
  const sun = new THREE.DirectionalLight(0xffffff, 1.4)
  sun.position.set(5, 10, 4)
  scene.add(sun)
  // piso: grade discreta que lê como planta, sem competir com as peças
  const grid = new THREE.GridHelper(40, 40, 0xffffff, 0xffffff)
  ;(grid.material as THREE.Material).transparent = true
  ;(grid.material as THREE.Material).opacity = 0.08
  scene.add(grid)

  const project = sampleProject()
  for (const e of Object.values(project.equipment)) {
    const o = buildEquipment(e)
    o.position.set(...e.position)
    o.rotation.y = e.yaw
    scene.add(o)
  }
  const sim = new FlowSim(buildFlowGraph(project), { spawnEvery: 1.6, maxProducts: 120 })
  sim.step(14) // começa com a linha já em movimento
  const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.25, 0.3).translate(0, 0.125, 0),
    new THREE.MeshStandardMaterial({ color: 0xc9975c, roughness: 0.8 }), 120)
  boxes.frustumCulled = false
  scene.add(boxes)

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200)
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0)
  const clock = new THREE.Clock()
  let t = 0.7
  const frame = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    if (canvas.width !== Math.round(w * renderer.getPixelRatio())) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix() }
    const dt = Math.min(clock.getDelta(), 0.1)
    if (!still) { t += dt * 0.05; sim.step(dt) }
    const r = 15
    camera.position.set(Math.cos(t) * r, 8.5, Math.sin(t) * r)
    camera.lookAt(0, -2.6, 0.5) // linha na metade de cima; o texto da marca fica livre embaixo
    let i = 0
    for (const p of sim.products()) boxes.setMatrixAt(i++, m.compose(v.set(...p.position), q.setFromAxisAngle(up, p.heading), one))
    boxes.count = i
    boxes.instanceMatrix.needsUpdate = true
    renderer.render(scene, camera)
  }
  renderer.setAnimationLoop(frame)
  return () => {
    renderer.setAnimationLoop(null)
    // geometrias/materiais das peças são compartilhados com o editor (cache de equipment3d): não liberar
    boxes.geometry.dispose(); (boxes.material as THREE.Material).dispose(); boxes.dispose()
    grid.geometry.dispose(); (grid.material as THREE.Material).dispose()
    scene.environment?.dispose()
    pmrem.dispose()
    renderer.dispose()
  }
}
