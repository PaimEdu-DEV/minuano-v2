// Leitura de arquivos 3D para o importador do editor (o player não carrega este módulo nem o OpenCascade).
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MODEL_EXTENSIONS, cadFormat, ext, meshOf } from './model3d'
import type { CadFormat, CadReply, CadResult } from './occtWorker'

function cadToObject(r: CadResult): THREE.Group {
  const g = new THREE.Group(), mats = new Map<string, THREE.Material>()
  for (const m of r.meshes) {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3))
    if (m.normals && m.normals.length === m.positions.length) geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3))
    geo.setIndex(new THREE.BufferAttribute(m.index, 1))
    const c = m.color ?? [0.72, 0.74, 0.76], key = c.join(',')
    let mat = mats.get(key)
    if (!mat) mats.set(key, mat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace), metalness: 0.2, roughness: 0.6 }))
    const mesh = new THREE.Mesh(geo, mat); mesh.name = m.name; g.add(mesh)
  }
  return g
}

/** OpenCascade num Worker próprio; cancelar termina o Worker e libera a memória. */
function readCadInWorker(bytes: Uint8Array, format: CadFormat, signal?: AbortSignal): Promise<CadResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./occtWorker.ts', import.meta.url), { type: 'module' })
    const end = () => { worker.terminate(); signal?.removeEventListener('abort', abort) }
    const abort = () => { end(); reject(new DOMException('Importação cancelada', 'AbortError')) }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = (e: MessageEvent<CadReply>) => { end(); if (e.data.ok) resolve(e.data.result); else reject(new Error(e.data.error)) }
    worker.onerror = e => { e.preventDefault(); end(); reject(new Error(e.message || 'Falha no conversor STEP/IGES')) }
    worker.postMessage({ bytes, format }, [bytes.buffer as ArrayBuffer])
  })
}

/** Lê qualquer formato suportado para um Object3D cru (unidades e eixos do arquivo). */
export async function readModelFile(file: File, signal?: AbortSignal): Promise<THREE.Object3D> {
  const e = ext(file.name), cad = cadFormat(e)
  if (cad) return cadToObject(await readCadInWorker(new Uint8Array(await file.arrayBuffer()), cad, signal))
  const buf = await file.arrayBuffer(), text = () => new TextDecoder().decode(buf)
  switch (e) {
    case 'glb': case 'gltf': return (await new GLTFLoader().parseAsync(e === 'glb' ? buf : text(), '')).scene
    case 'obj': { const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js'); return new OBJLoader().parse(text()) }
    case 'stl': { const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js'); return meshOf(new STLLoader().parse(buf)) }
    case 'ply': { const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js'); return meshOf(new PLYLoader().parse(buf)) }
    case 'fbx': { const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js'); return new FBXLoader().parse(buf, '') }
    case '3mf': { const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js'); return new ThreeMFLoader().parse(buf) }
    case 'dae': { const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js'); const r = new ColladaLoader().parse(text(), ''); if (!r) throw new Error('Arquivo DAE inválido'); return r.scene }
    case 'amf': { const { AMFLoader } = await import('three/examples/jsm/loaders/AMFLoader.js'); return new AMFLoader().parse(buf) }
    case 'wrl': case 'vrml': { const { VRMLLoader } = await import('three/examples/jsm/loaders/VRMLLoader.js'); return new VRMLLoader().parse(text(), '') }
    case 'usdz': { const { USDZLoader } = await import('three/examples/jsm/loaders/USDZLoader.js'); return new USDZLoader().parse(buf) }
  }
  throw new Error(`Formato .${e} não suportado. Formatos aceitos: ${MODEL_EXTENSIONS.join(' ')}`)
}

