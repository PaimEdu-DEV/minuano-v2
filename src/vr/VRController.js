import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { ctx } from '../systems/AppContext.js';

const VC = industrialConfig.vr;
const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _f = new THREE.Vector3();
const RAY_IDLE = 0xffffff, RAY_HOVER = 0x4cd07d, RAY_PRESS = 0xffd54a;

/**
 * CONTROLES VR (perfil xr-standard; controles físicos ou mãos com pinça).
 *
 *   renderer.xr.getController(i)      → raio de mira (target ray space) — interação e teleporte
 *   renderer.xr.getControllerGrip(i)  → empunhadura (grip space) — modelo 3D do controle e painel de pulso
 *
 *   ESQUERDO  thumbstick ↑ (segurar) = mirar teleporte · soltar = teleportar
 *             (locomoção contínua opcional: ?locomotion=smooth → thumbstick move; gatilho segurado = teleporte)
 *   DIREITO   thumbstick ← → = snap-turn (30°) · ↑ ↓ = altura do usuário (+/− 0,5 m/s)
 *   B / Y     (segurar) = binóculo: vista ampliada (~3×) na direção do olhar
 *   GATILHO   (select)  = interagir com o objeto apontado (qualquer mão)
 *   GRIP      (squeeze) = agarrar/operar (evento para interações futuras) · grip esquerdo = painel de pulso
 *
 * Eventos publicados em ctx.bus (base para interações industriais futuras):
 *   'xr:controller' {hand, connected, profile}   'xr:select' {hand, target}   'xr:squeeze' {hand, target}
 */
