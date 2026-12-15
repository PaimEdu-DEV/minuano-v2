import * as THREE from 'three';
import { simSync } from '../systems/SimSync.js';
import { plantCells, plantToolsAtLoad, plantFloorCount, plantExitCount } from '../config/plant.js';
import { MirrorState } from '../systems/MirrorState.js';
import { MirrorPresence } from './MirrorPresence.js';

const SEND_HZ = 30;       // poses/s enviadas pelo headset (canal do servidor de desenvolvimento)
const FB_HZ = 15;         // poses/s pelo Firebase (internet) — só enquanto a conexão direta não abre
const P2P_HZ = 45;        // poses/s pela conexão direta óculos → PC (WebRTC)
const STATE_HZ = 10;
const encoder = new TextEncoder();
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
const OFFLINE_AFTER = 3;  // s sem pose → VR OFFLINE
// fila de reprodução no PC: o movimento é mostrado um pouco atrasado e INTERPOLADO entre as poses
// recebidas — rede irregular não vira tranco (o atraso se ajusta à oscilação da rede)
const DELAY_MIN = 90, DELAY_MAX = 450;   // ms
const _pa = new THREE.Vector3(), _qa = new THREE.Quaternion();
const _hp = new THREE.Vector3(), _hq0 = new THREE.Vector3(), _hqa = new THREE.Quaternion(), _hqb = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();

/**
 * Espelhamento da visão VR no PC (pose apenas — sem vídeo, sem segunda cena).
 *
 *   HEADSET (sessão WebXR) → pose da câmera XR (posição + rotação) → canal HMR do Vite (WebSocket
 *   já existente, reconexão automática) → PC → câmera MIRROR própria, renderizando a mesma cena.
 *
 * A câmera XR do headset e a câmera desktop nunca são alteradas.
 *
 * CANAIS: `npm run dev` → WebSocket do Vite (rede local). Site publicado (Vercel) → CONEXÃO DIRETA
 * óculos → PC (WebRTC, canal sem fila/reenvio, ~10–30 ms na mesma rede); o FIREBASE Realtime Database
 * (REST + streaming, sem SDK) só faz o "encontro" (oferta/resposta) e serve de reserva enquanto a
 * conexão direta não abre. Sala opcional ?sala= (óculos e PC com o mesmo link/sala).
 */

/**
 * Conexão direta (WebRTC DataChannel). Óculos: ao entrar no VR publica uma OFERTA na sala; o PC responde
 * com a RESPOSTA; o canal abre e as poses passam a ir direto pela rede (sem servidor no meio).
 */
class DirectLink {
  constructor(chan, myId, onPose, onState, onAck) {
    this.chan = chan;
    this.myId = myId;
    this.onPose = onPose;
    this.onState = onState;
    this.onAck = onAck;
    this.pc = null;
    this.dc = null;
    chan.on('vr:offer', (d) => this.onOffer(d));
    chan.on('vr:answer', (d) => this.onAnswer(d));
  }

  get open() {
    return this.dc?.readyState === 'open';
  }
  get stateOpen() { return this.stateDC?.readyState === 'open'; }
  bind(channel, state = false) {
    if (state) this.stateDC = channel; else this.dc = channel;
    channel.onmessage = message => {
      try {
        const data = JSON.parse(message.data);
        if (data.type === 'ack') this.onAck(data);
        else if (state) {
          this.onState(data);
          if (data.probe !== undefined && channel.readyState === 'open') channel.send(JSON.stringify({type:'ack',t:data.probe}));
        } else this.onPose(data);
      } catch { /* invalid or obsolete packet */ }
    };
  }

  async waitIce(pc) {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise((res) => {
      const t = setTimeout(res, 2500);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
    });
  }

  /** Óculos: oferece a conexão (repetido enquanto ninguém responder). */
  async offer() {
    if (typeof RTCPeerConnection === 'undefined') return;
    this.close();
    const pc = new RTCPeerConnection({ iceServers: ICE });
    this.pc = pc;
    this.bind(pc.createDataChannel('pose', { ordered: false, maxRetransmits: 0 }));
    this.bind(pc.createDataChannel('state', { ordered: true }), true);
    this.offerId = Math.random().toString(36).slice(2, 10);
    await pc.setLocalDescription(await pc.createOffer());
    await this.waitIce(pc);
    if (this.pc !== pc) return;
    this.chan.send('vr:offer', { id: this.offerId, from: this.myId, sdp: pc.localDescription.sdp, w: Date.now() });
  }

