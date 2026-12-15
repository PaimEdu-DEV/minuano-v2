import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import { OfficialPalletizerAsset, MinuanoLayoutAsset, dequantize, materials, productBank } from './vendor/index.js'
import officialUrl from './models/PMI.vr.glb?url'
import wrapperUrl from './models/rotoplat.glb?url'
import minuanoUrl from './models/minuano.glb?url'
import kitUrl from './models/conveyor-parts.glb?url'
import { VideoConveyorKit } from './kit/VideoConveyor.js'
import cartonLogoUrl from './models/boxprint-TEK.png'
import robopacLogoUrl from './models/robopac-logo.png'
import { labelAtlas } from './vendor/index.js'

export const industrialAssets: { ready: boolean; official: any; wrapper: GLTF | null; minuano: any; kit: VideoConveyorKit | null; robopacLogo: THREE.Texture | null } = { ready: false, official: null, wrapper: null, minuano: null, kit: null, robopacLogo: null }
let pending: Promise<void> | undefined
export function loadIndustrialAssets(buffers?: { official: ArrayBuffer; wrapper: ArrayBuffer; minuano: ArrayBuffer }): Promise<void> {
  return pending ??= prepare(buffers).catch(error => { pending = undefined; throw error })
}
async function prepare(buffers?: { official: ArrayBuffer; wrapper: ArrayBuffer; minuano: ArrayBuffer }) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const parse = (key: keyof NonNullable<typeof buffers>, url: string) => buffers ? loader.parseAsync(buffers[key], '') : loader.loadAsync(url)
  const [official, wrapper, minuano, kit] = await Promise.all([parse('official', officialUrl), parse('wrapper', wrapperUrl), parse('minuano', minuanoUrl), loadKit(!buffers)])
  if (typeof document !== 'undefined') {
    const icon=await new Promise<HTMLImageElement>((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src=cartonLogoUrl})
    labelAtlas.images.set('logoIcon',icon)
    materials.init()
  }
  else {
    // The browser uses the donor's exact textures. Headless geometry/IK tests need no canvas.
    for (const name of ['wood','steelPainted','steelDark','galvanized','stainless','aluminium','checkerPlate','safetyYellow','hazard','chain','robotOrange','robotDark','motorGray','rubber','plasticBlack','plasticGray','plasticBlue','cable','cableOrange','labelWhite','fencePost','fenceFrame','fenceMesh','foam','vacuumFoam','roller','rollerStill','belt']) materials.cache.set(name, new THREE.MeshStandardMaterial({ name, color: 0xaaaaaa }))
    materials.textures.roller = new THREE.Texture()
  }
  for (const material of materials.cache.values()) material.userData.shared = true
  const asset = new OfficialPalletizerAsset()
  asset.source = official.scene; asset.source.updateMatrixWorld(true); asset.prepare()
  const step = new MinuanoLayoutAsset()
  step.root = minuano.scene; step.root.updateMatrixWorld(true)
  const normals = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()
  step.root.traverse((o: THREE.Object3D) => {
    step.nodes.set(o.userData.name ?? o.name, o)
    if (!(o instanceof THREE.Mesh)) return
    dequantize(o.geometry)
    if (!o.geometry.attributes.normal) {
      if (!normals.has(o.geometry)) normals.set(o.geometry, toCreasedNormals(o.geometry, Math.PI / 6))
      o.geometry = normals.get(o.geometry)!
    }
    for (const m of [o.material].flat()) { m.roughness = 0.75; m.metalness = 0.1; m.side = THREE.DoubleSide }
  })
  step.paint()
  for (const root of [asset.source, step.root, wrapper.scene]) markShared(root)
  industrialAssets.official = asset; industrialAssets.wrapper = wrapper; industrialAssets.minuano = step; industrialAssets.kit = kit
  industrialAssets.robopacLogo = await loadLogo(robopacLogoUrl)
  industrialAssets.ready = true
}

export function markShared(root: THREE.Object3D) {
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    o.geometry.userData.shared = true
    o.userData.shared = true
    for (const m of [o.material].flat()) m.userData.shared = true
  })
}

/** One bank per browser scene, keeping all moving pallets and cartons instanced. */
export function initProductBank(scene: THREE.Object3D) {
  if (productBank.scene === scene) return
  if (productBank.scene) {
    productBank.palletMesh?.removeFromParent()
    for (const mesh of productBank.skuMeshes.values()) mesh.removeFromParent()
  }
  productBank.scene = scene
  if (productBank.palletMesh) scene.add(productBank.palletMesh)
  else productBank.setPalletAssets(industrialAssets.official.palletGeometry, materials.get('wood'))
  for (const mesh of productBank.skuMeshes.values()) scene.add(mesh)
}

export function updateProducts(scene: THREE.Object3D) {
  scene.updateMatrixWorld(true)
  productBank.update()
}

/** Kit oficial de esteiras da Teknike (lona, tapete modular, roletes). Só no navegador; se falhar, o app segue sem ele. */
async function loadKit(enabled: boolean): Promise<VideoConveyorKit | null> {
  if (!enabled || typeof document === 'undefined') return null
  try { return await VideoConveyorKit.load(kitUrl) } catch (error) { console.warn('Kit de esteiras Teknike indisponível', error); return null }
}

/** Logo da Robopac Brasil (modelos/robopac-logo.png) como textura, para a torre da envolvedora. Sem DOM (testes), fica sem logo. */
async function loadLogo(url: string): Promise<THREE.Texture | null> {
  if (typeof document === 'undefined') return null
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url })
    const tex = new THREE.Texture(img); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.needsUpdate = true
    return tex
  } catch (error) { console.warn('Logo da Robopac indisponível', error); return null }
}
