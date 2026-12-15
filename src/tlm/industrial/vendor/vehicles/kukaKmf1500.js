// Empilhadeira autônoma KUKA KMF 1500P-CB: geometria do pacote KUKA-ThreeJS (modelo.js, versão de 2026-12-14 10:58,
// com servomotor e correntes instanciadas). Adaptado para o TLM: só monta as peças; KukaForklift.js as encaixa no
// esqueleto da Forklift (Veiculo, Mastro > Estagio_interno > Carro_porta_garfos, Roda_*) e anima garfos, correntes,
// servomotor e rodas pelo mesmo controle da simulação.
import * as T from 'three'
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
export function criarKukaKmf(){
const pi=Math.PI, sides=[-1,1], V=T.Vector3
function material(name,color,metalness,roughness,extra={}){
 return new T.MeshStandardMaterial({name,color,metalness,roughness,...extra})
}
const coat=material('Esmalte marfim',0xf6f4ed,.23,.29), panel=material('Alumínio acetinado',0xb7b8b7,.68,.36),
 frame=material('Aço grafite',0x292d32,.67,.31), dark=material('Aço oxidado',0x15191e,.65,.35),
 seam=material('Vedação',0x090b0d,.14,.54), rubber=material('Poliuretano',0x332e29,.08,.54),
 steel=material('Aço usinado',0x92979e,.91,.25), chrome=material('Cromo',0xc5c9cd,.96,.15),
 grey=material('Chapa fosfatizada',0x4d5258,.78,.31), red=material('Vermelho',0xe52917,.14,.24),
 glass=material('Óptica',0x0c1923,.58,.1), led=material('Indicador',0x85ffef,.15,.21,{emissive:0x34ffe4,emissiveIntensity:1.3})
function group(parent,name,x=0,y=0,z=0){
 const g=new T.Group();g.name=name;g.position.set(x,y,z);parent?.add(g);return g
}
function mesh(p,geo,m,x,y,z){
 const a=new T.Mesh(geo,m);a.position.set(x,y,z);p.add(a);return a
}
function box(p,m,x,y,z,l,h,w,r=.002){
 return mesh(p,r?new RoundedBoxGeometry(l,h,w,r>.01?3:1,r):new T.BoxGeometry(l,h,w),m,x,y,z)
}
function cyl(p,m,x,y,z,r,len,axis='y',n=32){
 const a=mesh(p,new T.CylinderGeometry(r,r,len,n),m,x,y,z)
 if(axis==='z')a.rotation.x=pi/2
 if(axis==='x')a.rotation.z=-pi/2
 return a
}
function bolt(p,x,y,z,axis='z',r=.008){
 cyl(p,dark,x,y,z,r*1.4,.003,axis,16)
 cyl(p,steel,x,y,z,r,.007,axis,6)
 cyl(p,seam,x,y,z,r*.47,.0074,axis,6)
}
function rod(p,m,a,b,r,n=16){
 const v=new V(...a),u=new V(...b).sub(v),mid=v.addScaledVector(u,.5)
 const c=cyl(p,m,...mid.toArray(),r,u.length(),'y',n)
 c.quaternion.setFromUnitVectors(new V(0,1,0),u.normalize())
}
function hose(p,m,r,...pts){
 mesh(p,new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(v=>new V(...v))),36,r,10),m,0,0,0)
}
function plate(p,m,z,w,pts,b=.003){
 const sh=new T.Shape(pts.map(([x,y])=>new T.Vector2(x,y)))
 mesh(p,new T.ExtrudeGeometry(sh,{depth:w-2*b,bevelSegments:3,bevelSize:b,bevelThickness:b}),m,0,0,z-w/2+b)
}
// Seções horizontais com raios independentes na dianteira e na traseira
function shell(p,m,rows){
 const pos=[],idx=[],N=36
 rows.forEach(([y,l,r,w,back,front],k)=>{
  for(let j=0;j<4;j++){
   const rad=(j===0||j===3)?front:back
   for(let i=0;i<=8;i++){
    const a=(j+i/8)*pi/2
    pos.push((j===0||j===3?r-rad:l+rad)+rad*Math.cos(a),y,(j<2?w-rad:rad-w)+rad*Math.sin(a))
   }
  }
  if(k)for(let i=0;i<N;i++){
   const a=(k-1)*N+i,b=(k-1)*N+(i+1)%N
   idx.push(a,a+N,b,b,a+N,b+N)
  }
 })
 const t=N*(rows.length-1)
 for(let i=1;i<N-1;i++)idx.push(0,i,i+1,t,t+i+1,t+i)
 const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(pos,3));g.setIndex(idx);g.computeVertexNormals()
 mesh(p,g,m,0,0,0)
}
const truck=group(null,'KUKA'), base=group(truck,'Chassi'), body=group(truck,'Carenagem'), nav=group(truck,'Navegacao')
const wheels=[]
function wheel(x,z,r,w){
 const a=group(truck,'Roda_'+wheels.length,x,r,z);wheels.push({a,r})
 cyl(a,rubber,0,0,0,r,w,'z',56)
 for(const s of sides){
  const face=s*w/2
  cyl(a,dark,0,0,face,r*.79,.006,'z',48)
  cyl(a,grey,0,0,face,r*.66,.009,'z')
  cyl(a,frame,0,0,face,r*.54,.012,'z')
  cyl(a,steel,0,0,face,r*.29,.016,'z')
  cyl(a,dark,0,0,face,r*.19,.018,'z',6)
  for(let j=0;j<5;j++)bolt(a,r*.45*Math.sin(j*2*pi/5),r*.45*Math.cos(j*2*pi/5),face+s*.006,'z',r*.065)
  mesh(a,new T.TorusGeometry(r*.94,r*.045,8,48),rubber,0,0,face-s*.002)
 }
}

const brass=material('Latão',0xe9a04e,.64,.27)
const trim=material('Friso',0xb4b5b6,.31,.4)
const graphite=material('Antracite',0x26262c,.36,.41)
const warm=material('Indicador âmbar',0xff952f,.2,.25,{emissive:0xe45004})
shell(base,graphite,[[.066,-1.285,-.51,.45,.073,.04],[.076,-1.302,-.5,.469,.078,.045],[.336,-1.302,-.5,.469,.078,.045],[.348,-1.296,-.5,.464,.077,.045]])
shell(base,seam,[[.347,-1.296,-.51,.463,.077,.04],[.358,-1.296,-.51,.463,.077,.04]])
shell(body,coat,[[.354,-1.296,-.83,.46,.085,.032],[.362,-1.302,-.825,.465,.085,.035],[.437,-1.299,-.832,.463,.09,.03],[.49,-1.28,-.86,.446,.098,.03],[.9,-1.225,-.845,.425,.092,.038],[.983,-1.208,-.828,.419,.088,.038],[1.007,-1.196,-.82,.412,.083,.038],[1.018,-1.18,-.81,.398,.08,.034],[1.02,-1.163,-.81,.383,.075,.034]])
// Painéis moldados no plano inclinado da tampa traseira.
const slope=.055/.41
const fascia=group(body,'Tampa_traseira',-1.28,.49,0)
fascia.rotation.set(0,-pi/2,-Math.atan(slope),'ZYX')
function surround(p,m,y,depth,bottom,top,height,r,thick){
 const a=bottom/2,b=top/2,h=height/2
 const shape=new T.Shape()
 shape.moveTo(-a+r,-h);shape.lineTo(a-r,-h)
 shape.quadraticCurveTo(a,-h,a+(b-a)*r/height,-h+r)
 shape.lineTo(b-(b-a)*r/height,h-r);shape.quadraticCurveTo(b,h,b-r,h)
 shape.lineTo(-b+r,h);shape.quadraticCurveTo(-b,h,-b+(b-a)*r/height,h-r)
 shape.lineTo(-a-(b-a)*r/height,-h+r);shape.quadraticCurveTo(-a,-h,-a+r,-h)
 mesh(p,new T.ExtrudeGeometry(shape,{depth:thick,bevelSize:.002,bevelThickness:.0015,bevelSegments:3}),m,0,y,depth)
}
surround(fascia,trim,.112,.001,.522,.434,.279,.062,.003)
surround(fascia,coat,.112,.004,.512,.424,.269,.057,.003)
const consoleRear=group(body,'Painel_superior',-1.217,.928,0)
consoleRear.rotation.set(0,-pi/2,-.234,'ZYX')
surround(consoleRear,seam,.008,-.012,.371,.455,.17,.024,.023)
surround(consoleRear,graphite,.008,.011,.354,.436,.157,.021,.006)
for(const side of sides){
 bolt(consoleRear,side*.158,.048,.019,'z',.006)
 cyl(consoleRear,steel,side*.076,.018,.021,.017,.011,'z')
 cyl(consoleRear,glass,side*.076,.018,.028,.013,.008,'z')
 cyl(consoleRear,side===1?led:warm,side*.076,.018,.033,.005,.002,'z')
 box(base,dark,-1.303,.206,side*.345,.009,.274,.013)
 box(base,frame,-1.284,.131,side*.43,.034,.114,.057,.009)
 box(base,dark,-1.135,.057,side*.365,.133,.058,.112,.009)
 cyl(base,frame,-1.135,.022,side*.365,.054,.023)
 for(const y of [.146,.285])bolt(base,-1.305,y,side*.195,'x',.008)
}
cyl(consoleRear,dark,0,-.024,.021,.023,.012,'z')
cyl(consoleRear,steel,0,-.024,.029,.015,.01,'z')
cyl(consoleRear,seam,0,-.024,.036,.01,.005,'z')
box(consoleRear,glass,0,.034,.019,.078,.033,.007,.003)
box(consoleRear,led,0,.035,.023,.036,.003,.002)
box(body,graphite,-1.122,1.016,0,.176,.026,.424,.011)
const contacts=group(base,'Contatos_traseiros',-1.303,.209,0)
box(contacts,dark,0,0,0,.014,.205,.198,.007)
for(const y of [-.045,.045]){
 box(contacts,seam,-.009,y,0,.022,.074,.164,.008)
 box(contacts,grey,-.019,y,0,.018,.055,.133,.006)
 box(contacts,brass,-.03,y,0,.018,.044,.122,.005)
 for(const z of [-.049,.049])cyl(contacts,grey,-.04,y,z,.005,.003,'x',12)
}

