import type { Equipment } from '../shared/model'
import { localPoints, rotate, worldPoint } from './connect'
import { junctionSide } from '../sim/flowGraph'
import { icon } from './icons'

/** Peça sem identidade; recebe id/nome ao entrar no projeto. */
export type Piece = Omit<Equipment, 'id' | 'name' | 'hidden' | 'locked' | 'connections' | 'source'>
/** Trecho de uma sequência: reta (comprimento) ou curva (ângulo em rad; + vira para um lado, − para o outro). */
export type Step = { kind: 'straight'; length: number } | { kind: 'curve'; angle: number; radius?: number }

export interface ChainOpts { type?: string; width?: number; height?: number; rise?: number; model?: string }
const deg = Math.PI / 180

/** Encadeia peças pelas convenções de connect.ts: a entrada de cada uma na saída da anterior. Devolve as peças e o ponto/direção final. */
export function chain(x: number, z: number, yaw: number, steps: Step[], o: ChainOpts = {}) {
  const width = o.width ?? 0.6, height = o.height ?? 0.8, attributes = { TKF5_TIPO: o.type ?? 'EMB', MODEL: 'MINUANO' }
  const pieces: Piece[] = []
  for (const s of steps) {
    if (s.kind === 'curve') { // curva: origem na entrada
      const e = { type: 'curve', position: [x, 0, z], yaw, params: { radius: s.radius ?? 1.2, angle: s.angle, width, height }, attributes } as Piece
      const out = localPoints(e as Equipment)[1], w = worldPoint(e, out)
      pieces.push(e); x = w[0]; z = w[2]; yaw += out.yaw
    } else { // reta: centrada
      const L = s.length, c = Math.cos(yaw), sn = Math.sin(yaw)
      pieces.push({ type: 'conveyor', position: [x + (L / 2) * c, 0, z - (L / 2) * sn], yaw, params: { length: L, width, height, ...(o.rise ? { rise: o.rise, ramp: 1 } : {}) }, attributes })
      x += L * c; z -= L * sn
    }
  }
  return { pieces, end: { x, z, yaw } }
}

/** Mesma sequência, transladada para TERMINAR no ponto (x, z) com a direção `yaw` (para alimentadores de junções). */
function chainTo(x: number, z: number, yaw: number, steps: Step[], o: ChainOpts = {}) {
  // a direção final só depende das curvas: começa com a direção que leva à final pedida
  const turn = steps.reduce((a, s) => a - (s.kind === 'curve' ? s.angle : 0), 0)
  const r = chain(0, 0, yaw - turn, steps, o)
  const dx = x - r.end.x, dz = z - r.end.z
  return r.pieces.map((p) => ({ ...p, position: [p.position[0] + dx, 0, p.position[2] + dz] as Equipment['position'] }))
}

const S = (length: number): Step => ({ kind: 'straight', length })
const C = (a: number, radius = 1.2): Step => ({ kind: 'curve', angle: a * deg, radius })

export interface CatalogItem {
  id: string; group: string; name: string; desc: string; build: () => Piece[]
  /** Grava ligações saída→entrada entre peças do item com pontas lado a lado (até 0,7 m), como na mesa de junção. */
  links?: boolean
}

/** Mesa de junção/desvio: UMA peça (roletes 1,5 × 1,0 m) com porta lateral; encaixe nela, pelo ímã, as esteiras que já existem. */
const junction = (j: string): Piece[] => [{ type: 'conveyor', position: [0.75, 0, 0], yaw: 0, params: { length: 1.5, width: 1, height: 0.8 }, attributes: { TKF5_TIPO: 'ROL', JUNCAO: j } }]
const sides = (id: string, name: string, desc: string, steps: (s: number) => Step[], o: ChainOpts): CatalogItem[] =>
  ([['e', 'à esquerda', -1], ['d', 'à direita', 1]] as const).map(([k, lado, s]) => ({ id: id + k, group: 'Curvas', name: `${name} ${lado}`, desc, build: () => chain(0, 0, 0, steps(s), o).pieces }))


