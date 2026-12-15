import type { Equipment } from '../shared/model'
import { dxfToYUp, type DxfInsert, type DxfModel } from './dxf'
import { identity, multiply, ocs, transform, type Matrix, type V3 } from './dxfGeometry'
import { cleanBrand } from '../shared/brand'
import { cellLayout } from '../shared/palletizing'
import type { CellPart } from '../shared/model'

export interface DwgEquipmentOptions { maxDepth?: number; agreementTolerance?: number; maxVisits?: number; blockKinds?: Record<string, string> }
export interface DwgEquipmentResult {
  equipment: Equipment[]; warnings: string[]
  stats: {total:number;retas:number;curvas:number;desnivel:number;porTipo:Record<string,number>;semTag:number}
}
type Box={min:V3;max:V3}
/** Same candidate predicate as extraction. Invalid dimensions may still yield a
 * warning/omission in extractDwgEquipment; this predicate does not validate them.
 */
export function isExtractedInsert(ins:DxfInsert):boolean {
  return isTklInsert(ins)||Object.hasOwn(ins.attribs,'TKF_COMP')&&Object.hasOwn(ins.attribs,'TKF_LARG')||isTeknikeEquip(ins)||isMachineInsert(ins)
}
/** Sorters e merges Teknike (TKF4 SORTER90, TKF9 SORTER30, TKF3 ARBM): atributo TKF_EQUIP, medidas no nome do bloco. */
export const isTeknikeEquip=(ins:DxfInsert)=>Object.hasOwn(ins.attribs,'TKF_EQUIP')||/^TKF\d_EQ_/i.test(ins.block)
/** Máquinas de terceiros, mesas de paletização e equipamentos futuros: blocos nos layers de equipamentos. */
/** Bloco do plugin Teknike Layout (esteira ou máquina; sensores TKL$DIS$ ficam no desenho 2D). */
export const isTklInsert=(ins:DxfInsert)=>/^TKL\$(EST|MAQ)\$/i.test(ins.block)
/**
 * Acabamento do plugin Teknike Layout depois de ler todos os blocos:
 *  - sorters e Cellumation herdam a altura da esteira que encosta neles (em cadeia: sorter seguido de sorter);
 *  - carrossel do DWG: entrada e saída de paletes viradas para o transportador de palete mais próximo.
 */