box(body,dark,-.724,.597,0,.44,.8,.888,.032)
box(body,frame,-.729,.989,0,.476,.056,.867,.019)
box(body,grey,-.786,1.018,0,.526,.01,.626,.004)
box(body,dark,-.498,.61,0,.026,.696,.81,.012)
for(const s of sides){
 wheel(.086,s*.464,.112,.072);wheel(-1.136,s*.365,.048,.047)
 box(base,grey,-1.136,.078,s*.365,.125,.032,.081,.006)
 box(base,frame,-.283,.121,s*.453,.91,.133,.054,.007)
 box(base,grey,-.278,.187,s*.453,.89,.009,.053)
 box(base,dark,.048,.19,s*.418,.21,.041,.038)
 box(base,frame,-.168,.103,s*.338,.67,.077,.135,.009)
 plate(body,graphite,s*.454,.04,[[-.999,.205],[-.945,.324],[-.97,.889],[-.947,.947],[-.902,.975],[-.531,.975],[-.502,.951],[-.405,.205]],.009)
 plate(body,frame,s*.447,.058,[[-1.113,.076],[-1.075,.326],[-.974,.33],[-.906,.198],[-.41,.198],[-.41,.076]])
 const z=s*.476
 box(body,dark,-.712,.54,z,.236,.58,.003)
 box(body,graphite,-.712,.54,z+s*.002,.229,.574,.003)
 for(const y of [.708,.76])for(const x of [-.763,-.661]){
  box(body,steel,x,y,z+s*.005,.076,.023,.008,.003)
  box(body,seam,x,y,z+s*.009,.069,.012,.004)
  box(body,graphite,x,y+.008,z+s*.011,.074,.007,.007)
 }
 bolt(body,-.712,.8,z+s*.006,'z',.011)
 for(const [r,m,d] of [[.036,grey,.01],[.03,steel,.017],[.022,dark,.022],[.014,chrome,.025]])cyl(body,m,-.89,.75,z,r,d,'z')
 box(body,seam,-.89,.75,z+s*.013,.003,.019,.003).rotation.z=-.33
 for(const x of [-.974,-.583])bolt(body,x,1.023,s*.285,'y')
}
wheel(-.924,0,.093,.12)
box(base,dark,-.332,.102,0,.412,.056,.717)
box(base,grey,-.019,.103,0,.086,.059,.732)
box(base,steel,.017,.123,0,.108,.077,.084)
bolt(base,.072,.124,0,'x',.017)
cyl(body,dark,-1.016,1.035,.23,.031,.021)
cyl(body,red,-1.016,1.055,.23,.018,.031)
cyl(body,red,-1.016,1.076,.23,.033,.016)
box(nav,frame,-.823,1.6,0,.092,1.124,.096,.005)
box(nav,grey,-.823,1.044,0,.142,.04,.135,.005)
box(nav,dark,-.823,2.116,0,.123,.179,.136,.011)
box(nav,grey,-.823,2.199,0,.169,.032,.169,.007)
box(nav,glass,-.823,2.257,0,.142,.09,.15,.017)
box(nav,steel,-.823,2.307,0,.157,.012,.161,.005)
box(nav,grey,-.823,2.316,0,.148,.008,.156)
for(const s of sides){
 box(nav,dark,-.822,2.135,s*.076,.106,.08,.026,.005)
 bolt(nav,-.838,2.144,s*.09)
 bolt(nav,-.823,1.17,s*.04)
 box(nav,led,-.823,2.218,s*.077,.086,.004,.003)
}
for(const [y,r] of [[2.099,.032],[1.985,.021]]){
 cyl(nav,dark,-.749,y,0,r,.062,'x')
 cyl(nav,steel,-.716,y,0,r*.86,.006,'x')
 cyl(nav,glass,-.71,y,0,r*.71,.009,'x')
}
const fixed=group(truck,'Mastro_fixo'), moving=group(truck,'Mastro_interno'), fork=group(truck,'Porta_garfos')
const pulleys=[], links=[]
box(fixed,frame,-.038,.375,0,.113,.129,.707,.007)
for(const side of sides)box(fixed,dark,-.117,1.53,side*.241,.075,.056,.172)
box(fixed,frame,-.053,.153,0,.106,.064,.707)
box(moving,frame,.034,2.158,0,.089,.038,.573,.005)
box(moving,dark,-.057,.161,0,.036,.058,.54)
for(const side of sides)box(moving,frame,-.026,.161,side*.24,.066,.058,.039)
box(moving,frame,.019,1.937,0,.09,.046,.503)
box(moving,coat,-.047,2.049,0,.025,.249,.543,.009)
box(moving,frame,-.032,2.049,0,.008,.244,.535,.003)
box(moving,grey,.011,2.1,0,.076,.065,.114,.007)
for(const side of sides)bolt(moving,.051,2.1,side*.033,'x')
for(const s of sides){
 const z=s*.326
 // Perfis em C, guias, patins e batentes
 box(fixed,frame,-.016,1.11,z,.125,2.118,.056,.006)
 for(const x of [-.079,.047]){
  box(fixed,dark,x,1.11,z-s*.012,.026,2.119,.098,.004)
  box(fixed,grey,x,1.11,z-s*.06,.022,2.06,.007)
 }
 box(fixed,frame,-.026,.476,z+s*.043,.167,.66,.045,.006)
 box(fixed,grey,-.024,.77,z+s*.043,.173,.089,.055,.006)
 bolt(fixed,-.027,.781,z+s*.072,'z',.015)
 box(fixed,dark,-.021,.435,z+s*.097,.149,.246,.073,.009)
 box(fixed,frame,-.022,.43,z+s*.134,.14,.218,.008)
 cyl(fixed,grey,-.022,.43,z+s*.142,.034,.019,'z')
 bolt(fixed,-.022,.43,z+s*.155,'z',.014)
 box(fixed,grey,-.013,2.146,z,.167,.067,.092,.005)
 for(const y of [2.072,2.118]){
  cyl(fixed,grey,-.014,y,z+s*.054,.029,.04,'z')
  bolt(fixed,-.014,y,z+s*.076,'z',.011)
 }
 cyl(fixed,grey,-.019,1.433,z+s*.061,.035,.12,'z')
 cyl(fixed,red,-.019,1.433,z+s*.128,.029,.022,'z')
 // Tirantes laterais
 const a=[-.105,1.72,s*.32],b=[-.485,.83,s*.32]
 for(const [x,y,zz] of [a,b]){
  box(fixed,grey,x,y,zz,.086,.063,.045,.006)
  bolt(fixed,x,y,zz+s*.024,'z',.014)
 }
 rod(fixed,dark,a,b,.012)
 rod(fixed,steel,a,[-.14,1.64,s*.32],.021)
 rod(fixed,grey,b,[-.465,.895,s*.32],.019)
 box(fixed,grey,-.087,1.74,s*.32,.078,.164,.042,.005)
 box(body,grey,-.484,.765,s*.252,.049,.084,.06,.007)
 cyl(body,steel,-.454,.766,s*.252,.019,.02,'x',6)
 const i=s*.244
 box(moving,frame,.024,1.15,i,.091,2.029,.046,.004)
 for(const x of [-.023,.068]){
  box(moving,grey,x,1.15,i,.017,2.035,.077)
  box(moving,steel,x,1.15,i-s*.034,.019,2.012,.007)
 }
 for(const y of [.224,.594,1.77]){
  cyl(moving,dark,.025,y,i,.04,.065,'z')
  bolt(moving,.025,y,i+s*.034,'z',.012)
 }
 box(moving,frame,.031,2.036,i-s*.041,.091,.186,.054,.006)
 // Roldanas e corrente de elevação
 const p=group(moving,'Polia_'+(s+1),.038,2.077,s*.169);pulleys.push(p)
 for(const j of sides){
  box(moving,grey,.038,2.03,s*.169+j*.026,.086,.135,.013,.006)
  cyl(p,steel,0,0,j*.016,.067,.008,'z',48)
  bolt(moving,.038,2.077,s*.169+j*.034,'z',.018)
 }
 cyl(p,dark,0,0,0,.058,.025,'z')
 for(let j=0;j<8;j++)cyl(p,dark,.051*Math.sin(j*pi/4),.051*Math.cos(j*pi/4),0,.007,.041,'z',10)
 // A corrente passa pelo topo e prende-se ao carro na frente.
 links.push(s*.169)
 box(fixed,frame,-.082,1.53,s*.169,.156,.087,.057)
 box(fork,grey,.12,.223,s*.169,.052,.066,.051)
 cyl(fork,steel,.098,.27,s*.169,.012,.077)
 // Carro, suportes e lâminas com ponta afilada
 const f=s*.24
 box(fork,frame,.142,.278,f,.089,.541,.088,.006)
 box(fork,dark,.121,.295,s*.352,.052,.347,.081,.006)
 box(fork,grey,.152,.296,s*.365,.013,.339,.056)
 box(fork,seam,.16,.297,s*.365,.009,.19,.038,.004)
 for(const y of [.151,.432]){
  bolt(fork,.161,y,s*.365,'x',.014)
  cyl(fork,dark,.097,y+.01,s*.293,.044,.076,'z')
  bolt(fork,.097,y+.01,s*.335,'z',.018)
 }
 for(const y of [.215,.365])bolt(fork,.164,y,s*.365,'x',.009)
 plate(fork,frame,f,.102,[[.181,.504],[.218,.504],[.218,.072],[.224,.046],[.247,.026],[.28,.021],[1.359,.021],[1.377,.017],[1.377,-.006],[1.11,-.022],[.222,-.022],[.198,-.016],[.181,.004]],.0035)
 box(fork,frame,.797,.024,f,1.147,.002,.093,.0008)
 box(fork,steel,1.38,.005,f,.002,.021,.091,.0009)
 box(fork,dark,.172,.531,f,.103,.039,.107,.004)
 bolt(fork,.222,.467,f,'x',.012)
 bolt(fork,.222,.093,f,'x',.012)
 hose(fixed,seam,.009,[-.455,.766,s*.252],[-.406,.67,s*.23],[-.336,.26,s*.22],[-.159,.201,s*.17],[-.093,.29,s*.067])
}
for(const y of [.154,.427]){
 box(fork,frame,.146,y,0,.063,.102,.477,.006)
 for(const s of sides)bolt(fork,.18,y,s*.153,'x',.011)
}
box(fork,frame,.144,.29,0,.043,.232,.066)
box(fork,grey,.145,.207,0,.075,.041,.119)
bolt(fork,.186,.207,0,'x',.012)
// Acionamento elétrico central. A disposição interna é ilustrativa.
const servo=group(fixed,'Servomotor',-.195,1.303,0)
const eixo=group(servo,'Eixo_de_saida')
const retorno=group(fixed,'Retorno',-.195,.129,0)
const rotor=group(servo,'Acoplamento',0,-.098,0)
box(servo,frame,0,0,0,.154,.145,.141,.012)
box(servo,grey,0,.074,0,.14,.012,.137,.004)
box(servo,dark,0,.09,0,.111,.025,.113,.005)
for(const side of sides){
 box(servo,steel,0,.02,side*.069,.142,.12,.009)
 box(servo,grey,-.069,-.234,side*.042,.01,.204,.008)
 for(const dir of sides)bolt(servo,-.087,dir*.044,side*.05,'x')
}
cyl(servo,grey,.091,0,0,.042,.014,'x')
cyl(servo,dark,.099,0,0,.032,.007,'x')
bolt(servo,.105,0,0,'x',.013)
cyl(servo,grey,-.091,0,0,.041,.01,'x')
bolt(servo,-.098,0,0,'x',.014)
box(servo,grey,.079,0,0,.014,.118,.135,.005)
box(servo,dark,-.079,0,0,.014,.118,.135,.005)
for(const z of [-.049,.049])for(const y of [-.044,.044])bolt(servo,.087,y,z,'x')
box(servo,grey,0,-.136,0,.125,.023,.135,.005)
box(servo,dark,0,-.242,0,.111,.206,.109,.009)
for(const side of sides){
 for(let i=-3;i<=3;i++){
  box(servo,grey,i*.014,-.24,side*.056,.005,.174,.009)
  box(servo,frame,side*.057,-.24,i*.014,.009,.174,.006)
 }
 box(servo,steel,.059,-.232,side*.046,.006,.183,.006)
 box(servo,frame,side*.05,-.1,0,.019,.054,.134)
}
box(servo,frame,0,-.353,0,.118,.035,.115,.006)
box(servo,dark,0,-.389,0,.103,.044,.104,.007)
box(servo,steel,.061,-.21,0,.004,.065,.051)
for(let i=0;i<4;i++)box(servo,dark,.064,-.196-i*.011,0,.003,.004,.036)
cyl(rotor,steel,0,0,0,.032,.057)
for(let i=0;i<6;i++)box(rotor,dark,.032*Math.cos(i*pi/3),0,.032*Math.sin(i*pi/3),.006,.028,.006)
cyl(eixo,steel,0,0,0,.024,.379,'z')
cyl(retorno,grey,0,0,0,.017,.358,'z')
for(const side of sides){
 const z=side*.102
 for(const g of [eixo,retorno]){
  cyl(g,dark,0,0,z,.046,.033,'z')
  for(const off of [-.015,.015])cyl(g,grey,0,0,z+off,.055,.005,'z')
  for(let i=0;i<14;i++){
   const angle=2*pi*i/14
   box(g,steel,.049*Math.cos(angle),.049*Math.sin(angle),z,.008,.008,.019).rotation.z=angle
  }
  cyl(g,steel,0,0,side*.138,.029,.021,'z')
  bolt(g,0,0,side*.191,'z',.015)
 }
 box(fixed,frame,-.179,1.303,side*.161,.129,.107,.029,.006)
 box(fixed,frame,-.186,.129,side*.161,.111,.09,.025,.005)
 box(fixed,frame,-.11,1.303,side*.243,.059,.085,.207,.006)
 box(fixed,frame,-.11,.129,side*.243,.059,.064,.207,.004)
 box(moving,grey,-.107,.161,z,.092,.047,.045,.004)
 bolt(moving,-.155,.161,z,'x',.01)
 hose(servo,seam,.009,[0,-.38,side*.036],[-.064,-.422,side*.051],[-.154,-.486,side*.078],[-.184,-.621,side*.084],[-.307,-.69,side*.08])
 cyl(servo,grey,0,-.413,side*.036,.013,.034)
}

