import * as THREE from 'three';
import { cellLayout as L, PLANT_GEOM as G } from '../config/cellLayout.js';
import { plantCells, plantFloorCount, floorsFor, plantExitCount, exitsFor, exitGroups, EXIT_DZ } from '../config/plant.js';
import { colliders } from '../interaction/Colliders.js';

const BLUE = 0x2f6fe0, RED = 0xd23c32;
const fmt = (v) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
const two = (n) => String(n).padStart(2, '0');

/**
 * BLUEPRINT da planta: antes de mudar a quantidade de células, mostra em 3D (semitransparente) o que
 * vai entrar — células novas na posição prevista (cerca, carrossel, robô, mesa sobre a ponte, entrada
 * de paletes e magazine, trecho de mezanino/linha superior, IHM) e o andar extra do buffer — ou, em
 * vermelho, as células que vão sair. report() verifica alinhamento, espaço e colisões.
 * Nada é criado de verdade até a confirmação (applyPlantCells recarrega com a planta nova).
 */
export class PlantBlueprint {
  constructor({ scene, cells, building = null }) {
    this.cells = cells;
    this.building = building;
    this.group = new THREE.Group();
    this.group.name = 'PlantBlueprint';
    this.group.userData.noBake = true;
    this.group.visible = false;
    scene.add(this.group);
    // deslocamentos do robô e da IHM em relação ao carrossel, por tipo de célula (posição par/ímpar)
    const off = (c, get) => { const p = get(c); return { x: p.x - c.def.carousel.center.x, z: p.z - c.def.carousel.center.z }; };
    const rb = (c) => { const v = new THREE.Vector3(); c.robot.base.getWorldPosition(v); return v; };
    const a = off(cells[0], rb), b = cells[1] ? off(cells[1], rb) : { x: -a.x, z: a.z };
    this.robotOff = [a, b];
    const ia = off(cells[0], (c) => c.def.operatorStation), ib = cells[1] ? off(cells[1], (c) => c.def.operatorStation) : { x: ia.x, z: ia.z };
    this.hmiOff = [ia, ib];
  }

  clear() {
    for (const o of [...this.group.children]) {
      o.removeFromParent();
      o.traverse((m) => { m.geometry?.dispose(); m.material?.map?.dispose(); });
    }
    this.group.visible = false;
    this.n = plantCells;
    if (this.building?.leftEnd) this.building.leftEnd.visible = true;
  }

