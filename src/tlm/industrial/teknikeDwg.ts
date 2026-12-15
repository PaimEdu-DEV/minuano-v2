// Visual das peças vindas de um DWG Teknike, igual ao Miudos3D: kit oficial de esteiras com as cores por bloco,
// sorters (rodas pop-up 90°, rodinhas 30°), merges, mesas de paletização, suportes de teto e máquinas de terceiros.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { Equipment } from '../shared/model'
import { portWidth, tunnelPorts, type TunnelPort } from '../shared/tunnel'
import { createWheelDivert } from './kit/LineEquipment.js'
import { createBiWheelSorter } from './miudos/BiWheelSorter.js'
import { createArbSurface } from './miudos/ArbSurface.js'
import { createMetalDetector } from './miudos/MetalDetector.js'
import { createLabeler } from './miudos/Labeler.js'
import { createStrapper } from './miudos/Strapper.js'
import { createFreezingTunnel } from './miudos/FreezingTunnel.js'
import { PalletMagazine } from './vendor/index.js'
import { buildElectricalPanel } from './vendor/machines/ElectricalPanel.js'
import teknikeLogoUrl from './models/teknike-logo-atualizada.png'
import { buildMezzanineEquipment } from './mezzanine'

let panelLogo: THREE.Material | null | undefined
/** Logo Teknike da placa do quadro (só no navegador; nos testes fica a placa branca). */
function logoMaterial(): THREE.Material | null {
  if (panelLogo !== undefined) return panelLogo
  if (typeof document === 'undefined') return (panelLogo = null)
  const map = new THREE.TextureLoader().load(teknikeLogoUrl)
  map.colorSpace = THREE.SRGBColorSpace
  panelLogo = new THREE.MeshBasicMaterial({ map, transparent: true })
  panelLogo.userData.shared = true
  return panelLogo
}

/** Opções do kit por tipo de bloco (MiudosNetwork.specs). */
export function dwgKitOptions(e: Equipment): Record<string, unknown> {
  const tipo = (e.attributes?.TKF5_TIPO ?? '').toUpperCase(), teto = e.attributes?.MOUNT === 'TETO'
  const top = e.params.height + Math.max(0, e.params.rise ?? 0)
  // DWG: MESA = motor à esquerda real; o "left" do kit é o lado direito real (Miudos)
  const motorSide = e.attributes?.LADO_MOTOR === 'E' ? 'right' : 'left'
  // esteiras sempre sem pés; as de teto acima de 5,2 m ficam penduradas em tirantes (dwgAccessories)
  const base = { legs: false, motorSide }
  // plugin Teknike Layout: acabamento da Linha3D-Batatas (lona preta e roletes zincados em perfil cinza);
  // os DWGs do Miudos (TKF5) mantêm as cores por bloco abaixo
  if (e.attributes?.TKL_TIPO) {
    const frame = { paint: 0x8a9097 }
    if (tipo === 'LIS' || tipo === 'EMB') return { ...base, type: 'belt', colors: { ...frame, belt: 0x1d1f22, beltBack: 0x141516 } }
    if (tipo === 'ROL') return { ...base, type: 'roller', rollerPitch: 0.075, colors: { ...frame, roller: null, rollerFrame: 0x8a9097 } }
  }
  switch (tipo) {
    case 'LIS': return { ...base, type: 'modular', colors: { modular: 0x2f6db3 } }
    case 'ROL': return { ...base, type: 'modular', colors: { modular: 0x3b4148 } }
    case 'EMB': return { ...base, type: 'modular', colors: { modular: 0x8f989f } }
    case 'ARB45': case 'ARB30': return { ...base, type: 'modular', colors: { modular: 0x4c5359 }, guides: true }
    case 'SORTER90': case 'SORTER30': return { ...base, type: 'roller', rollerPitch: 0.1, sensors: [], colors: { roller: null, rollerFrame: 0x393e44 } }
    case 'ARBM': return { ...base, type: 'belt', motorSide: 'right', sensors: [] }
    case 'MESA_PAL': return { ...base, type: 'roller', rollerPitch: 0.075, motor: false, sensors: [], guides: true, legSpacing: 1.2, colors: { rollerFrame: 0xb3262d } }
    case 'LONA': return { ...base, type: 'belt', sensors: [], legSpacing: 1.0, motorSide: 'right' }
    default: return { ...base, type: 'modular', colors: { modular: 0x8f989f } }
  }
}

