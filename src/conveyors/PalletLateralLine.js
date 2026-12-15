import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { box, boxOn, cyl, V } from '../scene/Prims.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { tween, ease } from '../animation/Tween.js';
import { ctx } from '../systems/AppContext.js';

const PCC = industrialConfig.palletConveyor;
const W = 1.36;          // aceita o palete em qualquer orientação (1,20 / 1,00 m)
const PITCH = 1.4;       // espaçamento mínimo entre paletes na linha
const TT_R = 0.95;       // raio da mesa giratória da envolvedora
const WRAP_TIME = 11;    // ciclo de envolvimento (s)
const WRAP_TURNS = 4;    // voltas da mesa por ciclo

const BAND = 0.5;        // largura da faixa de filme (m) — passo da espiral
/**
 * Filme stretch: textura de faixas sobrepostas em espiral (bordas mais opacas onde as camadas se
 * cruzam), vincos e reflexos — translúcido, a carga aparece por trás.
 */
let filmMat = null;
function film() {
  if (!filmMat) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(225,236,244,0.30)';
    g.fillRect(0, 0, 256, 256);
    // sobreposição das voltas (faixa da espiral) — borda mais densa
    for (let k = -1; k < 3; k++) {
      const y = k * 128;
      g.fillStyle = 'rgba(235,243,250,0.22)';
      g.beginPath(); g.moveTo(0, y + 40); g.lineTo(256, y); g.lineTo(256, y + 26); g.lineTo(0, y + 66); g.fill();
      g.strokeStyle = 'rgba(250,252,255,0.55)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, y + 40); g.lineTo(256, y); g.stroke();
    }
    // vincos e reflexos verticais (filme esticado)
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * 256, a = 0.05 + Math.random() * 0.12;
      g.fillStyle = `rgba(255,255,255,${a})`;
      g.fillRect(x, 0, 1 + Math.random() * 3, 256);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    filmMat = new THREE.MeshStandardMaterial({
      name: 'stretchFilm', map: t, color: 0xffffff, roughness: 0.12, metalness: 0.1,
      transparent: true, opacity: 1, depthWrite: false, side: THREE.DoubleSide,
    });
  }
  return filmMat;
}

/** Laterais do filme em volta da carga (sem tampa), de y0 a y1 — UV em metros (perímetro × altura). */
function filmSides(geo, hx, hz, y0, y1) {
  const P = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz], [-hx, -hz]];
  const pos = [], uv = [];
  let u = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, az] = P[i], [bx, bz] = P[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const q = [[ax, y0, az, u, y0], [bx, y0, bz, u + len, y0], [bx, y1, bz, u + len, y1], [ax, y1, az, u, y1]];
    for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(q[k][0], q[k][1], q[k][2]); uv.push(q[k][3] / 1.1, q[k][4] / BAND); }
    u += len;
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

/**
 * SAÍDA LATERAL DOS PALETES — transportador de corrente pesado ao longo do fundo das células.
 * O palete completo sai da estação de saída do carrossel, entra na linha pelo módulo de
 * transferência da sua célula e ANDA PARA O LADO até a ENVOLVEDORA: entra na MESA GIRATÓRIA
 * (esteira própria), gira enquanto o carro do mastro sobe e desce aplicando o FILME STRETCH e
 * segue pela ESTEIRA DE SAÍDA até o fim da linha, de onde é retirado (empilhadeira) e some.
 */
