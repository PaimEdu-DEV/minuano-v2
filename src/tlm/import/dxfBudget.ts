import { ACI_RGB, type DxfBlock, type DxfColor, type DxfModel, type FlattenedDxf, type ColoredGeometry, type ReferenceInstance } from './dxf'
import { identity, multiply, ocs, transform, point, type Matrix, type Pair, type V3 } from './dxfGeometry'
import { isExtractedInsert } from './dwgEquipment'

type Box = { min: V3; max: V3 }
const empty = (): Box => ({ min: [Infinity,Infinity,Infinity], max: [-Infinity,-Infinity,-Infinity] })
const include = (b: Box, p: V3) => { for(let i=0;i<3;i++){b.min[i]=Math.min(b.min[i],p[i]);b.max[i]=Math.max(b.max[i],p[i])} }
const valid = (b: Box) => b.min.every(Number.isFinite) && b.max.every(Number.isFinite)
const extent = (b: Box) => valid(b) ? Math.hypot(...b.max.map((n,i)=>n-b.min[i])) : 0
const hash = (n: number) => { n=Math.imul(n^(n>>>16),0x45d9f3b); return (n^(n>>>16))>>>0 }
const annotation = (name: string) => /(?:^|[ _|\-])(ANOT|ANNOT|COTA|COTAS|DIM|DIMENSION|TEXTO|TEXT|HATCH|HACHURA|XREF)(?:$|[ _|\-])/i.test(name)
type Candidate = { block: DxfBlock; triangles: Float32Array; lines: Float32Array; layer: string; color: DxfColor; box: Box; id: number; size: number }

/** Bounded visual reservoir. Metadata/INSERT/ATTRIB and exact local bounds never
 * enter the reservoir. Grid coarsening + deterministic hashing spread retained
 * geometry over the complete stream rather than keeping only the file prefix.
 */
