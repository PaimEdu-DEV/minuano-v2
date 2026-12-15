import * as THREE from 'three';
import { industrialConfig, deg } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';
import { box, boxOn, cyl, beam, rod, V } from '../scene/Prims.js';
import { CarouselPosition, PositionState } from './CarouselPosition.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { tween, ease, angleDelta, waitUntil } from '../animation/Tween.js';

export const CarouselState = Object.freeze({ STOPPED: 'STOPPED', RUNNING: 'RUNNING', FAULT: 'FAULT', MANUAL: 'MANUAL' });
const CarouselStateLabel = { STOPPED: 'PARADO', RUNNING: 'OPERACIONAL', FAULT: 'FALHA', MANUAL: 'MANUAL' };
const CarouselStateColor = { STOPPED: '#ffb020', RUNNING: '#33d17a', FAULT: '#ff4d4d', MANUAL: '#4c7dff' };

const CFG = industrialConfig.carousels;


/**
 * Carrossel de paletização com EXATAMENTE 8 posições de palete.
 *
 * Carousel
 *   ├── centralFrame       (estrutura fixa: base, coroa de giro, rodas de apoio, saia)
 *   ├── rotatingPlatform   (tampo + 8 posições + roletes + paletes — giram como CONJUNTO)
 *   ├── palletPositions[8]
 *   ├── rollers            (InstancedMesh na plataforma)
 *   ├── guides             (abas de entrada em cada posição)
 *   ├── sensors            (indexação + presença de palete por posição)
 *   ├── transferStations   (robô / entrada de vazios / saída de completos)
 *   └── safetySystem       (saia perimetral zebrada, intertravamento via estado global)
 */
