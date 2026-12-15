import {resolvedVibraConveyors} from './vibraRoutes.js';
import source from '../../docs/vibra-layout.json';

// DWG coordinates are already converted to metres. Keep the JSON as the source of truth.
export const vibraLayout = source;
export const VIBRA_TITLE = 'Vibra Foods — Sete Lagoas';
export const VIBRA_MEZZANINE_Y = 3.5;
export const VIBRA_LINE_Y = 3.3;
// DWG annulus envelope; robot kinematics and dimensions are unchanged.
export const resolvedCarouselZ = source.cells.map(c => c.carouselCenter.z);
export const carouselRadialScale = 2.65 / 3.38;
export const retainedColumns = [];
export const buildingFootprint=source.building.footprint.map(p=>({x:p.x>0?p.x+4:p.x,z:p.z===-26?-29:p.z===26?30:p.z}));

// Estações do carrossel no DWG (posições numeradas no sentido horário a partir do leste, 45° cada;
// ângulo da cena = (n − 1)·45°, medido de +X para +Z). O robô deposita na posição 4 e o palete cheio
// sai no giro seguinte pela posição 5 — liberado assim que completa, sem esperar outro palete encher.
const ST = { robot: 135, outfeed: 180, infeed: [225, 90] };   // C01 entra pela 6, C02 pela 3
const WEST = { x: -0.3 };                                      // eixo da linha de paletes completos (DWG x≈78 700)
const ROBOT_ZONE = { minZ: 8.4, maxZ: 18.65 };   // cercada nas pontas (fora do alcance da garra)
const radial = (x, z, deg, d) => ({ x: x + Math.cos(deg * Math.PI / 180) * d, z: z + Math.sin(deg * Math.PI / 180) * d });