function settleTkl(list:Equipment[]) {
  const dir=(e:Equipment)=>[Math.cos(e.yaw),-Math.sin(e.yaw)]
  const ends=(e:Equipment):{x:number,z:number,h:number}[]=>{
    const h=e.params.height??0
    if(e.type==='curve')return [{x:e.position[0],z:e.position[2],h}]
    const [dx,dz]=dir(e),L=(e.params.length??0)/2
    return [{x:e.position[0]-dx*L,z:e.position[2]-dz*L,h},{x:e.position[0]+dx*L,z:e.position[2]+dz*L,h:h+(e.params.rise??0)}]
  }
  const inside=(e:Equipment,x:number,z:number,pad:number)=>{
    const [dx,dz]=dir(e),rx=x-e.position[0],rz=z-e.position[2]
    return Math.abs(rx*dx+rz*dz)<=(e.params.length??0)/2+pad&&Math.abs(-rx*dz+rz*dx)<=(e.params.width??0)/2+pad
  }
  const pending=new Set(list.filter(e=>e.attributes?.TKL_SNAP==='1'))
  const fixed=list.filter(e=>(e.type==='conveyor'||e.type==='curve')&&e.attributes?.MODEL==='TEKNIKE_DWG'&&e.attributes?.TKF5_TIPO!=='TDP'&&!pending.has(e))
  for(let pass=0;pass<12&&pending.size;pass++){
    let changed=false
    for(const e of [...pending]){
      // pontas de outras esteiras encostando nesta peça (entrada, saída ou saídas laterais do sorter):
      // vence a altura mais frequente, para uma peça curta fora de nível não puxar o sorter
      const votes=new Map<number,number>()
      for(const o of fixed)for(const p of ends(o))if(inside(e,p.x,p.z,0.45)){const k=Math.round(p.h*100)/100;votes.set(k,(votes.get(k)??0)+1)}
      const h=[...votes].sort((a,b)=>b[1]-a[1]||b[0]-a[0])[0]?.[0]??NaN
      if(Number.isFinite(h)){e.params={...e.params,height:Math.max(0.05,h)};pending.delete(e);fixed.push(e);changed=true}
    }
    if(!changed)break
  }
  for(const e of list)if(e.attributes?.TKL_SNAP)delete e.attributes.TKL_SNAP
  // trecho curto e plano entre duas peças da mesma altura (outra): o desenho deixou a altura padrão (3D850>850)
  // no lugar da linha; sem isso a linha teria um degrau de 1,6 m num pedaço de 35 cm (linha da Batata)
  const flat=list.filter(e=>(e.type==='conveyor'||e.type==='curve')&&e.attributes?.MODEL==='TEKNIKE_DWG'&&e.attributes?.TKF5_TIPO!=='TDP')
  for(const e of flat){
    if(e.type!=='conveyor'||e.params.rise||(e.params.length??0)>1.2||!e.attributes?.TKL_TIPO)continue
    const [a,b]=ends(e),h=e.params.height??0
    const touch=(p:{x:number,z:number})=>flat.filter(o=>o!==e).flatMap(o=>ends(o)).filter(q=>Math.hypot(q.x-p.x,q.z-p.z)<0.15).map(q=>q.h)
    const ha=touch(a),hb=touch(b),same=ha.find(x=>hb.some(y=>Math.abs(x-y)<0.01))
    if(same!==undefined&&Math.abs(same-h)>0.3&&!ha.some(x=>Math.abs(x-h)<0.01)){e.params={...e.params,height:same};e.attributes={...e.attributes,DWG_ALTURA_CORRIGIDA:String(Math.round(h*1000))}}
  }
  // Cellumation junto de uma célula = mesa de camada (mosaico) daquela célula; o app a leva para a posição de
  // trabalho do robô (dockStrayMosaics) ao terminar a importação, como no Vibra/Linha Snacks.
  const cells=list.filter(e=>e.type==='carousel'&&e.attributes?.CELL_DWG==='1')
  for(const k of list.filter(e=>e.attributes?.TKL_TIPO==='CELL')){
    const cell=cells.map(c=>({c,d:Math.hypot(c.position[0]-k.position[0],c.position[2]-k.position[2])})).filter(x=>x.d<=6).sort((a,b)=>a.d-b.d)[0]?.c
    if(!cell)continue
    // esteira que chega na Cellumation (saída encostando nela) passa a alimentar a mesa: o encaixe a mantém alinhada
    const feed=list.find(o=>o.type==='conveyor'&&o!==k&&!o.params.rise&&o.attributes?.MODEL==='TEKNIKE_DWG'&&o.attributes?.TKF5_TIPO!=='TDP'&&
      (()=>{const [dx,dz]=dir(o),L=(o.params.length??0)/2;return inside(k,o.position[0]+dx*L,o.position[2]+dz*L,0.45)})())
    if(feed){k.connections=[{pointId:'in',targetId:feed.id,targetPointId:'out'}];feed.connections=[...feed.connections.filter(c=>c.pointId!=='out'),{pointId:'out',targetId:k.id,targetPointId:'in'}]}
    Object.assign(k,{type:'mosaic',name:'Mesa de camada',params:{length:1.2,width:1.3,height:Math.max(3.3,k.params.height),boxLength:0.6,boxWidth:0.4,boxHeight:0.3},
      attributes:{PATTERN:'3+2',CELL_ID:cell.id,TKL_TIPO:'CELL',DWG_BLOCK:k.attributes?.DWG_BLOCK??''}})
  }
  // células encostadas: a cerca do meio é uma só (some a da segunda célula)
  const fenceWorld=(c:Equipment,p:CellPart)=>{const co=Math.cos(c.yaw),s=Math.sin(c.yaw);return [c.position[0]+p.position[0]*co+p.position[2]*s,c.position[2]-p.position[0]*s+p.position[2]*co]}
  for(let i=1;i<cells.length;i++){
    const before=cells.slice(0,i).flatMap(c=>(c.cell?.parts??[]).filter(p=>p.kind==='fence').map(p=>fenceWorld(c,p)))
    const me=cells[i];if(!me.cell)continue
    me.cell={...me.cell,parts:me.cell.parts.filter(p=>p.kind!=='fence'||!before.some(([x,z])=>{const [a,b]=fenceWorld(me,p);return Math.hypot(a-x,b-z)<0.6}))}
  }
  const pallets=list.filter(e=>e.attributes?.TKF5_TIPO==='TDP')
  // magazine de paletes (DISP): o bloco vem girado à toa; fica alinhado ao transportador de palete mais próximo
  for(const m of list.filter(e=>e.attributes?.MACHINE==='MAGAZINE')){
    const near=pallets.map(p=>({p,d:Math.hypot(p.position[0]-m.position[0],p.position[2]-m.position[2])})).sort((a,b)=>a.d-b.d)[0]?.p
    if(near)m.yaw=near.yaw+Math.round((m.yaw-near.yaw)/(Math.PI/2))*Math.PI/2
  }
  for(const e of list){
    if(e.type!=='carousel'||e.attributes?.CELL_DWG!=='1'||!e.cell||!pallets.length)continue
    const near=pallets.reduce((a,b)=>Math.hypot(a.position[0]-e.position[0],a.position[2]-e.position[2])<=Math.hypot(b.position[0]-e.position[0],b.position[2]-e.position[2])?a:b)
    const wx=near.position[0]-e.position[0],wz=near.position[2]-e.position[2],c=Math.cos(e.yaw),s=Math.sin(e.yaw)
    const a=Math.atan2(wx*s+wz*c,wx*c-wz*s),r=3
    e.cell={...e.cell,parts:e.cell.parts.map(p=>{
      if(p.kind==='fence')return p
      const t=a+(p.kind==='infeed'?-0.4:0.4)
      return {...p,position:[r*Math.cos(t),0,r*Math.sin(t)],yaw:-t,length:1}
    })}
  }
}
export const isMachineInsert=(ins:DxfInsert)=>/equip/i.test(ins.layer)&&!/^TKF/i.test(ins.block)
/** Tipo da máquina pelo layer, nome do bloco e descrição. TERCEIRO = não identificada (vira gabinete e gera pendência). */
export function machineKind(layer:string,block:string,desc=''):string {
  const t=`${layer} ${block} ${desc}`.toUpperCase()
  if(/\bTORF/.test(t))return 'MESA_PAL' // layer do fornecedor das mesas de paletização
  if(/DETECTOR|METAL/.test(t))return 'DETECTOR'
  if(/ETIQUET|LABEL|PRINT.?&?.?APPLY/.test(t))return 'ETIQUETADORA'
  if(/ARQUEAD|CINTAD|STRAP/.test(t))return 'ARQUEADORA'
  if(/20\d\d|FUTUR|FASE ?2/.test(t))return 'FUTURO'
  return 'TERCEIRO'
}
const empty=():Box=>({min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]})
const include=(b:Box,p:V3)=>{for(let i=0;i<3;i++){b.min[i]=Math.min(b.min[i],p[i]);b.max[i]=Math.max(b.max[i],p[i])}}
const corners=(b:Box):V3[]=>Array.from({length:8},(_,i)=>[0,1,2].map(j=>(i&(1<<j))?b.max[j]:b.min[j]) as V3)
const valid=(b:Box)=>b.min.every(Number.isFinite)&&b.max.every(Number.isFinite)