export class ReferenceBudget {
  entitiesRead = 0
  has3DSurfaces = false
  tolerance = 0.001
  private minimum = 0.001
  private significant = 0.025
  private cell = 0.001
  private mask = 0
  private index = 0
  private floats = 0
  private entries = new Map<string,Candidate>()
  private blocks = new WeakMap<DxfBlock,number>()
  private nextBlock = 0
  constructor(readonly maxFloats = 1800000, readonly maxEntities = 32000) {}
  get retained() { return this.entries.size }
  header(pairs: Pair[]) {
    const min=pairs.findIndex(p=>p[0]===9&&p[1]==='$EXTMIN'),max=pairs.findIndex(p=>p[0]===9&&p[1]==='$EXTMAX')
    if(min>=0&&max>=0){const a=point(pairs.slice(min+1)),b=point(pairs.slice(max+1)),d=Math.hypot(...b.map((n,i)=>n-a[i]));if(Number.isFinite(d)&&d>0&&d<1e12){this.tolerance=this.cell=Math.max(1e-6,Math.min(5,d/50000));this.minimum=Math.max(1e-6,Math.min(20,d/10000));this.significant=this.minimum*25}}
  }
  ignore(kind: string, layer: string, block: DxfBlock) {
    return block.referenceHidden || annotation(layer) || !['LINE','3DFACE','SOLID','LWPOLYLINE','ARC','CIRCLE','ELLIPSE','SPLINE'].includes(kind)
  }
  simplify(points: V3[]): V3[] {
    if(points.length<3)return points
    // Radial clustering then Douglas-Peucker; endpoints always survive.
    const tol=this.tolerance,filtered=[points[0]]
    for(let i=1;i<points.length-1;i++)if(Math.hypot(...points[i].map((n,j)=>n-filtered.at(-1)![j]))>=tol)filtered.push(points[i])
    filtered.push(points.at(-1)!)
    const keep=new Uint8Array(filtered.length),stack=[[0,filtered.length-1]];keep[0]=keep[keep.length-1]=1
    while(stack.length){const [a,b]=stack.pop()!,p=filtered[a],v=filtered[b].map((n,j)=>n-p[j]),den=v.reduce((s,n)=>s+n*n,0);let best=tol*tol,index=-1
      for(let i=a+1;i<b;i++){const w=filtered[i].map((n,j)=>n-p[j]),t=den?Math.max(0,Math.min(1,w.reduce((s,n,j)=>s+n*v[j],0)/den)):0,d=w.reduce((s,n,j)=>s+(n-t*v[j])**2,0);if(d>best){best=d;index=i}}
      if(index>=0){keep[index]=1;stack.push([a,index],[index,b])}
    }
    return filtered.filter((_,i)=>keep[i])
  }
  private key(c: Candidate) {
    if(!this.blocks.has(c.block))this.blocks.set(c.block,++this.nextBlock)
    return `${this.blocks.get(c.block)}:${c.layer}:${c.color.trueColor??c.color.aci}:${c.box.min.map((n,i)=>Math.floor((n+c.box.max[i])/2/this.cell)).join(',')}`
  }
  private insert(c: Candidate) {
    const key=this.key(c),old=this.entries.get(key)
    if(old&&old.size>=c.size)return
    if(old)this.floats-=old.triangles.length+old.lines.length
    this.entries.set(key,c);this.floats+=c.triangles.length+c.lines.length
  }
  add(block: DxfBlock, triangles: Float32Array, lines: Float32Array, layer: string, color: DxfColor, kind = '3DFACE') {
    if(!triangles.length&&!lines.length)return
    const box=empty()
    for(const data of [triangles,lines])for(let i=0;i<data.length;i+=3)include(box,[data[i],data[i+1],data[i+2]])
    block.bounds??=empty();include(block.bounds,box.min);include(block.bounds,box.max)
    // SOLID is a 2D filled DXF entity, not ACIS 3DSOLID. A drawing with planar
    // fills or a few horizontal 3DFACEs is still a plan, not a 3D factory model.
    if(kind==='3DFACE'&&box.max[2]-box.min[2]>Math.max(0.0001,extent(box)*0.00001))this.has3DSurfaces=true
    const id=++this.index
    // A CAD plan may contain millions of construction strokes but only a few
    // actual surfaces. Protect those faces before thinning decorative linework.
    const size=extent(box)*(triangles.length?10000:1)
    if(size<this.minimum||(size<this.significant&&(hash(id)&this.mask)))return
    // A single oversized surface/polyline is also sampled, never rejected.
    const sample=(src:Float32Array,step:number)=>{
      const count=Math.floor(src.length/step),stride=Math.max(1,Math.ceil(src.length/(this.maxFloats/2))),out=new Float32Array(Math.ceil(count/stride)*step)
      for(let i=0,j=0;i<count;i+=stride,j+=step)out.set(src.subarray(i*step,i*step+step),j)
      return out
    }
    const candidate={block,triangles:sample(triangles,9),lines:sample(lines,6),layer,color,box,id,size}
    this.insert(candidate)
    while(this.floats>this.maxFloats||this.entries.size>this.maxEntities){
      this.cell*=2;this.significant*=1.5;this.mask=(this.mask<<1)|1
      const old=[...this.entries.values()];this.entries.clear();this.floats=0
      for(const c of old)if(c.size>=this.significant||!(hash(c.id)&this.mask))this.insert(c)
      if(!this.entries.size)this.insert(candidate)
    }
  }
  finish() {
    const groups=new Map<DxfBlock,Map<string,Candidate[]>>()
    for(const c of this.entries.values()){
      let b=groups.get(c.block);if(!b){b=new Map();groups.set(c.block,b)}
      const key=JSON.stringify([c.layer,c.color]),group=b.get(key)??[];group.push(c);b.set(key,group)
    }
    for(const [block,styles]of groups){
      const all=[...styles.values()].flat(),tri=new Float32Array(all.reduce((n,c)=>n+c.triangles.length,0)),line=new Float32Array(all.reduce((n,c)=>n+c.lines.length,0))
      let t=0,l=0;block.meshStyles=[];block.lineStyles=[]
      for(const cs of styles.values()){
        const ts=t,ls=l
        for(const c of cs){tri.set(c.triangles,t);line.set(c.lines,l);t+=c.triangles.length;l+=c.lines.length}
        const c=cs[0];if(t>ts)block.meshStyles.push({start:ts,count:t-ts,layer:c.layer,color:c.color});if(l>ls)block.lineStyles.push({start:ls,count:l-ls,layer:c.layer,color:c.color})
      }
      block.meshes.positions=tri;block.lines=line
      block.referenceEntities=all.length
    }
    this.kept=this.entries.size;this.entries.clear();this.floats=0
  }
  kept = 0
}

