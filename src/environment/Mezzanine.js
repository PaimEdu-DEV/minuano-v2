import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { layout } from '../config/layout.js';
import { box, boxOn, beam, V } from '../scene/Prims.js';
import { colliders } from '../interaction/Colliders.js';
import { Interactable } from '../interaction/Interactable.js';
import { mergeStatic } from '../systems/Optimizer.js';

const RAIL_H = 1.1;      // guarda-corpo
const DECK_T = 0.12;     // espessura do piso (grade + vigas)
const COL_SPAN = 7.2;    // vão entre pilares ao longo de cada trecho (m) — vigas de borda reforçadas
const BEAM_D = 0.26;     // altura das vigas de borda
const COL_MERGE = 2.8;   // pilares de trechos vizinhos mais próximos que isso viram UM só
const STEP = 0.35;       // desnível máximo vencido num passo (degrau / rampa equivalente)
const EPS = 0.05;

/**
 * MEZANINO (piso a ~2,7 m):
 *   • estrutural — apoia o sorter, a linha superior e as mesas de camada (pontes sobre os carrosséis);
 *   • PASSARELAS em volta de toda a parte superior (alimentação, entradas, coletor, linha), com
 *     guarda-corpo nas bordas livres;
 *   • ESCADAS piso ↔ mezanino e ESCADA DE TRANSPOSIÇÃO sobre a linha principal.
 *
 * Terreno do desktop/VR por regiões: cada região tem uma altura (plana ou rampa equivalente aos degraus);
 * o passo só é aceito se o desnível for ≤ STEP — guarda-corpos e laterais de escadas funcionam como paredes.
 */
export class Mezzanine {
  constructor(scene) {
    this.def = layout.mezzanine;
    this.height = this.def.height;
    this.root = new THREE.Group();
    this.root.name = 'Mezzanine';
    scene.add(this.root);
    const H = this.height;

    // regiões caminháveis (passarelas, escadas, transposições)
    this.regions = [];
    for (const w of this.def.walkways) this.regions.push({ ...w, kind: 'walk', base: H, h: () => H });
    for (const s of this.def.stairs) this.regions.push({ ...s, kind: 'stair', base: 0, h: this.stairFn(s) });
    for (const c of this.def.crossovers ?? []) this.regions.push(...this.crossoverRegions(c));

    this.colCands = [];
    for (const d of this.def.decks) this.buildDeck(d, { columns: !d.bridge });
    for (const w of this.def.walkways) {
      this.buildDeck(w, { columns: !w.bridge });
      if (!w.noRails) this.railsAround(w);   // noRails: área fechada por paredes (sala de controle)
    }
    this.placeColumns();
    for (const s of this.def.stairs) this.buildStairs(s);
    for (const c of this.def.crossovers ?? []) this.buildCrossover(c);
    for (const b of this.def.barriers ?? []) this.buildBarrier(b);

    if(layout.vibra)colliders.fromGeometry(this.root,'Mezzanine');
    if(layout.vibra) layoutAudit.capture(this.root,'Mezzanine','mezzanine');
    mergeStatic(this.root, { name: 'mezzanine' });

    const w0 = this.def.walkways[0];
    this.interactable = new Interactable({
      id: 'MZ-01', name: 'MEZANINO', kind: 'structure', parent: this.root,
      size: [w0.maxX - w0.minX, 0.3, w0.maxZ - w0.minZ], offset: [(w0.minX + w0.maxX) / 2, H, (w0.minZ + w0.maxZ) / 2], panelOffset: [(w0.minX + w0.maxX) / 2, H + 2.0, w0.maxZ - 1],
      getInfo: () => ({
        title: 'MEZANINO · PASSARELAS',
        rows: [['ALTURA DO PISO', `${H.toFixed(2)} m`], ['PASSARELAS', this.def.walkways.map((w) => w.name.replace('PASSARELA ', '')).join(' · ')], ['ACESSO', `${this.def.stairs.length} escadas + transposição`], ['CARGA', 'somente pessoas autorizadas']],
      }),
    });
  }

