import fs from 'node:fs';
const port=Number(process.argv[2]??9227),origin='http://localhost:5174';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function tab(url){
  const info=await(await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`,{method:'PUT'})).json();
  const ws=new WebSocket(info.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
  const pending=new Map(),errors=[];let id=0;
  ws.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);else if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errors.push(m.params.args.map(a=>a.value??a.description).join(' '));});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const serial=++id;pending.set(serial,{resolve,reject});ws.send(JSON.stringify({id:serial,method,params}));});
  await send('Runtime.enable');
  const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;};
  for(let i=0;i<240;i++){if(await evaluate('!!window.teknike'))return{info,ws,send,evaluate,errors};await pause(250);}throw Error('Boot timed out');
}
for(const old of await(await fetch(`http://127.0.0.1:${port}/json/list`)).json())if(old.url.includes('elevation-test='))await fetch(`http://127.0.0.1:${port}/json/close/${old.id}`);
const page=await tab(origin+'/?elevation-test=1');
const initial=await page.evaluate(`(()=>{
 const a=teknike.app,T=teknike.THREE,n=a.sorter,m=a.mezzanine,assert=(v,s)=>{if(!v)throw Error(s)};
 assert(m.height===3.5,'Deck height');assert(a.cells.every(c=>Math.abs(c.pickTable.top-4.1)<1e-6),'Table height');
 for(const id of ['AUX','F3','M2-PASS','M3-PASS','ALIM-A','ALIM-B'])assert(n.byId.get(id).heightProfile.anchors.every(p=>p.y===.9),id+' floor moved');
 for(const l of n.lines)assert(l.heightProfile.maxSlope<=Math.tan(Math.PI/6)+.001,l.id+' ramp grade');
 const walks=[];
 const walk=(name,p,to)=>{const start={...p},distance=Math.hypot(to.x-p.x,to.z-p.z),steps=Math.ceil(distance/.025);for(let i=1;i<=steps;i++){const target={x:start.x+(to.x-start.x)*i/steps,z:start.z+(to.z-start.z)*i/steps};const next=m.resolveMove(p,target,.22,a.collisionWorld);assert(Math.hypot(next.x-target.x,next.z-target.z)<.001,name+' blocked at '+JSON.stringify({p,target,next}));p=next;}walks.push({name,end:p});return p;};
 for(const s of m.def.stairs){const z=s.axis==='z',lo=z?s.minZ:s.minX,hi=z?s.maxZ:s.maxX,c=z?(s.minX+s.maxX)/2:(s.minZ+s.maxZ)/2,foot=s.bottom==='min'?lo:hi,head=s.bottom==='min'?hi:lo,dir=Math.sign(head-foot),point=(u,y)=>z?{x:c,z:u,y}:{x:u,z:c,y};const p=walk(s.id,point(foot-dir*.15,0),point(head+dir*.15,3.5));assert(Math.abs(p.y-3.5)<1e-6,s.id+' height');walk(s.id+' descent',p,point(foot-dir*.15,0));}
 walk('east walkway',{x:7.3,y:3.5,z:-12}, {x:7.3,z:4.9});
 walk('connection walkway',{x:7.3,y:3.5,z:4.9},{x:-0.7,z:4.9});
 const surfaces=m.teleportSurfaces();assert(surfaces.some(s=>s.y===3.5&&s.walkable(7.3,-8)),'Mezzanine teleport');
 for(const c of m.def.crossovers){const z=(c.minZ+c.maxZ)/2;walk(c.id,{x:c.x0-.05,y:3.5,z},{x:c.x1+.05,z});}
 const metrics=window.elevationTest={start:a.simTime,wall:performance.now(),aligned:0,misaligned:[],maxReachExcess:0,walks,samples:[],robotTargets:0};
 for(const c of a.cells){const r=c.robot,solve=r.solve;r.solve=function(tcp,yaw){const o=this.J.A1.getWorldPosition(new T.Vector3()),h=Math.max(Math.hypot(tcp.x-o.x,tcp.z-o.z),Math.abs(this.lateral)+.001),u=Math.sqrt(Math.max(h*h-this.lateral*this.lateral,1e-6))-this.S.u,v=tcp.y+this.gripper.length+this.wristDrop-o.y-this.S.v,d=Math.hypot(u,v);metrics.maxReachExcess=Math.max(metrics.maxReachExcess,d-(this.reach-.01));metrics.robotTargets++;return solve.call(this,tcp,yaw)};}
 const sample=()=>{const l=n.byId.get('ALIM');for(const b of l.boxes){const p=l.path.getPose(b.s);if(p.z<-12&&p.x>0){metrics.aligned++;if(Math.abs(Math.sin(b.yaw+p.theta))>.001||Math.cos(b.yaw)<.99)metrics.misaligned.push({id:b.id,s:b.s,yaw:b.yaw,theta:p.theta});}}const state={time:a.simTime,serial:n.serial,iqf:n.iqfSerial,shipped:n.shipped,layers:a.cells.map(c=>c.robot.layers),formed:a.cells.map(c=>c.pickTable.layersFormed),wrapped:a.westLine.wrappedCount};metrics.samples.push(state);return state;};
 metrics.sample=sample;metrics.timer=setInterval(sample,500);return {time:a.simTime,walks};
})()`);
console.log('Initial checks',JSON.stringify(initial));
let complete=false;
for(let i=0;i<360;i++){await pause(1000);const state=await page.evaluate('({seconds:teknike.app.simTime-elevationTest.start,...elevationTest.sample()})');if(i%20===19)console.log('Progress',JSON.stringify(state));if(state.seconds>=180){complete=true;break;}}
const result=await page.evaluate(`(()=>{const t=elevationTest;clearInterval(t.timer);teknike.app.renderer.setAnimationLoop(null);return {seconds:teknike.app.simTime-t.start,wallMs:performance.now()-t.wall,aligned:t.aligned,misaligned:t.misaligned,maxReachExcess:t.maxReachExcess,robotTargets:t.robotTargets,walks:t.walks,samples:t.samples.filter((_,i)=>i%20===0),final:t.sample()}})()`);
result.errors=page.errors;result.complete=complete;fs.writeFileSync(process.env.TEMP+'/vibra-elevation-test-result.json',JSON.stringify(result,null,2));console.log('Result',JSON.stringify(result));
page.ws.close();
if(!complete||result.errors.length||result.misaligned.length||!result.aligned||result.maxReachExcess>.001||result.final.layers.some(n=>n<1))throw Error('Simulation validation failed');