/** Acessórios que dependem do caminho da esteira montada (superfícies, rodas e tirantes). */
export function dwgAccessories(e: Equipment, conv: THREE.Object3D, parent: THREE.Object3D) {
  const tipo = (e.attributes?.TKF5_TIPO ?? '').toUpperCase(), lados = e.attributes?.LADOS ?? 'D'
  if (tipo === 'SORTER90') parent.add(createBiWheelSorter(conv, { wheelR: 0.04 }))
  else if (tipo === 'SORTER30') parent.add(createWheelDivert(conv, { side: lados.startsWith('E') ? -1 : 1, angle: Number(e.attributes?.ANGULO) || 30 }))
  else if (tipo === 'ARB45' || tipo === 'ARB30') parent.add(createArbSurface(conv, { angle: tipo === 'ARB30' ? 30 : 45, side: lados.startsWith('E') ? -1 : 1, pitchS: 0.1016, pitchL: 0.085, rollerR: 0.012, rollerLen: 0.036 }))
  const top = e.params.height + Math.max(0, e.params.rise ?? 0)
  if (e.attributes?.MOUNT === 'TETO' && top > 5.2) parent.add(hangers(conv, e))
}

const steel = new THREE.MeshStandardMaterial({ color: 0x8d959c, metalness: 0.7, roughness: 0.45 })
steel.userData.shared = true

/** Esteira alta presa no teto: pares de tirantes com travessa sob a estrutura, a cada 3 m (Miudos buildSupports). */
function hangers(conv: THREE.Object3D, e: Equipment): THREE.Object3D {
  const { path, width, length } = conv.userData as { path: { getPose(s: number): { x: number; z: number; theta: number }; topAt(s: number): number }; width: number; length: number }
  const parts: THREE.BufferGeometry[] = [], rise = 1.2
  const stations: number[] = []
  for (let s = Math.min(length / 2, 1.2); s < length - 0.2; s += 3) stations.push(s)
  if (!stations.length) stations.push(length / 2)
  // viga de teto acima da esteira, ligando as chapas dos tirantes dos dois lados
  const beam = [0.05, ...stations, length - 0.05]
  for (let k = 0; k + 1 < beam.length; k++) {
    const a = path.getPose(beam[k]), b = path.getPose(beam[k + 1]), ya = path.topAt(beam[k]) + rise, yb = path.topAt(beam[k + 1]) + rise
    const len = Math.hypot(b.x - a.x, b.z - a.z); if (len < 0.05) continue
    const th = Math.atan2(b.z - a.z, b.x - a.x)
    for (const sd of [-1, 1]) {
      const nx = -Math.sin(th) * (width / 2 + 0.07) * sd, nz = Math.cos(th) * (width / 2 + 0.07) * sd
      parts.push(new THREE.BoxGeometry(len, 0.08, 0.06).rotateY(-th).translate((a.x + b.x) / 2 + nx, (ya + yb) / 2 + 0.045, (a.z + b.z) / 2 + nz))
    }
  }
  for (const s of stations) {
    const p = path.getPose(s), y = path.topAt(s), nx = -Math.sin(p.theta), nz = Math.cos(p.theta), hw = width / 2 + 0.07
    const yaw = -p.theta
    const bar = new THREE.BoxGeometry(0.05, 0.05, hw * 2 + 0.06).rotateY(yaw).translate(p.x, y - 0.19, p.z)
    parts.push(bar)
    for (const sd of [-1, 1]) {
      const rod = new THREE.CylinderGeometry(0.009, 0.009, rise + 0.19, 6).translate(p.x + nx * hw * sd, y - 0.19 + (rise + 0.19) / 2, p.z + nz * hw * sd)
      parts.push(rod)
      parts.push(new THREE.BoxGeometry(0.12, 0.01, 0.12).translate(p.x + nx * hw * sd, y + rise, p.z + nz * hw * sd)) // chapa no teto
    }
  }
  const mesh = new THREE.Mesh(mergeGeometries(parts), steel)
  mesh.name = 'tirantes'
  return mesh
}

