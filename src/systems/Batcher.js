import * as THREE from 'three';
import { indexGeometry } from './IndexGeometry.js';
import { splitGeometryByRegion } from './SpatialGeometry.js';

/**
 * BATCHER — reduz a cena inteira a poucas draw calls (crítico para VR standalone).
 *
 * Após a montagem da cena, `bakeScene(scene)`:
 *
 *  1. Materiais "lisos" (MeshStandard/Basic sem textura, opacos, sem emissivo) são fundidos num
 *     ÚNICO material "uber": a cor vai para o atributo `color` e rugosidade/metalicidade para o
 *     atributo `rm` (lido no shader). Materiais com textura são agrupados por material.
 *
 *  2. Peças ESTÁTICAS → uma malha por (material, sombra, célula XZ), em coordenadas de mundo.
 *
 *  3. Peças MÓVEIS (qualquer ancestral com `userData.dynamic`) → SkinnedMesh rígido: cada grupo
 *     móvel (robô: base giratória, braços, punho...; plataforma do carrossel; portas; cogumelos de
 *     emergência...) vira um "osso". Peças móveis de um material/célula = 1 draw call, e a
 *     animação continua sendo feita simplesmente movendo os grupos originais.
 *
 *  4. Peças com `userData.indicator` (LEDs, lâmpadas da torre, botões iluminados) vão para o
 *     IndicatorBank (InstancedMesh com cor por instância, 1 draw call por forma).
 *
 * Ignorados: `userData.noBake`, objetos invisíveis, malhas já instanciadas/skinned que não sejam
 * estáticas, Lines/Sprites (UI).
 */

// ───────────────────────────── material uber ─────────────────────────────
const uberCache = new Map();

function patchRM(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 rm;\nvarying vec2 vRM;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRM = rm;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRM;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRM.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vRM.y;');
  };
  material.customProgramCacheKey = () => 'uber-rm';
  return material;
}

export function uberMaterial({ side = THREE.FrontSide, decal = false } = {}) {
  const key = `${side}|${decal}`;
  if (!uberCache.has(key)) {
    const m = patchRM(new THREE.MeshStandardMaterial({
      name: decal ? 'uberDecal' : 'uber', vertexColors: true, side,
      polygonOffset: decal, polygonOffsetFactor: decal ? -2 : 0, polygonOffsetUnits: decal ? -2 : 0,
    }));
    m.userData.uber = true;
    uberCache.set(key, m);
  }
  return uberCache.get(key);
}

function isPlain(m) {
  if (!(m.isMeshStandardMaterial || m.isMeshBasicMaterial)) return false;
  if (m.map || m.alphaMap || m.emissiveMap || m.normalMap || m.transparent || m.alphaTest > 0) return false;
  if (m.isMeshStandardMaterial && m.emissiveIntensity > 0 && (m.emissive.r + m.emissive.g + m.emissive.b) > 0) return false;
  if (m.userData.uber) return false;
  return true;
}

