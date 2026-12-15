import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { box, cyl, beam, V } from '../scene/Prims.js';
import { IndustrialSensor } from '../sensors/IndustrialSensor.js';
import { Interactable } from '../interaction/Interactable.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { boxTraffic } from './BoxTraffic.js';

const CC = industrialConfig.conveyor;
const HALF = 0.65;       // meia-largura do módulo (entradas/saída nas bordas)
const GAP = 0.08;        // folga entre caixas no sentido da saída (além das dimensões reais)
const _w = new THREE.Vector3();
const TILE = 0.2;        // a textura da esteira modular representa 0,20 × 0,20 m

/** Esteira modular plástica (trama de módulos com furos retangulares) — textura própria, animada. */
let beltTex = null;
function modularBeltTexture() {
  if (beltTex) return beltTex;
  if (typeof document === 'undefined') return (beltTex = new THREE.Texture());
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#4a4e53';
  g.fillRect(0, 0, 256, 256);
  // 8 fileiras de módulos (passo 25 mm) com furos alternados e emendas entre módulos
  for (let row = 0; row < 8; row++) {
    const y = row * 32;
    g.fillStyle = '#3d4146';
    g.fillRect(0, y, 256, 3);                                 // emenda (pino de articulação)
    const off = row % 2 ? 16 : 0;
    for (let x = -32 + off; x < 256; x += 32) {
      g.fillStyle = '#1e2023';
      g.fillRect(x + 6, y + 8, 20, 18);                         // furo do módulo
      g.fillStyle = '#5a5f65';
      g.fillRect(x + 6, y + 8, 20, 2);                          // borda iluminada do furo
    }
  }
  beltTex = new THREE.CanvasTexture(c);
  beltTex.colorSpace = THREE.SRGBColorSpace;
  beltTex.wrapS = beltTex.wrapT = THREE.RepeatWrapping;
  beltTex.anisotropy = 4;
  return beltTex;
}

/**
 * MERGE — esteira MODULAR PLÁSTICA (1,3 × 1,3 m) como as de linha real: trama perfurada sobre perfis de
 * alumínio, guias laterais de polietileno branco em suportes e guia de convergência diagonal. Fixa: recebe caixas de mais de uma
 * direção e entrega todas em linha reta pela saída. Não gira: só as caixas se movem — a que chega de
 * lado desliza na diagonal sobre a mesa larga SEM girar (mantém a orientação), a que chega por trás
 * segue reta. Nenhuma caixa invade outra (verificação de tráfego a cada passo).
 *
 * Cada entrada é um Conveyor cujo `output` aponta para `merge.input(i)` (interface canAccept/accept).
 */
export class MergeConveyor {
  constructor({ id, name, parent, at, top, outHeading, speed, sensorId, legBaseAt = null }) {
    this.id = id;
    this.name = name;
    this.at = at;
    this.top = top;
    this.speed = speed ?? CC.speed;
    this.outTheta = THREE.MathUtils.degToRad(outHeading);
    this.inputs = [];
    this.next = null;
    this.items = [];        // { b, from, theta0, d, len } — caixas sobre o merge, em ordem de entrada
    this.merged = 0;
    this.root = new THREE.Group();
    this.root.name = `Merge:${id}`;
    this.root.position.set(at.x, top, at.z);
    this.root.rotation.y = -this.outTheta;   // local +X = sentido da saída
    parent.add(this.root);

    // Referencial local: +X = saída; entrada do coletor pela borda +Z; entrada de trás (junção) pela borda −X.
    const r = this.root, F = HALF * 2, W = CC.width;
    // perfis de alumínio sob a trama (as 4 bordas) e eixos das rodas dentadas nas pontas
    for (const sz of [-1, 1]) box(r, F + 0.1, 0.11, 0.045, 'aluminium', 0, -0.075, sz * (HALF + 0.022));
    for (const sx of [-1, 1]) {
      box(r, 0.045, 0.11, F, 'aluminium', sx * (HALF + 0.022), -0.075, 0);
      cyl(r, 0.035, F, 'steelDark', sx * (HALF - 0.04), -0.045, 0, { rx: Math.PI / 2, segments: 14 });
    }
    box(r, F - 0.1, 0.03, F - 0.1, 'plasticBlack', 0, -0.075, 0, { cast: false });          // retorno da esteira
    // pés até o piso de apoio (mezanino), com travessas
    const base = (legBaseAt?.(at.x, at.z) ?? 0) - top;
    const legH = -0.13 - base;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(r, 0.06, legH, 0.06, 'aluminium', sx * (HALF - 0.06), base + legH / 2, sz * (HALF - 0.06));
      box(r, 0.12, 0.012, 0.12, 'steelDark', sx * (HALF - 0.06), base + 0.006, sz * (HALF - 0.06));
    }
    for (const sz of [-1, 1]) box(r, F - 0.12, 0.05, 0.04, 'aluminium', 0, base + 0.25, sz * (HALF - 0.06));
    // motorredutor na ponta da saída, do lado do coletor (fora da abertura; a passarela fica livre)
    cyl(r, 0.075, 0.24, 'motorGray', HALF - 0.06, -0.075, HALF + 0.2, { rx: Math.PI / 2, segments: 16 });
    box(r, 0.16, 0.16, 0.12, 'motorGray', HALF - 0.06, -0.075, HALF + 0.07);
    box(r, 0.1, 0.06, 0.1, 'plasticBlack', HALF - 0.06, 0.035, HALF + 0.2);                // caixa de ligação