// ---------- máquinas (type 'machine') ----------
const M = {
  inox: new THREE.MeshStandardMaterial({ color: 0xc9ced3, metalness: 0.85, roughness: 0.32 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x2b3036, metalness: 0.3, roughness: 0.6 }),
  blue: new THREE.MeshStandardMaterial({ color: 0x2f6db3, metalness: 0.2, roughness: 0.45 }),
  hmi: new THREE.MeshStandardMaterial({ color: 0x0d1a26, emissive: 0x1c4f7a, emissiveIntensity: 0.6, roughness: 0.3 }),
  green: new THREE.MeshStandardMaterial({ color: 0x1fa24a, emissive: 0x0a3a14, roughness: 0.4 }),
  future: new THREE.MeshStandardMaterial({ color: 0x9aa3ab, transparent: true, opacity: 0.35, roughness: 0.8 }),
  wood: new THREE.MeshStandardMaterial({ color: 0xb08a5a, roughness: 0.85 }),
  carton: new THREE.MeshStandardMaterial({ color: 0xc29a66, roughness: 0.88 }),
}
for (const m of Object.values(M)) m.userData.shared = true
const box = (g: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); g.add(m); return m
}

export function buildMachine(e: Equipment): THREE.Group {
  const g = new THREE.Group(); g.name = `equipment:${e.id}`
  const kind = e.attributes?.MACHINE ?? 'TERCEIRO', L = e.params.length, W = e.params.width, H = e.params.height
  const lineW = Number(e.attributes?.LINE_WIDTH) || 0.508, top = Number(e.attributes?.BELT_TOP) || 0.9, inLine = e.attributes?.IN_LINE === '1'
  try {
    if (kind === 'DETECTOR') {
      const api = createMetalDetector({ lineWidth: lineW, beltTop: Math.max(0.65, top), length: Math.max(0.65, Math.min(inLine ? L : 2, 3)) })
      g.add(api.group)
    } else if (kind === 'ARQUEADORA') {
      g.add(createStrapper({ lineWidth: lineW, beltTop: top, box: [0.6, 0.15, 0.4] }).group)
    } else if (kind === 'ETIQUETADORA') {
      g.add(createLabeler({ labelY: Number(e.attributes?.LABEL_Y) || 1.03, maxStroke: 0.6 }).group)
    } else if (kind === 'PALETE') pallet(g)
    else if (kind === 'QUADRO') g.add(buildElectricalPanel({ logo: logoMaterial() }))
    else if (kind === 'MAGAZINE') {
      // magazine oficial da referência (colunas, garfos pneumáticos, pilha de vazios) sobre a esteira de paletes
      new PalletMagazine({ id: e.id, parent: g, position: new THREE.Vector3(), yaw: 0, sensorId: `${e.id}-level`, capacity: 6, top: 0.45 })
    }
    else if (kind === 'TUNEL') {
      // túnel de congelamento do Prima Foods (Miudos3D): painéis isolantes, passarelas em grade por nível, escadas com
      // gaiola e vigas no teto. Corpo de base até a altura total; comprimento no eixo X, largura no Z
      const y0 = Math.max(0, Number(e.params.base ?? 0.45)), y1 = Math.max(y0 + 2, H)
      // entradas/saídas do usuário: vão com cortina de PVC na parede e corredor livre para a esteira passar
      // (sem passarela, pilar, guarda-corpo, viga ou escada atravessando o caminho das caixas)
      const { openings, blocked } = tunnelOpenings(e)
      g.add(createFreezingTunnel({ x0: -L / 2, x1: L / 2, z0: -W / 2, z1: W / 2, y0, y1, splitY: (y0 + y1) / 2, cap: y1 + 1.2, outlets: openings, blocked }))
      g.add(tunnelPortsGroup(e))
    }
    else if (kind === 'MEZANINO') g.add(buildMezzanineEquipment(e))
    else if (kind === 'FUTURO') box(g, L, H, W, M.future, 0, H / 2, 0)
    else if (inLine) portal(g, L, lineW, top)
    else cabinet(g, L, W, H)
  } catch {
    cabinet(g, L, W, H) // medidas fora do que o modelo aceita: gabinete com o tamanho do DWG
  }
  g.userData.kind = 'machine'
  return g
}

