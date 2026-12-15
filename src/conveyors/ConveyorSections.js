import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { box, beam, cyl, rod, V } from '../scene/Prims.js';

/**
 * Construtores geométricos dos trechos de transportador (estruturas em INOX — indústria alimentícia).
 * Cada trecho conhece o segmento do ConveyorPath que representa.
 */
const CC = industrialConfig.conveyor;
const _p = {};

/** Ponto do caminho em s, deslocado lateralmente `off` (positivo = esquerda) na altura y. */
export function pathPoint(path, s, off, y) {
  path.getPose(s, _p);
  return V(_p.x - Math.sin(_p.theta) * off, y, _p.z + Math.cos(_p.theta) * off);
}

/** Base comum: longarinas laterais, pernas com sapatas, guias laterais. */
class ConveyorSection {
  constructor(path, seg, parent, { width = CC.width, top = CC.topHeight, legBaseAt = null, hangTo = null, noSupports = false, noGuides = false, guideGaps = null } = {}) {
    this.noGuides = noGuides;     // sem guias laterais (ex.: trecho de retirada manual dos rejeitados)
    this.noSupports = noSupports; // apoiado numa estrutura comum (ex.: quadro suspenso das 8 saídas)
    this.legBaseAt = legBaseAt; // (x,z) → altura de apoio (piso do mezanino ou 0)
    this.hangTo = hangTo;       // (x,z) → altura da estrutura do telhado: linha AÉREA suspensa por tirantes
    this.path = path;
    this.seg = seg;
    this.parent = parent;
    this.W = width;
    this.top = top;
    this.sA = seg.s0;
    this.sB = seg.s0 + seg.len;
    // aberturas na guia onde a caixa passa de lado para outra linha: [{ s0, s1, toward: {x, z} }]
    // (s no percurso da linha; o lado aberto é o voltado para `toward`)
    this.guideGaps = (guideGaps ?? []).map((g) => ({ ...g, side: this.sideToward((g.s0 + g.s1) / 2, g.toward) }));
  }

  /** Lado (−1/+1) da linha voltado para o ponto p, na posição s. */
  sideToward(s, p) {
    const s1 = Math.max(0, Math.min(this.path.length, s));
    const a = pathPoint(this.path, s1, -1, 0), b = pathPoint(this.path, s1, 1, 0);
    return Math.hypot(a.x - p.x, a.z - p.z) < Math.hypot(b.x - p.x, b.z - p.z) ? -1 : 1;
  }

  /** O trecho [a, b] do lado `side` está numa abertura? */
  inGap(side, a, b = a) {
    return this.guideGaps.some((g) => g.side === side && b > g.s0 - 1e-4 && a < g.s1 + 1e-4);
  }

  samples(step) {
    const n = Math.max(1, Math.ceil(this.seg.len / step));
    return Array.from({ length: n + 1 }, (_, i) => this.sA + (this.seg.len * i) / n);
  }

  sideFrames(frameH = 0.14) {
    const step = this.seg.kind === 'arc' ? 0.2 : this.seg.len;
    const ss = this.samples(step);
    const off = this.W / 2 + 0.025;
    const y = this.top - 0.005 - frameH / 2;
    for (let i = 0; i < ss.length - 1; i++) {
      for (const side of [-1, 1]) {
        const a = pathPoint(this.path, ss[i], side * off, y);
        const b = pathPoint(this.path, ss[i + 1], side * off, y);
        beam(this.parent, a, b, 0.04, frameH, 'stainless');
      }
    }
  }

  legs(spacing = 1.5) {
    if (this.noSupports) return;
    if (this.hangTo) return this.hangers();
    const n = Math.max(1, Math.round(this.seg.len / spacing));
    const off = this.W / 2 + 0.02;
    const h = this.top - 0.15;
    for (let i = 0; i <= n; i++) {
      const s = this.sA + Math.min(this.seg.len - 0.08, Math.max(0.08, (this.seg.len * i) / n));
      const pl = pathPoint(this.path, s, off, 0), pr = pathPoint(this.path, s, -off, 0);
      for (const p of [pl, pr]) {
        const y0 = this.legBaseAt ? this.legBaseAt(p.x, p.z) : 0;
        const tall = h - y0 > 1.6; // suporte alto (linha suspensa fora do mezanino): coluna mais robusta
        beam(this.parent, V(p.x, y0 + 0.06, p.z), V(p.x, h, p.z), tall ? 0.09 : 0.04, tall ? 0.09 : 0.04, tall ? 'steelPainted' : 'stainless');
        cyl(this.parent, 0.035, 0.012, 'plasticBlack', p.x, y0 + 0.006, p.z, { segments: 10, cast: false });
        cyl(this.parent, 0.008, 0.05, 'stainless', p.x, y0 + 0.035, p.z, { segments: 6, cast: false });
      }
      const yb = (this.legBaseAt ? this.legBaseAt(pl.x, pl.z) : 0) + 0.25;
      beam(this.parent, V(pl.x, yb, pl.z), V(pr.x, yb, pr.z), 0.03, 0.03, 'stainless');
      beam(this.parent, V(pl.x, h - 0.02, pl.z), V(pr.x, h - 0.02, pr.z), 0.03, 0.03, 'stainless');
    }
  }

