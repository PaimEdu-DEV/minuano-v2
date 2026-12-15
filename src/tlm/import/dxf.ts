import { conic, cross, identity, multiply, normal, normalize, number, ocs, point, repeatedPoints,
  spline, transform, value, type Matrix, type Pair, type V3 } from './dxfGeometry'
import { DxfLimitError, DxfNumbers, dxfByteRecords } from './dxfStream'
import type { ReferenceBudget } from './dxfBudget'

export interface DxfColor { aci: number; trueColor?: number }
export interface DxfStyleSpan { start: number; count: number; layer: string; color: DxfColor }
export interface DxfLayer { color: DxfColor; off: boolean }
export interface ColoredGeometry { positions: Float32Array; color: V3; layer: string }
export interface ReferenceInstance extends ColoredGeometry { matrices: Float32Array; extracted?: boolean }
export interface DxfSummary {
  bytes: number; entitiesRead: number; entitiesKept: number; triangles: number; lineSegments: number
  instances: number; elapsedMs: number; simplified: boolean; tolerance: number
  unitScale?: number; units?: string; sourceTypes?: Record<string,number>
  equipment?: number; motors?: number; sensors?: number
  is3D?: boolean
}

/** Conventional dark-background ACI palette (sRGB bytes, NOT linear RGB).
 * 0 is a dummy (BYBLOCK resolved separately); 7 is white. 10..249: 24 hues
 * at 15° intervals, five value levels 255/165/127/76/38, each with full and
 * half saturation, channels truncated to bytes. 250..255 are fixed grays.
 * ACI is a display palette, not a CTB plot style or material definition.
 */
export const ACI_RGB: readonly number[] = (() => {
  const table=[0,0xff0000,0xffff00,0x00ff00,0x00ffff,0x0000ff,0xff00ff,0xffffff,0x808080,0xc0c0c0]
  for(let hue=0;hue<24;hue++) {
    const h=hue/4,sector=Math.floor(h),f=h-sector
    const rgb=[[1,f,0],[1-f,1,0],[0,1,f],[0,1-f,1],[f,0,1],[1,0,1-f]][sector]
    for(const level of [255,165,127,76,38]) for(const saturation of [1,0.5]) {
      const [r,g,b]=rgb.map(v=>Math.floor(level*(1-saturation+saturation*v)))
      table.push((r<<16)|(g<<8)|b)
    }
  }
  for(const gray of [51,80,105,130,190,255]) table.push((gray<<16)|(gray<<8)|gray)
  return table
})()
const rgbFloats=(color:number):V3=>[((color>>>16)&255)/255,((color>>>8)&255)/255,(color&255)/255]
const readColor=(pairs:Pair[],fallback=256):DxfColor=>{
  const aci=number(pairs,62,fallback),raw=value(pairs,420)
  if(!Number.isInteger(aci)||Math.abs(aci)>256) throw new Error('ACI inválido')
  if(raw==='') return {aci}
  const trueColor=Number(raw)
  if(!Number.isInteger(trueColor)||trueColor<0||trueColor>0xffffff) throw new Error('True color inválido')
  return {aci,trueColor}
}

export interface DxfInsert {
  block: string; layer: string; position: V3; scale: V3; rotation: number
  attribs: Record<string,string>; extrusion: V3
  columns: number; rows: number; columnSpacing: number; rowSpacing: number
  color?: DxfColor
}
export interface DxfBlock {
  meshes: { positions: Float32Array }; lines: Float32Array
  basePoint: V3; inserts: DxfInsert[]
  /** Descrição do bloco (grupo 4): o plugin Teknike Layout grava ali a especificação do equipamento. */
  description?: string
  /** Float offsets into the existing shared buffers, not duplicated positions. */
  meshStyles?: DxfStyleSpan[]; lineStyles?: DxfStyleSpan[]
  bounds?: { min: V3; max: V3 }; referenceHidden?: boolean
  referenceEntities?: number
}
export interface DxfModel {
  blocks: Record<string,DxfBlock>; inserts: DxfInsert[]
  /** Loose ENTITIES geometry, not a synthetic block or an extra copy. */
  entities: DxfBlock
  units: { insunits: number | null; name: string; unitScale: number }
  stats: { entities: Record<string,number>; triangles: number; lineSegments: number; inserts: number; skipped: Record<string,number>; offLayers?:string[] }
  warnings: string[]
  layers?: Record<string,DxfLayer>
  offLayers?: string[]
}
export interface FlattenedDxf {
  /** Grouped globally by effective layer + color; sRGB 0..1, no vertex RGB buffer. */
  meshes: ColoredGeometry[]; lines: ColoredGeometry[]
  instances?: ReferenceInstance[]
  summary?: DxfSummary
  bounds?: { min: V3; max: V3 }
  inserts: { block: string; layer: string; position: V3; attribs: Record<string,string> }[]
  warnings: string[]
  stats: { triangleColors: Record<string,number>; trianglesBySource: {byLayer:number;byBlock:number;explicit:number}; offLayers:string[] }
}

