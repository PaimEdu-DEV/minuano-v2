import * as THREE from 'three'
import type { WalkSpace } from './navigation'

/** Personagem do Miudos3D (industrialConfig.player + DesktopControls): mesmas medidas e o mesmo passo. */
export const PLAYER = {
  eyeHeight: 1.65,     // altura dos olhos (m)
  radius: 0.28,        // raio de colisão
  walkSpeed: 1.6,      // m/s (passo normal)
  runMultiplier: 4.2,  // Shift: corrida ~6,7 m/s
}

export interface WalkInput { forward: number; side: number; run: boolean }

const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _t = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0)

/** Lê WASD/setas/Shift de um conjunto de teclas (KeyboardEvent.code). */
export function keyInput(keys: Set<string>, stick = { x: 0, y: 0 }): WalkInput {
  return {
    forward: Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown')) + stick.y,
    side: Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft')) + stick.x,
    run: keys.has('ShiftLeft') || keys.has('ShiftRight'),
  }
}

/**
 * Anda no plano do piso na direção do olhar, com aceleração suave (conforto) e colisão 2D contra o galpão e os
 * equipamentos. `pos` é o ponto dos pés (x/z mudam; y fica). Analógico: velocidade proporcional ao desvio.
 */
export class Walker {
  readonly velocity = new THREE.Vector3()
  step(pos: THREE.Vector3, camera: THREE.Camera, input: WalkInput, dt: number, space: WalkSpace | null) {
    camera.getWorldDirection(_f); _f.y = 0
    if (_f.lengthSq() < 1e-8) _f.set(0, 0, -1)
    _f.normalize(); _r.crossVectors(_f, _up).normalize()
    const speed = PLAYER.walkSpeed * (input.run ? PLAYER.runMultiplier : 1)
    _t.set(0, 0, 0).addScaledVector(_f, input.forward).addScaledVector(_r, input.side)
    const m = _t.length(); if (m > 1) _t.divideScalar(m)
    _t.multiplyScalar(speed)
    this.velocity.lerp(_t, Math.min(1, dt * 10))
    const dx = this.velocity.x * dt, dz = this.velocity.z * dt
    if (space) space.move(pos, dx, dz)
    else { pos.x += dx; pos.z += dz }
  }
  stop() { this.velocity.set(0, 0, 0) }
}
