import * as THREE from 'three';
import { box, cyl, tube, V } from '../scene/Prims.js';
import { materials } from '../materials/MaterialLibrary.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { tween, ease } from '../animation/Tween.js';

/**
 * GARRA DE CORTINA DE ROLETES (garra de fardos/camada) — referência: capturas da garra que pega VÁRIOS
 * fardos de uma vez e os deposita no palete.
 *
 *   cabeçote: flange → placa adaptadora → quadro superior de perfis, ilha de válvulas (mangueiras azuis)
 *   e 4 PRENSAS brancas (cilindros verticais) que seguram os fardos por cima;
 *   corpo: duas CHAPAS LATERAIS pretas com janelas, GRAMPOS laterais (tubos de aço pneumáticos) e a
 *   CORTINA de ~18 roletes de aço que corre por baixo da camada (fechada) e recolhe subindo pela face
 *   da ponta +X (aberta), acionada por motorredutor no topo da ponta.
 *
 * Montada GIRADA no flange: roletes recolhidos à esquerda (−X da ferramenta) e a BOCA aberta à direita
 * (+X). Pega como uma PÁ (scoop): chega de lado na altura da mesa com a cortina fechada (piso de roletes),
 * avança por baixo da camada com os roletes girando, prende (grampos + prensas), levanta um pouco e volta
 * por onde veio. No palete abre a cortina e a camada assenta.
 *
 * Interface comum: configureFor / actuate / hold / release; modo pá: grip / closeStep / finishClose /
 * grip / wobble / releaseLayer (corrente de roletes + animação dos fardos ao pegar e ao soltar).
 * TCP = topo da camada (sapatas das prensas), y = −TOOL_LENGTH no referencial do flange.
 */
export const ROLLER = {
  sizeX: 1.2,           // vão interno no sentido da cortina (sentido do avanço da pá)
  sizeZ: 1.28,          // vão interno entre as chapas laterais (cabe o lado de 1,20 m do palete)
  TOOL_LENGTH: 0.62,    // do topo do cabeçote ao TCP
  spacer: 0.35,         // coluna prolongadora flange → cabeçote (a garra passa abaixo do punho do robô)
  rollers: 18,
  rollerRadius: 0.024,
  actuateTime: 1.1,     // fechar/abrir a cortina (com grampos e prensas)
  placeLift: 0.05,      // deposita com a cortina logo acima da camada de baixo (a camada assenta ao abrir)
};

const _m = new THREE.Matrix4();
const _p2 = new THREE.Vector2();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _z = new THREE.Vector3(0, 0, 1);
const RISE = 0.6;                          // altura da corrente na boca/ponta (fundo → trilho superior)
const U_OPEN = ROLLER.sizeX;              // recolhida: ponta ESQUERDA + trilho superior (boca livre)
const LIFT = 0.012;                        // os fardos sobem para cima dos roletes
const TILT = 0.07;                         // inclinação máx. do fardo ao passar o rolete (rad ≈ 4°)