// Agrupa malhas rígidas por material sem fundir articulações.
function batch(g){
 const buckets=new Map()
 for(const o of [...g.children]){
  if(o.isGroup){batch(o);continue}
  o.updateMatrix()
  const geom=o.geometry.index?o.geometry.toNonIndexed():o.geometry
  geom.deleteAttribute("uv");geom.applyMatrix4(o.matrix)
  if(!buckets.has(o.material))buckets.set(o.material,[])
  buckets.get(o.material).push(geom);g.remove(o)
 }
 for(const [mat,geos] of buckets){
  const a=mesh(g,mergeGeometries(geos),mat,0,0,0)
  a.name=g.name+' '+mat.name;a.castShadow=a.receiveShadow=true
 }
}
batch(truck)
// Elos com passo constante nos percursos retos e nas curvas.
const temp=new T.Object3D(), radius=.052, span=1.303-.129
const loopLength=2*span+2*pi*radius
const count=116, step=loopLength/count
const nLift=Math.ceil((2*2.077-1.54-.323+pi*.06)/step)
const total=2*(count+nLift)
let R=null,Pl=null
const rollers=new T.InstancedMesh(new T.CylinderGeometry(.006,.006,.03,10).rotateX(pi/2),steel,total)
const plates=new T.InstancedMesh(new T.BoxGeometry(.014,step*.93,.025),grey,total)
rollers.name='Pinos_das_correntes';plates.name='Elos_das_correntes'
truck.add(rollers,plates)
for(const m of [rollers,plates]){m.frustumCulled=false;m.instanceMatrix.setUsage(T.DynamicDrawUsage)}
let cursor=0
function elo(x,y,z,angle){
 temp.position.set(x,y,z);temp.rotation.z=angle;temp.updateMatrix()
 R.setMatrixAt(cursor,temp.matrix);Pl.setMatrixAt(cursor++,temp.matrix)
}
function correntes(h,anchor,rollers,plates){
 R=rollers;Pl=plates
 cursor=0
 for(const z of links){
  for(let i=0;i<count;i++){
   const d=(i*step+h)%loopLength,r=radius
   if(d<span)elo(-.195+r,.129+d,Math.sign(z)*.102,0)
   else if(d<span+pi*r){
    const a=(d-span)/r
    elo(-.195+r*Math.cos(a),1.303+r*Math.sin(a),Math.sign(z)*.102,a)
   }else if(d<2*span+pi*r)elo(-.195-r,1.303-(d-span-pi*r),Math.sign(z)*.102,pi)
   else{
    const a=(d-2*span-pi*r)/r+pi
    elo(-.195+r*Math.cos(a),.129+r*Math.sin(a),Math.sign(z)*.102,a)
   }
  }
  const top=2.077+h, straight=top-1.54, arc=pi*.06
  const pitch=(2*top-1.54-anchor+arc)/nLift   // TLM: ancoragem real do carro
  for(let i=0;i<nLift;i++){
   const d=i*pitch
   if(d<straight)elo(-.022,1.54+d,z,0)
   else if(d<straight+arc){
    const a=(d-straight)/.06
    elo(.038-.06*Math.cos(a),top+.06*Math.sin(a),z,-a)
   }else elo(.098,top-(d-straight-arc),z,pi)
  }
 }
 R.instanceMatrix.needsUpdate=Pl.instanceMatrix.needsUpdate=true
}


