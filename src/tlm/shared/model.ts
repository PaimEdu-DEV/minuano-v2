// Modelo do projeto (contrato compartilhado app/player). Formato versionado.
export const PROJECT_FORMAT_VERSION = 1

export type Vec3 = [number, number, number] // metros; Y = altura

export interface CellPart {
  id: string
  kind: 'infeed' | 'outfeed' | 'fence'
  position: Vec3 // relative to cell, with independent entrance/discharge placement
  yaw: number
  length: number
  height: number
}
export interface CellLayout { editFences: boolean; parts: CellPart[] }

export interface ConnectionPoint {
  id: string
  position: Vec3 // local ao equipamento
  yaw: number // radianos, direção de saída
  /** largura da ponta ao longo da parede (porta larga do túnel): aceita várias esteiras em qualquer lugar dela */
  span?: number
}

export interface Equipment {
  cell?: CellLayout
  /** Provenance only; original TwinCAT document is stored once on Project. */
  ihm?: { documentId: string; index: number; piece: number; count: number; snapshot: string; indices?: number[] }
  id: string
  type: 'conveyor' | 'curve' | 'elevator' | 'carousel' | 'mosaic' | 'robopac' | 'model' | 'machine' | 'vehicle'
  // vehicle: empilhadeira autônoma (attributes.VEHICLE = 'KUKA', attributes.KUKA_ID = id da frota); position/yaw = onde ela estaciona
  // machine: equipamento do DWG fora das esteiras (attributes.MACHINE = DETECTOR, ETIQUETADORA, ARQUEADORA, TERCEIRO, FUTURO, PALETE, MAGAZINE, QUADRO)
  // model: arquivo 3D importado (STEP, OBJ, STL, GLB…); attributes.MODEL = id do recurso; length × height × width = medidas (m)
  // conveyor: length,width,height | curve: radius (raio central), angle (rad, + = vira p/ +Z local), width,height
  // elevator (noria): length,width,height (altura total); renderizada como caixa até haver modelo próprio
  name: string
  tag?: string // tag da IHM (duplicatas sinalizadas)
  position: Vec3
  yaw: number
  params: Record<string, number> // conveyor: length, width, height
  hidden: boolean
  locked: boolean
  source?: 'manual' | 'ihm' | 'dwg' // origem; dimensões vindas de importação são editáveis e não garantidas
  attributes?: Record<string, string> // atributos originais da importação (ex.: TAG, TKF_COMP, SENT)
  connections: { pointId: string; targetId: string; targetPointId: string }[]
  /** vehicle: rota desenhada no piso, pontos [x, z] em coordenadas do MUNDO (mover o veículo não move a rota). */
  route?: [number, number][]
  /** Veículo: rota com palete nos garfos (sem ela, usa `route` nos dois casos). */
  routeLoaded?: [number, number][]
  /** Túnel de congelamento (machine TUNEL): entradas e saídas escolhidas pelo usuário (shared/tunnel.ts). */
  ports?: { id: string; kind: 'in' | 'out'; position: Vec3; yaw: number; w?: number }[]
}

export interface Group {
  id: string
  name: string
  kind: 'sector' | 'line' | 'group'
  hidden: boolean
  locked: boolean
  children: string[] // ids de Group ou Equipment (ordem)
}

export interface Project {
  ihmDocuments?: Record<string, IhmDocument>
  formatVersion: number
  id: string
  name: string
  createdAt: string
  updatedAt: string
  rootId: string
  groups: Record<string, Group>
  equipment: Record<string, Equipment>
  resources: { id: string; kind: 'json' | 'dwg' | 'model'; relativePath: string; data?: string }[] // caminhos relativos à pasta do projeto
  /** caixas personalizadas (origem de caixas → attributes.BOX_TYPE = id), reusáveis em qualquer origem */
  boxTypes?: BoxType[]
}

/** Caixa personalizada: medidas em m (comprimento no sentido da esteira, largura, altura). */
export interface BoxType { id: string; name: string; size: [number, number, number] }

export interface IhmDocument {
  json: Record<string, unknown>
  metersPerUnit: number
  importedIndices: number[]
}