/** Axis conversion only: DXF Z-up -> app Y-up, (x,z,-y), right handed.
 * parseDxf keeps native, unscaled DXF coordinates; flatten applies this once,
 * after the complete DXF INSERT transform chain, then applies unitScale.
 */
export const dxfToYUp = ([x,y,z]: V3): V3 => [x,z,-y]

// Scan lines without splitting/retaining a second 21MB array of strings.
export interface DxfReadProgress { processed: number; total: number; lines: number }
function* records(text: string, progress?: (value: DxfReadProgress) => void): Generator<Pair[]> {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('DXF binário não suportado')
  let offset = text.charCodeAt(0) === 0xfeff ? 1 : 0, pairs: Pair[] = []
  let lines = 0, last = 0
  progress?.({ processed: 0, total: text.length, lines: 0 })
  const line = () => {
    const end = text.indexOf('\n', offset)
    const result = text.slice(offset, end < 0 ? text.length : end).replace(/\r$/, '')
    offset = end < 0 ? text.length : end+1
    lines++
    return result
  }
  while (offset < text.length) {
    const raw = line().trim()
    if (!raw && offset === text.length) break
    const code = Number(raw)
    if (!raw || !Number.isInteger(code) || code < 0 || code > 1071 || offset >= text.length) throw new Error('Pares DXF inválidos')
    const v = line().trim()
    if (progress && offset - last >= 262144) {
      last = offset; progress({ processed: offset, total: text.length, lines })
    }
    if (code === 0 && pairs.length) { yield pairs; pairs = [] }
    pairs.push([code,v])
  }
  if (pairs.length) yield pairs
  progress?.({ processed: text.length, total: text.length, lines })
}

/** Pure ASCII DXF preview parser. No layer is filtered (including layer 0 and
 * paper-space entries). Text/attributes are metadata only, not glyph geometry.
 * Coordinates stay in DXF drawing units even if HEADER says millimeters;
 * unitScale defaults to 1, never inferred from INSUNITS.
 */
