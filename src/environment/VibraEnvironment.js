import * as THREE from 'three';
import { layoutAudit } from '../systems/LayoutAudit.js';
import { vibraLayout as L, retainedColumns } from '../config/vibraLayout.js';
import { box, boxOn } from '../scene/Prims.js';
import { colliders } from '../interaction/Colliders.js';
import { Interactable } from '../interaction/Interactable.js';
import { mergeStatic } from '../systems/Optimizer.js';
import { filmMaterial } from '../pallets/StretchFilm.js';

export class VibraEnvironment {
  constructor(scene, standardSkin = null) {
    this.root = new THREE.Group();
    this.root.name = 'VibraFoods — Sete Lagoas';
    scene.add(this.root);
    this.columns = retainedColumns;
    this.machineStates = [];
    const concrete = new THREE.MeshStandardMaterial({ name: 'ColumnConcrete', color: 0xc9cdd0, roughness: 0.88 });
    for (const p of retainedColumns) {
      boxOn(this.root, 0.5, 3.65, 0.5, concrete, p.x, 0.15, p.z);
      boxOn(this.root, 0.7, 0.15, 0.7, concrete, p.x, 0, p.z);
      boxOn(this.root, 0.8, 0.2, 0.8, concrete, p.x, 3.8, p.z);
      layoutAudit.rect(`Column:${p.x},${p.z}`,'column',p.x-0.35,p.z-0.35,p.x+0.35,p.z+0.35,0,4);
    }
    for (const m of L.machines) this.machine(m, standardSkin);
    colliders.fromGeometry(this.root,'VibraEquipment');
    mergeStatic(this.root, { name: 'VibraEquipment' });
  }

