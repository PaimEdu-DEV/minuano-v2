// Pop-up "Caixa personalizada": a caixa em 3D com setas para esticar (comprimento, largura, altura) e campos em mm
// com setinhas logo abaixo. Salvar devolve a caixa; quem chamou grava no projeto (Project.boxTypes).
import * as THREE from 'three'
import type { BoxType } from '../shared/model'
import { BOX_LIMITS, clampBox } from '../shared/boxTypes'

type Axis = 0 | 1 | 2   // 0 comprimento (x), 1 largura (z), 2 altura (y)
const AXES: { dir: THREE.Vector3; color: number; label: string }[] = [
  { dir: new THREE.Vector3(1, 0, 0), color: 0xe5484d, label: 'Comprimento' },
  { dir: new THREE.Vector3(0, 0, 1), color: 0x3e7bfa, label: 'Largura' },
  { dir: new THREE.Vector3(0, 1, 0), color: 0x30a46c, label: 'Altura' },
]
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function openBoxEditor(initial: BoxType | null, defaultName: string): Promise<{ name: string; size: [number, number, number] } | null> {
  return new Promise(resolve => {
    const size = (initial ? initial.size : [0.4, 0.3, 0.25]).map((v, i) => clampBox(v, i)) as [number, number, number]
    const m = document.createElement('div')
    m.className = 'scrim'
    m.innerHTML = `<div class="dialog box-editor" role="dialog" aria-modal="true">
      <h3>${initial ? 'Editar caixa personalizada' : 'Nova caixa personalizada'}</h3>
      <div class="f"><label>Nome</label><input id="bx-name" type="text" maxlength="60" value="${esc(initial?.name ?? defaultName)}"></div>
      <canvas id="bx-3d" width="560" height="300"></canvas>
      <p class="mut bx-hint">Arraste as setas coloridas para esticar a caixa. Arraste o fundo para girar a vista.</p>
      <div class="bx-dims">${AXES.map((a, i) => `<label><span><i style="background:#${a.color.toString(16).padStart(6, '0')}"></i>${a.label} (mm)</span>
        <input data-ax="${i}" type="number" step="10" min="${BOX_LIMITS[i][0] * 1000}" max="${BOX_LIMITS[i][1] * 1000}" value="${Math.round(size[i] * 1000)}"><small class="mut">${BOX_LIMITS[i][0] * 1000} a ${BOX_LIMITS[i][1] * 1000} mm</small></label>`).join('')}</div>
      ${initial ? '<p class="mut">As outras origens que usam esta caixa também mudam.</p>' : ''}
      <div class="dialog-actions"><button id="bx-no">Cancelar</button><button id="bx-ok" class="primary">Salvar</button></div></div>`
    document.body.appendChild(m)
    const canvas = m.querySelector<HTMLCanvasElement>('#bx-3d')!
    const inputs = Array.from(m.querySelectorAll<HTMLInputElement>('[data-ax]'))
    const nameInput = m.querySelector<HTMLInputElement>('#bx-name')!

    // cena
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    const scene = new THREE.Scene()
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(2, 4, 3); scene.add(sun)
    const camera = new THREE.PerspectiveCamera(35, canvas.width / canvas.height, 0.01, 50)
    const grid = new THREE.GridHelper(3, 30, 0x9aa1ad, 0xd3d7de); scene.add(grid)
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xc49a66, roughness: 0.85 }))
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x6b4a26 }))
    const tape = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xd9c7a3, roughness: 0.6 }))
    scene.add(box, edges, tape)
    const handles = AXES.map((a, i) => {
      const g = new THREE.Group()
      const mat = new THREE.MeshBasicMaterial({ color: a.color, depthTest: false })
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.12), mat); shaft.position.y = 0.06
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.07, 18), mat); tip.position.y = 0.15
      const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.22), new THREE.MeshBasicMaterial({ visible: false })); pick.position.y = 0.1
      g.add(shaft, tip, pick); g.userData.axis = i; g.renderOrder = 10
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), a.dir)
      scene.add(g); return g
    })
    let yaw = 0.7, pitch = 0.45
    let view = { r: 1, h: 0 }   // enquadramento: fica parado enquanto arrasta uma seta (senão a câmera foge e a seta dispara)
    const reframe = () => { view = { r: Math.max(size[0], size[1], size[2]) * 2.6 + 0.4, h: size[2] / 2 } }
    const layout = () => {
      const [L, W, H] = size
      box.scale.set(L, H, W); box.position.y = H / 2
      edges.scale.copy(box.scale); edges.position.copy(box.position)
      tape.scale.set(L + 0.002, 0.004, Math.min(0.06, W * 0.2)); tape.position.y = H + 0.001
      handles[0].position.set(L / 2, H / 2, 0); handles[1].position.set(0, H / 2, W / 2); handles[2].position.set(0, H, 0)
      if (!drag) reframe()
      const r = view.r, target = new THREE.Vector3(0, view.h, 0)
      camera.position.set(target.x + r * Math.cos(pitch) * Math.sin(yaw), target.y + r * Math.sin(pitch), target.z + r * Math.cos(pitch) * Math.cos(yaw))
      camera.lookAt(target)
      for (const h of handles) h.scale.setScalar(r / 1.6)
      renderer.render(scene, camera)
    }
    const setSize = (i: number, v: number, fromInput = false) => {
      size[i] = clampBox(v, i)
      if (!fromInput) inputs[i].value = String(Math.round(size[i] * 1000))
      layout()
    }

    // arrastar
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    const toNdc = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(ndc, camera) }
    /** ponto do eixo (que passa pela origem da alça) mais perto do raio do mouse: distância ao longo do eixo */
    const alongAxis = (origin: THREE.Vector3, dir: THREE.Vector3) => {
      const w0 = origin.clone().sub(ray.ray.origin), b = dir.dot(ray.ray.direction), d = dir.dot(w0), e2 = ray.ray.direction.dot(w0)
      const den = 1 - b * b
      return den < 1e-6 ? 0 : (b * e2 - d) / den
    }
    let drag: { axis: Axis; origin: THREE.Vector3; start: number; size0: number } | null = null
    let orbit: { x: number; y: number; yaw: number; pitch: number } | null = null
    const hitHandle = () => { const hit = ray.intersectObjects(handles, true)[0]; let o = hit?.object; while (o && o.userData.axis === undefined) o = o.parent!; return o ? o.userData.axis as Axis : null }
    canvas.addEventListener('pointerdown', e => {
      toNdc(e); canvas.setPointerCapture(e.pointerId)
      const axis = hitHandle()
      if (axis !== null) {
        const origin = axis === 2 ? new THREE.Vector3() : new THREE.Vector3(0, size[2] / 2, 0)
        drag = { axis, origin, start: alongAxis(origin, AXES[axis].dir), size0: size[axis] }
      } else orbit = { x: e.clientX, y: e.clientY, yaw, pitch }
    })
    canvas.addEventListener('pointermove', e => {
      toNdc(e)
      if (drag) {
        const t = alongAxis(drag.origin, AXES[drag.axis].dir)
        // altura cresce para cima a partir do chão; comprimento/largura crescem para os dois lados (centro fixo)
        const delta = (t - drag.start) * (drag.axis === 2 ? 1 : 2)
        const step = e.shiftKey ? 0.001 : 0.01
        setSize(drag.axis, Math.round((drag.size0 + delta) / step) * step)
      } else if (orbit) {
        yaw = orbit.yaw - (e.clientX - orbit.x) * 0.01
        pitch = Math.max(0.05, Math.min(1.4, orbit.pitch + (e.clientY - orbit.y) * 0.01))
        layout()
      } else canvas.style.cursor = hitHandle() !== null ? 'grab' : 'default'
    })
    const up = () => { const was = drag; drag = null; orbit = null; if (was) layout() }
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up)

    // digitando: fora do limite fica vermelho e a caixa para no limite; ao sair do campo o número volta para o limite
    inputs.forEach((inp, i) => inp.addEventListener('input', () => {
      const v = parseFloat(inp.value), [lo, hi] = BOX_LIMITS[i]
      const bad = !Number.isFinite(v) || v < lo * 1000 || v > hi * 1000
      inp.setCustomValidity(bad ? `Use de ${lo * 1000} a ${hi * 1000} mm.` : ''); inp.classList.toggle('bad', bad)
      if (Number.isFinite(v) && v > 0) setSize(i, v / 1000, true)
    }))
    inputs.forEach((inp, i) => inp.addEventListener('change', () => { inp.value = String(Math.round(size[i] * 1000)); inp.setCustomValidity(''); inp.classList.remove('bad') }))

    const close = (r: { name: string; size: [number, number, number] } | null) => {
      renderer.dispose(); scene.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); for (const mt of [o.material].flat()) mt.dispose() } })
      m.remove(); document.removeEventListener('keydown', keys, true); resolve(r)
    }
    const save = () => close({ name: nameInput.value.trim() || defaultName, size: size.map((v, i) => clampBox(v, i)) as [number, number, number] })
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(null) } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); save() } }
    document.addEventListener('keydown', keys, true)
    m.querySelector('#bx-no')!.addEventListener('click', () => close(null))
    m.querySelector('#bx-ok')!.addEventListener('click', save)
    layout()
    nameInput.focus(); nameInput.select()
  })
}