export interface DxfParseOptions { unitScale?: number; onProgress?: (value: DxfReadProgress) => void; maxGeometryBytes?: number; reference?: ReferenceBudget }
export function parseDxf(text: string, opts: DxfParseOptions = {}): DxfModel {
  const parser = dxfParser(opts); parser.next()
  for (const record of records(text, opts.onProgress)) parser.next(record)
  return parser.next(null).value as DxfModel
}
export async function parseDxfBytes(chunks: AsyncIterable<Uint8Array>, total: number, opts: DxfParseOptions = {}): Promise<DxfModel> {
  const parser = dxfParser(opts); parser.next()
  for await (const record of dxfByteRecords(chunks, total, opts.onProgress, !!opts.reference)) parser.next(record)
  return parser.next(null).value as DxfModel
}
function* dxfParser(opts: DxfParseOptions): Generator<void, DxfModel, Pair[] | null> {
  const unitScale = opts.unitScale ?? 1
  if (!Number.isFinite(unitScale) || unitScale <= 0) throw new Error('unitScale deve ser positivo e finito')
  const empty = (): DxfBlock => ({ meshes:{positions:new Float32Array()},lines:new Float32Array(),basePoint:[0,0,0],inserts:[],meshStyles:[],lineStyles:[] })
  const model: DxfModel = { blocks:Object.create(null),inserts:[],entities:empty(),
    units:{insunits:null,name:'não declarada',unitScale},
    stats:{entities:Object.create(null),triangles:0,lineSegments:0,inserts:0,skipped:Object.create(null)},warnings:[],layers:Object.create(null),offLayers:[] }
  let section = '', block: DxfBlock | undefined, pending: DxfInsert | undefined
  let allocated = 0
  const reserve = (bytes: number) => {
    allocated += bytes
    if (allocated > (opts.maxGeometryBytes ?? 256 * 1024 * 1024)) throw new DxfLimitError('Geometria DXF excede o limite de memória')
  }
  const numbers = () => new DxfNumbers(reserve)
  let triangles = numbers(), lines = numbers(), rootTriangles = numbers(), rootLines = numbers()
  let sawEntities = false
  const skip = (reason: string) => { model.stats.skipped[reason] = (model.stats.skipped[reason] ?? 0)+1 }
  const finish = () => {
    if (!block) return
    if (!opts.reference) { block.meshes.positions = triangles.finish(); block.lines = lines.finish() }
    triangles=numbers();lines=numbers();block=undefined
  }
  for (let pairs = yield; pairs; pairs = yield) {
    const kind = value(pairs,0)
    if (kind === 'SECTION') {
      section=value(pairs,2)
      if (section==='ENTITIES') sawEntities=true
      if (section==='HEADER') {
        opts.reference?.header(pairs)
        const i=pairs.findIndex(p=>p[0]===9 && p[1]==='$INSUNITS')
        if (i>=0 && pairs[i+1]?.[0]===70) model.units.insunits=Number(pairs[i+1][1])
      }
      continue
    }
    if (kind==='ENDSEC') { finish(); section='';pending=undefined;continue }
    if(section==='TABLES' && kind==='LAYER') {
      const color=readColor(pairs,7)
      model.layers![value(pairs,2)]={color,off:color.aci<0}
      continue
    }
    if (section!=='BLOCKS' && section!=='ENTITIES') continue
    if (kind==='BLOCK') {
      finish(); block=empty();block.basePoint=point(pairs)
      const name=value(pairs,2),description=value(pairs,4)
      if (description) block.description=description
      if (opts.reference) block.referenceHidden = !!(number(pairs,70)&4) || name.includes('|')
      if (Object.hasOwn(model.blocks,name)) throw new Error(`BLOCK duplicado: ${name}`)
      model.blocks[name]=block;pending=undefined;continue
    }
    if (kind==='ENDBLK') { finish();pending=undefined;continue }
    const target=section==='ENTITIES' ? model.entities : block
    if (!target) continue
    model.stats.entities[kind]=(model.stats.entities[kind]??0)+1
    if (kind==='ATTRIB') {
      if (pending) pending.attribs[value(pairs,2)]=value(pairs,1)
      continue
    }
    if (kind==='SEQEND') {pending=undefined;continue}
    pending=undefined
    if (kind==='INSERT') {
      const insert: DxfInsert = {block:value(pairs,2),layer:value(pairs,8,'0'),position:point(pairs),
        scale:[number(pairs,41,1),number(pairs,42,1),number(pairs,43,1)],rotation:number(pairs,50),
        extrusion:normal(pairs),attribs:Object.create(null),columns:number(pairs,70,1),rows:number(pairs,71,1),
        columnSpacing:number(pairs,44),rowSpacing:number(pairs,45),color:readColor(pairs)}
      if (![insert.columns,insert.rows].every(n=>Number.isInteger(n)&&n>=1) || (!opts.reference && insert.columns*insert.rows>100000)) throw new Error('MINSERT excessivo/inválido')
      if(insert.color!.aci<0) model.offLayers!.push(insert.layer)
      target.inserts.push(insert);pending=insert;model.stats.inserts++;continue
    }
    if (opts.reference) {
      allocated = 0
      opts.reference.entitiesRead++
      if (opts.reference.ignore(kind, value(pairs,8,'0'), target)) continue
    }
    const tri=opts.reference?numbers():section==='ENTITIES'?rootTriangles:triangles
    const line=opts.reference?numbers():section==='ENTITIES'?rootLines:lines
    const triStart=tri.length,lineStart=line.length
    const segment=(a:V3,b:V3) => { if(a.some((n,i)=>n!==b[i])) {line.push(...a,...b);model.stats.lineSegments++} }
    const poly=(points:V3[],matrix?:Matrix, spans=false) => {
      if (opts.reference && !spans) points = opts.reference.simplify(points)
      for(let i=1;i<points.length;i++) {
        if(spans && i%13===0) continue
        const a=points[i-1],b=points[i]
        segment(matrix?transform(matrix,a):a,matrix?transform(matrix,b):b)
      }
    }
    const triangle=(a:V3,b:V3,c:V3) => {
      const ab=b.map((n,i)=>n-a[i]) as V3, ac=c.map((n,i)=>n-a[i]) as V3
      if(Math.hypot(...cross(ab,ac))>1e-16) {tri.push(...a,...b,...c);model.stats.triangles++}
    }
    try {
      const color=readColor(pairs),layer=value(pairs,8,'0')
      if(color.aci<0) model.offLayers!.push(layer)
      if(kind==='LINE') segment(point(pairs),point(pairs,11))
      else if(kind==='3DFACE'||kind==='SOLID') {
        const m=kind==='SOLID'?ocs(normal(pairs)):identity()
        const p=[10,11,12,13].map(code=>transform(m,point(pairs,code)))
        if(!pairs.some(p=>p[0]===13)) p[3]=p[2]
        if(kind==='SOLID') {triangle(p[0],p[1],p[3]);triangle(p[0],p[3],p[2])}
        else {triangle(p[0],p[1],p[2]);triangle(p[0],p[2],p[3])}
      } else if(kind==='LWPOLYLINE') {
        const vertices:{p:V3;bulge:number}[]=[]
        const elevation=number(pairs,38),matrix=ocs(normal(pairs))
        for(const [code,v] of pairs) {
          if(code===10) vertices.push({p:[Number(v),0,elevation],bulge:0})
          else if(vertices.length && code===20) vertices.at(-1)!.p[1]=Number(v)
          else if(vertices.length && code===42) vertices.at(-1)!.bulge=Number(v)
        }
        if(vertices.some(v=>![...v.p,v.bulge].every(Number.isFinite))) throw new Error('LWPOLYLINE inválido')
        const count=vertices.length-((number(pairs,70)&1)?0:1)
        for(let i=0;i<count;i++) {
          const a=vertices[i],b=vertices[(i+1)%vertices.length],dx=b.p[0]-a.p[0],dy=b.p[1]-a.p[1]
          if(!a.bulge || (!dx&&!dy)) {poly([a.p,b.p],matrix);continue}
          const angle=4*Math.atan(a.bulge),factor=(1-a.bulge*a.bulge)/(4*a.bulge)
          const center:V3=[(a.p[0]+b.p[0])/2-dy*factor,(a.p[1]+b.p[1])/2+dx*factor,elevation]
          const radius=Math.hypot(dx,dy)*(1+a.bulge*a.bulge)/(4*Math.abs(a.bulge))
          const points=conic(center,[radius,0,0],[0,radius,0],Math.atan2(a.p[1]-center[1],a.p[0]-center[0]),angle)
          points[0]=a.p;points[points.length-1]=b.p;poly(points,matrix)
        }
      } else if(kind==='ARC'||kind==='CIRCLE') {
        const r=number(pairs,40)
        if(r<=0) throw new Error('Raio inválido')
        const start=number(pairs,50)*Math.PI/180
        let angle=kind==='CIRCLE'?Math.PI*2:(number(pairs,51)*Math.PI/180-start)%(Math.PI*2)
        if(angle<=0) angle+=Math.PI*2
        poly(conic(point(pairs),[r,0,0],[0,r,0],start,angle),ocs(normal(pairs)))
      } else if(kind==='ELLIPSE') {
        const a=point(pairs,11), ratio=number(pairs,40), n=normalize(normal(pairs)), major=Math.hypot(...a)
        if(major<=0||ratio<=0) throw new Error('ELLIPSE inválida')
        const b=normalize(cross(n,a)).map(v=>v*major*ratio) as V3
        const start=number(pairs,41),end=number(pairs,42,Math.PI*2)
        let angle=(end-start)%(Math.PI*2);if(angle<=0)angle+=Math.PI*2
        poly(conic(point(pairs),a,b,start,angle))
      } else if(kind==='SPLINE') poly(spline(pairs),undefined,true)
      else skip(`${kind}: sem geometria suportada`)
      if (opts.reference) opts.reference.add(target, tri.finish(), line.finish(), layer, color, kind)
      else {
        if(tri.length>triStart) target.meshStyles!.push({start:triStart,count:tri.length-triStart,layer,color})
        if(line.length>lineStart) target.lineStyles!.push({start:lineStart,count:line.length-lineStart,layer,color})
      }
    } catch(error) {
      if (!opts.reference && (error instanceof DxfLimitError || error instanceof RangeError)) throw error
      skip(`${kind}: ${(error as Error).message}`)
    }
  }
  finish()
  if(!sawEntities) throw new Error('DXF sem seção ENTITIES')
  model.entities.meshes.positions=rootTriangles.finish();model.entities.lines=rootLines.finish()
  opts.reference?.finish()
  model.inserts=model.entities.inserts // alias, not an extra copy
  const unitNames:Record<number,string>={0:'sem unidade',1:'polegadas',2:'pés',4:'milímetros',5:'centímetros',6:'metros',7:'quilômetros'}
  model.units.name=model.units.insunits===null?'não declarada':unitNames[model.units.insunits]??`INSUNITS ${model.units.insunits}`
  model.warnings=Object.entries(model.stats.skipped).map(([reason,count])=>`${reason}: ${count}`)
  model.offLayers=[...new Set([...model.offLayers!,...Object.entries(model.layers!).filter(([,layer])=>layer.off).map(([name])=>name)])]
  model.stats.offLayers=model.offLayers
  for(const layer of model.offLayers) model.warnings.push(`Layer desligada (mantida): ${layer}`)
  model.warnings.push('Curvas discretizadas: passo angular ≤5°; SPLINE/NURBS: 12 segmentos por intervalo de nós. Sem tolerância física garantida.',
    'Espessura/largura de traços, fontes, hachuras e sólidos ACIS não representados; todos os layers mantidos.')
  return model
}