export function configureVibra(L, tools = {}) {
  L.vibra = true;
  L.building = { ...source.floorPlan, ...source.building, footprint:buildingFootprint,minX:-6.4,maxX:22,minZ:-29,maxZ:30,columnSpacing:6.5 };
  L.coordinateSystem = { x: 'leste', z: 'sul', y: 'altura', floorY: 0, mezzanineY: VIBRA_MEZZANINE_Y, lineY: VIBRA_LINE_Y, eyeY: 1.65 };
  L.boxLine.top = 3.3;   // mesas e alimentação do robô na altura original (o mezanino de 3,5 m passa por cima)
  L.mezzanine = { height: 0, walkways: [], decks: [], stairs: [], crossovers: [], barriers: [], avoid: [] };
  L.walkways = [];
  L.palletLines = [];
  L.cells = source.cells.map((s, i) => {
    const old = L.cells[i], x = s.carouselCenter.x, z = resolvedCarouselZ[i];
    const table = s.pickTable;
    // Rotate formation tables to fit the west-side strip without entering the annulus.
    const tz = (table.minZ + table.maxZ) / 2;
    return {
      ...old, vibra: s,
      warmStart: true,   // igual ao Minuano: ao abrir, palete do robô na última camada (sai pronto logo)
      interleave: true,  // camadas intercaladas entre os SKUs: carrossel cheio (8 paletes) e o robô deposita em todas as posições
      carousel: { ...old.carousel, center: { x, z }, radialScale: carouselRadialScale, palletYaw: 0, radialWarp: { rc: 2.06, kc: 0.68, kr: 1.098 }, geometry: { platformRadius: 2.85, positionRadius: 2.03 },   /* raio 2,85 (DWG 2,65 não comporta o PBR): miolo encolhido, faixa plana 1,40–2,57 m → palete 1,0 m inteiro, livre dos vizinhos */   /* lado de 1,0 m no raio: face do octógono a 2,448 m → palete passa ~5 mm para fora e fica longe do miolo; vizinhos livres */ robotStationAngle: ST.robot, infeedStationAngle: ST.infeed[i], outfeedStationAngle: ST.outfeed, pickStationAngle: 180, direction: 1 },
      robot: { ...old.robot, toolId: tools[old.id] ?? 'GC-01' },
      pickTable: { x: tools[old.id]==='GC-01' ? (i===0?0.25:0.65) : (i===0?-0.09:0.24), z: tz, yaw: 90, approachYaw: Math.PI / 2 },   // garra de cortina entra DE LADO (pelo sul da mesa)
      // DWG: DISPENSER_PALETE_PBR encostado no carrossel, radial à posição de entrada (C01 → pos. 6, C02 → pos. 3)
      // C01 esticado para fora (pedido do usuário): mesma relação da FabricaVirtual (magazine a R+2,95, fim a R+3,95)
      palletInfeed: { id: `TP0${i + 1}-IN`, from: radial(x, z, ST.infeed[i], i === 0 ? 6.6 : 4.45), to: radial(x, z, ST.infeed[i], 2.92), magazineAt: radial(x, z, ST.infeed[i], i === 0 ? 5.6 : 3.75) },
      // DWG: saída pela posição 5 (oeste) num transferidor de corrente até a linha de paletes sob a mesa
      palletOutfeed: { id: `TP0${i + 1}-OUT`, from: { x: x - 2.9, z }, to: { x: WEST.x + 0.6, z }, pickupAt: { x: WEST.x, z } },
      fence: {
        minX: -1.35, maxX: 8.1, minZ: i===1?12.63:z-2.95, maxZ: i===0?12.63:z+2.95, omit:[i===0?'front':'back'],
        door: i === 0 ? { side: 'right', from: 8.6, to: 9.6 } : { side: 'front', from: 1.5, to: 2.5 },   // C01: porta no lado leste (livre), não na frente do magazine
        // aberturas com cortina de luz onde o dispenser/linha de paletes atravessa a cerca
        openings: i === 0
          ? [{ side: 'back', from: -0.6, to: 1.8, kind: 'curtain', sensorRole: 'in' }]
          : [{ side: 'front', from: 2.55, to: 4.15, kind: 'curtain', sensorRole: 'in' }, { side: 'front', from: WEST.x - 0.7, to: WEST.x + 0.7, kind: 'curtain', sensorRole: 'out' }],
      },
      operatorStation: { x: i === 0 ? 2.95 : 5.4, y: 0, z: i === 0 ? z - 3.32 : z + 3.32, yaw: i === 0 ? Math.PI : 0 },
      electricalPanel: null,
      signalTower: { x: 5.2, z: i === 0 ? z - 2.95 : z + 2.95 },
    };
  });
  const R={minX:3,maxX:8.8,minZ:-28.9,maxZ:-26.1};
  L.controlRoom = {width:R.maxX-R.minX,depth:R.maxZ-R.minZ,h:2.9,cx:(R.minX+R.maxX)/2,w:R.maxX-R.minX,x0:R.minX,x1:R.maxX,z0:R.minZ,z1:R.maxZ,Y:VIBRA_MEZZANINE_Y,southDoor:true};
  const avoid=[...L.cells.map(c=>({...c.fence})),...source.machines,...source.manualPalletizing.map(p=>p.pallets),R];
  // Floor equipment keeps all mezzanine columns out of transport and manual work areas.
  for(const c of resolvedVibraConveyors(source)) for(let i=1;i<c.points.length;i++) {
    const a=c.points[i-1],b=c.points[i];
    avoid.push({id:c.id,minX:Math.min(a.x,b.x)-0.65,maxX:Math.max(a.x,b.x)+0.65,minZ:Math.min(a.z,b.z)-0.65,maxZ:Math.max(a.z,b.z)+0.65});
  }
  // linha oeste de paletes (DWG: TDP → rolos → ENVOLVEDORA_FILME → TDP_SAIDA_EMPILHADEIRA) e dispensers
  L.westPalletLine = { x: WEST.x, z0: L.cells[0].carousel.center.z - 0.75, z1: 26.6, wrapZ: 24.3 };   // Rotoplat logo após a cerca do C02; retirada por empilhadeira no fim
  avoid.push({ id: 'TP-OESTE', minX: WEST.x - 0.85, maxX: WEST.x + 0.85, minZ: 8.6, maxZ: 26.9 },
    { id: 'ENV-01', minX: WEST.x - 0.9, maxX: WEST.x + 2.0, minZ: 23.1, maxZ: 25.6 },
    ...L.cells.map((c) => { const m = c.palletInfeed.magazineAt; return { id: `${c.id}-MAG`, minX: m.x - 1.1, maxX: m.x + 1.1, minZ: m.z - 1.1, maxZ: m.z + 1.1 }; }),
    // faixa do transportador de entrada (diagonal): pequenos blocos ao longo do eixo
    ...L.cells.flatMap((c) => { const { from: a, to: b } = c.palletInfeed, n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.6);
      return Array.from({ length: n + 1 }, (_, k) => { const x = a.x + (b.x - a.x) * k / n, z = a.z + (b.z - a.z) * k / n; return { id: `${c.id}-IN`, minX: x - 0.75, maxX: x + 0.75, minZ: z - 0.75, maxZ: z + 0.75 }; }); }));
  L.vibraGroundObstacles=avoid;
  L.vibraRailOpenings=resolvedVibraConveyors(source).flatMap(c=>c.points.slice(1).map((b,i)=>{const a=c.points[i],h=c.width/2+0.08;return {id:c.id,minX:Math.min(a.x,b.x)-h,maxX:Math.max(a.x,b.x)+h,minZ:Math.min(a.z,b.z)-h,maxZ:Math.max(a.z,b.z)+h};}));
  // garra atravessa a borda leste do mezanino: sem guarda-corpo na faixa de giro de cada mesa de pega
  // (passagem MZ-LIGACAO ↔ MZ-E-0: os pisos se encostam e o vão do guarda-corpo é automático; a abertura extra cortava a quina)
  // A garra cruza x=0,62 apenas nas pontes; abertura limitada à largura da ponte + 0,15 m.
  // vãos medidos onde a garra (pega de lado) cruza a borda na altura do corrimão; a área fica cercada nas pontas
  // ponte de cada mesa: a garra (pega de lado, pelo sul) cruza as bordas SUL e LESTE da ponte → sem guarda-corpo nelas
  L.vibraRailOpenings.push(...L.cells.map((c,i)=>({id:`PONTE-GARRA-${i+1}`,minX:0.55,maxX:c.pickTable.x+1.2,minZ:c.pickTable.z-0.7,maxZ:c.pickTable.z+1.0})));
  L.vibraRailOpenings.push({id:'AREA-ROBO-C01',minX:0.62,maxX:0.62,minZ:8.69,maxZ:12.43},{id:'AREA-ROBO-C02',minX:0.62,maxX:0.62,minZ:13.39,maxZ:18.33});
  // Acesso da garra à ponte: remove só o corrimão externo entre o robô e a mesa.
  L.vibraRailOpenings.push(...L.cells.map((c,i)=>({id:`AREA-ROBO-ACESSO-C0${i+1}`,minX:c.pickTable.x+0.95,maxX:c.pickTable.x+1.15,minZ:c.pickTable.z-0.7,maxZ:c.pickTable.z+1.21})));
  L.mezzanine={height:VIBRA_MEZZANINE_Y,walkways:[
    {id:'MZ-ROBOS',name:'Mezanino das mesas',minX:-4.8,maxX:-2.68,minZ:5.6,maxZ:22.9},
    {id:'MZ-DIST',name:'Mezanino da distribuicao',minX:0.3,maxX:9.1,minZ:-28.5,maxZ:-12.7},
    // PASSARELA LESTE: liga o mezanino da distribuição ao dos robôs pelo alto (sem descer nem cruzar as esteiras do piso)
    {id:'MZ-LESTE',name:'Passarela leste',minX:6.7,maxX:7.9,minZ:-12.7,maxZ:5.6},
    {id:'MZ-LIGACAO',name:'Passarela de ligacao',minX:-1.35,maxX:7.9,minZ:4.2,maxZ:5.6},
    {id:'MZ-PATAMAR-ESC01',name:'Patamar da escada dos robos',minX:7.9,maxX:9.2,minZ:-2.2,maxZ:-0.9},
  ],decks:L.cells.map((c,i)=>({id:`MZ-PONTE-${i+1}`,minX:-1.35,maxX:0.62,minZ:c.pickTable.z-0.86,maxZ:c.pickTable.z+0.86,bridge:true})),
  stairs:[
    {id:'ESC-01',minX:8.0,maxX:9.2,minZ:-6.0,maxZ:-2.2,axis:'z',bottom:'min'},   // desce para o NORTE ao lado da passarela leste (longe da parede leste)
    {id:'ESC-04',minX:9.1,maxX:12.9,minZ:-20.4,maxZ:-19.2,axis:'x',bottom:'max'},   // buffers: acesso pelo leste
  ],crossovers:[7.3,19.6].map((zc,i)=>({id:`MZ-TRANS-${i+1}`,axis:'x',x0:-3.4,x1:-0.85,minZ:zc-0.55,maxZ:zc+0.55,rise:1.05,run:0.9}))   /* 2 transposições sobre a L1: norte (chegada da ESC-01) e sul */,barriers:[{at:'z',v:ROBOT_ZONE.minZ,minX:-1.83,maxX:0.6},{at:'z',v:ROBOT_ZONE.maxZ,minX:-1.83,maxX:0.6}],avoid};   /* cercas da ÁREA DO ROBÔ */
  avoid.push(...L.mezzanine.stairs.map(s=>({...s,minX:s.minX-0.4,maxX:s.maxX+0.4,minZ:s.minZ-0.4,maxZ:s.maxZ+0.4})),...source.manualPalletizing.map(p=>({minX:-5.4,maxX:-3.1,minZ:p.laneAt.z-1.6,maxZ:p.laneAt.z+1.6})));
  const eastBands=[5.6,...L.cells.flatMap(c=>[c.pickTable.z-0.86,c.pickTable.z+0.86]),22.9];
  // mezanino a 3,5 m PASSA POR CIMA da célula: sem piso sobre a L1 do corredor (fenda entre MZ-ROBOS e MZ-E), sobre as
  // mesas e as FEEDs (as pontes da mesa saem) — o robô, a mesa e a alimentação ficam como no DWG; guarda-corpo nas bordas
  for(let i=0;i<eastBands.length-1;i+=2) L.mezzanine.walkways.push({id:`MZ-E-${i}`,name:'Passarela das mesas',minX:-1.58,maxX:0.62,minZ:eastBands[i],maxZ:eastBands[i+1],noRails:false});
  // QUINA entre a cerca da área do robô e a ponte da mesa: o piso fechava só a partir da ponte e sobrava um recorte
  // aberto no canto (dava para cair no carrossel) — completa o piso até a cerca, com guarda-corpo contínuo
  // (sem a quina da ponte: as pontes da mesa não existem com o mezanino acima da célula)
  L.mezzanine.decks=[];
  L.mezzanine.walkways.push({id:'MZ-SALA-EXT',name:'Extensão da sala',minX:R.minX,maxX:R.maxX,minZ:R.minZ,maxZ:-28.5,noRails:true,bridge:true});

  // The original transport supports are independent of the observation mezzanine.
  L.conveyorSupportMezzanine = { height: 2.7, walkways: structuredClone(L.mezzanine.walkways), decks: structuredClone(L.mezzanine.decks) };
  // Leave the original conveyors, products and formation tables clear of deck and edge beams.
  L.mezzanine.walkways = L.mezzanine.walkways.flatMap(w => {
    if (w.id === 'MZ-ROBOS') return [{ ...w, maxX: -3.4 }];
    if (w.id === 'MZ-DIST') return [
      { ...w, minX: 6.7 },
      { ...w, id: 'MZ-DIST-N', name: 'Passarela norte', maxX: 6.7, maxZ: -25.7 },
    ];
    if (/^MZ-QUINA-/.test(w.id) || /^MZ-E-/.test(w.id) && !['MZ-E-0','MZ-E-4'].includes(w.id)) return [];
    return [w];
  });
  L.vibraRailOpenings = L.vibraRailOpenings.filter(o => !/^(PONTE-GARRA-|AREA-ROBO-)/.test(o.id));

  L.spawn = { x: 8.6, z: -7.8, lookAt: { x: 8.6, y: 1.5, z: -4.0 } };   // ao pé da escada dos robôs (ESC-01)
  const tp = (id, name, x, z, lx, lz) => ({ id, name, x, y: 0, z, lookAt: { x: lx, z: lz } });
  L.teleportPoints = [
    tp('TP-ENTRADA', 'Entrada / escada dos robôs', 8.6, -7.8, 8.6, -4.0),
    tp('TP-C01', 'Carrossel 01', 2.1, 4.9, 3.34, 9.6),
    tp('TP-C02', 'Carrossel 02', 3.34, 21, 3.34, 15.66),
    {...tp('TP-SALA', 'Sala de software', 8.15, -26.55, 6, -28),y:VIBRA_MEZZANINE_Y},
    {...tp('TP-DIST', 'Distribui\u00e7\u00e3o / 9 pulm\u00f5es', 7.5, -23, 2.29, -18),y:VIBRA_MEZZANINE_Y},
    tp('TP-DOCA', 'Docas', -5.2, -9, -7.5, -12.45),
    tp('TP-MAQUINAS', 'Linhas M1 / M2 / M3', 9.5, -3, 4.05, -4),
    tp('TP-FINAL', 'Sa\u00edda de paletes', 3.0, 27.4, -0.3, 24.3),
    {...tp('TP-MESAS','Mezanino das mesas',-3.65,20.8,0,15),y:VIBRA_MEZZANINE_Y},
    tp('TP-MANUAL','Paletizacao manual',-4.8,19,-5.7,15.9),
  ];
  L.statusDisplays = [];
  L.planOverlay = { width: 34, depth: 54, center: { x: 4, z: 0 }, rotation: 0, opacity: 0.25 };
  L.scaleMarkers = [];
}