// ───────────────────────────── utilidades ─────────────────────────────
function visibleChain(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function noBakeChain(o) {
  for (let p = o; p; p = p.parent) if (p.userData.noBake) return true;
  return false;
}

function boneOf(o, scene) {
  for (let p = o; p && p !== scene; p = p.parent) if (p.userData.dynamic) return p;
  return null;
}

const hiddenMaterial = new THREE.MeshBasicMaterial({ visible: false });

// ───────────────────────────── bake ─────────────────────────────
/** Recover individual source pieces from the earlier static merges before assigning spatial cells. */
function sourcePieces(geometry) {
  const part=geometry.attributes.auditPart,index=geometry.index,count=index?index.count:geometry.attributes.position.count;
  if(!part) {
    const copy=geometry.clone();
    for(const name of Object.keys(copy.attributes))if(!['position','normal','uv'].includes(name))copy.deleteAttribute(name);
    return [copy];
  }
  const groups=new Map();
  for(let i=0;i<count;i+=3){
    const first=index?index.getX(i):i,id=part.getX(first);
    if(!groups.has(id))groups.set(id,[]);
    const ids=groups.get(id);for(let k=0;k<3;k++)ids.push(index?index.getX(i+k):i+k);
  }
  return [...groups.values()].map(ids=>{
    const g=new THREE.BufferGeometry();
    for(const name of ['position','normal','uv']){
      const src=geometry.attributes[name];if(!src)continue;
      const data=new Float32Array(ids.length*src.itemSize);
      for(let i=0;i<ids.length;i++)for(let k=0;k<src.itemSize;k++)data[i*src.itemSize+k]=src.getComponent(ids[i],k);
      g.setAttribute(name,new THREE.BufferAttribute(data,src.itemSize));
    }
    return g;
  });
}

/** Erro de simplificação do lite: o ancestral pode pedir mais (userData.liteError, ex.: STEP grande do Minuano). */
function liteErrorOf(o){for(let p=o;p;p=p.parent)if(p.userData.liteError)return p.userData.liteError;return .003;}

async function liteGeometry(g,stats,simplifier,textured=false,maxError=.003) {
  const size=g.boundingBox.getSize(new THREE.Vector3());
  if(size.length()/2<.015){stats.droppedPieces++;return null;}
  // peças texturizadas (placas, logos, listras) e pequenas ficam inteiras
  if(textured||g.index.count<600)return g;
  stats.simplifierInputs++;
  // worker: solda por posição, simplifica a forma (3 mm) e recria normais com vinco (Simplifier.worker.js)
  const r=await simplifier({indices:new Uint32Array(g.index.array),positions:new Float32Array(g.attributes.position.array),attributes:new Float32Array(0),locks:new Uint8Array(0),maxError});
  stats.maxError=Math.max(stats.maxError,r.error??0);
  if(r.skip)return g;
  stats.simplifiedPieces++;
  const lite=new THREE.BufferGeometry();
  lite.setAttribute('position',new THREE.BufferAttribute(r.positions,3));lite.setAttribute('normal',new THREE.BufferAttribute(r.normals,3));
  lite.setIndex(new THREE.BufferAttribute(r.indices,1));
  lite.computeBoundingBox();lite.computeBoundingSphere();return lite;
}
/** A material/shadow/bone bucket in a 10 m XZ cell, with full and lite geometry variants. */
export async function bakeScene(scene, indicatorBank, {size=10,keepCPU=false}={}) {
  const worker=new Worker(new URL('./Simplifier.worker.js',import.meta.url),{type:'module'});
  let job=0;const pending=new Map();
  worker.onmessage=({data})=>{const request=pending.get(data.id);pending.delete(data.id);if(!request)return;if(data.errorMessage)request.reject(new Error(data.errorMessage));else request.resolve(data);};
  worker.onerror=error=>{for(const request of pending.values())request.reject(new Error(error.message));pending.clear();worker.terminate();};
  const simplify=data=>new Promise((resolve,reject)=>{data.id=job++;pending.set(data.id,{resolve,reject});worker.postMessage(data,[data.indices.buffer,data.positions.buffer,data.attributes.buffer,data.locks.buffer]);});
  scene.updateMatrixWorld(true);
  const items=[];
  scene.traverse(o=>{
    if(!o.isMesh||o.isSkinnedMesh||!visibleChain(o)||noBakeChain(o)||o.material.visible===false||Array.isArray(o.material))return;
    if(o.userData.indicator){indicatorBank?.add(o);return;}
    items.push(o);
  });
  const stats={sourcePieces:0,droppedPieces:0,simplifierInputs:0,simplifiedPieces:0,maxError:0,standardTriangles:0,liteTriangles:0,releasedBytes:0};
  const buckets=new Map(),bones=new Map(),boneIndex=new Map(),out=[],matrix=new THREE.Matrix4(),point=new THREE.Vector3();
  const regionAt=p=>`${Math.floor((p.x+size/2)/size)},${Math.floor((p.z+size/2)/size)}`;
  function bucketFor(mat,cast,skinned,rg){
    const uber=isPlain(mat),material=uber?uberMaterial({side:mat.side===THREE.DoubleSide?THREE.DoubleSide:THREE.FrontSide,decal:!!mat.polygonOffset}):mat;
    const key=`${material.uuid}|${+cast}|${+skinned}|${rg}`;
    if(!buckets.has(key))buckets.set(key,{material,uber,cast,skinned,rg,parts:[]});
    return buckets.get(key);
  }
  const geometryJobs = [];
  let geometryError = null;
  let lastYield = performance.now();
  try{for(const o of items){
    const bone=boneOf(o,scene);let bi=-1,boneRegion;
    if(bone){
      boneRegion=regionAt(bone.getWorldPosition(point));
      if(!bones.has(boneRegion))bones.set(boneRegion,[]);
      if(!boneIndex.has(bone)){boneIndex.set(bone,bones.get(boneRegion).length);bones.get(boneRegion).push(bone);}
      bi=boneIndex.get(bone);
    }
    const sources=sourcePieces(o.geometry);
    const push=world=>{
      for(const source of sources){
        const transformed=source.clone().applyMatrix4(world);
        if(!transformed.attributes.normal)transformed.computeVertexNormals();
        const g=indexGeometry(transformed);transformed.dispose();
        if(!g.index)g.setIndex([...Array(g.attributes.position.count).keys()]);
        g.computeBoundingBox();g.computeBoundingSphere();
        const rg=boneRegion??regionAt(g.boundingBox.getCenter(point));
        const bucket=bucketFor(o.material,o.castShadow,bi>=0,rg),src=o.material;
        const part = {g,lite:null,color:src.color?.clone()??new THREE.Color(1,1,1),rough:src.roughness??1,metal:src.metalness??0,bi,bone};
        bucket.parts.push(part);
        geometryJobs.push(liteGeometry(g,stats,simplify,!!(src.map||src.alphaMap||src.normalMap||src.roughnessMap||src.emissiveMap),liteErrorOf(o)).then(lite => { part.lite = lite; }, error => { geometryError ??= error; }));
        stats.sourcePieces++;
      }
    };
    if(o.isInstancedMesh)for(let i=0;i<o.count;i++){o.getMatrixAt(i,matrix);push(matrix.premultiply(o.matrixWorld));}
    else push(o.matrixWorld);
    for(const g of sources)g.dispose();
    if(o.userData.dynamic||o.children.length){o.material=hiddenMaterial;o.castShadow=false;}
    else o.removeFromParent();
    if (performance.now() - lastYield > 24) { await new Promise(resolve => setTimeout(resolve, 0)); lastYield = performance.now(); }
  }
    await Promise.all(geometryJobs);
    if (geometryError) throw geometryError;
  }finally{worker.terminate();}
  const spatialBuckets = new Map();
  const append = (b, rg, part) => {
    const key = `${b.material.uuid}|${+b.cast}|${+b.skinned}|${rg}`;
    let bucket = spatialBuckets.get(key);
    if (!bucket) spatialBuckets.set(key, bucket = { ...b, rg, parts: [] });
    bucket.parts.push(part);
  };
  for (const b of buckets.values()) for (const p of b.parts) {
    const box = p.g.boundingBox;
    if (b.skinned || b.material.transparent || Math.max(box.max.x - box.min.x, box.max.z - box.min.z) <= size) {
      append(b, b.rg, p); continue;
    }
    const standard = splitGeometryByRegion(p.g, size);
    const lite = p.lite === p.g ? standard : p.lite ? splitGeometryByRegion(p.lite, size) : new Map();
    for (const rg of new Set([...standard.keys(), ...lite.keys()])) append(b, rg, { ...p, g: standard.get(rg), lite: lite.get(rg) });
    if (p.lite && p.lite !== p.g) p.lite.dispose();
    p.g.dispose();
  }
  const materialTotals = new Map();
  for (const b of spatialBuckets.values()) if (!b.skinned && !b.material.transparent) {
    const key = `${b.material.uuid}|${+b.cast}`;
    let triangles = materialTotals.get(key) ?? 0;
    for (const p of b.parts) triangles += (p.g?.index.count ?? 0) / 3;
    materialTotals.set(key, triangles);
  }
  const renderBuckets = new Map();
  for (const b of spatialBuckets.values()) {
    const materialKey = `${b.material.uuid}|${+b.cast}`;
    const rg = !b.skinned && !b.material.transparent && materialTotals.get(materialKey) <= 2048 ? 'global' : b.rg;
    const key = `${materialKey}|${+b.skinned}|${rg}`;
    let bucket = renderBuckets.get(key);
    if (!bucket) renderBuckets.set(key, bucket = { ...b, rg, parts: [] });
    for (const p of b.parts) bucket.parts.push(p);
  }
  const skeletons=new Map([...bones].map(([rg,list])=>[rg,new THREE.Skeleton(list)])),identity=new THREE.Matrix4();
  for(const b of renderBuckets.values()){
    const standard=concat(b,'g'),lite=concat(b,'lite');
    stats.standardTriangles+=standard.index.count/3;stats.liteTriangles+=lite.index.count/3;
    const mesh=b.skinned?new THREE.SkinnedMesh(standard,b.material):new THREE.Mesh(standard,b.material);
    if(b.skinned){
      mesh.bind(skeletons.get(b.rg),identity);
      const localBoxes=new Map();
      for(const p of b.parts){
        const box=p.g.boundingBox.clone().applyMatrix4(p.bone.matrixWorld.clone().invert());
        if(!localBoxes.has(p.bone))localBoxes.set(p.bone,box);else localBoxes.get(p.bone).union(box);
      }
      mesh.userData.boneBounds=[...localBoxes].map(([bone,box])=>({bone,box,world:box.clone().applyMatrix4(bone.matrixWorld),matrix:bone.matrixWorld.clone()}));
      mesh.boundingBox=new THREE.Box3();mesh.boundingSphere=new THREE.Sphere();
    }
    mesh.name=`baked:${b.material.name||'mat'}${b.skinned?':skinned':''}@${b.rg}`;
    mesh.castShadow=b.cast;mesh.receiveShadow=true;mesh.matrixAutoUpdate=false;mesh.frustumCulled=true;
    mesh.userData.baked=true;mesh.userData.noAudit=true;mesh.userData.bakeGeometries={standard,lite};
    mesh.raycast=()=>{}; // interaction uses the preserved proxies; these are render-only buffers
    if(!keepCPU)for(const geo of [standard,lite]){
      geo.userData.renderOnly=true;
      for(const attr of [...Object.values(geo.attributes),geo.index])attr.onUpload(()=>{
        if(attr.array){stats.releasedBytes+=attr.array.byteLength;attr.array=null;}
      });
    }
    for(const p of b.parts){p.g?.dispose();if(p.lite&&p.lite!==p.g)p.lite.dispose();}
    b.parts.length=0;
    scene.add(mesh);out.push(mesh);
  }
  const sourceCount=items.length,boneCount=boneIndex.size;
  buckets.clear();spatialBuckets.clear();renderBuckets.clear();materialTotals.clear();geometryJobs.length=0;
  items.length=0;boneIndex.clear();bones.clear();skeletons.clear();
  function updateBounds(){
    for(const mesh of out)if(mesh.isSkinnedMesh){
      let changed = mesh.boundingBox.isEmpty();
      for (const part of mesh.userData.boneBounds) if (!part.matrix.equals(part.bone.matrixWorld)) {
        part.matrix.copy(part.bone.matrixWorld); part.world.copy(part.box).applyMatrix4(part.matrix); changed = true;
      }
      if (!changed) continue;
      mesh.boundingBox.makeEmpty();
      for(const part of mesh.userData.boneBounds)mesh.boundingBox.union(part.world);
      mesh.boundingBox.getBoundingSphere(mesh.boundingSphere);
    }
  }
  updateBounds();indicatorBank?.build(scene);
  return {meshes:out,bones:boneCount,items:sourceCount,stats,updateBounds};
}

/** Preserve indexing and identical full-detail vertex attributes across material/profile variants. */
function concat(b,variant){
  const parts=b.parts.filter(p=>p[variant]),n=parts.reduce((s,p)=>s+p[variant].attributes.position.count,0),ni=parts.reduce((s,p)=>s+p[variant].index.count,0);
  const pos=new Float32Array(n*3),nor=new Float32Array(n*3),uv=new Float32Array(n*2),indices=n>=65535?new Uint32Array(ni):new Uint16Array(ni);
  const col=b.uber?new Float32Array(n*3):null,rm=b.uber?new Float32Array(n*2):null,si=b.skinned?new Uint16Array(n*4):null,sw=b.skinned?new Float32Array(n*4):null;
  let vertex=0,index=0;
  for(const p of parts){
    const g=p[variant],count=g.attributes.position.count;
    pos.set(g.attributes.position.array,vertex*3);nor.set(g.attributes.normal.array,vertex*3);
    if(g.attributes.uv)uv.set(g.attributes.uv.array,vertex*2);
    for(let i=0;i<g.index.count;i++)indices[index++]=vertex+g.index.getX(i);
    for(let i=0;i<count;i++){
      const k=vertex+i;
      if(col){col.set([p.color.r,p.color.g,p.color.b],k*3);rm.set([p.rough,p.metal],k*2);}
      if(si){si[k*4]=p.bi;sw[k*4]=1;}
    }
    vertex+=count;
  }
  const geo=new THREE.BufferGeometry();
  for(const [name,array,size] of [['position',pos,3],['normal',nor,3],['uv',uv,2],['color',col,3],['rm',rm,2],['skinIndex',si,4],['skinWeight',sw,4]])if(array)geo.setAttribute(name,new THREE.BufferAttribute(array,size));
  geo.setIndex(new THREE.BufferAttribute(indices,1));geo.computeBoundingBox();geo.computeBoundingSphere();return geo;
}

// ───────────────────────────── indicadores ─────────────────────────────
/**
 * LEDs, lâmpadas e botões iluminados: as malhas originais ficam invisíveis (servem só de
 * referência de transformação e de estado do material); um InstancedMesh por forma desenha
 * todas com cor por instância (material sem iluminação).
 */
export class IndicatorBank {
  constructor() {
    this.items = [];
    this.groups = new Map();
    this.material = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this._c = new THREE.Color();
  }

  add(mesh) {
    this.items.push(mesh);
  }

  build(scene) {
    for (const m of this.items) {
      const k = m.geometry.uuid;
      if (!this.groups.has(k)) this.groups.set(k, { geometry: m.geometry, list: [] });
      this.groups.get(k).list.push(m);
      m.visible = false; // continua recebendo matrixWorld; o desenho é feito pelo banco
    }
    for (const g of this.groups.values()) {
      g.inst = new THREE.InstancedMesh(g.geometry, this.material, g.list.length);
      g.inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(g.list.length * 3), 3);
      g.inst.frustumCulled = false;
      g.inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      g.inst.name = 'indicators';
      g.inst.userData.baked = true;
      scene.add(g.inst);
    }
    this.update();
  }

  update() {
    const c = this._c;
    for (const g of this.groups.values()) {
      g.list.forEach((m, i) => {
        g.inst.setMatrixAt(i, m.matrixWorld);
        const mat = m.material;
        if (mat.emissive && mat.emissiveIntensity > 0.01) c.copy(mat.emissive);
        else c.copy(mat.color).multiplyScalar(0.22); // apagado: bem escuro (contraste com o aceso)
        g.inst.setColorAt(i, c);
      });
      g.inst.instanceMatrix.needsUpdate = true;
      g.inst.instanceColor.needsUpdate = true;
    }
  }
}

