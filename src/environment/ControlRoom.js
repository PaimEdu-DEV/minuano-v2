import * as THREE from 'three';
import { cellLayout } from '../config/cellLayout.js';
import { box, boxOn, cyl, beam } from '../scene/Prims.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { SupervisoryData } from '../supervisory/SupervisoryData.js';
import { SupervisoryScreen, SV_W, SV_H } from '../supervisory/SupervisoryScreen.js';

const RT_W = 512, RT_H = 288;          // resolução das câmeras (16:9, reduzida)
const CAM_HZ = 10;                     // atualizações por segundo de cada câmera (no máximo 1 câmera por quadro)
const FONT = "'Segoe UI', Arial, sans-serif";
const T = 0.05;          // recuo das paredes na borda do piso da ampliação
const SILL = 0.9;        // peitoril (chapa clara) sob o vidro
const HEAD = 0.14;       // faixa superior das fachadas (sob a cobertura)
const MOD = 1.2;         // módulo da fachada (vidro entre montantes)
const DOOR_H = 2.15;     // vão livre da porta automática
const FLOOR = 0.053;     // piso elevado técnico (base + placas)
const ROOF = 0.2;        // espessura da cobertura

let glassMat = null;
const glass = () => (glassMat ??= new THREE.MeshStandardMaterial({ name: 'controlGlass', color: 0xd4e4ea, transparent: true, opacity: 0.12, roughness: 0.04, metalness: 0.05, depthWrite: false, side: THREE.DoubleSide }));
const noBake = (m) => { m.userData.noBake = true; return m; };

/**
 * Posição da SALA DE CONTROLE (antes de montar o mezanino): ampliação do mezanino à frente da
 * passarela da linha (MZ-D), no vão entre as duas células mais centrais — fora de cima dos displays,
 * escadas, transposição e IHMs. Acrescenta o piso da sala (sem guarda-corpo próprio: as paredes
 * fecham) e tira o ponto de entrada de baixo do piso da sala.
 */
export function placeControlRoom(L = cellLayout) {
  if (L.vibra) return;
  const R = L.controlRoom, M = L.mezzanine, D = M.walkways.find((w) => w.id === 'MZ-D');
  // displays de status no piso (sob a borda da ampliação): a sala fica num vão livre entre eles,
  // de preferência entre duas células e o mais perto do meio da passarela; se o vão é curto, a sala estreita
  const cellX = L.cells.map((c) => c.carousel.center.x);
  const obst = [...new Set([...cellX, ...L.statusDisplays.filter((s) => s.z > D.maxZ - 1 && s.z < D.maxZ + R.depth).map((s) => s.x)])].sort((a, b) => a - b);
  const mid = (D.minX + D.maxX) / 2;
  const gaps = obst.slice(1).map((x, i) => ({ a: obst[i], b: x, cells: cellX.includes(obst[i]) && cellX.includes(x) }))
    .map((g) => ({ ...g, a: Math.max(g.a, D.minX), b: Math.min(g.b, D.maxX) })).filter((g) => g.b - g.a >= 6.4);
  const best = gaps.sort((p, q) => (q.cells - p.cells) || Math.abs((p.a + p.b) / 2 - mid) - Math.abs((q.a + q.b) / 2 - mid))[0];
  const width = best ? Math.min(R.width, best.b - best.a - 0.8) : R.width;
  let cx = best ? (best.a + best.b) / 2 : mid;
  cx = THREE.MathUtils.clamp(cx, D.minX + width / 2 + 0.4, D.maxX - width / 2 - 0.4);
  Object.assign(R, { cx, w: width, x0: cx - width / 2, x1: cx + width / 2, z0: D.maxZ, z1: D.maxZ + R.depth, Y: M.height });
  if (!M.walkways.some((w) => w.id === 'MZ-SALA')) M.walkways.push({ id: 'MZ-SALA', name: 'SALA DE CONTROLE', minX: R.x0, maxX: R.x1, minZ: R.z0, maxZ: R.z1, noRails: true });
  // início no mezanino, diante da porta da sala, vendo as células e a linha (o piso da entrada fica sob a sala)
  L.spawn = { x: cx + 2.2, y: R.Y, z: D.maxZ - 1.1, lookAt: { x: cx, y: 1.6, z: -3.5 } };
  for (const t of L.teleportPoints) {
    if (t.id === 'TP-ENTRADA') Object.assign(t, { x: R.x1 + 2.6, z: 9.4, lookAt: { x: R.x1 + 1.0, z: -3.0 } });
    if (t.id === 'TP-SALA') Object.assign(t, { x: cx, y: R.Y, z: R.z0 + 0.75, lookAt: { x: cx, z: R.z1 } });
  }
}

/**
 * SALA DE CONTROLE (supervisão) sobre a ampliação do mezanino, com vista para as células: fachada
 * modular (montantes finos escuros, peitoril e faixa superior em chapa clara, vidro), porta automática
 * de vidro para a passarela da linha, cobertura com espessura real, piso elevado em placas, parede de
 * mídia com a TV de 75" do SUPERVISÓRIO e um bloco único 2 × 2 das CÂMERAS da cena, console de operação
 * com monitor central e 2 cadeiras. As câmeras são render targets em resolução reduzida (uma por quadro).
 * Interagir com a TV ou com o monitor central abre o supervisório ampliado (PC/celular: tela cheia;
 * VR: painel grande) — a simulação continua.
 */