/** Esteiras do kit oficial da Teknike (lona, tapete modular, roletes): mesmas peças da Biblioteca, desenhadas pelo kit. */
type KitType = 'belt' | 'modular' | 'roller'
const kitPieces = (kit: KitType, steps: Step[], o: ChainOpts = {}) =>
  chain(0, 0, 0, steps, { type: kit === 'roller' ? 'ROL' : 'LIS', ...o }).pieces.map((p) => ({ ...p, attributes: { ...p.attributes, MODEL: 'TEKNIKE', KIT_TIPO: kit } }))
const kitSides = (id: string, name: string, kit: KitType, a: number): CatalogItem[] =>
  ([['e', 'à esquerda', -1], ['d', 'à direita', 1]] as const).map(([k, lado, s]) => ({ id: id + k, group: 'Kit Teknike', name: `${name} ${lado}`, desc: 'Kit oficial · raio 1,2 m', build: () => kitPieces(kit, [C(a * s)]) }))

/** Biblioteca de peças (coordenadas locais: entrada principal na origem, fluxo para +X). */
export const CATALOG: CatalogItem[] = [
  { id: 'kitBelt', group: 'Kit Teknike', name: 'Esteira de lona', desc: 'Kit oficial · 3 m · motorredutor e cavaletes', build: () => kitPieces('belt', [S(3)]) },
  { id: 'kitModular', group: 'Kit Teknike', name: 'Esteira de tapete modular', desc: 'Kit oficial · 3 m · plástico modular', build: () => kitPieces('modular', [S(3)]) },
  { id: 'kitRoller', group: 'Kit Teknike', name: 'Esteira de roletes', desc: 'Kit oficial · 3 m · roletes Ø50 amarelos', build: () => kitPieces('roller', [S(3)]) },
  { id: 'kitRamp', group: 'Kit Teknike', name: 'Rampa de lona 0,8 → 2,5 m', desc: 'Kit oficial · 6 m · ~16°', build: () => kitPieces('belt', [S(6)], { rise: 1.7 }) },
  ...kitSides('kitC90', 'Curva de lona 90°', 'belt', 90),
  ...kitSides('kitC45', 'Curva de lona 45°', 'belt', 45),
  ...kitSides('kitC90r', 'Curva de roletes 90°', 'roller', 90),
  // esteira em S: uma esteira só que desloca a linha para o lado, com as duas pontas retas (sem quina nas emendas)
  ...(([['E', 'esquerda', -1], ['D', 'direita', 1]] as const).map(([k, lado, s]) => ({ id: `kitOffset${k}`, group: 'Kit Teknike', name: `Esteira em S · desvio à ${lado}`, desc: 'Kit oficial · 1,8 m · desloca a linha 0,35 m · ajuste Comprimento e Desvio lateral', build: () => [{ type: 'conveyor', position: [0.9, 0, s * 0.175], yaw: 0, params: { length: 1.8, width: 0.6, height: 0.85, offset: s * 0.35 }, attributes: { TKF5_TIPO: 'LIS', MODULE: 'KIT_OFFSET', MODEL: 'TEKNIKE', KIT_TIPO: 'belt' } }] as Piece[] }))),
  // sorter de rodinhas com várias saídas laterais (DWG: "SORTER 30° 3 SAÍDAS"); exitN = onde começa o desvio de cada saída
  ...(([['E', 'esquerda'], ['D', 'direita']] as const).map(([k, lado]) => ({ id: `wheelSorter${k}`, group: 'Junções', name: `Sorter 30° · 3 saídas à ${lado}`, desc: 'Kit oficial · rodinhas · 6 m · posição e ângulo das saídas editáveis', build: () => [{ type: 'conveyor', position: [3, 0, 0], yaw: 0, params: { length: 6, width: 0.508, height: 0.85, divertAngle: 30, exit1: 1, exit2: 2.5, exit3: 4 }, attributes: { TKF5_TIPO: 'ROL', JUNCAO: `DIV_${k}`, SORTER: 'WHEEL', MODEL: 'TEKNIKE', KIT_TIPO: 'roller' } }] as Piece[] }))),
  // merges do kit esteiras-3d (linha.html): uma entrada por pista na cauda (liga 1, 2 ou 3 esteiras), saída única no meio
  { id: 'kitMerge2', group: 'Junções', name: 'Merge 2→1', desc: 'Kit oficial · 2 entradas → saída única no meio · guias laranja', build: () => [{ type: 'conveyor', position: [1.3, 0, 0], yaw: 0, params: { length: 2.6, width: 1.4, height: 0.85 }, attributes: { TKF5_TIPO: 'LIS', MODULE: 'KIT_MERGE2', MODEL: 'TEKNIKE', KIT_TIPO: 'belt' } }] },
  { id: 'kitMerge3', group: 'Junções', name: 'Merge 3→1', desc: 'Kit oficial · 3 entradas → saída única no meio · guias laranja', build: () => [{ type: 'conveyor', position: [1.5, 0, 0], yaw: 0, params: { length: 3, width: 2.15, height: 0.85 }, attributes: { TKF5_TIPO: 'LIS', MODULE: 'KIT_MERGE3', MODEL: 'TEKNIKE', KIT_TIPO: 'belt' } }] },
  { id:'vibraMerge',group:'Junções',name:'Merge Vibra · três entradas',desc:'Mesa trapezoidal original · convergência em zíper',build:()=>[{type:'conveyor',position:[0,0,0],yaw:0,params:{length:1.76,width:2.13,height:3.3},attributes:{TKF5_TIPO:'EMB',MODULE:'VIBRA_MERGE',MODEL:'MINUANO',PROFILE:'VIBRA'}}] },
  ...sides('altaC90','Curva alta 90°','Minuano azul · altura editável · colunas',(s)=>[C(90*s)],{height:3.3}),
  ...sides('altaC45','Curva alta 45°','Minuano azul · altura editável · colunas',(s)=>[C(45*s)],{height:3.3}),
  { id: 'minuanoStraight', group: 'Modelos reais', name: 'Esteira Minuano · STEP', desc: 'Geometria original · reta · altura editável', build: () => chain(0, 0, 0, [S(4)], { model: 'MINUANO', height: 3.3 }).pieces },
  { id: 'minuanoRamp', group: 'Modelos reais', name: 'Rampa Minuano · STEP', desc: '0,8 → 3,3 m · ajusta a ponta no snap', build: () => chain(0, 0, 0, [S(6)], { model: 'MINUANO', rise: 2.5 }).pieces },
  { id: 'vibraRoller', group: 'Modelos reais', name: 'Esteira Minuano · roletes', desc: 'Estrutura STEP azul · roletes · 3 m', build: () => chain(0, 0, 0, [S(3)], { type: 'ROL' }).pieces },
  // túnel de congelamento do Prima Foods (Miudos3D): medida real do cliente 35,74 × 16,2 m, corpo de 0,45 a 16 m
  { id: 'mezzanine', group: 'Estrutura', name: 'Mezanino com escadas', desc: 'Plataforma em chapa xadrez com guarda-corpo, pilares e escadas · comprimento, largura e altura editáveis · dá para subir no modo Caminhar', build: () => [{ type: 'machine', position: [0, 0, 0], yaw: 0, params: { length: 12, width: 4, height: 2.5 }, attributes: { MACHINE: 'MEZANINO' } }] as Piece[] },
  { id: 'freezingTunnel', group: 'Túneis de congelamento', name: 'Túnel de congelamento', desc: '35,74 × 16,2 m · 16 m de altura · entradas e saídas escolhidas no painel · medidas editáveis', build: () => [{ type: 'machine', position: [0, 0, 0], yaw: 0, params: { length: 35.74, width: 16.2, height: 16, base: 0.45 }, attributes: { MACHINE: 'TUNEL' } }] as Piece[] },
  { id: 'carousel', group: 'Paletização', name: 'Carrossel paletizador', desc: 'Célula completa · robô, 12 paletes, grade e alimentador', build: () => [{ type: 'carousel', position: [0, 0, 0], yaw: 0, params: { length: 9.6, width: 9.6, height: 3.3, positions: 12, feeder0: 1 }, attributes: { GRIPPER: 'GC-01' } }] },
  { id: 'mosaic', group: 'Paletização', name: 'Esteira de mosaico', desc: 'Mesa BoxPrint · 1,20 × 1,30 m · topo editável', build: () => [{ type: 'mosaic', position: [0, 0, 0], yaw: 0, params: { length: 1.2, width: 1.3, height: 3.3, boxLength: 0.6, boxWidth: 0.4, boxHeight: 0.3 }, attributes: { PATTERN: '3+2' } }] },
  { id: 'robopac', group: 'Paletização', name: 'Robopac · envolvedora', desc: 'Mesa giratória Ø 1,90 m · coluna e filme stretch', build: () => [{ type: 'robopac', position: [0, 0, 0], yaw: 0, params: { length: 1.9, width: 1.9, height: 0.66 }, attributes: {} }] },
  { id: 'palletBelt', group: 'Paletização', name: 'Transportador de paletes', desc: '3 m · roletes a 0,66 m · carrossel → Robopac', build: () => chain(0, 0, 0, [S(3)], { type: 'PAL', width: 1.1, height: 0.66 }).pieces },
  { id: 'rol', group: 'Retas', name: 'Roletada', desc: '3 m · rolos livres', build: () => chain(0, 0, 0, [S(3)], { type: 'ROL' }).pieces },
  { id: 'emb', group: 'Retas', name: 'Emborrachada', desc: '3 m · correia', build: () => chain(0, 0, 0, [S(3)], { type: 'EMB' }).pieces },
  { id: 'lis', group: 'Retas', name: 'Lisa (PVC)', desc: '3 m · correia lisa', build: () => chain(0, 0, 0, [S(3)], { type: 'LIS' }).pieces },
  { id: 'arb', group: 'Retas', name: 'Roletes 30°', desc: '3 m · alinhadora', build: () => chain(0, 0, 0, [S(3)], { type: 'ARB30' }).pieces },
  { id: 'alta25', group: 'Altas', name: 'Esteira alta reta 2,5 m', desc: '4 m · altura editável · sem desnível', build: () => chain(0, 0, 0, [S(4)], { height: 2.5 }).pieces },
  { id: 'alta33', group: 'Altas', name: 'Esteira alta reta 3,3 m', desc: '4 m · nível da mesa de mosaico · altura editável', build: () => chain(0, 0, 0, [S(4)], { height: 3.3 }).pieces },
  { id: 'alta4', group: 'Altas', name: 'Esteira alta 4 m', desc: '4 m · nível de mezanino', build: () => chain(0, 0, 0, [S(4)], { height: 4 }).pieces },
  ...sides('c90', 'Curva 90°', 'raio 1,2 m', (s) => [C(90 * s)], { type: 'LIS' }),
  ...sides('c45', 'Curva 45°', 'raio 1,2 m', (s) => [C(45 * s)], { type: 'LIS' }),
  ...sides('c180', 'Curva 180°', 'retorno · raio 1,2 m', (s) => [C(180 * s)], { type: 'LIS' }),
  ...sides('c90r', 'Curva roletada 90°', 'raio 1,2 m', (s) => [C(90 * s)], { type: 'ROL' }),
  { id: 'rampUp', group: 'Rampas', name: 'Rampa subida 0,8 → 2,5 m', desc: '6 m · ~16°', build: () => chain(0, 0, 0, [S(6)], { rise: 1.7 }).pieces },
  { id: 'rampDown', group: 'Rampas', name: 'Rampa descida 2,5 → 0,8 m', desc: '6 m · ~16°', build: () => chain(0, 0, 0, [S(6)], { height: 2.5, rise: -1.7 }).pieces },
  { id: 'rampUp4', group: 'Rampas', name: 'Rampa subida 0,8 → 4 m', desc: '11 m · ~16° · mezanino', build: () => chain(0, 0, 0, [S(11)], { rise: 3.2 }).pieces },
  { id: 'rampDown4', group: 'Rampas', name: 'Rampa descida 4 → 0,8 m', desc: '11 m · ~16°', build: () => chain(0, 0, 0, [S(11)], { height: 4, rise: -3.2 }).pieces },
  { id: 'mergeE', group: 'Junções', name: 'Junção · entrada à esquerda', desc: 'mesa 1,5 × 1 m · encaixe as esteiras', build: () => junction('MERGE_E') },
  { id: 'mergeD', group: 'Junções', name: 'Junção · entrada à direita', desc: 'mesa 1,5 × 1 m · encaixe as esteiras', build: () => junction('MERGE_D') },
  { id: 'divE', group: 'Junções', name: 'Desvio · saída à esquerda', desc: 'mesa 1,5 × 1 m · encaixe as esteiras', build: () => junction('DIV_E') },
  ...(([['E', 'esquerda'], ['D', 'direita']] as const).flatMap(([s, lado]) => [
    { id: `popup${s}`, group: 'Junções', name: `Pop-up 90° · saída à ${lado}`, desc: 'Kit oficial · 1,2 m · roletes sobem e a caixa sai de lado', build: () => [{ type: 'conveyor', position: [0.6, 0, 0], yaw: 0, params: { length: 1.2, width: 0.6, height: 0.85 }, attributes: { TKF5_TIPO: 'LIS', JUNCAO: `DIV_${s}`, SORTER: 'POPUP', MODEL: 'TEKNIKE' } }] as Piece[] },
    { id: `shoe${s}`, group: 'Junções', name: `Shoe sorter 45° · saída à ${lado}`, desc: 'Kit oficial · 2,4 m · sapatas azuis desviam a 45°', build: () => [{ type: 'conveyor', position: [1.2, 0, 0], yaw: 0, params: { length: 2.4, width: 0.6, height: 0.85 }, attributes: { TKF5_TIPO: 'LIS', JUNCAO: `DIV_${s}`, SORTER: 'SHOE', MODEL: 'TEKNIKE' } }] as Piece[] },
    { id: `shoeBig${s}`, group: 'Junções', name: `Shoe sorter grande 30° · 3 saídas à ${lado}`, desc: 'Kit oficial · 6 m · sapatas azuis · posição e ângulo das saídas editáveis', build: () => [{ type: 'conveyor', position: [3, 0, 0], yaw: 0, params: { length: 6, width: 0.6, height: 0.85, divertAngle: 30, exit1: 1, exit2: 2.5, exit3: 4 }, attributes: { TKF5_TIPO: 'LIS', JUNCAO: `DIV_${s}`, SORTER: 'SHOE', MODEL: 'TEKNIKE' } }] as Piece[] }
  ])),
  { id: 'kuka', group: 'Veículos', name: 'Empilhadeira KUKA KMF 1500P', desc: 'Autônoma · desenhe a rota e marque coleta/depósito nas esteiras de paletes', build: () => [{ type: 'vehicle', position: [0, 0, 0], yaw: 0, params: { length: 2.6, width: 0.95, height: 2.5 }, attributes: { VEHICLE: 'KUKA', KUKA_ID: '1' } }] },
  { id: 'jairo', group: 'Veículos', name: 'Empilhadeira do Jaíro', desc: 'Com o Jaíro dirigindo · mesmo comportamento da KUKA (rota, coleta e depósito)', build: () => [{ type: 'vehicle', position: [0, 0, 0], yaw: 0, params: { length: 3.9, width: 1.42, height: 2.35 }, attributes: { VEHICLE: 'JAIRO', KUKA_ID: '1' } }] },
  { id: 'divD', group: 'Junções', name: 'Desvio · saída à direita', desc: 'mesa 1,5 × 1 m · encaixe as esteiras', build: () => junction('DIV_D') },
  { id: 'nor', group: 'Nórias', name: 'Nória reta', desc: '6 m · trilho a 3 m', build: () => chain(0, 0, 0, [S(6)], { type: 'NOR', height: 3, width: 0.4 }).pieces },
  { id: 'norC', group: 'Nórias', name: 'Nória curva 180°', desc: 'roda de retorno', build: () => chain(0, 0, 0, [C(180, 0.75)], { type: 'NOR', height: 3, width: 0.4 }).pieces },
  {
    id: 'norLoop', group: 'Nórias', name: 'Nória circuito', desc: 'circuito fechado 8 × 3 m',
    build: () => chain(0, 0, 0, [S(8), C(180, 0.75), S(8), C(180, 0.75)], { type: 'NOR', height: 3, width: 0.4 }).pieces
  }
]