export class VRController {
  constructor({ renderer, rig, interaction, teleport, onToggleWrist, onSmoothMove = null, onHeight = null, onConfirm = null, onZoom = null, onZoomGo = null }) {
    this.onZoom = onZoom;
    this.onZoomGo = onZoomGo;
    this.zooming = false;
    this.renderer = renderer;
    this.interaction = interaction;
    this.teleport = teleport;
    this.onToggleWrist = onToggleWrist;
    this.onSmoothMove = onSmoothMove;
    this.onHeight = onHeight;
    this.onConfirm = onConfirm;
    this.locked = false;   // tela de calibração da altura aberta: só altura + OK (nada de teleporte/raios/binóculo)
    this.hands = { left: null, right: null };
    this.snapReady = true;
    this.smooth = (new URLSearchParams(location.search).get('locomotion') ?? VC.locomotion ?? 'teleport') === 'smooth';

    const factory = new XRControllerModelFactory();
    factory.setPath(new URL(`${import.meta.env.BASE_URL}xr-profiles`, location.href).href);   // offline: perfis locais
    this.controllers = [0, 1].map((i) => {
      const ctrl = renderer.xr.getController(i);
      const grip = renderer.xr.getControllerGrip(i);
      grip.add(factory.createControllerModel(grip));
      rig.add(ctrl, grip);
      const state = { index: i, ctrl, grip, source: null, handedness: null, triggerHeld: false, squeezeHeld: false, teleportAim: false };

      // raio de seleção (visível nos dois controles)
      const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      state.rayMat = new THREE.LineBasicMaterial({ color: RAY_IDLE, transparent: true, opacity: 0.6 });
      state.ray = new THREE.Line(rayGeo, state.rayMat);
      state.ray.scale.z = 4;
      state.ray.visible = false;
      state.ray.raycast = () => {};
      ctrl.add(state.ray);
      state.dot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshBasicMaterial({ color: RAY_HOVER }));
      state.dot.visible = false;
      state.dot.raycast = () => {};
      rig.parent ? rig.parent.add(state.dot) : rig.add(state.dot);

      ctrl.addEventListener('connected', (e) => {
        state.source = e.data;
        state.handedness = e.data.handedness === 'none' ? (i === 0 ? 'left' : 'right') : e.data.handedness;
        state.profile = e.data.profiles?.[0] ?? (e.data.hand ? 'mão (hand-tracking)' : 'desconhecido');
        this.hands[state.handedness] = state;
        state.ray.visible = true;
        console.info(`[WebXR] controle ${state.handedness} conectado · ${state.profile}`);
        ctx.bus.emit('xr:controller', { hand: state.handedness, connected: true, profile: state.profile });
      });
      ctrl.addEventListener('disconnected', () => {
        if (state.handedness) {
          this.hands[state.handedness] = null;
          interaction.deactivate(state.handedness);
          ctx.bus.emit('xr:controller', { hand: state.handedness, connected: false });
        }
        state.source = null;
        state.ray.visible = false;
        state.dot.visible = false;
      });
      ctrl.addEventListener('selectstart', () => {
        state.triggerHeld = true;
        if (this.zooming && this.zoomState === state) { this.onZoomGo?.(); return; }   // binóculo aberto: ir até lá
        // gatilho esquerdo segurado = teleporte quando: não há controle direito, ou locomoção contínua
        if (state.handedness === 'left' && (!this.hands.right || this.smooth)) return;
        const target = this.interaction.interact(state.handedness);
        ctx.bus.emit('xr:select', { hand: state.handedness, target: target?.id ?? null });
      });
      ctrl.addEventListener('selectend', () => {
        state.triggerHeld = false;
      });
      ctrl.addEventListener('squeezestart', () => {
        state.squeezeHeld = true;
        if (state.handedness === 'left') this.onToggleWrist?.();
        const target = this.interaction.grab?.(state.handedness);
        ctx.bus.emit('xr:squeeze', { hand: state.handedness, target: target?.id ?? null });
      });
      ctrl.addEventListener('squeezeend', () => {
        state.squeezeHeld = false;
        this.interaction.release?.(state.handedness);
      });
      return state;
    });
  }

  /** Grupo do controle esquerdo (para o painel de pulso). */
  get leftGrip() {
    return this.hands.left?.grip ?? null;
  }

  /** Resumo para o painel de diagnóstico. */
  describe() {
    const list = this.controllers.filter((s) => s.source).map((s) => `${s.handedness} (${s.profile})`);
    return list.length ? `${list.length}: ${list.join(' · ')}` : '0 detectados';
  }

  /** Tela de calibração: analógico (qualquer mão) ↑/↓ muda a altura; gatilho ou A/X confirma. */
  updateCalibration(dt) {
    for (const s of this.controllers) {
      s.ray.visible = false; s.dot.visible = false;
      const gp = s.source?.gamepad;
      if (!gp) continue;
      const ay = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] ?? 0;
      if (this.onHeight && Math.abs(ay) > 0.4) this.onHeight(-Math.sign(ay) * 0.4 * dt);
      const down = !!(gp.buttons?.[0]?.pressed || gp.buttons?.[4]?.pressed);   // gatilho, A (dir.) ou X (esq.)
      if (down && !s._calDown) this.onConfirm?.();
      s._calDown = down;
    }
  }

  update(dt) {
    if (this.locked) { this.updateCalibration(dt); return; }
    // binóculo: segurar B (controle direito) ou Y (esquerdo)
    const zs = this.controllers.find((s) => s.source?.gamepad?.buttons?.[5]?.pressed) ?? null;
    if (!!zs !== this.zooming) { this.zooming = !!zs; this.zoomState = zs; this.onZoom?.(!!zs, zs?.ctrl ?? null); }
    for (const s of this.controllers) {
      if (!s.source) continue;
      const hand = s.handedness;
      s.ctrl.getWorldPosition(_o);
      s.ctrl.getWorldQuaternion(_q);
      _d.set(0, 0, -1).applyQuaternion(_q);
      const gp = s.source.gamepad;
      const ax = gp && gp.axes.length >= 4 ? gp.axes[2] : gp?.axes[0] ?? 0;
      const ay = gp && gp.axes.length >= 4 ? gp.axes[3] : gp?.axes[1] ?? 0;

      if (hand === 'left') {
        const holdTrigger = s.triggerHeld && (!this.hands.right || this.smooth);
        const stickAim = !this.smooth && (ay < -0.6 || (s.teleportAim && ay < -0.25));
        const aimNow = VC.teleportEnabled && (stickAim || holdTrigger);
        if (aimNow) {
          this.teleport.aim(_o, _d);
          s.teleportAim = true;
          this.interaction.deactivate('left');
          s.ray.visible = false;
        } else {
          if (s.teleportAim) {
            s.teleportAim = false;
            this.teleport.commit();
          }
          s.ray.visible = true;
          this.interaction.setSource('left', _o, _d, true);
          // locomoção contínua opcional (direção do olhar, sem aceleração brusca)
          if (this.smooth && this.onSmoothMove && (Math.abs(ax) > 0.15 || Math.abs(ay) > 0.15)) {
            this.renderer.xr.getCamera().getWorldDirection(_f);
            _f.y = 0;
            _f.normalize();
            const right = _d.set(-_f.z, 0, _f.x);
            const speed = VC.smoothSpeed ?? 1.4;
            this.onSmoothMove((_f.x * -ay + right.x * ax) * speed * dt, (_f.z * -ay + right.z * ax) * speed * dt);
          }
        }
      } else {
        this.interaction.setSource('right', _o, _d, true);
        // altura manual (reserva se o piso do óculos estiver errado): analógico direito para CIMA sobe, para BAIXO desce
        if (this.onHeight && Math.abs(ay) > 0.7 && Math.abs(ax) < 0.5) this.onHeight(-Math.sign(ay) * 0.5 * dt);
        if (VC.snapTurnEnabled) {
          if (this.snapReady && Math.abs(ax) > 0.7) {
            this.teleport.snapTurn(-Math.sign(ax) * THREE.MathUtils.degToRad(VC.snapTurnAngle));
            this.snapReady = false;
          } else if (Math.abs(ax) < 0.3) {
            this.snapReady = true;
          }
        }
      }

      // raio: comprimento até o objeto apontado + cor (livre / apontando / pressionado)
      const h = this.interaction.getHit(hand);
      if (s.ray.visible) {
        s.ray.scale.z = h?.hit ? h.distance : 4;
        s.rayMat.color.setHex(s.triggerHeld ? RAY_PRESS : h?.hit ? RAY_HOVER : RAY_IDLE);
        s.dot.visible = !!h?.hit;
        if (h?.hit) s.dot.position.copy(h.point);
      } else {
        s.dot.visible = false;
      }
    }
  }

  /** Desativa raios ao sair do VR. */
  reset() {
    for (const s of this.controllers) {
      s.dot.visible = false;
      s.teleportAim = false;
      s.triggerHeld = s.squeezeHeld = false;
    }
    this.interaction.deactivate('left');
    this.interaction.deactivate('right');
    this.teleport.cancel();
    if (this.zooming) { this.zooming = false; this.onZoom?.(false); }
  }
}