export class ControlRoom {
  constructor({ scene, renderer, cells, sorter, simTime, desktop, ui }) {
    this.def = cellLayout.controlRoom;
    Object.assign(this, { scene, renderer, cells, desktop, ui });
    this.root = new THREE.Group();
    this.root.name = 'ControlRoom';
    scene.add(this.root);
    this.data = new SupervisoryData({ cells, sorter, simTime });
    this.screen = new SupervisoryScreen(this.data);
    this.svTex = new THREE.CanvasTexture(this.screen.canvas);
    this.svTex.colorSpace = THREE.SRGBColorSpace;
    this.svTex.anisotropy = 8;
    this.svMat = new THREE.MeshBasicMaterial({ map: this.svTex, toneMapped: false });
    this.camMats = [0, 1, 2, 3].map(() => new THREE.MeshBasicMaterial({ color: 0x111111 }));
    this.timer = 0;
    this.camTimer = 0;
    this.next = 0;
    this.screens = [];      // telas que mostram câmeras (escondidas durante a renderização das câmeras)
    this.buildShell();
    this.buildVideoWall();
    this.buildConsole();
    this.buildCameras();
    // porta ao sul: a sala é GIRADA 180° em torno do centro (antes era espelhada com escala −1, o que invertia as faces —
    // sala piscando —, as telas/textos no VR e o lado da porta)
    if(this.def.southDoor){const d=this.def;this.root.rotation.y=Math.PI;this.root.position.set(2*d.cx,0,d.z0+d.z1);this.doorCenter.set(2*d.cx-this.doorCenter.x,this.doorCenter.y,d.z0+d.z1-this.doorCenter.z);}
    mergeStatic(this.root, { name: 'controlRoom' });
    this.buildOverlay();
    const d = this.def;
    this.center = new THREE.Vector3(d.cx, d.Y + 1.5, (d.z0 + d.z1) / 2);
    this.screen.draw();
  }

  // ─────────────────────────────── arquitetura ───────────────────────────────

  /** Peça de parede ao longo de X (alongX) ou de Z: u = posição ao longo, f = linha da parede. */
  piece(alongX, u, y, len, hh, thick, mat, f, p = this.root) {
    return alongX ? box(p, len, hh, thick, mat, u, y, f) : box(p, thick, hh, len, mat, f, y, u);
  }

  /** Divide [a, b] em módulos iguais de ~MOD. */
  modules(a, b) {
    const n = Math.max(1, Math.round((b - a) / MOD));
    return Array.from({ length: n }, (_, i) => [a + ((b - a) * i) / n, a + ((b - a) * (i + 1)) / n]);
  }

  /**
   * Fachada modular de a até b na linha f: peitoril e faixa superior em chapa clara, vidro, montantes
   * finos escuros. kinds[i]: 'glass' | 'solid' (painel fechado) | 'door' (vão da porta automática).
   */
  facade(a, b, f, alongX, kinds = []) {
    const { Y, h } = this.def;
    const mods = this.modules(a, b), gh = h - HEAD - SILL - 0.05;
    mods.forEach(([p, q], i) => {
      const L = q - p, c = (p + q) / 2, kind = kinds[i] ?? 'glass';
      if (kind === 'glass') {
        this.piece(alongX, c, Y + SILL / 2, L, SILL, 0.05, 'steelPainted', f);                       // peitoril (chapa)
        this.piece(alongX, c, Y + SILL + 0.025, L, 0.05, 0.09, 'steelDark', f);                       // travessa do peitoril
        noBake(this.piece(alongX, c, Y + SILL + 0.05 + gh / 2, L - 0.05, gh, 0.012, glass(), f));
      } else if (kind === 'solid') {
        this.piece(alongX, c, Y + (h - HEAD) / 2, L, h - HEAD, 0.05, 'steelPainted', f);
      } else {
        // porta: verga (caixa do mecanismo da porta automática) e painel acima; soleira de alumínio
        this.piece(alongX, c, Y + DOOR_H + 0.05, L, 0.1, 0.12, 'aluminium', f);
        this.piece(alongX, c, Y + DOOR_H + 0.1 + (h - HEAD - DOOR_H - 0.1) / 2, L, h - HEAD - DOOR_H - 0.1, 0.05, 'steelPainted', f);
        this.piece(alongX, c, Y + (FLOOR + 0.006) / 2, L - 0.05, FLOOR + 0.006, 0.16, 'aluminium', f);   // soleira 6 mm acima das placas (sem face coincidente com o piso)
        this.doorMod = { p, q, f, alongX };
      }
    });
    // montantes entre módulos e faixa superior contínua
    for (const [p] of mods.slice(1)) this.piece(alongX, p, Y + (h - HEAD) / 2, 0.05, h - HEAD, 0.09, 'steelDark', f);
    this.piece(alongX, (a + b) / 2, Y + h - HEAD / 2, b - a, HEAD, 0.08, 'steelPainted', f);   // mais fina que o pilar (100 mm): sem faces coincidentes na quina
    this.piece(alongX, (a + b) / 2, Y + h - HEAD - 0.015, b - a, 0.03, 0.085, 'steelDark', f);
    return mods;
  }

