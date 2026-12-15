// LineEquipment.js — equipamentos da linha do vídeo, posicionados sobre uma esteira do VideoConveyor.
//   createMetalDetector(esteira, s)      portal "DETECTOR DE METAIS" com torre de luz
//   createCounterGate(esteira, s, txt)   portal vermelho com display (ex.: "96 produtos/hora")
//   createScaleDisplay(esteira, s, side) coluna com display "BALANÇA 12,48 kg"
//   createPaddle(esteira, s, side)       braço desviador laranja (anime com .setAngle(0..1))
//   createPopUp90({ from, to, side })    transferência pop-up 90°: fitas modulares + roletes que sobem (pop-up sorter)
//   createShoeSorter({ origin, diverts }) shoe sorter (lâminas com sapatas azuis) que desvia a 45° para +Z
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries as mergeRaw } from 'three/addons/utils/BufferGeometryUtils.js';
const mergeGeos = (list) => mergeRaw(list.map((g) => (g.index ? g.toNonIndexed() : g)));

const paint = (color, rough = 0.5) => new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: 0, clearcoat: 0.2, clearcoatRoughness: 0.4 });
const steel = new THREE.MeshStandardMaterial({ color: 0xc5c9cd, metalness: 1, roughness: 0.3 });
const black = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.4 });

function textTexture(lines, { w = 512, h = 160, bg = '#5b1414', fg = '#ffffff', font = 'bold 54px system-ui', glow = false } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 6; g.strokeRect(6, 6, w - 12, h - 12);
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (glow) { g.shadowColor = fg; g.shadowBlur = 12; }
  lines.forEach((ln, i) => { g.font = ln.font ?? font; g.fillText(ln.text ?? ln, w / 2, (h / (lines.length + 1)) * (i + 1)); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const frame = (conv, s, lateral = 0, y = null) => conv.userData.path.frameAt(s, lateral, y, new THREE.Matrix4(), true);
const place = (obj, m) => { m.decompose(obj.position, obj.quaternion, obj.scale); return obj; };
const shadow = (g) => { g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; }); return g; };

export function createMetalDetector(conv, s, { label = 'DETECTOR DE METAIS' } = {}) {
  const w = conv.userData.width, g = new THREE.Group(); g.name = 'detector-de-metais';
  const body = paint(0xb9bcc0, 0.45), open = { w: w + 0.08, h: 0.36 };
  const T = 0.16, depth = 0.55, totalW = open.w + 2 * T, yb = -0.22, yt = open.h + 0.5;
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
  add(new RoundedBoxGeometry(depth, yt - yb, T, 3, 0.02), body, 0, (yt + yb) / 2, open.w / 2 + T / 2);
  add(new RoundedBoxGeometry(depth, yt - yb, T, 3, 0.02), body, 0, (yt + yb) / 2, -open.w / 2 - T / 2);
  add(new RoundedBoxGeometry(depth, yt - open.h, totalW, 3, 0.02), body, 0, (yt + open.h) / 2, 0);
  add(new THREE.BoxGeometry(depth + 0.004, 0.012, open.w), black, 0, open.h - 0.006, 0);   // borda escura da abertura
  const sign = new THREE.MeshStandardMaterial({ map: textTexture([label], { font: 'bold 46px system-ui' }), roughness: 0.5 });
  for (const sx of [1, -1]) {
    const p = add(new THREE.PlaneGeometry(totalW * 0.86, 0.17), sign, sx * (depth / 2 + 0.002), yt - 0.16, 0);
    p.rotation.y = sx * Math.PI / 2;
  }
  // torre de luz verde/vermelha
  add(new THREE.CylinderGeometry(0.02, 0.02, 0.06, 16), steel, 0, yt + 0.03, 0);
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.06, 24), new THREE.MeshStandardMaterial({ color: 0x1fbf4a, emissive: 0x0c7a2c, emissiveIntensity: 1.2, roughness: 0.3 }), 0, yt + 0.09, 0);
  add(new THREE.CylinderGeometry(0.035, 0.035, 0.06, 24), new THREE.MeshStandardMaterial({ color: 0xd81f1f, emissive: 0x7a0c0c, emissiveIntensity: 0.6, roughness: 0.3 }), 0, yt + 0.15, 0);
  add(new THREE.CylinderGeometry(0.036, 0.036, 0.012, 24), black, 0, yt + 0.186, 0);
  return place(shadow(g), frame(conv, s));
}

export function createCounterGate(conv, s, { text = '96', sub = 'produtos/hora' } = {}) {
  const w = conv.userData.width, g = new THREE.Group(); g.name = 'portal-contador';
  const red = paint(0x9e1b1b, 0.42), half = w / 2 + 0.09, H = 0.62;
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
  for (const z of [half, -half]) add(new RoundedBoxGeometry(0.05, H + 0.2, 0.05, 2, 0.004), red, 0, H / 2 - 0.1, z);
  add(new RoundedBoxGeometry(0.05, 0.05, 2 * half + 0.05, 2, 0.004), red, 0, H, 0);
  const disp = new THREE.MeshStandardMaterial({ map: textTexture([{ text, font: 'bold 92px system-ui' }, { text: sub, font: '34px system-ui' }], { w: 384, h: 220, bg: '#16181c', fg: '#ffffff' }), roughness: 0.35 });
  add(new RoundedBoxGeometry(0.08, 0.26, 0.42, 2, 0.01), black, 0, H + 0.17, 0);
  for (const sx of [1, -1]) { const p = add(new THREE.PlaneGeometry(0.39, 0.23), disp, sx * 0.041, H + 0.17, 0); p.rotation.y = sx * Math.PI / 2; }
  // campo da cortina de luz sobre a lona
  const field = add(new THREE.PlaneGeometry(0.6, w), new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.28, depthWrite: false }), -0.05, 0.003, 0);
  field.rotation.x = -Math.PI / 2; field.castShadow = false;
  return place(shadow(g), frame(conv, s));
}

