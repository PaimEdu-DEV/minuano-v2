/**
 * LAYOUT OFICIAL — LINHA DE PALETIZAÇÃO TEKNIKE (pavilhão 40 × 22 m). Mapa único de posições (metros).
 *
 *   X = COMPRIMENTO (−20 … +20)      Z = LARGURA (−11 fundo … +11 frente/entrada)
 *   Y = altura · piso Y = 0 · MEZANINO Y = 2,7 · linha de caixas Y = 3,3 · olhos ≈ 1,65
 *   Ângulos de planta (θ, graus): a partir de +X girando para +Z (0 = +X, 90 = frente, 180 = −X, 270 = fundo)
 *
 * Referência: planta "Layout da linha da Batata e Snack Rev 09" (LAYOUT-PALLETS.png), com a linha de caixas
 * INVERTIDA para o lado da frente (sorter, 8 entradas, alimentação e rejeitos) e os paletes saindo pelo fundo.
 *
 *  FUNDO   [■][■][■][■] ◄══════════ saída LATERAL de paletes ══════════         ⇩ alimentação (parede do fundo)
 *  área final            ║ saída                  ║ saída                                      ║
 *               ┌──────(CARROSSEL 01)──┬──(CARROSSEL 02)──────┐   8 ENTRADAS ◄══╣ alimentação │
 *    magazine ▣═│ cerca   robô 1       │ cerca    robô 2      │═▣  ◄════════════╣  passarela  ⇘ esteira
 *               └──[mesa]──────────────┴──[mesa]──────────────┘   ◄════════════╣  (mezanino)   inclinada
 *                    ║ organização          ║ organização          …           ║   ║          ║
 *        ═══ linha superior ═══════════════◆ SORTER ◄══ coletor ◄══            ⇘ desvio + esteira inclinada
 *        (mezanino estrutural 2,7 m — sem acesso)        rejeitados ◄══════════╝  escada
 *  FRENTE / entrada
 *
 * Cada robô fica em sua área cercada (as duas áreas compartilham a cerca do meio).
 */

const MEZZ_Y = 2.7;          // piso do mezanino
const LINE_Y = 3.3;          // plano de transporte das caixas (0,6 m acima do piso do mezanino)
const C1X = -4.2;            // centro do carrossel 01
const C2X = 5.4;             // centro do carrossel 02
const CZ = -2.4;             // linha dos centros dos carrosséis
const FENCE = 4.8;           // meia-largura da área cercada (corredor ≈ 1,3 m entre cerca e carrossel: dá para entrar)
const TOP_ROW_Z = 3.0;       // linha superior (sorter → organização), sobre o mezanino estrutural
const LATERAL_Z = -8.0;      // linha lateral de saída dos paletes (fundo)
const MID_X = (C1X + C2X) / 2;
const TABLE_Z = CZ + 2.75;   // mesas de camada sobre a estação de pega (frente do carrossel)
// entrada de paletes PELA FRENTE, embaixo do mezanino (passa sob a ponte da mesa de camada); o magazine
// fica sob a passarela da linha, fora da cerca — usada por todas as células menos a 01 (entrada à direita)
export const frontInfeed = (id, x) => ({ id, from: { x, z: 4.95 }, to: { x, z: CZ + 3.45 }, magazineAt: { x, z: 3.95 } });
export const PLANT_GEOM = { X01: C2X, PITCH: C2X - C1X, CZ, FENCE, MEZZ_Y };   // célula 01 e passo entre células