  buildShell() {
    const { x0, x1, z0, z1, Y, h, cx } = this.def, r = this.root;
    const W = x1 - x0, D = z1 - z0, zc = (z0 + z1) / 2;
    const fz = z0 + T, bz = z1 - T, lx = x0 + T, rx = x1 - T;
    // pilares de canto (perfil 100 × 100) apoiados no piso do mezanino
    for (const [x, z] of [[lx, fz], [rx, fz], [lx, bz], [rx, bz]]) boxOn(r, 0.1, h, 0.1, 'steelDark', x, Y, z);
    // frente (para a linha e as células): vidro; porta automática no penúltimo módulo e painel fechado
    // no último (a folha corre por dentro sobre ele); laterais em vidro
    const nF = this.modules(lx, rx).length;
    const kinds = Array.from({ length: nF }, (_, i) => this.def.southDoor ? (i === 0 ? 'door' : i === 1 ? 'solid' : 'glass') : (i === nF - 2 ? 'door' : i === nF - 1 ? 'solid' : 'glass'));
    this.facade(lx, rx, fz, true, this.def.westDoor ? [] : kinds);
    const nL = this.modules(fz, bz).length;
    this.facade(fz, bz, lx, false, this.def.westDoor ? Array.from({length:nL},(_,i)=>i===1?'door':i===2?'solid':'glass') : []);
    this.facade(fz, bz, rx, false);
    // fundo (lado da entrada): chapa metálica por fora, revestimento claro por dentro
    box(r, W - 0.1, h, 0.06, 'cladding', cx, Y + h / 2, bz + 0.005);
    box(r, W - 0.2, h - HEAD, 0.02, 'wallPaint', cx, Y + (h - HEAD) / 2, bz - 0.035);
    // cobertura (laje metálica 20 cm; a face inferior é o forro) com luminárias LED embutidas
    box(r, W + 0.12, ROOF, D + 0.12, 'steelPainted', cx, Y + h + ROOF / 2, zc);
    for (const u of [-2.0, 0, 2.0]) for (const v of [-0.85, 0.85]) {
      if (Math.abs(u) + 0.3 > W / 2 - 0.2) continue;
      box(r, 0.6, 0.012, 0.6, 'lampEmissive', cx + u, Y + h - 0.0075, zc + v, { cast: false, receive: false });
    }
    // piso elevado técnico: base escura e placas de 0,6 m com juntas reais (sem faces coincidentes)
    boxOn(r, W - 0.1, FLOOR - 0.008, D - 0.1, 'steelDark', cx, Y, zc, { cast: false });
    const tx0 = x0 + 0.06, tx1 = x1 - 0.06, tz0 = z0 + 0.06, tz1 = z1 - 0.06;
    for (let x = tx0; x < tx1 - 0.01; x += 0.6) for (let z = tz0; z < tz1 - 0.01; z += 0.6) {
      const w = Math.min(0.6, tx1 - x) - 0.006, d = Math.min(0.6, tz1 - z) - 0.006;
      boxOn(r, w, 0.008, d, 'steelPainted', x + w / 2 + 0.003, Y + FLOOR - 0.008, z + d / 2 + 0.003, { cast: false });
    }
    // identidade Teknike: parede do fundo por fora (vista da entrada) e painel fechado da frente (vista da linha)
    const logoB = labelAtlas.imagePlane(2.2, 0.64, 'logo:roomBack', 'logoFull', { bg: '#e4e7ea', pad: 0.05 });
    logoB.position.set(cx, Y + 1.5, bz + 0.04);
    r.add(logoB);
    const m = this.doorMod, solid = this.def.southDoor ? [m.q, this.modules(lx,rx)[1][1]] : [m.q, rx];
    if (!this.def.westDoor) this.doorSign((solid[0] + solid[1]) / 2, Y + 1.75, fz - 0.025, Math.min(0.95, solid[1] - solid[0] - 0.12));
    this.buildDoor();
    // colisão sobre o mezanino (fachadas; o vão da porta fica livre)
    const C = (a, b, c, d) => {const S=this.def.southDoor,fx=x=>S?2*cx-x:x,fz=z=>S?z0+z1-z:z;colliders.addSegment(fx(a), fz(b), fx(c), fz(d), 0.12, { tag: 'controlRoom', level: 'mezz' });};
    if (this.def.westDoor) { C(lx,fz,rx,fz); C(lx,fz,lx,m.p); C(lx,m.q,lx,bz); }
    else { C(lx,fz,m.p,fz); C(m.q,fz,rx,fz); C(lx,fz,lx,bz); }
    C(rx, fz, rx, bz); C(lx, bz, rx, bz);
  }

