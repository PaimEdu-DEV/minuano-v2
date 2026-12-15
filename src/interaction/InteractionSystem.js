import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { interactables } from './Interactable.js';

/**
 * Sistema de interação genérico baseado em raios.
 *
 * Fontes de raio ("sources") são registradas por nome: 'desktop' (centro da tela),
 * 'left' / 'right' (controles VR). Cada fonte fornece origem+direção por quadro.
 * O sistema calcula hover (destaque), foco (painel de informações após um breve
 * intervalo) e encaminha a ação de interação ao objeto apontado.
 *
 * Novos objetos interativos: basta criar um `Interactable` — ele se registra sozinho.
 */
export class InteractionSystem {
  constructor({ infoPanel }) {
    this.infoPanel = infoPanel;
    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = 25;
    this.sources = new Map(); // nome → { active, origin, dir, hit, distance }
    this.heldTargets = new Map();
    this.hovered = new Set();
    this.focusCandidate = null;
    this.focusTime = 0;
    this.focused = null;
    this.primary = 'desktop';
    this.proxies = [];
    this.proxyCount = -1;
  }

  setSource(name, origin, dir, active = true) {
    let s = this.sources.get(name);
    if (!s) {
      s = { origin: new THREE.Vector3(), dir: new THREE.Vector3(), hit: null, distance: Infinity, point: new THREE.Vector3(), active: false };
      this.sources.set(name, s);
    }
    s.active = active;
    if (active) {
      s.origin.copy(origin);
      s.dir.copy(dir).normalize();
    }
    return s;
  }

  deactivate(name) {
    const s = this.sources.get(name);
    if (s) {
      s.active = false;
      s.hit = null;
    }
  }

  setPrimary(name) {
    this.primary = name;
  }

  getHit(name) {
    const s = this.sources.get(name);
    return s && s.active ? s : null;
  }

  update(dt) {
    if (this.proxyCount !== interactables.length) {
      this.proxies = interactables.map((i) => i.proxy);
      this.proxyCount = interactables.length;
    }
    const nowHovered = new Set();
    for (const s of this.sources.values()) {
      s.hit = null;
      if (!s.active) continue;
      this.raycaster.set(s.origin, s.dir);
      const hits = this.raycaster.intersectObjects(this.proxies, false);
      for (const h of hits) {
        const it = h.object.userData.interactable;
        if (!it || !it.enabled || !visibleChain(h.object)) continue;
        if (h.distance > it.infoRange) continue;
        s.hit = it;
        s.distance = h.distance;
        s.point.copy(h.point);
        nowHovered.add(it);
        break;
      }
    }
    for (const it of this.hovered) if (!nowHovered.has(it)) it.onHover(false);
    for (const it of nowHovered) if (!this.hovered.has(it)) it.onHover(true);
    this.hovered = nowHovered;

    // foco: objeto apontado pela fonte primária por um breve intervalo
    let cand = this.getHit(this.primary)?.hit ?? null;
    if (!cand) for (const s of this.sources.values()) if (s.active && s.hit) { cand = s.hit; break; }
    if (cand !== this.focusCandidate) {
      this.focusCandidate = cand;
      this.focusTime = 0;
    } else {
      this.focusTime += dt;
    }
    const next = cand && this.focusTime >= industrialConfig.ui.focusDelay ? cand : cand === this.focused ? cand : null;
    if (next !== this.focused) {
      this.focused?.onFocus(false);
      this.focused = next;
      this.focused?.onFocus(true);
      if (this.focused) this.infoPanel.show(this.focused);
      else this.infoPanel.hide();
    }
  }

  /**
   * GRIP/squeeze: agarra/opera o objeto apontado (para interações VR futuras: alavancas, peças, painéis).
   * O objeto pode implementar onGrab(source) / onRelease(source). Retorna o objeto (ou null).
   */
  grab(name) {
    const s = this.getHit(name);
    const target = this.heldTargets.get(name) ?? (s?.hit && s.distance <= s.hit.interactRange ? s.hit : null);
    if (!target) return null;
    this.grabbed = this.grabbed ?? {};
    this.grabbed[name] = target;
    target.onGrab?.(name);
    return target;
  }

  release(name) {
    const it = this.grabbed?.[name];
    if (!it) return;
    it.onRelease?.(name);
    this.grabbed[name] = null;
  }

  /** Aciona o objeto apontado pela fonte `name`. Retorna o objeto acionado (ou null). */
  interact(name) {
    const heldTarget = this.heldTargets.get(name);
    if (heldTarget) {
      heldTarget.onInteract(name);
      this.infoPanel.refreshTimer = 0;
      return heldTarget;
    }
    const s = this.getHit(name);
    if (!s?.hit) return null;
    if (s.distance > s.hit.interactRange) return null;
    s.hit.onInteract(name);
    this.infoPanel.refreshTimer = 0;
    return s.hit;
  }
}

function visibleChain(o) {
  let p = o.parent;
  while (p) {
    if (!p.visible) return false;
    p = p.parent;
  }
  return true;
}