/** World preview. Jobs reference shared source spans, then each layer/color group
 * allocates its final world buffer exactly once (no temporary transformed copies).
 * maxDepth=32 by default; cycles/missing blocks are reported and never recurse forever.
 */
export function flatten(model: DxfModel, opts: {maxDepth?:number;skipInsert?:(ins:DxfInsert,depth:number)=>boolean;maxGeometryBytes?:number} = {}): FlattenedDxf {
  const maxDepth=opts.maxDepth??32
  if(!Number.isInteger(maxDepth)||maxDepth<0||maxDepth>256) throw new Error('maxDepth deve estar entre 0 e 256')
  const out:FlattenedDxf={meshes:[],lines:[],inserts:[],warnings:[],stats:{triangleColors:Object.create(null),
    trianglesBySource:{byLayer:0,byBlock:0,explicit:0},offLayers:model.offLayers??[]}}, warnings=new Set<string>()
  for(const layer of model.offLayers??[]) warnings.add(`Layer desligada (mantida): ${layer}`)
  const scale=model.units.unitScale
  let visits=0
  let geometryBytes=0, jobs=0
  const layers=new Map(Object.entries(model.layers??{}).map(([name,layer])=>[name.toUpperCase(),layer]))
  const effectiveColor=(color:DxfColor|undefined,layer:string,parentColor:number):number=>{
    if(color?.trueColor!==undefined) return color.trueColor
    const aci=Math.abs(color?.aci??256)
    if(aci===0) return parentColor
    if(aci!==256) return ACI_RGB[aci]??0xffffff
    const spec=layers.get(layer.toUpperCase())?.color
    return spec?.trueColor??ACI_RGB[Math.abs(spec?.aci??7)]??0xffffff
  }
  type Job={src:Float32Array;start:number;count:number;m:Matrix}
  type Bucket={layer:string;color:number;count:number;jobs:Job[]}
  const meshBuckets=new Map<string,Bucket>(),lineBuckets=new Map<string,Bucket>()
  const queue=(src:Float32Array,styles:DxfStyleSpan[]|undefined,m:Matrix,layer:string,parentColor:number,triangles:boolean)=>{
    const buckets=triangles?meshBuckets:lineBuckets
    for(const span of styles??[{start:0,count:src.length,layer:'0',color:{aci:256}}]) {
      if(!span.count) continue
      geometryBytes += span.count * 4
      if (geometryBytes > (opts.maxGeometryBytes ?? 256 * 1024 * 1024) || ++jobs > 1000000) throw new DxfLimitError('Expansão da geometria DXF excede o limite de memória')
      const effectiveLayer=span.layer==='0'?layer:span.layer
      const color=effectiveColor(span.color,effectiveLayer,parentColor),key=JSON.stringify([effectiveLayer,color])
      let bucket=buckets.get(key)
      if(!bucket) {bucket={layer:effectiveLayer,color,count:0,jobs:[]};buckets.set(key,bucket)}
      bucket.count+=span.count;bucket.jobs.push({src,start:span.start,count:span.count,m})
      if(triangles) {
        const count=span.count/9,hex=color.toString(16).padStart(6,'0')
        out.stats.triangleColors[hex]=(out.stats.triangleColors[hex]??0)+count
        const source=span.color.trueColor!==undefined?'explicit':Math.abs(span.color.aci)===256?'byLayer':span.color.aci===0?'byBlock':'explicit'
        out.stats.trianglesBySource[source]+=count
      }
    }
  }
  const fill=(positions:Float32Array,offset:number,job:Job,triangles:boolean) => {
    const {src,start,count,m}=job
    for(let i=start;i<start+count;i+=3) {
      const target=offset+i-start
      const x=src[i],y=src[i+1],z=src[i+2]
      positions[target]=(m[0]*x+m[1]*y+m[2]*z+m[3])*scale
      positions[target+1]=(m[8]*x+m[9]*y+m[10]*z+m[11])*scale
      positions[target+2]=-(m[4]*x+m[5]*y+m[6]*z+m[7])*scale
    }
    // Mirrored INSERTs reverse orientation; preserve front-face winding.
    const determinant=m[0]*(m[5]*m[10]-m[6]*m[9])-m[1]*(m[4]*m[10]-m[6]*m[8])+m[2]*(m[4]*m[9]-m[5]*m[8])
    if(triangles && determinant<0) for(let i=offset;i<offset+count;i+=9) for(let j=0;j<3;j++) {
      const saved=positions[i+3+j];positions[i+3+j]=positions[i+6+j];positions[i+6+j]=saved
    }
  }
  const emit=(block:DxfBlock,m:Matrix,layer:string,color:number) => {
    if(block.meshes.positions.length) queue(block.meshes.positions,block.meshStyles,m,layer,color,true)
    if(block.lines.length) queue(block.lines,block.lineStyles,m,layer,color,false)
  }
  const path=new Set<string>()
  const visit=(insert:DxfInsert,parent:Matrix,depth:number,inheritedLayer:string,parentColor:number) => {
    // Root depth is zero. A skipped INSERT contributes neither geometry nor a
    // marker, and no descendant is visited (also applies to all MINSERT copies).
    if(opts.skipInsert?.(insert,depth)) return
    const layer=insert.layer==='0'?inheritedLayer:insert.layer
    const color=effectiveColor(insert.color,layer,parentColor)
    const block=model.blocks[insert.block],theta=insert.rotation*Math.PI/180,c=Math.cos(theta),s=Math.sin(theta)
    const [sx,sy,sz]=insert.scale
    const axes=ocs(insert.extrusion)
    const linear=multiply(axes,[c*sx,-s*sy,0,0,s*sx,c*sy,0,0,0,0,sz,0])
    for(let row=0;row<insert.rows;row++)for(let col=0;col<insert.columns;col++) {
      if(++visits>1000000) throw new Error('Expansão DXF excede 1 milhão de INSERTs')
      const dx=col*insert.columnSpacing,dy=row*insert.rowSpacing
      const origin=transform(axes,[insert.position[0]+c*dx-s*dy,insert.position[1]+s*dx+c*dy,insert.position[2]])
      const m=linear.slice(),base=block?transform(linear,block.basePoint):[0,0,0]
      m[3]=origin[0]-base[0];m[7]=origin[1]-base[1];m[11]=origin[2]-base[2]
      const world=multiply(parent,m)
      const location=dxfToYUp(transform(parent,origin)).map(v=>v*scale) as V3
      out.inserts.push({block:insert.block,layer,position:location,attribs:insert.attribs})
      if(!block) {warnings.add(`BLOCK ausente: ${insert.block}`);continue}
      if(path.has(insert.block)) {warnings.add(`Ciclo BLOCK: ${insert.block}`);continue}
      if(depth>maxDepth) {warnings.add(`maxDepth atingido: ${insert.block}`);continue}
      emit(block,world,layer,color)
      path.add(insert.block)
      for(const child of block.inserts) visit(child,world,depth+1,layer,color)
      path.delete(insert.block)
    }
  }
  emit(model.entities,identity(),'0',0xffffff)
  for(const insert of model.inserts) visit(insert,identity(),0,insert.layer,0xffffff)
  const finishBuckets=(buckets:Map<string,Bucket>,triangles:boolean):ColoredGeometry[]=>{
    return [...buckets.values()].map(bucket=>{
      const positions=new Float32Array(bucket.count)
      let offset=0
      for(const job of bucket.jobs) {fill(positions,offset,job,triangles);offset+=job.count}
      return {positions,layer:bucket.layer,color:rgbFloats(bucket.color)}
    })
  }
  out.meshes=finishBuckets(meshBuckets,true);out.lines=finishBuckets(lineBuckets,false)
  out.warnings=[...warnings]
  return out
}