  // ─────────────────────────────── regiões ───────────────────────────────

  /** Altura (rampa equivalente aos degraus) de uma escada piso ↔ mezanino. */
  stairFn(s) {
    const H = this.height;
    if (s.axis === 'z') return (x, z) => H * THREE.MathUtils.clamp(s.bottom === 'max' ? (s.maxZ - z) / (s.maxZ - s.minZ) : (z - s.minZ) / (s.maxZ - s.minZ), 0, 1);
    return (x) => H * THREE.MathUtils.clamp(s.bottom === 'max' ? (s.maxX - x) / (s.maxX - s.minX) : (x - s.minX) / (s.maxX - s.minX), 0, 1);
  }

  /** Escada de transposição (ao longo de Z): subida, plataforma sobre o transportador e descida. */
  crossoverRegions(c) {
    const H = this.height, top = H + c.rise;
    if(c.axis==='x') {
      const dir=Math.sign(c.x1-c.x0)||1,a=c.x0+dir*c.run,b=c.x1-dir*c.run,rect={minZ:c.minZ,maxZ:c.maxZ};
      return [
        {...rect,id:`${c.id}-sobe`,kind:'cross',base:H,minX:Math.min(c.x0,a),maxX:Math.max(c.x0,a),h:(x,z)=>H+c.rise*THREE.MathUtils.clamp((x-c.x0)/(a-c.x0),0,1)},
        {...rect,id:`${c.id}-plat`,kind:'cross',base:H,flat:top,minX:Math.min(a,b),maxX:Math.max(a,b),h:()=>top},
        {...rect,id:`${c.id}-desce`,kind:'cross',base:H,minX:Math.min(b,c.x1),maxX:Math.max(b,c.x1),h:(x,z)=>H+c.rise*THREE.MathUtils.clamp((x-c.x1)/(b-c.x1),0,1)},
      ];
    }
    const a = c.z0 + c.run, b = c.z1 - c.run;
    const rect = { minX: c.minX, maxX: c.maxX };
    return [
      { ...rect, id: `${c.id}-sobe`, kind: 'cross', base: H, minZ: c.z0, maxZ: a, h: (x, z) => H + c.rise * THREE.MathUtils.clamp((z - c.z0) / c.run, 0, 1) },
      { ...rect, id: `${c.id}-plat`, kind: 'cross', base: H, flat: top, minZ: a, maxZ: b, h: () => top },
      { ...rect, id: `${c.id}-desce`, kind: 'cross', base: H, minZ: b, maxZ: c.z1, h: (x, z) => H + c.rise * THREE.MathUtils.clamp((c.z1 - z) / c.run, 0, 1) },
    ];
  }

  inside(r, x, z) {
    return x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ;
  }

  // ─────────────────────────────── construção ───────────────────────────────

  buildDeck(d, { columns }) {
    const H = this.height, r = this.root;
    const w = d.maxX - d.minX, l = d.maxZ - d.minZ, cx = (d.minX + d.maxX) / 2, cz = (d.minZ + d.maxZ) / 2;
    const deckSurface=box(r, w, 0.04, l, 'checkerPlate', cx, H - 0.02, cz, { cast: false });deckSurface.userData.walkable=true;                    // piso em chapa xadrez (igual à FabricaVirtual)
    for (const s of [-1, 1]) {
      box(r, w, BEAM_D, 0.12, 'structure', cx, H - 0.04 - BEAM_D / 2, cz + s * (l / 2 - 0.06)); // vigas de borda (perfil alto: vãos longos)
      box(r, 0.12, BEAM_D, l, 'structure', cx + s * (w / 2 - 0.06), H - 0.04 - BEAM_D / 2, cz);
    }
    const along = l > w;
    const n = Math.floor((along ? l : w) / 1.2);
    for (let i = 1; i < n; i++) {
      const t = -0.5 + i / n;
      if (along) box(r, w - 0.1, DECK_T * 0.8, 0.06, 'structure', cx, H - 0.1, cz + t * l, { cast: false });
      else box(r, 0.06, DECK_T * 0.8, l - 0.1, 'structure', cx + t * w, H - 0.1, cz, { cast: false });
    }
    if (!columns) return;
    // candidatos a pilar (cantos primeiro); a escolha final é feita para o mezanino inteiro (placeColumns)
    const len = along ? l : w;
    const k = Math.max(1, Math.round(len / COL_SPAN));
    for (let i = 0; i <= k; i++) {
      const t = -0.5 + i / k;
      for (const s of [-1, 1]) {
        const x = along ? cx + s * (w / 2 - 0.1) : cx + t * (w - 0.2);
        const z = along ? cz + t * (l - 0.2) : cz + s * (l / 2 - 0.1);
        this.colCands.push({ x, z, corner: i === 0 || i === k, ax: along ? 0 : 1, az: along ? 1 : 0, d });
      }
    }
  }