export function createScaleDisplay(conv, s, side = -1, { weight = '12,48 kg', status = 'APONTAMENTO OK' } = {}) {
  const w = conv.userData.width, g = new THREE.Group(); g.name = 'balanca-display';
  const path = conv.userData.path, top = path.topAt(s);
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
  add(new THREE.CylinderGeometry(0.16, 0.16, 0.015, 32), black, 0, 0.0075, 0);
  add(new RoundedBoxGeometry(0.07, 1.75, 0.07, 2, 0.006), black, 0, 0.875, 0);
  add(new RoundedBoxGeometry(0.5, 0.32, 0.09, 3, 0.015), black, 0, 1.78, 0);
  const tx = textTexture([{ text: 'BALANÇA', font: 'bold 34px monospace' }, { text: weight, font: 'bold 70px monospace' }, { text: status, font: '26px monospace' }], { w: 512, h: 320, bg: '#06140c', fg: '#3dffa0', glow: true });
  const scr = add(new THREE.PlaneGeometry(0.44, 0.27), new THREE.MeshStandardMaterial({ map: tx, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: 0.8, roughness: 0.2 }), 0, 1.78, 0.046);
  scr.castShadow = false;
  const m = path.frameAt(s, side * (w / 2 + 0.45), 0, new THREE.Matrix4());
  place(shadow(g), m);
  g.rotateY(-Math.PI / 2);   // tela voltada para quem vem pela linha (contra o fluxo)
  void top;
  return g;
}

// Desviador de rodinhas (pop-up wheel sorter): fileiras de rodas de PU entre os roletes, giradas `angle` graus
// para o lado `side` (+1 esquerda, -1 direita). Ficam abaixo dos roletes e sobem com .setPop(1) para desviar.
// Use numa esteira de roletes com rollerPitch ≥ 0,1 m (vão entre roletes para as rodas).
export function createWheelDivert(conv, { s0 = 0.1, s1 = null, angle = 30, side = -1, pitch = 0.1, rollerStart = 0.05 } = {}) {
  const w = conv.userData.width, path = conv.userData.path, L = conv.userData.length, g = new THREE.Group(); g.name = 'desviador-rodinhas';
  const wheel = new THREE.CylinderGeometry(0.022, 0.022, 0.014, 20); wheel.rotateX(Math.PI / 2);   // eixo lateral
  const hub = new THREE.CylinderGeometry(0.01, 0.01, 0.018, 12); hub.rotateX(Math.PI / 2);
  const bar = new THREE.BoxGeometry(0.012, 0.012, w - 0.04);
  const pu = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.75 }), alu = new THREE.MeshStandardMaterial({ color: 0xbfc4c9, metalness: 1, roughness: 0.35 });
  const rows = [];
  for (let s = rollerStart + pitch / 2; s <= (s1 ?? L - 0.1); s += pitch) if (s >= s0) rows.push(s);
  const perRow = Math.max(3, Math.floor((w - 0.06) / 0.09));
  const n = rows.length * perRow;
  const imW = new THREE.InstancedMesh(wheel, pu, n), imH = new THREE.InstancedMesh(hub, alu, n), imB = new THREE.InstancedMesh(bar, alu, rows.length);
  // roda gira em torno do eixo Z local e rola em X; rotY(-side·ângulo) aponta a rolagem para o lado da saída
  const yaw = new THREE.Matrix4().makeRotationY(-side * THREE.MathUtils.degToRad(angle));
  let i = 0;
  rows.forEach((s, r) => {
    imB.setMatrixAt(r, path.frameAt(s, 0, path.topAt(s) - 0.045, new THREE.Matrix4()));
    for (let k = 0; k < perRow; k++) {
      const lat = -w / 2 + 0.03 + (w - 0.06) * (k + 0.5) / perRow;
      const m = path.frameAt(s, lat, path.topAt(s) - 0.016, new THREE.Matrix4()).multiply(yaw);
      imW.setMatrixAt(i, m); imH.setMatrixAt(i, m); i++;
    }
  });
  for (const im of [imW, imH, imB]) { im.castShadow = im.receiveShadow = true; im.computeBoundingSphere(); g.add(im); }
  // cilindro pneumático que levanta o quadro de rodas
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.12, 16), alu);
  const sm = rows.length ? (rows[0] + rows[rows.length - 1]) / 2 : L / 2;
  cyl.position.setFromMatrixPosition(path.frameAt(sm, 0, path.topAt(sm) - 0.12)); g.add(cyl);
  let cur = 0;
  g.setPop = (k) => { cur = k; g.position.y = -0.03 * (1 - k); };   // abaixado = rodas 3 cm abaixo do topo dos roletes
  g.getPop = () => cur;
  g.setPop(0);
  return g;
}

// Guia diagonal de merge (como a barra laranja do vídeo): perfil de alumínio com face de UHMW laranja.
// Sem pontes sobre a lona (o usuário pediu para tirar). De (s0, lat0) até (s1, lat1) sobre `conv`.
export function createFunnelGuide(conv, s0, lat0, s1, lat1, { color = 0xc8641c } = {}) {
  const w = conv.userData.width, path = conv.userData.path, g = new THREE.Group(); g.name = 'guia-merge';
  const alu = new THREE.MeshStandardMaterial({ color: 0xc5c9cd, metalness: 1, roughness: 0.35 });
  const face = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
  const H = 0.05;                                                   // altura do centro da guia acima da lona
  const pt = (s, lat, dy) => new THREE.Vector3().setFromMatrixPosition(path.frameAt(s, lat, path.topAt(s) + dy));
  const A = pt(s0, lat0, H), B = pt(s1, lat1, H), d = B.clone().sub(A), len = d.length();
  const yaw = Math.atan2(-d.z, d.x);
  const bar = new THREE.Mesh(new RoundedBoxGeometry(len, 0.06, 0.025, 2, 0.005), face);
  bar.position.copy(A).add(B).multiplyScalar(0.5); bar.rotation.y = yaw; g.add(bar);
  const back = new THREE.Mesh(new THREE.BoxGeometry(len, 0.03, 0.012), alu);
  back.position.copy(bar.position).add(new THREE.Vector3(0, 0.035, 0)); back.rotation.y = yaw; g.add(back);
  // Fixação como no merge real: braços horizontais que saem da LATERAL da esteira até a guia, por fora do canal
  // das caixas (entre a guia e o perfil). Cada braço: coluna curta no perfil + braçadeira + haste inox.
  const inox = new THREE.MeshStandardMaterial({ color: 0xd0d4d8, metalness: 1, roughness: 0.28 });
  const sideSign = Math.sign((lat0 + lat1) / 2) || 1;
  for (const t of [0.2, 0.8]) {
    const s = s0 + (s1 - s0) * t, lat = lat0 + (lat1 - lat0) * t;
    const latF = sideSign * (w / 2 + 0.03);                         // sobre a aba do perfil
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.1, 12), inox);
    post.position.copy(pt(s, latF, 0.06)); g.add(post);
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.03), alu);
    clamp.position.copy(pt(s, latF, H + 0.035)); g.add(clamp);
    const P = pt(s, latF, H + 0.035), Q = pt(s, lat, H + 0.035), arm = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, P.distanceTo(Q), 12), inox);
    arm.position.copy(P).add(Q).multiplyScalar(0.5); arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), Q.clone().sub(P).normalize()); g.add(arm);
  }
  g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  return g;
}

