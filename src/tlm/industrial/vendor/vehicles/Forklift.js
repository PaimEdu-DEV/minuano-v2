// Copiado do Miudos3D (src/miudos/forklift/Forklift.js, árvore de trabalho de 2026-12-11): sem o carregador do GLB do Jaíro.
import * as THREE from 'three';

const AXLE = 0.72, REST_TOP = 0.194, HEEL = 1.338;
const FA = 0.72, WB = 1.6, KMAX = Math.tan(THREE.MathUtils.degToRad(38)) / 1.6;   // eixo dianteiro, entre-eixos, curvatura máx.
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = t => t * t * (3 - 2 * t);

function profile(distance, vmax, acceleration) {
  const length = Math.abs(distance);
  const peak = Math.min(vmax, Math.sqrt(length * acceleration));
  const ramp = peak / acceleration;
  const duration = peak ? length / peak + ramp : 0;
  return { duration, elapsed: 0, at(t) {
    if (t >= duration) return distance;
    const s = t < ramp ? acceleration * t * t / 2 :
      t > duration - ramp ? length - acceleration * (duration - t) ** 2 / 2 :
        peak * (t - ramp / 2);
    return Math.sign(distance) * s;
  } };
}

export class Forklift {
  constructor({ gltf, scene, name = 'EMP-01' }) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = name;
    this.group.userData.dynamic = this.group.userData.noBake = true;
    this.model = gltf.scene.clone(true);
    this.group.add(this.model);
    scene.add(this.group);
    this.body = this.model.getObjectByName('Veiculo');
    this.head = this.model.getObjectByName('Cabeca');
    this.stage = this.model.getObjectByName('Estagio_interno');
    this.carriage = this.model.getObjectByName('Carro_porta_garfos');
    this.mast = this.model.getObjectByName('Mastro');
    this.wheels = [];
    this.steeringWheels = [];
    this.reverseLights = [];
    this.model.traverse(node => {
      if (/^Roda_[DT][DE]$/.test(node.name)) {
        this.wheels.push(node);
        if (node.name.startsWith('Roda_T')) this.steeringWheels.push(node);
      }
      if (!node.isMesh) return;
      node.castShadow = true;
      const materialName = node.material?.name ?? '';
      if (/âmbar/i.test(materialName)) {
        node.material = node.material.clone();
        node.material.emissive.setHex(0xff940e);
        this.beacon = node.material;
      }
      if (/ré|revers|white.*light/i.test(materialName)) {
        node.material = node.material.clone();
        this.reverseLights.push(node.material);
      }
    });
    this.mixer = new THREE.AnimationMixer(this.model);
    this.idleAction = this.#action(gltf, 'Operador');
    this.queue = [];
    this.speed = 0;
    this.targetHeight = REST_TOP;
    this.forkTarget = REST_TOP;
    this.steering = 0;
    this.steerTarget = 0;
    this.steeringWheel = this.model.getObjectByName('Volante');
    if (this.steeringWheel) { this.steeringWheel.rotation.order = 'ZYX'; this.steeringWheel.rotation.x = 0; }   // Rz(inclinação)·Ry(giro)
    this.tiltPivot = this.model.getObjectByName('Mastro');
    this.reverse = false;
    this.mastTilt = 0;
    this.setPose(0, 0, 0);
  }

  #action(gltf, name) {
    const clip = THREE.AnimationClip.findByName(gltf.animations, name);
    return clip ? this.mixer.clipAction(clip) : null;
  }

  get x() { return this.group.position.x; }
  get z() { return this.group.position.z; }
  get th() { return this.group.rotation.y; }
  get forkHeight() { return REST_TOP + this.stage.position.y + this.carriage.position.y; }
  get forkReach() { return HEEL + 0.5; }

  setPose(x, z, th) {
    this.group.position.set(x, 0, z);
    this.group.rotation.y = th;
  }

  setForkHeight(h) { this.targetHeight = THREE.MathUtils.clamp(h, 0.05, 3); }

  attach(obj) {
    if (this.payload && obj !== this.payload) throw new Error('Garfos ocupados');
    this.carriage.attach(obj);
    this.payload = obj;
    this.mastTarget = Math.PI / 60;
    return obj;
  }

  detach(parent = this.scene) {
    const obj = this.payload;
    if (!obj) return null;
    parent.attach(obj);
    this.payload = null;
    this.mastTarget = 0;
    return obj;
  }

  drive(steps) {
    if (!steps.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      try {
        const commands = steps.map(({ line, turn, vmax, through, axis, dir, follow }) => {
          if (Number.isFinite(turn)) return { turn, dir };
          if (follow) return { follow: follow.map((p) => ({ x: p.x, z: p.z })), vmax };
          if (!line || !Number.isFinite(line[0]) || !Number.isFinite(line[1]) ||
              (vmax != null && !(Number.isFinite(vmax) && vmax > 0)))
            throw new RangeError('Passo de condução inválido');
          return { line: [...line], vmax, through: !!through, axis };
        });
        commands.at(-1).resolve = resolve;
        this.queue.push(...commands);
      } catch (error) { reject(error); }
    });
  }

  // ---------- movimento contínuo (sem saltos de pose) ----------
  // Cinemática de empilhadeira real: eixo DIANTEIRO (tração, x = +0,72) fixo, rodas TRASEIRAS (x = −0,88) esterçam
  // até 38°. O ponto que segue a rota é o centro do eixo dianteiro; a traseira varre para fora nas curvas.
  // Não existe giro parado: `turn` é uma curva andando no raio mínimo (~1,9 m no eixo dianteiro).
  get #front() { return { x: this.x + FA * Math.cos(this.th), z: this.z - FA * Math.sin(this.th) }; }
  #placeFront(fx, fz, th) { this.setPose(fx - FA * Math.cos(th), fz + FA * Math.sin(th), th); }

  #prepare(step) {
    if (step.follow) {
      // rota contínua (perseguição pura pelo eixo dianteiro): curva enquanto anda, sem parar em cada vértice
      const pts = step.follow, len = [], cum = [0];
      for (let i = 0; i + 1 < pts.length; i++) { len.push(Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z)); cum.push(cum[i] + len[i]); }
      const vmax = (step.vmax ?? 2.0) * (this.payload ? 0.7 : 1);
      return { type: 'follow', dir: 1, pts, len, cum, total: cum.at(-1), seg: 0, vmax };
    }
    if (step.turn !== undefined) {
      this.speed = 0;
      const delta = wrap(step.turn - this.th), dir = step.dir ?? 1;
      return { type: 'turn', delta, dir, sign: Math.sign(delta) || 1, done: 0, w: 0 };
    }
    const dx = step.line[0] - this.x, dz = step.line[1] - this.z;
    const forward = dx * Math.cos(this.th) - dz * Math.sin(this.th);
    const dir = Math.abs(forward) < 1e-4 ? 1 : Math.sign(forward);
    const vmax = (step.vmax ?? (dir < 0 ? 1.0 : 2.2)) * (this.payload ? 0.7 : 1) * (dir < 0 ? 0.85 : 1);
    // eixo a seguir: reta de onde está até o alvo (rumo do VEÍCULO ao longo dela; de ré é o oposto da marcha)
    const lineDir = Math.atan2(-dz, dx), H = step.axis ?? (dir > 0 ? lineDir : wrap(lineDir + Math.PI));
    // o alvo é do centro do veículo; o eixo dianteiro deve chegar FA à frente dele, no rumo H
    return { type: 'line', dir, vmax, through: step.through, H,
      tx: step.line[0] + FA * Math.cos(H), tz: step.line[1] - FA * Math.sin(H), cx: step.line[0], cz: step.line[1] };
  }

  #lineUpdate(ph, dt) {
    const F = this.#front, c = Math.cos(this.th), s = Math.sin(this.th);
    const dx = ph.tx - F.x, dz = ph.tz - F.z;
    const along = (dx * c - dz * s) * ph.dir, dist = Math.hypot(dx, dz);
    if (ph.through && (dist < 0.8 || along <= 0.004)) return true;
    if (along <= 0.004 || dist < 0.004) { this.speed = 0; return true; }
    const ACC = 0.9, DEC = 0.7;
    const want = ph.through ? Math.min(ph.vmax, Math.sqrt(0.25 + 2 * DEC * along)) :
      Math.min(ph.vmax, Math.sqrt(2 * DEC * along), Math.max(0.05, along * 4));
    this.speed += THREE.MathUtils.clamp(want - this.speed, -DEC * 1.6 * dt, ACC * dt);
    this.speed = Math.max(0.02, Math.min(this.speed, this.speedCap ?? Infinity));
    // segue a RETA pelo eixo dianteiro: desvio lateral e de rumo ao mesmo tempo
    const sH = Math.sin(ph.H), cH = Math.cos(ph.H);
    const e = -(dx * sH + dz * cH), he = wrap(this.th - ph.H);
    const fade = Math.min(1, dist / 0.25);
    let k = THREE.MathUtils.clamp((1.6 * e - 2.0 * ph.dir * he) * fade, -KMAX, KMAX);
    if (Math.abs(k) > 0.25 && this.speed > 0.9) this.speed = Math.max(0.9, this.speed - 1.2 * dt);
    const ds = Math.min(this.speed * dt, along);
    this.#advance(ph.dir, ds, k);
    return false;
  }

  /** Ponto da rota a `d` metros do início (além do fim: prolonga o último trecho, para chegar alinhado). */
  static #pointAt(ph, d) {
    const P = ph.pts;
    let i = 0; while (i < ph.len.length - 1 && ph.cum[i + 1] < d) i++;
    const L = ph.len[i] || 1e-9, t = (d - ph.cum[i]) / L;
    return { x: P[i].x + (P[i + 1].x - P[i].x) * t, z: P[i].z + (P[i + 1].z - P[i].z) * t, i };
  }

  #followUpdate(ph, dt) {
    const F = this.#front, P = ph.pts;
    if (!ph.len.length) { this.speed = 0; return true; }
    // progresso: projeção do eixo dianteiro nos próximos trechos (só avança)
    let best = ph.seg, bd = Infinity, bt = 0;
    for (let i = ph.seg; i < Math.min(ph.len.length, ph.seg + 4); i++) {
      const ax = P[i].x, az = P[i].z, ux = P[i + 1].x - ax, uz = P[i + 1].z - az, L2 = ux * ux + uz * uz || 1e-9;
      const t = THREE.MathUtils.clamp(((F.x - ax) * ux + (F.z - az) * uz) / L2, 0, 1);
      const d = Math.hypot(ax + ux * t - F.x, az + uz * t - F.z);
      if (d < bd - 1e-6) { bd = d; best = i; bt = t; }
    }
    ph.seg = best;
    const sNow = ph.cum[best] + bt * ph.len[best], rem = ph.total - sNow;
    const end = P.at(-1), endDist = Math.hypot(end.x - F.x, end.z - F.z);
    const c = Math.cos(this.th), s = Math.sin(this.th);
    if (rem < 0.02 || ((end.x - F.x) * c - (end.z - F.z) * s) <= 0.004 && endDist < 0.4) { this.speed = 0; return true; }
    // ponto à frente na rota; perto do fim mira além do ponto final, no prolongamento do último trecho
    const Ld = THREE.MathUtils.clamp(0.9 + 0.6 * this.speed, 1.0, 2.4);
    const q = Forklift.#pointAt(ph, sNow + Ld), dx = q.x - F.x, dz = q.z - F.z;
    const alpha = wrap(Math.atan2(-dz, dx) - this.th), dq = Math.max(0.3, Math.hypot(dx, dz));
    const k = THREE.MathUtils.clamp(2 * Math.sin(alpha) / dq, -KMAX, KMAX);
    // velocidade: freia para parar no fim, para as curvas (aceleração lateral) e as próximas mudanças de rumo
    let turnAhead = 0;
    for (let i = best + 1; i < ph.len.length && ph.cum[i] - sNow < 4; i++) {
      const a0 = Math.atan2(P[i].z - P[i - 1].z, P[i].x - P[i - 1].x), a1 = Math.atan2(P[i + 1].z - P[i].z, P[i + 1].x - P[i].x);
      turnAhead = Math.max(turnAhead, Math.abs(wrap(a1 - a0)) * Math.max(0, 1 - (ph.cum[i] - sNow) / 4));
    }
    const ACC = 0.8, DEC = 0.7;
    const want = Math.min(ph.vmax, Math.sqrt(2 * DEC * rem) + 0.03, Math.sqrt(0.45 / Math.max(Math.abs(k), 1e-3)),
      turnAhead > 0.35 ? Math.max(0.6, 1.6 - turnAhead) : Infinity, this.speedCap ?? Infinity);
    this.speed += THREE.MathUtils.clamp(want - this.speed, -DEC * 1.8 * dt, ACC * dt);
    this.speed = Math.min(this.speed, this.speedCap ?? Infinity);
    if (this.speed < 0.02) { this.speed = (this.speedCap ?? 1) < 0.02 ? 0 : 0.02; if (!this.speed) return false; }
    this.#advance(1, Math.min(this.speed * dt, rem + 0.01), k);
    return false;
  }

  /** Anda ds (m, no eixo dianteiro) no sentido dir com curvatura k (rad de rumo por metro à frente). */
  #advance(dir, ds, k) {
    const F = this.#front, dth = k * ds * dir, mid = this.th + dth / 2;
    this.#placeFront(F.x + dir * ds * Math.cos(mid), F.z - dir * ds * Math.sin(mid), this.th + dth);
    this.steerTarget = -Math.atan(WB * k);                     // traseira esterça para o lado de fora da curva
    this.#rollWheels(dir * ds);
  }

  #turnUpdate(ph, dt) {
    if (Math.abs(ph.delta) < 0.003) return true;
    const k = ph.sign * ph.dir * KMAX, W = 0.6, A = 0.8;       // rad/s de rumo no pico, rampa
    // esterça primeiro (rodando devagar), depois faz a curva, e desvira nos últimos graus
    const left = Math.abs(ph.delta) - ph.done;
    if (left <= 1e-5) {
      this.steerTarget = 0;
      return Math.abs(this.steering) < 0.02;
    }
    ph.w = Math.min(W, Math.sqrt(2 * A * left) + 0.02, ph.w + A * dt);
    const da = Math.min(left, ph.w * dt);
    ph.done += da;
    this.#advance(ph.dir, da / KMAX, k);
    return false;
  }

  /** Quanto o CENTRO do veículo anda numa curva `turn` de th0 até th1 (para compensar a chegada). */
  static turnOffset(th0, th1, dir = 1) {
    const delta = wrap(th1 - th0); if (Math.abs(delta) < 0.003) return { x: 0, z: 0 };
    const k = Math.sign(delta) * dir * KMAX, t1 = th0 + delta;
    const fx = (Math.sin(t1) - Math.sin(th0)) / k, fz = (Math.cos(t1) - Math.cos(th0)) / k;   // eixo dianteiro
    return { x: fx - FA * (Math.cos(t1) - Math.cos(th0)), z: fz + FA * (Math.sin(t1) - Math.sin(th0)) };
  }

  #rollWheels(distance) {
    for (const wheel of this.wheels) {
      const rear = wheel.name.startsWith('Roda_T');
      wheel.rotation.z -= rear ? distance * Math.cos(this.steering) / wheel.position.y :
        distance / wheel.position.y;
    }
  }

  update(dt) {
    if (!(dt > 0 && Number.isFinite(dt))) return;
    this.clock = (this.clock ?? 0) + dt;
    this.mixer.update(dt);
    const step = this.queue[0];
    const moving = !!step;
    this.steerTarget = 0;
    if (step) {
      step.phase ??= this.#prepare(step);
      const ph = step.phase;
      const done = ph.type === 'turn' ? this.#turnUpdate(ph, dt) : ph.type === 'follow' ? this.#followUpdate(ph, dt) : this.#lineUpdate(ph, dt);
      if (done) { this.queue.shift(); step.resolve?.(); }
    } else this.speed = 0;
    const reversing = step?.phase?.type === 'line' && step.phase.dir < 0;
    this.reverse = reversing;
    this.steering += THREE.MathUtils.clamp(this.steerTarget - this.steering, -dt * 1.4, dt * 1.4);
    for (const wheel of this.steeringWheels) wheel.rotation.y = this.steering;
    const liftDelta = this.targetHeight - this.forkHeight;
    this.forkTarget = this.targetHeight;
    const lift = liftDelta * (1 - smooth(Math.max(0, 1 - Math.abs(liftDelta) / 0.08)));
    const liftStep = THREE.MathUtils.clamp(lift, -0.35 * dt, 0.35 * dt);
    this.stage.position.y += liftStep * 0.78 / 1.65;
    this.carriage.position.y += liftStep * 0.87 / 1.65;
    // rotation.z > 0 inclina o mastro para TRÁS (para o operador): carregado ou rodando rápido vem para trás
    this.mastTarget = (this.payload || Math.abs(this.speed) > 0.5) ? Math.PI / 60 : 0;
    this.mastTilt += THREE.MathUtils.clamp(this.mastTarget - this.mastTilt, -dt * 0.09, dt * 0.09);
    if (this.tiltPivot) this.tiltPivot.rotation.z = this.mastTilt;
    if (this.beacon) this.beacon.emissiveIntensity = moving ?
      0.15 + 2.2 * Math.max(0, Math.cos(this.clock * 7)) ** 8 : 0;
    for (const material of this.reverseLights) material.emissiveIntensity =
      reversing && Math.sin(this.clock * 7) > 0 ? 1.6 : 0;
    if (this.head) {
      // pescoço humano: no máximo ~70° para o lado (na ré olha por cima do ombro direito), devagar
      const lookBack = reversing ? -1.2 : 0;
      const target = THREE.MathUtils.clamp(lookBack, -1.2, 1.2);
      this.head.rotation.y += THREE.MathUtils.clamp(target - this.head.rotation.y, -1.5 * dt, 1.5 * dt);
    }
    // volante: gira em torno da PRÓPRIA coluna (eixo Y local, depois da inclinação de 0,58 rad em Z do modelo);
    // ~6 voltas de batente a batente; curva à esquerda (k > 0) = anti-horário visto pelo operador
    if (this.steeringWheel) this.steeringWheel.rotation.y = -this.steering * 6;
  }
}