// ───────────────────────────── perfis de material ─────────────────────────────
/**
 * Perfil 'standard' (PBR, desktop) ↔ 'lite' (Lambert, VR): troca os materiais de todas as malhas
 * por "gêmeos" Lambert — iluminação por pixel bem mais barata (sem GGX e sem mapa de ambiente).
 */
export class MaterialProfiles {
  constructor() {
    this.twins = new Map(); // standard → lambert
    this.back = new Map();  // lambert → standard
    this.current = 'standard';
  }

  lambertOf(m) {
    if (this.twins.has(m)) return this.twins.get(m);
    const l = new THREE.MeshLambertMaterial({
      name: `${m.name}:lite`, color: m.color.clone(), map: m.map, alphaMap: m.alphaMap, vertexColors: m.vertexColors,
      transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, alphaToCoverage: m.alphaToCoverage,
      side: m.side, depthWrite: m.depthWrite, polygonOffset: m.polygonOffset,
      polygonOffsetFactor: m.polygonOffsetFactor, polygonOffsetUnits: m.polygonOffsetUnits,
      emissive: m.emissive.clone(), emissiveIntensity: m.emissiveIntensity, emissiveMap: m.emissiveMap,
    });
    // metais escovados sem reflexo de ambiente ficariam escuros demais — leve compensação
    if (m.metalness > 0.5 && !m.vertexColors && !m.userData.profileExact) l.color.multiplyScalar(1.15);
    this.twins.set(m, l);
    this.back.set(l, m);
    return l;
  }

  apply(scene, profile) {
    scene.traverse((o) => {
      // indicadores não são desenhados (o IndicatorBank lê o estado do material original)
      if (!o.isMesh || Array.isArray(o.material) || o.userData.indicator) return;
      if(o.userData.bakeGeometries)o.geometry=o.userData.bakeGeometries[profile];
      const m = o.material;
      if (profile === 'lite' && m.isMeshStandardMaterial) o.material = this.lambertOf(m);
      else if (profile === 'standard' && this.back.has(m)) o.material = this.back.get(m);
    });
    this.current = profile;
  }
}