export function createPaddle(conv, s, side = 1, { length = null, maxAngle = 42 } = {}) {
  const w = conv.userData.width, g = new THREE.Group(); g.name = 'braco-desviador';
  const L = length ?? w * 1.25;
  const add = (parent, geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; };
  const grey = paint(0x4c5057);
  add(g, new THREE.CylinderGeometry(0.035, 0.035, 0.32, 24), grey, 0, -0.05, 0);                     // coluna do pivô
  add(g, new RoundedBoxGeometry(0.16, 0.2, 0.14, 2, 0.012), grey, 0, -0.28, side * 0.03);              // atuador
  const arm = new THREE.Group(); arm.position.y = 0.07; g.add(arm);
  add(arm, new RoundedBoxGeometry(L, 0.11, 0.022, 2, 0.006), paint(0xe0641c, 0.4), L / 2, 0, 0);       // pá laranja
  add(arm, new THREE.BoxGeometry(L - 0.04, 0.09, 0.004), black, L / 2, 0, -side * 0.013);             // face de borracha
  const pose = frame(conv, s, side * (w / 2 + 0.07));
  place(shadow(g), pose);
  let cur = 0;
  g.setAngle = (k) => { cur = k; arm.rotation.y = side * THREE.MathUtils.degToRad(maxAngle) * k; };
  g.getAngle = () => cur;
  g.setAngle(0);
  return g;
}

