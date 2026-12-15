import {cellLayout as L} from '../config/cellLayout.js';
import {insideBuilding,vibraLayout} from '../config/vibraLayout.js';
import {colliders} from '../interaction/Colliders.js';

/** Flood fill uses the same stair/deck movement resolver and body radius as walking. */
export function checkReachability(app) {
  const step=0.25,radius=0.28,terrain=app.mezzanine;
  const start={x:L.spawn.x,y:L.spawn.y??0,z:L.spawn.z};
  const key=p=>`${Math.round(p.x/step)},${Math.round(p.z/step)},${Math.round(p.y*100)}`;
  const visited=new Set([key(start)]),queue=[start];
  for(let head=0;head<queue.length;head++) {
    const p=queue[head];
    for(const [dx,dz] of [[step,0],[-step,0],[0,step],[0,-step]]) {
      const x=p.x+dx,z=p.z+dz;if(!insideBuilding(x,z,radius)) continue;
      const q=terrain.resolveMove(p,{x,y:p.y,z},radius,colliders);
      if(Math.abs(q.x-x)>0.001||Math.abs(q.z-z)>0.001) continue;
      const id=key(q);if(visited.has(id)) continue;visited.add(id);queue.push(q);
    }
  }
  const targets=L.teleportPoints.map(p=>({id:p.id,x:p.x,y:p.y??0,z:p.z}));
  for(const stair of L.mezzanine.stairs) {
    const along=stair.axis==='z',lo=along?stair.minZ:stair.minX,hi=along?stair.maxZ:stair.maxX,center=along?(stair.minX+stair.maxX)/2:(stair.minZ+stair.maxZ)/2;
    const foot=stair.bottom==='min'?lo-0.25:hi+0.25,head=stair.bottom==='min'?hi+0.25:lo-0.25;
    for(const [name,u,y] of [['PE',foot,0],['PATAMAR',head,L.mezzanine.height]]) targets.push({id:`${stair.id}-${name}`,x:along?center:u,z:along?u:center,y});
  }
  for(const c of L.cells) targets.push({id:`PORTA-${c.id}`,x:(c.fence.door.from+c.fence.door.to)/2,y:0,z:c.fence.door.side==='back'?c.fence.minZ-0.55:c.fence.maxZ+0.55});
  for(const m of L.mezzanine.walkways.filter(w=>['MZ-ROBOS','MZ-DIST','MZ-LANDING'].includes(w.id))) targets.push({id:m.id,rect:m,y:L.mezzanine.height});
  for(const m of vibraLayout.manualPalletizing) targets.push({id:m.id,x:-4.9,y:0,z:m.laneAt.z});
  targets.push({id:'SALA-SOFTWARE',x:L.controlRoom.cx,y:L.controlRoom.Y,z:L.controlRoom.z0+1});
  const results=targets.map(t=>({...t,reachable:queue.some(p=>Math.abs(p.y-t.y)<0.15&&(t.rect?p.x>t.rect.minX+radius&&p.x<t.rect.maxX-radius&&p.z>t.rect.minZ+radius&&p.z<t.rect.maxZ-radius:Math.hypot(p.x-t.x,p.z-t.z)<=0.3))}));
  for(const t of results.filter(t=>!t.reachable&&!t.rect)) {const p=queue.reduce((a,p)=>Math.hypot(p.x-t.x,p.z-t.z,p.y-t.y)<Math.hypot(a.x-t.x,a.z-t.z,a.y-t.y)?p:a,queue[0]);t.nearest=p;}
  const report={step,radius,visited:queue.length,targets:results,inaccessible:results.filter(t=>!t.reachable).map(t=>t.id)};
  console.info('[VIBRA WALK]',report);return report;
}