// A face traseira passa por (-1.28, .49) e (-1.225, .9) no plano XY.
const yLogo=.603
const decal=typeof document==='undefined'?null:new T.TextureLoader().load(logoKuka) // TLM: testes em Node, sem imagem
if(decal){decal.colorSpace=T.SRGBColorSpace;decal.anisotropy=8}
const ink=new T.MeshBasicMaterial({map:decal,transparent:true,depthWrite:false,toneMapped:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1})
const logo=decal&&mesh(body,new T.PlaneGeometry(.378,.378*675/1200),ink,-1.28+(yLogo-.49)*slope-.011,yLogo,0)
if(logo){logo.name='KUKA_traseira';logo.rotation.set(0,-Math.PI/2,-Math.atan(slope),'ZYX')}

// Acabamento acetinado e escurecimento próximo ao piso
for(const mat of [panel,steel,grey,dark,frame,coat]){
 mat.onBeforeCompile=shader=>{
  shader.vertexShader='varying vec3 localP;\n'+shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nlocalP=position;')
  shader.fragmentShader='varying vec3 localP;\n'+shader.fragmentShader.replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
  vec3 p=localP*vec3(150.,950.,178.);
  float band=sin(p.y)*sin(p.y*.31+p.z*.16+p.x*.19);
  float fine=fract(sin(dot(floor(p*5.),vec3(12.9898,78.233,42.145)))*43758.54)-.5;
  roughnessFactor=clamp(roughnessFactor+.011*band+.019*fine,.1,.8);
  diffuseColor.rgb*=1.+.018*band+.035*fine;
  ${mat===panel?'diffuseColor.rgb*=mix(.18,1.2,smoothstep(.125,.91,localP.y));':''}`)
 }
 mat.customProgramCacheKey=()=>mat.name
}
return {truck,fixed,moving,fork,wheels,pulleys,servo,eixo,retorno,rotor,rollers,plates,correntes,radius}
}

const logoKuka='data:image/png;base64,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Y0hSTQAAeiYAAICEAAD6AAAAgOgAAHUwAADqYAAAOpgAABdwnLpRPAAAAAlwSFlzAAALEwAACxMBAJqcGAAAPZJpVFh0WE1MOmNvbS5hZG9iZS54bXAAAAAAADw/eHBhY2tldCBiZWdpbj0i77u/IiBpZD0iVzVNME1wQ2VoaUh6cmVTek5UY3prYzlkIj8+IDx4OnhtcG1ldGEgeG1sbnM6eD0iYWRvYmU6bnM6bWV0YS8iIHg6eG1wdGs9IkFkb2JlIFhNUCBDb3JlIDkuMC1jMDAwIDc5LjE3MWMyN2YsIDIwMjIvMDgvMTYtMTg6MDI6NDMgICAgICAgICI+IDxyZGY6UkRGIHhtbG5zOnJkZj0iaHR0cDovL3d3dy53My5vcmcvMTk5OS8wMi8yMi1yZGYtc3ludGF4LW5zIyI+IDxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PSIiIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIgeG1sbnM6ZGM9Imh0dHA6Ly9wdXJsLm9yZy9kYy9lbGVtZW50cy8xLjEvIiB4bWxuczp4bXBNTT0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLyIgeG1sbnM6c3RFdnQ9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZUV2ZW50IyIgeG1sbnM6c3RSZWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9zVHlwZS9SZXNvdXJjZVJlZiMiIHhtbG5zOnBob3Rvc2hvcD0iaHR0cDovL25zLmFkb2JlLmNvbS9waG90b3Nob3AvMS4wLyIgeG1sbnM6dGlmZj0iaHR0cDovL25zLmFkb2JlLmNvbS90aWZmLzEuMC8iIHhtbG5zOmV4aWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vZXhpZi8xLjAvIiB4bXA6Q3JlYXRvclRvb2w9IkFkb2JlIFBob3Rvc2hvcCAyMS4yIChXaW5kb3dzKSIgeG1wOkNyZWF0ZURhdGU9IjIwMjEtMDYtMjVUMTI6NDM6MzErMDI6MDAiIHhtcDpNZXRhZGF0YURhdGU9IjIwMjMtMTAtMTZUMDg6MDM6MDIrMDI6MDAiIHhtcDpNb2RpZnlEYXRlPSIyMDIzLTEwLTE2VDA4OjAzOjAyKzAyOjAwIiBkYzpmb3JtYXQ9ImltYWdlL3BuZyIgeG1wTU06SW5zdGFuY2VJRD0ieG1wLmlpZDplZGM0YTJiZS1hNjU3LTZjNDItODFmNy0zMmVhNjYyNjEyMzYiIHhtcE1NOkRvY3VtZW50SUQ9ImFkb2JlOmRvY2lkOnBob3Rvc2hvcDpmNGYwMDExNi0xNDBiLTRkNDgtYTM5OS00NjhjYjllODJiMjEiIHhtcE1NOk9yaWdpbmFsRG9jdW1lbnRJRD0ieG1wLmRpZDpmN2ViM2I4Mi01YWVlLTYwNDItYjhhOC0zNWEwNTlkNjk5ZDIiIHBob3Rvc2hvcDpDb2xvck1vZGU9IjMiIHBob3Rvc2hvcDpJQ0NQcm9maWxlPSJzUkdCIElFQzYxOTY2LTIuMSIgdGlmZjpPcmllbnRhdGlvbj0iMSIgdGlmZjpYUmVzb2x1dGlvbj0iNzIwMDAwLzEwMDAwIiB0aWZmOllSZXNvbHV0aW9uPSI3MjAwMDAvMTAwMDAiIHRpZmY6UmVzb2x1dGlvblVuaXQ9IjIiIGV4aWY6Q29sb3JTcGFjZT0iMSIgZXhpZjpQaXhlbFhEaW1lbnNpb249IjEyMDAiIGV4aWY6UGl4ZWxZRGltZW5zaW9uPSI2NzUiPiA8eG1wTU06SGlzdG9yeT4gPHJkZjpTZXE+IDxyZGY6bGkgc3RFdnQ6YWN0aW9uPSJjcmVhdGVkIiBzdEV2dDppbnN0YW5jZUlEPSJ4bXAuaWlkOmY3ZWIzYjgyLTVhZWUtNjA0Mi1iOGE4LTM1YTA1OWQ2OTlkMiIgc3RFdnQ6d2hlbj0iMjAyMS0wNi0yNVQxMjo0MzozMSswMjowMCIgc3RFdnQ6c29mdHdhcmVBZ2VudD0iQWRvYmUgUGhvdG9zaG9wIDIxLjIgKFdpbmRvd3MpIi8+IDxyZGY6bGkgc3RFdnQ6YWN0aW9uPSJzYXZlZCIgc3RFdnQ6aW5zdGFuY2VJRD0ieG1wLmlpZDo2Y2JkZGYxZi03NjAxLWFkNDItOWQ5NS03OGY0ZDhmYjU5MmMiIHN0RXZ0OndoZW49IjIwMjEtMDYtMjVUMTM6NDE6MDMrMDI6MDAiIHN0RXZ0OnNvZnR3YXJlQWdlbnQ9IkFkb2JlIFBob3Rvc2hvcCAyMS4yIChXaW5kb3dzKSIgc3RFdnQ6Y2hhbmdlZD0iLyIvPiA8cmRmOmxpIHN0RXZ0OmFjdGlvbj0ic2F2ZWQiIHN0RXZ0Omluc3RhbmNlSUQ9InhtcC5paWQ6NDZlNjI1NzYtMmM3ZS0wMTRiLWJjNmEtZDYwNDZhOThhMjcxIiBzdEV2dDp3aGVuPSIyMDIzLTEwLTE2VDA4OjAzOjAyKzAyOjAwIiBzdEV2dDpzb2Z0d2FyZUFnZW50PSJBZG9iZSBQaG90b3Nob3AgMjQuMSAoV2luZG93cykiIHN0RXZ0OmNoYW5nZWQ9Ii8iLz4gPHJkZjpsaSBzdEV2dDphY3Rpb249ImNvbnZlcnRlZCIgc3RFdnQ6cGFyYW1ldGVycz0iZnJvbSBhcHBsaWNhdGlvbi92bmQuYWRvYmUucGhvdG9zaG9wIHRvIGltYWdlL3BuZyIvPiA8cmRmOmxpIHN0RXZ0OmFjdGlvbj0iZGVyaXZlZCIgc3RFdnQ6cGFyYW1ldGVycz0iY29udmVydGVkIGZyb20gYXBwbGljYXRpb24vdm5kLmFkb2JlLnBob3Rvc2hvcCB0byBpbWFnZS9wbmciLz4gPHJkZjpsaSBzdEV2dDphY3Rpb249InNhdmVkIiBzdEV2dDppbnN0YW5jZUlEPSJ4bXAuaWlkOmVkYzRhMmJlLWE2NTctNmM0Mi04MWY3LTMyZWE2NjI2MTIzNiIgc3RFdnQ6d2hlbj0iMjAyMy0xMC0xNlQwODowMzowMiswMjowMCIgc3RFdnQ6c29mdHdhcmVBZ2VudD0iQWRvYmUgUGhvdG9zaG9wIDI0LjEgKFdpbmRvd3MpIiBzdEV2dDpjaGFuZ2VkPSIvIi8+IDwvcmRmOlNlcT4gPC94bXBNTTpIaXN0b3J5PiA8eG1wTU06RGVyaXZlZEZyb20gc3RSZWY6aW5zdGFuY2VJRD0ieG1wLmlpZDo0NmU2MjU3Ni0yYzdlLTAxNGItYmM2YS1kNjA0NmE5OGEyNzEiIHN0UmVmOmRvY3VtZW50SUQ9ImFkb2JlOmRvY2lkOnBob3Rvc2hvcDo2N2M4NmJhNi0yY2NjLTRlNDEtYmNjNy0yOGUzY2UzYWMwZjgiIHN0UmVmOm9yaWdpbmFsRG9jdW1lbnRJRD0ieG1wLmRpZDpmN2ViM2I4Mi01YWVlLTYwNDItYjhhOC0zNWEwNTlkNjk5ZDIiLz4gPHBob3Rvc2hvcDpEb2N1bWVudEFuY2VzdG9ycz4gPHJkZjpCYWc+IDxyZGY6bGk+MjgwZTc3YmQtNTVjZS0zMjc5LWZhMDEtNTc1YTAwMDAwMGFiPC9yZGY6bGk+IDxyZGY6bGk+NDEyRkNGRjdENThBOTYxN0QwMDdEQkI4QTA1OTYyMjA8L3JkZjpsaT4gPHJkZjpsaT40MTc2QjEwMjM0M0Q4QjI3MjEzOTM4ODc0OTk5NTY0OTwvcmRmOmxpPiA8cmRmOmxpPjRFRDkxRDA5MzQwMzg1RjVBQUFBNTJDODkxMjg3MThGPC9yZGY6bGk+IDxyZGY6bGk+NTc5RkM2NEIxQUM2RkJGRTFDQkFDNkNDODkxRjE0REY8L3JkZjpsaT4gPHJkZjpsaT41RDhERDBBRENCMDJBQjg2QTMxMzBDNTM5QUI4MEZGNDwvcmRmOmxpPiA8cmRmOmxpPjYyNDE3QTQxQjE2MEFFNTkwOTI4MkMyOTIzRDY5N0ZDPC9yZGY6bGk+IDxyZGY6bGk+N0QzNjdGNkFDNDhBRUQ3OTVEMTUyQTY2MUNGMzY1RTc8L3JkZjpsaT4gPHJkZjpsaT5DQjU3M0NFMjREOEVGNzEwODEzMEY2NzJCODg5Nzk1RDwvcmRmOmxpPiA8cmRmOmxpPkQyRkQwQ0M2ODRGNDg2OTE4MzMzMTc5MDc5NUI5MTZCPC9yZGY6bGk+IDxyZGY6bGk+RDg0MjVCMUZCMkZENDQyNzUzRUE0NTJGQkQ0OUM0MEQ8L3JkZjpsaT4gPHJkZjpsaT5ERTc2MzI1Nzg4MzNCNEM2RTkxRUVGQzZFOTA3Q0FBNDwvcmRmOmxpPiA8cmRmOmxpPkU5ODkzQjY4RTUyQUIwRUIyRkNGODI5MjU3NzU3M0NFPC9yZGY6bGk+IDxyZGY6bGk+RjRCRDA5NDc1Mzc0RDhEREQ2MzQ5NEJENkI5N0M5RDQ8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MDM1MTUzYjktZTg4OC1hMTQ4LWEzZjAtMTc5ZWJhYzNmOWFkPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjA2MjMwYTdiLTY5M2EtMjA0ZS05YTY4LTkxYTU4ZTQ0ZWFlZjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDowODkyZmVhMC05YjU5LTExZTYtOGRhNC1mYTU3NzU3MTE1ODg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MDkxODIyMmYtNWQyMS01YzQzLTlkNTktNzdhYjAyYzdmNmYwPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjA5NzYxOGU4LWNhYzEtMTFlNy04MzQzLThlOGU1NGU4MTcxZTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDowYjFkNTlkMS1hYzU3LTExZTgtOTAyMS1kMmI1Y2VmNzEzZTQ8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MGNkNGM0NTYtNDY5Ny05NzRiLTgyMGUtOWVmY2RiODAyMTZjPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjExZmQxYjUzLTgwMTYtZmY0Zi04ZGU0LTIxMDMyZDg0OWNiNjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDoxMmMxYmQ2My1hZWQwLWExNDEtOWE1Yi0wNWNmNDQwN2IxMTg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MTZjZjFjNWUtMGU4MS1iMTRlLThiYTYtMDZmZDU5NGIwZDkwPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjE5OWQ3MGY5LTliNTgtMTFlNi04ZGE0LWZhNTc3NTcxMTU4ODwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDoxYTBlYzM0NC1iZTdhLThiNDktOWZjMS0yNzJjOTQzNTE3YTk8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MWFiODg2YTctY2YyNC04YjRkLWEzMWMtMzIwNWNjY2JkZDMxPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjIxNTg3OGNhLTRhM2ItYzI0My04OWEzLTkyNmU3NDcyYzY2MjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDoyMzk3ZTExYS1kMWExLWNhNGYtODY2MS0zMTdlOGJkZjViYmM8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MjU4YjgzMmQtY2Q2OC1hNzQ5LTkyMTEtYzI2YzE1ZmNkMjU1PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjI2ODNmYmQ1LTg5MDYtMDU0NS1iMDA0LWU0ZjIzMDMzYTk1ZDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDoyOGVlOTQyZi0yODU0LWQ5NDAtYjA3Ny04YmQ3NDcxZmQwOTc8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MmM4OGM3YWItYjRjZi1mMzRkLWIzOTQtMzhhMGVjMTczZWY3PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjJmZGU5YmE0LTc3ZmYtYjk0MS1hOWFmLWNhNjRiYjI2ZGMwZDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDozMTY2NzEyNy0wZDNkLTNkNGEtODczYy0xYzNmMmM4ZjMyNWY8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6MzYzYTM1YTEtZTkxMi03ZDRhLThlNTItNTAxZGM1M2EzYTQ0PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjM2NmYzMmE0LTg3NGEtYjc0MC1hMmI5LTBiZWY3NDRmZjgzYzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDozNmVmMjVkNC04YjVhLTE5NDUtOGE2MS02OWZmMmM3NjUyMjg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6Mzg2OGRjZTMtNWQ3Ni00MTQxLTg1Y2UtNjMzOGY0NmZlY2YwPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjM4ZDRkMDkzLTMzYzAtMTFlNy05Y2ZmLWY3MDY2ZTViYWRmNDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDozYWQ2ZDlhOC0yODMyLTk4NDQtOGM4ZS05NTA2MDM0OTBmOGE8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NDEzMjNiMTEtZjhjYy00ZDQxLTk4Y2QtMDYwNmI1ZGFjOTgyPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjQyN2Q0OWQyLWIwOTEtNzY0NC04Njc1LTFlZDQzZDgxNjYzYTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo0NjY0MjZjMS1jZGVkLTNjNGMtYjU3NC0yZTg2ZjZlZjhhMDc8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NDk1MWIyNWUtNmIwNi0xMzQ2LWI0Y2QtOTBmZTJiYjg4OWI0PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjRjZThmMmQyLTM4YjgtMjU0Ni1iYTNiLTBmMjZmNWM5ODVhYzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo1MDg3MTkxZC1iM2U4LTIzNGUtOWYwNC04Yjk5MDE0MzJlMzk8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NTIxNDg5MzYtYWQ0ZC04YzQ4LWFjNDktYjJlODI5Mjg4OTAwPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjUzNjgwZDJiLTE2MzUtMDA0MC1hZmVhLTdkNTA0ZTkzOTFhOTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo1NGUxYzIwYy05OWVjLTE4NDgtYWViNC1hMDY1ZjM1MjQ5ZjQ8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NTdkNjNkN2UtMWZiMi0wZDQ0LThmOGItODdlNGM5ZTRiY2QwPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjU4N2IzYjZiLWRhMGMtYWE0YS05NzAwLTE1ZTM1NWQ3ZTdjYjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo1OWM3NDEwNi0yMDg3LWIzNGEtYmJjNi01NDFiOTNkNDU4NGU8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NWIxMjNiZDMtM2U3OS0wZDQwLWJlODItMjQ2MTk1MThlM2VhPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjVjZTBmNGU2LWFkM2MtYTE0MS1iODc4LWZmOWVmZGZhMmZiNjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo2YmY4ZTA0MC04NDNlLWIxNGUtYmE4Ny1jMTM4OTA4MjY4ZTg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NmMzZWYxMTgtMzQ3NS0xZTQ0LWI0MTUtNDEzNzY0MjNlZTUxPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjZjZjc3M2RkLWFjYmEtNGE0OC1iMzU0LTFiNGM5YzY1NzAzMjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo2ZmNlYTgzNS1hYzhiLTg4NDQtOTgwMy01NDk2MjMzYThiYjg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NzA1YmY4MmMtNjQ5NC04ZjQ4LWI3NjktMmQ1MDgzMjZmYTVlPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjcwYmFhMjQyLWZlYWYtYmY0My05YmI1LTg4NjQ4ZGNmYTAwZTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo3MzcxMDEyNS01NDY3LTA4NGItODQ3ZC03N2NlZTNmYTQ3NGE8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6NzZiMDk2NzItMjUyZi1jOTRjLWEzY2EtNzMzYzZkNGQwYjFmPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjdiODA0NjI3LTY4ZjYtMDY0Ny1iYzQ1LTE5M2I2YWRjOGIwMDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo4MWE0MGFhYi1jODNmLTRiNDQtODlkOS1lZGI0YWU1NjEwYzI8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ODc4MWVlNGUtNjcwMS1hMDQwLTk3MDAtYTgxODQ4YzQxYThhPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjhiMThkY2FhLWNjNzEtNDU0YS05MDI4LTI2NjI0YWU0YWQxNDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo4Y2ZjNjk3My1mNzA0LTYxNDctYmE4ZC0zMTkxOTZkNjg5Nzg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6OTk5ODU1NDktYTg0OC05NDRkLWFiOWUtOTcyYTViYTFmNDdmPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjlhYWMzYjhhLThlNWQtZTI0OC05OGI3LWEwNTRmOGNlMjdiYjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo5YmUwOTAyNi0yMzI2LTExNzgtYjM4ZS1hNWExMjIwYzM0Y2Y8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6OWQ2N2YxOWItMTA5MC04ZjRiLWIzNGMtYTU3NjI0OWQxOGQ4PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOjlkNzA0YWE5LTIyYTctMTFlOC1hYzY4LWVkMWY3ODRmYmM2ZjwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDo5ZTRhYmM4NC1kNzgxLTJiNDYtYmRlYi05MGU3ZTYyODRiNmI8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YTA3MWNkMTMtMjY3MS1lOTQzLWFmNzItMzhmOWJlNGUzNGFkPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmExNWI4MDVjLWJhZGUtMjI0YS1iNzZjLWY1MDdmODFhYTYwNzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDphMjVmNGQzNS1kOWI4LWUwNDAtOWU2Yi1lZTY4ZjZhMWM2ZGQ8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YTVhMDc5YTMtMDc1Yi02NjQyLWIxOGMtZTBiZGRlYWQ4NjEzPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmE1YjE5ODVjLWU1MDUtZmU0My04ZWViLTdjZTViYmM5OGU2ZDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDphNjMxODVkNi1kNGYzLTBjNDktYjkyYS1mOTUyNjVjODFmMjg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YTZhNjNlOGUtN2RlYS1iYjQ3LThlNzUtNTU2OWViZjYwOGNjPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmE5OGYzYmE4LTVlYmYtNzQ0ZC05ZjliLTRlOGU1NmZhZDRkNTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDphYTc4YzlmZS0zNDM5LTExNzgtODA0Yy1lYTgxZjZjNWQ0ZjU8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YWFmZWZiNDktMjIxMi0zNDQ1LWJkODAtNTVhZTUyNmJlMDBlPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmFjOTRjNmFiLTJkYWEtOGQ0OS04OWIzLWE3NTQ5NzQxNzAwNTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDphY2NjYzA5YS0wNWIzLTJlNGItYWQzZS01NjI4MTZiMGE4YjQ8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YjVmNDcwNmItYTgwNy0xMTQwLWFmZmYtYjUyYTBiMzU0Y2NjPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmMwNWY5Y2Y0LWE1NzItMzM0Zi05ZmU2LTc0NjlhODg3MzY2YzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpjMGE4ZTRjOS0wNTViLTkxNGItYTQ0Ni01MTQyOTczMjVmMjM8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6YzMwYjUwYzUtYWJkZi0xZTQ5LWE5NmMtN2IzMzk3ZjdkNGM2PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmM0NmZlNDVhLWI1ZWItMDE0Ny04Y2Q1LTczNWIzOTJlMWMzMTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpjN2RhNGFkNy1mMGU5LWM0NDItYTE1ZS03YmE1YzAzZWZmODE8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6Y2NkNGE0MzMtNDEwYS1mNjQyLWFmYjQtZWM0NThiNjgwN2YzPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmNmOGY0MzAyLWYxMzMtMTFlNS1hMjIyLWI5OTc1Y2RlOTQyOTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpjZmE0NGY2My0yMDRkLWY2NGQtODhhMi1lYzE0NmFiZTU2NDk8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZDEyMDk0MDgtMmZkNi04MzQyLWI0MzMtYTEyNzUwOWEyOGY4PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmQzYzc1NDYyLTU3MGItMGY0Ni1hYTVjLWYzNTFhN2E1ZWM4MTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpkOTE3YzIxOS1iYjczLTYzNGEtOTFhMS03MzAxMWU0MDk2ZjE8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZGNjZDIyOTQtYjA4NC0wOTQ5LWEyM2YtYTBmMjM4NTFhN2ZhPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmRjZjE0ZjgxLTRjMWQtYmE0Ni1iMzk2LTI0MWNjZGY0NmM0YzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpkZWIzYTg4Yy1lOGFkLTk3NDItYTczYy1kM2IyNGVkZjY4MWM8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZGZjYTlmZmYtZjZkMC02OTQwLTk5OTItYzNjYjQ3OTU4ZGJjPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmUwODJjNjI1LWIzZDAtNTE0Zi1iZmUwLTAyNjY2N2Y5ODk4MzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDplMDhjZWE4ZS03NzNlLTc0NDQtYWRjMy02YjI2MmJjZDk1NWM8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZTI1NjFkMDktMWNlMi0wNjRjLWEwMGItMjNmMTE3MGM3MjZmPC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmUzMjFmZGY4LTY2OGQtMTFlNS05YTdhLWNhYjMzM2RlNDU0YzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDplNmIzYWQ5MC0xMWQ4LWNhNDAtODk0Yy0wZWEzMjRhYTNhYWI8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZThjMzRmNjMtZWVmOC1hMDRhLWE0NjMtOTliOTM3ZDY4MzY5PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmU5MjE5MzgxLTdmNmMtZWI0Zi04M2RmLWU5YjMwODg5Yjk1ZDwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDplOTc3ZWE0Yy00ZGVmLTExNzktOWY3Yi05M2MzNmEzZmEyYTg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZTliYTg2YWYtYWM1My0xMWU4LTkwMjEtZDJiNWNlZjcxM2U0PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmVjNmNkZDkzLTI1YTktMTFlNy1hN2NiLWU0MGNkODdkMmU5MTwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDplZTA4MGUwOS04ZDlkLWVkNDItYTAyNC0wMjBmYjQ0NjU1Njk8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6ZWY4NTAxMmYtYmMzZS0zZTQxLThkNjItYjU0ZDAyMTdkMDU3PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmYzYTQ1YTNlLWYxODAtOTg0Ni04NmM4LTRjMGY3Y2NhYTJlYzwvcmRmOmxpPiA8cmRmOmxpPmFkb2JlOmRvY2lkOnBob3Rvc2hvcDpmNjkyZGMzZC01MTE3LTg0NGYtYTQ3ZC1jMWUwZDg5YzZiMzg8L3JkZjpsaT4gPHJkZjpsaT5hZG9iZTpkb2NpZDpwaG90b3Nob3A6Zjk3MGM2MDMtY2FmMC0xMWU4LTlkOTAtYWNhYjZmMzY1ZjE2PC9yZGY6bGk+IDxyZGY6bGk+YWRvYmU6ZG9jaWQ6cGhvdG9zaG9wOmY5ZjI3N2I2LWFkY2MtZDI0My1hMTNjLTg0NzgwOWMyOTI4YTwvcmRmOmxpPiA8cmRmOmxpPnV1aWQ6MDg5QTRBN0QxM0E5RTYxMUEwRTk5RjBENkExQ0M2ODk8L3JkZjpsaT4gPHJkZjpsaT51dWlkOjQ3N0ZBOTRENTNCQ0U0MTFCN0EwRDBFNUQ1MEM3MTlGPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDowNUMwN0MwQzExRURFNjExOTk1OTgzMDY4MjE5OUU1QjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6MDgzQjU0QUYyQTc2RTAxMUJENTZBNkNCRTU4NDIyQjA8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjA5YjljOWY4LWMxNmMtN2E0Zi1iMDg0LTM2ZmRhODMyOTQxYjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6MWFlM2IwNjItYjM3Mi1jMzQyLTk2ZjYtM2M5NDc1MDRiNmE2PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDoyMjExMjJmMC1mNWE2LTcwNGItYTA0NS0zYzBlODUyMmVjYzA8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjI0MmNiYjU2LTQyOWUtNzA0ZC1hMzE2LTAyNDRhMGY2ODllNjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6MjYzQTkxREQxN0I3MTFFNEIyN0FFNjQ2MjFDNDI3OUQ8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjI4MDg0N0UzQzE3OTExRTVCQjhFQjZBNTI3NEFENkEyPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDoyZjRhMDQ5MS0yMDdlLTQxY2ItOTUxOC03NTJkODA3MjNiMTk8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjM0YzE3NjhkLWUxYjktNDZhMC05MTI2LTgyY2NjZDNlMjExNjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6MzgxMDlDRDYyOEMxMTFFQkJFQTVCMjY3QkVDNUNDQTY8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjNlZjk2NmJlLTllZGQtN2Q0Zi05NTIyLTBjYjMwMDM2YzAxNTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6NDRENkM0Nzk5REIzRTkxMUJBRkZEOEY4MUNDOTUzMDA8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjQ1ZGFjMDJiLTAxNTctNGE1NC05YTQ3LTRmMjhlNjI5Zjg1NjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6NTAzNmZiY2QtMTc1Mi0wMzQzLWFiZDItNGQ0OTE3NWIyMzNmPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo1OTExNzg0MS1iOGQyLWQ3NDQtYTI4ZC1mNzE1NjgyZjg5YTc8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjVDOUVDNTAyQUZEOUUzMTFCQzQ3OUEzM0E4NUEyQzI5PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo1YjlkM2RhOC1hOGZhLWM3NDAtYjViNS0zMjk3MjBjYWNhMTE8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjVlY2YyZWFkLWFiNTQtZTE0OC1iMzViLWNmYzA0MTg0NWFiZDwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6NjE4ODY0MTAtNzYxMi00MzliLTg5ZGEtODNmODUwZDgxMDcwPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo2MjU2NTIyYi0yNjM1LTUwNDgtYWJhZi1hMGFkMDFlZjk0OGY8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjY3NUFFRTZENTNCQjExRTlCNTUzRjgzQTRBNThCNzNEPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo2OTdENDk2NzYyMThFQjExOEI1NUYxMUE2ODg0QTZDNTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6NmUzOTZmOTAtM2Q2NS00MzYyLWFlZWMtMjVhMjAyMWJmODVkPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo3NTk1NjFGNEE3MEJFNjExOUQ2Nzk3OUQ1MzQzNEI1RTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6N0FERTIxNTM2N0JDRTExMUE3RERGRUE4RjFFQ0UwQzE8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjdDREUyMTUzNjdCQ0UxMTFBN0RERkVBOEYxRUNFMEMxPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo3YTE4Y2I2Ny03NDIyLWY3NGYtODg0YS1iMDYzMGYzY2U5ZTY8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjdlYjU4YTIxLWZiZGEtNDEwMi05NTVmLTNjMmVmYmQzYjkyZjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6ODA4MUI1ODhBRTQ5MTFFNTlERDNFMjBCNDNCNUI0QzQ8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjg3YjQ4MjVjLTdhYTktMDg0OC1iMjJiLWEwYTQwOTk1YjllNDwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6ODkyZWRjNzItM2QxYS0xYjQ1LWJiM2YtODZiYTVjMDlmMDgwPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo4OTk2N2JhMS1kYmNkLTQ3MDItYTU0Ni0yOTJmODlmZWJhMmU8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjg5Q0I2REMzNThEODExRTNBQjE1OEE1ODgyMUFFOURCPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo4Qzc5MjM4Q0FGOUFFNjExOUIxMUIzNkRFRkM2NThCMzwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6OGFkODRlZGYtZTlkOC05NjRkLWIwYzgtMWI2MDIxZmNiYWI5PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo4ZDkwNDIyYy0wNTdiLTRhYTktYWM1OC01NTI4NmI4NzQ4NzM8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjhkZmI3NDg0LTY0ZjYtNDA0ZS1hYjhlLWU4NjVkZTk2ZmNlOTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6OGUzYmFhZDMtOGFhZS00ZDViLWI1ZmItY2M2NWY2YTc3YjA1PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo4ZjgwZWVjMy03NTdlLTQwZjUtODlkMi1lMDk5MjM5NGU3Y2M8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOjhmOWE1NjdkLWFjZGItODk0MC1hMzEzLWJhYjA0MjIyNDYzYjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6OTQzYTg1MDItNjE5Yi00Yzc1LWIyMDAtMDgwNTdkZTU5NzQ5PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDo5YWI2NjVkYy02YTA4LTU1NDUtYTU2ZS02NGI1MTVlMGUwZTg8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOkE2QzEyMjVDRDhBQURGMTFCRTE3RUU5QkNCNkRGNkJFPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpDQjhDMUUxNDQ4QTlFOTExQjM5NkE3Mjk4RDQ2NThFNDwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6Q0Y0NTk0RjQxRkM1RTcxMTg0QzRFMTMwODc1NTRDNkY8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOkQwREU0NDEzMjMwQUU2MTFBMjRCQUQ4MzU3RkREQTkwPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpERjg4MDEyRDIzMjA2ODExODhDNkQzMDBDRTQ5MzU0ODwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6RTQ5RDEwQzU2N0ZEMTFFOTkxRjBFMTEwREFDRjU5M0M8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOkVGNTYwODg2ODgxQkUzMTE4NDk2OENGNURBRDQyQzI1PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpGQTdGMTE3NDA3MjA2ODExODA4M0VGRTJENEMyRjhBQTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6YTBlNTIxMmQtYjMyMC1mNTQxLWFhY2UtMmZlZjNkNDE2NDJiPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDphMmNjNzIyMS0zYTYyLTQ4MmYtYmUwMy0zZWU4NDNjMDM1MzA8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmE2NTk0N2E3LWNlOGEtNGE0OS05MzQ2LWIzOGQxYWIwYmYzZDwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6YTZmZTVmY2UtNmI1My1mNTQ0LWI1MzUtZmFkYzk3MDUyMTI5PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDphNzg0NWIzZC05ZTI0LWQwNDYtYjllMC0wNThjNThlYWU2YmQ8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmE5MmQ2YjE3LWFiMWItZTE0OS1iM2NlLWRmMzI5NDYwMjJjZDwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6YjYxYzY1ZmQtODI2ZS00ZjI3LThiMGUtMzBiYzUxYzM4MGFlPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpiYjdmOWFkNC1lYjc4LTQ5ZTEtODg0OS0wMThhODg4NGMxZTM8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmJjMDhiOTNkLTRjN2ItYzY0Yy04YjA4LWM5NjAzZTc5ZDRkZjwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6YmQ2YTM4OGMtODU0Ni1jOTQ1LTkzNjYtYTA1NGUyM2Q3M2NlPC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpjMDA2MWU0OC00NTMyLTZhNGEtYmYwZC03MTVjMzhhY2M5NjA8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmM4OThkYWVmLWE0NzAtNDlmYS1hYzUxLWNiMmIwOTAwNjViZTwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6Y2E0YTQ5NDktYjEyZS00MTMzLTljYzgtOTlhNmNiODE2ZDQ4PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpkMGIzNGYxYS04ZjcxLTg2NDEtODQ2OS0wNGVjYjVlZmY0OWE8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmQyM2JlOGJhLTkyMDAtNGYwMS05ZGRkLTI2ODk4OWIyNjg2MzwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6ZDg4OGZiMTktYjQ5YS1mZTRkLThmNzctNTY1ZWY1ZWI4OGQ3PC9yZGY6bGk+IDxyZGY6bGk+eG1wLmRpZDpkZWE0MTAwYy1iNDUxLWM2NDUtODczNy1mODhhMGEyMGJkYmI8L3JkZjpsaT4gPHJkZjpsaT54bXAuZGlkOmU1MWMwMmQ5LTNkNWQtNGEwNC1hZTgzLWY4NGM1ZDI4ZjEyNzwvcmRmOmxpPiA8cmRmOmxpPnhtcC5kaWQ6ZWU4NDA1MDMtOWE2Mi1iODQ1LTlmMTgtODJhMWFiODRlMGY1PC9yZGY6bGk+IDwvcmRmOkJhZz4gPC9waG90b3Nob3A6RG9jdW1lbnRBbmNlc3RvcnM+IDwvcmRmOkRlc2NyaXB0aW9uPiA8L3JkZjpSREY+IDwveDp4bXBtZXRhPiA8P3hwYWNrZXQgZW5kPSJyIj8+i9NSfAAASOhJREFUeJzt3Xe4bVdd9u/PSYEUQEoAKSJFQETKa0REFFARBUS69CYgSFGK9K4o0sUGIk2KCEqviq8FsSKI/gQpooAgvbcQUn5/jPCKGMgpe+8x51r3fV37OiEkez85Z++15nzmGN+x79RTTw0AAAAAluqw2QEAAAAA4BtRYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bAAgAAAGDRFFgAAAAALJoCCwAAAIBFU2ABAAAAsGgKLAAAAAAWTYEFAAAAwKIpsAAAAABYNAUWAAAAAIumwAIAAABg0RRYAAAAACyaAgsAAACARVNgAQAAALBoCiwAAAAAFk2BBQAAAMCiKbAAAAAAWDQFFgAAAACLpsACAAAAYNEUWAAAAAAsmgILAAAAgEVTYAEAAACwaAosAAAAABZNgQUAAADAoimwAAAAAFg0BRYAAAAAi6bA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'
