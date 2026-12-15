import * as THREE from 'three';
import { createTool } from './Tools.js';
import { Interactable } from '../interaction/Interactable.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { tween, ease, angleDelta, clamp } from '../animation/Tween.js';
import { RobotState } from '../robots/RobotArm.js';

const RobotStateLabel = { IDLE: 'AGUARDANDO CAMADA', PICKING: 'PEGANDO CAMADA', MOVING: 'EM MOVIMENTO', PLACING: 'DEPOSITANDO CAMADA', FAULT: 'FALHA / PARADO', MANUAL: 'MANUAL' };

/**
 * Controle do ROBÔ OFICIAL (KUKA de 6 eixos do modelo PMI.glb) com a garra de camada.
 *
 * Eixos do modelo (mesmo mapeamento do RobotSimulator.js original):
 *   A1 → Y (giro da base)   A2, A3, A5 → X (ombro, cotovelo, punho)   A4 → Z (rolagem)   A6 → Y (ferramenta)
 *
 * IK analítica: as distâncias entre juntas são LIDAS do próprio modelo (nada é inventado);
 * A5 compensa A2+A3 para manter a ferramenta sempre vertical (robô de paletização).
 * A garra pequena oficial (malha do A6) é ocultada e a garra de camada é presa ao flange do A6.
 */
export class PalletizerController {
  constructor({ id, name, instance, carouselName, parent, toolId = 'GV-01' }) {
    this.id = id;
    this.name = name;
    this.carouselName = carouselName;
    this.phase = RobotState.IDLE;
    this.cycles = 0;
    this.layers = 0;
    this.boxesMoved = 0;
    this.lastCycleTime = 0;
    this.target = '—';
    this.pickCount = 0;

    const J = instance.robot.joints;
    this.J = J;
    this.base = instance.robot.base;
    for (const k of Object.keys(J)) J[k].userData.dynamic = true;

    // oculta a garra pequena oficial (malhas do A6 e caixas Caixa_1..3) — o nó A6 continua sendo o flange
    J.A6.traverse((o) => { if (o.isMesh) o.visible = false; });
    this.toolId = toolId;
    this.gripper = createTool(toolId, J.A6);

    this.readKinematics();
    this.joints = { yaw: this.yaw0, a2: 0, a3: 0, a6: 0 };
    this.applyJoints();

    this.interactable = new Interactable({
      id, name, kind: 'robot', parent,
      size: [1.6, 3.6, 1.6], offset: [0, 3.0, 0], panelOffset: [0, 5.4, 0],
      getInfo: () => this.getInfo(),
    });
    ctx.tags.register(`${id}.state`, { get: () => this.state });
    ctx.tags.register(`${id}.cycles`, { get: () => this.cycles });
    ctx.tags.register(`${id}.joints`, { get: () => ({ ...this.joints }) });
  }

  /** Lê comprimentos e deslocamentos das juntas diretamente do modelo oficial. */
  readKinematics() {
    const { A1, A2, A3, A4, A5, A6 } = this.J;
    this.yaw0 = A1.rotation.y;                 // orientação de fábrica do A1 (≈ 90°)
    const uv = (p) => ({ u: -p.z, v: p.y, x: p.x }); // plano do braço: u = frente (−Z local), v = cima
    this.S = uv(A2.position);                  // ombro no referencial do A1
    const l2 = uv(A3.position);
    const u3 = { u: -(A4.position.z + A5.position.z), v: A4.position.y + A5.position.y };
    const w6 = uv(A6.position);
    this.L2 = Math.hypot(l2.u, l2.v);
    this.L3 = Math.hypot(u3.u, u3.v);
    this.alpha2 = Math.atan2(l2.v, l2.u);       // ângulo do braço inferior em repouso
    this.alpha3 = Math.atan2(u3.v, u3.u);       // ângulo do braço superior em repouso
    this.wristDrop = -w6.v;                     // A5 → A6 (para baixo)
    this.lateral = A2.position.x + A3.position.x + A4.position.x + A5.position.x + A6.position.x;
    this.reach = this.L2 + this.L3;
  }

  get state() {
    const s = ctx.state.state;
    if (s === SystemState.EMERGENCY_STOP || s === SystemState.FAULT || this.cellHalted?.()) return RobotState.FAULT;
    if (s === SystemState.MANUAL) return RobotState.MANUAL;
    return this.phase;
  }

