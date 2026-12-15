import type { Equipment, Vec3 } from '../shared/model'
import type { FlattenedDxf } from './dxf'

export interface AssociationTransform { scale: number; yaw: number; reflect: boolean; tx: number; tz: number }
export interface AssociationOptions {
  allowReflection?: boolean // default true, reflection of source Z before rotation
  maxIterations?: number // default 10, 1..100
  madMultiplier?: number // default 3.5
}
export interface AssociationResult {
  matches: { equipmentId: string; tag: string; dwgIndex: number; dwgPos: Vec3 }[]
  unmatchedIhm: string[] // Equipment IDs, including untagged equipment
  unmatchedDwg: string[] // normalized M*/S* names, one per unmatched INSERT (duplicates retained)
  duplicateTags: { tag: string; where: 'ihm' | 'dwg'; count: number }[]
  transform: AssociationTransform | null
  /** All finite tag matches, INCLUDING geometric outliers; planar distances in meters. */
  residual: { rms: number; max: number; n: number }
  quality: 'bom' | 'duvidoso' | 'ruim'
  notes: string[]
}

/** IHM -> DWG: reflect source Z if requested, then positive Three.js Y yaw,
 * uniform scale in X/Z, then translation. Y is preserved: no height calibration
 * is inferred. Equipment dimensions/orientations are not changed by this helper.
 */
export function applyTransform(t: AssociationTransform, [x,y,z]: Vec3): Vec3 {
  const rz = t.reflect ? -z : z, c = Math.cos(t.yaw), s = Math.sin(t.yaw)
  return [t.scale*(c*x+s*rz)+t.tx,y,t.scale*(-s*x+c*rz)+t.tz]
}

type Pair = { source: Vec3; target: Vec3; tag: string }
const normalizeTag = (value: string | undefined) => (value ?? '').trim().toUpperCase()
const valid = (p: Vec3) => p.every(Number.isFinite)
const median = (values: number[]) => {
  const sorted = values.slice().sort((a,b)=>a-b), mid = Math.floor(sorted.length/2)
  return sorted.length%2 ? sorted[mid] : sorted[mid-1]/2+sorted[mid]/2
}
const distance = (a: Vec3,b: Vec3) => Math.hypot(a[0]-b[0],a[2]-b[2])

/** Closed-form 2D Procrustes for each determinant sign (no SVD/dependency).
 * Centering removes translation; maximizing a*cos(theta)+b*sin(theta) gives
 * theta=atan2(b,a), scale=hypot(a,b)/source variance. yaw=-theta for Y-up.
 */
function fit(pairs: Pair[], indices: number[], reflect: boolean): AssociationTransform | null {
  if(indices.length<3) return null
  let sx=0,sz=0,tx=0,tz=0
  for(const i of indices) {const p=pairs[i];sx+=p.source[0]/indices.length;sz+=p.source[2]/indices.length;tx+=p.target[0]/indices.length;tz+=p.target[2]/indices.length}
  let a=0,b=0,variance=0
  for(const i of indices) {
    const p=pairs[i],x=p.source[0]-sx,z=(p.source[2]-sz)*(reflect?-1:1),u=p.target[0]-tx,v=p.target[2]-tz
    a+=x*u+z*v;b+=x*v-z*u;variance+=x*x+z*z
  }
  if(variance<=1e-20 || Math.hypot(a,b)<=1e-20) return null
  const scale=Math.hypot(a,b)/variance,yaw=-Math.atan2(b,a),c=Math.cos(yaw),s=Math.sin(yaw),rz=reflect?-sz:sz
  const t={scale,yaw,reflect,tx:tx-scale*(c*sx+s*rz),tz:tz-scale*(-s*sx+c*rz)}
  return Object.values(t).every(v=>typeof v==='boolean'||Number.isFinite(v)) ? t : null
}

function robustFit(pairs: Pair[], reflect: boolean, iterations: number, multiplier: number) {
  let indices=pairs.map((_,i)=>i),t=fit(pairs,indices,reflect)
  for(let step=0;t && step<iterations;step++) {
    const errors=indices.map(i=>distance(applyTransform(t!,pairs[i].source),pairs[i].target))
    const center=median(errors),mad=median(errors.map(e=>Math.abs(e-center)))
    const threshold=center+Math.max(1e-9,multiplier*1.4826*mad)
    const next=indices.filter((_,i)=>errors[i]<=threshold)
    if(next.length<3 || next.length===indices.length) break
    const candidate=fit(pairs,next,reflect)
    if(!candidate) break
    indices=next;t=candidate
  }
  if(!t) return null
  const errors=pairs.map(p=>distance(applyTransform(t,p.source),p.target))
  // Median over ALL tag pairs selects a reflection without rewarding excessive trimming.
  return {t,indices,errors,score:median(errors)}
}

/** Strict normalized tag matching: a duplicate on EITHER side excludes that tag
 * entirely. Repeated SVG pieces are deliberately not merged or arbitrarily paired.
 * Geometry is advisory: tag matches remain matches even if rejected by robust fit.
 * Quality uses ALL-pair RMS/max divided by the target X/Z bbox diagonal:
 * bom: >=5 inliers, >=80% retained, RMS<=2%, max<=5%;
 * duvidoso: >=50% retained, RMS<=5%, max<=15%; otherwise ruim.
 * With <3 valid pairs or degenerate points, transform=null, quality=ruim;
 * residual.n=0 means residual distances are unavailable (rms=max=0).
 */
