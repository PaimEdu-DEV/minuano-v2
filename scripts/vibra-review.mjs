import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
try {
  const page=await browser.newPage({viewport:{width:1600,height:1100}});
  page.on('pageerror',e=>console.log('PAGEERROR',e.stack));
  await page.goto('http://localhost:5174/?quality=standard'+(process.env.GARRAS?'&garras=CELL01:GC-01,CELL02:GC-01':''));
  await page.waitForFunction(()=>window.teknike||document.querySelector('#loading.error'),{timeout:60000});
  const report=await page.evaluate(async()=>{
    if(!window.teknike) throw Error(document.querySelector('#loading-step').textContent);
    const a=teknike.app; a.renderer.setAnimationLoop(null); a.ui.showMenu(false);
    const {colliders}=await import('/src/interaction/Colliders.js');
    const {cellLayout:L}=await import('/src/config/cellLayout.js');
    const ik=a.cells.map(c=>{ const r=c.robot,j={...r.joints},p=c.pickTable.pickPose();r.joints=r.solve(p.center,p.yaw);r.applyJoints();const error=r.tcpWorld().distanceTo(p.center);r.joints=j;r.applyJoints();return {id:c.id,error}; });
    const transfers=[];
    const routes=[...Array.from({length:32},(_,i)=>a.sorter.itinerary(null,i)),...a.cells.map(c=>a.sorter.itinerary(c))];
    for(const legs of routes) for(let i=1;i<legs.length;i++) {
      const from=legs[i-1],to=legs[i],c=a.sorter.byId.get(from.id),d=a.sorter.byId.get(to.id),p=c.path.getPose(from.end),q=d.path.getPose(to.start);
      transfers.push({from:from.id,to:to.id,distance:Math.hypot(p.x-q.x,p.z-q.z),height:Math.abs(c.topAt(from.end)-d.topAt(to.start))});
    }
    return {transfers,audit:a.auditLayout(),ik,profiles:a.sorter.lines.map(c=>({id:c.id,start:c.topAt(0),end:c.topAt(c.path.length),maxAngle:Math.atan(c.heightProfile.maxSlope)*180/Math.PI})),adjustments:a.sorter.heightAdjustments,teleports:L.teleportPoints.map(t=>({id:t.id,valid:t.y>0?a.mezzanine.teleportSurfaces().some(sf=>sf.contains?.(t.x,t.z)&&sf.walkable(t.x,t.z)):colliders.isTeleportValid(t.x,t.z)}))};
  });



  assert.ok(report.ik.every(r=>r.error<0.001));
  assert.ok(report.teleports.every(t=>t.valid));
  assert.ok(report.profiles.every(p=>p.maxAngle<=30.001));
  assert.ok(report.transfers.every(t=>t.distance<0.1&&t.height<0.01),'Discontinuous transfer');
  assert.equal(report.audit.conflicts.length,0,JSON.stringify(report.audit.conflicts));
  console.log(JSON.stringify({entities:report.audit.entities,conflicts:report.audit.conflicts,interfaces:report.audit.connections.length,transfers:report.transfers.filter(t=>t.distance>0.1||t.height>0.01),ik:report.ik,teleports:report.teleports},null,2));
  writeFileSync('docs/vibra-layout-audit.json',JSON.stringify(report,null,2));
  await page.evaluate(()=>{
    const a=teknike.app; a.debugViews.top=true; a.debugViews.topZoom=29; a.scene.updateMatrixWorld(true);teknike.productBank.update();a.indicators.update();a.renderer.render(a.scene,a.debugViews.camera(a.camera));
  });
  await page.screenshot({path:'docs/vibra-topo-revisado.png'});
  await page.evaluate(()=>{
    const a=teknike.app; a.debugViews.top=false; a.rig.position.set(0,0,0);a.camera.position.set(7.5,6.8,24.5);a.camera.lookAt(1.8,2.3,12.7);a.scene.updateMatrixWorld(true);a.renderer.render(a.scene,a.camera);
  });
  await page.screenshot({path:'docs/vibra-celulas-perspectiva.png'});
  await page.evaluate(()=>{const a=teknike.app;a.camera.position.set(12,6.5,-11);a.camera.lookAt(3.4,3.1,-20);a.scene.updateMatrixWorld(true);a.renderer.render(a.scene,a.camera);});
  await page.screenshot({path:'docs/vibra-distribuicao-perspectiva.png'});
} finally {await browser.close();}
