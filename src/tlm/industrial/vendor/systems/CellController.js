import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { wait, waitUntil, tween, ease } from '../animation/Tween.js';
import { RobotState } from '../robots/RobotArm.js';
import { ctx } from './AppContext.js';

const GC = industrialConfig.gripper;
const PCC = industrialConfig.palletConveyor;
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/**
 * Sequenciador DEMONSTRATIVO de uma célula (não é a lógica real do CLP).
 *
 * Tarefas concorrentes (geradores), executadas somente quando o estado global permite:
 *   robotLoop      — pega caixa na estação → deposita no palete da estação do robô
 *   carouselLoop   — indexa 1 posição quando o palete do robô está completo
 *   outfeed/infeed — transferências de paletes completos (saída) e vazios (entrada)
 *
 * Emergência/falha: as tarefas simplesmente deixam de avançar (congelam na pose atual) e
 * retomam do mesmo ponto após RESET — equivalente visual a uma parada categoria 1/2.
 */
export class CellController {
  constructor(cell) {
    this.cell = cell;
    this.tasks = [];
    this.manualTask = null;
    this.transfersBusy = 0;
    this.robotAtPallet = false;
    this.palletsProduced = 0;
    this.time = 0;
  }

  start() {
    this.spawn(this.robotLoop());
    this.spawn(this.carouselLoop());
  }

  spawn(gen) {
    gen.next(0);
    this.tasks.push(gen);
  }

  update(dt) {
    this.time += dt;
    if (ctx.state.autoMotionAllowed && !this.cell.estopLatched) {
      // tarefas criadas durante o passo (spawn) entram na nova lista — não podem ser perdidas
      const current = this.tasks;
      this.tasks = [];
      for (const t of current) if (!t.next(dt).done) this.tasks.push(t);
    }
    if (this.manualTask && ctx.state.manualMotionAllowed) {
      if (this.manualTask.next(dt).done) this.manualTask = null;
    }
  }

  runManual(gen) {
    gen.next(0);
    this.manualTask = gen;
  }

  /** Posição na estação do robô apta a receber caixas. */
  loadTarget() {
    const car = this.cell.carousel;
    if (car.isRotating) return null;
    const p = car.positionAt('robot');
    return p && p.pallet && !p.pallet.isFull ? p : null;
  }

  // ─────────────────────────────── ROBÔ ───────────────────────────────
  *robotLoop() {
    const { robot, conveyor } = this.cell;
    const pick = conveyor.path.end;
    const conveyorYaw = -pick.theta;
    const top = industrialConfig.conveyor.topHeight;
    const waitPose = new THREE.Vector3(pick.x, top + 0.95, pick.z);
    robot.target = 'Estação de pega';
    yield* robot.moveJ(waitPose, conveyorYaw, 2.0);

    while (true) {
      robot.phase = RobotState.IDLE;
      robot.target = 'Estação de pega';
      yield* waitUntil(() => conveyor.boxAtPick() && this.loadTarget());
      const t0 = this.time;
      const box = conveyor.boxAtPick();

      // 1–6: aproximação, pega, elevação
      robot.phase = RobotState.PICKING;
      const pickTcp = box.mesh.position.clone();
      pickTcp.y += box.height / 2;
      const yawBox = box.mesh.rotation.y;
      const above = pickTcp.clone().setY(pickTcp.y + 0.3);
      robot.gripper.configureFor(box.length);
      yield* robot.moveJ(above, yawBox, 0.9);
      yield* robot.moveL(above, pickTcp, yawBox, 0.45);
      yield* robot.gripper.actuate(true);
      conveyor.takeFront();
      robot.gripper.hold(box);
      yield* robot.moveL(pickTcp, above.clone().setY(above.y + 0.1), yawBox, 0.45);

      // 7: transporte até o palete
      robot.phase = RobotState.MOVING;
      yield* waitUntil(() => this.loadTarget());
      const pos = this.loadTarget();
      const pallet = pos.pallet;
      if (!pallet.sku) pallet.assignSku(box.sku);
      pos.loading = true;
      robot.target = `${pos.id} (${pallet.id})`;
      this.robotAtPallet = true;

      const slot = pallet.slotLocal();
      pallet.group.updateWorldMatrix(true, false);
      const slotWorld = slot.position.clone().applyMatrix4(pallet.group.matrixWorld);
      pallet.group.getWorldQuaternion(_q);
      _e.setFromQuaternion(_q, 'YXZ');
      const yawPlace = _e.y + slot.yaw;
      const placeTcp = slotWorld.clone();
      placeTcp.y += box.height / 2;
      const approach = placeTcp.clone().setY(Math.max(placeTcp.y + 0.35, 1.25));
      yield* robot.moveJ(approach, yawPlace, 1.5);

      // 8: depósito
      robot.phase = RobotState.PLACING;
      yield* robot.moveL(approach, placeTcp, yawPlace, 0.55);
      yield* robot.gripper.actuate(false);
      robot.gripper.release();
      box.dispose();
      pallet.addBox();
      ctx.bus.emit('box:placed', { cell: this.cell.id, position: pos.id, pallet: pallet.id, count: pallet.loadCount });
      yield* robot.moveL(placeTcp, approach, yawPlace, 0.45);
      robot.cycles += 1;
      if (pallet.isFull) {
        pos.loading = false;
        ctx.state.log(`${pos.id}: palete ${pallet.id} completo (${pallet.loadCount} cx)`);
      }

      // 9: retorno
      robot.phase = RobotState.MOVING;
      robot.target = 'Estação de pega';
      yield* robot.moveJ(waitPose, conveyorYaw, 1.2);
      this.robotAtPallet = false;
      robot.lastCycleTime = this.time - t0;
    }
  }

