import * as THREE from 'three';
import { cyl } from '../scene/Prims.js';
import { LayerGripper, GRIPPER } from './LayerGripper.js';
import { RollerGripper, ROLLER } from './RollerGripper.js';

/**
 * FERRAMENTAS DOS ROBÔS — registro único (menu de garras, Equipamentos, robô).
 * Cada robô aponta para uma ferramenta pelo id (cellLayout → robot.toolId); 'none' = sem garra.
 * Nova garra = nova entrada aqui com create(flange) e a mesma interface
 * (configureFor / actuate / hold / release; length = TCP abaixo do flange; placeLift opcional).
 */
const num = (v, d = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

export const TOOLS = [
  {
    id: 'GV-01', name: 'Garra de camada a vácuo', kind: 'Vácuo com espuma', sizeX: GRIPPER.sizeX, sizeZ: GRIPPER.sizeZ,
    create: (flange) => new LayerGripper(flange),
    specs: () => [
      ['Área de pega', `${num(GRIPPER.sizeX)} × ${num(GRIPPER.sizeZ)} m`],
      ['Espuma', `${num(GRIPPER.foamThickness * 1000, 0)} mm`],
      ['Compressão sob vácuo', `${num(GRIPPER.foamCompress * 1000, 0)} mm`],
      ['Comprimento da ferramenta', `${num(GRIPPER.TOOL_LENGTH)} m`],
      ['Acionamento do vácuo', `${num(GRIPPER.actuateTime, 1)} s`],
    ],
  },
  {
    id: 'GC-01', name: 'Garra de cortina de roletes', kind: 'Cortina de roletes + grampos e prensas', sizeX: ROLLER.sizeX, sizeZ: ROLLER.sizeZ,
    create: (flange) => new RollerGripper(flange),
    specs: () => [
      ['Área de pega', `${num(ROLLER.sizeX)} × ${num(ROLLER.sizeZ)} m`],
      ['Cortina', `${ROLLER.rollers} roletes Ø ${num(ROLLER.rollerRadius * 2000, 0)} mm`],
      ['Retenção', 'grampos laterais + 4 prensas'],
      ['Comprimento da ferramenta', `${num(ROLLER.TOOL_LENGTH + ROLLER.spacer)} m (com prolongador de ${num(ROLLER.spacer)} m)`],
      ['Abrir / fechar a cortina', `${num(ROLLER.actuateTime, 1)} s`],
    ],
  },
];

export const toolById = (id) => TOOLS.find((t) => t.id === id) ?? null;
export const toolName = (id) => toolById(id)?.name ?? 'Sem garra';

/** Flange sem ferramenta: o robô aguarda até receber uma garra. */
class NoTool {
  constructor(flange) {
    this.none = true;
    this.length = GRIPPER.TOOL_LENGTH;
    this.root = new THREE.Group();
    this.root.name = 'NoTool';
    flange.add(this.root);
    cyl(this.root, 0.13, 0.04, 'motorGray', 0, -0.02, 0, { segments: 20 });
    this.held = [];
    this.closed = 0;
    this.layerHalf = { x: 0.5, z: 0.45 };
    this.boxHeight = 0.3;
  }
  configureFor(x, z, h = this.boxHeight) { this.layerHalf = { x, z }; this.boxHeight = h; }
  *actuate() {}
  hold() {}
  release() { return []; }
}

/** Monta a ferramenta `id` no flange (fora da fusão estática: pode ser trocada a qualquer momento). */
export function createTool(id, flange) {
  const t = toolById(id);
  const tool = t ? t.create(flange) : new NoTool(flange);
  tool.root.userData.noBake = true;
  return tool;
}
