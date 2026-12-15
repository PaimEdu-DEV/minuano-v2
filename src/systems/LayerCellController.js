import * as THREE from 'three';
import { CellController } from './CellController.js';
import { cellLayout } from '../config/cellLayout.js';
import { GRIPPER } from '../palletizer/LayerGripper.js';
import { RobotState } from '../robots/RobotArm.js';
import { waitUntil, wait } from '../animation/Tween.js';
import { ctx } from './AppContext.js';
import { PALLET_PATTERNS } from '../pallets/PalletPattern.js';

const _q = new THREE.Quaternion();
const _ax = new THREE.Vector3();
// garra de cortina (pá): espera elevada ao lado da mesa e BAIXA até a camada; ao sair, a cortina leva SCOOP_EXIT s para fechar
const SCOOP_DROP = 0.45;
const SCOOP_EXIT = 2.0;

/**
 * Sequência da célula real (por CAMADAS):
 *
 *   1 caixas saem das 8 saídas → 2 o sorter direciona → 3 a esteira de organização gira/alinha
 *   4 a mesa forma a camada no PADRÃO OFICIAL → 5 robô se posiciona → 6 garra (ajustada à camada) desce
 *   7 garra pega o grupo inteiro → 8 levanta → 9 leva até o palete → 10 deposita a camada
 *   11 a posição registra a ocupação → 12 carrossel indexa quando o palete completa → 13 próximo palete
 *
 * Reaproveita do CellController: indexação do carrossel e transferências de paletes (entrada/saída).
 */
export class LayerCellController extends CellController {
  isAutoRunning() {
    return ctx.state.autoMotionAllowed && !this.cell.estopLatched;
  }

  /** Posição na estação do robô apta a receber camadas (ganha SKU/padrão ao receber a 1ª). */
  loadTarget(sku = this.cell.pickTable.job?.product.sku) {
    const car = this.cell.carousel;
    if (car.isRotating) return null;
    if (this.cell.def.interleave) {
      // o robô está no centro do carrossel e alcança TODAS as posições (só a base gira): vai até o palete do SKU,
      // onde ele estiver; se o SKU ainda não tem palete, usa um palete vazio (sem SKU)
      let free = null;
      for (const p of car.palletPositions) {
        const pl = p.pallet;
        if (!pl || pl.isFull) continue;
        if (pl.sku === sku) return p;
        if (!pl.sku) free ??= p;
      }
      return free;
    }
    const p = car.positionAt('robot');
    return p && p.pallet && !p.pallet.isFull ? p : null;
  }

  /**
   * Há motivo para girar o carrossel? Palete CHEIO que ainda não saiu (gira até a estação de saída) ou posição SEM palete
   * (gira até a estação de entrada). Sem isso o carrossel fica parado e o robô varre as posições.
   */
  rotationPending() {
    return this.cell.carousel.palletPositions.some((p) => !p.pallet || p.pallet.isFull);
  }

  /** A camada na mesa é de um SKU e o palete na estação do robô não serve: o carrossel precisa girar. */
  stationMismatch() {
    const sku = this.cell.pickTable.job?.product.sku;
    if (!sku) return false;
    const p = this.cell.carousel.positionAt('robot');
    return !!p && (!p.pallet || p.pallet.isFull || (!!p.pallet.sku && p.pallet.sku !== sku));
  }

  /**
   * Carrossel INTERCALADO: gira 1 posição a cada camada colocada (o palete do próximo SKU vem para o robô; o que acabou
   * de receber a camada segue para a saída e sai se estiver completo; a vaga volta pela entrada com palete vazio).
   * Se a camada na mesa é de um SKU que não está na estação, gira até achar o palete dele.
   */
  *carouselLoop() {
    if (!this.cell.def.interleave) { yield* super.carouselLoop(); return; }
    const car = this.cell.carousel;
    this.needIndex = false;
    while (true) {
      yield* waitUntil(() => !car.isRotating && !this.transfersBusy && (!this.robotAtPallet || this.padClear) && (this.needIndex || (!!this.waitingSku && !this.loadTarget(this.waitingSku))) && this.rotationPending());
      this.needIndex = false;
      yield* wait(0.25);
      yield* car.indexStep(1);
      const out = car.positionAt('outfeed');
      if (out?.pallet?.isFull) this.spawn(this.outfeedTransfer(out));
      const inn = car.positionAt('infeed');
      if (inn && !inn.pallet) this.spawn(this.infeedTransfer(inn));
      yield* wait(0.2);
    }
  }

