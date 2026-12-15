import { nearestS } from './PolylinePath.js';

/** Default bends stay level; inclinedCurves distributes descent over the complete path, including helices. */
export class HeightProfile {
  constructor(path, levels = [{all:3.3}],options={}) {
    this.path=path;this.inclinedCurves=!!options.inclinedCurves;
    this.flatOffsets = new Map();
    let flat = 0;
    for (const seg of path.segments) { this.flatOffsets.set(seg, flat); if (seg.kind === 'line') flat += seg.len; }
    const maxGrade=Math.tan((options.maxAngle??30)*Math.PI/180);
    const constant=levels.find(l=>l.all!==undefined);
    const anchors=constant ? [{s:0,y:constant.all},{s:path.length,y:constant.all}] : levels.map(l=>({s:nearestS(path,l.at),y:l.y})).sort((a,b)=>a.s-b.s);
    if(!anchors.length) anchors.push({s:0,y:3.3});
    if(anchors[0].s>0.001) anchors.unshift({s:0,y:anchors[0].y});
    if(anchors.at(-1).s<path.length-0.001) anchors.push({s:path.length,y:anchors.at(-1).y});
    this.anchors=anchors;
    this.intervals=anchors.slice(1).map((b,i)=>{
      const a=anchors[i], run=this.distanceAt(b.s)-this.distanceAt(a.s), grade=run>0?(b.y-a.y)/run:0;
      if(Math.abs(b.y-a.y)>0.001 && (run<0.001||Math.abs(grade)>maxGrade+0.001)) throw Error(`Inclinação >${options.maxAngle??30}°: ${Math.abs(b.y-a.y).toFixed(2)} m em ${run.toFixed(2)} m retos`);
      return {a,b,run,grade};
    });
    this.maxSlope=Math.max(0,...this.intervals.map(i=>Math.abs(i.grade)));
  }
  distanceAt(s) {return this.inclinedCurves?s:this.flatAt(s);}
  flatAt(s) {
    const seg = this.path.segmentAt(s);
    return this.flatOffsets.get(seg) + (seg.kind === 'line' ? Math.max(0, Math.min(seg.len, s - seg.s0)) : 0);
  }
  interval(s) { for (const i of this.intervals) if (s <= i.b.s + 1e-7) return i; return this.intervals.at(-1); }
  heightAt(s) {
    s=Math.max(0,Math.min(this.path.length,s));const i=this.interval(s);
    if(!i) return this.anchors[0].y;
    return i.a.y+i.grade*(this.distanceAt(s)-this.distanceAt(i.a.s));
  }
  slopeAt(s) { return !this.inclinedCurves&&this.path.segmentAt(s).kind==='arc'?0:(this.interval(s)?.grade??0); }
}