  /** Linha aérea: travessa sob a linha a cada ~2 m e dois tirantes até a estrutura do telhado. */
  hangers(spacing = 2.5) {
    // um pórtico de suspensão a cada ~2,5 m (no meio dos trechos curtos)
    const n = Math.max(1, Math.round(this.seg.len / spacing));
    const off = this.W / 2 + 0.05;
    const yb = this.top - 0.2;
    for (let i = 0; i < n; i++) {
      // desloca o pórtico ao longo da linha se um tirante cruzaria uma luminária (hangTo → null)
      const s0 = this.sA + (this.seg.len * (i + 0.5)) / n;
      const s = [0, -0.35, 0.35, -0.7, 0.7]
        .map((d) => THREE.MathUtils.clamp(s0 + d, this.sA + 0.05, this.sB - 0.05))
        .find((t) => [off, -off].every((o) => { const p = pathPoint(this.path, t, o, yb); return this.hangTo(p.x, p.z) !== null; })) ?? s0;
      const pl = pathPoint(this.path, s, off, yb), pr = pathPoint(this.path, s, -off, yb);
      beam(this.parent, pl, pr, 0.05, 0.05, 'steelPainted');
      for (const p of [pl, pr]) {
        beam(this.parent, V(p.x, yb, p.z), V(p.x, this.hangTo(p.x, p.z) ?? this.hangTo.roof(p.z), p.z), 0.016, 0.016, 'galvanized', { cast: false });
        beam(this.parent, V(p.x, yb, p.z), V(p.x, this.top - 0.08, p.z), 0.03, 0.03, 'steelPainted', { cast: false });
      }
    }
  }

  guides() {
    if (this.noGuides) return;
    const step = this.seg.kind === 'arc' ? 0.2 : this.seg.len;
    const ss = this.samples(step);
    const off = this.W / 2 - 0.035;
    const y = this.top + 0.11;
    for (let i = 0; i < ss.length - 1; i++) {
      for (const side of [-1, 1]) {
        // guia em pedaços, interrompida nas aberturas de junção
        let parts = [[ss[i], ss[i + 1]]];
        for (const g of this.guideGaps) {
          if (g.side !== side) continue;
          parts = parts.flatMap(([a, b]) => (g.s1 <= a || g.s0 >= b ? [[a, b]] : [[a, Math.max(a, g.s0)], [Math.min(b, g.s1), b]]).filter(([p, q]) => q - p > 0.02));
        }
        for (const [a, b] of parts) beam(this.parent, pathPoint(this.path, a, side * off, y), pathPoint(this.path, b, side * off, y), 0.012, 0.05, 'labelWhite', { cast: false });
      }
    }
    // suportes das guias
    const sup = this.samples(0.9);
    for (const s of sup) {
      for (const side of [-1, 1]) {
        if (this.inGap(side, s - 0.05, s + 0.05)) continue;
        const a = pathPoint(this.path, s, side * (this.W / 2 + 0.03), this.top + 0.0);
        const b = pathPoint(this.path, s, side * (this.W / 2 + 0.03), this.top + 0.12);
        beam(this.parent, a, b, 0.012, 0.025, 'stainless', { cast: false });
        beam(this.parent, b, pathPoint(this.path, s, side * off, this.top + 0.11), 0.01, 0.02, 'stainless', { cast: false });
      }
    }
  }
}