export class CarouselPalletizer {
  constructor({ cell, def, parent, sensorIds }) {
    const cfgKey = CFG[def.configKey];
    this.id = cfgKey.id;
    this.name = cfgKey.name;
    this.positionCount = def.positionCount ?? cfgKey.palletPositions;
    this.step = Math.PI * 2 / this.positionCount;
    if (![8, 12].includes(this.positionCount)) throw new Error(`${this.id}: o carrossel deve possuir exatamente 8 posições.`);
    this.cell = cell;
    this.def = def;
    this.direction = def.direction; // +1: θ crescente
    this.stations = {
      robot: deg(def.robotStationAngle),
      infeed: deg(def.infeedStationAngle),
      outfeed: deg(def.outfeedStationAngle),
      pick: deg(def.pickStationAngle ?? def.robotStationAngle),
    };
    // geometria por carrossel (o modelo oficial tem raios/alturas próprios) e estações sem estrutura procedural
    this.geom = { ...CFG, ...(def.geometry ?? {}) };
    this.bare = def.visual === 'official';

    this.root = new THREE.Group();
    this.root.name = `Carousel:${this.id}`;
    this.root.position.set(def.center.x, 0, def.center.z);
    parent.add(this.root);

    this.centralFrame = new THREE.Group();
    this.centralFrame.name = 'centralFrame';
    this.root.add(this.centralFrame);
    this.rotatingPlatform = new THREE.Group();
    this.rotatingPlatform.name = 'rotatingPlatform';
    this.rotatingPlatform.userData.dynamic = true;
    this.root.add(this.rotatingPlatform);

    this.rotation = 0;           // rotation.y da plataforma (rad)
    this.isRotating = false;
    this.jog = { direction: 0, speed: 0 };
    this.indexCount = 0;

    this.buildCentralFrame();
    this.buildPlatform();

    // 8 posições: P01 começa na estação do robô; as seguintes chegam ao robô em sequência.
    this.palletPositions = [];
    for (let i = 0; i < this.positionCount; i++) {
      const angleLocal = this.stations.robot - this.direction * i * this.step;
      this.palletPositions.push(new CarouselPosition({
        carousel: this, index: i + 1, parent: this.rotatingPlatform, angleLocal, sensorId: sensorIds.positions[i],
      }));
    }

    // roletes de todas as posições → 1 InstancedMesh (o modelo oficial já traz os seus)
    const rm = this.palletPositions.flatMap((p) => p.rollerMatrices());
    this.rollerMat = materials.rollerStillMaterial();
    if (rm.length) {
      this.rollers = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8, 1), this.rollerMat, rm.length);
      rm.forEach((m, i) => this.rollers.setMatrixAt(i, m));
      this.rollers.receiveShadow = true;
      this.rollers.castShadow = false;
      this.rollers.computeBoundingSphere();
    }

    // sensor de indexação (indutivo) na estação do robô, lendo as cames da plataforma
    const a = this.stations.robot;
    const ri = this.geom.platformRadius + 0.12;
    this.indexSensor = new IndustrialSensor({
      id: sensorIds.index, type: 'inductive', parent: this.centralFrame, description: `Indexação do ${this.name} (came de posição)`,
      position: V(Math.cos(a) * ri, this.geom.platformHeight - 0.05, Math.sin(a) * ri), yaw: -(a + Math.PI),
    });
    this.indexSensor.setDetected(true);

    mergeStatic(this.rotatingPlatform, { name: `${this.id}:platform` });
    if (this.rollers) this.rotatingPlatform.add(this.rollers);
    mergeStatic(this.centralFrame, { name: `${this.id}:frame` });

    colliders.addCircle(def.center.x, def.center.z, this.geom.platformRadius + 0.15, { tag: this.id });

    this.interactable = new Interactable({
      id: this.id, name: this.name, kind: 'carousel', parent: this.root,
      size: [this.geom.platformRadius * 2 + 0.2, 0.34, this.geom.platformRadius * 2 + 0.2], offset: [0, 0.17, 0],
      panelOffset: [0, 2.6, 0], showOutline: false,
      getInfo: () => this.getInfo(),
      onInteract: (src) => this.handleInteract(src),
    });
    // destaque circular (o contorno em caixa não serve para o carrossel)
    const ringGeo = new THREE.RingGeometry(this.geom.platformRadius + 0.1, this.geom.platformRadius + 0.16, 64).rotateX(-Math.PI / 2);
    this.highlight = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }));
    this.highlight.position.y = this.geom.platformHeight + 0.02;
    this.highlight.visible = false;
    this.root.add(this.highlight);
    this.interactable.onHover = (on) => { this.highlight.visible = on; };

    const T = ctx.tags;
    T.register(`${this.id}.state`, { get: () => this.state });
    T.register(`${this.id}.angle`, { get: () => THREE.MathUtils.radToDeg(this.rotation) });
    T.register(`${this.id}.occupied`, { get: () => this.occupiedCount });
    T.register(`${this.id}.rotating`, { get: () => this.isRotating });
  }

  // ───────────────────────────────── construção ─────────────────────────────────
  buildCentralFrame() {
    const g = this.centralFrame;
    const R = this.geom.platformRadius;
    // base central + coroa de giro
    cyl(g, 0.55, 0.16, 'steelDark', 0, 0.08, 0, { segments: 24 });
    cyl(g, 0.62, 0.06, 'motorGray', 0, 0.19, 0, { segments: 32 });
    // vigas radiais de base (fixas no piso)
    for (let i = 0; i < 8; i++) {
      const a = i * this.step + this.step / 2;
      beam(g, V(Math.cos(a) * 0.5, 0.06, Math.sin(a) * 0.5), V(Math.cos(a) * (R - 0.25), 0.06, Math.sin(a) * (R - 0.25)), 0.14, 0.12, 'steelDark');
    }
    // rodas de apoio (16) sob a periferia
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const x = Math.cos(a) * (R - 0.4), z = Math.sin(a) * (R - 0.4);
      boxOn(g, 0.16, 0.12, 0.16, 'steelDark', x, 0, z);
      const c = Math.cos(a) * 0.04, sn = Math.sin(a) * 0.04;
      rod(g, V(x - c, 0.19, z - sn), V(x + c, 0.19, z + sn), 0.07, 'plasticBlack', { segments: 14 });
    }
    // saia perimetral fixa (chapa) com faixa zebrada no topo
    const skirtH = this.geom.platformHeight - 0.04;
    const skirt = new THREE.CylinderGeometry(R + 0.08, R + 0.08, skirtH, 64, 1, true);
    const sk = new THREE.Mesh(skirt, materials.get('steelPainted'));
    sk.position.y = skirtH / 2;
    sk.receiveShadow = true;
    sk.castShadow = true;
    g.add(sk);
    const band = new THREE.CylinderGeometry(R + 0.085, R + 0.085, 0.07, 64, 1, true);
    const uv = band.attributes.uv;
    const circ = 2 * Math.PI * (R + 0.085);
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (circ / 0.35));
    const bd = new THREE.Mesh(band, materials.get('hazard'));
    bd.position.y = skirtH - 0.04;
    g.add(bd);
    // acionamento (motorredutor + pinhão) na periferia, entre estações
    const ad = this.stations.robot + this.direction * this.step * 1.5;
    const dx = Math.cos(ad) * (R + 0.32), dz = Math.sin(ad) * (R + 0.32);
    const drive = new THREE.Group();
    drive.position.set(dx, 0, dz);
    drive.rotation.y = -ad;
    g.add(drive);
    boxOn(drive, 0.36, 0.06, 0.4, 'steelDark', 0, 0, 0);
    box(drive, 0.3, 0.24, 0.26, 'motorGray', 0, 0.2, 0);
    cyl(drive, 0.1, 0.34, 'motorGray', 0, 0.2, 0.3, { rx: Math.PI / 2, segments: 16 });
  }

  buildPlatform() {
    const g = this.rotatingPlatform;
    const R = this.geom.platformRadius, H = this.geom.platformHeight;
    // tampo em chapa xadrez (UV em escala real)
    const deck = new THREE.CircleGeometry(R, 64);
    deck.rotateX(-Math.PI / 2);
    const uv = deck.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (2 * R) / 0.6, uv.getY(i) * (2 * R) / 0.6);
    const deckMesh = new THREE.Mesh(deck, materials.get('checkerPlate'));
    deckMesh.position.y = H;
    deckMesh.receiveShadow = true;
    g.add(deckMesh);
    // borda (aba) da plataforma
    const edge = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.1, 64, 1, true), materials.get('steelPainted'));
    edge.position.y = H - 0.05;
    edge.castShadow = true;
    g.add(edge);
    // viga anelar inferior e raios estruturais
    for (let i = 0; i < 8; i++) {
      const a = i * this.step;
      beam(g, V(Math.cos(a) * 0.6, H - 0.08, Math.sin(a) * 0.6), V(Math.cos(a) * (R - 0.05), H - 0.08, Math.sin(a) * (R - 0.05)), 0.1, 0.12, 'steelDark', { cast: false });
      // came de indexação (aba metálica sob a borda)
      box(g, 0.06, 0.03, 0.08, 'stainless', Math.cos(this.stations.robot + a) * (R - 0.02), H - 0.12, Math.sin(this.stations.robot + a) * (R - 0.02), { ry: -(this.stations.robot + a) });
    }
    // cubo central com tampa
    cyl(g, 0.5, 0.42, 'steelPainted', 0, H + 0.21, 0, { segments: 32 });
    cyl(g, 0.52, 0.03, 'steelDark', 0, H + 0.43, 0, { segments: 32 });
    cyl(g, 0.18, 0.12, 'safetyYellow', 0, H + 0.5, 0, { segments: 20 });
    // caixa de junção rotativa (anel coletor) com cabos para as posições
    box(g, 0.3, 0.2, 0.2, 'plasticGray', 0, H + 0.12, 0.55);
    for (let i = 0; i < 8; i++) {
      const a = i * this.step + this.step / 2;
      beam(g, V(Math.cos(a) * 0.5, H + 0.02, Math.sin(a) * 0.5), V(Math.cos(a) * 1.35, H + 0.02, Math.sin(a) * 1.35), 0.05, 0.03, 'galvanized', { cast: false });
    }
  }

  // ───────────────────────────────── consultas ─────────────────────────────────
  get state() {
    const s = ctx.state.state;
    if (s === SystemState.EMERGENCY_STOP || s === SystemState.FAULT || this.cellHalted?.()) return CarouselState.FAULT;
    if (s === SystemState.MANUAL) return CarouselState.MANUAL;
    if (s === SystemState.RUNNING) return CarouselState.RUNNING;
    return CarouselState.STOPPED;
  }

  get occupiedCount() {
    return this.palletPositions.filter((p) => p.occupied).length;
  }

  /** Ângulo de planta atual de uma posição (referencial do mundo). */
  worldAngleOf(position) {
    return position.angleLocal - this.rotation;
  }

  /** Posição alinhada com a estação (robot | infeed | outfeed), ou null se a plataforma não está indexada. */
  positionAt(station) {
    const target = this.stations[station];
    return this.palletPositions.find((p) => Math.abs(angleDelta(this.worldAngleOf(p), target)) < 0.02) ?? null;
  }

  // ───────────────────────────────── movimento ─────────────────────────────────
  setRotation(r) {
    this.rotation = r;
    this.rotatingPlatform.rotation.y = r;
  }

  /**
   * Comando genérico de rotação contínua (jog manual): direction ∈ {−1, 0, +1}, speed em rad/s.
   * Ao soltar (direction 0) a plataforma completa o giro até a próxima posição indexada.
   */
  rotate(direction, speed = 0.15) {
    this.jog.direction = Math.sign(direction);
    this.jog.speed = speed;
  }

  /** Avança UMA posição (45°) no sentido de produção — gerador para o sequenciador. */
  *indexStep(steps = 1) {
    yield* waitUntil(()=>!this.cell.controller.placementLock&&!this.cell.controller.robotAtPallet&&!this.cell.robot?.gripper.held.length&&!this.cell.controller.transfersBusy);
    this.isRotating = true;
    this.indexSensor.setDetected(false);
    const r0 = this.rotation;
    const r1 = r0 - this.direction * this.step * steps;
    yield* tween(this.geom.indexDuration * steps, (k) => this.setRotation(r0 + (r1 - r0) * k), ease.inOutCubic);
    this.setRotation(r1);
    this.indexCount += steps;
    this.isRotating = false;
    this.indexSensor.setDetected(true);
    ctx.bus.emit('carousel:indexed', { id: this.id, index: this.indexCount });
  }

  handleInteract() {
    if (ctx.state.state === SystemState.MANUAL) {
      if (this.cell.controller.robotAtPallet || this.cell.controller.transfersBusy) {
        ctx.bus.emit('toast', { text: `${this.name}: giro bloqueado — robô ou transferência sobre a plataforma` });
        return false;
      }
      if (!this.isRotating && !this.cell.manualTask) {
        this.cell.runManual(this.indexStep(1));
        ctx.state.log(`${this.name}: giro manual de 1 posição`);
      }
      return true;
    }
    ctx.bus.emit('toast', { text: `${this.name}: selecione o modo MANUAL na IHM para girar` });
    return false;
  }

  update(dt) {
    // jog manual contínuo (somente em modo MANUAL)
    if (this.jog.direction && ctx.state.manualMotionAllowed) {
      this.isRotating = true;
      this.setRotation(this.rotation - this.jog.direction * this.direction * this.jog.speed * dt);
    }
  }

  getInfo() {
    const st = this.state;
    const occ = this.occupiedCount;
    const atRobot = this.positionAt('robot');
    return {
      title: this.name,
      status: CarouselStateLabel[st] + (this.isRotating ? ' · GIRANDO' : ''),
      statusColor: CarouselStateColor[st],
      rows: [
        ['POSIÇÕES', `${String(occ).padStart(2, '0')} / 08 OCUPADAS`],
        ['DISPONÍVEIS', String(8 - occ).padStart(2, '0')],
        ['VELOCIDADE', `${industrialConfig.conveyor.speed.toFixed(2)} m/s`],
        ['NA ESTAÇÃO DO ROBÔ', atRobot ? atRobot.id : '— (girando)'],
        ['INDEXAÇÕES', String(this.indexCount)],
      ],
      grid: this.palletPositions.map((p) => ({ id: p.id.slice(-3), state: p.state })),
      footer: st === CarouselState.MANUAL ? '[E] / gatilho: girar 1 posição' : null,
    };
  }
}

export { PositionState };