  async onAnswer(d) {
    if (!d || !this.pc || d.for !== this.offerId || this.pc.signalingState !== 'have-local-offer') return;
    try { await this.pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); } catch { /* resposta antiga */ }
  }

  /** PC: responde à oferta mais recente do óculos. */
  async onOffer(d) {
    if (!d || d.from === this.myId || d.id === this.answered || Date.now() - (d.w ?? 0) > 60000) return;
    if (typeof RTCPeerConnection === 'undefined') return;
    this.answered = d.id;
    this.close();
    const pc = new RTCPeerConnection({ iceServers: ICE });
    this.pc = pc;
    pc.ondatachannel = (e) => {
      this.bind(e.channel, e.channel.label === 'state');
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await this.waitIce(pc);
      if (this.pc === pc) this.chan.send('vr:answer', { for: d.id, sdp: pc.localDescription.sdp, w: Date.now() });
    } catch { /* oferta inválida */ }
  }

  send(o) {
    if (!this.open || this.dc.bufferedAmount > 32768) return 0;
    const text = JSON.stringify(o); this.dc.send(text); return encoder.encode(text).length;
  }
  sendState(o) {
    if (!this.stateOpen || this.stateDC.bufferedAmount > 65536) return 0;
    const text = JSON.stringify(o); this.stateDC.send(text); return encoder.encode(text).length;
  }

  close() {
    try { this.dc?.close(); } catch { /* já fechado */ }
    try { this.stateDC?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* já fechado */ }
    this.pc = null;
    this.dc = null;
    this.stateDC = null;
  }
}

/** Canal pelo Firebase Realtime Database (REST): envia com PUT, recebe pelo streaming do nó da sala. */
function firebaseChannel(dbUrl, room) {
  const base = `${dbUrl.replace(/\/+$/, '')}/mirror/${encodeURIComponent(room)}`;
  const handlers = {};
  const busy = {};
  let es = null;
  const listen = () => {
    if (es) return;
    es = new EventSource(`${base}.json`);
    const onData = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (!msg) return;
      const { path, data } = msg;
      if (path === '/') {
        for (const [k, v] of Object.entries(data ?? {})) if (v) handlers[`vr:${k}`]?.(v);
      } else if (data) {
        const k = path.split('/')[1];
        if (path === `/${k}`) handlers[`vr:${k}`]?.(data);
      }
    };
    es.addEventListener('put', onData);
    es.addEventListener('patch', onData);
  };
  return {
    on(ev, fn) { handlers[ev] = fn; listen(); },
    send(ev, data) {
      const key = ev.slice(3);   // vr:pose → pose, vr:offer → offer…
      if (busy[key] && (key === 'pose' || key === 'state')) return;   // no backlog
      busy[key] = true;
      fetch(`${base}/${key}.json`, { method: 'PUT', body: JSON.stringify(data), keepalive: key === 'status' })
        .catch(() => {})
        .finally(() => { busy[key] = false; });
    },
    remote: true,
  };
}
/** Canal do KIT OFFLINE (servidor do notebook): envia com POST, recebe por EventSource, separado por sala. */
function localChannel(room) {
  const base = `relay/${encodeURIComponent(room)}`;
  const handlers = {};
  const busy = {};
  let es = null;
  return {
    on(ev, fn) {
      handlers[ev] = fn;
      if (es) return;
      es = new EventSource(base);
      es.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        handlers[m.ev]?.(m.data);
      };
    },
    send(ev, data) {
      if (busy[ev] && (ev === 'vr:pose' || ev === 'vr:state')) return;
      busy[ev] = true;
      fetch(base, { method: 'POST', body: JSON.stringify({ ev, data }), keepalive: ev === 'vr:status' })
        .catch(() => {})
        .finally(() => { busy[ev] = false; });
    },
  };
}