// Transferência pop-up 90° (pop-up sorter): módulo próprio, no lugar de um trecho de esteira, de `from` a `to` ([x, z]).
// Três fitas modulares cinza correm no sentido do fluxo; nos vãos entre elas ficam roletes (eixo no sentido do fluxo)
// que SOBEM acima das fitas e levam a caixa a 90° para o lado `side` (+1 esquerda, -1 direita, na convenção do kit;
// 0 = bidirecional, as duas laterais rentes). No lado da saída a lateral fica rente ao topo para a caixa passar.
//   const pu = createPopUp90({ from: [-2.4, 1.8], to: [-3.6, 1.8], side: -1, kit });
//   no loop: pu.update(dt, velocidade); pu.setPop(0..1) (alvo; a subida é suave); pu.setDir(±1) muda o sentido dos roletes.
//   pu.userData: { length, width, height, side }  ·  pu.center() = [x, z] do meio do módulo.
export function createPopUp90({ from, to, width = 0.6, height = 0.85, side = -1, kit = null, colors = {} } = {}) {
  const C = { frame: 0x8e9296, lane: 0x7d8288, plate: 0xa2a6aa, roller: 0x2b2e33, ...colors };
  const dx = to[0] - from[0], dz = to[1] - from[1], L = Math.hypot(dx, dz), theta = Math.atan2(dz, dx);
  const g = new THREE.Group(); g.name = 'popup-90';
  g.position.set(from[0], 0, from[1]); g.rotation.y = -theta;     // local: X = fluxo, Z = esquerda, Y = cima
  const H = height, hw = width / 2;
  const frameM = paint(C.frame, 0.45), plateM = paint(C.plate, 0.5), dark = new THREE.MeshStandardMaterial({ color: 0x1d1f22, roughness: 0.8 });
  // rolete de PU: listras finas no sentido do eixo para ver o giro
  const rollerTex = (() => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 16; const x = c.getContext('2d');
    x.fillStyle = '#' + new THREE.Color(C.roller).getHexString(); x.fillRect(0, 0, 128, 16);
    for (let i = 0; i < 128; i += 16) { x.fillStyle = 'rgba(255,255,255,0.10)'; x.fillRect(i, 0, 3, 16); x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(i + 3, 0, 2, 16); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  })();
  const rollerM = new THREE.MeshStandardMaterial({ map: rollerTex, roughness: 0.42, metalness: 0.05 });
  const add = (geo, mat, x, y, z, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };
  const boxG = (sx, sy, sz, r = 0) => (r > 0 ? new RoundedBoxGeometry(sx, sy, sz, 2, r) : new THREE.BoxGeometry(sx, sy, sz));

  // fita modular cinza (fileiras de 1", juntas escuras e furinhos) — textura animada no sentido do fluxo
  const tex = (() => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128; const x = c.getContext('2d');
    const base = '#' + new THREE.Color(C.lane).getHexString();
    x.fillStyle = base; x.fillRect(0, 0, 128, 128);
    for (let r = 0; r < 2; r++) {
      const y0 = r * 64;
      x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillRect(0, y0, 128, 3);              // junta entre módulos
      x.fillStyle = 'rgba(255,255,255,0.18)'; x.fillRect(0, y0 + 3, 128, 2);
      for (let k = 0; k < 8; k++) { x.fillStyle = 'rgba(0,0,0,0.28)'; x.fillRect(8 + k * 16 + (r ? 8 : 0) - 3, y0 + 28, 6, 10); }
      for (let k = 0; k < 4; k++) { x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(k * 32 + (r ? 16 : 0), y0 + 3, 4, 14); }   // dentes da articulação
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  })();
  // a mesma fita girada 90° para a volta nas rodas dentadas (fileiras ao longo da circunferência)
  const texNose = (() => {
    const src = tex.image, c = document.createElement('canvas'); c.width = src.height; c.height = src.width; const x = c.getContext('2d');
    x.translate(c.width / 2, c.height / 2); x.rotate(Math.PI / 2); x.drawImage(src, -src.width / 2, -src.height / 2);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  })();
  // corte transversal: placa | vão | fita | vão | fita | vão | fita | vão | placa
  const laneW = 0.1, slotW = (width - 0.06 - 3 * laneW) / 4;
  const lanes = [-1, 0, 1].map((k) => k * (laneW + slotW));
  const slots = [-1.5, -0.5, 0.5, 1.5].map((k) => k * (laneW + slotW));
  const R = 0.032, x0 = 0.04, x1 = L - 0.04;                       // raio das rodas dentadas das fitas
  const laneTex = [];
  for (const z of lanes) {
    const t = tex.clone(); t.repeat.set(laneW / 0.0508, (x1 - x0) / 0.0508); laneTex.push(t);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(laneW, x1 - x0), new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 }));
    top.rotation.set(-Math.PI / 2, 0, Math.PI / 2); top.position.set((x0 + x1) / 2, H, z); top.receiveShadow = true; g.add(top);
    const tN = texNose.clone(); tN.repeat.set((Math.PI * R) / 0.0508, laneW / 0.0508); laneTex.push(tN);
    const noseM = new THREE.MeshStandardMaterial({ map: tN, roughness: 0.5 });
    for (const [x, a] of [[x1, 0], [x0, Math.PI]]) {  // volta da fita na roda dentada (meia-cana)
      const n = add(new THREE.CylinderGeometry(R, R, laneW, 32, 1, true, a, Math.PI), noseM, x, H - R, z);
      n.rotation.x = Math.PI / 2;
    }
    add(boxG(x1 - x0, 0.004, laneW), dark, (x0 + x1) / 2, H - 2 * R, z);   // retorno
  }
  // eixos das rodas dentadas
  for (const x of [x0, x1]) { const e = add(new THREE.CylinderGeometry(0.012, 0.012, width + 0.06, 12), steel, x, H - R, 0); e.rotation.x = Math.PI / 2; }
  // placas de borda e pontes sobre os vãos (dividem os vãos em janelas, como no módulo real)
  for (const s of [1, -1]) add(boxG(L, 0.006, 0.03, 0.002), plateM, L / 2, H - 0.004, s * (hw - 0.015));
  const nWin = Math.max(2, Math.round((L - 0.12) / 0.3)), winL = (L - 0.12 - (nWin - 1) * 0.05) / nWin;
  const wins = Array.from({ length: nWin }, (_, i) => 0.06 + i * (winL + 0.05) + winL / 2);
  // roletes só no meio: as janelas das pontas ficam sem rolete e as do meio viram UMA janela com um rolete inteiro
  const midA = nWin >= 3 ? 0.06 + (winL + 0.05) : L * 0.25, midB = nWin >= 3 ? 0.06 + (nWin - 1) * (winL + 0.05) - 0.05 : L * 0.75;
  for (const z of slots) {
    for (let i = 0; i <= nWin; i++) {
      if (nWin >= 3 ? i >= 2 && i <= nWin - 2 : false) continue;   // sem ponte no meio da janela central
      const xb = i === 0 ? 0.03 : i === nWin ? L - 0.03 : 0.06 + i * (winL + 0.05) - 0.025;
      add(boxG(i === 0 || i === nWin ? 0.06 : 0.05, 0.006, slotW + 0.012, 0.002), plateM, xb, H - 0.004, z);
    }
  }
  // fundo escuro dos vãos e caixa interna
  add(boxG(L, 0.004, width), dark, L / 2, H - 0.11, 0);
  // roletes de transferência (sobem juntos num quadro)
  const lift = new THREE.Group(); g.add(lift);
  const rollerR = Math.min(0.024, slotW / 2 - 0.004), rollers = [];
  const rh = (midB - midA - 0.02) / 2, ch = 0.004;   // rolete torneado com cantos arredondados (eixo no sentido do fluxo)
  const prof = [[0.0001, -rh], [rollerR - ch, -rh], [rollerR - ch * 0.3, -rh + ch * 0.3], [rollerR, -rh + ch], [rollerR, rh - ch], [rollerR - ch * 0.3, rh - ch * 0.3], [rollerR - ch, rh], [0.0001, rh]];
  const rGeo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 40); rGeo.rotateZ(Math.PI / 2);
  const capGeo = new THREE.CylinderGeometry(0.008, 0.008, midB - midA + 0.01, 8); capGeo.rotateZ(Math.PI / 2);
  const xm = (midA + midB) / 2;
  for (const z of slots) {
    const r = add(rGeo, rollerM, xm, H + 0.012 - rollerR, z, lift); rollers.push(r);
    add(capGeo, steel, xm, H + 0.012 - rollerR, z, lift);
  }
  for (const x of [midA + 0.03, midB - 0.03]) add(boxG(0.03, 0.03, width - 0.06), steel, x, H + 0.012 - 2 * rollerR - 0.03, 0, lift);   // travessa do quadro
  // cilindros pneumáticos que levantam o quadro
  for (const x of [L * 0.3, L * 0.7]) {
    add(new THREE.CylinderGeometry(0.022, 0.022, 0.1, 16), steel, x, H - 0.17, 0);
    add(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 10), steel, x, H - 0.1, 0, lift);
  }
  // laterais em chapa dobrada: no lado da saída ficam rentes; no outro, sobem com aba (como na foto do módulo)
  for (const s of [1, -1]) {
    const exit = side === 0 || s === side, top = exit ? H - 0.006 : H + 0.035, bot = H - 0.21, z = s * (hw + 0.004);
    add(boxG(L, top - bot, 0.004), frameM, L / 2, (top + bot) / 2, z);
    add(boxG(L, 0.004, 0.03), frameM, L / 2, bot + 0.002, s * (hw - 0.011));                     // dobra inferior
    if (!exit) { const lip = add(boxG(L, 0.004, 0.035), frameM, L / 2, top, s * (hw - 0.012)); lip.rotation.x = s * 0.35; }
    for (const x of [0.2, L / 2, L - 0.2]) {                                                       // trincos pretos
      add(boxG(0.04, 0.07, 0.018, 0.006), black, x, H - 0.1, s * (hw + 0.013));
      add(boxG(0.06, 0.014, 0.01, 0.004), black, x, H - 0.1, s * (hw + 0.026));
    }
  }
  // motorredutor das fitas, na cabeceira, do lado oposto à saída
  const ms = side === 0 ? 1 : -side;
  add(boxG(0.2, 0.16, 0.16, 0.012), frameM, L - 0.12, H - 0.15, ms * (hw + 0.09));
  { const m = add(new THREE.CylinderGeometry(0.055, 0.055, 0.16, 24), paint(0x3d4146), L - 0.12, H - 0.15, ms * (hw + 0.25)); m.rotation.x = Math.PI / 2; }
  // pernas em H com sapatas niveladoras
  for (const x of [0.12, L - 0.12]) {
    for (const s of [1, -1]) {
      add(boxG(0.05, bot0(H) - 0.1, 0.05, 0.003), frameM, x, (bot0(H) + 0.1) / 2, s * (hw - 0.03));
      if (kit?.parts.foot) for (const p of kit.parts.foot) { const f = new THREE.Mesh(p.geometry, p.material); f.position.set(x, 0, s * (hw - 0.03)); f.castShadow = true; g.add(f); }
      else add(new THREE.CylinderGeometry(0.03, 0.035, 0.1, 16), steel, x, 0.05, s * (hw - 0.03));
    }
    add(boxG(0.04, 0.04, width - 0.06, 0.003), frameM, x, 0.25, 0);
  }
  function bot0(h) { return h - 0.21; }

  let cur = 0, target = 0, dir = side === 0 ? -1 : side;
  g.userData = { length: L, width, height: H, side, speed: 0.5 };
  g.setPop = (k) => { target = k; };
  g.getPop = () => cur;
  g.setDir = (d) => { dir = Math.sign(d) || dir; };
  g.center = () => [from[0] + dx / 2, from[1] + dz / 2];
  g.update = (dt, speed = g.userData.speed) => {
    // fitas andam no sentido do fluxo (+X local): em cima e na volta das rodas dentadas
    const d = (speed * dt) / 0.0508;
    laneTex.forEach((t, i) => { if (i % 2 === 0) t.offset.y = (t.offset.y + d) % 1; else t.offset.x = (t.offset.x + d) % 1; });
    cur += (target - cur) * Math.min(1, dt * 10);
    lift.position.y = -0.03 * (1 - cur);                              // abaixado = roletes 3 cm abaixo das fitas
    const w = cur > 0.5 ? (speed * dt) / rollerR : 0;
    for (const r of rollers) r.rotation.x -= dir * w;
  };
  g.update(0);
  return g;
}


