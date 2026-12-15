import {auditStaticCoplanar} from '../systems/CoplanarAudit.js';
import { AdaptiveResolution } from '../systems/AdaptiveResolution.js';
import {ColliderDebug} from '../interaction/ColliderDebug.js';
import {checkReachability} from '../systems/Reachability.js';
import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { industrialConfig } from '../config/industrialConfig.js';
import { layout } from '../config/layout.js';
import { plantCells, applyPlantLayout, saveTools, LAYOUT_TOOLS } from '../config/plant.js';
import { materials } from '../materials/MaterialLibrary.js';
import { Lighting } from '../environment/Lighting.js';
import { Floor } from '../environment/Floor.js';
import { VibraEnvironment } from '../environment/VibraEnvironment.js';
import { Mezzanine } from '../environment/Mezzanine.js';
import { VibraBuilding } from '../environment/VibraBuilding.js';
import { VibraManualStation } from '../conveyors/VibraManualStation.js';
import { vibraLayout } from '../config/vibraLayout.js';
import { VibraBoxNetwork } from '../conveyors/VibraBoxNetwork.js';
import { WestPalletLine } from '../conveyors/WestPalletLine.js';
import { loadRotoplat } from '../conveyors/RotoplatWrapper.js';
import { StandardBeltSkin } from '../conveyors/StandardBeltSkin.js';
import { railOpeningsFromLines } from '../config/vibraLayout.js';
import { TeknikeCell } from '../machines/TeknikeCell.js';
import { OFFICIAL_GEOMETRY } from '../carousel/OfficialCarousel.js';
import { officialAsset } from '../assets/OfficialPalletizerAsset.js';
import { DebugViews } from '../ui/DebugViews.js';
import { InteractionSystem } from '../interaction/InteractionSystem.js';
import { DesktopControls } from '../interaction/DesktopControls.js';
import { MobileControls } from '../ui/MobileControls.js';
import { InfoPanel } from '../ui/InfoPanel.js';
import { DebugPanel } from '../ui/DebugPanel.js';
import { DesktopUI } from '../ui/DesktopUI.js';
import { VRWristPanel } from '../ui/VRWristPanel.js';
import { VRSession } from '../vr/VRSession.js';
import { VRMirror } from '../vr/VRMirror.js';
import { simSync, SIM_DT } from '../systems/SimSync.js';
import { TOOLS, toolById } from '../palletizer/Tools.js';
import { PlantBlueprint } from '../ui/PlantBlueprint.js';
import { VRController } from '../vr/VRController.js';
import { TeleportSystem } from '../vr/TeleportSystem.js';
import { ScaleReference } from './ScaleReference.js';
import { ctx } from '../systems/AppContext.js';
import { tags } from '../systems/TagRegistry.js';
import { pruneSmallShadowCasters } from '../systems/Optimizer.js';
import { bakeScene, IndicatorBank, MaterialProfiles } from '../systems/Batcher.js';
import { productBank } from '../systems/ProductBank.js';
import { colliders } from '../interaction/Colliders.js';
import { CellBalloons } from '../ui/CellBalloons.js';
import { ControlRoom, placeControlRoom } from '../environment/ControlRoom.js';
import { VRBinoculars } from '../vr/VRBinoculars.js';
import { buildTlmPlant } from '../tlm/plant.ts';

/** Planta do Teknike Layout Manager (public/plant.json) no lugar das células da Vibra. ?vibra=1 abre a planta original. */
const TLM = !new URLSearchParams(location.search).has('vibra');

/**
 * Perfil leve desde o início em headset standalone (Quest/Pico) ou com ?quality=lite.
 * ?quality=standard força o perfil completo (PBR + sombras) fora do VR.
 */
const QUALITY = new URLSearchParams(location.search).get('quality');
const HEADSET = /OculusBrowser|Quest|Pico|Wolvic/i.test(navigator.userAgent);
/** Celular/tablet: toque como entrada principal → controles de toque + perfil leve (sem sombras). */
const MOBILE = !HEADSET && matchMedia('(pointer: coarse)').matches;
/** Aparelho fraco (pouca memória ou poucos núcleos): já abre no perfil leve. */
const WEAK = (navigator.deviceMemory ?? 8) <= 4 || (navigator.hardwareConcurrency ?? 8) <= 4;
const FORCE_LITE = QUALITY === 'lite' || (QUALITY !== 'standard' && (HEADSET || MOBILE || WEAK));

const _head = new THREE.Vector3();

/**
 * Orquestra renderer (WebXR habilitado desde o início), cena, rig do usuário,
 * células, sistemas de interação, modos desktop/VR e o laço de atualização.
 */
