import { ConveyorPath } from './ConveyorPath.js';

/** Tangent circular fillets, clamped to short adjacent runs. No spline overshoot. */
export function polylineDefinition(spec, defaults = {}) {
  const p = spec.points;
  const headings = p.slice(1).map((b, i) => Math.atan2(b.z - p[i].z, b.x - p[i].x));
  const lengths = p.slice(1).map((b, i) => Math.hypot(b.x - p[i].x, b.z - p[i].z));
  const corners = p.map(() => ({ trim: 0, angle: 0, radius: 0 }));
  for (let i = 1; i < p.length - 1; i++) {
    const angle = Math.atan2(Math.sin(headings[i] - headings[i - 1]), Math.cos(headings[i] - headings[i - 1]));
    if (Math.abs(angle) < 1e-5) continue;
    const tan = Math.tan(Math.abs(angle) / 2);
    // End segments can use almost all their length; internal runs reserve half for each corner.
    const before = lengths[i - 1] * (i === 1 ? 0.98 : 0.49);
    const after = lengths[i] * (i === p.length - 2 ? 0.98 : 0.49);
    const trim = Math.min((spec.cornerRadius ?? defaults.cornerRadius ?? 0.75) * tan, before, after);
    corners[i] = { trim, angle, radius: trim / tan };
  }
  const sections = [];
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] - corners[i].trim - corners[i + 1].trim;
    sections.push({ type: 'roller', length });
    const c = corners[i + 1];
    if (c.trim) sections.push({ type: 'curve', radius: c.radius, angle: c.angle * 180 / Math.PI });
  }
  const def = { ...defaults, ...spec, start: p[0], startHeading: headings[0] * 180 / Math.PI, sections,
    topHeight: defaults.topHeight ?? 0.85, endStop: false, wallPass: false, spawn: false, maxBoxes: 400 };
  const path = new ConveyorPath(def.start, def.startHeading, sections);
  if (spec.wideSection) {
    const a = nearestS(path, spec.wideSection.from), b = nearestS(path, spec.wideSection.to);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    // Split straight sections exactly at width transitions.
    let s = 0;
    def.sections = sections.flatMap((sec) => {
      const len = sec.type === 'curve' ? Math.abs(sec.angle * Math.PI / 180) * sec.radius : sec.length;
      const cuts = [s, ...[lo, hi].filter((v) => v > s + 1e-5 && v < s + len - 1e-5), s + len];
      const parts = cuts.slice(1).map((end, j) => ({ ...sec, ...(sec.type === 'curve' ? {} : { length: end - cuts[j] }), width: (cuts[j] + end) / 2 >= lo && (cuts[j] + end) / 2 <= hi ? spec.wideSection.width : spec.width }));
      s += len;
      return parts;
    });
  }
  return def;
}

export function nearestS(path, point) {
  let best = 0, distance = Infinity;
  const at = {};
  for (let s = 0; s <= path.length + 0.025; s += 0.025) {
    path.getPose(Math.min(s, path.length), at);
    const d = (at.x - point.x) ** 2 + (at.z - point.z) ** 2;
    if (d < distance) { best = Math.min(s, path.length); distance = d; }
  }
  return best;
}