export interface ReferenceOptions { maxTriangles?: number; maxSegments?: number; maxInstances?: number }
type Draw = { block: DxfBlock; matrix: Matrix; layer: string; color: number; extracted: boolean; id: number }

/** Complete traversal for metadata, bounded visual instances; geometry is shared
 * by repeated blocks. Only low-frequency groups are merged by layer/color.
 */
export function budgetReference(model: DxfModel, budget: ReferenceBudget, bytes: number, opts: ReferenceOptions = {}): FlattenedDxf {
  const maxTriangles=opts.maxTriangles??300000,maxSegments=opts.maxSegments??120000,maxInstances=opts.maxInstances??20000
  const out:FlattenedDxf={meshes:[],lines:[],instances:[],inserts:[],warnings:[],bounds:empty(),stats:{triangleColors:{},trianglesBySource:{byLayer:0,byBlock:0,explicit:0},offLayers:model.offLayers??[]}}
  const draws:Draw[]=[],scale=model.units.unitScale,layers=model.layers??{},path=new Set<string>()
  let index=0,mask=0,triangleCost=0,lineCost=0
  const color=(spec:DxfColor|undefined,layer:string,parent:number):number=>{
    if(spec?.trueColor!==undefined)return spec.trueColor
    const aci=Math.abs(spec?.aci??256);if(!aci)return parent;if(aci!==256)return ACI_RGB[aci]??0xffffff
    const c=layers[layer]?.color;return c?.trueColor??ACI_RGB[Math.abs(c?.aci??7)]??0xffffff
  }
  const world=(m:Matrix,p:V3):V3=>{const v=transform(m,p);return[v[0]*scale,v[2]*scale,-v[1]*scale]}
  const add=(block:DxfBlock,matrix:Matrix,layer:string,effective:number,extracted:boolean,hidden:boolean)=>{
    if(hidden||block.referenceHidden||annotation(layer))return
    if(block.bounds&&valid(block.bounds))for(let i=0;i<8;i++)include(out.bounds!,world(matrix,[0,1,2].map(j=>i&(1<<j)?block.bounds!.max[j]:block.bounds!.min[j])as V3))
    const id=++index;if(!block.meshes.positions.length&&!block.lines.length||hash(id)&mask)return
    const current={block,matrix,layer,color:effective,extracted,id}
    draws.push(current);triangleCost+=block.meshes.positions.length/9;lineCost+=block.lines.length/6
    while(triangleCost>maxTriangles||draws.length>maxInstances){
      mask=(mask<<1)|1;triangleCost=lineCost=0
      let j=0;for(const d of draws)if(!(hash(d.id)&mask)){draws[j++]=d;triangleCost+=d.block.meshes.positions.length/9;lineCost+=d.block.lines.length/6}draws.length=j
      if(!draws.length&&block.meshes.positions.length/9<=maxTriangles){draws.push(current);triangleCost=block.meshes.positions.length/9;lineCost=block.lines.length/6}
    }
  }
  const visit=(ins:import('./dxf').DxfInsert,parent:Matrix,parentLayer:string,parentColor:number,extracted:boolean,hidden:boolean)=>{
    if(path.has(ins.block))return
    const block=model.blocks[ins.block],layer=ins.layer==='0'?parentLayer:ins.layer,c=color(ins.color,layer,parentColor),a=ins.rotation*Math.PI/180,co=Math.cos(a),si=Math.sin(a),[sx,sy,sz]=ins.scale,axes=ocs(ins.extrusion)
    const linear=multiply(axes,[co*sx,-si*sy,0,0,si*sx,co*sy,0,0,0,0,sz,0]),base=block?transform(linear,block.basePoint):[0,0,0]
    for(let row=0;row<ins.rows;row++)for(let col=0;col<ins.columns;col++){
      const origin=transform(axes,[ins.position[0]+co*col*ins.columnSpacing-si*row*ins.rowSpacing,ins.position[1]+si*col*ins.columnSpacing+co*row*ins.rowSpacing,ins.position[2]])
      const local=linear.slice();local[3]=origin[0]-base[0];local[7]=origin[1]-base[1];local[11]=origin[2]-base[2]
      const m=multiply(parent,local),ex=extracted||isExtractedInsert(ins),off=hidden||!!block?.referenceHidden||annotation(layer)
      if(Object.keys(ins.attribs).length||/MOTOR|SENSOR|TKF5/i.test(ins.block+' '+layer))out.inserts.push({block:ins.block,layer,position:world(parent,origin),attribs:ins.attribs})
      if(!block)continue
      add(block,m,layer,c,ex,off);path.add(ins.block)
      for(const child of block.inserts)visit(child,m,layer,c,ex,off)
      path.delete(ins.block)
    }
  }
  add(model.entities,identity(),'0',0xffffff,false,false)
  for(const ins of model.inserts)visit(ins,identity(),ins.layer,0xffffff,false,false)
  const rgb=(c:number):V3=>[((c>>>16)&255)/255,((c>>>8)&255)/255,(c&255)/255]
  type Group={src:Float32Array;draws:Draw[];layer:string;color:number;extracted:boolean}
  const grouped=new Map<string,Group>(),ids=new WeakMap<DxfBlock,number>();let next=0
  for(const d of draws){
    if(!ids.has(d.block))ids.set(d.block,++next)
    for(const s of d.block.meshStyles??[]){
      const layer=s.layer==='0'?d.layer:s.layer,c=color(s.color,layer,d.color),key=`${ids.get(d.block)}:${s.start}:${layer}:${c}:${d.extracted}`
      let group=grouped.get(key);if(!group){group={src:d.block.meshes.positions.subarray(s.start,s.start+s.count),draws:[],layer,color:c,extracted:d.extracted};grouped.set(key,group)}group.draws.push(d)
    }
  }
  const merge=new Map<string,{positions:number[];layer:string;color:number;extracted:boolean}>()
  // Source vertices are still native DXF XYZ, so only the WORLD rows change.
  const insertMatrix=(m:Matrix):number[]=>[m[0]*scale,m[8]*scale,-m[4]*scale,0,m[1]*scale,m[9]*scale,-m[5]*scale,0,m[2]*scale,m[10]*scale,-m[6]*scale,0,m[3]*scale,m[11]*scale,-m[7]*scale,1]
  let instanceGroups=0,instances=0,triangles=0
  for(const g of [...grouped.values()].sort((a,b)=>b.draws.length-a.draws.length)){
    triangles+=g.src.length/9*g.draws.length
    if(g.draws.length>=3&&instanceGroups++<96){
      const matrices=new Float32Array(g.draws.length*16);g.draws.forEach((d,i)=>matrices.set(insertMatrix(d.matrix),i*16))
      out.instances!.push({positions:g.src,matrices,layer:g.layer,color:rgb(g.color),extracted:g.extracted});instances+=g.draws.length
    }else{
      const key=`${g.layer}:${g.color}:${g.extracted}`,bucket=merge.get(key)??{positions:[],layer:g.layer,color:g.color,extracted:g.extracted}
      for(const d of g.draws)for(let i=0;i<g.src.length;i+=3)bucket.positions.push(...world(d.matrix,[g.src[i],g.src[i+1],g.src[i+2]]))
      merge.set(key,bucket)
    }
  }
  for(const g of merge.values())out.meshes.push({positions:new Float32Array(g.positions),color:rgb(g.color),layer:g.layer,...{extracted:g.extracted}})
  const lineGroups=new Map<string,{positions:number[];layer:string;color:number;extracted:boolean}>(),stride=Math.max(1,Math.ceil(lineCost/maxSegments))
  let segments=0,sequence=0
  for(const d of draws)for(const s of d.block.lineStyles??[]){
    const layer=s.layer==='0'?d.layer:s.layer,c=color(s.color,layer,d.color),key=`${layer}:${c}:${d.extracted}`,bucket=lineGroups.get(key)??{positions:[],layer,color:c,extracted:d.extracted}
    const start=s.start+(sequence++%stride)*6
    for(let i=start;i<s.start+s.count&&segments<maxSegments;i+=6*stride){bucket.positions.push(...world(d.matrix,[d.block.lines[i],d.block.lines[i+1],d.block.lines[i+2]]),...world(d.matrix,[d.block.lines[i+3],d.block.lines[i+4],d.block.lines[i+5]]));segments++}
    lineGroups.set(key,bucket)
  }
  for(const g of lineGroups.values())if(g.positions.length)out.lines.push({positions:new Float32Array(g.positions),color:rgb(g.color),layer:g.layer,...{extracted:g.extracted}})
  // CAD extents frequently include stray elevations/borders many kilometres
  // from a 2D plan. Fit the retained visual geometry using robust coordinates;
  // metadata and retained geometry are not dropped by this framing decision.
  const samples:[number[],number[],number[]]=[[],[],[]]
  const points=out.meshes.reduce((n,g)=>n+g.positions.length/3,0)+out.lines.reduce((n,g)=>n+g.positions.length/3,0)+(out.instances??[]).reduce((n,g)=>n+g.positions.length/3*g.matrices.length/16,0)
  const step=Math.max(1,Math.ceil(points/8192));let sampled=0
  const record=(x:number,y:number,z:number)=>{if(sampled++%step===0){samples[0].push(x);samples[1].push(y);samples[2].push(z)}}
  for(const g of [...out.meshes,...out.lines])for(let i=0;i<g.positions.length;i+=3)record(g.positions[i],g.positions[i+1],g.positions[i+2])
  for(const g of out.instances??[])for(let m=0;m<g.matrices.length;m+=16)for(let i=0;i<g.positions.length;i+=3){const p=g.positions,a=g.matrices,x=p[i],y=p[i+1],z=p[i+2];record(a[m]*x+a[m+4]*y+a[m+8]*z+a[m+12],a[m+1]*x+a[m+5]*y+a[m+9]*z+a[m+13],a[m+2]*x+a[m+6]*y+a[m+10]*z+a[m+14])}
  if(samples[0].length){
    const framed=empty()
    for(let axis=0;axis<3;axis++){const values=samples[axis].sort((a,b)=>a-b),trim=values.length>1000?Math.floor(values.length*0.005):0,min=values[trim],max=values[values.length-1-trim],margin=Math.max(1e-6,(max-min)*0.04);framed.min[axis]=min-margin;framed.max[axis]=max+margin}
    const plan=Math.hypot(framed.max[0]-framed.min[0],framed.max[2]-framed.min[2])
    if(plan>0&&framed.max[1]-framed.min[1]>plan*2){
      const floor=samples[1][Math.floor(samples[1].length/2)]
      framed.min[1]=Math.max(framed.min[1],floor-plan*0.1);framed.max[1]=Math.min(framed.max[1],floor+plan*0.1)
    }
    out.bounds=framed
  }
  const kept=[...new Set(draws.map(d=>d.block))].reduce((n,b)=>n+(b.referenceEntities??0),0),read=budget.entitiesRead
  out.summary={bytes,entitiesRead:read,entitiesKept:kept,triangles,lineSegments:segments,instances,elapsedMs:0,simplified:kept<read||mask>0||stride>1,tolerance:budget.tolerance*scale,
    unitScale:scale,units:model.units.name,sourceTypes:model.stats.entities,
    is3D:budget.has3DSurfaces||['3DSOLID','BODY','MESH','SURFACE','EXTRUDEDSURFACE','LOFTEDSURFACE','REVOLVEDSURFACE','SWEPTSURFACE','NURBSSURFACE'].some(kind=>(model.stats.entities[kind]??0)>0)}
  if(out.summary.simplified)out.warnings.push(`Referência simplificada (${read?(100*kept/read).toFixed(1):'100'}% das entidades gráficas); equipamentos e atributos completos.`)
  return out
}

export function withoutExtracted(flat: FlattenedDxf): FlattenedDxf {
  const keep=(g:ColoredGeometry & {extracted?:boolean})=>!g.extracted
  const result={...flat,meshes:flat.meshes.filter(keep),lines:flat.lines.filter(keep),instances:flat.instances?.filter(keep)}
  if(flat.summary)result.summary={...flat.summary,triangles:result.meshes.reduce((n,g)=>n+g.positions.length/9,0)+(result.instances??[]).reduce((n,g)=>n+g.positions.length/9*g.matrices.length/16,0)}
  return result
}