// Shoe sorter com desvio a 45° (lâminas de alumínio numa corrente; cada lâmina tem uma sapata azul que desliza nela).
// Fluxo em +X a partir de `origin` ([x, z], ponto da cauda no eixo); sapatas em casa no lado −Z; desvios para +Z.
// Na chave desviadora (em cada x de `diverts`, medido a partir da cauda) o pino da sapata entra no trilho diagonal
// de 45° e a fileira de sapatas empurra a caixa; por baixo, um trilho de retorno leva as sapatas de volta para casa.
//   const ss = createShoeSorter({ origin: [9, 4], length: 4.2, width: 0.6, diverts: [0.9, 2.5], kit });
//   no loop: ss.update(dt, velocidade, itens)   itens = [{ x, dest, half }] (x do centro em coordenadas do MUNDO,
//            dest = índice do desvio, half = meias medidas [comprimento, altura, largura]) das caixas sobre o sorter
//   ss.divertPoints(k, halfW) → { points, radius }: traçado (mundo) do centro da caixa: reto e depois a diagonal 45°
//   ss.spurPoints(k, comprimento) → [[x, z], [x, z]] da saída (correias com miterStart: ss.face) · ss.face = { point, dir }
//   ss.setOpacity(a) deixa a carenagem transparente para ver os trilhos, os pinos e a volta das sapatas.
//   angle (graus, padrão 45): ângulo do trilho diagonal; 30° serve no lugar de um sorter de rodinhas de 30°.
export function createShoeSorter({ origin = [0, 0], length = 4.2, width = 0.6, height = 0.85, diverts = [0.9, 2.5], angle = 45, kit = null } = {}) {
  const [OX, OZ] = origin, LS = length, SLAT_L = width, YT = height, XDIV = diverts;
  const TH = (Math.min(80, Math.max(10, angle)) * Math.PI) / 180, KT = Math.tan(TH), SN = Math.sin(TH), CS = Math.cos(TH);
  const PITCH = 0.075, SLAT_W = 0.054, SLAT_H = 0.028, RS = 0.12, YC = YT - SLAT_H / 2, YSP = YC - RS, NOSE = 0.046;
  const Z_HOME = -SLAT_L / 2 + 0.056, Z_FAR = SLAT_L / 2 - 0.056, SPAN = Z_FAR - Z_HOME, FACE = SLAT_L / 2 + 0.065;
  const XRET = LS - 0.55, PERIM = 2 * LS + 2 * Math.PI * RS, N = Math.round(PERIM / PITCH), STEP = PERIM / N, GAP = 0.012;
  // rampa no ângulo TH (z = u·tan) com arcos de concordância (raio r) nas duas pontas: z(u) de 0 até span
  const RUN = SPAN / KT;
  const ramp = (u, span = SPAN, r = 0.18) => {
    const t = r * Math.tan(TH / 2), a = t * CS, ue = span / KT;
    if (u <= -t) return 0;
    if (u < a) return r - Math.sqrt(Math.max(0, r * r - (u + t) ** 2));
    if (u <= ue - a) return u * KT;
    if (u < ue + t) return span - r + Math.sqrt(Math.max(0, r * r - (u - ue - t) ** 2));
    return span;
  };
  const wallZ = (k, x) => Z_HOME + ramp(x - XDIV[k]);
  const retZ = (x) => Z_FAR - ramp(XRET - x);

  const g = new THREE.Group(); g.name = 'shoe-sorter'; g.position.set(OX, 0, OZ);
  const M = {
    panel: new THREE.MeshPhysicalMaterial({ color: 0x8d9195, roughness: 0.42, metalness: 0.15, clearcoat: 0.35, clearcoatRoughness: 0.35 }),
    inner: new THREE.MeshStandardMaterial({ color: 0x3a3e43, roughness: 0.55 }),
    frame: new THREE.MeshPhysicalMaterial({ color: 0x7e8286, roughness: 0.5, metalness: 0.1, clearcoat: 0.2, clearcoatRoughness: 0.4 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x24272b, roughness: 0.55 }),
    track: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.9, roughness: 0.35 }),
    uhmw: new THREE.MeshStandardMaterial({ color: 0xf1f1ec, roughness: 0.55 }),
    chain: new THREE.MeshStandardMaterial({ color: 0xf3f3ef, roughness: 0.45 }),
    shoe: new THREE.MeshPhysicalMaterial({ color: 0x0a5fc8, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35 }),
    pad: new THREE.MeshStandardMaterial({ color: 0x0f4f93, roughness: 0.7 }),
    pin: new THREE.MeshStandardMaterial({ color: 0x2c2f33, metalness: 0.6, roughness: 0.35 }),
    orange: new THREE.MeshPhysicalMaterial({ color: 0xe36c12, roughness: 0.45, clearcoat: 0.3 }),
  };
  M.slat = new THREE.MeshPhysicalMaterial({ color: 0xe9ebec, metalness: 0.35, roughness: 0.34, clearcoat: 0.15, bumpScale: 0.6, bumpMap: (() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 512; const x = c.getContext('2d');
    x.fillStyle = '#808080'; x.fillRect(0, 0, 64, 512);
    for (let i = 0; i < 64; i += 8) { x.fillStyle = '#4a4a4a'; x.fillRect(i, 0, 2, 512); x.fillStyle = '#a8a8a8'; x.fillRect(i + 2, 0, 1, 512); }
    for (let i = 0; i < 1200; i++) { x.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,255,255'},${Math.random() * 0.03})`; x.fillRect(Math.random() * 64, Math.random() * 512, 1, 6 + Math.random() * 30); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  })() });
  const COVER = [M.panel, M.inner];
  const mesh = (geo, mat, x = 0, y = 0, z = 0, parent = g) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };
  const box = (sx, sy, sz, mat, x, y, z, r = 0, parent = g) => mesh(r > 0 ? new RoundedBoxGeometry(sx, sy, sz, 2, r) : new THREE.BoxGeometry(sx, sy, sz), mat, x, y, z, parent);

  // ---- peças em movimento: lâmina, sapata (corpo + almofada), pino, elo da corrente
  const slatGeo = (() => {
    const w = SLAT_W / 2, h = SLAT_H / 2, sh = new THREE.Shape();
    sh.moveTo(-w + 0.004, h); sh.lineTo(w - 0.004, h); sh.quadraticCurveTo(w, h, w, h - 0.004);
    sh.lineTo(w, h - 0.009); sh.lineTo(w - 0.004, h - 0.011); sh.lineTo(w - 0.004, -h + 0.008);
    sh.lineTo(w - 0.01, -h); sh.lineTo(-w + 0.01, -h); sh.lineTo(-w + 0.004, -h + 0.008);
    sh.lineTo(-w + 0.004, h - 0.011); sh.lineTo(-w, h - 0.009); sh.lineTo(-w, h - 0.004); sh.quadraticCurveTo(-w, h, -w + 0.004, h);
    const hole = new THREE.Path(); hole.moveTo(-w + 0.012, -h + 0.006); hole.lineTo(w - 0.012, -h + 0.006); hole.lineTo(w - 0.012, h - 0.008); hole.lineTo(-w + 0.012, h - 0.008); hole.lineTo(-w + 0.012, -h + 0.006);
    sh.holes.push(hole);
    const geo = new THREE.ExtrudeGeometry(sh, { depth: SLAT_L, bevelEnabled: false, curveSegments: 3 }); geo.translate(0, 0, -SLAT_L / 2);
    const p = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + w) / 0.064, p.getZ(i) * 2);
    geo.computeVertexNormals(); return geo;
  })();
  const shoeW = 0.0335, L0 = -0.046, ch = 0.02;
  const shoeGeo = (() => {
    const plan = new THREE.Shape();
    plan.moveTo(-shoeW, L0); plan.lineTo(shoeW, L0); plan.lineTo(shoeW, NOSE - ch); plan.lineTo(shoeW - ch * 0.9, NOSE); plan.lineTo(-shoeW + ch * 0.9, NOSE); plan.lineTo(-shoeW, NOSE - ch); plan.lineTo(-shoeW, L0);
    const body = new THREE.ExtrudeGeometry(plan, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 3, curveSegments: 4 });
    body.rotateX(-Math.PI / 2); body.rotateY(Math.PI); body.translate(0, 0.006, 0); body.computeVertexNormals();
    return mergeGeos([body, new THREE.BoxGeometry(0.006, 0.03, 0.085).translate(shoeW - 0.0015, -0.012, 0), new THREE.BoxGeometry(0.006, 0.03, 0.085).translate(-shoeW + 0.0015, -0.012, 0)]);
  })();
  const padGeo = (() => {
    const a = shoeW - ch * 0.9 - 0.003, sh = new THREE.Shape(); sh.moveTo(-a, 0); sh.lineTo(a, 0); sh.lineTo(a, 0.022); sh.lineTo(-a, 0.022);
    return new THREE.ExtrudeGeometry(sh, { depth: 0.004, bevelEnabled: false }).translate(0, 0.011, NOSE + 0.0025);
  })();
  const pinGeo = mergeGeos([new THREE.CylinderGeometry(0.006, 0.006, 0.05, 12).translate(0, -0.03, 0), new THREE.CylinderGeometry(0.014, 0.014, 0.012, 18).translate(0, -0.058, 0)])
    .translate(SLAT_W / 2 + (PITCH - SLAT_W) / 2, -SLAT_H, 0);
  const linkGeo = mergeGeos([new RoundedBoxGeometry(PITCH * 0.9, 0.036, 0.022, 2, 0.006).translate(0, -0.006, 0), new THREE.CylinderGeometry(0.009, 0.009, 0.03, 14).rotateX(Math.PI / 2).translate(PITCH / 2, -0.01, 0)]);
  const ims = [[slatGeo, M.slat, N], [shoeGeo, M.shoe, N], [padGeo, M.pad, N], [pinGeo, M.pin, N], [linkGeo, M.chain, 2 * N]].map(([geo, mat, n]) => {
    const im = new THREE.InstancedMesh(geo, mat, n); im.castShadow = im.receiveShadow = true; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.frustumCulled = false; g.add(im); return im;
  });
  const [slatIM, shoeIM, padIM, pinIM, linkIM] = ims;
  const slats = Array.from({ length: N }, (_, i) => ({ u: i * STEP, div: -1, z: Z_HOME }));

  // ---- estrutura fixa
  const yPanTop = YT - 0.004, yPanBot = YT - 0.4, PT = 0.004, X0 = -0.17, X1 = LS + 0.17;
  for (const s of [1, -1]) {
    box(X1 - X0, yPanTop - yPanBot, PT, M.panel, (X0 + X1) / 2, (yPanTop + yPanBot) / 2, s * (FACE - PT / 2));
    box(X1 - X0, PT, 0.05, M.panel, (X0 + X1) / 2, yPanTop - PT / 2, s * (FACE - 0.025));
    box(X1 - X0, 0.02, PT, M.panel, (X0 + X1) / 2, yPanBot + 0.01, s * (FACE + 0.002));
    box(LS, 0.012, 0.03, M.uhmw, LS / 2, YT - SLAT_H - 0.026, s * (SLAT_L / 2 + 0.017));
    box(LS + 0.2, 0.09, 0.004, M.inner, LS / 2, YT - 0.1, s * (SLAT_L / 2 + 0.04));
  }
  for (const x of [X0, X1]) box(PT, (YSP - RS - 0.06) - yPanBot, 2 * FACE, M.panel, x, (YSP - RS - 0.06 + yPanBot) / 2, 0);
  box(X1 - X0, PT, 2 * FACE, M.panel, (X0 + X1) / 2, yPanBot + PT / 2, 0);
  const sprockets = [];
  for (const x of [0, LS]) {
    mesh(new THREE.CylinderGeometry(0.02, 0.02, 2 * FACE + 0.04, 16).rotateX(Math.PI / 2), steel, x, YSP, 0);
    for (const s of [1, -1]) {
      sprockets.push(mesh(new THREE.CylinderGeometry(RS - 0.012, RS - 0.012, 0.024, 24).rotateX(Math.PI / 2), M.dark, x, YSP, s * (SLAT_L / 2 + 0.017)));
      mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.02, 20).rotateX(Math.PI / 2), steel, x, YSP, s * (FACE + 0.01));
    }
  }
  // trilhos-guia dos pinos (em U, trechos curtos emendados)
  const yTrack = YC - SLAT_H / 2 - 0.058 - 0.012, yRet = YC - 2 * RS + SLAT_H / 2 + 0.058 + 0.012;
  const track = (fz, x0, x1, y) => {
    const parts = [];
    for (let x = x0; x < x1 - 1e-6; x += 0.03) {
      const xb = Math.min(x1, x + 0.03), za = fz(x), zb = fz(xb), len = Math.hypot(xb - x, zb - za) + 0.002, ang = Math.atan2(zb - za, xb - x);
      for (const [w, h, dz, dy] of [[0.036, 0.004, 0, -0.01], [0.004, 0.022, 0.016, 0], [0.004, 0.022, -0.016, 0]])
        parts.push(new THREE.BoxGeometry(len, h, w).translate(0, dy, dz).rotateY(-ang).translate((x + xb) / 2, y, (za + zb) / 2));
    }
    mesh(mergeGeos(parts), M.track);
  };
  track(() => Z_HOME, 0.05, LS - 0.05, yTrack);
  track(() => Z_FAR, XDIV[0] + Math.max(0.5, RUN), LS - 0.05, yTrack);
  XDIV.forEach((xd, k) => track((x) => wallZ(k, x), xd - 0.1, xd + RUN + 0.25, yTrack));
  track(retZ, XRET - RUN - 0.25, XRET + 0.1, yRet);
  track(() => Z_HOME, 0.05, XRET - RUN, yRet);
  track(() => Z_FAR, XRET - 0.2, LS - 0.05, yRet);
  // chaves desviadoras: atuador + lâmina laranja que vira + LED
  const switches = XDIV.map((x) => {
    const sw = new THREE.Group(); sw.position.set(x - 0.12, yTrack - 0.018, Z_HOME); g.add(sw);
    box(0.16, 0.05, 0.07, M.dark, -0.05, -0.04, -0.03, 0.006, sw);
    box(0.05, 0.03, 0.03, steel, 0.05, -0.04, -0.03, 0.004, sw);
    const pivot = new THREE.Group(); pivot.position.set(0.02, 0.012, 0); sw.add(pivot);
    box(0.16, 0.014, 0.01, M.orange, 0.08, 0, 0, 0.003, pivot);
    const led = mesh(new THREE.SphereGeometry(0.008, 12, 8), new THREE.MeshStandardMaterial({ color: 0x2bd46a, emissive: 0x18c058, emissiveIntensity: 0 }), -0.12, -0.01, -0.07, sw);
    return { pivot, led, t: 0, a: 0 };
  });
  // pernas em H com sapatas niveladoras
  for (const x of [0.35, LS / 2, LS - 0.35]) {
    for (const s of [1, -1]) {
      const z = s * (FACE - 0.07);
      box(0.06, yPanBot - 0.1, 0.06, M.frame, x, (yPanBot + 0.1) / 2, z, 0.004);
      box(0.12, 0.008, 0.12, M.frame, x, 0.1, z);
      if (kit?.parts.foot) for (const p of kit.parts.foot) { const f = new THREE.Mesh(p.geometry, p.material); f.position.set(x, 0, z); f.castShadow = true; g.add(f); }
      else mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.1, 16), steel, x, 0.05, z);
    }
    box(0.048, 0.048, 2 * (FACE - 0.07), M.frame, x, 0.17, 0, 0.004);
  }
  for (const s of [1, -1]) box(LS - 0.7, 0.042, 0.042, M.frame, LS / 2, 0.17, s * (FACE - 0.07), 0.004);
  // acionamento com grelha, armário elétrico, conector e trincos — lado de casa (−Z), como na foto
  {
    const zs = -1, d = new THREE.Group(); d.position.set(LS + 0.02, YSP, zs * (FACE + 0.15)); g.add(d);
    box(0.42, 0.28, 0.27, M.panel, 0, 0, 0, 0.012, d);
    for (let i = 0; i < 9; i++) box(0.006, 0.18, 0.012, M.dark, -0.12 + i * 0.03, 0, -0.14, 0.002, d);
    for (let i = 0; i < 9; i++) box(0.006, 0.18, 0.012, M.dark, 0.215, 0, -0.12 + i * 0.03, 0.002, d).rotation.y = Math.PI / 2;
    box(0.04, 0.3, 0.3, M.frame, -0.23, 0, 0.0, 0.004, d);
    const c = new THREE.Group(); c.position.set(LS - 0.9, YT - 0.3, zs * (FACE + 0.1)); g.add(c);
    box(0.4, 0.5, 0.18, M.panel, 0, 0, 0, 0.01, c);
    box(0.38, 0.48, 0.006, M.panel, 0, 0, zs * 0.092, 0.003, c);
    box(0.016, 0.07, 0.02, black, 0.15, -0.02, zs * 0.1, 0.004, c);
    box(0.06, 0.012, 0.012, black, 0.15, 0.03, zs * 0.11, 0.003, c);
    for (const x of [-0.1, 0, 0.1]) mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.025, 12), black, x, -0.26, 0, c);
    mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 24).rotateX(Math.PI / 2), steel, LS - 0.25, YT - 0.25, zs * (FACE + 0.015));
    for (let x = 0.8; x < LS - 1.1; x += 1.0) {
      box(0.05, 0.1, 0.022, black, x, YT - 0.27, zs * (FACE + 0.011), 0.008);
      box(0.08, 0.02, 0.012, black, x, YT - 0.27, zs * (FACE + 0.026), 0.005);
    }
  }

  // ---- animação
  const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _one = new THREE.Vector3(1, 1, 1);
  const mS = new THREE.Matrix4(), mT = new THREE.Matrix4();
  const pose = (u) => {
    let x, y, a;
    if (u < LS) { x = u; y = YC; a = 0; }
    else if (u < LS + Math.PI * RS) { const t = (u - LS) / RS; x = LS + RS * Math.sin(t); y = YSP + RS * Math.cos(t); a = -t; }
    else if (u < 2 * LS + Math.PI * RS) { x = LS - (u - LS - Math.PI * RS); y = YSP - RS; a = -Math.PI; }
    else { const t = (u - 2 * LS - Math.PI * RS) / RS; x = -RS * Math.sin(t); y = YSP - RS * Math.cos(t); a = -Math.PI - t; }
    _p.set(x, y, 0); _q.setFromEuler(_e.set(0, 0, a)); mS.compose(_p, _q, _one);
    return { x, top: u < LS, bottom: u >= LS + Math.PI * RS && u < 2 * LS + Math.PI * RS };
  };
  // faixa (relativa ao centro da caixa) das lâminas cujas sapatas empurram: da quina da frente, que encosta primeiro,
  // até o trecho da face que fica apoiado na fileira quando a caixa já virou 45°
  const window_ = (half) => { const hl = half[0], off = NOSE + half[2] + GAP; return [(off - hl) * Math.min(SN, CS) - 0.02, Math.max(hl, (off + hl) * Math.max(SN, CS)) + 0.05]; };
  g.update = (dt, speed = 0.5, items = []) => {
    const du = speed * dt;
    for (let i = 0; i < N; i++) {
      const sl = slats[i], uOld = sl.u;
      sl.u = (sl.u + du) % PERIM;
      if (sl.u < uOld) sl.div = -1;
      const info = pose(sl.u);
      if (info.top) {
        if (sl.div < 0) for (let k = 0; k < XDIV.length && sl.div < 0; k++) {
          if (!(uOld < XDIV[k] && sl.u >= XDIV[k])) continue;
          for (const it of items) {
            if (it.dest !== k) continue;
            const r = XDIV[k] - (it.x - OX), [r0, r1] = window_(it.half);
            if (r >= r0 && r <= r1) { sl.div = k; switches[k].t = 0.25; break; }
          }
        }
        sl.z = sl.div >= 0 ? Math.min(Z_FAR, wallZ(sl.div, info.x)) : Z_HOME;
      } else if (info.bottom) sl.z = sl.div >= 0 ? retZ(info.x) : Z_HOME;
      else sl.z = sl.div >= 0 && info.x > LS / 2 ? Z_FAR : Z_HOME;
      slatIM.setMatrixAt(i, mS);
      mT.makeTranslation(0, SLAT_H / 2, sl.z).premultiply(mS);
      shoeIM.setMatrixAt(i, mT); padIM.setMatrixAt(i, mT); pinIM.setMatrixAt(i, mT);
      for (const s of [0, 1]) { mT.makeTranslation(0, 0, (s ? 1 : -1) * (SLAT_L / 2 + 0.017)).premultiply(mS); linkIM.setMatrixAt(2 * i + s, mT); }
    }
    for (const im of ims) im.instanceMatrix.needsUpdate = true;
    for (const sw of switches) {
      sw.t = Math.max(0, sw.t - dt); sw.a += ((sw.t > 0 ? 1 : 0) - sw.a) * Math.min(1, dt * 14);
      sw.pivot.rotation.y = -sw.a * 0.55; sw.led.material.emissiveIntensity = sw.a * 2.5;
    }
    for (const sp of sprockets) sp.rotation.z -= du / RS;
  };
  // traçado (mundo) do centro da caixa no desvio k: reto no eixo, encosta na fileira de sapatas e segue no ângulo TH
  const OFF_STD = NOSE + 0.16 + GAP;
  const diagX = (k, z, off = OFF_STD) => XDIV[k] + (z - Z_HOME) / KT - off / SN;
  g.divertPoints = (k, halfW) => {
    const off = NOSE + halfW + GAP, xc = diagX(k, 0, off), xEnd = diagX(k, FACE + 0.02);
    const zEnd = Z_HOME + (xEnd - XDIV[k]) * KT + off / CS;
    return { points: [[OX - 0.2, OZ], [OX + xc, OZ], [OX + xEnd, OZ + zEnd]], radius: 0.32 };
  };
  g.spurPoints = (k, len = 0.75) => {
    const zA = FACE - 0.32, zB = FACE + len;
    return [[OX + diagX(k, zA), OZ + zA], [OX + diagX(k, zB), OZ + zB]];
  };
  g.face = { point: [0, OZ + FACE], dir: [1, 0] };
  g.setOpacity = (a) => { for (const m of COVER) { m.transparent = a < 0.999; m.opacity = a; m.depthWrite = a > 0.5; m.needsUpdate = true; } };
  g.userData = { length: LS, width: SLAT_L, height: YT, diverts: XDIV, angle: (TH * 180) / Math.PI, slats: N };
  g.update(0);
  return g;
}
