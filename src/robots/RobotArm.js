import * as THREE from 'three';
import { industrialConfig, deg } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, cyl, rod, tube, V } from '../scene/Prims.js';
import { RobotGripper } from './RobotGripper.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { tween, ease, angleDelta, clamp } from '../animation/Tween.js';

export const RobotState = Object.freeze({ IDLE: 'IDLE', PICKING: 'PICKING', MOVING: 'MOVING', PLACING: 'PLACING', FAULT: 'FAULT', MANUAL: 'MANUAL' });
const RobotStateLabel = { IDLE: 'AGUARDANDO', PICKING: 'PEGANDO CAIXA', MOVING: 'EM MOVIMENTO', PLACING: 'DEPOSITANDO', FAULT: 'FALHA / PARADO', MANUAL: 'MANUAL' };

const RC = industrialConfig.robots;
const GC = industrialConfig.gripper;

/**
 * Robô industrial de paletização (4 eixos + rotação de ferramenta, punho sempre vertical).
 *
 * Cadeia cinemática:
 *   base (fixa) → turret [A1, giro Y] → shoulder [A2, Z] → lowerArm → elbow [A3, Z]
 *   → upperArm → wrist [compensação, mantém flange horizontal] → flange [A6, giro Y] → garra
 * + barra do paralelogramo e cilindro compensador (atualizados a cada pose).
 *
 * IK analítica planar (2 elos) — suficiente para demonstração; não substitui o controlador real.
 */
export class RobotArm {
  constructor({ id, name, base, homeYaw = 0, parent, carouselName }) {
    this.id = id;
    this.name = name;
    this.carouselName = carouselName;
    this.phase = RobotState.IDLE;
    this.cycles = 0;
    this.lastCycleTime = 0;
    this.target = '—';

    this.root = new THREE.Group();
    this.root.name = `Robot:${id}`;
    this.root.position.set(base.x, 0, base.z);
    parent.add(this.root);

    this.shoulderY = RC.pedestalHeight + RC.shoulderHeight;
    this.buildBase();
    this.buildArm();
    mergeStatic(this.staticBase, { name: `${id}:base` });

    // pose inicial (joints em ângulos absolutos de elo)
    this.joints = { yaw: deg(homeYaw), a: deg(95), b: deg(-15), tool: 0 };
    this.applyJoints();

    colliders.addCircle(base.x, base.z, 0.75, { tag: id });

    this.interactable = new Interactable({
      id, name, kind: 'robot', parent: this.root,
      size: [1.1, 2.4, 1.1], offset: [0, 1.2, 0], panelOffset: [0, 3.3, 0],
      getInfo: () => this.getInfo(),
    });

    ctx.tags.register(`${id}.state`, { get: () => this.state });
    ctx.tags.register(`${id}.cycles`, { get: () => this.cycles });
    ctx.tags.register(`${id}.joints`, { get: () => ({ ...this.joints }) });
  }

  get state() {
    const s = ctx.state.state;
    if (s === SystemState.EMERGENCY_STOP || s === SystemState.FAULT) return RobotState.FAULT;
    if (s === SystemState.MANUAL) return RobotState.MANUAL;
    return this.phase;
  }

  // ───────────────────────────── modelagem ─────────────────────────────
  buildBase() {
    const g = new THREE.Group();
    this.staticBase = g;
    this.root.add(g);
    // chapa de ancoragem + chumbadores
    boxOn(g, 1.15, 0.03, 1.15, 'steelDark', 0, 0, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      cyl(g, 0.025, 0.05, 'galvanized', sx * 0.5, 0.045, sz * 0.5, { segments: 8 });
    }
    // pedestal
    boxOn(g, 0.8, RC.pedestalHeight - 0.05, 0.8, 'steelPainted', 0, 0.03, 0);
    boxOn(g, 0.9, 0.03, 0.9, 'steelDark', 0, RC.pedestalHeight - 0.03, 0);
    // base fixa do robô (A1)
    cyl(g, 0.42, 0.18, 'robotDark', 0, RC.pedestalHeight + 0.09, 0, { segments: 32 });
    // caixa de conexão + cabo de potência até o piso
    box(g, 0.22, 0.16, 0.12, 'robotDark', -0.42, RC.pedestalHeight + 0.08, 0);
    tube(g, [V(-0.5, RC.pedestalHeight + 0.06, 0), V(-0.75, RC.pedestalHeight - 0.1, 0.05), V(-0.95, 0.05, 0.1), V(-1.6, 0.03, 0.25)], 0.025, 'cable');
    tube(g, [V(-0.5, RC.pedestalHeight + 0.1, 0.05), V(-0.78, RC.pedestalHeight - 0.05, 0.12), V(-0.98, 0.05, 0.18), V(-1.6, 0.03, 0.35)], 0.018, 'cableOrange');
  }