/** Transportador de roletes (reto ou curvo). Retorna matrizes dos roletes para instanciamento. */
export class RollerConveyor extends ConveyorSection {
  build({ zones = false } = {}) {
    this.sideFrames();
    this.legs();
    this.guides();
    const d = CC.rollerDiameter;
    const mats = [];
    const q = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const n = Math.max(1, Math.floor(this.seg.len / CC.rollerPitch));
    for (let i = 0; i < n; i++) {
      const s = this.sA + (i + 0.5) * (this.seg.len / n);
      const c = pathPoint(this.path, s, 0, this.top - d / 2);
      const l = pathPoint(this.path, s, 1, this.top - d / 2).sub(c).normalize();
      q.setFromUnitVectors(yAxis, l);
      const len = this.seg.kind === 'arc' ? this.W + 0.01 : this.W;
      mats.push(new THREE.Matrix4().compose(c, q, new THREE.Vector3(d / 2, len, d / 2)));
    }
    // módulos de controle MDR por zona (rolete motorizado 24 V)
    if (zones) {
      for (let s = this.sA + 0.5; s < this.sB - 0.2; s += 1.0) {
        const p = pathPoint(this.path, s, -(this.W / 2 + 0.07), this.top - 0.09);
        path_theta(this.path, s);
        box(this.parent, 0.05, 0.08, 0.12, 'plasticGray', p.x, p.y, p.z, { ry: -_p.theta });
      }
    }
    return mats;
  }
}

function path_theta(path, s) {
  path.getPose(s, _p);
  return _p.theta;
}

/** Transportador de correia (reto) com tambores e motorredutor. */
export class BeltConveyor extends ConveyorSection {
  build(beltMaterial, rubberMaterial) {
    this.sideFrames(0.16);
    this.legs();
    this.guides();
    const W = this.W, L = this.seg.len;
    const mid = pathPoint(this.path, this.sA + L / 2, 0, this.top);
    const th = this.seg.th0;
    // superfície da correia (UV em metros ao longo do comprimento)
    const g = new THREE.PlaneGeometry(W, L);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * L);
    g.rotateX(-Math.PI / 2);
    const belt = new THREE.Mesh(g, beltMaterial);
    belt.position.copy(mid).setY(this.top + 0.001);
    belt.rotation.y = -th - Math.PI / 2;
    belt.receiveShadow = true;
    this.parent.add(belt);
    // corpo/retorno da correia
    const body = box(this.parent, L, 0.05, W - 0.01, rubberMaterial, mid.x, this.top - 0.026, mid.z, { ry: -th, cast: false });
    body.receiveShadow = false;
    // tambores
    for (const s of [this.sA + 0.04, this.sB - 0.04]) {
      rod(this.parent, pathPoint(this.path, s, W / 2 + 0.01, this.top - 0.045), pathPoint(this.path, s, -W / 2 - 0.01, this.top - 0.045), 0.045, 'stainless', { segments: 16 });
    }
    // motorredutor pendurado SOB a correia, entre as longarinas (não sai para as passarelas nem para as junções),
    // com transmissão por corrente (protetor) até o eixo do tambor de descarga
    const m = pathPoint(this.path, this.sB - 0.36, 0, this.top - 0.25);
    const motor = new THREE.Group();
    motor.position.copy(m);
    motor.rotation.y = -th;
    this.parent.add(motor);
    box(motor, 0.16, 0.16, 0.14, 'stainless', 0, 0, 0.12);
    cyl(motor, 0.07, 0.26, 'stainless', 0, 0, -0.07, { rx: Math.PI / 2, segments: 16 });
    box(motor, 0.08, 0.06, 0.08, 'plasticGray', 0, 0.11, -0.05);
    box(motor, 0.3, 0.02, 0.03, 'stainless', 0, 0.1, 0.12);                               // console preso às longarinas
    const ca = pathPoint(this.path, this.sB - 0.36, W / 2 - 0.035, this.top - 0.25);
    const cb = pathPoint(this.path, this.sB - 0.04, W / 2 - 0.035, this.top - 0.045);
    beam(this.parent, ca, cb, 0.035, 0.11, 'motorGray', { cast: false });                    // protetor da corrente
  }
}

/**
 * ESTEIRA DE CORREIA INCLINADA (reta): correia com tambores, longarinas, guias laterais,
 * motorredutor no tambor inferior e pés até o piso acompanhando a inclinação.
 * Usada pela Conveyor com `def.incline` (a caixa permanece apoiada na correia durante a descida).
 */
export class InclineBelt {
  constructor(conveyor) {
    this.c = conveyor;
  }

