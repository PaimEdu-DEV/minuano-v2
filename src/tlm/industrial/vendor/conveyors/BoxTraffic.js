/**
 * TRÁFEGO DE CAIXAS — impede que duas caixas ocupem o mesmo espaço em QUALQUER transportador,
 * inclusive nas junções (desvios, entradas laterais, merges e transferências entre esteiras).
 *
 * Cada caixa sobre um transportador fica registrada com a sua pose no mundo (b.tp = {x, y, z, psi})
 * e a pegada no piso pelas dimensões reais e pela orientação (que não muda nas curvas). Antes de
 * cada passo o transportador consulta `blocked(caixa, x, y, z, psi)`: se a nova posição invadir
 * outra caixa, a caixa espera — acumulação física, sem sobreposição.
 *
 * Desempenho: as caixas ficam numa grade espacial (células de 1 m); cada consulta olha só as 9 células
 * vizinhas em vez de todas as caixas da fábrica. A caixa que bloqueou fica em `b.blockedBy` (usada pela
 * detecção de travamento mútuo).
 */
const GAP = 0.03;          // folga mínima entre caixas
const CELL = 1.0;          // célula da grade (> maior caixa: só as vizinhas podem colidir)
const key = (ix, iz) => (ix + 512) * 1024 + (iz + 512);

class BoxTrafficImpl {
  constructor() {
    this.boxes = new Set();
    this.grid = new Map();   // célula → Set de caixas
  }

  bucket(k) {
    let g = this.grid.get(k);
    if (!g) this.grid.set(k, (g = new Set()));
    return g;
  }

  /** Registra/atualiza a pose da caixa (coordenadas do mundo; psi = rotação em Y). */
  set(b, x, y, z, psi) {
    const tp = b.tp ?? (b.tp = { x: 0, y: 0, z: 0, psi: 0 });
    tp.x = x; tp.y = y; tp.z = z; tp.psi = psi;
    const k = key(Math.floor(x / CELL), Math.floor(z / CELL));
    if (tp.k !== k) {
      if (tp.k !== undefined) this.grid.get(tp.k)?.delete(b);
      this.bucket(k).add(b);
      tp.k = k;
    }
    this.boxes.add(b);
  }

  remove(b) {
    this.boxes.delete(b);
    if (b.tp?.k !== undefined) {
      this.grid.get(b.tp.k)?.delete(b);
      b.tp.k = undefined;
    }
    b.blockedBy = null;
  }

  /** Meias-dimensões da pegada no piso (eixos do mundo) para a orientação psi. */
  half(b, psi) {
    const cache = b._trafficBounds ??= { yaw: NaN, length: 0, width: 0, half: [0, 0] };
    if (cache.yaw === psi && cache.length === b.size[0] && cache.width === b.size[1]) return cache.half;
    const c = Math.abs(Math.cos(psi)), s = Math.abs(Math.sin(psi));
    const [l, w] = b.size;
    cache.yaw = psi; cache.length = l; cache.width = w;
    cache.half[0] = (c * l + s * w) / 2; cache.half[1] = (s * l + c * w) / 2;
    return cache.half;
  }

  /** A caixa `b`, colocada em (x, y, z) com orientação psi, invadiria outra caixa registrada? */
  blocked(b, x, y, z, psi) {
    const [hx, hz] = this.half(b, psi);
    const cur = b.tp, mx = cur ? x - cur.x : 0, mz = cur ? z - cur.z : 0;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        const g = this.grid.get(key(i, j));
        if (!g) continue;
        for (const o of g) {
          if (o === b) continue;
          // quem vem ATRÁS na mesma esteira nunca tem a preferência: sem isto, a caixa da ponta que recua uns cm ao
          // passar para a esteira seguinte (peças sobrepostas) "via" a de trás e as duas travavam para sempre
          if (b.onConveyor && o.onConveyor === b.onConveyor && o.s < b.s) continue;
          // BoxPrint trains share one progress; their own members cannot block the train.
          if (b.layoutTrain && b.layoutTrain === o.layoutTrain) continue;
          // entrada lateral (T): a caixa que espera na ponta da alimentadora não segura quem já está na principal
          // (ela só entra quando a principal abre espaço; sem isto as duas esperavam uma pela outra para sempre)
          if (b.onConveyor && o.onConveyor?.feedsSide === b.onConveyor && !o._slide) continue;
          // merge: caixas já ordenadas na fila de passagem, em pistas de entrada diferentes, não se travam
          if (b.ghostMerge && o.ghostMerge && b.onConveyor !== o.onConveyor) continue;
          // só trava quem está À FRENTE no sentido do movimento: caixa atrás (mesma esteira ou a que ficou na
          // esteira de onde ela acabou de sair numa transferência) nunca segura a da frente — evita travamento mútuo
          if (cur && (mx * (o.tp.x - cur.x) + mz * (o.tp.z - cur.z)) <= 0) continue;
          const p = o.tp;
          if (Math.abs(p.y - y) > (o.size[2] + b.size[2]) / 2) continue;
          const [gx, gz] = this.half(o, p.psi);
          // folga de fila só vale para quem está na mesma pista (esteira de duas pistas: lado a lado basta GAP)
          const sameLane = !b.onConveyor?.lanes || Math.abs((b.lateral ?? 0) - (o.lateral ?? 0)) < 0.3;
          const gap = b.onConveyor && b.onConveyor === o.onConveyor && sameLane ? b.onConveyor.def.boxGapAt?.(b, o) ?? GAP : GAP;
          // Exact batch stop positions must remain reachable after world/yaw floating-point transforms.
          const clearance = gap - 1e-7;
          if (Math.abs(p.x - x) < hx + gx + clearance && Math.abs(p.z - z) < hz + gz + clearance) {
            b.blockedBy = o;
            return true;
          }
        }
      }
    }
    b.blockedBy = null;
    return false;
  }
}

export const boxTraffic = new BoxTrafficImpl();
