import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { box, cyl, V } from '../scene/Prims.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { EmergencyStop } from '../safety/EmergencyStop.js';
import { HMI } from './HMI.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';

const SW = 0.54, SH = 0.335;   // tela 24" 16:10 (área ativa), vidro de borda a borda

let glassMat = null;
function glass() {
  // vidro frontal: reflexo discreto sobre a tela (translúcido, sem esconder o conteúdo)
  glassMat ??= new THREE.MeshStandardMaterial({ color: 0x0b0e12, roughness: 0.06, metalness: 0.6, transparent: true, opacity: 0.12, depthWrite: false });
  return glassMat;
}

/**
 * POSTO DE OPERAÇÃO da célula — PAINEL TOUCHSCREEN atual: tela de 24" em vidro preto de borda a borda
 * (moldura fina de alumínio anodizado), presa por braço articulado numa coluna redonda de alumínio sobre
 * base pesada. Os comandos START / STOP / RESET / MAN são TECLAS DE TOQUE na própria tela; o único botão
 * físico é a EMERGÊNCIA, num módulo lateral (para SÓ a célula; o RESET da tela a rearma).
 * Face de comando voltada para +Z local.
 */
export class OperatorStation {
  constructor({ cell, parent, position, yaw = 0 }) {
    this.root = new THREE.Group();
    this.root.position.copy(position);
    this.root.rotation.y = yaw;
    parent.add(this.root);
    const r = this.root;
    // base redonda pesada + coluna de alumínio escovado com anel de acabamento
    cyl(r, 0.2, 0.025, 'steelDark', 0, 0.0125, 0, { segments: 40 });
    cyl(r, 0.05, 0.02, 'plasticBlack', 0, 0.035, 0, { segments: 24 });
    cyl(r, 0.036, 1.02, 'aluminium', 0, 0.045 + 0.51, 0, { segments: 24 });
    cyl(r, 0.042, 0.03, 'plasticBlack', 0, 1.07, 0, { segments: 24 });
    // braço articulado até a placa VESA
    box(r, 0.06, 0.05, 0.16, 'plasticBlack', 0, 1.1, 0.06);
    // painel: carcaça fina, moldura de alumínio e tela (inclinado para o operador)
    const head = new THREE.Group();
    head.position.set(0, 1.3, 0.15);
    head.rotation.x = -0.22;
    r.add(head);
    box(head, 0.14, 0.14, 0.03, 'aluminium', 0, -0.03, -0.035);                      // placa VESA
    box(head, SW + 0.04, SH + 0.04, 0.03, 'plasticBlack', 0, 0, -0.015);              // carcaça
    box(head, SW + 0.044, SH + 0.044, 0.004, 'aluminium', 0, 0, -0.026);               // moldura (perfil lateral)
    box(head, 0.12, 0.004, 0.01, 'aluminium', 0, -(SH / 2 + 0.014), 0.002);           // detalhe da base da moldura
    // módulo lateral da emergência (direita do operador)
    box(head, 0.11, 0.17, 0.05, 'plasticBlack', SW / 2 + 0.075, -0.06, -0.01);
    box(head, 0.11, 0.008, 0.05, 'safetyYellow', SW / 2 + 0.075, 0.029, -0.01);
    layoutAudit.capture(r,`${cell.id}-IHM`,'hmi');
    mergeStatic(r, { name: 'operatorStation' });

    // teclas de toque desenhadas na tela (estado aceso / piscando como lâmpadas)
    const s = ctx.state;
    const halted = () => s.isHalted || !!cell.estopLatched;
    const reset = () => (cell.estopLatched ? cell.resetEstop(`IHM ${cell.id}`) : s.reset(cell.id));
    this.keys = [
      { id: `${cell.id}-START`, label: 'START', color: '#1fb35a', isLit: () => s.state === SystemState.RUNNING && !cell.estopLatched, action: () => s.start(cell.id), info: 'Partida automática' },
      { id: `${cell.id}-STOP`, label: 'STOP', color: '#e0a020', isLit: () => s.state === SystemState.STOPPED, action: () => { s.stop(cell.id); return true; }, info: 'Parada controlada' },
      { id: `${cell.id}-RESET`, label: 'RESET', color: '#3b82f6', isLit: halted, blink: true, action: reset, info: 'Rearma a emergência (da célula ou geral)' },
      { id: `${cell.id}-MAN`, label: 'MAN / AUTO', color: '#8b5cf6', isLit: () => s.manualMode, action: () => { s.setManual(!s.manualMode, cell.id); return true; }, info: 'Alterna o modo manual' },
    ];
    for (const k of this.keys) k.pressT = 0;
    this.hmi = new HMI({ cell, parent: head, position: V(0, 0, 0.0015), width: SW, height: SH, keys: this.keys });
    const gl = new THREE.Mesh(new THREE.PlaneGeometry(SW + 0.03, SH + 0.03), glass());
    gl.position.z = 0.003;
    gl.raycast = () => {};
    gl.userData.noBake = true;
    head.add(gl);
    const ch = this.hmi.canvas.height;
    this.keys.forEach((k, i) => {
      const q = this.hmi.keyRect(i);
      k.interactable = new Interactable({
        id: k.id, name: k.label, kind: 'button', parent: head,
        size: [(q.w / 960) * SW, (q.h / ch) * SH, 0.02], offset: [((q.x + q.w / 2) / 960 - 0.5) * SW, (0.5 - (q.y + q.h / 2) / ch) * SH, 0.01],
        panelOffset: [0, 0.4, 0.1], interactRange: 8,
        getInfo: () => ({ title: `TECLA ${k.label}`, status: k.isLit() ? 'ATIVA' : 'NORMAL', statusColor: k.color, rows: [['FUNÇÃO', k.info]], footer: '[E] / gatilho: tocar' }),
        onInteract: () => { k.pressT = 0.25; this.hmi.poke(); return k.action(); },
      });
    });
    // EMERGÊNCIA DA CÉLULA no módulo lateral — se a célula não tem emergência própria, age no sistema
    this.estop = new EmergencyStop({
      id: `${cell.id}-ES1`, parent: head, position: V(SW / 2 + 0.075, -0.07, 0.015), withHousing: false, scale: 0.92,
      onPress: cell.emergencyStop ? (id) => cell.emergencyStop(id) : null,
      latched: cell.emergencyStop ? () => cell.estopLatched : null,
      scope: cell.emergencyStop ? `Para só a ${cell.name.toLowerCase()} (robô, carrossel e paletes)` : undefined,
    });
    // logotipo Teknike na traseira do painel (visto de quem passa por trás)
    const back = labelAtlas.imagePlane(0.36, 0.11, 'logo:hmiBack', 'logoFull', { bg: '#14171b', pad: 0.04, px: 512 });
    back.position.set(0, 0.1, -0.0305);   // acima da placa VESA
    back.rotation.y = Math.PI;
    head.add(back);

    this.interactable = new Interactable({
      id: `${cell.id}-IHM`, name: `IHM ${cell.name}`, kind: 'hmi', parent: head,
      size: [SW, SH * 0.68, 0.03], offset: [0, SH * 0.16, 0.01], panelOffset: [0, 0.5, 0.15], showOutline: true,
      getInfo: () => ({
        title: `IHM — ${cell.name}`,
        status: cell.estopLatched ? 'EMERGÊNCIA DA CÉLULA' : ctx.state.state === SystemState.RUNNING ? 'AUTOMÁTICO' : ctx.state.state,
        statusColor: cell.estopLatched ? '#ff4d4d' : '#4c9dff',
        rows: [['TELA', 'Toque nas teclas da base'], ['EMERGÊNCIA', 'Para só esta célula'], ['RESET', 'Rearma a célula']],
      }),
    });

    // colisão: no piso bloqueia o piso; sobre o mezanino bloqueia só a passarela (não o piso embaixo)
    const wp = r.position;
    colliders.addBox(wp.x, wp.z + Math.cos(yaw) * 0.08, 0.72, 0.5, yaw, { tag: 'operator', level: wp.y < 0.5 ? null : 'mezz' });
  }

  update(dt) {
    for (const k of this.keys) if (k.pressT > 0) { k.pressT -= dt; if (k.pressT <= 0) this.hmi.poke(); }
    this.hmi.update(dt);
  }
}