function localMatrix(i:DxfInsert,base:V3,row:number,col:number):Matrix {
  const t=i.rotation*Math.PI/180,c=Math.cos(t),s=Math.sin(t),[sx,sy,sz]=i.scale,axes=ocs(i.extrusion)
  const m=multiply(axes,[c*sx,-s*sy,0,0,s*sx,c*sy,0,0,0,0,sz,0])
  const dx=col*i.columnSpacing,dy=row*i.rowSpacing
  const origin=transform(axes,[i.position[0]+c*dx-s*dy,i.position[1]+s*dx+c*dy,i.position[2]])
  const pivot=transform(m,base)
  m[3]=origin[0]-pivot[0];m[7]=origin[1]-pivot[1];m[11]=origin[2]-pivot[2]
  return m
}

/** TKF5 convention verified against real ARC geometry: block origin is the entry
 * belt TOP, longitudinal axis +DXF X, belt centered on DXF Y=0. Dimensions and H1/H2
 * ATTRIBs are millimeters, independent of drawing units. RAIO is INNER radius;
 * center radius=RAIO+LARG/2 (fixture ARC center Y=854 for R600/W508).
 * SENT E bends toward +DXF Y, D toward -Y; LADO is motor side, NOT curve direction.
 * On Y-up conversion this is angle<0 for E, >0 for D; planar mirrors reverse it.
 * Curves use the app entry-origin/+X convention; straight equipment is centered.
 * Base is transformed (L/2,0,-H1) for straights, (0,0,-H1) for curves. Height is
 * mean(H1,H2); ceiling blocks use the same nominal ground reference, not hanger size.
 * NORIA remains conveyor/curve with TKF5_TIPO=NOR: height is mean rail elevation,
 * minimum 1.8m, otherwise default 3m. ELEVADOR/ELEVATOR alone remain vertical boxes.
 * Tilt/shear/nonuniform circular scaling cannot be represented by yaw-only Equipment:
 * retain an explicitly warned planar approximation, never claim exact geometry.
 */