    // GUIAS de polietileno (faixa branca) em suportes de alumínio — deixam livres as 2 entradas e a saída
    const gy = 0.1, gIn = HALF - 0.03, open = W / 2;        // aberturas = largura das esteiras que chegam
    const rail = (ax, az, bx, bz, nx, nz) => {
      beam(r, V(ax, gy, az), V(bx, gy, bz), 0.014, 0.06, 'labelWhite', { cast: false });
      const len = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(len / 0.35) + 1);
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1), px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
        const ox = px + nx * 0.055, oz = pz + nz * 0.055;          // poste por fora da guia
        box(r, 0.025, 0.24, 0.025, 'aluminium', ox, gy - 0.1, oz, { cast: false });
        beam(r, V(ox, gy, oz), V(px + nx * 0.008, gy, pz + nz * 0.008), 0.02, 0.02, 'aluminium', { cast: false });
      }
    };
    rail(-HALF, -gIn, HALF, -gIn, 0, -1);                            // lado externo, reta até a saída
    rail(-gIn, -open - 0.03, -gIn, -gIn, -1, 0);                     // fundo, dos dois lados da entrada de trás
    rail(-gIn, open + 0.03, -gIn, gIn, -1, 0);
    rail(-HALF, gIn, -open - 0.03, gIn, 0, 1);                       // borda do coletor antes da abertura
    const d = Math.SQRT1_2;
    rail(open + 0.02, gIn, HALF, open, d, d);                        // convergência: afunila até a saída
    mergeStatic(r, { name: id });

    // trama modular (fora do bake: a textura anda com a esteira)
    this.beltMat = new THREE.MeshStandardMaterial({ name: 'modularBelt', map: modularBeltTexture().clone(), roughness: 0.62, metalness: 0 });
    this.beltMat.map.repeat.set(F / TILE, F / TILE);
    this.beltMat.map.needsUpdate = true;
    const deck = new THREE.Mesh(new THREE.PlaneGeometry(F, F), this.beltMat);
    deck.rotation.x = -Math.PI / 2;
    deck.position.y = -0.002;
    deck.receiveShadow = true;
    deck.userData.noBake = true;
    r.add(deck);

    this.sensor = new IndustrialSensor({
      id: sensorId, type: 'photoelectric', parent: r, description: 'Caixa no merge',
      position: V(0.25, 0.05, -(HALF + 0.07)), yaw: -Math.PI / 2, beamLength: F + 0.14, mount: { drop: 0.07, reach: 0.048 },
    });
    this.sensor.group.removeFromParent();   // só a lógica: a peça ficava solta sobre a passarela (sem estrutura do lado de fora)
    this.interactable = new Interactable({
      id, name, kind: 'conveyor', parent: r, size: [F, 0.5, F], offset: [0, 0, 0], panelOffset: [0, 1.4, 0],
      getInfo: () => ({
        title: name,
        status: this.items.length ? 'EM MOVIMENTO' : 'AGUARDANDO',
        statusColor: this.items.length ? '#33d17a' : '#9aa3ab',
        rows: [
          ['ENTRADAS', this.inputs.map((i) => i.conveyor.def.name).join(' · ') || '—'],
          ['SAÍDA', 'reta, sentido esquerdo → sorter'],
          ['CAIXAS NO MERGE', String(this.items.length)],
          ['CAIXAS UNIDAS', String(this.merged)],
        ],
      }),
    });
  }

  /** Registra uma entrada (a linha deve terminar na borda do módulo). Retorna o alvo para o `output`. */
  addInput(conveyor) {
    const i = this.inputs.length;
    this.inputs.push({ conveyor });
    return {
      canAccept: (b) => this.canAccept(b),
      accept: (b) => this.accept(b),
    };
  }

  /** Comprimento da caixa no sentido da saída (a orientação dela não muda sobre o merge). */
  along(b) {
    const a = this.outTheta + (b.yaw ?? 0) + (b.extraYaw ?? 0);
    return Math.abs(Math.cos(a)) * b.size[0] + Math.abs(Math.sin(a)) * b.size[1];
  }

  /**
   * Entra se a caixa anterior já abriu o espaço da pegada real das duas (+ folga) e se a borda de
   * entrada está livre de qualquer caixa (as que vêm da outra entrada cruzam a mesa na diagonal).
   */
  canAccept(b) {
    const last = this.items[this.items.length - 1];
    if (last && last.d < (this.along(last.b) + (b ? this.along(b) : 0.6)) / 2 + GAP) return false;
    if (b?.tp && boxTraffic.blocked(b, b.tp.x, b.tp.y, b.tp.z, b.tp.psi)) return false;
    return true;
  }

  accept(b) {
    this.root.attach(b.mesh);
    const from = b.mesh.position.clone();                   // ponto de entrada (borda), referencial do merge
    const out = new THREE.Vector3(this.halfLength ?? HALF, from.y, 0); // layout: real outlet edge
    const ctrl = new THREE.Vector3(0, from.y, 0);            // curva pelo centro da mesa
    const curve = new THREE.QuadraticBezierCurve3(from, ctrl, out);
    b.onConveyor = this;
    this.items.push({ b, curve, len: curve.getLength(), d: 0, rot: b.mesh.rotation.y });
    this.register(this.items[this.items.length - 1]);
  }

  /** Pose da caixa no mundo (para o controle de tráfego). */
  register(it) {
    _w.copy(it.b.mesh.position);
    this.root.localToWorld(_w);
    boxTraffic.set(it.b, _w.x, _w.y, _w.z, it.rot + this.root.rotation.y);
  }

  update(dt, running) {
    this.sensor.setDetected(this.items.length > 0);
    if (!running) return;
    this.beltMat.map.offset.x -= (this.speed * dt) / TILE;   // trama andando no sentido da saída
    for (let k = 0; k < this.items.length; k++) {
      const it = this.items[k];
      const prev = this.items[k - 1];
      // acumulação: mantém distância da caixa à frente (que sai primeiro)
      const cap = prev ? Math.max(it.d, prev.d - (this.along(prev.b) + this.along(it.b)) / 2 - GAP) : it.len;
      // entrou neste passo vinda de uma esteira que já andou: espera o próximo (senão anda duas vezes num quadro)
      const d = it.hold ? it.d : Math.min(it.len, cap, it.d + this.speed * dt);
      it.hold = false;
      if (d > it.d) {
        // só avança se a nova posição não invadir outra caixa (posição pelo comprimento real do trajeto: velocidade constante)
        it.curve.getPointAt(it.len > 0 ? d / it.len : 1, _w);
        this.root.localToWorld(_w);
        if (!boxTraffic.blocked(it.b, _w.x, _w.y, _w.z, it.rot + this.root.rotation.y)) it.d = d;
      }
      it.curve.getPointAt(it.len > 0 ? Math.min(1, it.d / it.len) : 1, it.b.mesh.position);
      it.b.mesh.rotation.set(0, it.rot, 0);   // orientação constante: muda de direção sem girar
      this.register(it);
    }
    // a caixa da frente sai para a linha seguinte
    const head = this.items[0];
    if (head && head.d >= head.len - 1e-4 && this.next && this.next.canAccept(head.b)) {
      this.items.shift();
      this.merged += 1;
      this.next.accept(head.b);
    }
  }

  get boxes() {
    return this.items.map((i) => i.b);
  }
}
