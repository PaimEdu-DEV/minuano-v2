import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const {chromium}=await import('file:///C:/Users/TEKAdmin/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://localhost:5174/?quality=lite&audit=0');await page.waitForFunction(()=>window.teknike||document.querySelector('#loading.error'),{timeout:45000});
 const result=await page.evaluate(()=>{
   const app=teknike.app,n=app.sorter;app.renderer.setAnimationLoop(null);
   for(const c of n.lines)while(c.boxes.length)c.takeFront().dispose();
   n.cells=[];n.spawnTimer=1000;
   const advance=seconds=>{for(let i=0;i<72*seconds;i++)n.update(1/72,true);};
   for(let i=0;i<6;i++) {
     n.serial=2;n.miscSerial=1;if(!n.spawn())throw Error('Test admission failed');
     const source=n.infeed.find(c=>c.boxes.length),b=source.takeFront();b.itinerary=b.itinerary.slice(b.itinerary.findIndex(l=>l.id==='MESA'));
     const mesa=n.byId.get('MESA'),at=b.itinerary[0].end;
     for(let tries=0;!n.canEnter(mesa,b,at)&&tries<10;tries++)advance(1);
     if(!n.canEnter(mesa,b,at))throw Error('Mesa transfer blocked');n.enter(mesa,b,at);advance(3);
   }
   advance(12);
   const ids=['F2','F3','AUX'];return {independentSourceRemoved:!n.spawnExistingMachines,mesaRollers:n.byId.get('MESA').spec.rollers,diverted:n.diverted,feeds:ids.map(id=>{const c=n.byId.get(id);return {id,in:c.boxesIn,out:c.boxesOut,angle:Math.atan(c.heightProfile.maxSlope)*180/Math.PI,curvesInclined:c.heightProfile.inclinedCurves,source:c.topAt(0),end:c.topAt(c.path.length),boxes:c.boxes.length};}),machines:[2,3].map(m=>({id:`M${m}`,in:n.byId.get(`M${m}-PASS`).boxesIn})),auxStopped:n.byId.get('AUX').boxes.every(b=>b.s<n.byId.get('AUX').path.length-b.size[1]/2),dispatchEnd:n.byId.get('GF-DISPATCH').path.end.x};
 });
 assert.deepEqual(errors,[]);assert.ok(result.independentSourceRemoved&&result.mesaRollers&&result.auxStopped);assert.ok(result.feeds.every(c=>c.in>0&&c.curvesInclined&&Math.abs(c.end-.9)<1e-6));assert.ok(result.machines.every(c=>c.in>0));assert.ok(result.diverted.sorter>0);assert.ok(Math.abs(result.dispatchEnd+6.3)<1e-8);
 writeFileSync('docs/vibra-feeds.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
} finally {await browser.close();}
