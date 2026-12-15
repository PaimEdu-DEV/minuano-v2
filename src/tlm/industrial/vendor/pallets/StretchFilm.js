import * as THREE from 'three';

/** Usage: const wrap=new FilmWrap({hx,hz,y0,y1}); pallet.add(wrap.root); call update(angle,carriageY), then finish(). */
const BAND=0.5, SIDES=48, MAX_TURNS=6, MAX_ANGLE=2*Math.PI*MAX_TURNS;
let sharedFilmMaterial=null;
export const filmWraps = new WeakMap();

function filmTexture(){
  if (typeof document === 'undefined') return null;
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=256;
  const c=canvas.getContext('2d');
  const base=c.createLinearGradient(0,0,0,256);base.addColorStop(0,'#dceefa');base.addColorStop(.48,'#f4faff');base.addColorStop(1,'#d5e9f6');
  c.fillStyle=base;c.fillRect(0,0,512,256);
  // Fine stretch lines run horizontally across the film, with a brighter rolled edge.
  for(let y=0;y<256;y+=4){const a=.025+((y*17)%11)/420;c.strokeStyle=`rgba(255,255,255,${a})`;c.lineWidth=(y%16===0)?1.2:.55;c.beginPath();c.moveTo(0,y+.5);c.lineTo(512,y+.5);c.stroke();}
  // Long subtle creases and narrow vertical folds, like film gathered at load corners.
  for(let x=18;x<512;x+=53){c.fillStyle='rgba(83,133,164,0.035)';c.fillRect(x,0,2,256);c.fillStyle='rgba(255,255,255,0.11)';c.fillRect(x+2,0,1,256);}
  for(let i=0;i<90;i++){const x=(i*193+37)%512,y=(i*71+19)%256;c.fillStyle=`rgba(255,255,255,${.025+(i%5)*.009})`;c.fillRect(x,y,14+(i%23),1);}
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.anisotropy=4;return texture;
}

/** Shared translucent blue LLDPE with a procedural stretched-film grain. */
export function filmMaterial(){
  if(!sharedFilmMaterial)sharedFilmMaterial=new THREE.MeshPhysicalMaterial({
    // Layout Manager: no editor o físico (clearcoat+iridescência, faces de trás sem luz) saía preto, como película.
    // Filme stretch real: plástico leitoso, claro, translúcido, com brilho suave — legível de qualquer ângulo.
    name:'StretchFilmLLDPE',map:filmTexture(),color:0xf2f8fc,roughness:.28,metalness:0,
    clearcoat:.35,clearcoatRoughness:.2,envMapIntensity:1,specularIntensity:.6,
    emissive:0x9fb4c2,emissiveIntensity:.35,
    transparent:true,opacity:.42,depthWrite:false,side:THREE.DoubleSide,
  });
  return sharedFilmMaterial;
}

function roundedContour(hx,hz,r){
  const dense=[],cornerSteps=12;
  const add=(x,z)=>dense.push({x,z});
  const line=(a,b,n)=>{for(let i=0;i<n;i++){const t=i/n;add(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t);}};
  const arc=(cx,cz,start)=>{for(let i=0;i<cornerSteps;i++){const a=start+i/ cornerSteps*Math.PI/2;add(cx+r*Math.cos(a),cz+r*Math.sin(a));}};
  line({x:-hx+r,z:-hz},{x:hx-r,z:-hz},Math.max(2,Math.round(SIDES*(hx-r)/(2*(hx+hz-2*r)))));
  arc(hx-r,-hz+r,-Math.PI/2);
  line({x:hx,z:-hz+r},{x:hx,z:hz-r},Math.max(2,Math.round(SIDES*(hz-r)/(2*(hx+hz-2*r)))));
  arc(hx-r,hz-r,0);
  line({x:hx-r,z:hz},{x:-hx+r,z:hz},Math.max(2,Math.round(SIDES*(hx-r)/(2*(hx+hz-2*r)))));
  arc(-hx+r,hz-r,Math.PI/2);
  line({x:-hx,z:hz-r},{x:-hx,z:-hz+r},Math.max(2,Math.round(SIDES*(hz-r)/(2*(hx+hz-2*r)))));
  arc(-hx+r,-hz+r,Math.PI);
  const lengths=[0];for(let i=0;i<dense.length;i++){const a=dense[i],b=dense[(i+1)%dense.length];lengths.push(lengths.at(-1)+Math.hypot(b.x-a.x,b.z-a.z));}
  return {points:dense,lengths,perimeter:lengths.at(-1)};
}

function emptyGeometry(){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([],3));g.setAttribute('uv',new THREE.Float32BufferAttribute([],2));return g;}