  build(beltMaterial, rubberMaterial) {
    const c = this.c, L = c.path.length, W = c.width;
    const a = c.slope;
    const mid = c.path.getPose(L / 2);
    const g = new THREE.Group();
    g.position.set(mid.x, c.topAt(L / 2), mid.z);
    g.rotation.set(0, -mid.theta, a, 'YXZ');
    c.root.add(g);
    const Ls = L / Math.cos(a);   // comprimento ao longo da rampa: cobre o vão horizontal inteiro (sem buraco nas pontas)
    // correia (UV em metros ao longo do comprimento) + corpo/retorno
    const bg = new THREE.PlaneGeometry(W, Ls);
    const uv = bg.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * Ls);
    bg.rotateX(-Math.PI / 2);
    bg.rotateY(Math.PI / 2);
    const belt = new THREE.Mesh(bg, beltMaterial);
    belt.position.y = 0.001;
    belt.receiveShadow = true;
    g.add(belt);
    box(g, Ls, 0.05, W - 0.01, rubberMaterial, 0, -0.026, 0, { cast: false });
    for (const s of [-1, 1]) {
      box(g, Ls + 0.1, 0.16, 0.04, 'stainless', 0, -0.085, s * (W / 2 + 0.025));           // longarinas
      box(g, Ls, 0.05, 0.012, 'labelWhite', 0, 0.11, s * (W / 2 - 0.035), { cast: false });  // guias
      for (let k = 0; k <= Math.round(Ls / 0.9); k++) {
        box(g, 0.012, 0.12, 0.025, 'stainless', -Ls / 2 + (Ls * k) / Math.round(Ls / 0.9), 0.05, s * (W / 2 + 0.03), { cast: false });
      }
    }
    for (const x of [-Ls / 2 + 0.04, Ls / 2 - 0.04]) cyl(g, 0.045, W + 0.02, 'stainless', x, -0.045, 0, { rx: Math.PI / 2, segments: 16 });
    // motorredutor no tambor da extremidade de descarga
    const m = new THREE.Group();
    m.position.set(Ls / 2 - 0.1, -0.09, -(W / 2 + 0.115));   // encostado na longarina
    g.add(m);
    box(m, 0.16, 0.16, 0.14, 'stainless', 0, 0, 0);
    cyl(m, 0.07, 0.26, 'stainless', 0, 0, -0.19, { rx: Math.PI / 2, segments: 16 });
    // pés verticais (piso ou base de apoio) acompanhando a altura da esteira
    const n = Math.max(2, Math.round(L / 1.6));
    // noStartLeg: o início apoia no último pé da esteira anterior (sem pilares duplicados na junção)
    for (let k = c.def.noStartLeg ? 1 : 0; k <= n; k++) {
      const s = 0.12 + ((L - 0.24) * k) / n;
      const yTop = c.topAt(s) - 0.17;
      const pl = pathPoint(c.path, s, W / 2 + 0.02, 0), pr = pathPoint(c.path, s, -(W / 2 + 0.02), 0);
      // rampa SUSPENSA (buffer em andares): tirantes até a rampa de cima (hangAbove m acima) ou à cobertura
      if (c.def.hangAbove || c.def.hangTo) {
        for (const p of [pl, pr]) {
          const yt = c.def.hangAbove ? c.topAt(s) + c.def.hangAbove - 0.25 : (c.def.hangTo(p.x, p.z) ?? c.def.hangTo.roof(p.z));
          box(c.root, 0.02, yt - yTop, 0.02, 'galvanized', p.x, (yt + yTop) / 2, p.z, { cast: false });
        }
        beam(c.root, V(pl.x, yTop - 0.02, pl.z), V(pr.x, yTop - 0.02, pr.z), 0.04, 0.04, 'steelPainted');
        continue;
      }
      for (const p of [pl, pr]) {
        const y0 = c.def.legBaseAt ? c.def.legBaseAt(p.x, p.z) : 0;
        beam(c.root, V(p.x, y0 + 0.06, p.z), V(p.x, yTop, p.z), 0.07, 0.07, 'steelPainted');
        cyl(c.root, 0.04, 0.012, 'plasticBlack', p.x, y0 + 0.006, p.z, { segments: 10, cast: false });
      }
      beam(c.root, V(pl.x, yTop - 0.02, pl.z), V(pr.x, yTop - 0.02, pr.z), 0.04, 0.04, 'steelPainted');
      if (yTop > 1.2) beam(c.root, V(pl.x, 0.35, pl.z), V(pr.x, 0.35, pr.z), 0.03, 0.03, 'steelPainted');
    }
  }
}