/** Miniatura em vista superior (SVG) desenhada a partir das próprias peças do item. */
export function thumb(item: CatalogItem, size = 44): string {
  const type = item.build()[0]?.type
  if (type === 'vehicle') return icon('forklift', size)
  if (type === 'machine') return icon('snowflake', size)
  if (type === 'carousel' || type === 'mosaic' || type === 'robopac') return icon(type === 'carousel' ? 'settings' : type === 'mosaic' ? 'layers' : 'box', size)
  const pts: [number, number][][] = []
  for (const p of item.build()) {
    const line: [number, number][] = []
    if (p.type === 'curve') {
      const { radius: r, angle: a } = p.params, sg = Math.sign(a) || 1
      for (let i = 0; i <= 12; i++) {
        const t = (Math.abs(a) * i) / 12, v = rotate([r * Math.sin(t), 0, sg * r * (1 - Math.cos(t))], p.yaw)
        line.push([p.position[0] + v[0], p.position[2] + v[2]])
      }
    } else {
      const [a, b] = localPoints(p as Equipment).map((q) => worldPoint(p, q))
      line.push([a[0], a[2]], [b[0], b[2]])
      const js = junctionSide(p) // porta lateral: traço saindo da mesa
      if (js) {
        const q = worldPoint(p, { id: 'side', position: js.position, yaw: 0 }), d = rotate([0, 0, Math.sign(js.position[2]) * 0.9], p.yaw)
        pts.push([[q[0], q[2]], [q[0] + d[0], q[2] + d[2]]])
      }
    }
    pts.push(line)
  }
  const all = pts.flat(), xs = all.map((q) => q[0]), zs = all.map((q) => q[1])
  const minX = Math.min(...xs), minZ = Math.min(...zs), span = Math.max(Math.max(...xs) - minX, Math.max(...zs) - minZ, 1)
  const pad = 6, k = (size - 2 * pad) / span
  const ox = pad + ((size - 2 * pad) - (Math.max(...xs) - minX) * k) / 2, oz = pad + ((size - 2 * pad) - (Math.max(...zs) - minZ) * k) / 2
  const d = pts.map((l) => 'M' + l.map(([x, z]) => `${(ox + (x - minX) * k).toFixed(1)} ${(oz + (z - minZ) * k).toFixed(1)}`).join('L')).join('')
  const nor = item.build()[0].attributes?.TKF5_TIPO === 'NOR'
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${nor ? 2 : 5}" stroke-linecap="round" stroke-linejoin="round"${nor ? ' stroke-dasharray="1 3"' : ''}/></svg>`
}