  /**
   * Pilares do mezanino: trechos vizinhos não duplicam pilar na borda comum (o mais próximo já existente,
   * a menos de COL_MERGE, sustenta os dois); cantos têm prioridade sobre os intermediários.
   */
  placeColumns() {
    const H = this.height, r = this.root, avoid = this.def.avoid ?? [], cols = [];
    const cands = layout.vibra ? this.def.walkways.filter(w=>!w.bridge).flatMap(d=>{
      const out=[];for(const x of [d.minX+0.06,d.maxX-0.06]) for(let z=Math.ceil((d.minZ+0.2)/6)*6;z<d.maxZ-0.2;z+=6) out.push({x,z,d});return out;
    }):[...this.colCands.filter((c) => c.corner), ...this.colCands.filter((c) => !c.corner)];
    const blocked = (x, z) => avoid.some((a) => x>a.minX-0.22&&x<a.maxX+0.22&&z>a.minZ-0.22&&z<a.maxZ+0.22);
    for (const c of cands) {
      let { x, z } = c;
      if(layout.vibra&&blocked(x,z)) continue;
      if (blocked(x, z)) {
        // área que precisa ficar livre (porta, entrada de paletes): o pilar desliza ao longo da borda até sair dela
        const off = [0.8, -0.8, 1.4, -1.4, 2.0, -2.0].find((o) => {
          const px = x + c.ax * o, pz = z + c.az * o;
          return px >= c.d.minX && px <= c.d.maxX && pz >= c.d.minZ && pz <= c.d.maxZ && !blocked(px, pz);
        });
        if (off === undefined) continue;
        x += c.ax * off;
        z += c.az * off;
      }
      if (cols.some((p) => Math.hypot(p.x - x, p.z - z) < COL_MERGE)) continue;
      cols.push({ x, z });
      if(layout.vibra) {
        boxOn(r,0.012,H-0.16,0.15,'structure',x,0,z);
        for(const side of [-1,1]) boxOn(r,0.15,H-0.16,0.012,'structure',x,0,z+side*0.075);
      } else boxOn(r, 0.15, H - 0.04 - DECK_T, 0.15, 'structure', x, 0, z);
      boxOn(r, 0.3, 0.015, 0.3, 'steelDark', x, 0, z, { cast: false });
    }
    this.columnCount = cols.length;
  }

