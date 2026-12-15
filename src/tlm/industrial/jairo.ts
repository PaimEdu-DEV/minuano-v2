import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import jairoUrl from './models/empilhadeira-jairo.glb?url'

/**
 * Empilhadeira do Jaíro (modelo do Miudos3D, com ele dirigindo). Carrega em segundo plano (8 MB) depois dos modelos
 * industriais; até chegar, o veículo aparece com o modelo da KUKA. Mesmo esqueleto de nós (Veiculo, Mastro,
 * Estagio_interno, Carro_porta_garfos, Roda_*), então a classe Forklift do vendor anima igual.
 */
let model: GLTF | null = null
let pending: Promise<GLTF> | undefined
export const jairoModel = () => model
export function loadJairo(): Promise<GLTF> {
  return pending ??= new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(jairoUrl)
    .then(g => { g.scene.traverse((o: any) => { if (o.isMesh) o.castShadow = o.receiveShadow = true }); model = g; return g })
    .catch(error => { pending = undefined; throw error })
}