export class PalletLateralLine {
  constructor({ def, parent, top }) {
    this.def = def;
    this.id = def.id;
    this.name = def.name;
    this.top = top;
    this.z = def.z;
    this.x0 = def.x0;
    this.x1 = def.x1;
    this.items = [];          // { pallet, x, wrapped, wrapping, moving }
    this.removed = 0;
    this.wrappedCount = 0;
    this.transfers = {};      // cellId → { x, sensor }
    this.root = new THREE.Group();
    this.root.name = `PalletLateralLine:${def.id}`;
    parent.add(this.root);

    // trechos: corrente (x0 → entrada da envolvedora) · mesa giratória (wrapX) · roletes de saída (→ x1)
    this.wrapX = def.wrapX;
    this.endX = Math.min(...def.finalSlots);           // parada no fim da esteira de saída
    const chainEnd = this.wrapX + TT_R + 0.05;
    const L = this.x0 - chainEnd;
    const g = this.chainSection(chainEnd, this.x0, top, def.id);
    this.group = g;

    this.buildWrapper(top);
    // esteira de SAÍDA: mesma corrente (trilho) da linha, da mesa giratória até o fim da linha
    this.chainSection(this.x1, this.wrapX - TT_R - 0.05, top, `${def.id}-saida`, false);
    // sensor do fim da esteira de saída (paletes prontos)
    const ex = new THREE.Group();
    ex.position.set((this.endX + this.wrapX - TT_R) / 2, 0, this.z);
    this.root.add(ex);
    this.endSensor = new IndustrialSensor({
      id: `S61${def.sfx ?? ''}`, type: 'pallet', parent: ex, description: 'Palete envolvido no fim da esteira de saída',
      position: V(this.endX - ex.position.x, top + 0.12, W / 2 + 0.08), yaw: Math.PI / 2, mount: { drop: 0.14, reach: 0.05 },
    });

    colliders.addRect(this.x1 - 0.1, this.z - W / 2 - 0.2, this.x0 + 0.1, this.z + W / 2 + 0.2, { tag: def.id });

    this.interactable = new Interactable({
      id: def.id, name: def.name, kind: 'conveyor', parent: g, size: [L, 0.5, W], offset: [0, top - 0.2, 0], panelOffset: [0, 1.9, 0],
      getInfo: () => ({
        title: def.name,
        status: this.items.some((it) => it.moving) ? 'TRANSPORTANDO' : 'AGUARDANDO',
        statusColor: this.items.some((it) => it.moving) ? '#33d17a' : '#9aa3ab',
        rows: [
          ['SENTIDO', 'LATERAL → ENVOLVEDORA → SAÍDA'],
          ['PALETES NA LINHA', String(this.items.length)],
          ['ENVOLVIDOS', String(this.wrappedCount)],
          ['RETIRADOS', String(this.removed)],
        ],
      }),
    });
  }

  /** Trecho de transportador de CORRENTE pesado (longarinas, 2 correntes, pés) entre xa < xb. */
  chainSection(xa, xb, top, name, motor = true) {
    const L = xb - xa;
    const g = new THREE.Group();
    g.position.set((xa + xb) / 2, 0, this.z);
    this.root.add(g);
    for (const s of [-1, 1]) {
      box(g, L, 0.16, 0.05, 'steelDark', 0, top - 0.1, s * (W / 2 + 0.03));
      // 2 correntes de arraste
      box(g, L, 0.03, 0.06, 'chain', 0, top - 0.015, s * (W / 2 - 0.22));
    }
    box(g, L - 0.1, 0.12, 0.06, 'safetyYellow', 0, top - 0.08, W / 2 + 0.09);
    const n = Math.max(1, Math.round(L / 1.2));
    for (let i = 0; i <= n; i++) {
      const x = -L / 2 + 0.1 + ((L - 0.2) * i) / n;
      for (const s of [-1, 1]) {
        boxOn(g, 0.06, top - 0.18, 0.06, 'steelDark', x, 0, s * (W / 2 + 0.03));
        boxOn(g, 0.14, 0.01, 0.14, 'galvanized', x, 0, s * (W / 2 + 0.03), { cast: false });
      }
      box(g, 0.04, 0.04, W, 'steelDark', x, 0.12, 0);
    }
    if (motor) {
      box(g, 0.22, 0.2, 0.18, 'motorGray', L / 2 - 0.3, top - 0.2, W / 2 + 0.145);
      cyl(g, 0.08, 0.28, 'motorGray', L / 2 - 0.3, top - 0.2, W / 2 + 0.375, { rx: Math.PI / 2 });
    } else {
      box(g, 0.03, 0.2, W, 'steelDark', -L / 2 + 0.02, top + 0.05, 0);    // batente no fim da linha
      box(g, 0.22, 0.2, 0.18, 'motorGray', -L / 2 + 0.3, top - 0.2, W / 2 + 0.145);
      cyl(g, 0.08, 0.28, 'motorGray', -L / 2 + 0.3, top - 0.2, W / 2 + 0.375, { rx: Math.PI / 2 });
    }
    mergeStatic(g, { name });
    return g;
  }