  /** Volume de prévia: preenchimento translúcido + arestas. */
  part(w, h, d, x, y, z, color, { ry = 0, rz = 0, fill = 0.16, cyl = false } = {}) {
    const geo = cyl ? new THREE.CylinderGeometry(w, w, h, 40) : new THREE.BoxGeometry(w, h, d);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fill, depthWrite: false, toneMapped: false }));
    m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85, toneMapped: false })));
    m.position.set(x, y, z);
    m.rotation.set(0, ry, rz);
    m.renderOrder = 4;
    this.group.add(m);
    return m;
  }

  label(text, x, y, z, color) {
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    g.font = '600 44px Archivo, Arial, sans-serif';
    c.width = Math.ceil(g.measureText(text).width) + 40;
    c.height = 72;
    g.font = '600 44px Archivo, Arial, sans-serif';
    g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, c.width / 2, 38);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, toneMapped: false }));
    s.scale.set((0.5 * c.width) / c.height, 0.5, 1);
    s.position.set(x, y, z);
    s.renderOrder = 6;
    this.group.add(s);
  }

  /**
   * Mostra a prévia para `n` células; devolve o relatório (null se nada muda).
   * opts.changes: { índice: 'Vácuo → Cortina' } (troca de garra em célula existente) · opts.newTools: garra das novas.
   */
  preview(n, { changes = {}, newTools = [], floors = floorsFor(n), exits = exitsFor(n) } = {}) {
    this.clear();
    if (n === plantCells && !Object.keys(changes).length && floors === plantFloorCount && exits === plantExitCount) return null;
    this.n = n;
    this.floors = floors;
    this.exits = exits;
    const CZ = G.CZ, F = G.FENCE, tableZ = L.cells[0].pickTable.z, S = L.boxLine, top = S.topRowZ;
    if (n > plantCells) {
      for (let i = plantCells; i < n; i++) {
        const x = G.X01 - i * G.PITCH, ro = this.robotOff[i % 2], ho = this.hmiOff[i % 2];
        this.part(2 * F, 1.6, 2 * F, x, 0.8, CZ, BLUE, { fill: 0.05 });                       // área cercada
        this.part(2.85, 0.36, 0, x, 0.18, CZ, BLUE, { cyl: true });                           // carrossel (8 posições)
        this.part(0.42, 1.0, 0, x + ro.x, 0.5, CZ + ro.z, BLUE, { cyl: true });               // base do robô
        this.part(0.36, 1.9, 0.36, x + ro.x, 1.95, CZ + ro.z, BLUE);                          // braço
        this.part(1.28, 0.12, 1.1, x, S.top - 0.06, tableZ, BLUE);                             // mesa de camada
        this.part(1.7, 0.1, CZ + F - (tableZ - 0.8), x, G.MEZZ_Y - 0.05, (CZ + F + tableZ - 0.8) / 2, BLUE);   // ponte
        this.part(1.3, 0.16, 3.9, x, 0.58, 3.0, BLUE);                                         // entrada de paletes (frente)
        this.part(1.36, 2.1, 1.24, x, 1.05, 3.95, BLUE, { fill: 0.1 });                        // magazine (sob o mezanino)
        this.part(G.PITCH, 0.12, 2.6, x, G.MEZZ_Y - 0.06, 4.7, BLUE, { fill: 0.08 });          // passarela do mezanino
        this.part(G.PITCH, 0.12, 1.0, x, G.MEZZ_Y - 0.06, 2.9, BLUE, { fill: 0.08 });          // mezanino da linha
        this.part(G.PITCH, 0.16, 0.7, x, S.top - 0.08, top, BLUE);                             // linha superior
        this.part(0.5, 1.3, 0.4, x + ho.x, G.MEZZ_Y + 0.65, 4.6, BLUE);                        // IHM no mezanino
        this.label(`CÉLULA ${two(i + 1)} · ${newTools[i - plantCells] ?? 'prévia'}`, x, 5.2, CZ, BLUE);
      }
      // galpão estendido: piso acrescentado, paredes da frente/fundo e a nova parede esquerda (a atual some)
      const B = L.building, ext = (n - plantCells) * G.PITCH, nx = B.minX - ext, H = B.height;
      // piso da extensão sólido (o galpão continua) + paredes e cobertura novas em azul translúcido
      const floor = new THREE.Mesh(new THREE.BoxGeometry(ext, 0.02, B.maxZ - B.minZ), new THREE.MeshBasicMaterial({ color: 0xc9ccc8, toneMapped: false }));
      floor.position.set(B.minX - ext / 2, -0.005, (B.minZ + B.maxZ) / 2);
      this.group.add(floor);
      this.part(ext, 0.02, B.maxZ - B.minZ, B.minX - ext / 2, 0.012, (B.minZ + B.maxZ) / 2, BLUE, { fill: 0.08 });
      this.part(0.2, H, B.maxZ - B.minZ, nx - 0.1, H / 2, (B.minZ + B.maxZ) / 2, BLUE, { fill: 0.22 });
      for (const z of [B.minZ - 0.1, B.maxZ + 0.1]) this.part(ext, H, 0.2, B.minX - ext / 2, H / 2, z, BLUE, { fill: 0.18 });
      this.part(ext, 0.05, B.maxZ - B.minZ, B.minX - ext / 2, H + 0.5, (B.minZ + B.maxZ) / 2, BLUE, { fill: 0.12 });
      this.label(`Galpão +${fmt(ext)}`, nx + 2.5, H - 0.6, (B.minZ + B.maxZ) / 2, BLUE);
      if (this.building?.leftEnd) this.building.leftEnd.visible = false;
    } else if (n < plantCells) {
      for (let i = n; i < plantCells; i++) {
        const x = this.cells[i].def.carousel.center.x;
        this.part(2 * F, 2.6, 2 * F, x, 1.3, CZ, RED, { fill: 0.12 });
        this.label(`${this.cells[i].def.name} · sai`, x, 5.2, CZ, RED);
      }
      // nova parede esquerda (o galpão encurta)
      const B = L.building, nx = B.minX + (plantCells - n) * G.PITCH;
      this.part(0.2, B.height, B.maxZ - B.minZ, nx - 0.1, B.height / 2, (B.minZ + B.maxZ) / 2, RED, { fill: 0.08 });
    }
    // andares do buffer: novos em azul (rampa incluída), retirados em vermelho
    {
      const f0 = plantFloorCount, f1 = floors, ln = S.lanes, z0 = ln.z0 + 0.35, z1 = ln.z0 + (ln.count - 1) * ln.pitch - 0.35;
      const run = S.infeed.x - S.collectorX - 0.4, mx = (S.infeed.x + S.collectorX) / 2;
      for (let f = f0; f < f1; f++) {
        const y = S.top + 0.9 * f;
        this.part(S.infeed.x - S.collectorX, 0.14, z0 - z1, mx, y - 0.07, (z0 + z1) / 2, BLUE, { fill: 0.12 });
        this.part(run, 0.1, 0.7, S.collectorX + 0.2 + run / 2, y - 0.45, S.infeed.z0 + 1.1, BLUE, { rz: -Math.atan2(0.9, run) });   // rampa
        this.label(`Buffer · andar ${f + 1}`, mx, y + 0.9, (z0 + z1) / 2, BLUE);
      }
      for (let f = f1; f < f0; f++) {
        const y = S.top + 0.9 * f;
        this.part(S.infeed.x - S.collectorX, 0.5, z0 - z1, mx, y + 0.1, (z0 + z1) / 2, RED, { fill: 0.12 });
        this.label(`Buffer · andar ${f + 1} · sai`, mx, y + 0.9, (z0 + z1) / 2, RED);
      }
    }
    // saídas de paletes: com outra quantidade de linhas, a proposta inteira (escada no fundo) em azul
    if (exits !== plantExitCount) {
      const PL = (L.palletLines ?? [L.palletLine])[0], base = PL.z + (plantExitCount - 1) * EXIT_DZ;   // z da linha da frente
      const shift = (plantCells - n) * G.PITCH, x1 = PL.x1 + shift;
      for (const gr of exitGroups(n, exits)) {
        const z = base - gr.back, x0 = G.X01 - gr.first * G.PITCH + 1.0;
        this.part(x0 - x1, 0.6, 1.36, (x0 + x1) / 2, 0.3, z, BLUE, { fill: 0.1 });
        this.part(1.9, 3.2, 1.9, PL.wrapX + shift, 1.6, z, BLUE, { fill: 0.06 });          // envolvedora
      }
      const dz = (exits - plantExitCount) * EXIT_DZ, B = L.building;
      if (dz > 0) {
        this.part(B.maxX - B.minX, 0.02, dz, (B.minX + B.maxX) / 2, 0.012, B.minZ - dz / 2, BLUE, { fill: 0.08 });
        this.part(B.maxX - B.minX, B.height, 0.2, (B.minX + B.maxX) / 2, B.height / 2, B.minZ - dz - 0.1, BLUE, { fill: 0.18 });
        this.label(`Galpão +${fmt(dz)} no fundo`, (B.minX + B.maxX) / 2, B.height - 0.6, B.minZ - dz, BLUE);
      } else if (dz < 0) {
        this.part(B.maxX - B.minX, B.height, 0.2, (B.minX + B.maxX) / 2, B.height / 2, B.minZ - dz - 0.1, RED, { fill: 0.08 });
      }
    }
    // trocas de garra em células existentes (a célula fica destacada até aplicar)
    for (const [i, text] of Object.entries(changes)) {
      const x = this.cells[i].def.carousel.center.x;
      this.part(2 * F, 0.04, 2 * F, x, 0.03, CZ, BLUE, { fill: 0.1 });
      this.label(`${this.cells[i].def.name} · ${text}`, x, 5.2, CZ, BLUE);
    }
    this.group.visible = true;
    return this.report(n);
  }

  /** Verificações da prévia: alinhamento, espaço, colisões com equipamentos fixos e o que se desloca. */
  report(n) {
    const B = L.building, W = B.maxX - B.minX, dn = n - plantCells, lines = [];
    const xs = Array.from({ length: n }, (_, i) => G.X01 - i * G.PITCH);
    // foco da câmera: centro das células que entram (ou das que saem)
    const cx = (i) => (i < plantCells ? this.cells[i].def.carousel.center.x : xs[i]);
    const S = L.boxLine, onlyFloors = !dn && (this.floors ?? floorsFor(n)) !== plantFloorCount && (this.exits ?? exitsFor(n)) === plantExitCount;
    const focus = onlyFloors ? { x: (S.infeed.x + S.collectorX) / 2, z: S.lanes.z0 + 3.5 * S.lanes.pitch }   // só andares: foco no buffer
      : { x: dn > 0 ? (cx(plantCells) + cx(n - 1)) / 2 : dn < 0 ? (cx(n) + cx(plantCells - 1)) / 2 : cx(0), z: G.CZ };
    if (dn > 0) {
      lines.push({ ok: true, text: `Alinhamento: passo de ${fmt(G.PITCH)} e mesma linha dos carrosséis` });
      lines.push({ ok: true, text: `Espaço: galpão de ${fmt(W)} passa a ${fmt(W + dn * G.PITCH)}` });
      // colisões: área de cada célula nova × colisores dos equipamentos que ficam onde estão
      const leftNow = Math.min(...L.cells.map((c) => c.fence.minX));
      const rects = [];
      for (let i = plantCells; i < n; i++) {
        const x = xs[i];
        rects.push([x - G.FENCE, G.CZ - G.FENCE, x + G.FENCE, G.CZ + G.FENCE], [x - 0.7, 2.4, x + 0.7, 4.95]);
      }
      const hit = new Set();
      // fixos: inteiramente à direita da última célula atual (o que atravessa essa divisa se estende com a planta)
      const fixed = (minX) => minX > leftNow - 0.01;
      for (const [ax, az, bx, bz] of rects) {
        for (const c of colliders.rects) {
          if (c.tag === 'fence' || c.tag === 'door' || !fixed(c.minX)) continue;
          if (c.minX < bx - 0.01 && c.maxX > ax + 0.01 && c.minZ < bz - 0.01 && c.maxZ > az + 0.01) hit.add(c.tag || 'equipamento');
        }
        for (const c of colliders.circles) {
          if (!fixed(c.x - c.r)) continue;
          const dx = Math.max(ax - c.x, 0, c.x - bx), dz = Math.max(az - c.z, 0, c.z - bz);
          if (dx * dx + dz * dz < c.r * c.r) hit.add(c.tag || 'equipamento');
        }
      }
      lines.push(hit.size ? { ok: false, text: `Colisão com: ${[...hit].slice(0, 4).join(', ')}` } : { ok: true, text: 'Colisões: nenhuma com os equipamentos existentes' });
      lines.push({ ok: true, text: `Deslocam ${fmt(dn * G.PITCH)} para a esquerda: paletização manual, envolvedora, área final e escada` });
    } else if (dn < 0) {
      lines.push({ ok: true, text: `Remove: ${this.cells.slice(n).map((c) => c.def.name.toLowerCase()).join(', ')}` });
      lines.push({ ok: true, text: `Galpão de ${fmt(W)} passa a ${fmt(W + dn * G.PITCH)}` });
    }
    const nf = this.floors ?? floorsFor(n), df = nf - plantFloorCount;
    if (df > 0) lines.push({ ok: true, text: `Buffer: +${df} andar${df > 1 ? 'es' : ''} (topo ${fmt(L.boxLine.top + 0.9 * (nf - 1))})` });
    if (df < 0) lines.push({ ok: true, text: `Buffer: −${-df} andar${df < -1 ? 'es' : ''} (${nf} no total)` });
    const ne = this.exits ?? exitsFor(n), de = ne - plantExitCount;
    if (de) lines.push({ ok: true, text: `Saídas de paletes: ${plantExitCount} → ${ne} linha${ne > 1 ? 's' : ''} (galpão ${de > 0 ? '+' : '−'}${fmt(Math.abs(de) * EXIT_DZ)} no fundo)` });
    return { n, add: dn > 0, ok: lines.every((l) => l.ok), lines, focus, minX: B.minX, maxX: B.maxX };
  }
}
