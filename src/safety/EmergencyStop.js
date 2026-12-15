import * as THREE from 'three';
import { box, cyl } from '../scene/Prims.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { Interactable } from '../interaction/Interactable.js';
import { ctx } from '../systems/AppContext.js';

let mats = null;
function emats() {
  if (!mats) {
    mats = {
      red: new THREE.MeshStandardMaterial({ color: 0xb3141b, roughness: 0.62, metalness: 0 }),        // termoplástico fosco
      redDark: new THREE.MeshStandardMaterial({ color: 0x7d0e13, roughness: 0.7, metalness: 0 }),
      yellow: new THREE.MeshStandardMaterial({ color: 0xf0c419, roughness: 0.55, metalness: 0 }),
      collar: new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.5, metalness: 0.1 }),
    };
  }
  return mats;
}

/**
 * Botão de parada de emergência Ø40 mm (padrão NR-12 / IEC 60947-5-5): placa amarela com a inscrição
 * EMERGÊNCIA, colar preto de proteção e cogumelo vermelho FOSCO de topo levemente abaulado (trava ao
 * pressionar; destrava pelo RESET). Face frontal voltada para +Z local do `parent`.
 *
 * Por padrão age no sistema todo; `onPress` / `latched` permitem uma emergência LOCAL (ex.: só a célula).
 */
export class EmergencyStop {
  constructor({ id, parent, position, withHousing = true, scale = 1, onPress = null, latched = null, scope = 'Para robôs, carrosséis e transportadores' }) {
    this.id = id;
    this.latched = latched ?? (() => ctx.state.emergencyLatched);
    const g = new THREE.Group();
    g.position.copy(position);
    g.scale.setScalar(scale);
    parent.add(g);
    const M = emats();
    // placa amarela (sobreposta à face) com a inscrição em volta do botão
    if (withHousing) box(g, 0.1, 0.1, 0.006, M.yellow, 0, 0, 0.003);
    else cyl(g, 0.048, 0.006, M.yellow, 0, 0, 0.003, { rx: Math.PI / 2, segments: 32 });
    const txt = labelAtlas.plane(0.088, 0.016, 'estopTxt', ['EMERGÊNCIA'], { width: 280, height: 52, bg: '#f0c419', fg: '#141414', font: 'bold 34px Arial' });
    txt.position.set(0, -0.037, 0.0065);
    g.add(txt);
    // colar preto (protege contra acionamento acidental) + haste
    cyl(g, 0.03, 0.01, M.collar, 0, 0, 0.011, { rx: Math.PI / 2, segments: 32 });
    cyl(g, 0.014, 0.014, M.collar, 0, 0, 0.022, { rx: Math.PI / 2, segments: 16 });
    // cogumelo (móvel): disco Ø40 mm, borda serrilhada e topo pouco abaulado — sem "bolinha"
    this.cap = new THREE.Group();
    this.cap.userData.dynamic = true;
    g.add(this.cap);
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.02, 0.012, 32), M.red);
    head.rotation.x = Math.PI / 2;
    head.position.z = 0.034;
    head.castShadow = true;
    this.cap.add(head);
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.0202, 0.0202, 0.004, 32), M.redDark);   // anel de pega
    grip.rotation.x = Math.PI / 2;
    grip.position.z = 0.029;
    this.cap.add(grip);
    this.group = g;

    this.interactable = new Interactable({
      id, name: 'PARADA DE EMERGÊNCIA', kind: 'emergency', parent: g,
      size: [0.12, 0.12, 0.08], offset: [0, 0, 0.03], panelOffset: [0, 0.3, 0.05], interactRange: 8,
      getInfo: () => ({
        title: `EMERGÊNCIA ${id}`,
        status: this.latched() ? 'ACIONADA (TRAVADA)' : 'NORMAL',
        statusColor: this.latched() ? '#ff4d4d' : '#33d17a',
        rows: [['AÇÃO', scope]],
        footer: this.latched() ? 'Destravar: botão RESET na IHM' : '[E] / gatilho: ACIONAR',
      }),
      onInteract: () => {
        if (onPress) onPress(id);
        else ctx.state.emergencyStop(id);
        this.refresh();
        return true;
      },
    });

    ctx.bus.on('state:changed', () => this.refresh());
    ctx.bus.on('estop:changed', () => this.refresh());
    this.refresh();
  }

  /** Cogumelo afundado enquanto travado. */
  refresh() {
    this.cap.position.z = this.latched() ? -0.01 : 0;
  }
}
