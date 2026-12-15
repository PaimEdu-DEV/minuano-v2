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
// garra de cortina: espera ACIMA da camada, desce na vertical em volta dela e sai de lado fechando a cortina
// (pedido do usuário, 2026-12-14); a cortina leva SCOOP_EXIT s para fechar
const SCOOP_DROP = 0.45;            // folga mínima da espera acima do topo dos fardos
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
const _tw = new THREE.Vector3(), _pw = new THREE.Vector3();
/** Ordem de carga: paletes do início adiantado (warm, já carregados) primeiro, para completarem logo; depois o que recebeu camada há mais tempo. */
function byNextLayer(a,b){
  const wa=a.pallet.warm?1:0,wb=b.pallet.warm?1:0;
  if(wa!==wb)return wb-wa;
  const ta=a.pallet.lastLayerAt??-Infinity,tb=b.pallet.lastLayerAt??-Infinity;
  return ta===tb?a.index-b.index:ta-tb;
}
export class LayerCellController extends CellController {
  isAutoRunning() {
    return ctx.state.autoMotionAllowed && !this.cell.estopLatched;
  }

  /** Posição na estação do robô apta a receber camadas (ganha SKU/padrão ao receber a 1ª). */
  loadTarget(sku = this.cell.pickTable.job?.product.sku) {
    const car = this.cell.carousel;
    if (car.isRotating) return null;
    if(this.cell.def.boxprint&&this.cell.def.interleave&&this.cell.def.fixedStation){
      // estação fixa: o robô só larga na estação dele; o carrossel traz o próximo palete (carouselLoop)
      const best=this.nextPallet(), at=car.positionAt('robot');
      return best&&best===at?at:null;
    }
    if(this.cell.def.boxprint&&this.cell.def.interleave){
      const job=this.cell.pickTable.job;
      let candidates=car.palletPositions.filter(p=>p.pallet&&!p.pallet.isFull&&!this.underTable(p)&&(!p.pallet.product||p.pallet.pattern.perLayer===job.capacity&&p.pallet.product.size.every((v,i)=>Math.abs(v-job.product.size[i])<1e-6)));
      if(candidates.some(p=>p.id!==this.lastLoadedPosition))candidates=candidates.filter(p=>p.id!==this.lastLoadedPosition);
      candidates.sort(byNextLayer);
      return candidates[0]??null;
    }
    if (this.cell.def.interleave) {
      // o robô está no centro do carrossel e alcança TODAS as posições (só a base gira): vai até o palete do SKU,
      // onde ele estiver; se o SKU ainda não tem palete, usa um palete vazio (sem SKU)
      let free = null;
      for (const p of car.palletPositions) {
        const pl = p.pallet;
        if (!pl || pl.isFull) continue;
        if (pl.sku === sku) return p;
        if (!pl.sku && (!free || (this.positionLoads?.get(p.id)??0)<(this.positionLoads?.get(free.id)??0))) free=p;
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
  /** Palete debaixo da mesa de mosaico (a mesa avança sobre o anel): o robô não consegue largar ali. */
  underTable(p) {
    const t=this.cell.pickTable?.root; if(!t)return false;
    t.updateWorldMatrix(true,false); p.group.updateWorldMatrix(true,false);
    const a=t.getWorldPosition(_tw), b=p.group.getWorldPosition(_pw);
    return Math.hypot(a.x-b.x,a.z-b.z)<1.5;
  }

  /** Próximo palete a receber camada (o que recebeu há mais tempo; nunca o último carregado, se houver outro). */
  nextPallet() {
    const car=this.cell.carousel, job=this.cell.pickTable.job;
    if(!job)return null;
    let candidates=car.palletPositions.filter(p=>p.pallet&&!p.pallet.isFull&&(!p.pallet.product||p.pallet.pattern.perLayer===job.capacity&&p.pallet.product.size.every((v,i)=>Math.abs(v-job.product.size[i])<1e-6)));
    if(candidates.some(p=>p.id!==this.lastLoadedPosition))candidates=candidates.filter(p=>p.id!==this.lastLoadedPosition);
    candidates.sort(byNextLayer);
    return candidates[0]??null;
  }

  rotationPending() {
    return this.cell.carousel.palletPositions.some((p) => !p.pallet || p.pallet.isFull);
  }

  canIndex() {
    return !this.placementLock&&!this.robotAtPallet&&!this.cell.robot.gripper.held.length&&!this.transfersBusy&&!this.cell.carousel.isRotating;
  }

  rotationReason() {
    const car=this.cell.carousel,out=car.positionAt('outfeed'),inn=car.positionAt('infeed');
    if(out?.pallet?.isFull)return null; // service the aligned full pallet before moving away
    const full=car.palletPositions.find(p=>p.pallet?.isFull);
    if(full)return {reason:'outfeed',position:full.id};
    const vacant=car.palletPositions.find(p=>!p.pallet&&p!==inn);
    return vacant?{reason:'infeed',position:vacant.id}:null;
  }

  servicePorts() {
    const car=this.cell.carousel,out=car.positionAt('outfeed'),inn=car.positionAt('infeed');
    if(out?.pallet?.isFull&&this.cell.lateral.canReceive(this.cell.id))this.spawn(this.outfeedTransfer(out));
    if(inn&&!inn.pallet)this.spawn(this.infeedTransfer(inn));
  }

  placementPose(pallet,job,relYaw) {
    pallet.group.updateWorldMatrix(true,false);
    const layer=Math.floor(pallet.loadCount/job.capacity);
    const center=new THREE.Vector3(0,pallet.height+(layer+1)*job.h+.004,0).applyMatrix4(pallet.group.matrixWorld);
    center.y+=this.cell.robot.gripper.placeLift??0;
    pallet.group.getWorldQuaternion(_q);_ax.set(1,0,0).applyQuaternion(_q);
    const yaw=Math.atan2(-_ax.z,_ax.x)+(PALLET_PATTERNS[job.product.pattern].crossed&&layer%2?Math.PI:0)-relYaw;
    return {center,yaw};
  }

  /** A camada na mesa é de um SKU e o palete na estação do robô não serve: o carrossel precisa girar. */
  stationMismatch() {
    const sku = this.cell.pickTable.job?.product.sku;
    if (!sku) return false;
    const p = this.cell.carousel.positionAt('robot');
    return !!p && (!p.pallet || p.pallet.isFull || (!!p.pallet.sku && p.pallet.sku !== sku));
  }

  /** Index only for full-pallet discharge or empty-position replenishment, with the arm clear. */
  *carouselLoop() {
    if (!this.cell.def.interleave) { yield* super.carouselLoop(); return; }
    const car = this.cell.carousel;
    this.indexLog=[];
    while (true) {
      yield* waitUntil(()=>this.canIndex());
      this.servicePorts();
      if(this.canIndex()) {
        const reason=this.rotationReason();
        if(reason){
          const target=car.palletPositions.find(p=>p.id===reason.position),station=car.stations[reason.reason];
          const steps=Math.round((((station-car.worldAngleOf(target))*car.direction/car.step)%car.positionCount+car.positionCount)%car.positionCount);
          this.indexLog.push({...reason,steps,time:this.time,from:car.rotation});
          yield* car.indexStep(steps);
          this.servicePorts();
        } else if(this.cell.def.fixedStation){
          // estação fixa: gira o carrossel até o próximo palete ficar na estação do robô
          const best=this.nextPallet();
          if(best&&best!==car.positionAt('robot')){
            const steps=Math.round((((car.stations.robot-car.worldAngleOf(best))*car.direction/car.step)%car.positionCount+car.positionCount)%car.positionCount);
            if(steps){this.indexLog.push({reason:'robot',position:best.id,steps,time:this.time,from:car.rotation});yield* car.indexStep(steps);this.servicePorts();}
          }
        }
      }
      yield* wait(.05);
    }
  }

  *robotLoop() {
    const { robot, pickTable } = this.cell;
    const safeY = this.cell.def.safeTcpHeight ?? cellLayout.palletizing.safeTcpHeight;
    const pick = pickTable.pickPose();
    const scoopYaw = this.cell.def.pickTable.approachYaw ?? 0;
    const scoopBack = new THREE.Vector3(-Math.cos(scoopYaw), 0, Math.sin(scoopYaw));
    const waitPose = pick.center.clone().setY(safeY);
    // garra de cortina (pá) espera já alinhada à aproximação lateral (+X): nada gira de repente depois
    const tableYaw = () => (robot.gripper.scoop ? scoopYaw : pick.yaw);
    // garra de cortina: espera em CIMA da mesa, com a cortina aberta, pronta para descer em volta da camada
    const hoverY = (h) => pick.center.y + Math.max(SCOOP_DROP, h + 0.15);   // o piso de roletes fica h abaixo do TCP
    const overWait = pick.center.clone().setY(hoverY(robot.gripper.boxHeight ?? 0.3));
    const restPose = () => (robot.gripper.scoop ? overWait : waitPose);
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
      yield* waitUntil(() => pickTable.ready && this.loadTarget());
      const t0 = this.time;
      const job = pickTable.job;
      const pos=this.loadTarget(job.product.sku),pallet=pos.pallet;
      this.placementLock={position:pos,pallet,rotation:this.cell.carousel.rotation};
      robot.pickCount = job.capacity;
      robot.gripper.configureFor(job.half.x, job.half.z, job.h);

      // 6–8. desce, envolve a camada, aciona grampos/garfos e levanta o grupo inteiro
      robot.phase = RobotState.PICKING;
      const pp = pickTable.pickPose();
      let relYaw = 0;   // giro da camada em relação à garra (a pá pega com a garra alinhada a +X)
      if (robot.gripper.scoop) {
        // GARRA DE CORTINA: entra POR CIMA — desce na vertical em volta da camada com a cortina aberta, prende e
        // só então sai de lado (perpendicular ao fluxo da mesa), com a cortina fechando por baixo dos fardos
        const G = robot.gripper, yaw = scoopYaw;
        relYaw = pp.yaw - yaw;
        const swap = Math.abs(Math.sin(relYaw)) > 0.5;
        const hxL = swap ? job.half.z : job.half.x, hzL = swap ? job.half.x : job.half.z;
        G.configureFor(hxL, hzL, job.h);
        // alvo = centro REAL da camada (encostada no batente), na altura do topo dos fardos
        const target = pickTable.layerCenter().setY(pp.center.y);
        const run = 0.6 + hxL + 0.16;                       // meia garra + meia camada + folga
        const start = target.clone().addScaledVector(scoopBack, run);
        const above = target.clone().setY(hoverY(job.h));
        if (G.u0 < G.constructor.OPEN - 1e-6) yield* G.actuate(false);   // cortina aberta antes de descer
        yield* robot.moveL(robot.tcpWorld(), above, yaw, 0.9);  // em cima da camada
        pickTable.lowerStop(true);                           // batente recolhe para a garra sair
        yield* robot.moveL(above, target, yaw, 1.0);          // DESCE na vertical, a garra envolve a camada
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
        // Keep formation reserved through the loaded base swing: opposite pallets sweep past the table.
      } else {
        const above = pp.center.clone().setY(pp.center.y + 0.35);
        yield* robot.moveL(robot.tcpWorld(), above, pp.yaw, 0.9);
        yield* robot.moveL(above, pp.center, pp.yaw, 0.8);
        yield* robot.gripper.actuate(true);
        const group = pickTable.takeLayer();
        robot.gripper.hold(group.boxes);
        pickTable.hold=true;
        yield* robot.moveL(pp.center, waitPose, pp.yaw, 1.0);
      }

      // 9. move directly to the reserved SKU pallet, wherever it is on the stationary carousel
      robot.phase = RobotState.MOVING;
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
      let yawPlace = Math.atan2(-_ax.z, _ax.x) + (PALLET_PATTERNS[job.product.pattern].crossed && layerIndex % 2 === 1 ? Math.PI : 0) - relYaw;
      const approach = center.clone().setY(Math.max(center.y + 0.45, 2.3));
      // garra de cortina (1,4 × 1,7 m, 1 m abaixo do flange): transporte mais baixo — a 4,3 m o braço dobra tanto que o
      // antebraço (A3) desce sobre o canto do quadro da garra; a 3,8 m fica livre em qualquer giro da garra (≈ 0,25 m de margem) e ainda sobra mais de 1 m sobre um palete cheio
      const travel = center.clone().setY(robot.gripper.scoop ? Math.min(safeY, 3.8) : safeY);
      // gira a base até o palete do SKU (pode estar do outro lado do carrossel): mais tempo quanto maior o giro
      let swing = 0;
      try { const to = robot.solve(travel, yawPlace); swing = Math.abs(Math.atan2(Math.sin(to.yaw - robot.joints.yaw), Math.cos(to.yaw - robot.joints.yaw))); } catch { /* sem solução: usa o tempo padrão */ }
      yield* robot.moveJ(travel, yawPlace, 2.2 + 1.2 * swing / Math.PI);   // igual à FabricaVirtual; +até 1,2 s no giro de 180°
      pickTable.hold=false;
      yield* robot.moveL(travel, approach, yawPlace, 0.9);

      // 10. deposita a camada
      robot.phase = RobotState.PLACING;
      // Revalidate the same pallet after the approach. A changed pose requires a fresh approach.
      for(;;) {
        yield* waitUntil(()=>!this.cell.carousel.isRotating&&pos.pallet===pallet);
        const fresh=this.placementPose(pallet,job,relYaw);
        if(fresh.center.distanceTo(center)>.001||Math.abs(Math.atan2(Math.sin(fresh.yaw-yawPlace),Math.cos(fresh.yaw-yawPlace)))>.001){
          center.copy(fresh.center);yawPlace=fresh.yaw;
          approach.copy(center).setY(Math.max(center.y+.45,2.3));
          travel.copy(center).setY(robot.gripper.scoop?Math.min(safeY,3.8):safeY);
          yield* robot.moveJ(travel,yawPlace,1);
          yield* robot.moveL(travel,approach,yawPlace,.9);
        }
        this.placementLock.rotation=this.cell.carousel.rotation;
        const seat=center.clone();
        if(this.cell.def.boxprint)seat.y-=robot.gripper.placeLift??0;
        yield* robot.moveL(robot.tcpWorld(),seat,yawPlace,.7);
        if(!this.cell.carousel.isRotating&&this.cell.carousel.rotation===this.placementLock.rotation&&pos.pallet===pallet&&robot.tcpWorld().distanceTo(seat)<.025){center.copy(seat);break;}
        yield* robot.moveL(robot.tcpWorld(),approach,yawPlace,.7);
      }
      // garra de cortina: o piso recolhe e os fardos caem um a um sobre a camada de baixo
      if (robot.gripper.scoop) yield* robot.gripper.releaseLayer(this.cell.def.boxprint?0:robot.gripper.placeLift, !!this.cell.def.boxprint);
      else yield* robot.gripper.actuate(false);
      const boxes = robot.gripper.release();
      robot.applyPendingTool();
      const layerCenter=new THREE.Vector3();
      for(const b of boxes)layerCenter.add(b.mesh.getWorldPosition(new THREE.Vector3()));
      layerCenter.divideScalar(boxes.length);
      const gripCenter=robot.tcpWorld().add(new THREE.Vector3(0,-job.h/2-.002,0));
      const release={position:pos.id,pallet:pallet.id,time:this.time,gripperDistance:gripCenter.distanceTo(layerCenter),targetError:robot.tcpWorld().distanceTo(center),angle:this.cell.carousel.worldAngleOf(pos),layerCenter:layerCenter.toArray(),gripCenter:gripCenter.toArray()};
      (this.releaseLog??=[]).push(release);
      pallet.acceptLayer(boxes);
      pallet.lastLayerAt=this.time;
      this.lastLoadedPosition=pos.id;
      ctx.bus.emit('layer:released',release);
      (this.positionLoads??=new Map()).set(pos.id,(this.positionLoads.get(pos.id)??0)+1);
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
      yield* robot.moveL(approach, travel, yawPlace, 0.8);

      // retorno para a espera sobre a mesa de camada
      robot.phase = RobotState.MOVING;
      robot.target = 'Mesa de camada (nível superior)';
      yield* robot.moveJ(restPose(), tableYaw(), 2.0);
      this.robotAtPallet=false;
      this.padClear=true;
      this.placementLock=null;
      robot.lastCycleTime = this.time - t0;
      yield* wait(0.1);
    }
  }
}

export { GRIPPER };