  buildArm() {
    const P = RC.pedestalHeight;
    const a1 = RC.shoulderOffset, L2 = RC.lowerArm, L3 = RC.upperArm;

    // A1 — carrossel do robô
    const turret = new THREE.Group();
    turret.position.y = P + 0.18;
    turret.userData.dynamic = true;
    this.root.add(turret);
    this.turret = turret;
    const tStatic = new THREE.Group();
    turret.add(tStatic);
    cyl(tStatic, 0.4, 0.14, 'robotOrange', 0, 0.07, 0, { segments: 32 });
    // coluna em "garfo" até o ombro
    const sh = RC.shoulderHeight - 0.18;
    box(tStatic, 0.7, 0.32, 0.62, 'robotOrange', a1 * 0.4, 0.3, 0);
    box(tStatic, 0.36, sh - 0.1, 0.12, 'robotOrange', a1, (sh + 0.1) / 2 + 0.1, 0.27);
    box(tStatic, 0.36, sh - 0.1, 0.12, 'robotOrange', a1, (sh + 0.1) / 2 + 0.1, -0.27);
    // motor A1 + motor A2 (lado do ombro)
    cyl(tStatic, 0.09, 0.26, 'motorGray', -0.2, 0.55, 0.18, { segments: 16 });
    cyl(tStatic, 0.11, 0.3, 'motorGray', a1, sh, 0.47, { rx: Math.PI / 2, segments: 16 });
    cyl(tStatic, 0.115, 0.04, 'robotDark', a1, sh, 0.62, { rx: Math.PI / 2, segments: 16 });
    // apoio traseiro do compensador
    box(tStatic, 0.16, 0.2, 0.08, 'robotOrange', a1 - 0.42, 0.34, 0.2);
    // pacote de cabos do turret
    tube(tStatic, [V(-0.25, 0.3, -0.25), V(-0.35, 0.6, -0.36), V(a1 - 0.1, sh + 0.1, -0.4)], 0.035, 'cable');
    mergeStatic(tStatic, { name: `${this.id}:turret` });

    // A2 — ombro
    const shoulder = new THREE.Group();
    shoulder.position.set(a1, sh, 0);
    turret.add(shoulder);
    this.shoulder = shoulder;
    shoulder.userData.dynamic = true;
    const la = new THREE.Group();
    shoulder.add(la);
    cyl(la, 0.2, 0.42, 'robotOrange', 0, 0, 0, { rx: Math.PI / 2, segments: 24 });
    box(la, 0.24, L2, 0.28, 'robotOrange', 0, L2 / 2, 0);
    box(la, 0.18, L2 * 0.7, 0.3, 'robotOrange', -0.03, L2 / 2, 0);
    cyl(la, 0.17, 0.36, 'robotOrange', 0, L2, 0, { rx: Math.PI / 2, segments: 24 });
    // cabos ao longo do braço inferior
    tube(la, [V(-0.14, 0.1, -0.2), V(-0.18, L2 * 0.5, -0.19), V(-0.12, L2 - 0.05, -0.2)], 0.03, 'cable');
    mergeStatic(la, { name: `${this.id}:lowerArm` });

    // manivela do paralelogramo (gira com o braço superior)
    const crank = new THREE.Group();
    crank.position.set(a1, sh, 0);
    turret.add(crank);
    crank.userData.dynamic = true;
    box(crank, 0.4, 0.12, 0.08, 'robotOrange', -0.17, 0, -0.25);
    cyl(crank, 0.07, 0.1, 'robotDark', -0.35, 0, -0.25, { rx: Math.PI / 2, segments: 12 });
    this.crank = crank;
    // barra do paralelogramo
    const pRod = new THREE.Group();
    turret.add(pRod);
    pRod.userData.dynamic = true;
    box(pRod, 0.07, L2, 0.07, 'robotOrange', 0, L2 / 2, 0);
    this.pRod = pRod;

    // cilindro compensador (corpo + haste)
    this.balBody = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 14), materials.get('robotDark'));
    this.balRod = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10), materials.get('stainless'));
    [this.balBody, this.balRod].forEach((m) => { m.castShadow = true; m.userData.dynamic = true; turret.add(m); });
    this.balFixed = V(a1 - 0.42, 0.38, 0.2);

    // A3 — cotovelo / braço superior
    const elbow = new THREE.Group();
    elbow.position.set(0, L2, 0);
    shoulder.add(elbow);
    this.elbow = elbow;
    elbow.userData.dynamic = true;
    const ua = new THREE.Group();
    elbow.add(ua);
    box(ua, L3, 0.2, 0.22, 'robotOrange', L3 / 2, 0, 0);
    box(ua, L3 * 0.55, 0.26, 0.2, 'robotOrange', L3 * 0.25, 0.02, 0);
    // traseira: contrapeso + motor A3
    box(ua, 0.42, 0.3, 0.32, 'robotOrange', -0.22, 0, 0);
    cyl(ua, 0.1, 0.28, 'motorGray', -0.25, 0.08, 0.3, { rx: Math.PI / 2, segments: 16 });
    cyl(ua, 0.08, 0.26, 'motorGray', -0.38, 0.0, 0, { rz: Math.PI / 2, segments: 16 });
    // ponto de articulação do paralelogramo na traseira (z negativo, mesmo plano da manivela)
    cyl(ua, 0.07, 0.1, 'robotDark', -0.35, 0, -0.25, { rx: Math.PI / 2, segments: 12 });
    box(ua, 0.36, 0.1, 0.06, 'robotOrange', -0.18, 0, -0.2);
    // pacote de cabos sobre o braço superior
    tube(ua, [V(-0.15, 0.17, 0.0), V(L3 * 0.4, 0.2, 0.03), V(L3 - 0.15, 0.15, 0.0)], 0.03, 'cable');
    tube(ua, [V(-0.1, 0.16, 0.06), V(L3 * 0.4, 0.19, 0.08), V(L3 - 0.2, 0.12, 0.08)], 0.012, 'plasticBlue');
    // punho
    cyl(ua, 0.13, 0.3, 'robotOrange', L3, 0, 0, { rx: Math.PI / 2, segments: 20 });
    mergeStatic(ua, { name: `${this.id}:upperArm` });

    const wrist = new THREE.Group();
    wrist.position.set(L3, 0, 0);
    elbow.add(wrist);
    this.wrist = wrist;
    wrist.userData.dynamic = true;
    const wr = new THREE.Group();
    wrist.add(wr);
    box(wr, 0.2, RC.wristDrop - 0.05, 0.2, 'robotOrange', 0, -(RC.wristDrop - 0.05) / 2, 0);
    cyl(wr, 0.09, 0.2, 'motorGray', 0.15, -0.08, 0, { rz: Math.PI / 2, segments: 14 });
    mergeStatic(wr, { name: `${this.id}:wrist` });

    // A6 — flange (giro da ferramenta)
    const flange = new THREE.Group();
    flange.position.set(0, -RC.wristDrop, 0);
    wrist.add(flange);
    flange.userData.dynamic = true;
    cyl(flange, 0.1, 0.04, 'motorGray', 0, 0.02, 0, { segments: 20 });
    this.flange = flange;
    this.gripper = new RobotGripper(flange);
  }

  // ───────────────────────────── cinemática ─────────────────────────────
  /** Resolve juntas para TCP (mundo) e guinada da ferramenta (rotation.y no mundo). */
  solve(tcp, toolYaw) {
    const dx = tcp.x - this.root.position.x, dz = tcp.z - this.root.position.z;
    const yaw = Math.atan2(-dz, dx);
    const h = Math.hypot(dx, dz);
    const L2 = RC.lowerArm, L3 = RC.upperArm;
    const r = h - RC.shoulderOffset;
    const wristY = tcp.y + GC.toolHeight + RC.wristDrop;
    const y = wristY - this.shoulderY;
    let d = Math.hypot(r, y);
    d = clamp(d, Math.abs(L2 - L3) + 0.05, L2 + L3 - 0.02);
    const phi = Math.atan2(y, r);
    const gamma = Math.acos(clamp((L2 * L2 + d * d - L3 * L3) / (2 * L2 * d), -1, 1));
    const a = phi + gamma; // cotovelo para cima
    const ex = L2 * Math.cos(a), ey = L2 * Math.sin(a);
    const wx = d * Math.cos(phi), wy = d * Math.sin(phi);
    const b = Math.atan2(wy - ey, wx - ex);
    let tool = angleDelta(0, toolYaw - yaw);
    if (tool > Math.PI / 2) tool -= Math.PI;
    if (tool < -Math.PI / 2) tool += Math.PI;
    return { yaw, a, b, tool };
  }

  applyJoints() {
    const { yaw, a, b, tool } = this.joints;
    this.turret.rotation.y = yaw;
    this.shoulder.rotation.z = a - Math.PI / 2;
    this.elbow.rotation.z = b - a + Math.PI / 2;
    this.wrist.rotation.z = -b;
    this.flange.rotation.y = tool;
    // paralelogramo: manivela gira com o braço superior; barra paralela ao braço inferior
    this.crank.rotation.z = b;
    const sx = RC.shoulderOffset, sy = this.shoulder.position.y;
    this.pRod.position.set(sx - 0.35 * Math.cos(b), sy - 0.35 * Math.sin(b), -0.25);
    this.pRod.rotation.z = a - Math.PI / 2;
    // compensador: do apoio traseiro até o braço inferior (0,55 m acima do ombro)
    const p1 = this.balFixed;
    const p2 = V(sx + 0.55 * Math.cos(a) - 0.12 * Math.sin(a), sy + 0.55 * Math.sin(a) + 0.12 * Math.cos(a), 0.2);
    const mid = p1.clone().lerp(p2, 0.42);
    placeRod(this.balBody, p1, mid, 0.065);
    placeRod(this.balRod, mid, p2, 0.025);
  }

  /** Movimento em juntas (suave) até o TCP alvo. */
  *moveJ(tcp, toolYaw, duration) {
    const from = { ...this.joints };
    const to = this.solve(tcp, toolYaw);
    const dyaw = angleDelta(from.yaw, to.yaw);
    yield* tween(duration, (k) => {
      this.joints.yaw = from.yaw + dyaw * k;
      this.joints.a = from.a + (to.a - from.a) * k;
      this.joints.b = from.b + (to.b - from.b) * k;
      this.joints.tool = from.tool + (to.tool - from.tool) * k;
      this.applyJoints();
    }, ease.inOutSine);
  }

  /**
   * Movimento linear do TCP (IK a cada quadro). `onProgress(k)` (opcional) recebe o mesmo avanço k (0…1)
   * que move o TCP, para sincronizar a ferramenta com o percurso (ex.: cortina da garra fechando ao sair).
   */
  *moveL(tcpFrom, tcpTo, toolYaw, duration, onProgress) {
    const p = new THREE.Vector3();
    yield* tween(duration, (k) => {
      p.lerpVectors(tcpFrom, tcpTo, k);
      Object.assign(this.joints, this.solve(p, toolYaw));
      this.applyJoints();
      onProgress?.(k);
    }, ease.inOutSine);
  }

  /** Posição atual do TCP no mundo (para movimentos lineares a partir da pose atual). */
  tcpWorld(target = new THREE.Vector3()) {
    this.gripper.root.updateWorldMatrix(true, false);
    return target.set(0, -GC.toolHeight, 0).applyMatrix4(this.gripper.root.matrixWorld);
  }

  getInfo() {
    const st = this.state;
    const auto = st !== RobotState.FAULT && st !== RobotState.MANUAL && ctx.state.state === SystemState.RUNNING;
    const statusText = st === RobotState.FAULT ? 'PARADO (SEGURANÇA)' : st === RobotState.MANUAL ? 'MANUAL' : auto ? 'AUTOMÁTICO' : 'AGUARDANDO PARTIDA';
    const color = st === RobotState.FAULT ? '#ff4d4d' : st === RobotState.MANUAL ? '#4c7dff' : auto ? '#33d17a' : '#ffb020';
    return {
      title: this.name,
      status: statusText,
      statusColor: color,
      rows: [
        ['CICLO', 'PALETIZAÇÃO'],
        ['ETAPA', RobotStateLabel[st]],
        ['DESTINO', this.target],
        ['CAIXAS PALETIZADAS', String(this.cycles)],
        ['TEMPO DE CICLO', this.lastCycleTime ? `${this.lastCycleTime.toFixed(1)} s` : '—'],
        ['ASSOCIADO A', this.carouselName],
        ['ALCANCE / CARGA', `${RC.reachLabel} / ${RC.payloadLabel}`],
      ],
    };
  }
}

const _yAxis = new THREE.Vector3(0, 1, 0);
const _d = new THREE.Vector3();
function placeRod(mesh, a, b, r) {
  _d.subVectors(b, a);
  const len = _d.length();
  mesh.position.copy(a).addScaledVector(_d, 0.5);
  mesh.quaternion.setFromUnitVectors(_yAxis, _d.normalize());
  mesh.scale.set(r, len, r);
}