  *robotLoop() {
    const { robot, pickTable } = this.cell;
    const safeY = cellLayout.palletizing.safeTcpHeight;
    const pick = pickTable.pickPose();
    const scoopYaw = this.cell.def.pickTable.approachYaw ?? 0;
    const scoopBack = new THREE.Vector3(-Math.cos(scoopYaw), 0, Math.sin(scoopYaw));
    const waitPose = pick.center.clone().setY(safeY);
    // garra de cortina (pá) espera já alinhada à aproximação lateral (+X): nada gira de repente depois
    const tableYaw = () => (robot.gripper.scoop ? scoopYaw : pick.yaw);
    // garra de cortina: espera ao LADO da mesa, já na altura dela (a pega começa sem aproximação longa)
    const SIDE = 0.6 + 0.6 + 0.16;
    const sideWait = pick.center.clone().addScaledVector(scoopBack, SIDE); sideWait.y += 0.12 + SCOOP_DROP;   // espera ELEVADA: a garra baixa até a mesa antes de entrar
    const restPose = () => (robot.gripper.scoop ? sideWait : waitPose);
    robot.target = 'Mesa de camada (nível superior)';
    yield* robot.moveJ(restPose(), tableYaw(), 2.5);

    while (true) {
      // sem garra no flange: aguarda uma ser atribuída no menu (trocas pendentes entram aqui)
      robot.applyPendingTool();
      if (robot.gripper.none) {
        robot.phase = RobotState.IDLE;
        robot.target = 'Sem garra — atribua uma no menu';
        yield* waitUntil(() => { robot.applyPendingTool(); return !robot.gripper.none; });
      }
      // 5. aguarda camada formada e palete disponível na estação
      robot.phase = RobotState.IDLE;
      robot.target = 'Mesa de camada (nível superior)';
      yield* waitUntil(() => pickTable.ready && (this.cell.def.interleave || this.loadTarget()));   // intercalado: pega já; o palete do SKU chega durante a pega
      const t0 = this.time;
      const job = pickTable.job;
      robot.pickCount = job.capacity;
      robot.gripper.configureFor(job.half.x, job.half.z, job.h);

      // 6–8. desce, envolve a camada, aciona grampos/garfos e levanta o grupo inteiro
      robot.phase = RobotState.PICKING;
      const pp = pickTable.pickPose();
      let relYaw = 0;   // giro da camada em relação à garra (a pá pega com a garra alinhada a +X)
      if (robot.gripper.scoop) {
        // GARRA DE CORTINA — como uma PÁ: chega de lado na altura da mesa com o piso de roletes fechado,
        // avança por baixo da camada (roletes girando), prende, levanta um pouco e volta por onde veio
        const G = robot.gripper, yaw = scoopYaw;
        relYaw = pp.yaw - yaw;
        const swap = Math.abs(Math.sin(relYaw)) > 0.5;
        const hxL = swap ? job.half.z : job.half.x, hzL = swap ? job.half.x : job.half.z;
        G.configureFor(hxL, hzL, job.h);
        // alvo = centro REAL da camada (encostada no batente), na altura do topo dos fardos
        const target = pickTable.layerCenter().setY(pp.center.y);
        const run = 0.6 + hxL + 0.16;                       // meia garra + meia camada + folga
        const start = target.clone().addScaledVector(scoopBack, run);
        yield* robot.moveL(robot.tcpWorld(), start, yaw, 0.9);  // BAIXA ao lado da mesa, até a altura da camada
        pickTable.lowerStop(true);                           // batente recolhe para a pá passar
        // entra de lado pela boca (direita) envolvendo a camada, com os roletes recolhidos à esquerda
        yield* robot.moveL(start, target, yaw, 1.0);
        yield* G.grip(true, 0.4);                            // baixa os braços de pressão + grampos
        pickTable.hold = true;                               // mesa só recebe caixas depois que a garra sair
        const group = pickTable.takeLayer();
        G.hold(group.boxes);
        // SAI levando a camada, como uma pá recolhendo areia: os roletes fecham aos poucos, no mesmo ritmo
        // em que a garra se afasta (a cortina acompanha o percurso). Fardos rígidos — sem reação alguma.
        yield* robot.moveL(target, start, yaw, SCOOP_EXIT, (k) => G.closeStep(k));
        G.finishClose();
        const startUp = start.clone().setY(start.y + 0.08);
        yield* robot.moveL(start, startUp, yaw, 0.45);                       // ergue um pouco
        pickTable.lowerStop(false);
        pickTable.hold = false;                              // garra fora da mesa: a próxima camada começa
      } else {
        const above = pp.center.clone().setY(pp.center.y + 0.35);
        yield* robot.moveL(robot.tcpWorld(), above, pp.yaw, 0.9);
        yield* robot.moveL(above, pp.center, pp.yaw, 0.8);
        yield* robot.gripper.actuate(true);
        const group = pickTable.takeLayer();
        robot.gripper.hold(group.boxes);
        yield* robot.moveL(pp.center, waitPose, pp.yaw, 1.0);
      }

      // 9. leva até o palete na estação do robô
      robot.phase = RobotState.MOVING;
      this.waitingSku = job.product.sku;   // o carrossel gira para trazer palete (vazio) se o SKU ficou sem palete
      yield* waitUntil(() => this.loadTarget(job.product.sku));
      this.waitingSku = null;
      const pos = this.loadTarget(job.product.sku);
      const pallet = pos.pallet;
      if (!pallet.sku) {
        pallet.assignSku(job.product.sku, job.palletPattern);
        pallet.product = job.product;
      }
      pos.loading = true;
      this.robotAtPallet = true;
      this.padClear = false;
      robot.target = `${pos.id} (${pallet.id}) · ${job.product.code} · camada ${Math.floor(pallet.loadCount / job.capacity) + 1}/${job.product.layers}`;
      pallet.group.updateWorldMatrix(true, false);
      const layerIndex = Math.floor(pallet.loadCount / job.capacity);
      const center = new THREE.Vector3(0, pallet.height + (layerIndex + 1) * job.h + 0.004, 0).applyMatrix4(pallet.group.matrixWorld);
      center.y += robot.gripper.placeLift ?? 0;   // garra de cortina: a camada assenta ao abrir a cortina
      pallet.group.getWorldQuaternion(_q);
      // guinada do palete pela direção REAL do seu eixo X (Euler 'YXZ' erra 180° quando o carrossel
      // oficial traz giros em X/Z) — a camada assenta exatamente sobre os lugares do padrão
      _ax.set(1, 0, 0).applyQuaternion(_q);
      // padrão CRUZADO: camadas ímpares giradas 180° (amarração)
      // (garra de cortina: a camada foi pega girada em relação à garra → compensa no giro da ferramenta)
      const yawPlace = Math.atan2(-_ax.z, _ax.x) + (PALLET_PATTERNS[job.product.pattern].crossed && layerIndex % 2 === 1 ? Math.PI : 0) - relYaw;
      const approach = center.clone().setY(Math.max(center.y + 0.45, 2.3));
      // garra de cortina (1,4 × 1,7 m, 1 m abaixo do flange): transporte mais baixo — a 4,3 m o braço dobra tanto que o
      // antebraço (A3) desce sobre o canto do quadro da garra; a 3,8 m fica livre em qualquer giro da garra (≈ 0,25 m de margem) e ainda sobra mais de 1 m sobre um palete cheio
      const travel = center.clone().setY(robot.gripper.scoop ? Math.min(safeY, 3.8) : safeY);
      // gira a base até o palete do SKU (pode estar do outro lado do carrossel): mais tempo quanto maior o giro
      let swing = 0;
      try { const to = robot.solve(travel, yawPlace); swing = Math.abs(Math.atan2(Math.sin(to.yaw - robot.joints.yaw), Math.cos(to.yaw - robot.joints.yaw))); } catch { /* sem solução: usa o tempo padrão */ }
      yield* robot.moveJ(travel, yawPlace, 2.2 + 1.2 * swing / Math.PI);   // igual à FabricaVirtual; +até 1,2 s no giro de 180°
      yield* robot.moveL(travel, approach, yawPlace, 0.9);

      // 10. deposita a camada
      robot.phase = RobotState.PLACING;
      yield* robot.moveL(approach, center, yawPlace, 0.7);
      // garra de cortina: o piso recolhe e os fardos caem um a um sobre a camada de baixo
      if (robot.gripper.scoop) yield* robot.gripper.releaseLayer(robot.gripper.placeLift);
      else yield* robot.gripper.actuate(false);
      const boxes = robot.gripper.release();
      robot.applyPendingTool();
      for (const b of boxes) b.dispose();
      pallet.addLayer(boxes.length);
      robot.layers += 1;
      robot.boxesMoved += boxes.length;
      robot.cycles += 1;
      ctx.bus.emit('layer:placed', { cell: this.cell.id, position: pos.id, pallet: pallet.id, count: pallet.loadCount });
      // 11. a posição registra a ocupação (estado da posição deriva do palete)
      if (this.cell.def.interleave) pos.loading = false;   // a posição só "carrega" enquanto o robô está sobre ela
      if (pallet.isFull) {
        pos.loading = false;
        ctx.state.log(`${pos.id}: palete ${pallet.id} completo (${pallet.loadCount} cx)`);
      }
      yield* robot.moveL(center, approach, yawPlace, 0.6);
      this.padClear = true;    // garra livre acima do palete (0,45 m): o carrossel já pode girar enquanto o braço sobe
      this.needIndex = true;   // carrossel intercalado: gira para o palete do próximo SKU
      yield* robot.moveL(approach, travel, yawPlace, 0.8);
      this.robotAtPallet = false;

      // retorno para a espera sobre a mesa de camada
      robot.phase = RobotState.MOVING;
      robot.target = 'Mesa de camada (nível superior)';
      yield* robot.moveJ(restPose(), tableYaw(), 2.0);
      robot.lastCycleTime = this.time - t0;
      yield* wait(0.1);
    }
  }
}

export { GRIPPER };