  /** Faixa "OPERAÇÃO ASSISTIDA" logo acima do bloco das câmeras (de frente para quem olha as telas). */
  assistSign(blk, w, yTop) {
    const h = 0.085, c = document.createElement('canvas');
    c.width = 1024;
    c.height = Math.round((1024 * h) / w);
    const g = c.getContext('2d'), H = c.height;
    g.fillStyle = '#1b2026';
    g.fillRect(0, 0, 1024, H);
    g.fillStyle = '#2fcf5c';
    g.beginPath(); g.arc(H * 0.55, H / 2, H * 0.17, 0, Math.PI * 2); g.fill();   // sinal "ao vivo"
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.font = `700 ${Math.round(H * 0.46)}px ${FONT}`;
    g.fillText('OPERAÇÃO ASSISTIDA', H * 0.95, H * 0.52);
    const x = H * 0.95 + g.measureText('OPERAÇÃO ASSISTIDA').width + 26;
    g.fillStyle = '#9aa6b2';
    g.font = `500 ${Math.round(H * 0.3)}px ${FONT}`;
    g.fillText('monitoramento por câmeras', x, H * 0.54);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    const p = noBake(new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, toneMapped: false })));
    p.position.set(0, yTop + 0.012 + h / 2, 0.004);
    blk.add(p);
  }

  /** Placa da porta (no painel fechado, lado da passarela): ícone Teknike + "Centro de Controle Operacional". */
  doorSign(x, y, z, w) {
    const h = 0.24, c = document.createElement('canvas');
    c.width = 1024;
    c.height = Math.round((1024 * h) / w);
    const g = c.getContext('2d'), H = c.height;
    g.fillStyle = '#23282f';
    g.fillRect(0, 0, 1024, H);
    g.fillStyle = '#2fcf5c';
    g.fillRect(0, 0, 10, H);                                     // filete verde na borda
    const icon = labelAtlas.images?.get('logoIcon'), ih = H * 0.62;
    if (icon) g.drawImage(icon, 46, (H - ih) / 2, (ih * icon.width) / icon.height, ih);
    const tx = 46 + (icon ? (ih * icon.width) / icon.height + 34 : 0);
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    let fs = Math.round(H * 0.34);
    do g.font = `600 ${fs}px ${FONT}`; while (g.measureText('Centro de Controle Operacional').width > 1024 - tx - 28 && --fs > 10);   // cabe na placa
    g.fillText('Centro de Controle Operacional', tx, H * 0.43);
    g.fillStyle = '#9aa6b2';
    g.font = `500 ${Math.round(H * 0.15)}px ${FONT}`;
    g.fillText('Supervisão e controle da produção', tx, H * 0.74);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    // a sala com porta ao sul é ESPELHADA em Z (root.scale.z = −1): o lado de fora continua sendo −Z local
    box(this.root, w, h, 0.012, 'steelDark', x, y, z - 0.02);   // chapa da placa (espessura)
    const p = noBake(new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide })));
    p.position.set(x, y, z - 0.028);   // à frente da chapa (nunca coplanar com o painel)
    p.rotation.y = Math.PI;
    this.root.add(p);
  }

  /** Folha da porta automática (vidro com quadro de alumínio): abre sozinha quando alguém se aproxima. */
  buildDoor() {
    const { Y } = this.def, m = this.doorMod, w = m.q - m.p, hh = DOOR_H - 0.02;
    const g = new THREE.Group();
    g.userData.noBake = true;
    g.userData.dynamic = true;
    if (m.alongX) g.position.set((m.p+m.q)/2,Y+FLOOR+hh/2,m.f+0.075);
    else { g.position.set(m.f+0.075,Y+FLOOR+hh/2,(m.p+m.q)/2); g.rotation.y=-Math.PI/2; }
    this.root.add(g);
    box(g, w - 0.04, hh - 0.06, 0.01, glass(), 0, 0, 0);
    for (const s of [-1, 1]) {
      box(g, 0.04, hh, 0.04, 'aluminium', s * (w / 2 - 0.02), 0, 0);
      box(g, w, 0.05, 0.04, 'aluminium', 0, s * (hh / 2 - 0.025), 0);
    }
    box(g, 0.025, 0.45, 0.03, 'steelDark', -w / 2 + 0.1, -0.05, 0.04);   // puxador na borda que fecha (a folha corre para +X), lado de dentro
    this.door = { g, axis: m.alongX ? 'x' : 'z', x0: m.alongX ? g.position.x : g.position.z, travel: (w - 0.06), open: 0 };
    this.doorCenter = m.alongX ? new THREE.Vector3((m.p+m.q)/2,Y,m.f) : new THREE.Vector3(m.f,Y,(m.p+m.q)/2);
  }

  /** Abre a porta com o observador a menos de 2,4 m do vão (no nível do mezanino). */
  updateDoor(dt) {
    const d = this.door;
    if (!d || !this.viewerPos) return;
    const p = this.viewerPos, c = this.doorCenter;
    const near = Math.hypot(p.x - c.x, p.z - c.z) < 2.4 && p.y > c.y - 0.5 && p.y < c.y + 3;
    const t = near ? 1 : 0;
    if (d.open === t) return;
    d.open = THREE.MathUtils.clamp(d.open + Math.sign(t - d.open) * dt * 1.6, 0, 1);
    d.g.position[d.axis] = d.x0 + d.travel * THREE.MathUtils.smoothstep(d.open, 0, 1);
  }

  /** Monitor voltado para −Z, face frontal em (x, y, z): moldura fina, tampa traseira e tela (textura). */
  monitor(x, y, z, sw, sh, material, { bezel = 0.012, depth = 0.04, back = true, parent = this.root } = {}) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = Math.PI;
    parent.add(g);
    box(g, sw + 2 * bezel, sh + 2 * bezel, depth * 0.4, 'plasticBlack', 0, 0, -depth * 0.2);
    if (back) box(g, sw * 0.6, sh * 0.55, depth * 0.6, 'plasticBlack', 0, 0, -depth * 0.4 - depth * 0.3);
    const scr = noBake(new THREE.Mesh(new THREE.PlaneGeometry(sw, sh), material));
    scr.position.z = 0.002;
    g.add(scr);
    return { g, scr };
  }

  /**
   * Parede de mídia: painel de fundo escuro com trilhos; TV de 75" do SUPERVISÓRIO (principal, à
   * esquerda do eixo) e um BLOCO ÚNICO 2 × 2 das câmeras (moldura comum) à direita, alinhados ao centro.
   */
  buildVideoWall() {
    const { cx, z1, Y } = this.def, r = this.root, bz = z1 - T;
    const zl = bz - 0.045, zb = zl - 0.03, zr = zb - 0.04;   // revestimento, painel de fundo e trilhos
    const yc = Y + FLOOR + 1.78, TVW = this.def.w<4?1.4:1.65, TVH = this.def.w<4?0.79:0.93, CW = this.def.w<4?0.45:0.535, CH = this.def.w<4?0.253:0.3, gap = 0.012;
    const blockW = 2 * CW + gap + 0.03, total = TVW + 0.03 + 0.16 + blockW;
    const tvX = cx - total / 2 + (TVW + 0.03) / 2, blX = cx + total / 2 - blockW / 2;
    box(r, total + 0.5, 1.5, 0.03, 'steelDark', cx, yc, zl - 0.015);                   // painel de fundo da mídia
    for (const y of [yc - 0.25, yc + 0.25]) for (const [ux, uw] of [[tvX, TVW - 0.3], [blX, blockW - 0.2]]) box(r, uw, 0.05, 0.04, 'aluminium', ux, y, zb - 0.02);   // trilhos só atrás das telas
    box(r, 0.06, yc - TVH / 2 - Y - FLOOR, 0.03, 'steelPainted', tvX - TVW / 2 - 0.12, Y + FLOOR + (yc - TVH / 2 - Y - FLOOR) / 2, zl - 0.03, { cast: false });   // calha de cabos até o piso
    this.tv = this.monitor(tvX, yc, zr - 0.05, TVW, TVH, this.svMat, { bezel: 0.015, depth: 0.05 });
    // bloco de câmeras: moldura única e 4 telas
    const blk = new THREE.Group();
    blk.position.set(blX, yc, zr - 0.05);
    blk.rotation.y = Math.PI;
    r.add(blk);
    box(blk, blockW, 2 * CH + gap + 0.03, 0.05, 'plasticBlack', 0, 0, -0.025);
    this.assistSign(blk, blockW, CH + gap / 2 + 0.015);
    this.camMonitors = [0, 1, 2, 3].map((i) => {
      const sx = (i % 2 ? 1 : -1) * (CW + gap) / 2, sy = (i < 2 ? 1 : -1) * (CH + gap) / 2;
      const scr = noBake(new THREE.Mesh(new THREE.PlaneGeometry(CW, CH), this.camMats[i]));
      scr.position.set(sx, sy, 0.002);
      blk.add(scr);
      this.screens.push(scr);
      // identificação discreta da câmera (canto superior esquerdo de cada tela)
      const c = document.createElement('canvas');
      c.width = 512; c.height = 40;
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      const lbl = noBake(new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.021), new THREE.MeshBasicMaterial({ map: t, transparent: true, toneMapped: false })));
      lbl.position.set(sx - CW / 2 + 0.14, sy + CH / 2 - 0.016, 0.004);
      blk.add(lbl);
      return { scr, label: { g: c.getContext('2d'), tex: t, sig: null } };
    });
    // painel ampliado para o VR (diante da parede de mídia) — só aparece quando aberto
    this.vrBig = noBake(new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6 * (SV_H / SV_W)), this.svMat));
    this.vrBig.position.set(cx, yc, zr - 0.5);
    this.vrBig.rotation.y = Math.PI;
    this.vrBig.visible = false;
    this.root.add(this.vrBig);
    new Interactable({
      id: 'SV-VR', name: 'SUPERVISÓRIO AMPLIADO', kind: 'hmi', parent: this.vrBig, size: [2.6, 1.46, 0.02], hint: 'trocar célula', interactRange: 6,
      onInteract: () => { if (!this.vrOpen) return false; this.screen.cycle(); this.redraw(); return true; },
    });
    this.info = () => ({ title: 'SUPERVISÓRIO · SALA DE CONTROLE', status: ctx.state.state === SystemState.RUNNING ? 'OPERANDO' : ctx.state.state, statusColor: '#4c9dff',
      rows: [['CAIXAS', String(this.data.all.boxes)], ['PALLETS', String(this.data.all.pallets)], ['DADOS', 'simulação (demonstração)']], footer: '[E] / gatilho: abrir ampliado' });
    new Interactable({ id: 'SV-TV', name: 'SUPERVISÓRIO', kind: 'hmi', parent: this.tv.g, size: [TVW + 0.03, TVH + 0.03, 0.04], offset: [0, 0, 0.01], hint: 'abrir supervisório', interactRange: 5, panelOffset: [0, 0.75, 0.2], getInfo: this.info, onInteract: () => { this.open(); return true; } });
    this.mediaZ = zr - 0.05;
  }

  /** Console de operação: tampo, gaveteiros, painel de fundo, passa-cabos, monitor central de 32", 2 cadeiras. */
  buildConsole() {
    const { cx, Y } = this.def, r = this.root, yf = Y + FLOOR;
    const L = this.def.southDoor ? 3.6 : 3.0, Dp = this.def.southDoor ? 0.6 : 0.8, top = yf + 0.74, zb = this.mediaZ - (this.def.southDoor ? 0.35 : 1.45), zc = zb - Dp / 2;
    box(r, L, 0.04, Dp, 'steelDark', cx, top - 0.02, zc);                                         // tampo (laminado escuro fosco)
    cyl(r, 0.02, L, 'plasticBlack', cx, top - 0.02, zc - Dp / 2, { rz: Math.PI / 2, segments: 12 });   // borda frontal arredondada
    for (const s of [-1, 1]) {
      const px = cx + s * (L / 2 - 0.25);
      boxOn(r, 0.48, top - 0.04 - yf - 0.08, Dp - 0.06, 'steelPainted', px, yf + 0.08, zc);      // gaveteiro
      boxOn(r, 0.44, 0.08, Dp - 0.1, 'steelDark', px, yf, zc);                                   // rodapé recuado
      for (const k of [1, 2]) box(r, 0.4, 0.006, 0.006, 'steelDark', px, yf + 0.08 + k * 0.21, zc - Dp / 2 + 0.024, { cast: false });   // frisos das gavetas
    }
    box(r, L - 1.0, 0.42, 0.025, 'steelPainted', cx, top - 0.25, zb - 0.06);                    // painel de fundo (entre gaveteiros)
    box(r, L, 0.08, 0.1, 'steelDark', cx, top + 0.04, zb - 0.05);                                 // canal passa-cabos traseiro
    // monitor central de 32" (supervisório) em coluna com braço, cabo descendo para o canal
    const mz = zb - 0.24, my = top + 0.31;   // monitor baixo: não cobre a TV para quem está sentado
    cyl(r, 0.022, my - top - 0.06, 'aluminium', cx, top + 0.08 + (my - top - 0.06) / 2, zb - 0.05, { segments: 14 });
    this.station = this.monitor(cx, my, mz, 0.71, 0.4, this.svMat, { depth: 0.045 });
    if(this.def.southDoor)for(const dx of [-1.05,1.05])this.monitor(cx+dx,my,mz,0.58,0.33,this.camMats[dx<0?0:1],{depth:0.04});
    beam(r, new THREE.Vector3(cx, my, zb - 0.05), new THREE.Vector3(cx, my, mz + 0.045), 0.035, 0.035, 'aluminium');
    cyl(r, 0.006, my - 0.11 - (top + 0.08), 'cable', cx + 0.05, (my - 0.11 + top + 0.08) / 2, mz + 0.05, { segments: 6 });
    // periféricos
    box(r, 0.44, 0.02, 0.14, 'plasticBlack', cx, top + 0.01, zc - 0.1);
    box(r, 0.24, 0.003, 0.2, 'plasticGray', cx + 0.38, top + 0.0015, zc - 0.1, { cast: false });
    box(r, 0.06, 0.025, 0.1, 'plasticBlack', cx + 0.38, top + 0.015, zc - 0.1);
    box(r, 0.2, 0.06, 0.18, 'plasticBlack', cx - 0.95, top + 0.03, zc + 0.12, { rx: -0.25 });     // telefone de rádio
    for (const u of (this.def.southDoor ? [-1.05,1.05] : [-0.75, 0.75])) this.chair(cx + u, yf, zc - Dp / 2 - 0.42);
    const deskZ=this.def.southDoor?this.def.z0+this.def.z1-zc:zc;
    colliders.addRect(cx - L / 2, deskZ - Dp / 2, cx + L / 2, deskZ + Dp / 2, { tag: 'controlDesk', level: 'mezz' });
    new Interactable({ id: 'SV-EST', name: 'SUPERVISÓRIO', kind: 'hmi', parent: this.station.g, size: [0.73, 0.42, 0.04], offset: [0, 0, 0.01], hint: 'abrir supervisório', interactRange: 4, panelOffset: [0, 0.5, 0.2], getInfo: this.info, onInteract: () => { this.open(); return true; } });
  }

  /** Cadeira de operador (base 5 pés com rodízios, coluna a gás, assento, encosto e braços), voltada para +Z. */
  chair(x, y, z) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    this.root.add(g);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      box(g, 0.29, 0.03, 0.045, 'plasticBlack', ca * 0.15, 0.085, sa * 0.15, { ry: -a });
      cyl(g, 0.025, 0.04, 'plasticGray', ca * 0.29, 0.03, sa * 0.29, { rx: Math.PI / 2, ry: -a, segments: 10 });
    }
    cyl(g, 0.05, 0.08, 'plasticBlack', 0, 0.12, 0, { segments: 12 });
    cyl(g, 0.022, 0.3, 'aluminium', 0, 0.3, 0, { segments: 10 });
    box(g, 0.48, 0.05, 0.46, 'plasticBlack', 0, 0.47, 0);
    box(g, 0.46, 0.04, 0.44, 'plasticGray', 0, 0.515, 0);
    box(g, 0.06, 0.34, 0.03, 'plasticBlack', 0, 0.63, -0.23);
    box(g, 0.46, 0.5, 0.06, 'plasticBlack', 0, 0.99, -0.26, { rx: -0.1 });
    box(g, 0.42, 0.44, 0.03, 'plasticGray', 0, 0.99, -0.22, { rx: -0.1 });
    for (const s of [-1, 1]) {
      box(g, 0.03, 0.2, 0.03, 'plasticBlack', s * 0.25, 0.6, -0.02);
      box(g, 0.07, 0.025, 0.24, 'plasticBlack', s * 0.25, 0.71, 0.0);
    }
  }

  // ─────────────────────────────── câmeras ───────────────────────────────

  buildCameras() {
    const c0 = this.cells[0], cN = this.cells[this.cells.length - 1];
    const p0 = c0.def.carousel.center, pN = cN.def.carousel.center, mid = (p0.x + pN.x) / 2;
    const views = [
      { name: 'VISÃO GERAL · CÉLULAS', pos: [p0.x + 7.5, 6.6, 7.2], at: [mid, 0.8, p0.z - 0.5], cell: null },
      { name: `ROBÔ E GARRA · ${c0.name}`, pos: [p0.x + 4.4, 4.9, p0.z + 3.0], at: [p0.x - 0.2, 2.4, p0.z + 0.3], cell: c0 },
      { name: `CARROSSEL · ${cN.name}`, pos: [pN.x - 3.6, 4.4, pN.z + 3.4], at: [pN.x, 0.5, pN.z], cell: cN },
      { name: 'DISTRIBUIÇÃO E EXPEDIÇÃO', pos: [9, 8, -10], at: [2, 0.85, -20], cell: null },
    ];
    this.cams = views.map((v, i) => {
      const cam = new THREE.PerspectiveCamera(52, RT_W / RT_H, 0.1, 120);
      cam.position.set(...v.pos);
      cam.lookAt(...v.at);
      cam.updateMatrixWorld();
      const rt = new THREE.WebGLRenderTarget(RT_W, RT_H, { colorSpace: THREE.SRGBColorSpace, depthBuffer: true });
      rt.texture.colorSpace = THREE.SRGBColorSpace;
      this.camMats[i].map = rt.texture;
      this.camMats[i].color.set(0xffffff);
      this.camMats[i].needsUpdate = true;
      return { ...v, cam, rt, id: `CAM ${String(i + 1).padStart(2, '0')}` };
    });
  }

  /** Renderiza UMA câmera (rodízio) antes do quadro principal; pula se o observador está longe da sala. */
  renderCameras(viewer, dt, inVR, lite = inVR) {
    const R = this.renderer;
    this.camTimer -= dt;
    if (R.clippingPlanes.length) return;
    viewer.getWorldPosition(_v);
    if (_v.distanceTo(this.center) > (lite ? 6 : 34)) { this._feedsVisible = false; return; }
    const mono = this._feedMono ??= [viewer];
    mono[0] = viewer;
    const cameras = inVR && R.xr.isPresenting ? R.xr.getCamera().cameras : mono;
    const frustum = this._feedFrustum ??= new THREE.Frustum();
    const projection = this._feedProjection ??= new THREE.Matrix4();
    let visible = cameras.length === 0;
    for (const camera of cameras) {
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projection);
      for (const screen of this.screens) if (screen.visible && frustum.intersectsObject(screen)) { visible = true; break; }
      if (visible) break;
    }
    if (!visible) { this._feedsVisible = false; return; }
    const first = !this._feedsVisible;
    this._feedsVisible = true;
    if (this.camTimer > 0 && !first) return;
    // VR / celular: uma câmera a cada 0,5 s (cada uma é uma renderização inteira da fábrica — causava os trancos)
    this.camTimer = lite ? 0.5 : 1 / (CAM_HZ * this.cams.length);
    const xr = R.xr.enabled, prev = R.getRenderTarget(), au = R.shadowMap.autoUpdate;
    for (const s of this.screens) s.visible = false;   // sem a própria tela na imagem (sem realimentação)
    this.vrBig.visible = false;
    R.xr.enabled = false;
    R.shadowMap.autoUpdate = false;
    try {
      for (let i = 0; i < (first ? this.cams.length : 1); i++) {
        const c = this.cams[this.next];
        this.next = (this.next + 1) % this.cams.length;
        R.setRenderTarget(c.rt);
        R.render(this.scene, c.cam);
      }
    } finally {
      R.setRenderTarget(prev);
      R.xr.enabled = xr;
      R.shadowMap.autoUpdate = au;
      for (const s of this.screens) s.visible = true;
      this.vrBig.visible = !!this.vrOpen;
    }
  }

  drawLabels() {
    const s = ctx.state.state;
    this.camMonitors.forEach((m, i) => {
      const c = this.cams[i], bad = s === SystemState.EMERGENCY_STOP || s === SystemState.FAULT || !!c.cell?.estopLatched;
      const run = s === SystemState.RUNNING && !bad;
      const sig = `${bad}|${run}`;
      if (sig === m.label.sig) return;
      m.label.sig = sig;
      const g = m.label.g;
      g.clearRect(0, 0, 512, 40);
      g.fillStyle = 'rgba(12,16,22,0.62)';
      g.fillRect(0, 0, 512, 40);
      g.fillStyle = bad ? '#ff5a52' : run ? '#3ddc84' : '#f0b429';
      g.beginPath(); g.arc(20, 20, 8, 0, Math.PI * 2); g.fill();
      g.font = `600 22px ${FONT}`;
      g.fillStyle = '#ffffff';
      g.textBaseline = 'middle';
      g.fillText(`${c.id} · ${c.name}`, 38, 21);
      m.label.tex.needsUpdate = true;
    });
  }

  // ─────────────────────────────── supervisório ───────────────────────────────

  update(dt, inVR) {
    this.data.update();
    this.drawLabels();
    this.updateDoor(dt);
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = this.overlayOpen || this.vrOpen ? 0.5 : this.lite ? 2 : 1;
    // longe da sala: não redesenha (economia), mas os dados continuam sendo coletados
    if (!this.overlayOpen && this.viewerFar) return;
    this.redraw();
    if (this.vrOpen && inVR && this.viewerDist > 6) this.setVR(false);
  }

  /** Distância do observador (economiza redesenhos / fecha o painel do VR ao sair da sala). */
  track(viewer) {
    viewer.getWorldPosition(_v);
    (this.viewerPos ??= new THREE.Vector3()).copy(_v).setY(_v.y - 1.6);   // altura dos pés (aprox.)
    this.viewerDist = _v.distanceTo(this.center);
    this.viewerFar = this.viewerDist > (this.lite ? 8 : 40);   // celular / VR: supervisório só redesenha perto
  }

  redraw() {
    this.screen.draw();
    this.svTex.needsUpdate = true;
  }

  open() {
    const camera=this.renderer.xr.isPresenting ? this.renderer.xr.getCamera(this.desktop.camera) : this.desktop.camera;
    const p=camera.getWorldPosition(new THREE.Vector3()),d=this.def;
    if(p.x<=d.x0+0.05||p.x>=d.x1-0.05||p.z<=d.z0+0.05||p.z>=d.z1-0.05||p.y<d.Y||p.y>d.Y+d.h)return;
    if (this.renderer.xr.isPresenting) return this.setVR(!this.vrOpen);
    if (this.overlayOpen) return;
    this.overlayOpen = true;
    this.ui.showMenu(false);
    this.desktop.setEnabled(false);
    this.stage.appendChild(this.screen.canvas);
    this.overlay.classList.add('open');
    this.openedAt = performance.now();
    this.redraw();
  }

  /** relock: volta direto para a fábrica (botão / E); sem relock (Esc): menu aberto com o cursor livre. */
  close(relock = true) {
    if (!this.overlayOpen) return;
    this.overlayOpen = false;
    this.overlay.classList.remove('open');
    this.screen.canvas.remove();
    this.desktop.setEnabled(true);
    if (relock) this.desktop.lock();
    else this.ui.showMenu(true);
  }

  setVR(on) {
    this.vrOpen = on;
    this.vrBig.visible = on;
    this.timer = 0;
  }

  buildOverlay() {
    const o = document.createElement('div');
    o.id = 'sv-view';
    o.innerHTML = `<div class="sv-top"><img src="/brand/teknike-logo.png" alt="Teknike" /><span class="sv-t">Supervisório · Sala de controle</span><span class="sv-demo">Demonstração · dados da simulação · abas ou ← → para ver cada célula</span><button type="button">Voltar à fábrica <kbd>E</kbd></button></div><div class="sv-stage"></div>`;
    document.body.appendChild(o);
    this.overlay = o;
    this.stage = o.querySelector('.sv-stage');
    o.querySelector('button').addEventListener('click', () => this.close(true));
    // abas por célula: clique no canvas (coordenadas da tela 1920×1080)
    this.screen.canvas.addEventListener('click', (e) => {
      if (!this.overlayOpen) return;
      const b = this.screen.canvas.getBoundingClientRect();
      if (this.screen.hit(((e.clientX - b.left) / b.width) * SV_W, ((e.clientY - b.top) / b.height) * SV_H)) this.redraw();
    });
    // Esc: fecha com o cursor livre (menu); E: volta para a fábrica; ← →: troca a aba
    window.addEventListener('keydown', (e) => {
      if (!this.overlayOpen || performance.now() - this.openedAt < 300) return;
      if (e.code === 'Escape') { e.preventDefault(); this.close(false); }
      else if (e.code === 'KeyE') { e.preventDefault(); this.close(true); }
      else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') { this.screen.cycle(e.code === 'ArrowRight' ? 1 : -1); this.redraw(); }
    });
  }
}

const _v = new THREE.Vector3();