const PORT_MAT = {
  in: new THREE.MeshStandardMaterial({ color: 0x1fa24a, emissive: 0x0c5a24, emissiveIntensity: 0.5, roughness: 0.4 }),
  out: new THREE.MeshStandardMaterial({ color: 0x1f6feb, emissive: 0x0b3a8a, emissiveIntensity: 0.5, roughness: 0.4 }),
  pick: new THREE.MeshBasicMaterial({ visible: false }),
}
for (const m of Object.values(PORT_MAT)) m.userData.shared = true
/** Altura livre do vão de cada porta (caixa até 0,5 m); a largura é a da porta (portWidth). */
export const PORT_H = 0.6
const WALK = 0.7   // passarela do modelo (FreezingTunnel: walk)
const SIDES = [[0, 'east'], [Math.PI, 'west'], [-Math.PI / 2, 'south'], [Math.PI / 2, 'north']] as const
const portSide = (yaw: number) => SIDES.reduce((b, s) => Math.abs(Math.atan2(Math.sin(yaw - s[0]), Math.cos(yaw - s[0]))) < Math.abs(Math.atan2(Math.sin(yaw - b[0]), Math.cos(yaw - b[0]))) ? s : b)[1]

/** Vãos do túnel e o teste "isto atravessa o caminho de uma esteira?" (caixa local x/y/z) usado pelo modelo para não
 * pôr passarela, pilar, viga nem escada no corredor de cada porta: da parede até além da passarela, da base da
 * esteira até acima da caixa. */
export function tunnelOpenings(e: Equipment) {
  const ports = tunnelPorts(e)
  const openings = ports.map(p => ({ side: portSide(p.yaw), x: p.position[0], z: p.position[2], y: p.position[1], w: portWidth(p), h: PORT_H }))
  const lanes = ports.map(p => {
    const ox = Math.cos(p.yaw), oz = -Math.sin(p.yaw), alongX = Math.abs(oz) > 0.5   // parede norte/sul: esteira corre em Z
    const reach = WALK + 0.6, half = portWidth(p) / 2 + 0.3
    const xs = [p.position[0] - ox * 0.2, p.position[0] + ox * reach], zs = [p.position[2] - oz * 0.2, p.position[2] + oz * reach]
    return {
      x0: alongX ? p.position[0] - half : Math.min(...xs), x1: alongX ? p.position[0] + half : Math.max(...xs),
      z0: alongX ? Math.min(...zs) : p.position[2] - half, z1: alongX ? Math.max(...zs) : p.position[2] + half,
      y0: p.position[1] - 0.5, y1: p.position[1] + PORT_H + 0.15
    }
  })
  const blocked = (xa: number, xb: number, ya: number, yb: number, za: number, zb: number) =>
    lanes.some(l => xa < l.x1 && xb > l.x0 && ya < l.y1 && yb > l.y0 && za < l.z1 && zb > l.z0)
  return { openings, blocked }
}

/** Grupo com as entradas/saídas do túnel ('tunnel-ports'); o editor troca só este grupo quando as portas mudam. */
export function tunnelPortsGroup(e: Equipment): THREE.Group {
  const g = new THREE.Group(); g.name = 'tunnel-ports'; g.userData.portsKey = JSON.stringify(e.ports ?? [])
  for (const p of tunnelPorts(e)) g.add(tunnelPortMarker(p))
  return g
}
/** Marcador da porta: seta verde (entra) ou azul (sai) logo acima do vão e uma área invisível do tamanho do vão para
 * clicar e arrastar (userData.partId = 'port:<id>'). O vão com a cortina de PVC é do próprio túnel. */
function tunnelPortMarker(p: TunnelPort): THREE.Group {
  const m = new THREE.Group(); m.name = `tunnel-port:${p.id}`
  m.position.set(p.position[0], p.position[1], p.position[2]); m.rotation.y = p.yaw   // +X local = para fora da parede
  const mat = p.kind === 'in' ? PORT_MAT.in : PORT_MAT.out, dir = p.kind === 'in' ? -1 : 1
  const y = PORT_H + 0.22
  const w = portWidth(p), n = Math.max(1, Math.round(w / 1.2))   // porta larga: uma seta a cada ~1,2 m do vão
  const parts: THREE.Object3D[] = []
  for (let i = 0; i < n; i++) {
    const z = (i + 0.5) * w / n - w / 2
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 12).rotateZ(-dir * Math.PI / 2), mat); arrow.position.set(0.12 + dir * 0.13, y, z)
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.26, 10).rotateZ(Math.PI / 2), mat); stem.position.set(0.12 - dir * 0.1, y, z)
    parts.push(arrow, stem)
  }
  const pick = new THREE.Mesh(new THREE.BoxGeometry(0.5, PORT_H + 0.45, w + 0.1), PORT_MAT.pick); pick.position.set(0.1, (PORT_H + 0.45) / 2 - 0.1, 0)
  for (const o of [...parts, pick]) { o.userData.partId = `port:${p.id}`; m.add(o) }
  m.userData.partId = `port:${p.id}`
  return m
}

