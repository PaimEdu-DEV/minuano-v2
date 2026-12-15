import * as THREE from 'three';

export function createFreezingTunnel({x0,x1,z0,z1,y0,y1,splitY,cap=9.049,inlets=[],outlets=[],blocked=()=>false,wallSides=[]}) {
  const group = new THREE.Group();
  group.name = 'tunel-congelamento';
  group.userData = {columns: [], noBake: false};
  const walk = .7, grounded = y0 < 1;
  // encostado na parede oeste (medida real do cliente: 36 m da face leste até a parede, túnel de 35,74 m):
  // nada passa da face oeste — sem passarela, escada nem beiral desse lado
  const wallW = wallSides.includes('west');
  if (y1 > cap) throw new RangeError('Tunnel body exceeds cap');
  const metal = (color, metalness=.55, roughness=.4) => new THREE.MeshStandardMaterial({color,metalness,roughness});
  const ice = metal(0xe9edf0,.12,.6), steel = metal(0xaeb9bf), trim = metal(0xcdd6da);
  const dark = metal(0x283137), gray = metal(0x78858b);
  const pvc = metal(0x9acde4,.05);
  Object.assign(pvc,{transparent:true,opacity:.45,depthWrite:false});
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c7d0d3';
  for(let i=0;i<64;i+=8) ctx.fillRect(i,0,2,64);
  for(let i=0;i<64;i+=16) ctx.fillRect(0,i,64,2);
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(5,2);
  const grate = new THREE.MeshStandardMaterial({map,alphaTest:.35,side:THREE.DoubleSide});
  const cube = new THREE.BoxGeometry(), disk = new THREE.CylinderGeometry(.5,.5,1,32);
  const ring = new THREE.TorusGeometry(1,.042,6,32);   // gaiola das escadas
  const plane = new THREE.PlaneGeometry(), batches = new Map();
  const X = Math.PI/2;
  function part(geo,mat,x,y,z,w,h,d,rx=0,ry=0,rz=0) {
    if(Math.min(w,h,d)<=0) return;
    const key = geo.uuid+mat.uuid;
    if(!batches.has(key)) batches.set(key,{geo,mat,poses:[]});
    const obj = new THREE.Object3D();
    obj.position.set(x,y,z); obj.scale.set(w,h,d); obj.rotation.set(rx,ry,rz); obj.updateMatrix();
    batches.get(key).poses.push(obj.matrix);
  }
  const box = (m,...args)=>part(cube,m,...args);
  const cuts = (a,b,step) => Array.from({length:Math.ceil((b-a)/step)+1},(_,i)=>a+(b-a)*i/Math.ceil((b-a)/step));
  const mid=(a,b)=>(a+b)/2;
  const cx=mid(x0,x1), cz=mid(z0,z1), dx=x1-x0, dz=z1-z0;
  const sections = Math.max(1, Math.round((y1-y0)/3));
  const levels = Array.from({length: sections+1}, (_, i) => y0+(y1-y0)*i/sections);
  if (grounded) box(metal(0xb9bcbf,.03,.92),wallW?cx+.45:cx,y0/2,cz,wallW?dx+.9:dx+1.8,y0,dz+1.8);
  for(const side of ['west','east','north','south']) {
    const alongZ = side==='west'||side==='east', sign = side==='west'||side==='north'?-1:1;
    const face = {west:x0,east:x1,north:z0,south:z1}[side];
    const a=alongZ?z0:x0,b=alongZ?z1:x1;
    // vãos com cortina de PVC: entradas (padrão na face oeste) e saídas em qualquer face; h = altura livre acima da esteira
    const holes=[...inlets.map(o=>({...o,side:o.side??'west'})),...outlets].filter(o=>o.side===side).map(o=>{
      const center=alongZ?o.z:o.x, half=(o.w+.15)/2;
      return {l:center-half,r:center+half,lo:o.y-.1,hi:o.y+(o.h??.45)};
    });
    // Local coordinates: along face, elevation, outward offset.
    function panel(m,l,r,lo,hi,offset,depth) {
      const s=mid(l,r), t=face+sign*offset;
      box(m,alongZ?t:s,mid(lo,hi),alongZ?s:t,alongZ?depth:r-l,hi-lo,alongZ?r-l:depth);
    }
    const coords=(values,l,r)=>[...new Set([l,r,...values.filter(v=>v>l&&v<r)])].sort((m,n)=>m-n);
    const us=coords(holes.flatMap(o=>[o.l,o.r]),a,b);
    const ys=coords(holes.flatMap(o=>[o.lo,o.hi]),y0,y1);
    for(let i=1;i<us.length;i++) for(let j=1;j<ys.length;j++) {
      const l=us[i-1],r=us[i],lo=ys[j-1],hi=ys[j];
      if(holes.some(o=>mid(l,r)>o.l&&mid(l,r)<o.r&&mid(lo,hi)>o.lo&&mid(lo,hi)<o.hi)) continue;
      panel(ice,l,r,lo,hi,-.045,.09);
      for(let u=a+1;u<b;u++) if(u>=l&&u<r) panel(trim,u-.009,u+.009,lo,hi,.007,.014);
      for(const y of [y0+.05,splitY,y1-.05]) panel(trim,l,r,Math.max(lo,y-.045),Math.min(hi,y+.045),.014,.028);
    }
    for(const {l,r,lo,hi} of holes) {
      panel(dark,l,r,lo,hi,-.11,.02);
      const n=Math.ceil((r-l)/.12), step=(r-l)/n;
      for(let i=0;i<n;i++) panel(pvc,l+i*step,l+(i+1)*step-.008,lo+.012,hi,0,.009);
      for(const u of [l,r]) panel(trim,u-.022,u+.022,lo-.025,hi+.025,.018,.045);
      for(const y of [lo,hi]) panel(trim,l,r,y-.022,y+.022,.018,.045);
    }
    const aw = !alongZ&&wallW ? a : a-walk;   // passarelas norte/sul param na face oeste quando ela encosta na parede
    const bays=side==='west'&&wallW ? [] : cuts(aw,b+walk,2.2);
    bays.forEach((s,i)=>{
      if(!alongZ&&(i===0||i===bays.length-1)) return;
      const x=alongZ?face+sign*walk:s,z=alongZ?s:face+sign*walk;
      const low=grounded ? y0 : blocked(x-.06,x+.06,0,y0,z-.06,z+.06)?y0-.3:0, high=Math.min(cap,y1+.35);
      if(blocked(x-.06,x+.06,low,high,z-.06,z+.06)) return;   // pilar que atravessa esteira (saídas rente às laterais): não vai
      box(steel,x,mid(low,high),z,.12,high-low,.12);
      if(grounded || low===0) group.userData.columns.push([x,z]);
    });
    // Side decks own the corner squares; rails meet at the outer corners.
    for(const y of (side==='west'&&wallW ? [] : levels)) {
      const top=Math.min(cap-.02,y+1.1);
      const edges=coords([...cuts(aw,b+walk,1.5),a,b,...holes.flatMap(o=>[o.l-.04,o.r+.04])],aw,b+walk);
      for(let i=1;i<edges.length;i++) {
        const l=edges[i-1],r=edges[i],s=mid(l,r),t=face+sign*walk/2;
        if(holes.some(o=>l<o.r+.039&&r>o.l-.039&&top>o.lo&&y-.05<o.hi)) continue;
        const near=Math.min(face,face+sign*walk)-.025,far=Math.max(face,face+sign*walk)+.025;
        if(blocked(alongZ?near:l,alongZ?far:r,y-.05,top+.02,alongZ?l:near,alongZ?r:far)) continue;
        if(alongZ||(s>=a&&s<=b)) part(plane,grate,alongZ?t:s,y,alongZ?s:t,alongZ?walk:r-l,alongZ?r-l:walk,1,-X);
        panel(steel,l,r,y-.045,y+.055,walk,.035);
        for(const h of [mid(y,top),top]) panel(steel,l,r,h-.018,h+.018,walk,.035);
        panel(steel,l-.017,l+.017,y,top,walk,.034);
      }
    }
  }
  box(ice,cx,y1-.045,cz,dx,.09,dz);
  box(ice,cx,y0+.045,cz,dx,.09,dz);
  for(const alongZ of [true,false]) {
    for(const s of cuts(alongZ?x0:z0,alongZ?x1:z1,1.5)) {
      if (!grounded) {
        // viga sai do corpo até a passarela só se o balanço não bater em esteira (as saídas passam rente às laterais)
        const over=(sg)=>{const f=sg*((alongZ?dz:dx)/2+walk/2);return alongZ?blocked(s-.07,s+.07,y0-.3,y0+.05,cz+f-walk/2,cz+f+walk/2):blocked(cx+f-walk/2,cx+f+walk/2,y0-.3,y0+.05,s-.07,s+.07);};
        const length=(alongZ?dz:dx)+(over(1)||over(-1)?0:2*walk);
        for(const [offset,width,height] of [[-.02,.13,.028],[-.11,.025,.16],[-.2,.13,.028]]) {
          box(steel,alongZ?s:cx,y0+offset,alongZ?cz:s,alongZ?width:length,height,alongZ?length:width);
        }
      }
      const roofHeight = Math.min(.12,cap-y1);
      box(steel,alongZ?s:(wallW?cx+.25:cx),y1+roofHeight/2,alongZ?cz:s,alongZ?.09:(wallW?dx+.5:dx+1),roofHeight,alongZ?dz+1:.09);
    }
  }
  // ventiladores aparentes na face leste removidos a pedido do usuário (2026-12-02): face só com painéis isolantes
  for(let i=0;i<2;i++) {
    const z=z1-.18-i*.27, top=Math.min(cap-.11,y1+.27);
    part(disk,trim,x1+.2,mid(y0,top),z,.2,top-y0,.2);
    part(disk,trim,cx+.1,top,z,.2,dx+.2,.2,0,0,X);
  }
  const landings = grounded ? levels : [0,...levels];
  const corners = [[x0,-1,z0-walk],[x1,1,z1+walk],[x0,-1,z1+walk],[x1,1,z0-walk]].filter(([x])=>!(wallW&&x===x0));
  let nextCorner = 0;
  for (let level=1; level<landings.length; level++) {
    const low=landings[level-1], high=landings[level], cageStart=low+Math.min(1,(high-low)/2);
    for(let k=0;k<corners.length;k++) {
      const index=(nextCorner+k)%corners.length;
      const [x,s,z]=corners[index], center=x+s*1.12;
      if(blocked(center-.41,center+.41,low,high,z-.41,z+.41)) continue;
      const rail=center-s*.25;
      for(const side of [-1,1]) box(steel,rail,mid(low,high),z+side*.25,.045,high-low,.045);
      for(let y=low+.25;y<high-.016;y+=.29) box(trim,rail,y,z,.032,.032,.51);
      for(let y=cageStart;y<high-.02;y+=.7) part(ring,steel,center,y,z,.36,.36,.36,X);
      for(const angle of [-1,0,1]) box(steel,center+s*.36*Math.cos(angle),mid(cageStart,high),z+.36*Math.sin(angle),.025,high-cageStart,.025);
      nextCorner=(index+1)%corners.length;
      break;
    }
  }
  for(const {geo,mat,poses} of batches.values()) {
    const mesh=new THREE.InstancedMesh(geo,mat,poses.length);
    poses.forEach((pose,i)=>mesh.setMatrixAt(i,pose));
    mesh.castShadow=mesh.receiveShadow=true;
    group.add(mesh);
  }
  return group;
}