export class VRMirror {
  constructor({ renderer }) {
    this.renderer = renderer;
    // canal: servidor de desenvolvimento (Vite) ou Firebase (site publicado)
    // banco do espelho (endereço público; pode ser trocado pela variável VITE_FIREBASE_DB_URL)
    const fb = import.meta.env.VITE_FIREBASE_DB_URL || 'https://paletizacao-5966c-default-rtdb.firebaseio.com';
    const q = new URLSearchParams(location.search);
    // kit (rede própria do notebook): cada óculos tem a SUA sala, guardada no aparelho — o notebook abre um espelho por óculos
    let room = q.get('sala');
    if (!room && window.TEKNIKE_LOCAL && !q.has('espelho')) {
      try { room = localStorage.getItem('tk.sala'); } catch { /* sem armazenamento */ }
      if (!room) { room = Math.random().toString(36).slice(2, 7); try { localStorage.setItem('tk.sala', room); } catch { /* sem armazenamento */ } }
    }
    room ||= 'teknike';
    const transport = import.meta.hot ?? (window.TEKNIKE_LOCAL ? localChannel(room) : fb ? firebaseChannel(fb, room) : null);
    this.room = room;
    this.hot = transport && {
      remote: !!transport.remote,
      on: (event, fn) => transport.on(event, data => { if ((data?.room ?? room) === room) fn(data); }),
      send: (event, data) => transport.send(event, { ...data, room }),
    };
    this.autoMirror = new URLSearchParams(location.search).has('espelho');   // PC do kit: liga o espelho sozinho
    this.sendHz = this.hot?.remote ? FB_HZ : SEND_HZ;
    this.id = Math.random().toString(36).slice(2, 8);
    this.mirrorMode = false;
    this.online = false;
    this.lastPoseAt = -Infinity;
    this.sendAcc = 0;
    this.stateAcc = 0;
    this.metrics = {poseBytes:0,stateBytes:0,statePackets:0,receivedPackets:0,rttMs:0,started:performance.now()};
    this.target = { p: new THREE.Vector3(), q: new THREE.Quaternion(), has: false };
    this.camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 120);
    this.camera.name = 'MirrorCamera';
    if (!this.hot) return;

