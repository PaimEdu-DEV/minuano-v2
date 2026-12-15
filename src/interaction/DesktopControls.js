import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { colliders } from './Colliders.js';

const PC = industrialConfig.player;
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _o = new THREE.Vector3();

/**
 * Modo desktop: WASD + mouse (pointer lock), Shift corre, E interage, ESC menu.
 * Sem Pointer Lock disponível: arrastar com o botão esquerdo para olhar; clique = interagir.
 * Celular/tablet (toque): analógico virtual (`stick`), arrastar para olhar e botões — ver MobileControls.
 * Move o "rig" do jogador (o mesmo usado pelo VR) com colisão 2D.
 */
export class DesktopControls {
  constructor({ camera, rig, domElement, interaction, onMenu, onKey }) {
    this.camera = camera;
    this.rig = rig;
    this.interaction = interaction;
    this.enabled = true;
    this.keys = new Set();
    this.velocity = new THREE.Vector3();
    this.stick = { x: 0, y: 0 };      // analógico virtual (−1…1; y > 0 = para a frente)
    this.touchDevice = matchMedia('(pointer: coarse)').matches;
    this.touchMode = false;           // controles de toque ativos (fora do menu)
    this.controls = new PointerLockControls(camera, domElement);
    this.controls.pointerSpeed = 0.8;
    this.onMenu = onMenu;
    this.controls.addEventListener('unlock', () => this.enabled && !this.dragMode && onMenu(true));
    this.controls.addEventListener('lock', () => onMenu(false));

    // Fallback sem Pointer Lock (iframe, permissão negada…): arrastar com o botão esquerdo para olhar.
    this.dragMode = false;
    this.dragging = null;
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ');

    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      if (e.code === 'Escape' && this.dragMode) {
        this.dragMode = false;
        onMenu(true);
        return;
      }
      this.keys.add(e.code);
      if (this.fly && (e.code === 'Space' || e.code.startsWith('Control'))) e.preventDefault();   // Ctrl+W/S/D não aciona atalhos do navegador
      if (e.code === 'KeyE' && !e.repeat && this.isLocked) this.interact();
      onKey?.(e);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    domElement.addEventListener('mousedown', (e) => {
      if (!this.enabled || e.button !== 0) return;
      if (this.controls.isLocked) this.interact();
      else if (this.dragMode) this.dragging = { x: e.clientX, y: e.clientY, moved: 0 };
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.dragging.x, dy = e.clientY - this.dragging.y;
      this.dragging.x = e.clientX;
      this.dragging.y = e.clientY;
      this.dragging.moved += Math.abs(dx) + Math.abs(dy);
      this.look(dx, dy);
    });
    window.addEventListener('mouseup', () => {
      if (this.dragging && this.dragging.moved < 4) this.interact(); // clique sem arrastar = interagir
      this.dragging = null;
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** Captura o mouse (Pointer Lock). Se indisponível, entra no modo "arrastar para olhar". */
  lock() {
    if (this.touchDevice) {
      this.onTouchEnter?.();          // ainda dentro do toque do usuário (tela cheia exige o gesto)
      this.touchMode = true;
      this.onMenu(false);
      return;
    }
    const fallback = () => {
      if (this.controls.isLocked || this.dragMode || !this.enabled) return;
      this.dragMode = true;
      this.onMenu(false);
    };
    document.addEventListener('pointerlockerror', fallback, { once: true });
    try {
      const r = this.controls.domElement.requestPointerLock?.();
      if (r?.catch) r.catch(fallback);
    } catch {
      fallback();
    }
    setTimeout(fallback, 400);
  }

  get isLocked() {
    return this.controls.isLocked || this.dragMode || this.touchMode;
  }

  /** Sai dos controles de toque e abre o menu. */
  exitTouch() {
    this.touchMode = false;
    this.stick.x = this.stick.y = 0;
    this.keys.clear();
    this.onMenu(true);
  }

  /** Gira a visão por um arraste de (dx, dy) pixels (mouse sem pointer lock ou toque). */
  look(dx, dy, k = 0.004) {
    this.euler.setFromQuaternion(this.camera.quaternion);
    this.euler.y -= dx * k;
    this.euler.x = THREE.MathUtils.clamp(this.euler.x - dy * k, -1.45, 1.45);
    this.camera.quaternion.setFromEuler(this.euler);
  }

  interact() {
    return this.interaction.interact('desktop');
  }

  setEnabled(v) {
    this.enabled = v;
    if (!v && this.controls.isLocked) this.controls.unlock();
    if (!v) this.dragMode = this.touchMode = false;
    this.keys.clear();
  }

  /** Olha para um ponto (mundo) — usado no spawn e nos teleportes. */
  lookAt(x, y, z) {
    this.camera.getWorldPosition(_o);
    const yaw = Math.atan2(-(x - _o.x), -(z - _o.z)) - this.rig.rotation.y;
    const pitch = Math.atan2(y - _o.y, Math.hypot(x - _o.x, z - _o.z));
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
  }

  update(dt) {
    // raio de interação pelo centro da tela
    this.camera.getWorldPosition(_o);
    this.camera.getWorldDirection(_f);
    this.interaction.setSource('desktop', _o, _f, this.enabled);
    if (!this.enabled || !this.isLocked) {
      this.velocity.set(0, 0, 0);
      return;
    }
    const k = this.keys;
    if (this.fly) return this.updateFly(dt, k);
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) + this.stick.y;
    const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + this.stick.x;
    _f.y = 0;
    _f.normalize();
    _r.crossVectors(_f, this.camera.up).normalize();
    const speed = PC.walkSpeed * (k.has('ShiftLeft') || k.has('ShiftRight') ? PC.runMultiplier : 1);
    const target = new THREE.Vector3().addScaledVector(_f, fwd).addScaledVector(_r, side);
    const m = target.length();                 // analógico: velocidade proporcional ao desvio
    if (m > 1) target.divideScalar(m);
    target.multiplyScalar(speed);
    // aceleração suave (conforto)
    this.velocity.lerp(target, Math.min(1, dt * 10));
    const p = this.rig.position;
    const next = { x: p.x + this.velocity.x * dt, z: p.z + this.velocity.z * dt };
    if (this.terrain) {
      // piso · escada · mezanino (a altura dos pés acompanha os degraus)
      const res = this.terrain.resolveMove(p, next, PC.radius, colliders);
      p.set(res.x, res.y, res.z);
      return;
    }
    colliders.resolve(next, PC.radius);
    p.x = next.x;
    p.z = next.z;
  }

  /** Modo voar (igual ao Prima; só PC): WASD na direção do olhar, Espaço sobe, C ou Q desce, Shift acelera. Sem colisão. */
  setFly(on) {
    if (this.touchDevice) return false;
    this.fly = !!on;
    this.velocity.set(0, 0, 0);
    if (!this.fly) this.rig.position.y = 0;   // volta ao piso (o terreno do layout acerta degrau/mezanino no próximo passo)
    return this.fly;
  }

  updateFly(dt, k) {
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const up = (k.has('Space') ? 1 : 0) - (k.has('KeyC') || k.has('KeyQ') ? 1 : 0);   // C/Q desce (Ctrl+W fechava a aba)
    _f.y = 0; _f.normalize();
    _r.crossVectors(_f, this.camera.up).normalize();
    const speed = (this.flySpeed ?? 6) * (k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1);
    const target = new THREE.Vector3().addScaledVector(_f, fwd).addScaledVector(_r, side);
    if (target.lengthSq() > 1) target.normalize();
    target.y = up;
    target.multiplyScalar(speed);
    this.velocity.lerp(target, Math.min(1, dt * 8));
    const p = this.rig.position;
    p.addScaledVector(this.velocity, dt);
    p.y = THREE.MathUtils.clamp(p.y, 0, this.flyCeiling ?? 30);
    const B = this.bounds;   // voando também não sai do galpão
    if (B) { p.x = THREE.MathUtils.clamp(p.x, B.minX + 0.4, B.maxX - 0.4); p.z = THREE.MathUtils.clamp(p.z, B.minZ + 0.4, B.maxZ - 0.4); }
  }
}