  label(text, x, y, z, width = 1.1, parent = this.root) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#224e70'; g.fillRect(0, 0, 512, 128);
    g.font = 'bold 46px Arial'; g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 256, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(width, width / 4), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
    sign.position.set(x, y, z); parent.add(sign);
  }

  /**
   * PLASTIFICADORA de caixas = SELADORA EM L + TÚNEL DE ENCOLHIMENTO + RESFRIAMENTO (no sentido do fluxo, +Z).
   * A esteira da rede (M*-PASS / ALIM, topo a 0,90 m) atravessa a máquina; as caixas 600×400×150 passam
   * pelas bocas do túnel e saem com a capa de filme encolhido.
   */
  machine(m, standardSkin = null) {
    if (standardSkin) return this.standardMachine(m, standardSkin);
    const cx=(m.minX+m.maxX)/2,w=Math.min(1.05,m.maxX-m.minX),z0=m.minZ,belt=0.9;
    const r=new THREE.Group(); r.name=`Machine:${m.id}`; this.root.add(r);
    const inox=new THREE.MeshStandardMaterial({name:'Inox',color:0xc9cfd2,roughness:0.3,metalness:0.78});
    const inoxDark=new THREE.MeshStandardMaterial({name:'InoxEscuro',color:0x8d979c,roughness:0.36,metalness:0.7});
    const dark=new THREE.MeshStandardMaterial({name:'MaqEscuro',color:0x2b3034,roughness:0.55,metalness:0.3});
    const poly=new THREE.MeshStandardMaterial({name:'Policarbonato',color:0xcfe6ee,transparent:true,opacity:0.2,roughness:0.08,depthWrite:false,side:THREE.DoubleSide});
    const film=new THREE.MeshStandardMaterial({name:'FilmeBobina',color:0xe9f3f6,roughness:0.25,metalness:0.05});
    const filmSheet=new THREE.MeshStandardMaterial({name:'FilmeLencol',color:0xdff0f7,transparent:true,opacity:0.28,roughness:0.1,depthWrite:false,side:THREE.DoubleSide});
    const hot=new THREE.MeshStandardMaterial({name:'Resistencia',color:0x7a3b18,emissive:0xff6a1a,emissiveIntensity:0.55,roughness:0.5});
    const rubber=new THREE.MeshStandardMaterial({name:'CortinaPVC',color:0x5d6a70,transparent:true,opacity:0.7,roughness:0.6,side:THREE.DoubleSide});
    const hw=w/2;
    // 1. SELADORA EM L (z0 … z0+1,6)
    const sZ=z0+0.8;
    box(r,w,0.66,1.6,inox,cx,0.15+0.33,sZ);                                   // gabinete inferior (sob a esteira)
    box(r,0.01,0.5,0.7,dark,cx+hw+0.005,0.5,sZ+0.25,{cast:false});              // porta de serviço
    const roll=new THREE.Mesh(new THREE.CylinderGeometry(0.14,0.14,0.62,24),film);roll.rotation.z=Math.PI/2;roll.position.set(cx,0.62,z0+0.28);r.add(roll);   // bobina de filme dobrado
    const core=new THREE.Mesh(new THREE.CylinderGeometry(0.04,0.04,0.7,12),inoxDark);core.rotation.z=Math.PI/2;core.position.copy(roll.position);r.add(core);
    const tri=box(r,0.6,0.004,0.5,filmSheet,cx,belt+0.012,z0+0.55,{cast:false});tri.userData.noBake=true;   // filme abrindo sobre a esteira
    for(const sx of [-1,1]){
      for(const dz of [-0.62,0.62]) boxOn(r,0.05,0.75,0.05,inoxDark,cx+sx*(hw-0.03),belt,sZ+dz);
      const side=box(r,0.008,0.62,1.2,poly,cx+sx*(hw-0.03),belt+0.4,sZ,{cast:false});side.userData.noBake=true;
    }
    box(r,w,0.05,1.3,inox,cx,belt+0.78,sZ);                                      // teto do capô
    const front=box(r,w-0.1,0.5,0.008,poly,cx,belt+0.5,sZ-0.62,{cast:false});front.userData.noBake=true;
    const sealHead=new THREE.Group();sealHead.userData.dynamic=true;r.add(sealHead);   // barra de solda em L
    box(sealHead,w-0.16,0.06,0.07,dark,cx,belt+0.42,sZ+0.32);
    box(sealHead,0.07,0.06,0.7,dark,cx-hw+0.12,belt+0.42,sZ);
    box(sealHead,w-0.2,0.012,0.02,hot,cx,belt+0.386,sZ+0.32,{cast:false});
    box(sealHead,0.02,0.012,0.66,hot,cx-hw+0.12,belt+0.386,sZ,{cast:false});
    for(const dx of [-0.3,0.3]) box(sealHead,0.04,0.3,0.04,inoxDark,cx+dx,belt+0.6,sZ+0.32);   // hastes do cilindro
    // 2. TÚNEL DE ENCOLHIMENTO (z0+1,8 … z0+3,8)
    const tL=2.0,tZ=z0+1.8+tL/2,openW=0.62,openH=0.3,cy0=belt-0.05,cy1=belt+0.62;
    box(r,w,0.66,tL,inox,cx,0.15+0.33,tZ);
    for(const sx of [-1,1]) box(r,0.03,cy1-cy0,tL,inox,cx+sx*(hw-0.015),(cy0+cy1)/2,tZ);
    box(r,w,0.04,tL,inox,cx,cy1,tZ);
    for(const ez of [tZ-tL/2,tZ+tL/2]) {                                         // frentes com a BOCA do tamanho da caixa
      const side=(w-openW)/2;
      for(const sx of [-1,1]) box(r,side,cy1-cy0,0.03,inox,cx+sx*(openW/2+side/2),(cy0+cy1)/2,ez);
      box(r,openW,cy1-(belt+openH),0.03,inox,cx,(belt+openH+cy1)/2,ez);
      box(r,openW+0.06,0.04,0.035,inoxDark,cx,belt+openH,ez);
    }
    const win=box(r,0.006,0.16,0.9,hot,cx-hw-0.002,belt+0.33,tZ,{cast:false});win.userData.noBake=true;   // visor: brilho do ar quente
    box(r,0.012,0.22,0.98,dark,cx-hw-0.008,belt+0.33,tZ,{cast:false});
    for(const dz of [-0.45,0.45]) {                                              // motores dos sopradores
      const mot=new THREE.Mesh(new THREE.CylinderGeometry(0.11,0.11,0.26,20),inoxDark);mot.position.set(cx,cy1+0.15,tZ+dz);r.add(mot);
      const cap=new THREE.Mesh(new THREE.CylinderGeometry(0.07,0.11,0.06,20),dark);cap.position.set(cx,cy1+0.31,tZ+dz);r.add(cap);
    }
    box(r,0.5,0.08,0.3,inoxDark,cx,cy1+0.06,tZ);                                 // exaustão
    const panel=new THREE.Group();panel.position.set(cx+hw+0.11,belt+0.25,tZ+0.55);r.add(panel);   // controlador de temperatura
    box(panel,0.2,0.42,0.3,inox);
    box(panel,0.004,0.07,0.16,new THREE.MeshBasicMaterial({color:0x200800}),0.102,0.1,0);
    box(panel,0.003,0.04,0.12,new THREE.MeshBasicMaterial({color:0xff3b14}),0.105,0.1,0,{cast:false});
    for(const [dz,c] of [[-0.07,0x2fb45a],[0,0xd8a21c],[0.07,0xc8322b]]) box(panel,0.02,0.04,0.04,new THREE.MeshBasicMaterial({color:c}),0.105,-0.06,dz);
    new Interactable({id:`${m.id}-HMI`,name:`PLASTIFICADORA ${m.id}`,parent:panel,kind:'hmi',size:[0.22,0.44,0.32],getInfo:()=>({title:`PLASTIFICADORA ${m.id}`,status:'SELADORA L + TÚNEL',rows:[['Processo','Filme termoencolhível'],['Túnel','180 °C'],['Caixa','600 × 400 × 150 mm']]})});
    const curtains=[];                                                           // cortinas de tiras de PVC
    for(const ez of [tZ-tL/2-0.02,tZ+tL/2+0.02]) for(let i=0;i<6;i++) {
      const x=cx-openW/2+openW*(i+0.5)/6, pivot=new THREE.Group();pivot.position.set(x,belt+openH-0.01,ez);pivot.userData.dynamic=true;r.add(pivot);
      box(pivot,openW/6-0.006,openH-0.03,0.006,rubber,0,-(openH-0.03)/2,0,{cast:false});curtains.push(pivot);
    }
    // 3. RESFRIAMENTO: pórtico com 2 ventiladores axiais
    const fanZ=Math.min(m.maxZ-0.3,z0+4.35);
    for(const sx of [-1,1]) boxOn(r,0.05,belt+0.75,0.05,inoxDark,cx+sx*(hw-0.03),0,fanZ);
    box(r,w,0.05,0.05,inoxDark,cx,belt+0.75,fanZ);
    const fans=[];
    for(const dz of [-0.28,0.28]) {
      const f=new THREE.Group();f.position.set(cx,belt+0.6,fanZ+dz);r.add(f);
      const ring=new THREE.Mesh(new THREE.CylinderGeometry(0.17,0.17,0.08,24,1,true),inoxDark);ring.material=inoxDark;f.add(ring);
      const hub=new THREE.Mesh(new THREE.CylinderGeometry(0.035,0.035,0.06,12),dark);f.add(hub);
      for(let k=0;k<4;k++){const g=box(f,0.34,0.005,0.012,inoxDark,0,0.045,0,{cast:false});g.rotation.y=k*Math.PI/4;}
      const blades=new THREE.Group();blades.userData.dynamic=true;f.add(blades);
      for(let k=0;k<5;k++){const piv=new THREE.Group();piv.rotation.y=k*Math.PI*2/5;blades.add(piv);const bl=box(piv,0.13,0.006,0.05,dark,0.075,0,0,{cast:false});bl.rotation.x=0.35;}
      box(r,0.04,0.12,0.04,inoxDark,cx,belt+0.69,fanZ+dz);
      fans.push(blades);
    }
    this.label(m.id,cx,cy1+0.55,tZ,0.7,r);
    this.machineStates.push({id:m.id,cx,minZ:m.minZ,maxZ:m.maxZ,sealZ:sZ+0.32,fanZ,sealHead,curtains,fans,sealTimer:0,sealed:new Set(),wrapping:new Set()});
    layoutAudit.capture(r,m.id,'machine',{lines:[m.id==='M1'?'ALIM':`${m.id}-PASS`]});
  }

  /** Source-faithful TAG 48, fitted to each Vibra rectangle; only moving process details are added locally. */
  standardMachine(m, standardSkin) {
    const cx=(m.minX+m.maxX)/2,w=m.maxX-m.minX,belt=0.9,z0=m.minZ;
    const r=new THREE.Group();r.name=`Machine:${m.id}`;this.root.add(r);
    standardSkin.createMachine(r,m);
    const inoxDark=new THREE.MeshStandardMaterial({name:'StandardMachineDetail',color:0x4a525a,roughness:0.5,metalness:0.45});
    const poly=new THREE.MeshStandardMaterial({name:'StandardMachineCurtain',color:0xaec8d0,transparent:true,opacity:0.48,roughness:0.35,depthWrite:false,side:THREE.DoubleSide});
    const sealZ=z0+1.28,fanZ=Math.min(m.maxZ-0.3,z0+4.35);
    const sealHead=new THREE.Group();sealHead.userData.dynamic=true;r.add(sealHead);
    box(sealHead,w*0.74,0.045,0.035,inoxDark,cx,belt+0.48,sealZ);
    const curtains=[];
    for(const ez of [z0+1.78,z0+3.82])for(let i=0;i<5;i++){
      const x=m.minX+0.16+(w-0.32)*(i+0.5)/5,pivot=new THREE.Group();pivot.position.set(x,belt+0.26,ez);pivot.userData.dynamic=true;r.add(pivot);
      box(pivot,(w-0.32)/5-0.008,0.26,0.008,poly,0,-0.13,0,{cast:false});curtains.push(pivot);
    }
    const fans=[];
    for(const dx of [-0.19,0.19]){
      const hub=new THREE.Group();hub.position.set(cx+dx,belt+0.72,fanZ);r.add(hub);
      const blades=new THREE.Group();blades.userData.dynamic=true;hub.add(blades);
      for(let i=0;i<4;i++){const blade=box(blades,0.11,0.008,0.035,inoxDark,0.045,0,0,{cast:false});blade.rotation.y=i*Math.PI/2;}
      fans.push(blades);
    }
    const panel=new THREE.Group();panel.position.set(m.maxX+0.11,belt+0.42,z0+2.0);r.add(panel);
    box(panel,0.18,0.38,0.28,inoxDark);
    box(panel,0.004,0.07,0.13,new THREE.MeshBasicMaterial({color:0x101b20}),0.092,0.1,0);
    box(panel,0.003,0.04,0.09,new THREE.MeshBasicMaterial({color:0x26c6da}),0.095,0.1,0,{cast:false});
    new Interactable({id:`${m.id}-HMI`,name:`PLASTIFICADORA ${m.id}`,parent:panel,kind:'hmi',size:[0.22,0.44,0.32],getInfo:()=>({title:`PLASTIFICADORA ${m.id}`,status:'SELADORA L + TÚNEL',rows:[['Processo','Filme termoencolhível'],['Túnel','180 °C'],['Caixa','600 × 400 × 150 mm']]})});
    this.machineStates.push({id:m.id,cx,minZ:m.minZ,maxZ:m.maxZ,sealZ,fanZ,sealHead,curtains,fans,sealTimer:0,sealed:new WeakSet(),wrapping:new WeakSet()});
    layoutAudit.capture(r,m.id,'machine',{lines:[m.id==='M1'?'ALIM':`${m.id}-PASS`]});
  }

  update(dt,time,boxes=[]) {
    const unique = this._uniqueBoxes ??= [], seen = this._seenBoxes ??= new Set();
    unique.length = 0; seen.clear();
    for (const b of boxes) if (!seen.has(b)) { seen.add(b); unique.push(b); }
    for(const m of this.machineStates) {
      let closest=null,dist=Infinity;
      for(const b of unique) {
        const p=b.mesh.position;
        if(Math.abs(p.x-m.cx)>0.42||p.z<m.minZ-0.2||p.z>m.maxZ+0.12)continue;
        const d=Math.abs(p.z-m.sealZ);if(d<0.5&&d<dist){closest=b;dist=d;}
        if(p.z>=m.fanZ&&!m.wrapping.has(b)){b.applyShrinkWrap?.();m.wrapping.add(b);}
      }
      if(closest&&!m.sealed.has(closest)){m.sealed.add(closest);m.sealTimer=0.3;}
      for(const f of m.fans??[]) f.rotation.y+=dt*18;   // hélices dos ventiladores de resfriamento
      if(m.sealTimer>0){m.sealTimer=Math.max(0,m.sealTimer-dt);const t=1-m.sealTimer/0.3;m.sealHead.position.y=-0.2*Math.sin(Math.PI*t);}
      else m.sealHead.position.y=0;
      for(const curtain of m.curtains){
        const p=curtain.position;let deflect=0;
        for(const b of unique){const q=b.mesh.position;if(Math.abs(q.x-p.x)<0.25&&Math.abs(q.z-p.z)<0.46){deflect=Math.sign(p.z-q.z||1)*0.48;break;}}
        curtain.rotation.x=THREE.MathUtils.damp(curtain.rotation.x,deflect,14,dt);
      }
    }
  }

  dock() {
    const d = L.dockUnit, cx = (d.minX + d.maxX) / 2, cz = (d.minZ + d.maxZ) / 2;
    const r=new THREE.Group();r.name='GF-01';this.root.add(r);
    for (const x of [d.minX - 0.5, d.maxX + 0.5]) {
      boxOn(r, 0.14, 4.3, 0.18, 'safetyYellow', x, 0, cz);
      box(r, 0.16, 0.12, 2.8, 'steelDark', x, 0.15, cz);
    }
    box(r, 2.92, 0.18, 0.24, 'safetyYellow', cx, 4.3, cz);
    box(r,1.76,0.14,2.78,'stainless',cx,3.15,cz);
    this.label('GF-01', cx, 4.18, cz + 0.13, 1.4,r);
    layoutAudit.capture(r,'GF-01','dock');
  }
}
