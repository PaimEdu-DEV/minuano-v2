import * as THREE from 'three'
import { XRControllerModelFactory } from 'three/examples/jsm/webxr/XRControllerModelFactory.js'
import { WalkSpace } from './navigation'

/** Local controller profiles; trigger-held ballistic aim, release to teleport.
 * Same gravity/floor crossing and headset-relative snap-turn as FabricaVirtual.
 */
export function setupVR(renderer: THREE.WebGLRenderer, rig: THREE.Group, scene: THREE.Scene, space: WalkSpace) {
  renderer.xr.enabled = true
  renderer.xr.setFramebufferScaleFactor(0.8)
  renderer.xr.setReferenceSpaceType('local-floor')
  const button = document.querySelector<HTMLButtonElement>('#vr')!
  button.disabled = true
  if (navigator.xr && window.isSecureContext) {
    void navigator.xr.isSessionSupported('immersive-vr').then(ok => {
      button.disabled = !ok; button.textContent = ok ? 'Entrar em VR' : 'VR indisponível'
    }).catch(() => { button.textContent = 'VR indisponível' })
  } else button.textContent = 'VR requer HTTPS / localhost'
  // Three r170 appends '/profilesList.json'; no trailing slash, so offline cache
  // URLs match the manifest exactly (including when deployed below a prefix).
  const factory = new XRControllerModelFactory().setPath(new URL('./xr-profiles', location.href).href)
  const lineGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(65 * 3), 3))
  const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0x167460 })); line.frustumCulled = false; line.visible = false; scene.add(line)
  const marker = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.25, 24), new THREE.MeshBasicMaterial({ color: 0x167460, side: THREE.DoubleSide }))
  marker.rotation.x = -Math.PI / 2; marker.visible = false; scene.add(marker)
  const target = new THREE.Vector3(), head = new THREE.Vector3(), origin = new THREE.Vector3(), dir = new THREE.Vector3(), previous = new THREE.Vector3(), p = new THREE.Vector3()
  const states = [0, 1].map(i => {
    const controller = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i)
    grip.add(factory.createControllerModel(grip)); rig.add(controller, grip)
    const s = { controller, aiming: false, valid: false, turned: false, source: null as XRInputSource | null }
    controller.addEventListener('connected', ev => { s.source = ev.data })
    controller.addEventListener('disconnected', () => { s.source = null; s.aiming = false })
    controller.addEventListener('selectstart', () => { s.aiming = true; s.valid = false })
    controller.addEventListener('selectend', () => {
      if (s.aiming && s.valid) {
        renderer.xr.getCamera().getWorldPosition(head)
        rig.position.x += target.x - head.x; rig.position.z += target.z - head.z
      }
      s.aiming = false; s.valid = false
    })
    return s
  })
  const reset = () => { states.forEach(s => { s.aiming = s.valid = s.turned = false }); line.visible = marker.visible = false }
  const camera = rig.children.find(c => c instanceof THREE.PerspectiveCamera) as THREE.PerspectiveCamera
  const savedRotation = new THREE.Quaternion()
  renderer.xr.addEventListener('sessionstart', () => {
    if (document.pointerLockElement) document.exitPointerLock()
    savedRotation.copy(camera.quaternion); camera.position.y = 0; camera.quaternion.identity()
    document.body.classList.add('in-vr'); button.textContent = 'Sair de VR'
    const session = renderer.xr.getSession() as XRSession & { supportedFrameRates?: Float32Array; updateTargetFrameRate?: (rate: number) => Promise<void> }
    if (session.supportedFrameRates && Array.from(session.supportedFrameRates).includes(72)) void session.updateTargetFrameRate?.(72).catch(() => {})
  })
  renderer.xr.addEventListener('sessionend', () => {
    reset(); camera.position.set(0, 1.65, 0); camera.quaternion.copy(savedRotation)
    document.body.classList.remove('in-vr'); button.textContent = 'Entrar em VR'
  })
  button.addEventListener('click', () => {
    const active = renderer.xr.getSession()
    if (active) { void active.end(); return }
    void navigator.xr!.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] })
      .then(session => renderer.xr.setSession(session)).catch(error => {
        document.querySelector('#status')!.textContent = `VR: ${(error as Error).message}`
      })
  })
  return () => {
    line.visible = marker.visible = false
    if (!renderer.xr.isPresenting) return
    for (const s of states) {
      const axes = s.source?.gamepad?.axes, axis = axes ? axes[axes.length >= 4 ? 2 : 0] ?? 0 : 0
      if (Math.abs(axis) < 0.25) s.turned = false
      if (Math.abs(axis) > 0.65 && !s.turned) {
        renderer.xr.getCamera().getWorldPosition(head)
        const a = -Math.sign(axis) * Math.PI / 4, c = Math.cos(a), sin = Math.sin(a)
        const x = rig.position.x - head.x, z = rig.position.z - head.z
        rig.position.x = head.x + c * x + sin * z; rig.position.z = head.z - sin * x + c * z
        rig.rotation.y += a; s.turned = true
      }
    }
    // One visible arc/target, even if both triggers are held.
    const active = states.find(s => s.aiming)
    states.forEach(s => { s.valid = false })
    if (!active) return
    active.controller.getWorldPosition(origin)
    dir.set(0, 0, -1).transformDirection(active.controller.matrixWorld).multiplyScalar(7)
    const attr = lineGeo.getAttribute('position') as THREE.BufferAttribute
    previous.copy(origin); let count = 0, hit = false
    for (let i = 0; i <= 64; i++) {
      const t = i * 0.04
      p.copy(origin).addScaledVector(dir, t); p.y -= 4.9 * t * t
      if (p.y < 0 && previous.y >= 0) {
        const k = previous.y / (previous.y - p.y)
        p.lerpVectors(previous, p, k); p.y = 0.015; target.copy(p); hit = true
      }
      attr.setXYZ(count++, p.x, p.y, p.z); previous.copy(p)
      if (hit) break
    }
    active.valid = hit && origin.distanceTo(target) <= 12 && space.allowed(target.x, target.z)
    line.material.color.setHex(active.valid ? 0x167460 : 0xb13d2c)
    attr.needsUpdate = true; lineGeo.setDrawRange(0, count); line.visible = true
    marker.visible = active.valid; marker.position.copy(target)
  }
}
