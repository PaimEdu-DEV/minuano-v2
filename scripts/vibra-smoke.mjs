import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
const mobile = !!process.env.MOBILE;
const page = await browser.newPage(mobile ? {viewport:{width:390,height:844},isMobile:true,hasTouch:true} : {viewport:{width:1440,height:1000}});
const errors = [];
page.on('pageerror', e=>{ errors.push(e.stack); console.log('PAGEERROR', e.stack); });
page.on('console', m=>{ if(['error','warning'].includes(m.type())) { console.log(m.type(), m.text()); if(m.type()==='error' || /GL_INVALID_OPERATION/.test(m.text())) errors.push(m.text()); } });
try {
await page.goto(`http://localhost:5174/?quality=${process.env.QUALITY ?? 'lite'}&celulas=8&andares=4&saidas=4`+(process.env.GARRAS ? '&garras=CELL01:GC-01,CELL02:GC-01' : ''));
await page.waitForFunction(()=>window.teknike || document.querySelector('#loading.error'),{timeout:60000});
const report = await page.evaluate(async(seconds)=>{
  const app=teknike.app;
  const {boxTraffic}=await import('/src/conveyors/BoxTraffic.js');
  const {colliders}=await import('/src/interaction/Colliders.js');
  let overlaps=0;
  let heightError=0;
  const checkpoints=[];
  app.renderer.setAnimationLoop(null);
  for(let i=0;i<72*seconds;i++) { app.simStep(); if(i%72===0) app.scene.updateMatrixWorld(true); if(i%720===0) {
    for(const b of boxTraffic.boxes) {
      if(boxTraffic.blocked(b,b.tp.x,b.tp.y,b.tp.z,b.tp.psi)) overlaps++;
      const c=b.onConveyor;if(c) heightError=Math.max(heightError,Math.abs(b.tp.y-c.poseAt(b,b.s,{}).y));
    }
    await new Promise(r=>setTimeout(r,0));
  } if(i%7200===0) checkpoints.push({t:i/72,shipped:app.sorter.shipped,layers:app.cells.map(c=>c.robot.layers)}); }
  app.ui.showMenu(false);
  app.toggleTopView();
  app.scene.updateMatrixWorld(true); app.indicators.update(); teknike.productBank.update();
  app.renderer.render(app.scene,app.debugViews.camera(app.camera));
  const c=app.cells[0]; c.fence.door.toggle(); const doorStops=c.estopLatched; c.fence.door.toggle(); c.resetEstop('smoke');
  app.studio.open('R01'); const studioFixed=document.querySelector('[data-act="plus"]').closest('section').hidden; app.studio.close(); app.ui.showMenu(false);
  return { seconds,overlaps,heightError,checkpoints,doorStops,studioFixed,mobile:!!app.mobile,
    teleport:app.teleport.points.map(t=>({id:t.id,valid:t.y>0?app.mezzanine.teleportSurfaces().some(sf=>sf.contains?.(t.x,t.z)&&sf.walkable(t.x,t.z)):colliders.isTeleportValid(t.x,t.z)})),
    manual:app.manualStations.map(s=>({id:s.def.id,closed:s.closed,boxes:s.pads.reduce((n,p)=>n+p.boxes.length,0)})),
    indexes:app.cells.map(c=>c.carousel.indexCount),
    snapshot:teknike.snapshot(), shipped:app.sorter.shipped, recirculated:app.sorter.recirculated,
    lines: app.sorter.lines.map(c=>({id:c.id,n:c.boxes.length,in:c.boxesIn,out:c.boxesOut,front:c.boxes[0]?.s, len:c.path.length,blocked:c.boxes[0]?.blockedBy?.id})),
    robot:app.cells.map(c=>({reach:c.robot.reach,tcp:c.robot.tcpWorld().toArray(),table:c.pickTable.pickPose().center.toArray(),phase:c.robot.phase})),
    locks:app.sorter.junctions.filter(h=>h.owner).map(h=>({x:h.x,z:h.z,owner:h.owner.id,line:h.owner.onConveyor?.id,s:h.owner.s,pose:h.owner.tp})),
    ik:app.cells.map(c=>{const r=c.robot,j={...r.joints},p=c.pickTable.pickPose();r.joints=r.solve(p.center,p.yaw);r.applyJoints();const error=r.tcpWorld().distanceTo(p.center);r.joints=j;r.applyJoints();return {id:c.id,error};}),
    title:document.title,menu:document.querySelector('.title')?.textContent,validation:app.validation };
}, Number(process.env.SIM_SECONDS ?? 1200));
(await import('node:fs')).writeFileSync('docs/vibra-runtime-debug.json',JSON.stringify(report,null,2));
assert.deepEqual(errors, []); assert.equal(report.validation.carousels,2); assert.deepEqual(report.validation.positions,[8,8]);
assert.equal(report.overlaps,0); assert.ok(report.doorStops && report.studioFixed); assert.ok(report.ik.every(r=>r.error<0.001));
assert.ok(report.heightError<0.00001,'Carton outside its transport height profile');
assert.ok(report.teleport.every(t=>t.valid),JSON.stringify(report.teleport));
if(mobile) assert.ok(report.mobile);
if(report.seconds>=1200) {
  assert.ok(report.lines.filter(c=>c.id.startsWith('DIST-')).every(c=>c.in>0));
  assert.ok(report.snapshot.every(c=>c.palletsProduced>0)); assert.ok(report.indexes.every(n=>n>0));
  assert.ok(report.shipped>0 && report.recirculated>0);
  assert.ok(report.lines.filter(c=>['F2','F3','ALIM-A','ALIM-B'].includes(c.id)).every(c=>c.in>0),'Inactive machine branch or source');
  assert.ok(report.manual.every(s=>s.closed>0),'Manual palletizing did not complete pallets');
  assert.ok(report.shipped>report.checkpoints.at(-2).shipped,'Flow stopped during the last simulation interval');
}
console.log(JSON.stringify({checks:{overlaps:report.overlaps,doorStops:report.doorStops,studioFixed:report.studioFixed,ik:report.ik},cells:report.snapshot.map(c=>({id:c.id,layers:c.robot.layers,pallets:c.palletsProduced})),shipped:report.shipped,recirculated:report.recirculated,lines:report.lines.filter(c=>c.n)},null,2));
(await import('node:fs')).writeFileSync(mobile ? 'docs/vibra-runtime-mobile.json' : process.env.QUALITY === 'standard' ? 'docs/vibra-runtime-standard.json' : process.env.GARRAS ? 'docs/vibra-runtime-cortina.json' : 'docs/vibra-runtime.json',JSON.stringify(report,null,2));
await page.evaluate(()=>{const a=teknike.app; a.ui.showMenu(false); a.scene.updateMatrixWorld(true); a.renderer.render(a.scene,a.debugViews.camera(a.camera));});
await page.screenshot({path:mobile ? 'docs/vibra-mobile.png' : process.env.QUALITY === 'standard' ? 'docs/vibra-standard.png' : process.env.GARRAS ? 'docs/vibra-cortina.png' : 'docs/vibra-first-pass.png'});
} finally {
await browser.close();
}