  /** Juntas para TCP (mundo) e guinada da ferramenta (rotation.y no mundo). */
  solve(tcp, toolYaw) {
    const A1 = this.J.A1;
    A1.parent.updateWorldMatrix(true, false);
    const o = A1.getWorldPosition(_o);
    const dx = tcp.x - o.x, dz = tcp.z - o.z;
    const h = Math.max(Math.hypot(dx, dz), Math.abs(this.lateral) + 1e-3);
    // guinada base (frente = −Z local); corrige o deslocamento lateral da cadeia
    let yaw = Math.atan2(-dx, -dz);
    const corr = Math.asin(clamp(this.lateral / h, -1, 1));
    const f = Math.sqrt(Math.max(h * h - this.lateral * this.lateral, 1e-6));
    // escolhe o sinal da correção que reproduz o deslocamento lateral correto
    yaw = pickYaw(yaw, corr, dx, dz, f, this.lateral);
    // ponto do punho (A5) no plano do braço, relativo ao ombro
    const a6y = tcp.y + this.gripper.length;
    const a5y = a6y + this.wristDrop;
    const u = f - this.S.u;
    const v = a5y - o.y - this.S.v;
    let d = Math.hypot(u, v);
    d = clamp(d, Math.abs(this.L2 - this.L3) + 0.05, this.reach - 0.01);
    const phi = Math.atan2(v, u);
    const gamma = Math.acos(clamp((this.L2 * this.L2 + d * d - this.L3 * this.L3) / (2 * this.L2 * d), -1, 1));
    const aL = phi + gamma; // cotovelo para cima
    const ex = this.L2 * Math.cos(aL), ey = this.L2 * Math.sin(aL);
    const aU = Math.atan2(d * Math.sin(phi) - ey, d * Math.cos(phi) - ex);
    const a2 = aL - this.alpha2;
    const a3 = aU - this.alpha3 - a2;
    // A6 com o giro EXATO: a camada (3+2, 4+3, 4+2) não é simétrica a 180° — reduzir a ±90° fazia o
    // robô soltar a camada invertida (a amarração cruzada sumia e as caixas caíam no lugar errado)
    const a6 = angleDelta(0, toolYaw - yaw);
    return { yaw, a2, a3, a6 };
  }

  applyJoints() {
    const { A1, A2, A3, A5, A6 } = this.J;
    const j = this.joints;
    A1.rotation.y = j.yaw;
    A2.rotation.x = j.a2;
    A3.rotation.x = j.a3;
    A5.rotation.x = -(j.a2 + j.a3); // ferramenta sempre vertical
    A6.rotation.y = j.a6;
  }

  *moveJ(tcp, toolYaw, duration) {
    const from = { ...this.joints };
    const to = this.solve(tcp, toolYaw);
    const dyaw = angleDelta(from.yaw, to.yaw);
    yield* tween(duration, (k) => {
      this.joints.yaw = from.yaw + dyaw * k;
      this.joints.a2 = from.a2 + (to.a2 - from.a2) * k;
      this.joints.a3 = from.a3 + (to.a3 - from.a3) * k;
      this.joints.a6 = from.a6 + angleDelta(from.a6, to.a6) * k;   // caminho mais curto
      this.applyJoints();
    }, ease.inOutSine);
  }

  *moveL(from, to, toolYaw, duration, onStep = null) {
    const p = new THREE.Vector3();
    yield* tween(duration, (k) => {
      p.lerpVectors(from, to, k);
      Object.assign(this.joints, this.solve(p, toolYaw));
      this.applyJoints();
      onStep?.(k);
    }, ease.inOutSine);
  }

  /** TCP atual no mundo (face das ventosas). */
  tcpWorld(target = new THREE.Vector3()) {
    this.gripper.root.updateWorldMatrix(true, false);
    return target.set(0, -this.gripper.length, 0).applyMatrix4(this.gripper.root.matrixWorld);
  }

  /**
   * Troca a ferramenta do flange ('none' = sem garra). Com camada presa, a troca fica pendente e é
   * feita assim que o robô deposita (applyPendingTool no ciclo da célula).
   */
  setTool(id) {
    if (id === this.toolId && this.pendingTool === undefined) return true;
    if (this.gripper.held.length) {
      this.pendingTool = id;
      return false;
    }
    this.pendingTool = undefined;
    const old = this.gripper;
    old.root.removeFromParent();
    old.root.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    this.gripper = createTool(id, this.J.A6);
    this.gripper.configureFor(old.layerHalf.x, old.layerHalf.z, old.boxHeight);
    this.toolId = id;
    ctx.onToolMounted?.(this.gripper.root);
    return true;
  }

  applyPendingTool() {
    if (this.pendingTool !== undefined && !this.gripper.held.length) this.setTool(this.pendingTool);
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
        ['PICK', `${this.pickCount || '—'} CAIXAS / CAMADA`],
        ['ETAPA', RobotStateLabel[st] ?? st],
        ['DESTINO', this.target],
        ['CAMADAS PALETIZADAS', String(this.layers)],
        ['CAIXAS MOVIDAS', String(this.boxesMoved)],
        ['TEMPO DE CICLO', this.lastCycleTime ? `${this.lastCycleTime.toFixed(1)} s` : '—'],
        ['MODELO', 'Robô oficial PMI · 6 eixos'],
        ['ASSOCIADO A', this.carouselName],
      ],
    };
  }
}

const _o = new THREE.Vector3();

/** Seleciona yaw = base ± correção de forma que o ponto (f à frente, `lat` ao lado) caia no alvo. */
function pickYaw(base, corr, dx, dz, f, lat) {
  const test = (y) => {
    // frente (−Z local) e lateral (+X local) após rotation.y = y
    const fx = -Math.sin(y), fz = -Math.cos(y);
    const lx = Math.cos(y), lz = -Math.sin(y);
    const px = fx * f + lx * lat, pz = fz * f + lz * lat;
    return Math.hypot(px - dx, pz - dz);
  };
  const a = base + corr, b = base - corr;
  return test(a) <= test(b) ? a : b;
}