export class RollerGripper {
  /** Posição da cortina recolhida (boca livre). */
  static OPEN = U_OPEN;
  constructor(parent) {
    const R = ROLLER, hx = R.sizeX / 2, hz = R.sizeZ / 2, L = R.TOOL_LENGTH;
    this.length = L + R.spacer;   // TCP abaixo do flange (com o prolongador)
    this.placeLift = R.placeLift;
    this.scoop = true;
    this.root = new THREE.Group();
    this.root.name = 'RollerGripper';
    parent.add(this.root);
    // montagem girada 180° no flange: roletes (lado recolhido) à esquerda, boca aberta à direita
    this.model = new THREE.Group();
    this.model.rotation.y = Math.PI;
    this.model.position.y = -R.spacer;
    this.root.add(this.model);
    // prolongador: coluna com flanges entre o flange do robô e o cabeçote
    const ad = new THREE.Group();
    this.root.add(ad);
    cyl(ad, 0.12, 0.03, 'motorGray', 0, -0.015, 0, { segments: 20 });
    cyl(ad, 0.075, R.spacer, 'steelPainted', 0, -R.spacer / 2, 0, { segments: 16 });
    cyl(ad, 0.12, 0.03, 'motorGray', 0, -R.spacer + 0.015, 0, { segments: 20 });
    tube(ad, [V(0.09, -0.02, 0.05), V(0.12, -R.spacer / 2, 0.08), V(0.1, -R.spacer - 0.05, 0.12)], 0.014, 'cable');
    mergeStatic(ad, { name: 'rollerSpacer' });
    this.u0 = U_OPEN;   // posição da cortina na corrente (U_OPEN = recolhida; 0 = piso completo)
    this.gripK = 0;     // 0 grampos/prensas abertos → 1 apertados
    this.held = [];
    this.layerHalf = { x: 0.5, z: 0.45 };
    this.boxHeight = 0.3;

    // ── cabeçote fixo no flange ──
    const top = new THREE.Group();
    this.model.add(top);
    const yF = -0.17;
    cyl(top, 0.13, 0.04, 'motorGray', 0, -0.02, 0, { segments: 20 });             // flange
    box(top, 0.36, 0.03, 0.36, 'steelPainted', 0, -0.055, 0);                      // placa adaptadora
    cyl(top, 0.09, 0.07, 'steelDark', 0, -0.105, 0, { segments: 16 });
    for (const s of [-1, 1]) {
      box(top, 2 * hx + 0.1, 0.08, 0.08, 'aluminium', 0, yF, s * (hz - 0.06));      // perfis longitudinais
      box(top, 0.08, 0.08, 2 * hz - 0.12, 'aluminium', s * (hx - 0.02), yF, 0);     // perfis das pontas
    }
    box(top, 0.1, 0.08, 2 * hz - 0.12, 'aluminium', 0, yF, 0);                       // travessas do flange
    box(top, 2 * hx, 0.08, 0.1, 'aluminium', 0, yF, 0);
    // ilha de válvulas + mangueiras azuis
    box(top, 0.36, 0.07, 0.12, 'plasticGray', -0.32, yF + 0.075, 0.2);
    for (let i = 0; i < 6; i++) cyl(top, 0.012, 0.08, 'galvanized', -0.46 + i * 0.056, yF + 0.145, 0.2, { segments: 8 });
    for (const [x, z] of [[-0.5 * hx, -0.45 * hz], [0.5 * hx, -0.45 * hz], [-0.5 * hx, 0.45 * hz], [0.5 * hx, 0.45 * hz]]) {
      tube(top, [V(-0.32, yF + 0.12, 0.26), V((x - 0.32) / 2, yF + 0.2, (z + 0.26) / 2), V(x, yF - 0.04, z)], 0.008, 'plasticBlue');
      box(top, 0.07, 0.2, 0.09, 'labelWhite', x, yF - 0.14, z);                      // corpo da prensa (branco)
      cyl(top, 0.026, 0.05, 'galvanized', x, yF - 0.02, z, { segments: 10 });
    }
    tube(top, [V(0.06, -0.12, 0.06), V(0.05, 0.08, 0.1), V(0.03, 0.3, 0.06)], 0.014, 'cable');
    mergeStatic(top, { name: 'rollerGripperHead' });

    // prensas: hastes e sapatas que descem até o topo da camada (TCP)
    this.pressers = new THREE.Group();
    this.pressers.userData.dynamic = true;
    this.model.add(this.pressers);
    for (const x of [-0.5 * hx, 0.5 * hx]) for (const z of [-0.45 * hz, 0.45 * hz]) {
      cyl(this.pressers, 0.012, 0.32, 'stainless', x, 0.17, z, { segments: 8 });
      box(this.pressers, 0.16, 0.02, 0.16, 'rubber', x, 0.01, z);
    }
    mergeStatic(this.pressers, { name: 'rollerPressers' });

    // ── corpo: chapas, cortina e grampos (acompanha a altura do fardo) ──
    this.body = new THREE.Group();
    this.model.add(this.body);
    const st = new THREE.Group();
    this.body.add(st);
    const x0 = -hx - 0.06, x1 = hx + 0.12, y0 = 0.012, y1 = 0.66, yw0 = 0.12, yw1 = 0.46;
    const strip = (a, b, ya, yb, z) => box(st, b - a, yb - ya, 0.025, 'steelDark', (a + b) / 2, (ya + yb) / 2, z);
    for (const s of [-1, 1]) {
      const z = s * (hz + 0.0125);
      // chapa lateral preta com janelas (2 janelas largas e um rasgo central, como na referência)
      strip(x0, x1, y0, yw0, z);
      strip(x0, x1, yw1, y1, z);
      for (const [a, b] of [[x0, -0.58], [-0.26, -0.07], [0.07, 0.26], [0.58, x1]]) strip(a, b, yw0, yw1, z);
      // cilindros dos grampos (por fora da chapa) e travessa de guia interna
      for (const x of [-0.42, 0.42]) cyl(st, 0.03, 0.16, 'galvanized', x, 0.28, s * (hz + 0.11), { rx: Math.PI / 2, segments: 12 });
      box(st, 2 * hx, 0.03, 0.03, 'stainless', 0, 0.5, s * (hz - 0.03));
      // ponta −X: montantes; ponta +X: guias da cortina e trilho superior de retorno
      box(st, 0.06, y1 - y0, 0.06, 'steelDark', -hx - 0.03, (y0 + y1) / 2, s * (hz - 0.02));
      box(st, 0.05, y1 - y0 + 0.08, 0.04, 'galvanized', hx + 0.06, (y0 + y1) / 2 + 0.04, s * (hz - 0.005));
      box(st, 2 * hx, 0.04, 0.04, 'galvanized', 0, y1 - 0.04, s * (hz - 0.005));
    }
    box(st, 0.06, 0.06, 2 * hz, 'steelDark', -hx - 0.03, y1 - 0.03, 0);
    // motorredutor da cortina no topo da ponta +X
    box(st, 0.24, 0.2, 0.2, 'plasticBlack', hx + 0.04, y1 + 0.12, -hz + 0.16);
    cyl(st, 0.07, 0.12, 'motorGray', hx + 0.04, y1 + 0.12, -hz + 0.02, { rx: Math.PI / 2, segments: 14 });
    mergeStatic(st, { name: 'rollerGripperBody' });

    // grampos laterais: tubo de aço ao longo de X com face de borracha
    this.clamps = [-1, 1].map((s) => {
      const g = new THREE.Group();
      g.userData.dynamic = true;
      g.userData.side = s;
      this.body.add(g);
      cyl(g, 0.03, 2 * hx - 0.12, 'stainless', 0, 0, 0, { rz: Math.PI / 2, segments: 12 });
      box(g, 2 * hx - 0.16, 0.05, 0.012, 'rubber', 0, 0, -s * 0.032);
      mergeStatic(g, { name: 'rollerClamp' });
      return g;
    });

    // cortina em CORRENTE (referencial da ferramenta, sem o giro de montagem: boca em +X)
    this.chain = new THREE.Group();
    this.root.add(this.chain);
    const geo = new THREE.CylinderGeometry(R.rollerRadius, R.rollerRadius, 2 * hz - 0.01, 10).rotateX(Math.PI / 2);
    this.curtain = new THREE.InstancedMesh(geo, materials.get('stainless'), R.rollers);
    this.curtain.frustumCulled = false;
    this.curtain.castShadow = true;
    this.chain.add(this.curtain);
    this.apply();
  }

