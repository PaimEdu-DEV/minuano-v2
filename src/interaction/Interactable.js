import * as THREE from 'three';

const proxyMaterial = new THREE.MeshBasicMaterial({ visible: false });
const outlineMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthTest: true });
const unitEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));

/** Registro global — o InteractionSystem consulta esta lista (novos objetos entram sozinhos). */
export const interactables = [];

/**
 * Objeto interativo genérico.
 *
 * Qualquer equipamento torna-se interativo criando um Interactable com um volume de
 * seleção (caixa invisível) e, opcionalmente, um provedor de informações para o painel espacial.
 *
 *   new Interactable({
 *     id: 'C01', name: 'CARROSSEL 01', kind: 'carousel',
 *     parent: grupo, size: [6,1.2,6], offset: [0,0.6,0],
 *     panelOffset: [0, 2.2, 0],
 *     getInfo: () => ({ title, status, statusColor, rows: [[rótulo, valor]] }),
 *     onInteract: (source) => { ... },
 *   })
 *
 * Métodos de ciclo de vida chamados pelo InteractionSystem:
 *   onHover(bool)  — raio/mira sobre o objeto (destaque)
 *   onFocus(bool)  — atenção sustentada (exibe painel de informações)
 *   onInteract(src)— botão de interação (E / clique / gatilho VR)
 */
export class Interactable {
  constructor({
    id, name, kind = 'equipment', parent, size = [0.3, 0.3, 0.3], offset = [0, 0, 0],
    panelOffset = null, getInfo = null, onInteract = null, interactRange = 6, infoRange = 18,
    showOutline = true, hint = null,
  }) {
    this.id = id;
    this.name = name;
    this.kind = kind;
    this.getInfoFn = getInfo;
    this.onInteractFn = onInteract;
    this.interactRange = interactRange;
    this.infoRange = infoRange;
    this.hint = hint;
    this.enabled = true;

    this.proxy = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), proxyMaterial);
    this.proxy.position.set(offset[0], offset[1], offset[2]);
    this.proxy.userData.interactable = this;
    this.proxy.userData.dynamic = true;
    this.proxy.name = `hit:${id}`;
    parent.add(this.proxy);

    if (showOutline) {
      this.outline = new THREE.LineSegments(unitEdges, outlineMaterial);
      this.outline.scale.set(size[0] * 1.02, size[1] * 1.02, size[2] * 1.02);
      this.outline.visible = false;
      this.outline.raycast = () => {};
      this.proxy.add(this.outline);
    }

    this.panelAnchor = new THREE.Object3D();
    const po = panelOffset ?? [offset[0], offset[1] + size[1] / 2 + 0.35, offset[2]];
    this.panelAnchor.position.set(po[0], po[1], po[2]);
    parent.add(this.panelAnchor);
    interactables.push(this);
  }

  onHover(on) {
    if (this.outline) this.outline.visible = on;
  }

  onFocus(_on) {}

  onInteract(source) {
    if (this.onInteractFn) return this.onInteractFn(source);
    return false;
  }

  getInfo() {
    return this.getInfoFn ? this.getInfoFn() : { title: this.name, rows: [] };
  }

  getPanelPosition(target) {
    return this.panelAnchor.getWorldPosition(target);
  }
}