export class FilmWrap{
  constructor({hx,hz,y0,y1}){
    if(!(hx>0&&hz>0&&Number.isFinite(y0)&&Number.isFinite(y1)&&y1>y0))throw new Error('FilmWrap requires hx, hz > 0 and y1 > y0');
    this.hx=hx;this.hz=hz;this.y0=y0;this.y1=y1;this.contour=roundedContour(hx,hz,Math.min(.03,hx*.45,hz*.45));
    this.root=new THREE.Group();this.root.name='StretchFilmWrap';
    filmWraps.set(this.root,this);this.mirrorPath=[];
    this.mesh=new THREE.Mesh(emptyGeometry(),filmMaterial());this.mesh.name='DepositedStretchFilm';this.mesh.renderOrder=2;this.mesh.frustumCulled=false;this.root.add(this.mesh);
    this._web=new THREE.Mesh(emptyGeometry(),filmMaterial());this._web.name='StretchFilmWeb';this._web.renderOrder=3;this._web.visible=false;this._web.frustumCulled=false;this.root.add(this._web);
    this.positions=[];this.uvs=[];this.indices=[];this.lastAngle=null;this.lastY=null;this.finished=false;
  }
  get web(){return this._web;}
  reset(){
    if(this.finished)return;
    this.positions.length=0;this.uvs.length=0;this.indices.length=0;this.lastAngle=null;this.lastY=null;this._syncedAt=undefined;
    this.mirrorPath.length=0;
    this.mesh.geometry.dispose();this.mesh.geometry=emptyGeometry();this._web.visible=false;this._web.geometry.dispose();this._web.geometry=emptyGeometry();
  }
  _deposit(startAngle,endAngle,startY,endY){
    const {points,lengths,perimeter}=this.contour;
    const pointAt=d=>{d=((d%perimeter)+perimeter)%perimeter;let k=0;while(k<points.length-1&&lengths[k+1]<d)k++;const a=points[k],b=points[(k+1)%points.length],span=lengths[k+1]-lengths[k],t=span?(d-lengths[k])/span:0;return {x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t,d};};
    const count=Math.max(1,Math.ceil((endAngle-startAngle)/(2*Math.PI/SIDES)));
    for(let n=0;n<count;n++){
      const a=startAngle+(endAngle-startAngle)*n/count,b=startAngle+(endAngle-startAngle)*(n+1)/count;
      const turn=Math.floor((a+b)/(4*Math.PI)),offset=turn*.00035;
      const midY=startY+(endY-startY)*(n+.5)/count,lo=Math.max(this.y0,midY-BAND/2),hi=Math.min(this.y1,midY+BAND/2);
      if(hi-lo<.001)continue;
      const d0=(a/(2*Math.PI))*perimeter,d1=(b/(2*Math.PI))*perimeter;
      let cursor=d0;
      while(cursor<d1-1e-8){
        const cycle=Math.floor(cursor/perimeter),local=cursor-cycle*perimeter;
        let nextVertex=perimeter;for(const d of lengths)if(d>local+1e-7){nextVertex=d;break;}
        const stop=Math.min(d1,cursor+(nextVertex-local||perimeter-local));
        const p0=pointAt(cursor),p1=pointAt(stop),dx=p1.x-p0.x,dz=p1.z-p0.z,len=Math.hypot(dx,dz)||1,nx=dz/len,nz=-dx/len,base=this.positions.length/3;
        this.positions.push(p0.x+nx*offset,lo,p0.z+nz*offset,p1.x+nx*offset,lo,p1.z+nz*offset,p1.x+nx*offset,hi,p1.z+nz*offset,p0.x+nx*offset,hi,p0.z+nz*offset);
        this.uvs.push(local,lo-this.y0,local+(stop-cursor),lo-this.y0,local+(stop-cursor),hi-this.y0,local,hi-this.y0);
        this.indices.push(base,base+1,base+2,base,base+2,base+3);cursor=stop;
      }
    }
  }
  _sync(){
    const g=this.mesh.geometry;g.setAttribute('position',new THREE.Float32BufferAttribute(this.positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(this.uvs,2));g.setIndex(this.indices);g.deleteAttribute('normal');g.computeVertexNormals();g.computeBoundingSphere();
  }
  update(angleRad,carriageY){
    if(this.finished||!Number.isFinite(angleRad)||!Number.isFinite(carriageY))return;
    const end=Math.min(MAX_ANGLE,Math.max(0,angleRad));
    if(this.lastAngle===null){this.lastAngle=0;this.lastY=carriageY;}
    if(end<=this.lastAngle)return;
    const step=2*Math.PI/SIDES,count=Math.ceil((end-this.lastAngle)/step),a0=this.lastAngle,y0=this.lastY;
    for(let i=0;i<count;i++){
      const a=a0+(end-a0)*(i+1)/count,prev=a0+(end-a0)*i/count,y=y0+(carriageY-y0)*(i+1)/count,prevY=y0+(carriageY-y0)*i/count;
      this._deposit(prev,a,prevY,y);
    }
    this.lastAngle=end;this.lastY=carriageY;
    // a malha cresce a cada volta: reconstruir o buffer a cada passo da simulação pesava (3 ms/passo) —
    // atualiza só a cada ~1/8 de volta (o filme continua acompanhando a mesa visualmente)
    if(this._syncedAt===undefined||end-this._syncedAt>=Math.PI/4){this._syncedAt=end;this.mirrorPath.push(end,carriageY);this._sync();}
  }
  setWeb(worldFrom,worldTo,height=BAND,visible=true){
    this._web.visible=!!visible&&!this.finished;if(!this._web.visible)return;
    const vec=v=>v?.isVector3?v.clone():new THREE.Vector3(v.x??v[0],v.y??v[1],v.z??v[2]);
    this.root.updateWorldMatrix(true,false);
    const a=this.root.worldToLocal(vec(worldFrom)),b=this.root.worldToLocal(vec(worldTo)),half=Math.max(.001,height/2),g=this._web.geometry;
    const p=[a.x,a.y-half,a.z,b.x,b.y-half,b.z,b.x,b.y+half,b.z,a.x,a.y+half,a.z];
    g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,Math.hypot(b.x-a.x,b.z-a.z),0,Math.hypot(b.x-a.x,b.z-a.z),height,0,height],2));g.setIndex([0,1,2,0,2,3]);g.deleteAttribute('normal');g.computeVertexNormals();g.computeBoundingSphere();
  }
  finish(){if(this.finished)return this.mesh;this._sync();this.mesh.geometry.deleteAttribute('normal');this.mesh.geometry.computeVertexNormals();this._web.visible=false;this.finished=true;return this.mesh;}
}