  /** Ajusta grampos e o corpo à camada (o topo dos roletes fica LIFT acima da base dos fardos). */
  configureFor(halfX, halfZ, boxHeight = this.boxHeight) {
    this.layerHalf = { x: halfX, z: halfZ };
    this.boxHeight = boxHeight;
    this.apply();
  }

  /** Compatibilidade (estado único): 1 = cortina fechada e camada apertada. */
  get closed() { return this.gripK; }
  set closed(v) { this.gripK = v; this.u0 = (1 - v) * U_OPEN; }

  /**
   * Percurso da corrente (u em metros): FUNDO da boca (+X) para a esquerda · sobe pela ponta ESQUERDA ·
   * trilho SUPERIOR para a direita. A cortina ocupa [u0, u0 + L]: u0 = 0 → piso completo; u0 = U_OPEN →
   * recolhida na ponta esquerda e no trilho de cima (a boca, à direita, fica livre). Ao fechar, os roletes
   * descem pela ESQUERDA e o piso cresce da esquerda para a direita por baixo dos fardos.
   */
  pathAt(u, out) {
    const L = ROLLER.sizeX, hx = L / 2, yb = -ROLLER.rollerRadius;
    if (u <= L) return out.set(hx - u, yb);
    if (u <= L + RISE) return out.set(-hx, yb + (u - L));
    return out.set(-hx + (u - L - RISE), yb + RISE);
  }

