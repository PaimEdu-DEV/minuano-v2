/** One physical transfer per connected footprint; the MESA owns its complete roller bed. */
export function transferModules(hubs,profiles){
  const mesaP=profiles.find(c=>c.spec.id==='MESA');
  if(!mesaP) return mergeModules(hubs.map(h=>({...h,halfX:h.half,halfZ:h.half})));   // fluxo 2: sem MESA desviadora
  const mesa=mesaP.spec,w=mesa.width/2;
  const table={x:6.12,z:-10.4,y:3.3,halfX:w,halfZ:1,half:1,ownerLine:'MESA',isMesa:true,lines:['L1','MESA','L1-N','F2','F3','AUX']};
  const modules=hubs.filter(h=>!(Math.abs(h.x-table.x)<=w+0.001&&Math.abs(h.z-table.z)<=1.001&&Math.abs(h.y-3.3)<0.025)).map(h=>({...h,halfX:h.half,halfZ:h.half}));
  return [...mergeModules(modules),table];
}
function mergeModules(modules){
  let merged=true;
  while(merged){merged=false;outer:for(let i=0;i<modules.length;i++)for(let j=i+1;j<modules.length;j++){
    const a=modules[i],b=modules[j];
    if(Math.abs(a.y-b.y)>0.025||Math.abs(a.x-b.x)>=a.halfX+b.halfX||Math.abs(a.z-b.z)>=a.halfZ+b.halfZ)continue;
    const minX=Math.min(a.x-a.halfX,b.x-b.halfX),maxX=Math.max(a.x+a.halfX,b.x+b.halfX),minZ=Math.min(a.z-a.halfZ,b.z-b.halfZ),maxZ=Math.max(a.z+a.halfZ,b.z+b.halfZ);
    Object.assign(a,{x:(minX+maxX)/2,z:(minZ+maxZ)/2,halfX:(maxX-minX)/2,halfZ:(maxZ-minZ)/2,half:Math.max((maxX-minX)/2,(maxZ-minZ)/2),lines:[...new Set([...a.lines,...b.lines])]});modules.splice(j,1);merged=true;break outer;
  }}
  return modules;
}
export function insideTransfer(line,s,zones,clearance=0){
  const p=line.path.getPose(s);
  return zones.some(z=>z.ownerLine!==line.id&&z.lines.includes(line.id)&&Math.abs(p.x-z.x)<z.halfX+clearance&&Math.abs(p.z-z.z)<z.halfZ+clearance);
}
/** Cut the complete belt/frame/guide, not just hide it under a second surface. */
export function transportPieces(line,seg,zones,clearance=0){
  const pieces=[],steps=Math.max(1,Math.ceil(seg.len/0.025));let begin=seg.s0,visible=!insideTransfer(line,begin,zones,clearance),last=begin;
  for(let i=1;i<=steps;i++){
    const s=seg.s0+seg.len*i/steps,next=!insideTransfer(line,s,zones,clearance);
    if(next!==visible){let a=last,b=s;for(let k=0;k<18;k++){const m=(a+b)/2;if((!insideTransfer(line,m,zones,clearance))===visible)a=m;else b=m;}const edge=(a+b)/2;if(visible&&edge-begin>1e-5)pieces.push({...seg,s0:begin,len:edge-begin});begin=edge;visible=next;}
    last=s;
  }
  if(visible&&seg.s0+seg.len-begin>1e-5)pieces.push({...seg,s0:begin,len:seg.s0+seg.len-begin});return pieces;
}