  /**
   * ENVOLVEDORA DE PALETES (filme stretch): base, MESA GIRATÓRIA com roletes (gira com o palete),
   * mastro com carro do rolo de filme que sobe e desce, torre de sinalização e placa.
   */
  buildWrapper(top) {
    const w = new THREE.Group();
    w.position.set(this.wrapX, 0, this.z);
    this.root.add(w);
    // base fixa: pedestal redondo (saia + anel amarelo de segurança), sapata e chapas de passagem
    cyl(w, TT_R + 0.16, 0.05, 'steelDark', 0, 0.025, 0, { segments: 48 });                 // sapata no piso
    cyl(w, TT_R - 0.05, top - 0.17, 'steelPainted', 0, 0.05 + (top - 0.17) / 2, 0, { segments: 48 });   // saia
    cyl(w, TT_R + 0.06, 0.05, 'safetyYellow', 0, top - 0.095, 0, { segments: 48 });       // anel de segurança
    for (const sx of [-1, 1]) box(w, 0.16, 0.012, W - 0.2, 'checkerPlate', sx * (TT_R + 0.02), top - 0.012, 0, { cast: false });  // passagens
    box(w, 0.26, 0.2, 0.22, 'motorGray', 0, 0.2, TT_R - 0.1);                               // motorredutor da mesa
    // mastro (lado da parede do fundo) com base, coluna e cabeçote
    const mz = -(TT_R + 0.55);
    box(w, 0.7, 0.12, 0.7, 'steelPainted', 0, 0.06, mz);
    box(w, 0.22, 2.9, 0.22, 'steelPainted', 0, 0.12 + 1.45, mz);
    box(w, 0.3, 0.14, 0.3, 'steelDark', 0, 3.1, mz);
    for (const s of [-1, 1]) box(w, 0.025, 2.75, 0.025, 'stainless', s * 0.13, 1.6, mz + 0.12);   // guias do carro
    // painel de comando da envolvedora
    box(w, 0.4, 0.55, 0.22, 'steelPainted', 0.75, 1.1, mz);
    box(w, 0.3, 0.2, 0.01, 'screen', 0.75, 1.2, mz + 0.115);
    mergeStatic(w, { name: `${this.id}-envolvedora` });
    colliders.addRect(this.wrapX - 0.4, this.z + mz - 0.4, this.wrapX + 1.0, this.z + mz + 0.4, { tag: `${this.id}-mastro` });

    // MESA GIRATÓRIA (parte móvel): prato + roletes — gira junto com o palete durante o ciclo
    const tt = new THREE.Group();
    tt.position.set(0, top - 0.06, 0);
    tt.userData.dynamic = true;
    w.add(tt);
    cyl(tt, TT_R, 0.035, 'steelDark', 0, 0, 0, { segments: 40 });
    for (let i = 0; i < 9; i++) cyl(tt, 0.03, 1.5, 'stainless', -0.72 + i * 0.18, 0.035, 0, { rx: Math.PI / 2, segments: 10 });
    // CARRO do filme (sobe e desce no mastro): rolo de filme + rolos pré-estiramento
    const car = new THREE.Group();
    car.position.set(0, 0.5, mz + 0.24);
    car.userData.dynamic = true;
    w.add(car);
    box(car, 0.42, 0.62, 0.12, 'steelPainted', 0, 0, 0);
    cyl(car, 0.09, 0.52, 'labelWhite', 0.12, 0, 0.16, { segments: 18 });          // bobina de filme
    cyl(car, 0.035, 0.56, 'rubber', -0.08, 0, 0.14, { segments: 12 });            // rolo de pré-estiramento
    cyl(car, 0.035, 0.56, 'rubber', -0.16, 0, 0.1, { segments: 12 });
    // faixa de filme entre a bobina e a carga (aparece só durante o ciclo)
    // tira esticada entre a bobina e a carga: mais densa que o filme já aplicado (é o filme sendo puxado)
    const band = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({
      name: 'stretchBand', map: film().map, color: 0xf2f8fc, roughness: 0.1, metalness: 0.1,
      transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide,
    }));
    band.renderOrder = 3;
    band.userData.noBake = true;
    band.visible = false;
    w.add(band);
    this.tt = tt;
    this.carriage = car;
    this.band = band;
    this.mastZ = mz;
    this.wrapSensor = new IndustrialSensor({
      id: `S60${this.def.sfx ?? ''}`, type: 'pallet', parent: w, description: 'Palete na mesa giratória da envolvedora',
      position: V(-0.6, top + 0.12, TT_R + 0.1), yaw: Math.PI / 2, mount: { drop: 0.19, reach: 0.06 },
    });
    this.wrapSensor.group.removeFromParent();   // só a lógica: a peça ficava solta ao lado da mesa giratória
    this.wrapInteractable = new Interactable({
      id: `${this.id}-ENV`, name: 'ENVOLVEDORA DE PALETES', kind: 'machine', parent: w, size: [2.1, 3.2, 2.1], offset: [0, 1.6, 0], panelOffset: [0, 3.6, 0],
      getInfo: () => ({
        title: 'ENVOLVEDORA DE PALETES · FILME STRETCH',
        status: this.wrapTask ? 'ENVOLVENDO' : 'AGUARDANDO PALETE',
        statusColor: this.wrapTask ? '#33d17a' : '#9aa3ab',
        rows: [
          ['CICLO', `${WRAP_TIME} s · ${WRAP_TURNS} voltas`],
          ['PALETES ENVOLVIDOS', String(this.wrappedCount)],
        ],
      }),
    });
  }

  /** Módulo de transferência (entrada do palete vindo da estação de saída de uma célula). */
  addTransfer(cellId, x, sensorId) {
    const g = new THREE.Group();
    g.position.set(x, 0, this.z);
    this.root.add(g);
    for (const s of [-1, 1]) box(g, 0.08, 0.05, W - 0.1, 'chain', s * 0.4, this.top - 0.005, 0);
    box(g, 1.3, 0.04, 0.08, 'safetyYellow', 0, this.top - 0.03, -(W / 2 - 0.04));
    mergeStatic(g, { name: `${this.id}-${cellId}` });
    const sensor = new IndustrialSensor({
      id: sensorId, type: 'pallet', parent: g, description: `Palete completo na transferência lateral (${cellId})`,
      position: V(0.65, this.top + 0.12, W / 2 + 0.08), yaw: Math.PI / 2, mount: { drop: 0.14, reach: 0.05 },
    });
    this.transfers[cellId] = { x, sensor };
    return sensor;
  }

  parked() {
    return this.items.filter((it) => it.wrapped && !it.moving);
  }

  /** A transferência da célula está livre (nenhum palete a menos de 1 passo dela)? */
  canReceive(cellId) {
    const t = this.transfers[cellId];
    return !t.reserved && !this.items.some((it) => Math.abs(it.x - t.x) < PITCH);
  }

  /** A célula vai entregar um palete: a vaga da transferência fica presa (paletes de cima esperam). */
  reserve(cellId) {
    this.transfers[cellId].reserved = true;
  }

  /** O palete (já no ponto de transferência) passa para a linha. */
  accept(pallet, cellId) {
    const t = this.transfers[cellId];
    t.reserved = false;
    this.root.attach(pallet.group);
    pallet.group.position.set(t.x, this.top, this.z);
    this.items.push({ pallet, x: t.x, moving: true, wrapped: false });
    t.sensor.setDetected(true);
  }

  /** Estado inicial: um palete pronto (já envolvido) na saída, um na envolvedora e os demais na fila. */
  prefillFinal(pallets) {
    pallets.forEach((p, i) => {
      const x = i === 0 ? this.endX : this.wrapX + (i - 1) * PITCH;
      this.root.attach(p.group);
      p.group.position.set(x, this.top, this.z);
      const it = { pallet: p, x, moving: false, wrapped: i === 0 };
      if (it.wrapped) this.addFilm(it, 1);
      this.items.push(it);
    });
  }

  /** Altura da carga sobre o palete (m acima da base do palete). */
  loadHeight(p) {
    const s = p.pattern?.slots;
    if (!s || !p.loadCount) return p.height + 0.3;
    const h = 2 * s[0].y;
    return p.height + s[p.loadCount - 1].y + h / 2;
  }

  /** Filme stretch preso ao palete (gira e viaja com ele); `k` = fração da altura já envolvida. */
  addFilm(it, k) {
    if (!it.film) {
      const H = this.loadHeight(it.pallet);
      const m = new THREE.Mesh(new THREE.BufferGeometry(), film());
      m.renderOrder = 2;
      m.userData.noBake = true;   // fica fora do bake: acompanha o palete e sai com ele
      it.film = { mesh: m, H, base: 0.08 };
      it.pallet.group.add(m);
    }
    const f = it.film;
    const top = f.base + Math.max(0.02, (f.H + 0.03 - f.base) * k);
    filmSides(f.mesh.geometry, PCC_LOAD.x / 2, PCC_LOAD.z / 2, f.base, top);
    f.top = top;
  }

  /** Tira de filme da bobina (no carro) até a quina da carga mais próxima — acompanha o giro. */
  updateBand(it, y) {
    const g = it.pallet.group, band = this.band;
    const bx = 0.12, bz = this.mastZ + 0.4;             // bobina (referencial da envolvedora)
    const c = Math.cos(g.rotation.y), sn = Math.sin(g.rotation.y);
    let best = null;
    for (const [px, pz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const lx = px * PCC_LOAD.x / 2, lz = pz * PCC_LOAD.z / 2;
      const wx = lx * c + lz * sn, wz = -lx * sn + lz * c;   // giro do palete em Y
      const d = Math.hypot(wx - bx, wz - bz);
      if (!best || d < best.d) best = { d, wx, wz };
    }
    band.position.set((bx + best.wx) / 2, y, (bz + best.wz) / 2);
    band.rotation.set(0, -Math.atan2(best.wz - bz, best.wx - bx), 0);
    band.scale.set(best.d, BAND * 0.9, 1);
  }

  update(dt) {
    if (!ctx.state.autoMotionAllowed) return;
    // ordena do fim da linha (menor X) para o início
    this.items.sort((a, b) => a.x - b.x);
    let limit = -Infinity;   // posição mínima permitida (palete à frente)
    for (const it of this.items) {
      if (it.removing) { limit = it.x + PITCH; continue; }
      // envolvido → fim da esteira de saída; não envolvido → mesa giratória da envolvedora
      let dest = Math.max(it.wrapped ? this.endX : this.wrapX, limit);
      // transferência reservada (palete a caminho dela): quem vem de cima para antes, sem atravessá-lo
      for (const t of Object.values(this.transfers)) if (t.reserved && it.x > t.x) dest = Math.max(dest, t.x + PITCH);
      if (!it.wrapping && it.x > dest + 1e-3) {
        it.x = Math.max(dest, it.x - PCC.speed * dt);
        it.moving = true;
      } else {
        it.moving = false;
      }
      it.pallet.group.position.x = it.x;
      // chegou à mesa giratória: inicia o ciclo de envolvimento
      if (!it.wrapped && !it.wrapping && !this.wrapTask && Math.abs(it.x - this.wrapX) < 1e-3) this.wrapTask = this.wrap(it);
      limit = it.x + PITCH;
    }
    for (const [id, t] of Object.entries(this.transfers)) t.sensor.setDetected(!this.canReceive(id));
    this.wrapSensor.setDetected(this.items.some((it) => Math.abs(it.x - this.wrapX) < 0.05));
    this.endSensor.setDetected(this.items.some((it) => it.wrapped && Math.abs(it.x - this.endX) < 0.05));
    if (this.wrapTask && this.wrapTask.next(dt).done) this.wrapTask = null;
    // palete pronto parado no fim da saída: a empilhadeira retira e ele some
    const done = this.items.find((it) => it.wrapped && !it.moving && !it.removing && Math.abs(it.x - this.endX) < 1e-3);
    if (done && !this.task) this.task = this.pickup(done);
    if (this.task && this.task.next(dt).done) this.task = null;
  }

  /** Ciclo da envolvedora: mesa gira, carro sobe aplicando o filme e desce reforçando; palete segue. */
  *wrap(it) {
    it.wrapping = true;
    const g = it.pallet.group;
    const yaw0 = g.rotation.y;
    const H = this.loadHeight(it.pallet);
    const car = this.carriage, band = this.band;
    const y0 = this.top + 0.15, y1 = this.top + H - 0.2;
    band.visible = true;
    this.addFilm(it, 0);
    ctx.state.log(`Envolvedora: palete ${it.pallet.id} em envolvimento`);
    yield* tween(WRAP_TIME, (k) => {
      const ang = 2 * Math.PI * WRAP_TURNS * ease.inOutSine(k);
      g.rotation.y = yaw0 + ang;
      this.tt.rotation.y = ang;
      // carro: sobe (0–60 %) e desce (60–100 %)
      const up = k < 0.6 ? k / 0.6 : 1 - (k - 0.6) / 0.4;
      car.position.y = y0 + (y1 - y0) * up;
      // o filme cobre até a altura do carro na subida (faixa a faixa); na descida reforça
      this.addFilm(it, Math.min(1, k / 0.6));
      this.updateBand(it, car.position.y);
    });
    g.rotation.y = yaw0;
    this.tt.rotation.y = 0;
    band.visible = false;
    yield* tween(1.2, (k) => { car.position.y = y0 + (0.5 - y0) * k; });
    it.wrapping = false;
    it.wrapped = true;
    this.wrappedCount += 1;
    ctx.state.log(`Envolvedora: palete ${it.pallet.id} envolvido → saída`);
  }

  *pickup(it) {
    it.removing = true;
    const g = it.pallet.group;
    const y0 = g.position.y;
    yield* tween(0.8, (k) => g.position.setY(y0 + 0.15 * k));
    const z0 = g.position.z;
    const away = this.z < 0 ? -1 : 1; // empilhadeira retira pelo corredor do lado da parede
    yield* tween(1.8, (k) => g.position.setZ(z0 + away * (this.def.pullOut ?? 1.6) * k), ease.inOutSine);
    if (it.film) {
      it.film.mesh.removeFromParent();
      it.film.mesh.geometry.dispose();
      it.film = null;
    }
    it.pallet.dispose();
    this.items.splice(this.items.indexOf(it), 1);
    this.removed += 1;
    ctx.state.log(`Saída: palete ${it.pallet.id} pronto retirado pela empilhadeira`);
  }
}

/** Contorno do filme: palete 1,20 × 1,00 m + 1 cm de folga. */
const PCC_LOAD = { x: 1.22, z: 1.02 };
