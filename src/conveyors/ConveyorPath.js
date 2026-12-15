import { deg } from '../config/industrialConfig.js';

/**
 * Caminho 2D (plano XZ) composto por trechos retos e curvas.
 * Ângulo de planta θ: a partir de +X em direção a +Z.
 * getPose(s) → { x, z, theta } na distância curvilínea s (m) a partir do início.
 */
export class ConveyorPath {
  constructor(start, startHeadingDeg, sections) {
    this.segments = [];
    let x = start.x, z = start.z, th = deg(startHeadingDeg), s0 = 0;
    for (const sec of sections) {
      if (sec.type === 'curve') {
        const R = sec.radius, dth = deg(sec.angle), sign = Math.sign(dth);
        const nx = -Math.sin(th), nz = Math.cos(th); // normal à esquerda (θ crescente)
        const cx = x + sign * R * nx, cz = z + sign * R * nz;
        const a0 = Math.atan2(z - cz, x - cx);
        const len = Math.abs(dth) * R;
        this.segments.push({ ...sec, kind: 'arc', s0, len, cx, cz, R, a0, dth, th0: th });
        const a1 = a0 + dth;
        x = cx + R * Math.cos(a1);
        z = cz + R * Math.sin(a1);
        th += dth;
        s0 += len;
      } else {
        const len = sec.length;
        this.segments.push({ ...sec, kind: 'line', s0, len, x0: x, z0: z, th0: th });
        x += Math.cos(th) * len;
        z += Math.sin(th) * len;
        s0 += len;
      }
    }
    this.length = s0;
    this.end = { x, z, theta: th };
  }

  segmentAt(s) {
    const cached = this._segment;
    if (cached && s > cached.s0 && s <= cached.s0 + cached.len) return cached;
    for (const seg of this.segments) if (s <= seg.s0 + seg.len) return (this._segment = seg);
    return this.segments[this.segments.length - 1];
  }

  getPose(s, out = {}) {
    const seg = this.segmentAt(Math.max(0, Math.min(this.length, s)));
    const u = Math.max(0, Math.min(seg.len, s - seg.s0));
    if (seg.kind === 'line') {
      out.x = seg.x0 + Math.cos(seg.th0) * u;
      out.z = seg.z0 + Math.sin(seg.th0) * u;
      out.theta = seg.th0;
    } else {
      const k = u / seg.len;
      const a = seg.a0 + seg.dth * k;
      out.x = seg.cx + seg.R * Math.cos(a);
      out.z = seg.cz + seg.R * Math.sin(a);
      out.theta = seg.th0 + seg.dth * k;
    }
    return out;
  }
}