function cabinet(g: THREE.Group, L: number, W: number, H: number) {
  box(g, L, H, W, M.inox, 0, H / 2, 0)
  box(g, L + 0.02, 0.06, W + 0.02, M.blue, 0, H + 0.03, 0)
  box(g, 0.3, 0.22, 0.02, M.hmi, 0, 1.25, -W / 2 - 0.011)
}

/** Portal de máquina de terceiro sobre a linha (MiudosEquipment.portal). */
function portal(g: THREE.Group, L: number, w: number, y: number) {
  const len = Math.max(0.5, Math.min(L + 0.1, 0.62)), side = 0.42, H = 1.85, open = w + 0.14
  for (const s of [1, -1]) {
    const zc = s * (open / 2 + side / 2)
    box(g, len, H, side, M.inox, 0, H / 2, zc)
    box(g, len * 0.92, 0.05, side * 0.9, M.dark, 0, 0.03, zc)
  }
  box(g, len, H - y - 0.42, open, M.inox, 0, (y + 0.42 + H) / 2, 0)
  box(g, len + 0.02, 0.08, open + side * 2, M.blue, 0, H + 0.04, 0)
  box(g, 0.02, 0.24, 0.3, M.hmi, len / 2 + 0.011, 1.35, open / 2 + side / 2)
  const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 12), M.green)
  lamp.position.set(0, H + 0.19, open / 2 + side / 2); g.add(lamp)
}

let palletGeo: THREE.BufferGeometry | null = null, loadGeo: THREE.BufferGeometry | null = null
/** Palete PBR 1,20 × 1,00 m com 6 camadas de caixas 600 × 400 × 150 no mosaico 3+2 (MiudosEquipment.buildPallets). */
function pallet(g: THREE.Group) {
  if (!palletGeo) {
    const parts: THREE.BufferGeometry[] = [], B = (w: number, h: number, d: number, x: number, y: number, z: number) => parts.push(new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z))
    for (const z of [-0.45, 0, 0.45]) B(1.2, 0.022, 0.1, 0, 0, z)
    for (const x of [-0.55, 0, 0.55]) for (const z of [-0.45, 0, 0.45]) B(0.1, 0.078, 0.1, x, 0.022, z)
    for (const x of [-0.55, 0, 0.55]) B(0.1, 0.022, 1.0, x, 0.1, 0)
    for (let i = 0; i < 7; i++) B(1.2, 0.022, 0.1, 0, 0.122, -0.45 + i * 0.15)
    palletGeo = mergeGeometries(parts); palletGeo.userData.shared = true
    const boxes: THREE.BufferGeometry[] = []
    // 3+2: três caixas em pé de 0,40 × 0,60 e duas deitadas de 0,60 × 0,40
    const slots = [[-0.4, -0.2, 0], [0, -0.2, 0], [0.4, -0.2, 0], [-0.3, 0.3, 1], [0.3, 0.3, 1]]
    for (let l = 0; l < 6; l++) for (const [x, z, turn] of slots) {
      const f = l % 2 ? -1 : 1, [w, d] = turn ? [0.59, 0.39] : [0.39, 0.59]
      boxes.push(new THREE.BoxGeometry(w, 0.145, d).translate(x * f, 0.144 + l * 0.15 + 0.075, z * f))
    }
    loadGeo = mergeGeometries(boxes); loadGeo.userData.shared = true
  }
  for (const [geo, mat] of [[palletGeo, M.wood], [loadGeo!, M.carton]] as const) {
    const m = new THREE.Mesh(geo, mat); m.userData.shared = true; g.add(m)
  }
}