    this.link = new DirectLink(this.hot, this.id, d => this.receivePose(d), d => this.receiveState(d), d => { this.metrics.rttMs=performance.now()-d.t; });
    this.hot.on('vr:pose', (d) => this.receivePose(d));
    this.hot.on('vr:status', (d) => { if (d.id !== this.id) this.setOnline(d.online); });
    this.hot.on('vr:state', d => this.receiveState(d));
    this.hot.on('vr:join', d => {
      if (d.id !== this.id && this.broadcasting && Date.now()-(d.w??0)<15000) this.link?.offer();
    });
    // registro de ações da autoridade (canal confiável); o seguidor guarda o da sessão que segue
    this.hot.on('vr:evlog', (d) => {
      if (simSync.follow && d?.sid === simSync.follow) simSync.remoteLog = Array.isArray(d.ev) ? d.ev : Object.values(d.ev ?? {});
    });
    simSync.onEvent = () => { this.stateAcc = 1 / STATE_HZ; this.publishLog(); };
    this.buildButton();
    if (simSync.follow) this.setMirror(true);
  }

  /** Cena e mãos (para enviar no óculos e reproduzir no PC). */
  attachSim({ scene, handOf, app }) {
    this.handOf = handOf;
    this.hands = { left: new THREE.Object3D(), right: new THREE.Object3D() };
    this.hands.left.name = 'MirrorHandLeft';
    this.hands.right.name = 'MirrorHandRight';
    scene.add(this.hands.left, this.hands.right);
    scene.add(this.camera);
    this.hands.left.visible = this.hands.right.visible = false;
    this.hands.left.userData.noBake = this.hands.right.userData.noBake = true;
    this.presence = new MirrorPresence(app,this);
    this.state = new MirrorState(app);
    this.app = app;
  }

  /** Autoridade: publica o registro completo de ações (pequeno) — em cada ação e periodicamente. */
  publishLog() {
    if (simSync.follow || !this.hot) return;
    this.logAge = 0;
    this.hot.send('vr:evlog', { sid: simSync.sid, ev: simSync.log });
  }

  /** Seguidor: passo da simulação do óculos no instante de reprodução (ou null). */
  targetStep() {
    if (!simSync.follow || !this.buf?.length) return null;
    const tPlay = performance.now() - (this.offset ?? 0) - (this.delay ?? DELAY_MIN);
    this.sample(tPlay, _pa, _qa);
    return this.playStep ?? null;
  }

  /** Seguidor: mostra o andamento enquanto alcança o óculos. */
  syncProgress(steps, target) {
    if (!this.button) return;
    const behind = target - steps;
    const msg = behind > 216 ? `SINCRONIZANDO… ${Math.round((steps / Math.max(1, target)) * 100)}%` : 'MIRROR VR: SINCRONIZADO';
    if (msg !== this.syncMsg) {
      this.syncMsg = msg;
      this.button.querySelector('.t').textContent = msg;
    }
  }

  /** Seguidor: recomeça seguindo a sessão `sid` do óculos (página nova = mesmo início da simulação). */
  followSession(sid) {
    const u = new URL(location.href);
    if (sid) u.searchParams.set('follow', sid);
    else u.searchParams.delete('follow');
    if (this.remoteCells) u.searchParams.set('celulas', String(this.remoteCells));   // mesma planta do óculos
    if (this.remoteTools !== undefined) u.searchParams.set('garras', this.remoteTools);   // e as mesmas garras
    if (this.remoteFloors) u.searchParams.set('andares', String(this.remoteFloors));     // e os mesmos andares
    if (this.remoteExits) u.searchParams.set('saidas', String(this.remoteExits));        // e as mesmas saídas de paletes
    location.replace(u.toString());
  }

  /** Pose recebida (conexão direta, Firebase ou servidor de desenvolvimento). */
  receivePose(d) {
    if (!d || !Array.isArray(d.p) || !Array.isArray(d.q) || (d.room && d.room !== this.room)) return;
    if (d.id === this.id) return;
    if (d.w && Math.abs(Date.now() - d.w) > 30000) return;   // pose antiga guardada no Firebase
    const now = performance.now();
    this.target.p.fromArray(d.p);
    this.target.q.fromArray(d.q);
    if (!this.target.has) { this.camera.position.copy(this.target.p); this.camera.quaternion.copy(this.target.q); }
    this.target.has = true;
    this.lastPoseAt = now;
    this.setOnline(true);
    if (d.sid) this.remoteSid = d.sid;
    if (d.nc) this.remoteCells = d.nc;
    if (d.gr !== undefined) this.remoteTools = d.gr;
    if (d.af) this.remoteFloors = d.af;
    if (d.sx) this.remoteExits = d.sx;
    // seguidor: o óculos recarregou (sessão nova) ou usa outra planta → recomeça seguindo a sessão dele
    if (simSync.follow && d.sid && ((d.nc && d.nc !== plantCells) || (d.gr !== undefined && d.gr !== plantToolsAtLoad) || (d.af && d.af !== plantFloorCount) || (d.sx && d.sx !== plantExitCount)) && !this.leaving) { this.leaving = true; this.followSession(d.sid); return; }
    if (simSync.follow && d.sid && d.sid !== simSync.follow) { simSync.follow = d.sid; this.buf = []; this.offs = []; }
    // conferência: estado divergente → ressincroniza
    if (simSync.follow && !this.state && d.cs && simSync.matches(d.cs) === false && !this.leaving) {
      console.warn('[SINCRONIA] divergência no passo', d.cs.s, '— ressincronizando');
      this.leaving = true;
      this.followSession(simSync.follow);
      return;
    }
    // fila com o horário de MEDIÇÃO no óculos (t, relógio do óculos) — descarta fora de ordem
    const buf = (this.buf ??= []);
    if (typeof d.t !== 'number' || (buf.length && d.t <= buf[buf.length - 1].t)) return;
    if (buf.length && d.t - buf[buf.length - 1].t > 2000) buf.length = 0;    // óculos reiniciou a sessão
    buf.push({ t: d.t, p: new THREE.Vector3().fromArray(d.p), q: new THREE.Quaternion().fromArray(d.q), st: d.st, h: d.h, i:d.i });
    if (buf.length > 120) buf.splice(0, buf.length - 120);
    // relação entre os relógios (menor "chegada − medição" recente) e oscilação da rede
    const o = now - d.t;
    const win = (this.offs ??= []);
    win.push({ o, at: now });
    while (win.length && now - win[0].at > 3000) win.shift();
    let lo = Infinity, hi = -Infinity;
    for (const w of win) { if (w.o < lo) lo = w.o; if (w.o > hi) hi = w.o; }
    this.offset = lo;
    const want = Math.min(DELAY_MAX, Math.max(DELAY_MIN, (hi - lo) + 60));
    this.delay = this.delay ? this.delay + (want - this.delay) * 0.05 : want;
  }

  /** Pose interpolada no instante de reprodução (relógio do óculos). */
  sample(tPlay, outP, outQ) {
    const buf = this.buf;
    if (!buf?.length) return false;
    let a, b, k;
    if (tPlay <= buf[0].t) { a = b = buf[0]; k = 0; }
    else if (tPlay >= buf[buf.length - 1].t) { a = b = buf[buf.length - 1]; k = 0; }   // sem extrapolar: segura
    else {
      let i = buf.length - 1;
      while (i > 0 && buf[i - 1].t > tPlay) i--;
      a = buf[i - 1]; b = buf[i];
      k = (tPlay - a.t) / Math.max(1e-3, b.t - a.t);
    }
    outP.lerpVectors(a.p, b.p, k);
    outQ.slerpQuaternions(a.q, b.q, k);
    // passo da simulação e mãos do óculos no mesmo instante
    if (typeof a.st === 'number' && typeof b.st === 'number') this.playStep = Math.floor(a.st + (b.st - a.st) * k);
    if (this.hands && a.h && b.h) {
      for (const [n, o] of [['left', 0], ['right', 7]]) {
        this.hands[n].visible = a.h[o] !== null && a.h[o] !== undefined;
        if (!this.hands[n].visible) continue;
        _hp.set(a.h[o], a.h[o + 1], a.h[o + 2]).lerp(_hq0.set(b.h[o], b.h[o + 1], b.h[o + 2]), k);
        this.hands[n].position.copy(_hp);
        _hqa.set(a.h[o + 3], a.h[o + 4], a.h[o + 5], a.h[o + 6]);
        _hqb.set(b.h[o + 3], b.h[o + 4], b.h[o + 5], b.h[o + 6]);
        this.hands[n].quaternion.slerpQuaternions(_hqa, _hqb, k);
        this.hands[n].updateMatrixWorld();
      }
    }
    this.playInputs=a.i;
    return true;
  }

  buildButton() {
    const b = document.createElement('button');
    b.id = 'mirror-button';
    b.type = 'button';
    b.innerHTML = '<span class="t">MIRROR VR</span><span class="r">○ VR OFFLINE</span>';
    b.addEventListener('click', () => {
      // PC: ligar o espelho = seguir a sessão do óculos (simulação idêntica); desligar = sair do modo seguidor
      if (simSync.follow) return this.followSession(null);
      if (this.remoteSid) return this.followSession(this.remoteSid);
      this.setMirror(!this.mirrorMode);
    });
    document.body.appendChild(b);
    this.button = b;
    addEventListener('resize', () => { this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); });
  }

  setMirror(on) {
    if (on) {simSync.follow ||= this.remoteSid ?? 'pending';this.hot?.send('vr:join',{id:this.id,w:Date.now()});}
    this.mirrorMode = on;
    this.button.classList.toggle('active', on);
    this.button.querySelector('.t').textContent = on ? 'MIRROR VR: ATIVO' : 'MIRROR VR';
    document.body.classList.toggle('mirror-on', on);
    if (on) document.exitPointerLock?.();
  }

  setOnline(on) {
    if (on === this.online) return;
    this.online = on;
    if (!on) this.target.has = false;
    this.button?.classList.toggle('online', on);
    if (this.button) this.button.querySelector('.r').textContent = on ? '● VR ONLINE' : '○ VR OFFLINE';
    if (on && this.autoMirror) setTimeout(() => { if (this.online && !this.mirrorMode && !simSync.follow) this.button?.click(); }, 1500);
  }

  /** Headset: entrada/saída da sessão WebXR. */
  sessionStatus(online) {
    this.broadcasting = online;
    this.hot?.send('vr:status', { id: this.id, online });
    this.offerAge = 0;
    this.publishLog();
    if (online) this.link?.offer();
    else this.link?.close();
  }

  /**
   * Chamado uma vez por quadro no loop existente.
   * Headset (apresentando): envia a pose a SEND_HZ. PC: suaviza a câmera MIRROR até a última pose.
   */
  update(dt) {
    if (!this.hot) return;
    if (this.renderer.xr.isPresenting || this.broadcasting) {
      const direct = this.link?.open;
      this.stateAcc += dt;
      if (this.state && this.stateAcc >= 1 / STATE_HZ) {
        this.stateAcc %= 1 / STATE_HZ;
        const reliable = this.link?.stateOpen;
        if (!reliable || this.link.stateDC.bufferedAmount < 65536) {
          const begin = performance.now();
          const packet = this.state.capture(Math.round(begin), !reliable || this.lastStateChannel !== this.link.stateDC);
          this.metrics.captureMs = (this.metrics.captureMs??0) + performance.now()-begin;
          packet.id = this.id; packet.room = this.room; packet.w = Date.now();
          if (packet.seq % 10 === 0) packet.probe = performance.now();
          const bytes = reliable ? this.link.sendState(packet) : encoder.encode(JSON.stringify(packet)).length;
          if (!reliable) this.hot.send('vr:state',packet);
          this.metrics.stateBytes += bytes; this.metrics.statePackets++;
          this.wasReliable = reliable;
          this.lastStateChannel = reliable ? this.link.stateDC : null;
        }
      }
      // ninguém respondeu à oferta ainda: oferece de novo (PC aberto depois do óculos)
      if (this.link && !direct && (this.offerAge = (this.offerAge ?? 0) + dt) > 12) { this.offerAge = 0; this.link.offer(); }
      this.sendAcc += dt;
      if (this.sendAcc < 1 / (direct ? P2P_HZ : this.sendHz)) return;
      this.sendAcc %= 1 / (direct ? P2P_HZ : this.sendHz);
      // pose do quadro anterior (já em coordenadas de mundo, inclui o rig/teleporte)
      _m.copy((this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.app.camera).matrixWorld);
      _m.decompose(_hp, _hqa, _s);
      const msg = this.posePacket ??= {id:this.id,p:[],q:[],nc:plantCells,gr:plantToolsAtLoad,af:plantFloorCount,sx:plantExitCount,room:this.room};
      for(let i=0;i<3;i++)msg.p[i]=round(_hp.getComponent(i));
      msg.q[0]=round(_hqa.x);msg.q[1]=round(_hqa.y);msg.q[2]=round(_hqa.z);msg.q[3]=round(_hqa.w);
      Object.assign(msg,{t:Math.round(performance.now()),w:Date.now(),sid:simSync.sid,st:simSync.steps,h:this.packHands(),i:this.packInputs()});
      if ((this.logAge = (this.logAge ?? 0) + 1 / (direct ? P2P_HZ : this.sendHz)) > 10) this.publishLog();
      if (direct) this.metrics.poseBytes += this.link.send(msg);
      else {this.hot.send('vr:pose', msg);this.metrics.poseBytes += encoder.encode(JSON.stringify(msg)).length;}
      return;
    }
    if (this.online && performance.now() - this.lastPoseAt > OFFLINE_AFTER * 1000) this.setOnline(false);
    if (!this.active) return;
    // reprodução atrasada e interpolada (sem trancos); um amortecimento leve tira o tremor residual
    const tPlay = performance.now() - (this.offset ?? 0) - (this.delay ?? DELAY_MIN);
    if (!this.sample(tPlay, _pa, _qa)) { _pa.copy(this.target.p); _qa.copy(this.target.q); }
    this.camera.position.copy(_pa);
    this.camera.quaternion.copy(_qa);
    this.camera.updateMatrixWorld();
    if (simSync.follow) {this.state?.render(tPlay);this.presence?.applyFastInputs(this.playInputs);}
  }

  /** Mãos do óculos (posição + rotação de cada uma) para o PC reproduzir pegar/soltar. */
  packHands() {
    if (!this.handOf) return null;
    const out = this.handPacket ??= new Array(14);
    let offset = 0;
    for (const n of ['left', 'right']) {
      const g = this.handOf(n);
      if (!g) { for(let i=0;i<7;i++)out[offset++]=null; continue; }
      g.updateWorldMatrix(true, false);
      g.matrixWorld.decompose(_hp, _hqa, _s);
      out[offset++]=round(_hp.x);out[offset++]=round(_hp.y);out[offset++]=round(_hp.z);
      out[offset++]=round(_hqa.x);out[offset++]=round(_hqa.y);out[offset++]=round(_hqa.z);out[offset++]=round(_hqa.w);
    }
    return out;
  }

  receiveState(packet) {
    if (!packet || packet.id === this.id || packet.room !== this.room || (packet.w && Math.abs(Date.now()-packet.w)>30000)) return;
    if (this.state?.receive(packet)) {
      this.metrics.receivedPackets++;
      this.metrics.lastStateAt = performance.now();
      this.remoteSid = packet.sid;
    }
  }

  packInputs(){
    const out=this.inputPacket??=[[],[]];
    for(let i=0;i<2;i++){
      const source=this.app.vrControllers.hands[i?'right':'left']?.source,buttons=source?.gamepad?.buttons??[];
      const row=out[i];row.length=buttons.length;
      for(let j=0;j<buttons.length;j++){const b=buttons[j];row[j]=(Math.round(b.value*255)<<2)|(+b.pressed<<1)|+b.touched;}
    }
    return out;
  }

  /** PC exibindo a visão do headset. */
  get active() {
    return this.mirrorMode && this.target.has && !this.renderer.xr.isPresenting;
  }
  get sessionId() { return simSync.sid; }
}

function round(v) {
  return Math.round(v * 1e4) / 1e4;
}