export function associateIhmDwg(ihm: Equipment[],dwg: FlattenedDxf['inserts'],opts: AssociationOptions = {}): AssociationResult {
  const iterations=opts.maxIterations??10,multiplier=opts.madMultiplier??3.5
  if(!Number.isInteger(iterations)||iterations<1||iterations>100||!Number.isFinite(multiplier)||multiplier<=0) throw new Error('Opções de associação inválidas')
  const result: AssociationResult={matches:[],unmatchedIhm:[],unmatchedDwg:[],duplicateTags:[],transform:null,
    residual:{rms:0,max:0,n:0},quality:'ruim',notes:[]}
  const ihmTags=new Map<string,number[]>(),dwgTags=new Map<string,number[]>()
  const add=(map:Map<string,number[]>,tag:string,index:number)=>{if(tag) {const list=map.get(tag)??[];list.push(index);map.set(tag,list)}}
  ihm.forEach((e,i)=>add(ihmTags,normalizeTag(e.tag),i))
  dwg.forEach((e,i)=>add(dwgTags,normalizeTag(e.attribs.NOME),i))
  for(const [where,map] of [['ihm',ihmTags],['dwg',dwgTags]] as const) {
    for(const [tag,entries] of map) if(entries.length>1) result.duplicateTags.push({tag,where,count:entries.length})
  }
  const matchedIhm=new Set<number>(),matchedDwg=new Set<number>(),pairs:Pair[]=[]
  for(const [tag,source] of ihmTags) {
    const targets=dwgTags.get(tag)
    if(source.length!==1||targets?.length!==1) continue
    const i=source[0],j=targets[0],e=ihm[i],d=dwg[j]
    result.matches.push({equipmentId:e.id,tag,dwgIndex:j,dwgPos:[...d.position]})
    matchedIhm.add(i);matchedDwg.add(j)
    if(valid(e.position)&&valid(d.position)) pairs.push({source:e.position,target:d.position,tag})
    else result.notes.push(`${tag}: coordenadas não finitas; excluído do ajuste geométrico.`)
  }
  ihm.forEach((e,i)=>{if(!matchedIhm.has(i)) result.unmatchedIhm.push(e.id)})
  dwg.forEach((e,i)=>{const tag=normalizeTag(e.attribs.NOME);if(/^[MS]/.test(tag)&&!matchedDwg.has(i)) result.unmatchedDwg.push(tag)})
  if(result.duplicateTags.length) result.notes.push('Tags repetidas excluídas do casamento; trechos da IHM e INSERTs repetidos não foram fundidos.')
  result.notes.push('Ajuste somente X/Z; Y preservado. Centros/inícios de equipamentos e origens de INSERT podem representar referências diferentes.')
  if(pairs.length<3) {result.notes.push(`Somente ${pairs.length} pares geométricos válidos; mínimo de 3 para ajustar.`);return result}
  const candidates=[robustFit(pairs,false,iterations,multiplier),...(opts.allowReflection===false?[]:[robustFit(pairs,true,iterations,multiplier)])]
    .filter((c):c is NonNullable<typeof c>=>c!==null).sort((a,b)=>a.score-b.score)
  const best=candidates[0]
  if(!best) {result.notes.push('Pontos degenerados: não há similaridade com escala positiva identificável.');return result}
  result.transform=best.t
  result.residual={rms:Math.hypot(...best.errors)/Math.sqrt(pairs.length),max:Math.max(...best.errors),n:pairs.length}
  const xs=pairs.map(p=>p.target[0]),zs=pairs.map(p=>p.target[2])
  const diagonal=Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...zs)-Math.min(...zs))
  const relativeRms=diagonal?result.residual.rms/diagonal:Infinity,relativeMax=diagonal?result.residual.max/diagonal:Infinity
  const retained=best.indices.length/pairs.length
  if(best.indices.length>=5&&retained>=0.8&&relativeRms<=0.02&&relativeMax<=0.05) result.quality='bom'
  else if(retained>=0.5&&relativeRms<=0.05&&relativeMax<=0.15) result.quality='duvidoso'
  const kept=new Set(best.indices),rejected=pairs.filter((_,i)=>!kept.has(i)).map(p=>p.tag)
  result.notes.push(`Ajuste com ${best.indices.length}/${pairs.length} pares; resíduos reportados incluem TODOS os pares. RMS/bbox=${(relativeRms*100).toFixed(2)}%; max/bbox=${(relativeMax*100).toFixed(2)}%.`)
  if(rejected.length) result.notes.push(`Outliers geométricos excluídos do ajuste: ${rejected.join(', ')}. Casamentos por tag preservados.`)
  if(best.indices.length<5) result.notes.push('Poucos pares para avaliar a semelhança do conjunto com confiança.')
  if(candidates.length===2&&Math.abs(candidates[0].score-candidates[1].score)<=Math.max(1e-9,diagonal*1e-8)) {
    result.notes.push('Reflexão ambígua (pontos possivelmente colineares); orientação precisa de revisão.')
    if(result.quality==='bom') result.quality='duvidoso'
  }
  if(result.quality!=='bom') result.notes.push('O esquema IHM pode não ser semelhante à planta; não aplicar o alinhamento automaticamente.')
  return result
}
