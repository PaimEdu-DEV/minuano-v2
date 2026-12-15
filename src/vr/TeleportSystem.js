import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { layout } from '../config/layout.js';
import { colliders } from '../interaction/Colliders.js';

const VC = industrialConfig.vr;
const MAX_PTS = 200;   // arco longo (alcance de ~25 m; chega ao mezanino direto do piso)
const _head = new THREE.Vector3();
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _prev = new THREE.Vector3();

/**
 * Teleporte com arco parabólico, alvo válido apenas no piso livre (fora de máquinas e
 * áreas cercadas), atração para os 7 pontos de teleporte e fade curto para conforto.
 * Também usado pelo desktop (atalhos 1–7 e menu).
 */
export class TeleportSystem {
  constructor({ scene, rig, camera }) {
    this.rig = rig;
    this.camera = camera;
    this.points = layout.teleportPoints;
    this.aiming = false;
    this.valid = false;
    this.target = new THREE.Vector3();
    this.snapPoint = null;
    this.targetY = 0;
    // superfícies de destino: piso (y = 0) + mezanino (adicionadas pelo SceneManager)
    this.surfaces = [{ y: 0, contains: () => true, walkable: (x, z) => colliders.isTeleportValid(x, z) }];

    // arco
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_PTS * 3), 3));
    this.arcMat = new THREE.LineBasicMaterial({ color: 0x4cd07d, transparent: true, opacity: 0.85 });
    this.arc = new THREE.Line(g, this.arcMat);
    this.arc.frustumCulled = false;
    this.arc.visible = false;
    scene.add(this.arc);

    // retícula
    this.reticleMat = new THREE.MeshBasicMaterial({ color: 0x4cd07d, transparent: true, opacity: 0.9, depthWrite: false });
    this.reticle = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 40).rotateX(-Math.PI / 2), this.reticleMat);
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 3).rotateX(-Math.PI / 2), this.reticleMat);
    arrow.position.set(0, 0.01, -0.38);
    this.reticle.add(arrow);
    this.reticle.visible = false;
    scene.add(this.reticle);

    // marcadores dos pontos de teleporte (visíveis durante a mira)
    this.pads = new THREE.Group();
    this.pads.visible = false;
    const padMat = new THREE.MeshBasicMaterial({ color: 0x4cd07d, transparent: true, opacity: 0.35, depthWrite: false });
    const padGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.02, 32, 1, true);
    for (const t of this.points) {
      const m = new THREE.Mesh(padGeo, padMat);
      m.position.set(t.x, (t.y ?? 0) + 0.02, t.z);
      this.pads.add(m);
      this.pads.add(makeLabel(t.name, t.x, t.z, t.y ?? 0));
    }
    scene.add(this.pads);

    // fade de conforto (esfera escura em volta da cabeça)
    this.fadeMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false, depthWrite: false });
    this.fade = new THREE.Mesh(new THREE.SphereGeometry(0.25, 12, 8), this.fadeMat);
    this.fade.renderOrder = 1000;
    this.fade.visible = false;
    camera.add(this.fade);
    this.fadeState = null;
  }

  /** Atualiza a mira a partir de origem/direção (controle VR). */
  aim(origin, dir) {
    this.aiming = true;
    this.arc.visible = true;
    this.reticle.visible = true;
    this.pads.visible = true;
    const pos = this.arc.geometry.attributes.position;
    const v0 = 12.5;
    _v.copy(dir).normalize().multiplyScalar(v0);
    _p.copy(origin);
    let n = 0, hit = false;
    const dt = 0.03;
    pos.setXYZ(n++, _p.x, _p.y, _p.z);
    let surface = null;
    for (let i = 1; i < MAX_PTS && !hit; i++) {
      _prev.copy(_p);
      _p.addScaledVector(_v, dt);
      _v.y -= 9.8 * dt;
      // primeira superfície cruzada de cima para baixo (degraus, mezanino e, por fim, o piso)
      for (const sf of this.surfaces) {
        if (sf.heightAt) {
          // superfície inclinada (escada): compara a altura do arco com a da rampa nos dois pontos
          const h1 = sf.heightAt(_p.x, _p.z);
          if (h1 === null || _p.y >= h1) continue;
          const h0 = sf.heightAt(_prev.x, _prev.z) ?? h1;
          if (_prev.y < h0) continue;
          const k = (_prev.y - h0) / ((_prev.y - h0) - (_p.y - h1));
          const x = _prev.x + (_p.x - _prev.x) * k, z = _prev.z + (_p.z - _prev.z) * k;
          const y = sf.heightAt(x, z) ?? h1;
          _p.set(x, y, z);
          surface = sf;
          hit = true;
          break;
        }
        if (_prev.y >= sf.y && _p.y < sf.y) {
          const k = (_prev.y - sf.y) / (_prev.y - _p.y);
          const x = _prev.x + (_p.x - _prev.x) * k, z = _prev.z + (_p.z - _prev.z) * k;
          if (!sf.contains(x, z)) continue;
          _p.set(x, sf.y, z);
          surface = sf;
          hit = true;
          break;
        }
      }
      pos.setXYZ(n++, _p.x, hit ? _p.y + 0.01 : _p.y, _p.z);
    }
    pos.needsUpdate = true;
    this.arc.geometry.setDrawRange(0, n);
    this.arc.geometry.computeBoundingSphere();

    this.snapPoint = null;
    if (hit) {
      this.target.set(_p.x, _p.y, _p.z);
      this.targetY = _p.y;
      for (const t of this.points) {
        if (Math.abs((t.y ?? 0) - _p.y) < 0.5 && Math.hypot(t.x - _p.x, t.z - _p.z) < 0.9) {
          this.snapPoint = t;
          this.targetY = t.y ?? 0;
          this.target.set(t.x, this.targetY, t.z);
          break;
        }
      }
      this.camera.getWorldPosition(_head);
      const dist = Math.hypot(this.target.x - _head.x, this.target.z - _head.z);
      this.valid = dist <= VC.teleportMaxRange && (!!this.snapPoint || surface.walkable(this.target.x, this.target.z));
    } else {
      this.valid = false;
    }
    const col = this.valid ? 0x4cd07d : 0xe0533d;
    this.arcMat.color.setHex(col);
    this.reticleMat.color.setHex(col);
    this.reticle.visible = hit;
    this.reticle.position.copy(this.target).setY(this.target.y + 0.015);
    // a seta indica a direção de visada (do usuário para o alvo / ou do ponto de teleporte)
    this.camera.getWorldPosition(_head);
    const look = this.snapPoint ? this.snapPoint.lookAt : { x: this.target.x * 2 - _head.x, z: this.target.z * 2 - _head.z };
    this.reticle.rotation.y = Math.atan2(-(look.x - this.target.x), -(look.z - this.target.z));
  }

  cancel() {
    this.aiming = false;
    this.arc.visible = false;
    this.reticle.visible = false;
    this.pads.visible = false;
  }

  /** Executa o teleporte mirado (se válido). */
  commit() {
    const ok = !!(this.aiming && this.valid);
    const target = this.target.clone();
    const sp = this.snapPoint;
    this.cancel();
    if (ok) this.teleportTo(target.x, target.z, sp ? sp.lookAt : null, this.targetY);
    return ok;
  }

  /** Move o rig para que a CABEÇA do usuário fique sobre (x,z). Opcionalmente gira para olhar `lookAt`. */
  teleportTo(x, z, lookAt = null, y = 0, onArrive = null) {
    this.fadeState = { t: 0, phase: 'out', x, z, y, lookAt, onArrive };
    this.fade.visible = true;
  }

  applyMove({ x, z, y = 0, lookAt, onArrive }) {
    if (lookAt && this.rotateTowards) this.rotateTowards(x, z, lookAt);
    this.camera.getWorldPosition(_head);
    this.rig.position.x += x - _head.x;
    this.rig.position.z += z - _head.z;
    this.rig.position.y = y + (this.heightOffset ?? 0); // nível de destino (+ compensação do espaço 'local')
    onArrive?.();
  }

  /** Snap-turn: gira o rig em torno da posição da cabeça. */
  snapTurn(angle) {
    this.camera.getWorldPosition(_head);
    const r = this.rig;
    r.position.sub(_head).applyAxisAngle(new THREE.Vector3(0, 1, 0), angle).add(_head);
    r.rotation.y += angle;
  }

  update(dt) {
    const f = this.fadeState;
    if (!f) return;
    const T = VC.teleportFade;
    f.t += dt;
    if (f.phase === 'out') {
      this.fadeMat.opacity = Math.min(1, f.t / T);
      if (f.t >= T) {
        this.applyMove(f);
        f.phase = 'in';
        f.t = 0;
      }
    } else {
      this.fadeMat.opacity = Math.max(0, 1 - f.t / T);
      if (f.t >= T) {
        this.fadeState = null;
        this.fade.visible = false;
      }
    }
  }
}

function makeLabel(text, x, z, y = 0) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(14,20,26,0.85)';
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#7ee2a2';
  g.font = 'bold 48px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 50);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.scale.set(1.0, 0.19, 1);
  s.position.set(x, y + 1.1, z);
  s.renderOrder = 998;
  return s;
}
