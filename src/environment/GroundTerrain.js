/** Flat plant floor, used by both desktop and VR locomotion. */
export class GroundTerrain {
  baseAt() { return 0; }
  teleportSurfaces() { return []; }
  resolveMove(p, next, radius, colliders) {
    const q = { ...next }; colliders.resolve(q, radius);
    return { x: q.x, y: 0, z: q.z };
  }
}
