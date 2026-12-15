import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolvedVibraConveyors,dispatchRoute } from '../src/config/vibraRoutes.js';
import { HeightProfile } from '../src/conveyors/HeightProfile.js';
import { ConveyorPath } from '../src/conveyors/ConveyorPath.js';
import { polylineDefinition } from '../src/conveyors/PolylinePath.js';

const L = JSON.parse(readFileSync(new URL('../docs/vibra-layout.json', import.meta.url)));
assert.equal(L.cells.length, 2);
assert.equal(L.conveyors.filter((c) => c.id.startsWith('DIST-')).length, 9);
const resolved=[...resolvedVibraConveyors(L),dispatchRoute];
assert.ok(['F2','F3','AUX'].every(id=>resolved.some(c=>c.id===id)));
for (const spec of resolved) {
  const def = polylineDefinition(spec);
  const path = new ConveyorPath(def.start, def.startHeading, def.sections);
  const profile=new HeightProfile(path,spec.levels,spec);
  assert.ok(Math.atan(profile.maxSlope)<=(spec.maxAngle??30)*Math.PI/180+1e-6,`${spec.id}: slope above 30 degrees`);
  for(const seg of path.segments) if(seg.kind==='arc'&&!spec.inclinedCurves) {
    assert.ok(Math.abs(profile.heightAt(seg.s0)-profile.heightAt(seg.s0+seg.len))<1e-6,`${spec.id}: non-level curve`);
  }
  if(spec.inclinedCurves) {assert.ok(Math.abs(profile.heightAt(0)-3.3)<1e-6&&Math.abs(profile.heightAt(path.length)-0.9)<1e-6);console.log(`${spec.id}: ${(Math.atan(profile.maxSlope)*180/Math.PI).toFixed(1)} degrees, continuous descent including curves`);}
  const last = spec.points.at(-1);
  assert.ok(Math.hypot(last.x - path.end.x, last.z - path.end.z) < 1e-7, `${spec.id}: endpoint drift`);
  for (const seg of path.segments) {
    assert.ok(seg.len > 0, `${spec.id}: invalid segment`);
    if (seg.kind === 'arc') {
      assert.ok(seg.R > (seg.width ?? spec.width) / 2, `${spec.id}: inside curve radius`);
      const a = path.getPose(seg.s0), b = path.getPose(seg.s0 + seg.len);
      assert.ok(Math.abs(Math.hypot(a.x - seg.cx, a.z - seg.cz) - seg.R) < 1e-7);
      assert.ok(Math.abs(Math.hypot(b.x - seg.cx, b.z - seg.cz) - seg.R) < 1e-7);
    }
  }
  if (spec.wideSection) assert.ok(path.segments.some((s) => s.width === spec.wideSection.width));
}
console.log(`Vibra layout: ${resolved.length} resolved polylines, circular bends, endpoints and accumulation widths verified.`);
