import * as THREE from 'three'
import { buildEquipment } from '../renderer/equipment3d'
import { loadProjectModels } from '../renderer/model3d'
import { buildFactory } from '../renderer/building'
import { walkPlans, buildMezzanines } from '../industrial/mezzanine'
import { loadPavilionLogo } from '../industrial/miudos/Pavilion.js'
import { buildFlowGraph } from '../sim/flowGraph'
import { inferLinks } from '../renderer/connect'
import { LayoutTransport } from '../industrial/transport'
import { warmStart } from '../industrial/warmStart'
import { parseScenario } from './scenario'
import { batchEquipment } from './batch'
import { navigation, WalkSpace } from './navigation'
import { equipmentFootprints } from './walkObstacles'
import { setupVR } from './vr'
import { initProductBank, loadIndustrialAssets, updateProducts } from '../industrial/assets'
import { PalletizingSimulation } from '../industrial/simulation'

async function start() {
  const response = await fetch(new URL('./scenario.json', location.href), { cache: 'no-cache' })
  if (!response.ok) throw new Error('scenario.json ausente. Exporte a fábrica novamente.')
  const scenario = parseScenario(await response.json()), building = scenario.building
  const project = inferLinks(scenario.project) // pontas encostadas sem ímã também conduzem, como no editor
  await loadIndustrialAssets()
  await loadProjectModels(project) // modelos 3D importados (STEP, OBJ…) já convertidos para GLB dentro do projeto
  document.querySelector('#title')!.textContent = project.name
  document.title = `${project.name} · Fábrica Virtual`
  const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector<HTMLCanvasElement>('#scene')!, antialias: true, powerPreference: 'high-performance' })
  renderer.debug.checkShaderErrors = false // não trava a abertura esperando o log de cada shader
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.shadowMap.enabled = false
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.2
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0xeef1f0)
  initProductBank(scene)
  scene.add(new THREE.HemisphereLight(0xf5fbff, 0x929b91, 2.8))
  const sun = new THREE.DirectionalLight(0xfff7eb, 2); sun.position.set(15, 30, 10); scene.add(sun)
  const rig = new THREE.Group(), camera = new THREE.PerspectiveCamera(70, 1, 0.08, 1500)
  camera.position.y = 1.65; rig.add(camera); scene.add(rig)
  const graph = buildFlowGraph(project), original = new THREE.Group()
  const bounds = new THREE.Box3()
  // A hidden parent hides every descendant, including elevators (not in graph).
  const hidden = new Set<string>(), queue = [{ id: project.rootId, hidden: false }]
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i], obj = project.groups[item.id] ?? project.equipment[item.id], off = item.hidden || obj.hidden
    if (off) hidden.add(item.id)
    if ('children' in obj) for (const id of obj.children) queue.push({ id, hidden: off })
  }
  const objects = new Map<string, THREE.Object3D>(), built = new Map<string, THREE.Object3D>()
  for (const e of Object.values(project.equipment)) {
    if (hidden.has(e.id)) continue
    const group = buildEquipment(e, true, project); group.position.fromArray(e.position); group.rotation.y = e.yaw; group.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(group); bounds.union(box)
    built.set(e.id, group)
    // animados na simulação ficam fora do lote estático (células, sorters do kit, empilhadeiras)
    if (['carousel','mosaic','robopac','vehicle'].includes(e.type) || e.attributes?.SORTER) { scene.add(group); objects.set(e.id, group) }
    // rota das empilhadeiras (fita amarela/laranja) é ferramenta do editor: não aparece andando pela fábrica
    else original.add(group)
  }
  if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 3, 5))
  // colisão pela forma real (antes do lote fundir os objetos): o vão livre sob esteiras altas fica andável
  const footprints = equipmentFootprints(Object.values(project.equipment).filter(e => !hidden.has(e.id)), id => built.get(id))
  scene.add(batchEquipment(original))
  const mezz = buildMezzanines(Object.values(project.equipment).filter(e => !hidden.has(e.id))) // mezanino sob as linhas elevadas
  if (mezz) scene.add(mezz)
  if (building) await loadPavilionLogo()
  if (building) scene.add(buildFactory({ minX: bounds.min.x, maxX: bounds.max.x, minZ: bounds.min.z, maxZ: bounds.max.z, topY: bounds.max.y }))
  else {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(bounds.max.x - bounds.min.x + 12, bounds.max.z - bounds.min.z + 12), new THREE.MeshStandardMaterial({ color: 0xd6dcd7, roughness: 0.95 }))
    floor.rotation.x = -Math.PI / 2; floor.position.set((bounds.min.x + bounds.max.x) / 2, -0.01, (bounds.min.z + bounds.max.z) / 2); scene.add(floor)
  }
  const walkBounds = bounds.clone().expandByScalar(5.5), space = new WalkSpace(walkBounds, [], footprints, walkPlans(Object.values(project.equipment).filter(e => !hidden.has(e.id))))
  rig.position.set(bounds.min.x - 3, 0, bounds.min.z - 3)
  camera.lookAt(bounds.getCenter(new THREE.Vector3()).setY(1.65))
  const walk = navigation(camera, rig, renderer.domElement, space), vr = setupVR(renderer, rig, scene, space)
  const palletSim = new PalletizingSimulation(project, objects, graph, scene)
  const sim = new LayoutTransport(project, graph, scene, palletSim, objects)
  warmStart(scene, sim, palletSim) // abre com a linha em andamento: paletes carregados e esteiras cheias
  // paletização manual (igual ao FabricaVirtual): [E] pega/coloca no desktop; no VR, grip pega e soltar coloca
  let manualMsg = '', manualMsgUntil = 0
  const say = (t: string | null) => { if (t) { manualMsg = t; manualMsgUntil = performance.now() + 2500 } }
  document.addEventListener('keydown', ev => { if (ev.code === 'KeyE' && !ev.repeat) say(sim.manual.interact(camera)) })
  for (const i of [0, 1]) {
    const c = renderer.xr.getController(i), src = i ? 'right' : 'left'
    c.addEventListener('squeezestart', () => say(sim.manual.pick(c, src)))
    c.addEventListener('squeezeend', () => say(sim.manual.drop(src)))
  }
  const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.25, 0.3).translate(0, 0.125, 0), new THREE.MeshStandardMaterial({ color: 0xb98a52, roughness: 0.85 }), 1000)
  const hanging = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.17, 0.8, 4, 10).translate(0, -1.53, 0), new THREE.MeshStandardMaterial({ color: 0xe3a594, roughness: 0.6 }), 1000)
  boxes.count = hanging.count = 0; boxes.frustumCulled = hanging.frustumCulled = false
  boxes.instanceMatrix.setUsage(THREE.DynamicDrawUsage); hanging.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  scene.add(boxes, hanging)
  const pose = new THREE.Object3D(), status = document.querySelector('#status')!
  const instructions = matchMedia('(pointer:coarse)').matches ? 'Joystick: caminhar · Arraste a cena: olhar' : 'WASD: caminhar · Mouse: olhar · Esc: liberar'
  const warning = graph.warnings.length ? ` · ${graph.warnings.length} avisos de fluxo` : ''
  let previous = 0, lastStatus = -1
  const resize = () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight) }
  window.addEventListener('resize', resize); resize()
  renderer.setAnimationLoop(time => {
    const dt = previous ? Math.min((time - previous) / 1000, 0.05) : 0; previous = time
    if (!renderer.xr.isPresenting) walk(dt)
    vr(); sim.step(dt); palletSim.step(dt); updateProducts(scene)
    let nb = 0, nh = 0
    for (const p of sim.products()) {
      pose.position.fromArray(p.position); pose.rotation.set(0, p.heading, 0); pose.updateMatrix()
      if (p.kind === 'hanging') hanging.setMatrixAt(nh++, pose.matrix)
      else boxes.setMatrixAt(nb++, pose.matrix)
    }
    boxes.count = nb; hanging.count = nh; boxes.instanceMatrix.needsUpdate = hanging.instanceMatrix.needsUpdate = true
    renderer.render(scene, camera)
    if (time - lastStatus >= (sim.manual.stations.length ? 250 : 1000)) {
      const pallets = palletSim.stats()
      const manual = sim.manual.stations.length ? (performance.now() < manualMsgUntil ? manualMsg : sim.manual.hint(camera) ?? '') : ''
      const m = sim.manual.stats(), manualStats = sim.manual.stations.length ? ` · paletização manual: ${m.placed} caixas, ${m.palletsClosed} paletes fechados` : ''
      status.textContent = `${manual ? manual + ' · ' : ''}${instructions} · ${sim.stats().active} produtos · ${pallets.layers} camadas · ${pallets.wrapped} paletes envolvidos${manualStats} · ${renderer.info.render.calls} draws${warning}${[...palletSim.warnings, ...sim.warnings].length ? ' · ' + [...palletSim.warnings, ...sim.warnings].join(' ') : ''}`
      lastStatus = time
    }
  })
  if ('serviceWorker' in navigator && isSecureContext) {
    void navigator.serviceWorker.register('./sw.js').then(async registration => {
      // Installation precaches every asset and scenario before declaring offline-ready.
      await navigator.serviceWorker.ready
      const worker = registration.installing
      if (worker) worker.addEventListener('statechange', () => {
        if (worker.state === 'redundant') console.warn('Pacote offline incompleto; reabra conectado.')
      })
      document.documentElement.dataset.offline = 'ready'
    }).catch(error => console.warn('Modo offline indisponível', error))
  }
}

void start().catch(error => {
  document.querySelector('#status')!.textContent = location.protocol === 'file:'
    ? 'Abra este pacote por um servidor HTTP local (veja LEIA-ME.txt), não diretamente como arquivo.'
    : `Não foi possível abrir: ${(error as Error).message}`
  console.error(error)
})