export class SceneManager {
  constructor(container) {
    const R = industrialConfig.rendering;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, R.maxPixelRatio, MOBILE ? 1.25 : Infinity));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = R.shadows && !FORCE_LITE;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.xr.enabled = true;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;
    if(MOBILE)this.adaptiveResolution=new AdaptiveResolution(renderer,renderer.getPixelRatio());
    document.addEventListener('visibilitychange',()=>{this.lastT=performance.now();this.adaptiveResolution?.reset();});
    renderer.domElement.addEventListener('webglcontextrestored',()=>{
      if(this.baked?.stats?.releasedBytes){renderer.setAnimationLoop(null);location.reload();}
    });

    const scene = new THREE.Scene();
    // matrizes de mundo atualizadas UMA vez por quadro, manualmente (ver start)
    scene.matrixWorldAutoUpdate = false;
    scene.matrixAutoUpdate = false;
    this.scene = scene;
    const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 120);
    this.camera = camera;

    // rig do usuário: piso em y=0; câmera na altura dos olhos (desktop) ou rastreada (VR)
    this.rig = new THREE.Group();
    this.rig.name = 'PlayerRig';
    this.rig.add(camera);
    camera.position.set(0, industrialConfig.player.eyeHeight, 0);
    scene.add(this.rig);

    Object.assign(ctx, { scene, camera, renderer });
    this.lastT = performance.now();
    this.time = 0;
    this.inVR = false;
  }

  /** Monta a cena; onProgress(etapa, texto) devolve uma promessa (a tela de carregamento se atualiza entre as etapas). */
  async build(onProgress = async () => {}, assets = {}) {
    if (TLM) return this.buildTlm(onProgress);
    const { scene, camera, renderer } = this;
    materials.init();
    layoutAudit.entities.length=0;
    // Fixed Vibra plant: resolve the DWG configuration before constructing equipment.
    applyPlantLayout();
    placeControlRoom();   // Vibra supplies the ground-level room bounds directly.
    await onProgress('env', 'Iluminação, planta no piso e pilares');
    this.lighting = new Lighting(scene, renderer);
    productBank.init(scene);
    this.floor = new Floor();
    scene.add(this.floor.root);
    await onProgress('env', 'Carregando padrão de esteiras e plastificadoras');
    this.standardSkin = assets.standardSkin ?? await StandardBeltSkin.load();
    this.building = new VibraEnvironment(scene, this.standardSkin);
    this.hall = new VibraBuilding(); scene.add(this.hall.root);
    layout.vibraGroundObstacles.push(...colliders.rects.filter(r=>r.tag==='building-column'));

    // UI espacial + interação
    this.infoPanel = new InfoPanel(scene);
    ctx.interaction = this.interaction = new InteractionSystem({ infoPanel: this.infoPanel });

    await onProgress('line', 'Transportadores Vibra Foods, máquinas e doca');
    // rede de esteiras antes do mezanino: os vãos do guarda-corpo usam as alturas REAIS das esteiras
    this.sorter = new VibraBoxNetwork({ parent: scene, standardSkin: this.standardSkin });
    const ids = new Set(this.sorter.lines.map((l) => l.id));
    layout.vibraRailOpenings = [...(layout.vibraRailOpenings ?? []).filter((o) => !ids.has(o.id) && !/^[A-Z0-9]+-OUT$|^DIST-|^GF-/.test(o.id ?? '')), ...railOpeningsFromLines(this.sorter.lines)];
    this.mezzanine = new Mezzanine(scene);
    // DWG: linha única de paletes completos no lado oeste (sob as mesas) → envolvedora → empilhadeira
    const wl = layout.westPalletLine;
    const rotoplat = assets.rotoplat ?? await loadRotoplat();   // envolvedora Robopac Rotoplat (modelo do fornecedor)
    this.westLine = new WestPalletLine({ parent: scene, ...wl, top: OFFICIAL_GEOMETRY.rollerTopHeight, rotoplat });
    this.palletLines = [this.westLine];
    this.palletLine = this.westLine;

    await onProgress('cells', `Células de paletização (${plantCells} × modelo oficial)`);
    const cellsRoot = new THREE.Group();
    cellsRoot.name = 'TeknikeCells';
    scene.add(cellsRoot);
    this.cells = layout.cells.map((def, i) => new TeknikeCell({ def, index: i, parent: cellsRoot, asset: officialAsset, lateral: this.westLine.forCell(def) }));
    ctx.cells = this.cells;
    // balões 2D das células (caixas/min e paletes) — liga/desliga no menu e no pulso (VR)
    this.balloons = new CellBalloons({ scene, cells: this.cells, simTime: () => this.simTime });
    // Tool changes retain the original menu and VR mirror synchronization.
    ctx.setTools = (ids, toolId) => this.setTools(ids, toolId);
    ctx.onToolMounted = (root) => this.profiles?.apply(root, this.profile);
    ctx.blueprint = new PlantBlueprint({ scene, cells: this.cells, building: this.building });
    // linha de caixas → esteiras de organização → mesas de camada
    for (const c of this.cells) {
      c.connectFeed(this.sorter.orgFor(c.id));
      this.sorter.connect(c);
    }
    // Seed each dedicated feed with cartons requested by the existing layer controller.
    this.sorter.prefill();
    this.sorter.seedDistribution();
    this.manualStations=vibraLayout.manualPalletizing.map(def=>new VibraManualStation({def,network:this.sorter,parent:scene}));
    // ao abrir, a rede já está em regime (caixas perto dos robôs): ~3,5 min de fluxo de caixas simulados antes de mostrar (muita caixa chegando)
    // (as células pedem caixas durante o aquecimento, mesmo antes de a linha ser ligada)
    for (const c of this.cells) Object.defineProperty(c, 'autoAllowed', { value: true, configurable: true });
    {
      const t0 = performance.now(); let t = 0, lastYield = t0;
      for (; t < 220 && performance.now() - t0 < 2500; t += 0.1) {
        this.sorter.update(0.1, true);
        for (const st of this.manualStations) st.update(0.1, true);
        if (performance.now() - lastYield > 24) { await new Promise(resolve => setTimeout(resolve, 0)); lastYield = performance.now(); }
      }
      console.info('[AQUECIMENTO] rede', t.toFixed(0), 's simulados em', Math.round(performance.now() - t0), 'ms');
    }
    for (const c of this.cells) delete c.autoAllowed;
    // igual ao Minuano: ao abrir já há palete sendo envolvido na Rotoplat e outro indo para ela
    if (this.westLine?.prefill && this.cells.length >= 2) { const [a, b] = this.cells; this.westLine.prefill([b.fullPallet(b.products[0]), a.fullPallet(a.products[0])]); }
    this.validate();
    this.collisionWorld=colliders;
    this.colliderDebug=new ColliderDebug(scene);
    this.debugViews = new DebugViews({ scene, renderer, onChange: () => this.syncDebugOptions() });

    this.scaleRef = new ScaleReference(scene, new THREE.Vector3(1.2, 0, 7.0));

    // teleporte / snap-turn (também atende o desktop)
    this.teleport = new TeleportSystem({ scene, rig: this.rig, camera });
    this.teleport.rotateTowards = (x, z, lookAt) => this.faceTowards(x, z, lookAt);
    // passarelas e plataformas do mezanino + degraus das escadas (destinos válidos de teleporte)
    this.teleport.surfaces.unshift(...this.mezzanine.teleportSurfaces());

    // desktop
    this.debug = new DebugPanel(renderer, scene);
    this.ui = new DesktopUI({
      getEquipment: () => this.equipmentData(),
      onResume: () => this.desktop.lock(),
      onTeleport: (id) => this.goTo(id),
      onToggleDebug: (v) => this.debug.setVisible(v),
      onToggleShadows: (v) => this.setShadows(v),
      onToggleScale: (v) => this.scaleRef.setVisible(v),
      onTimeScale: (s) => simSync.setTimeScale(s),
      onToggleTop: () => this.toggleTopView(),
      onTogglePlan: () => this.debugViews.togglePlan(),
      onToggleMarkers: () => this.debugViews.toggleMarkers(),
      onToggleBalloons: (v) => this.balloons.setVisible(v),
      onOpenStudio: (robotId) => this.openStudio(robotId),
    });
    this.ui.setOption('debug', this.debug.visible);
    this.ui.setOption('balloons', this.balloons.visible);
    try {
      if (sessionStorage.getItem('tk.plantApplied')) {
        sessionStorage.removeItem('tk.plantApplied');
        setTimeout(() => this.ui.toast('Configuração da planta aplicada'), 1200);
      }
    } catch { /* sem armazenamento */ }
    ctx.bus.on('balloons:changed', (v) => this.ui.setOption('balloons', v));
    this.desktop = new DesktopControls({
      camera, rig: this.rig, domElement: renderer.domElement, interaction: this.interaction,
      onMenu: (open) => this.ui.showMenu(open),
      onKey: (e) => this.onKey(e),
    });
    this.desktop.terrain = this.mezzanine; // piso, escada e passarela do mezanino
    if (MOBILE) this.mobile = new MobileControls(this.desktop);
    // sala de controle: supervisório + câmeras da cena (vista ampliada sem parar a simulação)
    this.controlRoom = new ControlRoom({ scene, renderer, cells: this.cells, sorter: this.sorter, simTime: () => this.simTime, desktop: this.desktop, ui: this.ui });
    // personalização da planta (blueprint + garras) sobre a mesma cena
    this.studio = null;

    // VR
    this.wrist = new VRWristPanel(this.debug, this.cells);
    this.wrist.balloons = this.balloons;
    this.wrist.onGoTo = (id) => this.goTo(id);   // "Ir para" no pulso: teleporte direto a qualquer ponto
    this.binoculars = new VRBinoculars({ renderer, scene, camera, teleport: this.teleport, rig: this.rig });
    this.vrControllers = new VRController({
      renderer, rig: this.rig, interaction: this.interaction, teleport: this.teleport,
      onToggleWrist: () => this.wrist.toggle(),
      onHeight: (dy) => this.adjustVRHeight(dy),
      onConfirm: () => this.confirmVRCalibration(),
      onZoom: (on, ctrl) => this.binoculars.set(on, ctrl),
      onZoomGo: () => this.binoculars.go(),
      // locomoção contínua opcional: mesmo terreno do desktop (piso, escada, passarela, colisões)
      onSmoothMove: (dx, dz) => {
        const p = this.rig.position, off = this.xrHeightOffset ?? 0;
        const res = this.mezzanine.resolveMove({ x: p.x, y: p.y - off, z: p.z }, { x: p.x + dx, z: p.z + dz }, industrialConfig.player.radius, colliders);
        p.set(res.x, res.y + off, res.z);
      },
    });
    // "mãos" para pegar objetos: câmera (desktop) ou empunhadura do controle (VR)
    // no PC seguidor, as mãos são as do óculos (recebidas pelo espelho) — pegar/soltar igual ao VR
    ctx.handObject = (src) => (src === 'desktop' ? this.camera : (simSync.follow ? this.mirror.hands[src] : this.vrControllers.hands[src]?.grip) ?? null);
    this.vr = new VRSession({
      renderer,
      onStart: (session, info) => this.enterVR(info),
      onEnd: () => this.exitVR(),
      getLiveInfo: () => ({ controllers: this.vrControllers.describe() }),
    });
    // espelho da visão do headset no PC (pose via canal do servidor de desenvolvimento)
    this.mirror = new VRMirror({ renderer });
    // sincronia da simulação (óculos = autoridade; PC no espelho = seguidor)
    simSync.install({ interaction: this.interaction });
    simSync.checksum = () => {
      let v = this.sorter.infeed[0].boxesIn * 7 + this.sorter.merge.merged * 13 + this.palletLines.reduce((a, l) => a + l.wrappedCount, 0) * 101, sp = 0;
      for (const l of this.sorter.lines) for (const b of l.boxes) sp += b.s ?? 0;
      for (const c of this.cells) v = (v * 31 + c.pickTable.layersFormed * 3 + c.pickTable.slots.length) % 1e12;
      return `${v}|${sp.toFixed(3)}`;
    };
    this.mirror.attachSim({ app: this, scene: this.scene, handOf: (src) => this.vrControllers.hands[src]?.grip ?? null });

    const cr=layout.controlRoom;
    layoutAudit.rect('ControlRoom','room',cr.x0,cr.z0,cr.x1,cr.z1,0,3.1);
    this.checkReachability=()=>checkReachability(this);
    this.auditLayout=()=>layoutAudit.run();
    if(import.meta.env.DEV&&new URLSearchParams(location.search).has('audit')) this.layoutAuditReport=this.auditLayout();   // ~6 s: só sob demanda (?audit)
    // ponto inicial
    const sp = layout.spawn;
    this.rig.position.set(sp.x, sp.y ?? 0, sp.z);
    this.desktop.lookAt(sp.lookAt.x, sp.lookAt.y ?? 1.0, sp.lookAt.z);

    await onProgress('opt', 'Otimizando para VR (lotes de desenho e materiais)');
    // auditoria de faces coplanares: minutos no PC e trava o óculos — só sob demanda (?coplanar), como no Minuano
    if(new URLSearchParams(location.search).has('coplanar'))this.coplanarReport=auditStaticCoplanar(this.scene,{verify:false,log:import.meta.env.DEV});
    // sala de controle: faces coincidentes piscavam — corrige só nela (rápido)
    else if(this.controlRoom?.root)auditStaticCoplanar(this.controlRoom.root,{verify:false,log:false,expand:false});
    await this.optimize();

    window.addEventListener('resize', () => this.onResize());
    this.registerSystemTags();
    this.ui.showMenu(true);
  }

  /**
   * Planta exportada do Teknike Layout Manager: as esteiras, a simulação de caixas, o mezanino e o túnel
   * vêm do motor do TLM (src/tlm); andar, VR, teleporte, menu, binóculo e perfis de qualidade são os da Vibra.
   * Sem carrosséis/robôs: as listas de células ficam vazias.
   */
  async buildTlm(onProgress) {
    const { scene, camera, renderer } = this;
    materials.init();
    layoutAudit.entities.length = 0;
    await onProgress('env', 'Planta do layout');
    const plant = this.tlm = await buildTlmPlant(scene, import.meta.env.BASE_URL + 'plant.json');
    plant.root = scene;
    // a planta inteira do TLM já vem em lotes próprios e tem peças animadas (sorters, túnel, caixas): fora do bake
    scene.traverse((o) => { if (o !== scene) o.userData.noBake = true; });
    const b = plant.bounds, M = 6;
    layout.vibra = false;
    layout.building = { ...layout.building, minX: b.min.x - M, maxX: b.max.x + M, minZ: b.min.z - M, maxZ: b.max.z + M, footprint: undefined };
    layout.statusDisplays = [];
    layout.teleportPoints = plant.teleportPoints;
    layout.spawn = { x: plant.spawn.x, z: plant.spawn.z, lookAt: plant.spawn.lookAt };
    document.title = `${plant.project.name} · Teknike`;
    globalThis.TEKNIKE_PLANT = { title: plant.project.name };
    this.lighting = new Lighting(scene, renderer);
    productBank.init(scene);
    // obstáculos do chão para o teleporte e a colisão da Vibra
    for (const f of plant.groundFootprints) colliders.addBox(f.cx, f.cz, 2 * f.hl, 2 * f.hw, Math.atan2(-f.uz, f.ux), { tag: 'tlm' });

    this.infoPanel = new InfoPanel(scene, []);
    ctx.interaction = this.interaction = new InteractionSystem({ infoPanel: this.infoPanel });
    await onProgress('line', 'Esteiras, mezanino e túnel do layout');
    this.cells = []; ctx.cells = this.cells;
    this.manualStations = []; this.palletLines = [];
    this.sorter = { lines: [], infeed: [{ boxesIn: 0 }], merge: { merged: 0 }, update() {} };
    this.building = { update() {}, root: null };
    this.mezzanine = plant.terrain;
    const stub = { visible: false, toggle() { return false; }, setVisible() {}, update() {} };
    this.balloons = stub;
    ctx.setTools = () => {};
    ctx.blueprint = null;
    this.collisionWorld = colliders;
    this.colliderDebug = new ColliderDebug(scene);
    this.debugViews = new DebugViews({ scene, renderer, onChange: () => this.syncDebugOptions() });
    this.scaleRef = new ScaleReference(scene, new THREE.Vector3(plant.spawn.x + 1.2, 0, plant.spawn.z - 1));

    this.teleport = new TeleportSystem({ scene, rig: this.rig, camera });
    this.teleport.rotateTowards = (x, z, lookAt) => this.faceTowards(x, z, lookAt);
    this.teleport.surfaces.unshift(...plant.terrain.teleportSurfaces());

    this.debug = new DebugPanel(renderer, scene);
    this.ui = new DesktopUI({
      getEquipment: () => this.equipmentData(),
      onResume: () => this.desktop.lock(),
      onTeleport: (id) => this.goTo(id),
      onToggleDebug: (v) => this.debug.setVisible(v),
      onToggleShadows: (v) => this.setShadows(v),
      onToggleScale: (v) => this.scaleRef.setVisible(v),
      onTimeScale: (sc) => simSync.setTimeScale(sc),
      onToggleTop: () => this.toggleTopView(),
      onTogglePlan: () => this.debugViews.togglePlan(),
      onToggleMarkers: () => this.debugViews.toggleMarkers(),
      onToggleBalloons: () => {},
      onOpenStudio: () => {},
      onToggleFly: (v) => this.setFly(v),
    });
    this.ui.setOption('debug', this.debug.visible);
    this.desktop = new DesktopControls({
      camera, rig: this.rig, domElement: renderer.domElement, interaction: this.interaction,
      onMenu: (open) => this.ui.showMenu(open),
      onKey: (e) => {
        // paletização manual do TLM: [E] pega/coloca
        if (e.code === 'KeyE' && !e.repeat) { const t = plant.interact(this.camera); if (t) this.ui.toast?.(t); }
        this.onKey(e);
      },
    });
    this.desktop.terrain = plant.terrain;
    const pb = plant.bounds; this.desktop.bounds = { minX: pb.min.x - 15, maxX: pb.max.x + 15, minZ: pb.min.z - 15, maxZ: pb.max.z + 15 };
    if (MOBILE) this.mobile = new MobileControls(this.desktop);
    this.controlRoom = { root: null, data: { update() {} }, drawLabels() {}, renderCameras() {}, track() {}, update() {}, lite: false };
    this.studio = null;

    this.wrist = new VRWristPanel(this.debug, this.cells);
    this.wrist.balloons = this.balloons;
    this.wrist.onGoTo = (id) => this.goTo(id);
    this.binoculars = new VRBinoculars({ renderer, scene, camera, teleport: this.teleport, rig: this.rig });
    this.vrControllers = new VRController({
      renderer, rig: this.rig, interaction: this.interaction, teleport: this.teleport,
      onToggleWrist: () => this.wrist.toggle(),
      onHeight: (dy) => this.adjustVRHeight(dy),
      onConfirm: () => this.confirmVRCalibration(),
      onZoom: (on, ctrl) => this.binoculars.set(on, ctrl),
      onZoomGo: () => this.binoculars.go(),
      onSmoothMove: (dx, dz) => {
        const p = this.rig.position, off = this.xrHeightOffset ?? 0;
        const res = plant.terrain.resolveMove({ x: p.x, y: p.y - off, z: p.z }, { x: p.x + dx, z: p.z + dz });
        p.set(res.x, res.y + off, res.z);
      },
    });
    ctx.handObject = (src) => (src === 'desktop' ? this.camera : this.vrControllers.hands[src]?.grip ?? null);
    this.vr = new VRSession({
      renderer,
      onStart: (session, info) => this.enterVR(info),
      onEnd: () => this.exitVR(),
      getLiveInfo: () => ({ controllers: this.vrControllers.describe() }),
    });
    this.mirror = new VRMirror({ renderer });
    simSync.install({ interaction: this.interaction });
    simSync.checksum = () => `${plant.stats().products}`;

    this.checkReachability = () => null;
    this.auditLayout = () => layoutAudit.run();
    this.rig.position.set(plant.spawn.x, 0, plant.spawn.z);
    this.desktop.lookAt(plant.spawn.lookAt.x, plant.spawn.lookAt.y, plant.spawn.lookAt.z);

    await onProgress('opt', 'Otimizando para VR (lotes de desenho e materiais)');
    await this.optimize();
    window.addEventListener('resize', () => this.onResize());
    this.registerSystemTags();
    this.ui.showMenu(true);
  }

  /**
   * Otimização final para VR (executada uma vez, com a cena completa):
   * sombra de contato no piso → fusão estática/dinâmica → bancos instanciados →
   * pré-compilação dos dois perfis de material (sem travadas ao entrar no VR).
   */
  async optimize() {
    const t0 = performance.now();
    pruneSmallShadowCasters(this.scene);
    this.floor?.bakeContactShadows(colliders);
    this.indicators = new IndicatorBank();
    // ?nobake=1 → diagnóstico de modelos (mantém as malhas com nome; mais draw calls)
    const r = new URLSearchParams(location.search).has('nobake') ? { meshes: [], items: 0, bones: 0 } : await bakeScene(this.scene, this.indicators, {size:10});
    this.baked=r;
    this.profiles = new MaterialProfiles();
    this.scene.updateMatrixWorld(true);
    productBank.update();
    if(r.meshes.length)this.uploadBakedVariants(r.meshes);
    // pré-compila os shaders dos dois perfis
    this.setProfile('lite');
    this.renderer.compile(this.scene, this.camera);
    if (!FORCE_LITE) {
      this.setProfile('standard');
      this.renderer.compile(this.scene, this.camera);
    }
    this.bakeInfo = { bakedMeshes: r.meshes.length, sourceMeshes: r.items, bones: r.bones, ms: Math.round(performance.now() - t0),geometry:r.stats };
    console.info('[OTIMIZAÇÃO]', this.bakeInfo);
  }

  /** Upload immutable profile variants at one pixel, then release their CPU arrays. */
  uploadBakedVariants(meshes){
    const R=this.renderer,target=new THREE.WebGLRenderTarget(1,1),previous=R.getRenderTarget(),override=this.scene.overrideMaterial,shadows=R.shadowMap.enabled;
    const material=new THREE.MeshBasicMaterial();
    try{
      R.shadowMap.enabled=false;this.scene.overrideMaterial=material;R.setRenderTarget(target);
      for(const mesh of meshes)mesh.frustumCulled=false;
      for(const profile of ['standard','lite']){this.profiles.apply(this.scene,profile);R.render(this.scene,this.camera);}
    }finally{
      for(const mesh of meshes)mesh.frustumCulled=true;
      this.profiles.apply(this.scene,'standard');R.setRenderTarget(previous);this.scene.overrideMaterial=override;R.shadowMap.enabled=shadows;
      target.dispose();material.dispose();
    }
  }

  /** 'standard' (PBR + sombras, desktop) | 'lite' (Lambert, sem sombra em tempo real — VR). */
  setProfile(p) {
    const lite = p === 'lite';
    this.profiles.apply(this.scene, p);
    this.scene.updateMatrixWorld(true);this.baked?.updateBounds?.();
    this.lighting.setProfile(p);
    const shadows = !lite && industrialConfig.rendering.shadows && this.shadowsWanted !== false;
    this.renderer.shadowMap.enabled = shadows;
    this.lighting.setShadows(shadows);
    this.profile = p;
    if (this.debug) this.debug.profile = lite ? 'LITE (VR)' : 'STANDARD';
  }

  async openStudio(robotId) {
    if (!this.studio) {
      const { PlantStudio } = await (this._studioModule ??= import('../ui/PlantStudio.js'));
      this.studio ??= new PlantStudio({
        scene: this.scene, camera: this.camera, renderer: this.renderer, rig: this.rig,
        desktop: this.desktop, ui: this.ui, cells: this.cells, blueprint: ctx.blueprint,
        setTools: (ids, toolId) => simSync.setTool(ids, toolId),
      });
    }
    this.studio.open(robotId);
  }

  /** Verificação dos critérios estruturais (8 posições por carrossel, ids únicos, 1–8 células). */
  validate() {
    if (this.tlm) return;
    const C = industrialConfig.carousels;
    const counts = this.cells.map((c) => c.carousel.palletPositions.length);
    const total = counts.reduce((a, b) => a + b, 0);
    const ids = this.cells.flatMap((c) => c.carousel.palletPositions.map((p) => p.id));
    const ok = this.cells.length === plantCells && counts.every((n) => n === C.palletPositionsPerCarousel) && total === plantCells * C.palletPositionsPerCarousel && new Set(ids).size === total;
    const msg = `[VALIDAÇÃO] carrosséis=${this.cells.length} posições=${counts.join('+')}=${total} robôs=${this.cells.length} ids=${ids.join(',')}`;
    if (!ok) throw new Error(`Layout inválido: ${msg}`);
    console.info(msg);
    this.validation = { carousels: this.cells.length, positions: counts, total, ids };
  }

  registerSystemTags() {
    tags.register('SYSTEM.state', { get: () => ctx.state.state });
    tags.register('SYSTEM.alarms', { get: () => ctx.state.alarms });
    tags.register('SYSTEM.cmd', {
      get: () => null,
      set: (v) => ({ START: () => ctx.state.start('TAG'), STOP: () => ctx.state.stop('TAG'), RESET: () => ctx.state.reset('TAG'), ESTOP: () => ctx.state.emergencyStop('TAG'), MANUAL: () => ctx.state.setManual(true, 'TAG'), AUTO: () => ctx.state.setManual(false, 'TAG') })[v]?.(),
    });
  }

  setShadows(on) {
    this.shadowsWanted = on;
    if (this.profile === 'lite') return; // perfil leve nunca usa sombra em tempo real
    this.renderer.shadowMap.enabled = on;
    this.lighting.setShadows(on);
    this.scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
  }

  /** Modo voar do Prima (tecla F ou chave no menu). */
  setFly(on) {
    const v = this.desktop.setFly(on);
    this.ui.setOption('fly', v);
    this.ui.toast?.(v ? 'Modo voar: WASD · Espaço sobe · C desce · Shift rápido · F sai' : 'Modo caminhar');
  }

  onKey(e) {
    if (this.tlm && e.code === 'KeyF' && !e.repeat && !MOBILE && !HEADSET) this.setFly(!this.desktop.fly);
    if (this.tlm && this.desktop?.fly && (e.code === 'KeyC' || e.code === 'KeyQ')) return;   // voando, C/Q descem
    if (e.code === 'F3') {
      e.preventDefault();
      this.debug.toggle();
      this.ui.setOption('debug', this.debug.visible);
    }
    if (e.code === 'KeyH') this.ui.setOption('scale', this.scaleRef.toggle());
    if (e.code === 'KeyT') this.toggleTopView(true);
    if (e.code === 'KeyC' && this.debugViews.top) this.debugViews.toggleDims();
    if (e.code === 'KeyP') this.debugViews.togglePlan();
    if(e.code==='KeyK'&&!e.repeat)this.colliderDebug.toggle();
    if (e.code === 'KeyM') this.debugViews.toggleMarkers();
    if (e.code === 'KeyQ') this.balloons.toggle();   // balões das células (caixas/min e paletes)
    const n = Number(e.key);
    const tp = this.tlm?.teleportPoints ?? layout.teleportPoints;
    if (n >= 1 && n <= tp.length) this.goTo(tp[n - 1].id);
  }

  /** Vista superior: solta o mouse (sem abrir o menu) para o botão "Mostrar cotas" ser clicável. */
  toggleTopView(fromKey = false) {
    const on = this.debugViews.toggleTop();
    if (on && this.desktop.controls.isLocked) {
      this.desktop.dragMode = true;
      this.topReleased = true;
      document.exitPointerLock?.();
    } else if (!on && this.topReleased) {
      // saindo da vista superior: volta o controle da câmera (mouse preso de novo, sem cursor na tela)
      this.topReleased = false;
      this.desktop.dragMode = false;
      if (fromKey) this.desktop.lock();
    }
  }

  /** Atribui a garra `toolId` ('none' = sem garra) aos robôs `ids` (troca na hora ou após depositar). */
  setTools(ids, toolId) {
    const map = {};
    // garra de cortina muda o layout da célula (mesa/mosaico deslocados): a planta é recriada
    const relayout = this.cells.some((c) => ids.includes(c.def.robot.id) && (c.robot.pendingTool ?? c.robot.toolId) !== toolId && (LAYOUT_TOOLS.has(toolId) || LAYOUT_TOOLS.has(c.robot.toolId)));
    if (relayout && !simSync.follow) {
      for (const c of this.cells) if (ids.includes(c.def.robot.id)) map[c.id] = toolId;
      saveTools(map);
      location.reload();
      return;
    }
    for (const c of this.cells) {
      if (!ids.includes(c.def.robot.id)) continue;
      c.robot.setTool(toolId);
      map[c.id] = toolId;
    }
    if (!simSync.follow) saveTools(map);
  }

  /** Teleporte por ID (desktop/menu). */
  goTo(id) {
    const t = (this.tlm?.teleportPoints ?? layout.teleportPoints).find((p) => p.id === id);
    if (!t) return;
    if (this.desktop?.fly) this.setFly(false);   // ir para um ponto volta a caminhar
    this.teleport.teleportTo(t.x, t.z, t.lookAt, t.y ?? 0);
  }

  /** Mantém as caixas do menu ESC em sincronia com as ferramentas de calibração. */
  syncDebugOptions() {
    if (!this.ui || !this.debugViews) return;
    this.ui.setOption('top', this.debugViews.top);
    this.ui.setOption('plan', this.debugViews.plan.visible);
    this.ui.setOption('markers', this.debugViews.markers.visible);
    document.body.classList.toggle('top-view', this.debugViews.top);
  }

  /** Orienta o usuário para `lookAt` ao chegar em (x,z). */
  faceTowards(x, z, lookAt) {
    if (this.inVR) {
      this.camera.getWorldDirection(_head);
      const cur = Math.atan2(-_head.x, -_head.z);
      const want = Math.atan2(-(lookAt.x - x), -(lookAt.z - z));
      this.teleport.snapTurn(want - cur);
    } else {
      // move primeiro e depois mira
      this.camera.getWorldPosition(_head);
      const dx = x - _head.x, dz = z - _head.z;
      this.rig.position.x += dx;
      this.rig.position.z += dz;
      this.desktop.lookAt(lookAt.x, 1.0, lookAt.z);
      this.rig.position.x -= dx;
      this.rig.position.z -= dz;
    }
  }

  enterVR(info = {}) {
    this.inVR = true;
    this.setProfile('lite');
    this.desktop.setEnabled(false);
    this.ui.setVisible(false);
    this.interaction.deactivate('desktop');
    this.interaction.setPrimary('right');
    // a câmera passa a ser controlada pelo headset
    this.camera.position.set(0, 0, 0);
    this.camera.rotation.set(0, 0, 0);
    // 'local-floor': y = 0 no piso real. 'local' (sem piso): origem na cabeça → compensa a altura dos olhos
    this.xrHeightOffset = info.referenceSpace === 'local' ? industrialConfig.player.eyeHeight : 0;
    this.rig.position.y += this.xrHeightOffset;
    this.teleport.heightOffset = this.xrHeightOffset;
    this._vrCal = { t: 0, samples: [], done: false };   // calibra a altura pela cabeça real (piso do óculos mal definido → usuário "anão"/gigante)
    this.wrist.attachTo(this.vrControllers.leftGrip);
    this.mirror.sessionStatus(true);
    this.startVRCalibration();   // 1ª tela: ajuste da altura (analógico) → OK → entra no programa
  }

  /** Aviso pequeno no campo de visão do VR (some sozinho em ~4 s). */
  showVRNotice(text, px = 46) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 112;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(16,43,39,0.88)'; g.beginPath(); g.roundRect(4, 4, 504, 104, 26); g.fill();
    g.fillStyle = '#3ddc84'; g.beginPath(); g.arc(58, 56, 16, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffffff'; g.font = `600 ${px}px Archivo, Arial, sans-serif`; g.textBaseline = 'middle'; g.fillText(text, 92, 58);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.075), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    m.renderOrder = 999; m.userData.noBake = true; m.position.set(0, -0.16, -0.75);
    this.camera.add(m);
    setTimeout(() => { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); tex.dispose(); }, 4500);
  }


  /**
   * Calibração automática da altura no VR. Alguns óculos (ex.: Quest sem o piso/limite definido) informam 'local-floor'
   * mas com o piso errado: a cabeça fica a ~0,3 m do chão (usuário "anão") ou muito alta (gigante). Mede a altura REAL da
   * cabeça sobre o piso do app por ~1,5 s (mediana) e, se estiver fora do plausível, corrige a altura do rig.
   * Sentado (≈1,1 m) e em pé (≈1,6 m) passam sem alteração.
   */
  calibrateVRHeight(dt) {
    const c = this._vrCal;
    if (!c || c.done) return;
    c.t += dt;
    if (c.t < 0.8) return;                                    // espera as primeiras poses do headset
    const y = this.camera.position.y;
    if (Number.isFinite(y) && y !== 0) c.samples.push(y);
    if (c.t < 2.4 && c.samples.length < 90) return;
    c.done = true;
    if (!c.samples.length) return;                            // sem pose (headset fora da cabeça): não mexe
    const s = [...c.samples].sort((a, b) => a - b), med = s[s.length >> 1];
    const eff = med + (this.xrHeightOffset ?? 0);             // altura dos olhos sobre o piso do app
    let delta = 0;
    if (eff < 0.75) delta = 1.55 - eff;                       // "anão"
    else if (eff > 2.4) delta = 1.65 - eff;                   // "gigante"
    delta = Math.max(-1.2, Math.min(1.6, delta));
    if (delta) {
      this.rig.position.y += delta;
      this.xrHeightOffset = (this.xrHeightOffset ?? 0) + delta;
      this.teleport.heightOffset = this.xrHeightOffset;
    }
    const info = { headLocalMedian: +med.toFixed(2), eyesAboveFloor: +eff.toFixed(2), correction: +delta.toFixed(2), samples: s.length };
    this.vrCalibration = info;
    console.info('[VR] calibração de altura', info);

  }

  // ───────── tela de calibração da altura (toda vez que entra em VR) ─────────
  startVRCalibration() {
    this.vrControllers.locked = true;
    const c = document.createElement('canvas'); c.width = 768; c.height = 432;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.349), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }));
    mesh.renderOrder = 1000; mesh.userData.noBake = true; mesh.position.set(0, 0, -0.95);
    this.camera.add(mesh);
    this._calPanel = { c, tex, mesh, acc: 1 };
    this.drawVRCalibration();
  }

  drawVRCalibration() {
    const p = this._calPanel; if (!p) return;
    const g = p.c.getContext('2d'), eyes = this.camera.position.y + (this.xrHeightOffset ?? 0);
    g.clearRect(0, 0, 768, 432);
    g.fillStyle = 'rgba(16,43,39,0.94)'; g.beginPath(); g.roundRect(6, 6, 756, 420, 34); g.fill();
    g.strokeStyle = '#3ddc84'; g.lineWidth = 5; g.beginPath(); g.roundRect(6, 6, 756, 420, 34); g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#3ddc84'; g.font = '700 46px Archivo, Arial, sans-serif'; g.fillText('AJUSTE DA ALTURA', 384, 62);
    g.fillStyle = '#ffffff'; g.font = '600 34px Archivo, Arial, sans-serif';
    g.fillText('Analógico  ↑ sobe   ↓ desce', 384, 135);
    g.font = '700 96px Archivo, Arial, sans-serif'; g.fillStyle = '#ffffff'; g.fillText(`${eyes.toFixed(2)} m`, 384, 232);
    g.font = '500 30px Archivo, Arial, sans-serif'; g.fillStyle = '#b6e8cf'; g.fillText('altura dos olhos (em pé: ≈ 1,60 m)', 384, 292);
    g.fillStyle = '#3ddc84'; g.beginPath(); g.roundRect(184, 330, 400, 70, 35); g.fill();
    g.fillStyle = '#0d2a24'; g.font = '700 38px Archivo, Arial, sans-serif'; g.fillText('GATILHO ou A  =  OK', 384, 366);
    p.tex.needsUpdate = true;
  }

  confirmVRCalibration() {
    const p = this._calPanel; if (!p) return;
    p.mesh.removeFromParent(); p.mesh.geometry.dispose(); p.mesh.material.dispose(); p.tex.dispose();
    this._calPanel = null;
    this.vrControllers.locked = false;
    if (this._vrCal) this._vrCal.done = true;
    this.vrCalibration = { ...(this.vrCalibration ?? {}), confirmedEyes: +(this.camera.position.y + (this.xrHeightOffset ?? 0)).toFixed(2) };
    console.info('[VR] altura confirmada pelo usuário', this.vrCalibration);
  }

  /** Ajuste MANUAL da altura no VR (analógico direito ↑/↓): reserva se o piso do óculos estiver errado. */
  adjustVRHeight(dy) {
    if (!this.inVR) return;
    const cur = this.xrHeightOffset ?? 0, next = Math.max(-1.5, Math.min(2.5, cur + dy)), d = next - cur;
    if (!d) return;
    this.rig.position.y += d;
    this.xrHeightOffset = next;
    this.teleport.heightOffset = next;
    if (this._vrCal) this._vrCal.done = true;                 // o usuário assumiu: a calibração automática não briga
  }

  exitVR() {
    this.inVR = false;
    if (this._calPanel) { this.confirmVRCalibration(); }   // fechou o VR com a tela aberta: limpa e destrava
    this.vrControllers.locked = false;
    this.mirror.sessionStatus(false);
    this.rig.position.y = Math.max(0, this.rig.position.y - (this.xrHeightOffset ?? 0));
    this.xrHeightOffset = 0;
    this.teleport.heightOffset = 0;
    this.setProfile(FORCE_LITE ? 'lite' : 'standard');
    this.vrControllers.reset();
    this.wrist.attachTo(null);   // botões do pulso (planta) só respondem no VR
    this.rig.rotation.set(0, 0, 0);
    this.camera.position.set(0, industrialConfig.player.eyeHeight, 0);
    this.camera.rotation.set(0, 0, 0);
    this.desktop.setEnabled(true);
    this.ui.setVisible(true);
    this.ui.showMenu(true);
    this.interaction.setPrimary('desktop');
    this.onResize();
  }

  /**
   * Medição de custo de renderização em pontos de vista fixos (console: teknike.bench()).
   * `calls` inclui a passada de sombra (se ativa). No VR, multiplique por 2 (um passe por olho).
   */
  bench() {
    const R = this.renderer;
    const views = [['spawn', 1.2, 8.2, -6, 1, -1.2], ['aisle', 0, 4, 0, 1, -6], ['c01', -8, 5.6, -8, 0.3, -1], ['robot', -0.5, 0.6, -4.2, 1, -1], ['back', -3, -9, -6, 1, -3]];
    const pos = this.rig.position.clone(), rot = this.camera.rotation.clone();
    const out = { profile: this.profile };
    for (const [n, x, z, lx, ly, lz] of views) {
      this.rig.position.set(x, 0, z);
      this.desktop.lookAt(lx, ly, lz);
      this.scene.updateMatrixWorld();
      R.shadowMap.needsUpdate = true;
      this.baked?.updateBounds?.();
      R.render(this.scene, this.camera);
      out[n] = { calls: R.info.render.calls, tri: R.info.render.triangles };
    }
    let meshes = 0, objects = 0;
    const mats = new Set();
    this.scene.traverse((o) => {
      objects++;
      if ((o.isMesh || o.isLine || o.isSprite) && o.visible && o.material.visible !== false) {
        meshes++;
        mats.add(o.material.uuid);
      }
    });
    Object.assign(out, { meshes, materials: mats.size, programs: R.info.programs.length, objects, textures: R.info.memory.textures, geometries: R.info.memory.geometries, bake: this.bakeInfo });
    this.rig.position.copy(pos);
    this.camera.rotation.copy(rot);
    return out;
  }

  onResize() {
    if (this.renderer.xr.isPresenting) return;
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  start() {
    this.lastT=performance.now();
    // simulação em PASSO FIXO (determinística → igual em todos os aparelhos); a partida automática
    // acontece num passo definido, não por relógio
    this.startSteps = Math.round(industrialConfig.demo.startDelay / SIM_DT);
    this.simTime = 0;
    this.simAcc = 0;
    if (simSync.follow) this.ui.showMenu(false);
    this.renderer.setAnimationLoop(() => {
      const now = performance.now();
      this.adaptiveResolution?.update(now-this.lastT,this.inVR||this.profile!=='lite');
      const dt = Math.min((now - this.lastT) / 1000, 0.05);
      // vigia de desempenho: no perfil completo, abaixo de ~35 qps por 4 s seguidos → perfil leve (uma vez só)
      if (this.profile !== 'lite' && QUALITY !== 'standard' && !this.inVR && !document.hidden && this.time > 8) {
        const w = this.fpsWatch ??= { t: 0, slow: 0 };
        w.t += now - this.lastT; if (now - this.lastT > 28) w.slow += now - this.lastT;
        if (w.t > 4000) { if (w.slow / w.t > 0.6) { this.setProfile('lite'); console.info('[desempenho] perfil leve ativado'); } w.t = 0; w.slow = 0; }
      }
      this.lastT = now;
      this.time += dt;
      if (simSync.follow) {
        this.mirror.syncProgress(simSync.steps, this.mirror.playStep ?? simSync.steps);
      } else {
        this.simAcc += dt * ctx.timeScale;
        let n = 0;
        for (; this.simAcc >= SIM_DT && n < 16; n++) {
          this.simStep();
          this.simAcc -= SIM_DT;
        }
        if (n === 16) this.simAcc = 0;
      }
      this.update(dt);
      // uma única atualização de matrizes por quadro; depois os bancos instanciados copiam as matrizes
      this.scene.updateMatrixWorld();
      this.baked?.updateBounds?.();
      productBank.update();
      this.tlm?.afterFrame();   // caixas do layout do TLM: matrizes já atualizadas neste quadro
      this.indicators.update();
      const view = this.inVR ? this.camera : this.mirror.active ? this.mirror.camera : this.debugViews.camera(this.camera);
      // CCTV reuses the main shadow map. Wait for the first main pass to allocate it.
      const shadowsReady = !this.renderer.shadowMap.enabled || !!this.lighting.key.shadow.map;
      if (shadowsReady && !this.binoculars.active) this.controlRoom.renderCameras(view, dt, this.inVR, this.inVR || MOBILE);
      if (this.inVR) this.binoculars.render();               // binóculo (só enquanto o botão é segurado)
      this.renderer.render(this.scene, view);
      this.debug.update(dt);
    });
  }

  /**
   * Dados da seção EQUIPAMENTOS do menu (somente leitura): robôs, garra e células, lidos da configuração
   * e do estado atual da simulação. Novos equipamentos entram aqui, sem mudar o menu.
   */
  equipmentData() {
    const num = (v, d = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
    const PHASE = { IDLE: 'Aguardando camada', PICKING: 'Pegando camada', MOVING: 'Em deslocamento', PLACING: 'Depositando camada', FAULT: 'Parado por falha', MANUAL: 'Manual' };
    // ferramentas do registro (Tools.js) e a garra montada AGORA em cada robô
    const tools = TOOLS.map((t) => ({ id: t.id, name: t.name, kind: t.kind, specs: t.specs(), usedBy: this.cells.filter((c) => c.robot.toolId === t.id).map((c) => c.def.robot.id) }));
    const cap = (s) => s.charAt(0) + s.slice(1).toLocaleLowerCase('pt-BR');
    return {
      source: this.tlm ? `${this.tlm.project.name} · Estado atual da simulação.` : 'Vibra Foods — Sete Lagoas · Estado atual da simulação.',
      robots: this.cells.map((c) => ({
        id: c.def.robot.id,
        name: cap(c.def.robot.name),
        cellName: cap(c.def.name),
        model: 'KUKA · modelo oficial do projeto',
        axes: 'A1, A2, A3, A5 e A6 (punho sempre vertical)',
        toolId: c.robot.toolId,                  // ferramenta montada (por referência: Tools.js)
        pendingTool: c.robot.pendingTool,
        teleport: `TP-C${c.id.slice(-2)}`,
        live: {
          status: PHASE[c.robot.phase] ?? '—',
          layers: String(c.robot.layers ?? 0),
          lastCycle: c.robot.lastCycleTime ? `${num(c.robot.lastCycleTime, 1)} s` : '—',
        },
      })),
      tools,
      cells: this.cells.map((c) => ({
        id: c.id,
        name: cap(c.def.name),
        robotId: c.def.robot.id,
        toolId: c.robot.toolId,
        carousel: 'Carrossel de 8 posições',
        products: c.products.map((p) => ({
          label: `${p.code} — padrão ${p.pattern}, ${p.layers} camadas`,
          // a garra cobre a camada inteira? (contorno da camada × área de pega)
          compatible: !!toolById(c.robot.toolId) && p.palletPattern.half.x * 2 <= toolById(c.robot.toolId).sizeX + 1e-3 && p.palletPattern.half.z * 2 <= toolById(c.robot.toolId).sizeZ + 1e-3,
        })),
      })),
    };
  }

  /** UM passo fixo da simulação da fábrica (linha, células, paletes, estados). */
  simStep() {
    if (simSync.follow) return;
    if (simSync.follow) simSync.applyDue();
    simSync.inStep = true;
    try {
      if (!this.simStarted && industrialConfig.demo.autoStart && simSync.steps >= this.startSteps) {
        this.simStarted = true;
        this.cells.forEach((c) => c.start());
        ctx.state.start('DEMO');
      }
      const h = SIM_DT;
      this.simTime += h;
      ctx.state.update(h);
      if (this.tlm) {
        if (ctx.state.autoMotionAllowed) this.tlm.update(h);
      } else {
      this.sorter.update(h, ctx.state.autoMotionAllowed, this.simTime);
      const boxes = this._transportBoxes ??= [];
      boxes.length = 0;
      for (const line of this.sorter.lines) for (const box of line.boxes) boxes.push(box);
      this.building.update(h, this.simTime, boxes);
      for(const station of this.manualStations) station.update(h,ctx.state.autoMotionAllowed);
      for (const l of this.palletLines) l.update(h);
      for (const c of this.cells) c.update(h, this.simTime);
      }
      // giro global de roletes e correias (material compartilhado = 1 draw call)
      if (ctx.state.autoMotionAllowed) {
        const v = industrialConfig.conveyor.speed * h;
        const roller = materials.rollerMaterial().map;
        roller.offset.x += v / (Math.PI * industrialConfig.conveyor.rollerDiameter);   // u cresce de cima para trás: + = topo do rolete anda no sentido do transporte
        materials.beltMaterial().map.offset.y -= v;
      }
    } finally {
      simSync.inStep = false;
    }
    simSync.steps += 1;
    simSync.afterStep();
  }

  update(dt) {
    if (simSync.follow) {
      this.mirror.update(dt);
      this.wrist.update(dt);
      this.controlRoom.data.update();
      this.controlRoom.drawLabels();
      this.balloons.update(dt);
      return;
    }
    this.debugViews.update(dt);
    this.colliderDebug?.update();

    if (this.inVR) {
      this.calibrateVRHeight(dt);
      if (this._calPanel && ((this._calPanel.acc += dt) > 0.1)) { this._calPanel.acc = 0; this.drawVRCalibration(); }
      this.vrControllers.update(dt);
      if (!this.wrist.mesh.parent) this.wrist.attachTo(this.vrControllers.leftGrip);
      this.wrist.update(dt);
    } else {
      if (this.studio?.active) this.studio.update(dt);
      else this.desktop.update(dt);
      this.mobile?.update();
      const h = this.interaction.getHit('desktop');
      if (h?.hit && this.desktop.isLocked) {
        const can = h.hit.onInteractFn && h.distance <= h.hit.interactRange;
        this.ui.setHint(can ? `${h.hit.name} — [E] ${h.hit.hint ?? 'interagir'}` : h.hit.name);
      } else {
        this.ui.setHint(null);
      }
    }
    this.interaction.update(dt);
    this.teleport.update(dt);
    this.infoPanel.update(dt, this.camera);
    this.balloons.update(dt);
    this.controlRoom.track(this.camera);
    this.controlRoom.lite = this.inVR || MOBILE;
    this.controlRoom.update(dt, this.inVR);
    this.mirror.update(dt);
  }
}