export function extractDwgEquipment(model:DxfModel,opts:DwgEquipmentOptions={}):DwgEquipmentResult {
  const maxDepth=opts.maxDepth??32,tolerance=opts.agreementTolerance??0.05,unit=model.units.unitScale
  if(!Number.isInteger(maxDepth)||maxDepth<0||maxDepth>256||!Number.isFinite(tolerance)||tolerance<0)throw new Error('Opções de extração inválidas')
  const result:DwgEquipmentResult={equipment:[],warnings:[],stats:{total:0,retas:0,curvas:0,desnivel:0,porTipo:Object.create(null),semTag:0}}
  const cache=new Map<string,Box>(),warnings=new Set<string>()
  if(Math.abs(unit-0.001)>1e-12)warnings.add('ATTRIBs em mm; unitScale do desenho difere de 0.001. Confirme unidades e pivôs.')
  const bounds=(name:string,path=new Set<string>()):Box=>{
    const cached=cache.get(name);if(cached)return cached
    const b=empty(),block=model.blocks[name]
    if(!block||path.has(name)||path.size>maxDepth)return b
    if(block.bounds){include(b,block.bounds.min);include(b,block.bounds.max)}
    const next=new Set(path).add(name)
    for(const src of [block.meshes.positions,block.lines])for(let j=0;j<src.length;j+=3)include(b,[src[j],src[j+1],src[j+2]])
    for(const child of block.inserts) {
      const cb=bounds(child.block,next);if(!valid(cb))continue
      for(let row=0;row<child.rows;row++)for(let col=0;col<child.columns;col++) {
        const m=localMatrix(child,model.blocks[child.block]?.basePoint??[0,0,0],row,col)
        for(const p of corners(cb))include(b,transform(m,p))
      }
    }
    cache.set(name,b);return b
  }
  let checked=0,agreed=0,visits=0
  const extract=(i:DxfInsert,m:Matrix)=>{
    const a=i.attribs,tag=(a.TAG??'').trim(),label=tag||i.block
    if(!tag)result.stats.semTag++
    const read=(key:string)=>a[key]?.trim()?Number(a[key]):NaN
    const length=read('TKF_COMP'),width=read('TKF_LARG'),h1=read('TKF_H1'),h2=read('TKF_H2')
    if(![length,width,h1,h2].every(Number.isFinite)||length<=0||width<=0||h1<=0||h2<=0) {
      warnings.add(`${label}: dimensões/alturas inválidas; omitido.`);return
    }
    const type=(a.TKF_TIPO??'').trim().toUpperCase(),form=(a.TKF_FORMA??'').trim().toUpperCase()
    const noria=/N[ÓO]RIA/i.test(`${type} ${i.block}`)||type==='NOR'
    const elevator=!noria&&/ELEVADOR|ELEVATOR/i.test(`${type} ${i.block}`),curved=form==='CURVA'&&!elevator
    const sx=Math.hypot(m[0],m[4]),sy=Math.hypot(m[1],m[5]),sz=Math.abs(m[10])
    if(Math.min(sx,sy,sz)<=1e-12){warnings.add(`${label}: transformação degenerada; omitido.`);return}
    const note:string[]=[],attrs:Record<string,string>={...a,TKF5_TIPO:a.TKF_TIPO??''}
    if(noria)attrs.TKF5_TIPO='NOR'
    const approximate=Math.abs(m[8])+Math.abs(m[9])+Math.abs(m[2])+Math.abs(m[6])>1e-8||Math.abs(m[0]*m[1]+m[4]*m[5])>1e-8*sx*sy
    if(approximate)note.push('inclinação/extrusão ou cisalhamento: projeção X/Z aproximada')
    if(form!=='RETA'&&form!=='CURVA'&&!elevator)note.push('forma desconhecida: representada por conveyor reto')
    attrs.MODEL='TEKNIKE_DWG'
    attrs.MOUNT=/_TETO/i.test(i.block)?'TETO':'PISO'
    const motorSide=/_MDSA/i.test(i.block)?'D':/_MESA/i.test(i.block)?'E':''
    if(motorSide)attrs.LADO_MOTOR=motorSide
    if(h1!==h2){result.stats.desnivel++;attrs.DWG_DESNIVEL_MM=String(h2-h1);if(curved)note.push('curva com H1≠H2: altura média')}
    let radius=0,angle=0,localSign=1
    if(curved) {
      const inner=read('TKF_RAIO'),degrees=read('TKF_ANG'),sent=(a.TKF_SENT??'').trim().toUpperCase()
      if(!Number.isFinite(inner)||inner<=0||!Number.isFinite(degrees)||degrees<=0||degrees>360||!['D','E'].includes(sent)) {
        warnings.add(`${label}: RAIO/ANG/SENT inválidos; curva omitida.`);return
      }
      localSign=sent==='E'?1:-1
      radius=(inner+width/2)*0.001*(sx+sy)/2
      // DXF XY determinant gives orientation; app conversion flips the XY sign.
      angle=-localSign*Math.sign(m[0]*m[5]-m[1]*m[4])*degrees*Math.PI/180
      if(Math.abs(sx-sy)>1e-7*Math.max(sx,sy))note.push('escala não uniforme: raio médio aproxima elipse')
      attrs.DWG_RADIUS_SEMANTICS='inner + width/2'
    }
    const world=(p:V3)=>dxfToYUp(transform(m,p)).map(n=>n*unit) as V3
    // Physical ATTRIB millimeters -> drawing coordinates before applying m.
    const mm=0.001/unit
    const base=world([curved?0:length*mm/2,0,-h1*mm])
    const top=world([curved?0:length*mm/2,0,0])
    base[1]=Math.min(base[1],top[1])
    const ramp=!curved&&!noria&&!elevator&&h1!==h2
    const nominalHeight=(ramp?h1:(h1+h2)/2)*0.001*sz
    const height=noria?(nominalHeight>=1.8?nominalHeight:3):nominalHeight,yaw=Math.atan2(m[4],m[0])
    if(noria&&nominalHeight<1.8)note.push('nória aérea: cota do trilho adotada em 3 m')
    const params:Record<string,number>=curved?{radius,angle,width:width*0.001*sy,height}:{length:length*0.001*sx,width:width*0.001*sy,height,...(ramp?{rise:(h2-h1)*0.001*sz,ramp:1}:{})}
    // Compare projected nominal envelope to transformed block envelope, including
    // accessories: nominal must fit within 5cm, external extras <=0.6m per X/Z axis.
    // This validates pivot/axis only, NOT exact nominal width or solid fidelity.
    const actual=empty(),nominal=empty(),b=bounds(i.block)
    if(valid(b))for(const p of corners(b))include(actual,world(p))
    const nominalPoints:V3[]=[]
    if(curved) {
      const r=(read('TKF_RAIO')+width/2)*mm,ang=read('TKF_ANG')*Math.PI/180
      for(let step=0;step<=180;step++) {
        const t=ang*step/180
        for(const edge of [-1,1]) {
          const rr=r+edge*width*mm/2
          nominalPoints.push([rr*Math.sin(t),localSign*(r-rr*Math.cos(t)),0])
        }
      }
    }else for(const x of [0,length*mm])for(const y of [-width*mm/2,width*mm/2])nominalPoints.push([x,y,0])
    for(const p of nominalPoints)include(nominal,world(p))
    const agreement=valid(actual)&&[0,2].every(axis=>nominal.min[axis]>=actual.min[axis]-tolerance&&nominal.max[axis]<=actual.max[axis]+tolerance&&
      actual.max[axis]-actual.min[axis] <= nominal.max[axis]-nominal.min[axis]+0.6+tolerance)
    checked++;if(agreement)agreed++;else note.push('bbox nominal diverge do bloco: revisar pivô/eixo/acessórios')
    attrs.DWG_PIVOT_AXIS_AGREES=String(agreement)
    attrs.DWG_BLOCK=i.block
    if(note.length){attrs.DWG_LIMITATIONS=note.join('; ');warnings.add(`${label}: ${note.join('; ')}.`)}
    result.equipment.push({id:crypto.randomUUID(),type:elevator?'elevator':curved?'curve':'conveyor',
      name:a.DESC||tag||i.block,...(tag?{tag}:{}),position:base,yaw,params,source:'dwg',attributes:attrs,
      hidden:false,locked:false,connections:[]})
    result.stats.total++;result.stats[curved?'curvas':'retas']++
    result.stats.porTipo[type]=(result.stats.porTipo[type]??0)+1
  }
  const yawOf=(m:Matrix)=>Math.atan2(m[4],m[0])
  const extractEquip=(i:DxfInsert,m:Matrix)=>{
    const a=i.attribs,name=i.block.toUpperCase(),tag=(a.TAG??'').trim()
    const world=(p:V3)=>dxfToYUp(transform(m,p)).map(n=>n*unit) as V3,mm=0.001/unit
    // SORTER{ângulo}[_{ângulo}]_N{saídas}_{lados}[_W{largura}][_H{altura}] · ARBM_W{largura}_L{comp}_A{ângulo}{lado}_H{altura}
    const sorter=name.match(/SORTER_?(\d+)(?:_\d+)?_N(\d+)_([ED]+)(?:_W([\d.]+))?(?:_H(\d+))?/)
    const arbm=name.match(/ARBM_W([\d.]+)_L([\d.]+)_A(\d+)([ED])(?:_H(\d+))?/)
    const blockLength=()=>{const b=bounds(i.block);return valid(b)?(b.max[0]-b.min[0])/mm:NaN}
    let kind:string,L:number,W:number,H:number,extra:Record<string,string>={}
    if(sorter){
      const angle=+sorter[1],n=+sorter[2]
      kind=angle===90?'SORTER90':'SORTER30';W=+(sorter[4]??508);H=+(sorter[5]??900)
      // 90°: módulos de 1,727 m; 30°: 2,709 m (1 saída) ou 4,509 m (2); outros ângulos: comprimento do próprio bloco
      L=angle===90?1727*n:angle===30?(n===2?4509:2709):blockLength()
      if(!(L>0))L=2709
      extra={SAIDAS:String(n),LADOS:sorter[3],ANGULO:String(angle)}
    }
    else if(arbm){kind='ARBM';W=+arbm[1];L=+arbm[2];H=+(arbm[5]??900);extra={ANGULO:arbm[3],LADOS:arbm[4]}}
    else{warnings.add(`${tag||i.block}: equipamento Teknike não reconhecido (${a.TKF_EQUIP??i.block}); fica como pendência.`);extractMachine(i,m);return}
    const sx=Math.hypot(m[0],m[4]),sy=Math.hypot(m[1],m[5])
    if(m[0]*m[5]-m[1]*m[4]<0&&extra.LADOS)extra.LADOS=extra.LADOS.replace(/[ED]/g,c=>c==='E'?'D':'E') // bloco espelhado
    const base=world([L*mm/2,0,0]),ground=world([L*mm/2,0,-H*mm])
    base[1]=ground[1]<-0.5||ground[1]>base[1]?0:ground[1]
    result.equipment.push({id:crypto.randomUUID(),type:'conveyor',name:a.DESC||tag||kind,...(tag?{tag}:{}),position:base,yaw:yawOf(m),
      params:{length:L*0.001*sx,width:W*0.001*sy,height:H*0.001},source:'dwg',
      attributes:{...a,...extra,TKF5_TIPO:kind,MODEL:'TEKNIKE_DWG',MOUNT:H>2600?'TETO':'PISO',DWG_BLOCK:i.block},hidden:false,locked:false,connections:[]})
    result.stats.total++;result.stats.retas++;result.stats.porTipo[kind]=(result.stats.porTipo[kind]??0)+1
  }
  const extractMachine=(i:DxfInsert,m:Matrix)=>{
    const b=bounds(i.block);if(!valid(b)){warnings.add(`${i.block}: bloco de equipamento sem geometria; ignorado.`);return}
    const world=(p:V3)=>dxfToYUp(transform(m,p)).map(n=>n*unit) as V3
    const sx=Math.hypot(m[0],m[4]),sy=Math.hypot(m[1],m[5])
    const L=(b.max[0]-b.min[0])*sx*unit,W=(b.max[1]-b.min[1])*sy*unit
    if(!(L>0.05&&W>0.05)){warnings.add(`${i.block}: equipamento muito pequeno; ignorado.`);return}
    const c=world([(b.min[0]+b.max[0])/2,(b.min[1]+b.max[1])/2,0]);c[1]=0
    const desc=cleanBrand((i.attribs.DESC??'').trim()),kind=opts.blockKinds?.[i.block]??machineKind(i.layer,i.block,desc)
    const label=desc||(kind==='MESA_PAL'?'Mesa de paletização':kind==='ARQUEADORA'?'Arqueadora automática':kind==='ETIQUETADORA'?'Etiquetadora':kind==='DETECTOR'?'Detector de metais':kind==='LIGACAO'?'Esteira de ligação':kind==='TERCEIRO'?`Equipamento de terceiro (${i.block})`:kind==='FUTURO'?`Equipamento futuro (${i.layer})`:i.block)
    const height=kind==='MESA_PAL'?0.9:kind==='DETECTOR'?1.5:kind==='ETIQUETADORA'?1.6:1.8
    result.equipment.push({id:crypto.randomUUID(),type:'machine',name:cleanBrand(label),position:c,yaw:yawOf(m),
      params:{length:L,width:W,height},source:'dwg',attributes:{MACHINE:kind,DWG_BLOCK:i.block,DWG_LAYER:cleanBrand(i.layer),...(desc?{DESC:desc}:{})},
      hidden:false,locked:false,connections:[]})
    result.stats.porTipo[kind]=(result.stats.porTipo[kind]??0)+1
  }
  /**
   * Plugin Teknike Layout (AutoCAD): a descrição do bloco traz a especificação, campos separados por "|".
   *  E|TIPO|acabamento|R|largura|comprimento|motor|…|3D{h1}>{h2}|apoio…   esteira reta (origem na entrada, eixo +X)
   *  E|TIPO|acabamento|C|largura|ângulo|raio interno|E/D|motor|…           curva (E gira para +Y do bloco)
   *  MG7|SORTER90|comprimento|…|descrição (SAÍDA DIREITA/ESQUERDA)|…|altura sorter de rodas 90°
   *  MG1|CEL3D|…|CARROSSEL_3D.dwg@{x}…                                     célula carrossel + robô no tubo central
   *  M3|CELL/TDPC/TDPS/ENV/DISP|comprimento|largura|…                       máquinas
   * Alturas: as da especificação (3D{h1}>{h2}, acima do piso). A cota Z da inserção NÃO é usada: o plugin a desloca
   * com "piso@N" e ela não é a altura real (na linha da Batata espalhava a mesma linha entre 1,7 e 4,2 m).
   * Sorters e Cellumation não trazem a altura da linha: herdam a da esteira em que encostam (ajuste no fim).
   */
  const extractTkl=(i:DxfInsert,m:Matrix,spec:string)=>{
    const f=spec.replace(/^g[^A-Z]*?(?=[A-Z]+\|)/,'').split('|'),tag=(i.attribs.TAG??'').trim()
    const world=(p:V3)=>dxfToYUp(transform(m,p)).map(n=>n*unit) as V3,mm=0.001/unit
    const sx=Math.hypot(m[0],m[4]),sy=Math.hypot(m[1],m[5]),mirror=m[0]*m[5]-m[1]*m[4]<0
    const topAt=(_x:number,h:number)=>Math.max(0.05,h*0.001)
    const push=(e:Omit<Equipment,'id'|'source'|'hidden'|'locked'|'connections'>,kind:string)=>{
      result.equipment.push({id:crypto.randomUUID(),source:'dwg',hidden:false,locked:false,connections:[],...e,
        ...(tag?{tag}:{}),attributes:{...e.attributes,TKL_SPEC:spec.slice(0,240),DWG_BLOCK:i.block,...(tag?{TAG:tag}:{})}})
      result.stats.total++;result.stats.porTipo[kind]=(result.stats.porTipo[kind]??0)+1
    }
    // célula do DWG: sem a cerca quadrada automática (o desenho define o entorno; células vizinhas não se cruzam)
    // rect: contorno da célula no desenho, em mm no eixo do bloco, relativo ao centro do carrossel → cerca amarela nele
    const pushCarousel=(c:V3,rect?:{x0:number,x1:number,y0:number,y1:number})=>{
      const e={type:'carousel' as const,name:'Carrossel paletizador',position:c,yaw:yawOf(m),params:{length:9.6,width:9.6,height:3.3,positions:8},attributes:{GRIPPER:'GC-01'}}
      const fences:CellPart[]=[]
      if(rect){
        // bloco (x,y) → local do app (x, −y); cada lado é um trecho de cerca (yaw: direção do trecho, como defaultFences)
        const X0=rect.x0/1000,X1=rect.x1/1000,Z0=-rect.y1/1000,Z1=-rect.y0/1000
        const side=(id:string,x:number,z:number,yaw:number,length:number):CellPart=>({id,kind:'fence',position:[x,0,z],yaw,length,height:2.2})
        fences.push(side('fence-0',X1,(Z0+Z1)/2,-Math.PI/2,Z1-Z0),side('fence-1',(X0+X1)/2,Z1,-Math.PI,X1-X0),
          side('fence-2',X0,(Z0+Z1)/2,-3*Math.PI/2,Z1-Z0),side('fence-3',(X0+X1)/2,Z0,-2*Math.PI,X1-X0))
      }
      const parts=[...cellLayout(e as unknown as Equipment).parts.filter(p=>p.kind!=='fence'),...fences]
      // entrada/saída de paletes são as esteiras de palete do próprio DWG: as do app ficam ocultas (CELL_DWG)
      push({...e,attributes:{...e.attributes,CELL_DWG:'1'},cell:{editFences:false,parts}},'CARROSSEL')
    }
    const STYLE:Record<string,string>={ROL:'ROL',EMB:'EMB',LIS:'LIS',MRG:'ROL',MOD:'LIS'}
    if(f[0]==='E'){
      const tipo=f[1],kind=STYLE[tipo]??'LIS',curved=f[3]==='C',W=+f[4]
      const h=spec.match(/\|3D(\d+)>(\d+)/),h1=h?+h[1]:850,h2=h?+h[2]:850
      const motor=(curved?f[8]:f[6])??'',lado=motor.startsWith('D')?'D':'E'
      const attrs:Record<string,string>={TKF5_TIPO:kind,TKL_TIPO:tipo,MODEL:'TEKNIKE_DWG',MOUNT:'PISO',LADO_MOTOR:lado}
      const label=`${({ROL:'Roletada',EMB:'Emborrachada',LIS:'Lisa',MRG:'Merge angular'} as Record<string,string>)[tipo]??tipo} ${W}`
      if(curved){
        const deg=+f[5],inner=+f[6],side=f[7]==='D'?-1:1
        if(!(deg>0&&inner>=0&&W>0)){warnings.add(`${tag||i.block}: curva Teknike Layout inválida; omitida.`);return}
        const base=world([0,0,0]);base[1]=0
        const angle=-side*Math.sign(m[0]*m[5]-m[1]*m[4])*deg*Math.PI/180
        push({type:'curve',name:`${label} curva ${deg}°`,position:base,yaw:yawOf(m),
          params:{radius:(inner+W/2)*0.001*(sx+sy)/2,angle,width:W*0.001*sy,height:topAt(0,h1)},attributes:attrs},kind)
        result.stats.curvas++;return
      }
      const L=+f[5]
      if(!(L>0&&W>0)){warnings.add(`${tag||i.block}: esteira Teknike Layout inválida; omitida.`);return}
      const base=world([L*mm/2,0,0]);base[1]=0
      const t1=topAt(0,h1),t2=topAt(L,h2)
      if(Math.abs(t2-t1)>0.01){attrs.DWG_DESNIVEL_MM=String(Math.round((t2-t1)*1000));result.stats.desnivel++}
      push({type:'conveyor',name:`${label}x${L}`,position:base,yaw:yawOf(m),
        params:{length:L*0.001*sx,width:W*0.001*sy,height:t1,...(Math.abs(t2-t1)>0.01?{rise:t2-t1,ramp:1}:{})},attributes:attrs},kind)
      result.stats.retas++;return
    }
    if(f[0].startsWith('MG')&&/^SORTER/.test(f[1])){
      const L=+f[2],desc=f.find(s=>/SA[IÍ]DA/i.test(s))??'',n=Math.max(1,Math.round(L/1727)),H=+(f[f.indexOf(desc)+2]??850)||850
      let lados=/ESQUERDA/i.test(desc)?'E':'D';if(mirror)lados=lados==='E'?'D':'E'
      const ang=f[1]==='SORTER90'?90:+(desc.match(/(\d+)°/)?.[1]??45),kind=ang===90?'SORTER90':'SORTER30'
      const base=world([L*mm/2,0,0]);base[1]=0
      push({type:'conveyor',name:desc||f[1],position:base,yaw:yawOf(m),params:{length:L*0.001*sx,width:0.508*sy,height:Math.max(0.05,world([L*mm/2,0,H*mm])[1])},
        attributes:{TKF5_TIPO:kind,SAIDAS:String(n),LADOS:lados,ANGULO:String(ang),MODEL:'TEKNIKE_DWG',MOUNT:'PISO',TKL_SNAP:'1'}},kind)
      result.stats.retas++;return
    }
    if(f[0].startsWith('MG')&&f[1]==='CEL3D'){
      // carrossel e robô no mesmo ponto do eixo do bloco (CARROSSEL_3D.dwg@{x})
      const at=+(spec.match(/CARROSSEL_3D\.dwg@(-?\d+)/)?.[1]??3000),c=world([at*mm,0,0]);c[1]=0
      const b=bounds(i.block),L=+f[2]||6250,y0=+f[3]||-3250,y1=+f[4]||3250
      pushCarousel(c,{x0:(valid(b)?Math.min(b.min[0]/mm,0):0)-at,x1:L-at,y0,y1});return
    }
    if(f[0].startsWith('M')){
      const code=f[1],L=+f[2]||1000,W=+f[3]||1000,b=bounds(i.block)
      // centro pelo contorno do próprio bloco (acessórios deslocam o desenho para um lado)
      const c=valid(b)?world([(b.min[0]+b.max[0])/2,(b.min[1]+b.max[1])/2,0]):world([L*mm/2,0,0]);c[1]=0
      if(code==='CARR8'){pushCarousel(c);return}
      if(code==='ENV'){
        push({type:'robopac',name:'Envolvedora de paletes',position:c,yaw:yawOf(m),params:{length:1.9,width:1.9,height:0.66},attributes:{}},'ENV');return
      }
      if(code==='TDPC'||code==='TDPS'){
        // transportador de palete (corrente/saída): roletes largos baixos
        push({type:'conveyor',name:code==='TDPC'?'Transportador de palete (corrente)':'Transportador de palete (saída)',position:c,yaw:yawOf(m),
          params:{length:L*0.001*sx,width:Math.min(W,1300)*0.001*sy,height:0.45},attributes:{TKF5_TIPO:'TDP',TKL_TIPO:code,MODEL:'TEKNIKE_DWG',MOUNT:'PISO'}},'TDP')
        result.stats.retas++;return
      }
      if(code==='CELL'){
        // Cellumation (mesa modular que posiciona as caixas para o robô): fica na altura da linha que a alimenta
        push({type:'conveyor',name:'Cellumation',position:c,yaw:yawOf(m),params:{length:L*0.001*sx,width:W*0.001*sy,height:Math.max(0.3,world([0,0,0])[1])},
          attributes:{TKF5_TIPO:'LIS',TKL_TIPO:code,MODEL:'TEKNIKE_DWG',MOUNT:'PISO',TKL_SNAP:'1'}},'CELL')
        result.stats.retas++;return
      }
      const names:Record<string,[string,string]>={DISP:['Magazine de paletes','MAGAZINE']}
      const [label,kindM]=names[code]??[`Equipamento ${code}`,'TERCEIRO']
      push({type:'machine',name:label,position:c,yaw:yawOf(m),params:{length:L*0.001*sx,width:W*0.001*sy,height:1.5},
        attributes:{MACHINE:kindM,TKL_TIPO:code}},kindM);return
    }
    warnings.add(`${tag||i.block}: bloco Teknike Layout não reconhecido (${f[0]}|${f[1]}); fica no desenho.`)
  }
  const visit=(i:DxfInsert,parent:Matrix,path:Set<string>)=>{
    if(++visits>(opts.maxVisits??1000000))throw new Error('Limite de INSERTs excedido')
    if(path.has(i.block)||path.size>maxDepth){warnings.add(`Ciclo/maxDepth: ${i.block}`);return}
    const block=model.blocks[i.block];if(!block){warnings.add(`Bloco ausente: ${i.block}`);return}
    const next=new Set(path).add(i.block)
    for(let row=0;row<i.rows;row++)for(let col=0;col<i.columns;col++) {
      const m=multiply(parent,localMatrix(i,block.basePoint,row,col))
      const spec=model.blocks[i.block]?.description
      if(spec?.startsWith('Teknike Layout:')&&isTklInsert(i)){extractTkl(i,m,spec.slice(15).trim());continue}
      if(isTeknikeEquip(i)){extractEquip(i,m);continue}
      if(isMachineInsert(i)){extractMachine(i,m);continue}
      if(isExtractedInsert(i))extract(i,m)
      for(const child of block.inserts)visit(child,m,next)
    }
  }
  for(const insert of model.inserts)visit(insert,identity(),new Set())
  settleTkl(result.equipment)
  warnings.add(`Concordância pivô/eixo (envelope X/Z, tolerância ${tolerance} m + acessórios ≤0.6 m): ${agreed}/${checked} (${checked?(100*agreed/checked).toFixed(2):'0'}%).`)
  warnings.add('Alturas H1/H2 nominais (retas com H1≠H2 viram rampa); blocos _TETO ficam suspensos. Curvas: RAIO interno + LARG/2, SENT define giro. Validar antes de uso executivo.')
  result.warnings=[...warnings]
  return result
}