/** Categorias do Inventário. Cada uma agrupa os "grupos" do catálogo; as sem itens aparecem como "em breve". */
export interface Category { id: string; name: string; groups: string[]; hint: string }
export const CATEGORIES: Category[] = [
  { id: 'transporte', name: 'Transporte', hint: 'Esteiras, curvas, rampas, junções e nórias', groups: ['Kit Teknike', 'Retas', 'Altas', 'Curvas', 'Rampas', 'Junções', 'Nórias', 'Modelos reais'] },
  { id: 'paletizacao', name: 'Paletização', hint: 'Carrossel, mosaico, envolvedora e paletes', groups: ['Paletização'] },
  { id: 'veiculos', name: 'Veículos', hint: 'AMR e empilhadeiras autônomas', groups: ['Veículos'] },
  { id: 'armazenagem', name: 'Armazenagem', hint: 'Estoques e porta-paletes', groups: ['Armazenagem'] },
  { id: 'congelamento', name: 'Túnel de congelamento', hint: 'Túneis de congelamento (modelo do Prima Foods)', groups: ['Túneis de congelamento'] },
  { id: 'estrutura', name: 'Estrutura', hint: 'Mezanino com escadas e guarda-corpo', groups: ['Estrutura'] },
  { id: 'processo', name: 'Processo', hint: 'Outros equipamentos de processo', groups: ['Processo'] }
]
export const itemsOf = (c: Category) => CATALOG.filter((i) => c.groups.includes(i.group))