  apply() {
    const R = ROLLER, hz = R.sizeZ / 2, N = R.rollers, pitch = R.sizeX / N;
    const h = this.boxHeight;
    this.body.position.y = -R.TOOL_LENGTH - h;   // topo dos roletes rente à base dos fardos (eles não sobem nem afundam ao pegar)
    this.chain.position.y = this.model.position.y + this.body.position.y;
    for (let i = 0; i < N; i++) {
      const u = this.u0 + (i + 0.5) * pitch;
      this.pathAt(u, _p2);
      // cada rolete gira conforme anda na corrente (rola sob os fardos no fundo)
      this.curtain.setMatrixAt(i, _m.makeRotationZ(-u / R.rollerRadius).setPosition(_p2.x, _p2.y, 0));
    }
    this.curtain.instanceMatrix.needsUpdate = true;
    for (const g of this.clamps) {
      const s = g.userData.side;
      g.position.set(0, h * 0.55 + LIFT, s * THREE.MathUtils.lerp(hz - 0.06, Math.min(hz - 0.06, this.layerHalf.z + 0.035), this.gripK));
    }
    this.pressers.position.y = -R.TOOL_LENGTH + LIFT + 0.01 + (1 - this.gripK) * 0.08;
  }

  /** Genérico (fecha/abre tudo junto). */
  *actuate(on) {
    const u0 = this.u0, g0 = this.gripK, to = on ? 1 : 0;
    yield* tween(ROLLER.actuateTime, (t) => {
      this.u0 = u0 + ((1 - to) * U_OPEN - u0) * t;
      this.gripK = g0 + (to - g0) * t;
      this.apply();
    }, ease.inOutQuad);
  }

  // ───────────────────────── pega em PÁ ─────────────────────────

  /**
   * Fecha a cortina (k: 0 → 1) enquanto a garra SAI da mesa levando a camada presa pelos braços de pressão —
   * como uma pá recolhendo areia: os roletes descem pela ESQUERDA e o piso cresce por baixo dos fardos na
   * mesma medida em que a garra se afasta. Os fardos NÃO reagem (sem subir, inclinar ou balançar): seguem
   * rígidos com a garra; a única animação deles é a onda ao soltar no palete (releaseLayer).
   */
  closeStep(k) {
    this.u0 = U_OPEN * (1 - THREE.MathUtils.clamp(k, 0, 1));
    this.apply();
  }

  /** Cortina totalmente fechada (garante o estado final, sem mexer nos fardos). */
  finishClose() {
    this.closeStep(1);
  }

  *grip(on, duration = 0.6) {
    const g0 = this.gripK, to = on ? 1 : 0;
    yield* tween(duration, (t) => { this.gripK = g0 + (to - g0) * t; this.apply(); }, ease.inOutQuad);
  }

  /** Prende os fardos na garra (mantém a pose no mundo) e guarda a pose de cada um para as animações. */
  hold(boxes) {
    this.held = boxes;
    for (const b of boxes) this.root.attach(b.mesh);
    this.heldBase = boxes.map((b) => ({ b, pos: b.mesh.position.clone(), q: b.mesh.quaternion.clone() }));
  }

  /** Mantido por compatibilidade: os fardos seguem rígidos ao levantar (sem balanço). */
  wobble() {}

  /**
   * SOLTA no palete: os grampos abrem e a corrente recolhe o piso para a ESQUERDA — o apoio some da
   * direita para a esquerda e cada fardo inclina e cai os `drop` metros até a camada de baixo.
   */
  *releaseLayer(drop, rigid = false) {
    yield* this.grip(false, 0.3);
    const L = ROLLER.sizeX, hx = L / 2;
    const boxes = (this.heldBase ?? []).map((s) => ({ ...s, half: halfAlongX(s) }));
    yield* tween(1.0, (t) => {
      this.u0 = Math.min(U_OPEN, t * 1.15 * L);
      this.apply();
      const front = hx - this.u0;                            // borda direita do piso que resta
      for (const s of boxes) {
        const f = THREE.MathUtils.clamp(((s.pos.x + s.half) - front) / (2 * s.half), 0, 1);
        const fall = f * f * (3 - 2 * f);
        s.b.mesh.position.copy(s.pos);
        s.b.mesh.position.y -= drop * fall - 0.006 * Math.sin(Math.PI * Math.min(1, f * 1.4));   // assenta com um quique
        s.b.mesh.quaternion.copy(s.q);
        if (!rigid) s.b.mesh.quaternion.premultiply(_q.setFromAxisAngle(_z, -TILT * 1.3 * Math.sin(Math.PI * f)));
      }
    }, ease.linear ?? ((x) => x));
  }

  release() {
    const b = this.held;
    this.held = [];
    this.heldBase = null;
    return b;
  }
}

/** Meio comprimento do fardo ao longo do X da garra (pela sua guinada em relação à garra). */
function halfAlongX(s) {
  const psi = new THREE.Euler().setFromQuaternion(s.q, 'YXZ').y;
  return (Math.abs(Math.cos(psi)) * s.b.size[0] + Math.abs(Math.sin(psi)) * s.b.size[1]) / 2;
}