/** Vãos no guarda-corpo SÓ onde uma esteira cruza na altura do corrimão (alturas reais da rede montada). */
export function railOpeningsFromLines(lines) {
  const out = [];
  for (const c of lines) {
    let run = null;
    const flush = () => { if (run) out.push(run); run = null; };
    for (let s = 0; s <= c.path.length; s += 0.1) {
      const p = c.path.getPose(Math.min(s, c.path.length)), y = c.topAt(s), h = (c.width ?? 0.55) / 2 + 0.08;
      if (y > VIBRA_MEZZANINE_Y - 0.15 && y < VIBRA_MEZZANINE_Y + 1.4) {
        if (!run) run = { id: c.id, minX: p.x - h, maxX: p.x + h, minZ: p.z - h, maxZ: p.z + h };
        else { run.minX = Math.min(run.minX, p.x - h); run.maxX = Math.max(run.maxX, p.x + h); run.minZ = Math.min(run.minZ, p.z - h); run.maxZ = Math.max(run.maxZ, p.z + h); }
        if (Math.min(run.maxX - run.minX, run.maxZ - run.minZ) > 2 * h + 0.3) { flush(); }   // trecho curvo: retângulos curtos
      } else flush();
    }
    flush();
  }
  return out;
}

export function insideBuilding(x,z,margin=0) {
  const inside=(px,pz)=>{let c=false;const p=buildingFootprint;for(let i=0,j=p.length-1;i<p.length;j=i++) if((p[i].z>pz)!==(p[j].z>pz)&&px<(p[j].x-p[i].x)*(pz-p[i].z)/(p[j].z-p[i].z)+p[i].x)c=!c;return c;};
  return [[-margin,-margin],[margin,-margin],[margin,margin],[-margin,margin]].every(([dx,dz])=>inside(x+dx,z+dz));
}
