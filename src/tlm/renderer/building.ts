import * as THREE from 'three'
import { buildPavilion } from '../industrial/miudos/Pavilion.js'

// Galpão que envolve o layout: o pavilhão do Miudos3D (src/industrial/miudos/Pavilion.js) dimensionado ao layout.
// No editor, setPavilionCutaway esconde a cobertura e as paredes do lado da câmera (efeito casa de bonecas).

const texCache = new Map<string, THREE.CanvasTexture>()

function canvasTexture(key: string, size: number, draw: (g: CanvasRenderingContext2D, s: number) => void): THREE.CanvasTexture {
  let t = texCache.get(key)
  if (t) return t
  const c = document.createElement('canvas')
  c.width = c.height = size
  draw(c.getContext('2d')!, size)
  t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  texCache.set(key, t)
  return t
}

/** Piso de concreto polido: base cinza com ruído e juntas de dilatação a cada tile. */
const concrete = () => canvasTexture('concrete', 512, (g, s) => {
  g.fillStyle = '#a7a9a8'
  g.fillRect(0, 0, s, s)
  const img = g.getImageData(0, 0, s, s)
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 22
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n
  }
  g.putImageData(img, 0, 0)
  for (let k = 0; k < 40; k++) { // manchas suaves
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '90,90,90' : '200,200,200'},0.05)`
    g.beginPath(); g.arc(Math.random() * s, Math.random() * s, 20 + Math.random() * 60, 0, Math.PI * 2); g.fill()
  }
  g.strokeStyle = 'rgba(70,70,70,0.55)'; g.lineWidth = 2
  g.strokeRect(1, 1, s - 2, s - 2)
})

export interface BuildingSize { minX: number; maxX: number; minZ: number; maxZ: number; topY: number }

/** Galpão do Miudos3D em volta do layout: 6 m de folga, pé-direito mínimo 12 m (ou 4 m acima do ponto mais alto). */
export function buildFactory(b: BuildingSize): THREE.Group {
  const margin = 6
  const minX = b.minX - margin, maxX = b.maxX + margin, minZ = b.minZ - margin, maxZ = b.maxZ + margin
  const W = maxX - minX, D = maxZ - minZ, H = Math.max(12, b.topY + 4)
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2
  const g = buildPavilion({ minX, maxX, minZ, maxZ, height: H })

  // piso de concreto claro (como no Miudos) com a faixa de segurança junto às paredes
  const floorTex = concrete().clone()
  floorTex.needsUpdate = true
  floorTex.repeat.set(W / 6, D / 6)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshStandardMaterial({ map: floorTex, color: 0xf2f3f3, roughness: 0.55, metalness: 0.05 }))
  floor.rotation.x = -Math.PI / 2
  floor.position.set(cx, -0.005, cz)
  floor.name = 'piso'
  g.add(floor)
  const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf2c200 })
  const o = 1.5, t = 0.12
  for (const [w, d, x, z] of [[W - 2 * o, t, cx, minZ + o], [W - 2 * o, t, cx, maxZ - o], [t, D - 2 * o, minX + o, cz], [t, D - 2 * o, maxX - o, cz]]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), stripeMat)
    m.rotation.x = -Math.PI / 2
    m.position.set(x, 0.002, z)
    g.add(m)
  }
  return g
}

/** Libera geometrias/materiais do pavilhão (texturas-base ficam em cache; clones são liberados). */
export function disposeFactory(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.geometry.dispose()
    for (const mat of ([] as THREE.Material[]).concat(m.material)) {
      const map = (mat as THREE.MeshStandardMaterial).map
      if (map && !map.userData.shared && ![...texCache.values()].includes(map as THREE.CanvasTexture)) map.dispose()
      mat.dispose()
    }
  })
}
