/**
 * ConfiguraÃ§Ã£o central da cÃ©lula de paletizaÃ§Ã£o Teknike (BETA).
 *
 * ConvenÃ§Ãµes:
 *   - 1 unidade Three.js = 1 metro.
 *   - Eixo Y para cima. Planta no plano XZ (X = largura do galpÃ£o, Z = profundidade).
 *   - Ã‚ngulos em graus nos arquivos de configuraÃ§Ã£o; convertidos em radianos no cÃ³digo.
 *
 * IMPORTANTE: valores marcados como "estimado" sÃ£o proporÃ§Ãµes industriais plausÃ­veis,
 * NÃƒO dimensÃµes oficiais de projeto. Devem ser substituÃ­dos pelos dados de engenharia.
 * O posicionamento espacial dos equipamentos fica em `layout.js`.
 */
export const industrialConfig = {
  scale: 1,

  player: {
    height: 1.72,          // altura do usuÃ¡rio (m)
    eyeHeight: 1.65,       // altura dos olhos (m)
    radius: 0.28,          // raio de colisÃ£o no modo desktop
    walkSpeed: 1.6,        // m/s (passo normal)
    runMultiplier: 2.6,    // Shift (corrida um pouco mais rápida)
  },

  carousels: {
    count: 2,
    palletPositionsPerCarousel: 8,
    totalPalletPositions: 16,
    carousel01: { id: 'C01', name: 'CARROSSEL 01', palletPositions: 8 },
    carousel02: { id: 'C02', name: 'CARROSSEL 02', palletPositions: 8 },

    // Geometria do carrossel (estimado)
    platformRadius: 2.85,      // raio da plataforma rotativa
    platformHeight: 0.32,      // topo do tampo da plataforma
    positionRadius: 2.05,      // raio do centro de cada posiÃ§Ã£o de palete
    rollerTopHeight: 0.46,     // topo dos roletes de cada posiÃ§Ã£o (apoio do palete)
    indexDuration: 4.6,        // s para girar uma posiÃ§Ã£o (45Â°) â‰ˆ 0,35 m/s no centro do palete
    rotationSpeedLabel: 0.35,  // m/s perifÃ©rica exibida na IHM (estimado)
  },

  robots: {
    count: 2,
    // ProporÃ§Ãµes de um robÃ´ de paletizaÃ§Ã£o de 4 eixos + punho (classe ~180 kg / 3,2 m). Estimado.
    pedestalHeight: 0.30,
    shoulderHeight: 0.78,      // altura do eixo A2 acima do topo do pedestal
    shoulderOffset: 0.35,      // deslocamento horizontal A1â†’A2
    lowerArm: 1.35,            // A2â†’A3
    upperArm: 1.50,            // A3â†’punho
    wristDrop: 0.26,           // punho â†’ flange
    reachLabel: '3,2 m',
    payloadLabel: '180 kg',
  },

  gripper: {
    toolHeight: 0.30,          // flange â†’ face inferior da placa superior (TCP)
    plateLength: 0.62,         // comprimento das placas de aperto
    plateHeight: 0.24,
    openClearance: 0.07,       // folga por lado com a garra aberta
    actuateTime: 0.45,         // s abrir/fechar
  },

  conveyor: {
    speed: 0.35,               // m/s
    width: 0.62,               // largura Ãºtil (estimado)
    topHeight: 0.78,           // altura do plano de transporte
    rollerPitch: 0.12,
    rollerDiameter: 0.05,
    boxGap: 0.15,              // distÃ¢ncia mÃ­nima entre caixas na acumulaÃ§Ã£o (folga p/ mandÃ­bulas da garra)
    spawnInterval: 5.5,        // s entre caixas na entrada (demonstraÃ§Ã£o)
  },

  palletConveyor: {
    speed: 0.25,
    width: 1.10,
    topHeight: 0.46,
  },

  pallet: {
    // Palete PBR (padrÃ£o brasileiro) 1,20 Ã— 1,00 Ã— 0,144 m
    length: 1.2,
    width: 1.0,
    height: 0.144,
  },

  // SKUs de caixas (2â€“3 variaÃ§Ãµes). DimensÃµes: comprimento Ã— largura Ã— altura (m).
  products: {
    skus: {
      'SKU-A': { size: [0.40, 0.30, 0.24], weight: 12.0, color: 0xb98c58, label: 'BATATA PALHA 12Ã—500g' },
      'SKU-B': { size: [0.50, 0.33, 0.28], weight: 9.5,  color: 0xa77b4b, label: 'SNACK MIX 20Ã—200g' },
      'SKU-C': { size: [0.36, 0.24, 0.20], weight: 7.0,  color: 0xc49a66, label: 'CHIPS 24Ã—110g' },
      // caixa do MODELO OFICIAL (Caixa_1..3 do PMI.glb): 0,45 Ã— 0,24 Ã— 0,57 m
      'SKU-T': { size: [0.45, 0.24, 0.57], weight: 14.0, color: 0xa87a4a, label: 'SNACKS FARDO 10 UN' },
      // â”€â”€ tipos de caixa da linha oficial (tabela de referÃªncia, mm â†’ m) â”€â”€
      'SB35':   { code: 'SB 35',   type: 1, size: [0.600, 0.400, 0.150], weight: 6.0, color: 0xb88a55, label: 'PIPPOS 60g / 75g' },
      'SB32':   { code: 'SB 32',   type: 2, size: [0.600, 0.400, 0.150], weight: 4.5, color: 0xc29a66, label: 'PIPPOS 22g / 30g' },
      'SB32-1': { code: 'SB 32/1', type: 3, size: [0.600, 0.400, 0.150], weight: 5.0, color: 0xa97c4c, label: 'PIPPOS 45g' },
      'SB35-1': { code: 'SB 35/1', type: 4, size: [0.600, 0.400, 0.150], weight: 6.5, color: 0xb3824e, label: 'PIPPOS 200g' },
      'SB35-3': { code: 'SB 35/3', type: 5, size: [0.600, 0.400, 0.150], weight: 6.2, color: 0xc79f6b, label: "PIPPO'S 60" },
      'SB30':   { code: 'SB 30',   type: 6, size: [0.600, 0.400, 0.150], weight: 7.5, color: 0x9f7447, label: "PIPPO'S MISTO" },
    },
    layersPerPallet: 2,
  },

  sensors: {
    ledSize: 0.012,
  },

  safety: {
    fenceHeight: 2.2,
    fencePostSpacing: 1.6,
    restartWarningTime: 3.0,   // s de alerta (amarelo) antes de retomar o movimento
  },

  demo: {
    autoStart: true,
    startDelay: 3.0,           // s apÃ³s carregar
    timeScale: 1.0,            // acelerador da demonstraÃ§Ã£o (menu ESC)
    outfeedPickupDelay: 9.0,   // s atÃ© a "empilhadeira" retirar o palete da saÃ­da
  },

  vr: {
    teleportEnabled: true,
    snapTurnEnabled: true,
    snapTurnAngle: 30,         // graus
    teleportFade: 0.12,        // s
    teleportMaxRange: 25.0,
    locomotion: 'teleport',    // 'teleport' (padrÃ£o, mais confortÃ¡vel) | 'smooth' (tambÃ©m via URL ?locomotion=smooth)
    smoothSpeed: 1.4,          // m/s na locomoÃ§Ã£o contÃ­nua
  },

  rendering: {
    shadows: true,
    shadowMapSize: 2048,
    maxPixelRatio: 1.5,
    // resoluÃ§Ã£o do VR (1.0 = nativa). AjustÃ¡vel pela URL: ?xrscale=0.8 (aparelhos mais fracos)
    xrFramebufferScale: Number(new URLSearchParams(globalThis.location?.search ?? '').get('xrscale')) || 1.0,
    xrFoveation: 1.0,          // foveaÃ§Ã£o fixa mÃ¡xima (Quest): bordas da lente em menor resoluÃ§Ã£o
    xrTargetFrameRate: 72,     // Hz â€” mais margem de GPU que 90/120
  },

  ui: {
    focusDelay: 0.15,          // s olhando para um equipamento antes do painel aparecer
    panelRefreshHz: 4,
  },
};

export const deg = (d) => (d * Math.PI) / 180;
