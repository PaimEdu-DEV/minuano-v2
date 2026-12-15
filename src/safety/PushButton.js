import * as THREE from 'three';
import { materials } from '../materials/MaterialLibrary.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { cyl } from '../scene/Prims.js';
import { Interactable } from '../interaction/Interactable.js';

/**
 * Botão de comando iluminado Ø22 mm (START / STOP / RESET / MAN).
 * `isLit()` controla o anel luminoso; `blink` faz piscar quando aceso.
 */
export class PushButton {
  constructor({ id, label, color, parent, position, action, isLit = () => false, blink = false, info = null }) {
    this.color = new THREE.Color(color);
    this.isLit = isLit;
    this.blink = blink;
    this.pressT = 0;

    const g = new THREE.Group();
    g.position.copy(position);
    parent.add(g);
    cyl(g, 0.02, 0.006, 'aluminium', 0, 0, 0.003, { rx: Math.PI / 2, segments: 20 });
    this.mat = new THREE.MeshStandardMaterial({ color: this.color, roughness: 0.35, emissive: this.color, emissiveIntensity: 0 });
    this.cap = cyl(g, 0.015, 0.014, this.mat, 0, 0, 0.012, { rx: Math.PI / 2, segments: 20 });
    this.cap.userData.indicator = true;
    // placa de identificação
    const lbl = labelAtlas.plane(0.06, 0.016, `btn:${label}`, [label], { width: 192, height: 52, bg: '#1b1c1f', fg: '#f0f0f0', font: 'bold 32px Arial' });
    lbl.position.set(0, -0.035, 0.001);
    g.add(lbl);

    this.interactable = new Interactable({
      id, name: label, kind: 'button', parent: g, size: [0.06, 0.06, 0.06], offset: [0, 0, 0.01],
      panelOffset: [0, 0.18, 0.05], interactRange: 8,
      getInfo: info ?? (() => ({ title: `BOTÃO ${label}`, rows: [], footer: '[E] / gatilho: pressionar' })),
      onInteract: () => {
        this.pressT = 0.18;
        return action();
      },
    });
  }

  update(dt, time) {
    if (this.pressT > 0) this.pressT -= dt;
    this.cap.position.z = this.pressT > 0 ? 0.006 : 0.012;
    const lit = this.isLit() && (!this.blink || Math.floor(time * 2) % 2 === 0);
    this.mat.emissiveIntensity = lit ? 1.6 : 0.0;
  }
}