  // ─────────────────────────────── CARROSSEL ───────────────────────────────
  *carouselLoop() {
    const car = this.cell.carousel;
    while (true) {
      yield* waitUntil(() => {
        if (car.isRotating || this.transfersBusy || this.robotAtPallet) return false;
        const p = car.positionAt('robot');
        return p && (!p.pallet || p.pallet.isFull);
      });
      yield* wait(0.8);
      ctx.state.log(`${car.name}: indexando 1 posição (45°)`);
      yield* car.indexStep(1);
      const out = car.positionAt('outfeed');
      if (out?.pallet?.isFull) this.spawn(this.outfeedTransfer(out));
      const inn = car.positionAt('infeed');
      if (inn && !inn.pallet) this.spawn(this.infeedTransfer(inn));
      yield* wait(0.4);
    }
  }

  /** Move um palete (grupo no mundo) em linha reta, animando roletes e cortina de luz. */
  *rollPallet(pallet, to, conveyor, curtain) {
    const from = pallet.group.position.clone();
    const dist = from.distanceTo(to);
    conveyor.moving = true;
    yield* tween(dist / PCC.speed, (k) => {
      pallet.group.position.lerpVectors(from, to, k);
      if (curtain) curtain.setDetected(!this.crossesFence(pallet.group.position));
    }, ease.inOutSine);
    conveyor.moving = false;
    if (curtain) curtain.setDetected(true);
  }

  crossesFence(p) {
    const f = this.cell.def.fence;
    const m = 0.75;
    const nearX = Math.abs(p.x - f.minX) < m || Math.abs(p.x - f.maxX) < m;
    const nearZ = Math.abs(p.z - f.minZ) < m || Math.abs(p.z - f.maxZ) < m;
    return nearX || nearZ;
  }

  /**
   * Saída do palete completo: deixa a estação de saída do carrossel (atravessa a cortina de luz)
   * até o módulo de transferência da linha LATERAL, que o leva para o lado até a área final.
   */
  *outfeedTransfer(pos) {
    const c = this.cell;
    this.transfersBusy += 1;
    yield* waitUntil(() => c.lateral.canReceive(c.id));
    c.lateral.reserve(c.id);   // a vaga na linha lateral fica presa: nenhum palete passa por ela até a entrega
    const pallet = pos.releasePallet(c.root);
    const pk = c.def.palletOutfeed.pickupAt;
    const target = new THREE.Vector3(pk.x, pallet.group.position.y, pk.z); // mesma altura de transferência
    ctx.state.log(`${pos.id}: palete ${pallet.id} completo → saída lateral`);
    const start = pallet.group.position.clone();
    let released = false;
    c.outfeed.moving = true;   // roletes do transportador de saída girando com o palete
    // as tesouras da estação de saída erguem o palete na posição antes de ele sair do carrossel
    if (c.stationLifts) { c.outfeed.moving = false; yield* this.liftCycle(c.stationLifts.outfeed, pallet, start.y); c.outfeed.moving = true; }
    yield* this.rollTo(pallet, start, target, (d) => { if (!released && d > 1.2) { released = true; this.transfersBusy -= 1; } });
    if (!released) this.transfersBusy -= 1;
    c.outfeed.moving = false;
    c.curtainOut?.setDetected(true);   // sem cortina quando a saída fica dentro da cerca (Vibra)
    c.lateral.accept(pallet, c.id);
    this.palletsProduced += 1;
  }

  /** Tesouras da estação: as vigas sobem pela abertura da posição, erguem o palete 8 cm, seguram e baixam. */
  *liftCycle(lifts, pallet, y0) {
    const stroke = y0 + 0.08 - lifts[0].rest;
    const go = (a, b, dur) => tween(dur, (k) => {
      for (const l of lifts) l.setLift(a + (b - a) * k);
      pallet.group.position.y = Math.max(y0, lifts[0].top());
    }, ease.inOutSine);
    yield* go(0, stroke, 1.0);
    yield* wait(0.35);
    yield* go(stroke, 0, 1.0);
    pallet.group.position.y = y0;
  }

  /** Palete rola de a até b (transportador de saída), com a cortina de luz e o aviso de distância percorrida. */
  *rollTo(pallet, a, b, onDist = () => {}) {
    const c = this.cell, dist = a.distanceTo(b);
    yield* tween(dist / PCC.speed, (k) => {
      pallet.group.position.lerpVectors(a, b, k);
      c.curtainOut?.setDetected(!this.crossesFence(pallet.group.position));
      onDist(k * dist);
    }, ease.inOutSine);
  }

  *infeedTransfer(pos) {
    const c = this.cell;
    this.transfersBusy += 1;
    const out = {};
    yield* c.magazine.dispense(out);
    const pallet = out.pallet;
    c.root.attach(pallet.group);
    c.infeed.palletsOn += 1;
    pos.anchor.getWorldPosition(_v);
    const dest = _v.clone();
    yield* this.rollPallet(pallet, dest, c.infeed, c.curtainIn);
    if (c.stationLifts) yield* this.liftCycle(c.stationLifts.infeed, pallet, dest.y);   // tesouras da estação assentam o palete
    pos.setPallet(pallet);
    c.infeed.palletsOn -= 1;
    this.transfersBusy -= 1;
    ctx.state.log(`${pos.id}: palete vazio ${pallet.id} recebido`);
  }
}