  /** Trecho de guarda-corpo (corrimão, travessa intermediária, rodapé e montantes) entre a e b. */
  rail(a, b, y = this.height,cut=true) {
    if(layout.vibra&&cut) {
      const alongX=Math.abs(a.z-b.z)<0.001,fixed=alongX?a.z:a.x;
      let pieces=[[alongX?a.x:a.z,alongX?b.x:b.z]];
      for(const stair of this.def.stairs) {
        if(alongX!==(stair.axis==='z'))continue;
        const head=stair.bottom==='max'?(alongX?stair.minZ:stair.minX):(alongX?stair.maxZ:stair.maxX);
        if(Math.abs(fixed-head)>0.18)continue;
        const lo=alongX?stair.minX:stair.minZ,hi=alongX?stair.maxX:stair.maxZ;
        pieces=pieces.flatMap(([p,q])=>q<=lo||p>=hi?[[p,q]]:[[p,Math.min(q,lo)],[Math.max(p,hi),q]].filter(([u,v])=>v-u>0.04));
      }
      for(const [p,q] of pieces)this.rail(alongX?{x:p,z:fixed}:{x:fixed,z:p},alongX?{x:q,z:fixed}:{x:fixed,z:q},y,false);
      return;
    }
    beam(this.root, V(a.x, y + RAIL_H, a.z), V(b.x, y + RAIL_H, b.z), 0.045, 0.045, 'safetyYellow', { cast: false });
    beam(this.root, V(a.x, y + RAIL_H / 2, a.z), V(b.x, y + RAIL_H / 2, b.z), 0.035, 0.035, 'safetyYellow', { cast: false });
    beam(this.root, V(a.x, y + 0.05, a.z), V(b.x, y + 0.05, b.z), 0.012, 0.1, 'safetyYellow', { cast: false });
    const len = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.round(len / 1.2));
    for (let i = 0; i <= n; i++) {
      boxOn(this.root, 0.045, RAIL_H, 0.045, 'safetyYellow', a.x + ((b.x - a.x) * i) / n, y, a.z + ((b.z - a.z) * i) / n, { cast: false });
    }
  }

  /**
   * Guarda-corpo nas bordas LIVRES da passarela: cada lado é interrompido onde outra região caminhável
   * (passarela, escada, transposição) continua para fora dele.
   */
  railsAround(w) {
    const others = this.regions.filter((r) => r.id !== w.id);
    const sides = [
      { fixed: 'z', v: w.minZ, a: w.minX, b: w.maxX, out: (r) => r.minZ < w.minZ - EPS && r.maxZ >= w.minZ - EPS, span: (r) => [r.minX, r.maxX] },
      { fixed: 'z', v: w.maxZ, a: w.minX, b: w.maxX, out: (r) => r.maxZ > w.maxZ + EPS && r.minZ <= w.maxZ + EPS, span: (r) => [r.minX, r.maxX] },
      { fixed: 'x', v: w.minX, a: w.minZ, b: w.maxZ, out: (r) => r.minX < w.minX - EPS && r.maxX >= w.minX - EPS, span: (r) => [r.minZ, r.maxZ] },
      { fixed: 'x', v: w.maxX, a: w.minZ, b: w.maxZ, out: (r) => r.maxX > w.maxX + EPS && r.minX <= w.maxX + EPS, span: (r) => [r.minZ, r.maxZ] },
    ];
    for (const s of sides) {
      const gaps = others.filter(s.out).map(s.span).map(([p, q]) => [Math.max(s.a, p), Math.min(s.b, q)]).filter(([p, q]) => q - p > 0.05).sort((p, q) => p[0] - q[0]);
      // A stair head can end exactly on a walkway edge. In that case it is
      // connected to the deck, but the generic "extends beyond" test above
      // misses it and leaves a rail across the landing.
      for (const stair of others.filter((r) => r.kind === 'stair')) {
        if (stair.axis !== (s.fixed === 'z' ? 'z' : 'x')) continue;
        const head = stair.bottom === 'max'
          ? (stair.axis === 'z' ? stair.minZ : stair.minX)
          : (stair.axis === 'z' ? stair.maxZ : stair.maxX);
        if (Math.abs(head - s.v) > EPS) continue;
        const [p, q] = s.fixed === 'z' ? [stair.minX, stair.maxX] : [stair.minZ, stair.maxZ];
        const a = Math.max(s.a, p - 0.04), b = Math.min(s.b, q + 0.04);
        if (b - a > 0.05) gaps.push([a, b]);
      }
      // Guard openings where transport enters/leaves the deck; rails never cross a belt.
      if(layout.vibra) for(const line of layout.vibraRailOpenings??[]) {
        if(!line.id) continue;
        const cross=s.fixed==='z'?s.v>=line.minZ-0.15&&s.v<=line.maxZ+0.15:s.v>=line.minX-0.15&&s.v<=line.maxX+0.15;
        if(cross) gaps.push(s.fixed==='z'?[Math.max(s.a,line.minX-0.15),Math.min(s.b,line.maxX+0.15)]:[Math.max(s.a,line.minZ-0.15),Math.min(s.b,line.maxZ+0.15)]);
      }
      for(let i=gaps.length-1;i>=0;i--) if(gaps[i][1]<=gaps[i][0]) gaps.splice(i,1);
      gaps.sort((a,b)=>a[0]-b[0]);
      let u = s.a;
      const pieces = [];
      for (const [p, q] of gaps) {
        if (p > u + 0.05) pieces.push([u, p]);
        u = Math.max(u, q);
      }
      if (s.b > u + 0.05) pieces.push([u, s.b]);
      const inset = s.v === w.minZ || s.v === w.minX ? 0.03 : -0.03;
      for (const [p, q] of pieces) {
        if (s.fixed === 'z') this.rail({ x: p, z: s.v + inset }, { x: q, z: s.v + inset });
        else this.rail({ x: s.v + inset, z: p }, { x: s.v + inset, z: q });
      }
    }
  }

  /** Barreira física no fim de uma passarela (guarda-corpo fechado + placa). */
  buildBarrier(b) {
    const H = this.height;
    const along = b.at === 'z';
    const a = along ? { x: b.minX, z: b.v } : { x: b.v, z: b.minZ };
    const c = along ? { x: b.maxX, z: b.v } : { x: b.v, z: b.maxZ };
    const w = along ? b.maxX - b.minX : b.maxZ - b.minZ;
    const mid = { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2 };
    const ph = b.h ?? 0.9;   // cerca de área de robô: 2 m (painel de tela até o topo)
    const panel = box(this.root, along ? w : 0.01, ph, along ? 0.01 : w, 'fenceMesh', mid.x, H + 0.1 + ph / 2, mid.z, { cast: false });
    if (b.h) beam(this.root, V(a.x, H + 0.1 + ph, a.z), V(c.x, H + 0.1 + ph, c.z), 0.05, 0.05, 'safetyYellow', { cast: false });
    void panel;
    // montantes nas pontas + colisor no piso do mezanino (a barreira não se atravessa)
    for (const p of [a, c]) boxOn(this.root, 0.06, (b.h ?? 1.0) + 0.12, 0.06, 'safetyYellow', p.x, H, p.z, { cast: false });
    colliders.addSegment(a.x, a.z, c.x, c.z, 0.1, { level: 'mezz', tag: 'barreira' });
    for (let i = 0; i < 6; i++) {
      const t = (i + 0.5) / 6;
      box(this.root, along ? w / 6 - 0.02 : 0.02, 0.12, along ? 0.02 : w / 6 - 0.02, i % 2 ? 'hazard' : 'safetyYellow', a.x + (c.x - a.x) * t, H + 0.95, a.z + (c.z - a.z) * t, { cast: false });
    }
  }

  /** Escada industrial (ao longo de X ou Z): longarinas, degraus em chapa, corrimãos e faixa no pé. */
  buildStairs(s) {
    const H = this.height, r = this.root;
    const alongZ = s.axis === 'z';
    const len = alongZ ? s.maxZ - s.minZ : s.maxX - s.minX;
    const wid = alongZ ? s.maxX - s.minX : s.maxZ - s.minZ;
    const c = alongZ ? (s.minX + s.maxX) / 2 : (s.minZ + s.maxZ) / 2;
    const foot = s.bottom === 'max' ? (alongZ ? s.maxZ : s.maxX) : (alongZ ? s.minZ : s.minX);
    const head = s.bottom === 'max' ? (alongZ ? s.minZ : s.minX) : (alongZ ? s.maxZ : s.maxX);
    const P = (u, side, y) => (alongZ ? V(c + side, y, u) : V(u, y, c + side));
    for (const sd of [-1, 1]) {
      const o = sd * (wid / 2 - 0.04);
      beam(r, P(foot, o, 0.02), P(head, o, H - 0.05), 0.08, 0.22, 'structure');
      beam(r, P(foot, o, RAIL_H), P(head, o, H + RAIL_H), 0.045, 0.045, 'safetyYellow', { cast: false });
      beam(r, P(foot, o, RAIL_H / 2), P(head, o, H + RAIL_H / 2), 0.035, 0.035, 'safetyYellow', { cast: false });
      for (let i = 0; i < 4; i++) {
        const t = i / 4, u = foot + (head - foot) * t;
        const p = P(u, o, H * t);
        boxOn(r, 0.045, RAIL_H, 0.045, 'safetyYellow', p.x, p.y, p.z, { cast: false });
      }
    }
    const steps = Math.round(H / 0.18), rise = H / steps, tread = len / steps;
    for (let i = 0; i < steps; i++) {
      const u = foot + (head - foot) * ((i + 0.5) / steps), y = rise * (i + 1);
      const p = P(u, 0, y - 0.018);
      const treadMesh=box(r, alongZ ? wid - 0.12 : tread + 0.02, 0.035, alongZ ? tread + 0.02 : wid - 0.12, 'checkerPlate', p.x, p.y, p.z, { cast: false });treadMesh.userData.walkable=true;
    }
    const f = P(foot + Math.sign(foot - head) * 0.35, 0, 0);
    boxOn(r,wid,0.012,0.6,'hazardFloor',f.x,0,f.z,{cast:false,ry:alongZ?0:Math.PI/2});
    const landing=P(head+Math.sign(head-foot)*0.12,0,H-0.02);
    const landingMesh=box(r,alongZ?wid:0.24,0.04,alongZ?0.24:wid,'checkerPlate',landing.x,landing.y,landing.z,{cast:false});landingMesh.userData.walkable=true;
  }

  /** Escada de transposição: dois lances curtos e plataforma sobre a linha, com corrimãos. */
  buildCrossover(c) {
    const H=this.height,top=H+c.rise,r=this.root,alongX=c.axis==='x';
    const u0=alongX?c.x0:c.z0,u1=alongX?c.x1:c.z1,dir=Math.sign(u1-u0)||1,a=u0+dir*c.run,b=u1-dir*c.run;
    const sideMin=alongX?c.minZ:c.minX,sideMax=alongX?c.maxZ:c.maxX,center=(sideMin+sideMax)/2,w=sideMax-sideMin;
    const point=(u,side,y)=>alongX?V(u,y,center+side):V(center+side,y,u);
    const flight=(v0,v1,y0,y1)=>{
      const steps=Math.max(3,Math.round(Math.abs(y1-y0)/0.18));
      for(let i=0;i<steps;i++){
        const t=(i+0.5)/steps,u=v0+(v1-v0)*t,y=y0+(y1-y0)*((i+1)/steps),len=Math.abs(v1-v0)/steps+0.02;
        const tread=box(r,alongX?len:w-0.12,0.035,alongX?w-0.12:len,'checkerPlate',alongX?u:center,y-0.018,alongX?center:u,{cast:false});
        tread.userData.walkable=true;
      }
      for(const sd of [-1,1]){
        const side=sd*(w/2-0.04);
        beam(r,point(v0,side,y0),point(v1,side,y1),0.07,0.18,'structure');
        beam(r,point(v0,side,y0+RAIL_H),point(v1,side,y1+RAIL_H),0.045,0.045,'safetyYellow',{cast:false});
        beam(r,point(v0,side,y0+RAIL_H/2),point(v1,side,y1+RAIL_H/2),0.035,0.035,'safetyYellow',{cast:false});
        for(const t of [0,0.5]){const u=v0+(v1-v0)*t,y=y0+(y1-y0)*t;boxOn(r,0.045,RAIL_H,0.045,'safetyYellow',alongX?u:center,y,alongX?center+side:u,{cast:false});}
      }
    };
    flight(u0,a,H,top);flight(u1,b,H,top);
    const len=Math.abs(b-a),mid=(a+b)/2;
    const platform=box(r,alongX?len:w,0.06,alongX?w:len,'checkerPlate',alongX?mid:center,top-0.03,alongX?center:mid,{cast:false});
    platform.userData.walkable=true;
    for(const sd of [-1,1]){
      const side=sd*(w/2-0.03);
      this.rail(point(a,side,top),point(b,side,top),top);
      const us=alongX?[Math.min(a,b)+0.04,Math.max(a,b)-0.04]:[a+0.16,b-0.08];
      // (sem pés: pedido do usuário — a transposição fica apoiada nas próprias escadas)
    }
  }

  // ─────────────────────────────── terreno (desktop/VR) ───────────────────────────────

  /** Altura de apoio (pés de transportadores/mesas): piso de algum deck/passarela ou 0. */
  baseAt(x, z) {
    return this.def.decks.some((d) => this.inside(d, x, z)) || this.def.walkways.some((w) => this.inside(w, x, z)) ? this.height : 0;
  }

  /** Superfícies de teleporte: passarelas e plataformas (planas) e degraus/rampas. */
  teleportSurfaces() {
    const H = this.height;
    const flat = [{ y: H, contains: (x, z) => this.def.walkways.some((w) => this.inside(w, x, z)), walkable: (x, z) => this.def.walkways.some((w) => x > w.minX + 0.3 && x < w.maxX - 0.3 && z > w.minZ + 0.3 && z < w.maxZ - 0.3) && !colliders.blockedAt(x, z, 0.35, 'mezz') }];
    for (const r of this.regions.filter((q) => q.flat)) flat.push({ y: r.flat, contains: (x, z) => this.inside(r, x, z), walkable: () => true });
    const ramps = this.regions.filter((q) => q.kind === 'stair' || (q.kind === 'cross' && !q.flat)).map((q) => ({ heightAt: (x, z) => (this.inside(q, x, z) ? q.h(x, z) : null), walkable: () => true }));
    return [...ramps, ...flat];
  }

  /**
   * Passo do usuário (p.y = pés): aceita a região que contém o destino com desnível ≤ STEP (prefere a
   * mais alta — sobe a escada ao entrar pelo pé); no piso valem os colisores. Sem região válida o
   * passo é bloqueado (desliza por eixo) — bordas de passarela e laterais de escada viram paredes.
   */
  resolveMove(p, next, radius, cols) {
    const tryAt = (x, z) => {
      let best = null;
      for (const r of this.regions) {
        if (!this.inside(r, x, z)) continue;
        const h = r.h(x, z);
        if (Math.abs(h - p.y) <= STEP) {
          if (!best || h > best.y) best = { x, y: h, z, cross: r.kind === 'cross' };
        } else if (r.kind === 'cross' && p.y >= this.height - STEP && h > p.y) {
          return 'blocked'; // a transposição ocupa a passarela: só se entra por ela pelas pontas
        }
      }
      // sobre o mezanino: equipamentos na passarela (ex.: IHM) bloqueiam o passo
      // na transposição a esteira fica EMBAIXO: o colisor dela (sem altura) não pode bloquear o passo
      if (best && best.y > STEP && !best.cross && cols.blockedAt?.(x, z, radius, 'mezz',best.y)) return null;
      if(best&&best.y<=STEP&&cols.blockedAt(x,z,radius,null)) return null;
      if (best) return best;
      if (p.y <= STEP) {
        const q = { x, z };
        cols.resolve(q, radius);
        return { x: q.x, y: 0, z: q.z };
      }
      return null;
    };
    for (const c of [[next.x, next.z], [next.x, p.z], [p.x, next.z]]) {
      const res = tryAt(c[0], c[1]);
      if (res && res !== 'blocked') return res;
    }
    return { x: p.x, y: p.y, z: p.z };
  }
}

let gratingMap;
function gratingTexture() {
  if(gratingMap) return gratingMap;
  const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d');
  g.clearRect(0,0,64,64);g.fillStyle='#c4cccf';
  g.fillRect(0,0,8,64);g.fillRect(32,0,5,64);g.fillRect(0,0,64,5);g.fillRect(0,32,64,4);
  gratingMap=new THREE.CanvasTexture(c);gratingMap.wrapS=gratingMap.wrapT=THREE.RepeatWrapping;gratingMap.repeat.set(12,30);gratingMap.colorSpace=THREE.SRGBColorSpace;return gratingMap;
}