export const cellLayout = {
  coordinateSystem: { x: 'comprimento', z: 'largura', y: 'altura', floorY: 0, mezzanineY: MEZZ_Y, lineY: LINE_Y, eyeY: 1.65 },

  building: { minX: -20, maxX: 20, minZ: -11, maxZ: 11, height: 8.0, columnSpacing: 8 },

  // Modelo oficial (PMI.glb): piso do modelo em y = −0,81 → deslocamento aplicado por transformação.
  officialModel: {
    url: 'assets/teknike/palletizer/PMI.vr.glb', // derivado otimizado (gerado do original intocado)
    MODEL_SCALE: 1.0,
    floorOffset: 0.81,
    positions: 8,            // o oficial possui 12 — adaptado para 8 por remapeamento angular
  },

  // ── MEZANINO (2,7 m) ──
  mezzanine: {
    height: MEZZ_Y,
    // PASSARELAS caminháveis em volta de toda a parte superior (guarda-corpo nas bordas livres)
    walkways: [
      { id: 'MZ-A', name: 'PASSARELA DA ALIMENTAÇÃO', minX: 16.75, maxX: 18.0, minZ: -6.9, maxZ: 4.2 },
      { id: 'MZ-B', name: 'PASSARELA DAS ENTRADAS', minX: 10.4, maxX: 15.1, minZ: -7.7, maxZ: -6.9 },
      { id: 'MZ-C', name: 'PASSARELA DO COLETOR', minX: 10.4, maxX: 11.4, minZ: -7.7, maxZ: 0.9 },
      { id: 'MZ-D', name: 'PASSARELA DA LINHA', minX: C1X - 0.9, maxX: 16.75, minZ: 3.4, maxZ: 6.0 },
    ],
    // escadas piso ↔ mezanino (bottom: lado do pé da escada)
    stairs: [
      { id: 'ESC-01', minX: 16.75, maxX: 18.0, minZ: 4.2, maxZ: 7.8, axis: 'z', bottom: 'max' },
      { id: 'ESC-02', minX: C1X - 0.9 - 3.6, maxX: C1X - 0.9, minZ: 3.6, maxZ: 4.85, axis: 'x', bottom: 'min' },   // 20 cm afastada das esteiras da paletização manual (corrimão não encosta nas guias)
    ],
    // escada de transposição sobre a linha principal (passarela do coletor ↔ passarela da linha)
    crossovers: [
      { id: 'TRP-01', minX: 10.4, maxX: 11.4, z0: 0.9, z1: 5.1, rise: 1.05, run: 1.4 },
    ],
    // barreiras (fim de passarela: a alimentação passa adiante)
    barriers: [
      { at: 'z', v: -6.9, minX: 16.75, maxX: 18.0 },
      { at: 'x', v: 15.1, minZ: -7.7, maxZ: -6.9 },
    ],
    // pilares não podem cair sobre transportadores de piso
    avoid: [
      { minX: 8.4, maxX: 14.2, minZ: CZ - 0.9, maxZ: CZ + 0.9 },                          // entrada de paletes C01 (direita)
      { minX: C1X - 0.9, maxX: C1X + 0.9, minZ: 2.0, maxZ: 6.2 },                          // entrada de paletes C02 (frente)
      { minX: C2X + 0.9, maxX: C2X + 3.3, minZ: CZ + FENCE - 1.5, maxZ: CZ + FENCE + 1.5 },  // acesso à porta C01
      { minX: C1X + 0.9, maxX: C1X + 3.3, minZ: CZ + FENCE - 1.5, maxZ: CZ + FENCE + 1.5 },  // acesso à porta C02
    ],
    // mezanino estrutural (apoia sorter, linha superior e mesas de camada) — sem acesso de pessoas
    decks: [
      { id: 'MZ-LINHA', minX: C1X - 0.9, maxX: 15.95, minZ: 2.4, maxZ: 3.4 },   // linha superior + merge + junção de rejeitos
      { id: 'MZ-PONTE-01', minX: C2X - 0.85, maxX: C2X + 0.85, minZ: TABLE_Z - 0.8, maxZ: 2.4, bridge: true },
      { id: 'MZ-PONTE-02', minX: C1X - 0.85, maxX: C1X + 0.85, minZ: TABLE_Z - 0.8, maxZ: 2.4, bridge: true },
    ],
  },

  // ── LINHA DE CAIXAS (elevada, Y = 3,3 m) ──
  boxLine: {
    id: 'SRT01',
    name: 'SORTER 01',
    top: LINE_Y,
    speed: 0.8,
    spawnInterval: 0.4,       // intervalo mínimo; a entrada é liberada pelo espaço real (entrada livre + falta nas entradas)
    spawnGap: 0.15,           // folga entre caixas na alimentação (tempo de atuação dos desviadores)
    rejectInterval: 12,       // uma caixa reprovada a cada ~12 s (sempre há rejeitos em trânsito)
    infeed: { x: 15.6, z0: -11.0 },                        // surge na parede do FUNDO (canto direito) e segue para a frente
    lanes: {
      count: 8, z0: TOP_ROW_Z - 2.3, pitch: -1.0, xIn: 15.6, xOut: 11.8, capacity: 7,
      // tipo de caixa de cada uma das 8 entradas (as duas mais consumidas têm entrada dupla)
      skus: ['SB35', 'SB35-1', 'SB35-3', 'SB30', 'SB32', 'SB32-1', 'SB35', 'SB32'],
    },
    collectorX: 11.8,
    topRowZ: TOP_ROW_Z,
    sorterAt: { x: C2X, z: TOP_ROW_Z },                    // desviador: robô 2 / segue para o robô 1
    // Rejeitos: após a última entrada sobem para a linha superior (junção antes do sorter), seguem
    // pelo alto junto da linha principal, passam reto pela transferência do robô 01 e, no fim,
    // DESCEM por uma esteira inclinada até o nível inferior, onde param (área de rejeitados).
    reject: {
      runToX: C1X - 5.8,       // trecho RETO elevado até depois do canto da cerca: passagem por baixo (pé-direito ≈ 3 m)
      inclineLength: 4.8,      // descida (≈ 27°)
      floorTop: 0.85,          // altura de trabalho do operador
      floorLength: 4.4,        // trecho RETO longo no nível inferior (o operador pega as caixas em qualquer ponto dele)
      pallets: 2,              // paletes de rejeitos ao lado do fim da esteira
      keep: 4,
    },
  },

  // ── SAÍDA LATERAL DOS PALETES (fundo) + ÁREA FINAL ──
  palletLine: {
    id: 'TP-LAT', name: 'SAÍDA LATERAL DE PALETES',
    z: LATERAL_Z, x0: C2X + 1.0, x1: -18.9,
    finalSlots: [-18.1, -16.7, -15.3, -13.9],   // trecho de saída (paletes prontos); parada no menor X
    wrapX: -12.2,                                // ENVOLVEDORA (mesa giratória) antes da saída
  },

  // Produtos por célula (um produto por palete, em sequência) — padrões oficiais de camada
  products: {
    CELL02: [
      { sku: 'SB35', pattern: '3+2' },
      { sku: 'SB35-1', pattern: '3+2' },
      { sku: 'SB35-3', pattern: '3+2' },
      { sku: 'SB30', pattern: '3+2' },
    ],
    CELL01: [
      { sku: 'SB32', pattern: '3+2' },
      { sku: 'SB32-1', pattern: '3+2' },
      { sku: 'SB32', pattern: '3+2' },
    ],
    stackHeight: 1.2,
  },
  palletizing: { safeTcpHeight: 4.3 },

  // Células em SEQUÊNCIA da direita para a esquerda (01 junto ao sorter). Com 1 célula só a 01 existe;
  // as células 03…08 são geradas em plant.js a partir destas duas (passo de 9,6 m em −X).
  cells: [
    {
      id: 'CELL01', name: 'CÉLULA 01',
      carousel: {
        configKey: 'carousel01', visual: 'official',
        center: { x: C2X, z: CZ },
        robotStationAngle: 180,    // o robô deposita no palete da ESQUERDA (igual em todas as células)
        infeedStationAngle: 0,     // entrada de vazios à direita, embaixo do mezanino (passarela do coletor / entradas)
        outfeedStationAngle: 270,  // saída pelo FUNDO para a linha lateral
        pickStationAngle: 90,      // mesa de camada (frente, lado da linha de caixas)
        direction: +1,             // sequência: robô → saída (fundo) → entrada de vazios → estação de pega
        initialOccupied: 5,
      },
      robot: { id: 'R01', name: 'ROBÔ 01', toolId: 'GV-01' },   // ferramenta por referência (menu Equipamentos)
      pickTable: { x: C2X, z: TABLE_Z, yaw: 270 },       // caixas chegam no sentido −Z
      palletInfeed: { id: 'TP01-IN', from: { x: 13.6, z: CZ }, to: { x: C2X + 3.45, z: CZ }, magazineAt: { x: 12.6, z: CZ } },
      palletOutfeed: { id: 'TP01-OUT', pickupAt: { x: C2X, z: LATERAL_Z }, from: { x: C2X, z: CZ - 3.27 }, to: { x: C2X, z: LATERAL_Z + 0.68 } },
      fence: {
        minX: C2X - FENCE, maxX: C2X + FENCE, minZ: CZ - FENCE, maxZ: CZ + FENCE,
        door: { side: 'front', from: C2X + 1.6, to: C2X + 2.6 },
        openings: [
          { side: 'back', from: C2X - 0.75, to: C2X + 0.75, kind: 'curtain' },
          { side: 'right', from: CZ - 0.75, to: CZ + 0.75, kind: 'curtain' },
        ],
      },
      operatorStation: { x: C2X + 3.2, y: MEZZ_Y, z: 3.66, yaw: 0 },   // IHM na borda da passarela, voltada para quem olha a célula   // IHM sobre o mezanino (passarela da linha)
      electricalPanel: { id: 'QE-01', x: -19.45, z: -2.2, yaw: Math.PI / 2 }, // parede esquerda, frente para +X (rad)
      signalTower: { x: C2X + FENCE, z: CZ + FENCE },
    },
    {
      id: 'CELL02', name: 'CÉLULA 02',
      carousel: {
        configKey: 'carousel02', visual: 'official',
        center: { x: C1X, z: CZ },
        robotStationAngle: 180,    // o robô deposita no palete da ESQUERDA (igual em todas as células)
        infeedStationAngle: 90,    // entrada de vazios pela frente, embaixo do mezanino
        outfeedStationAngle: 270,
        pickStationAngle: 90,
        direction: +1,
        initialOccupied: 5,
      },
      robot: { id: 'R02', name: 'ROBÔ 02', toolId: 'GV-01' },
      pickTable: { x: C1X, z: TABLE_Z, yaw: 270 },
      palletInfeed: frontInfeed('TP02-IN', C1X),
      palletOutfeed: { id: 'TP02-OUT', pickupAt: { x: C1X, z: LATERAL_Z }, from: { x: C1X, z: CZ - 3.27 }, to: { x: C1X, z: LATERAL_Z + 0.68 } },
      fence: {
        minX: C1X - FENCE, maxX: C1X + FENCE, minZ: CZ - FENCE, maxZ: CZ + FENCE,
        omit: ['right'],           // lado compartilhado com a célula à direita (cercamento único)
        door: { side: 'front', from: C1X + 1.6, to: C1X + 2.6 },
        openings: [
          { side: 'back', from: C1X - 0.75, to: C1X + 0.75, kind: 'curtain' },
          { side: 'front', from: C1X - 0.75, to: C1X + 0.75, kind: 'curtain' },
        ],
      },
      operatorStation: { x: C1X + 2.9, y: MEZZ_Y, z: 3.66, yaw: 0 },
      electricalPanel: { id: 'QE-02', x: -19.45, z: 0.4, yaw: Math.PI / 2 },
      signalTower: { x: C1X - FENCE, z: CZ + FENCE - 1.0 },   // na cerca esquerda, 1 m atrás do canto: a esteira inclinada da paletização manual passa sobre o canto
    },
  ],

  // Displays de status (placa industrial em poste próprio). Escopo: célula (lado X) ou linha elevada.
  statusDisplays: [
    { id: 'SD-01', name: 'CÉLULA 01', scope: 'CELL01', x: C2X, y: 0, z: 6.8, yaw: 0, default: 'R01' },
    { id: 'SD-02', name: 'CÉLULA 02', scope: 'CELL02', x: C1X, y: 0, z: 6.8, yaw: 0, default: 'R02' },
    { id: 'SD-LN', name: 'LINHA · SORTER', scope: 'line', x: 12.3, y: 0, z: 6.8, yaw: 0, default: 'SRT01' },
  ],

  // Ponto inicial: entrada (frente), vendo as duas células, o mezanino e a linha de caixas.
  spawn: { x: MID_X, z: 9.2, lookAt: { x: MID_X, y: 2.2, z: -3.0 } },

  teleportPoints: [
    { id: 'TP-ENTRADA', name: 'ENTRADA', x: MID_X, y: 0, z: 9.2, lookAt: { x: MID_X, z: -3 } },
    { id: 'TP-ESCADA', name: 'ESCADA DO MEZANINO', x: 17.4, y: 0, z: 8.6, lookAt: { x: 17.4, z: 4.2 } },
    { id: 'TP-ENTRADAS', name: '8 ENTRADAS', x: 17.4, y: MEZZ_Y, z: -1.8, lookAt: { x: 13.7, z: -1.8 } },
    { id: 'TP-LINHA', name: 'MEZANINO · LINHA', x: MID_X, y: MEZZ_Y, z: 4.9, lookAt: { x: MID_X, z: 0.5 } },
    { id: 'TP-COLETOR', name: 'MEZANINO · COLETOR', x: 10.9, y: MEZZ_Y, z: -3.0, lookAt: { x: 13.7, z: -3.0 } },
    { id: 'TP-SORTER', name: 'SORTER', x: 9.0, y: 0, z: 7.0, lookAt: { x: C2X, z: TOP_ROW_Z } },
    { id: 'TP-SALA', name: 'SALA DE CONTROLE', x: 0, y: MEZZ_Y, z: 6.8, lookAt: { x: 0, z: 10 } },   // posição final: placeControlRoom
    { id: 'TP-FINAL', name: 'ENVOLVEDORA · SAÍDA', x: -10.4, y: 0, z: -10.0, lookAt: { x: -16, z: LATERAL_Z } },
    { id: 'TP-REJ', name: 'PALETIZAÇÃO MANUAL', x: -14.2, y: 0, z: 6.3, lookAt: { x: -16.6, z: TOP_ROW_Z + 0.8 } },
  ],

  // SALA DE CONTROLE (supervisão): ampliação do mezanino à frente da passarela da linha, entre as células
  // centrais (posição calculada em placeControlRoom a partir da planta)
  controlRoom: { width: 7.2, depth: 4.15, h: 2.9 },

  walkways: [
    { minX: -19.4, maxX: 19.4, minZ: 8.4, maxZ: 9.9 },
    { minX: -19.4, maxX: 19.4, minZ: -10.6, maxZ: -9.2 },
  ],

  // Ferramentas de calibração (desligadas no modo final)
  planOverlay: { width: 40, depth: 22, center: { x: 0, z: 0 }, rotation: 0, opacity: 0.55 },
  scaleMarkers: [
    { x: 17.4, z: 8.2, label: 'mezanino 2,7 m' },
    { x: MID_X, z: CZ - 4.6, label: 'robô / palete' },
  ],
};
