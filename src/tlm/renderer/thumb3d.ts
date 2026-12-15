import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { Equipment } from '../shared/model'
import { buildEquipment } from './equipment3d'
import type { CatalogItem } from './catalog'

/** Miniaturas 3D da Biblioteca: renderiza as próprias peças (mesmos materiais/texturas da cena) num canvas fora da tela. */
let ctx: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera } | null = null
const cache = new Map<string, string>()

function setup() {
  if (ctx) return ctx
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.setClearColor(0x000000, 0)
  const scene = new THREE.Scene()
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.6
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404650, 0.9))
  const sun = new THREE.DirectionalLight(0xffffff, 1.4)
  sun.position.set(30, 60, 20)
  scene.add(sun)
  return (ctx = { renderer, scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500) })
}

/** PNG (data URL) da peça em vista isométrica, enquadrada pelo seu volume. `px` é o lado em pixels reais. */
export function renderThumb(item: CatalogItem, px = 144): string {
  const hit = cache.get(item.id)
  if (hit) return hit
  const { renderer, scene, camera } = setup()
  const root = new THREE.Group()
  item.build().forEach((p, i) => {
    const e: Equipment = { ...p, id: `thumb-${item.id}-${i}`, name: item.name, hidden: false, locked: false, connections: [] }
    root.add(buildEquipment(e, true))
  })
  scene.add(root)
  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root), c = box.getCenter(new THREE.Vector3())
  const dir = new THREE.Vector3(1, 0.8, 1).normalize()
  camera.position.copy(c).addScaledVector(dir, 100)
  camera.lookAt(c)
  camera.updateMatrixWorld(true)
  // enquadra projetando os 8 cantos do volume no plano da câmera
  let half = 0.1
  const view = camera.matrixWorldInverse
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const v = new THREE.Vector3(x, y, z).applyMatrix4(view)
    half = Math.max(half, Math.abs(v.x), Math.abs(v.y))
  }
  half *= 1.04
  camera.left = -half; camera.right = half; camera.top = half; camera.bottom = -half
  camera.updateProjectionMatrix()
  renderer.setSize(px, px, false)
  renderer.render(scene, camera)
  const url = renderer.domElement.toDataURL('image/png')
  scene.remove(root)
  cache.set(item.id, url)
  return url
}
