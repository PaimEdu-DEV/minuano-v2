import { interactables, Interactable } from '../interaction/Interactable.js';
import { ctx } from './AppContext.js';

/** Passo fixo da simulação (s) — igual em todos os aparelhos (taxa nativa do Quest). */
export const SIM_DT = 1 / 72;

/** Sorteio DETERMINÍSTICO da simulação (mesma semente → mesmas caixas em todos os aparelhos). */
let seed = 0x2f6b9e31;
export function simRandom() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * SINCRONIA DA SIMULAÇÃO (óculos = autoridade, PC = seguidor no espelho).
 *
 * A autoridade avança em passo fixo. O espelho aplica snapshots do MirrorState, sem executar a lógica
 * da fábrica nem repetir interações. O registro de eventos e os checksums permanecem disponíveis
 * para diagnóstico/compatibilidade; a recuperação do espelho usa keyframes periódicos.
 */
export const simSync = {
  steps: 0,                                        // passos de simulação executados desde o carregamento
  sid: Math.random().toString(36).slice(2, 10),    // sessão desta página (o seguidor segue uma sessão)
  follow: new URLSearchParams(location.search).get('follow'),
  log: [],              // eventos desta página (autoridade)
  remoteLog: [],        // eventos da autoridade (seguidor)
  applied: 0,
  depth: 0,
  replaying: false,
  inStep: false,
  onEvent: null,        // (log) → publica o registro
  checksum: null,       // () → número que resume o estado da simulação
  lastCs: null,         // { s, v } da autoridade
  myCs: new Map(),      // seguidor: passo → conferência local
  interaction: null,

  record(ev) {
    if (this.follow || this.depth > 0 || this.inStep) return;
    ev.s = this.steps;
    this.log.push(ev);
    this.onEvent?.(this.log);
  },

  run(fn) {
    this.depth += 1;
    try { return fn(); } finally { this.depth -= 1; }
  },

  /** Intercepta as ações que mudam a fábrica (uma vez, na criação da cena). */
  install({ interaction }) {
    const self = this;
    this.interaction = interaction;
    const oi = Interactable.prototype.onInteract;
    Interactable.prototype.onInteract = function (src) {
      self.record({ k: 'i', i: interactables.indexOf(this), id: this.id, src });
      return self.run(() => oi.call(this, src));
    };
    const og = interaction.grab.bind(interaction), or = interaction.release.bind(interaction), oint = interaction.interact.bind(interaction);
    interaction.interact = (name) => (self.follow && !self.replaying ? null : oint(name));
    interaction.grab = (name) => {
      if (self.follow && !self.replaying) return null;
      const it = self.run(() => og(name));
      if (it) self.record({ k: 'g', i: interactables.indexOf(it), src: name });
      return it;
    };
    interaction.release = (name) => {
      if (self.follow && !self.replaying) return;
      const it = interaction.grabbed?.[name];
      self.run(() => or(name));
      if (it) self.record({ k: 'r', i: interactables.indexOf(it), src: name });
    };
    for (const m of ['start', 'stop', 'reset', 'emergencyStop', 'setManual']) {
      const o = ctx.state[m].bind(ctx.state);
      ctx.state[m] = (...a) => {
        if (self.follow && !self.replaying && !self.inStep) return undefined;
        self.record({ k: 'st', m, a: a.map((x) => (x === undefined ? null : x)) });
        return self.run(() => o(...a.map((x) => (x === null ? undefined : x))));
      };
    }
  },

  /** Troca de garra (menu): replicada no espelho; ctx.setTools aplica. */
  setTool(ids, toolId) {
    if (this.follow && !this.replaying) return;
    this.record({ k: 'tl', r: ids, t: toolId });
    ctx.setTools?.(ids, toolId);
  },

  setTimeScale(v) {
    if (this.follow && !this.replaying) return;
    this.record({ k: 'ts', v });
    ctx.timeScale = v;
  },

  /** Seguidor: aplica os eventos da autoridade programados até o passo atual. */
  applyDue() {
    const L = this.remoteLog;
    while (this.applied < L.length && L[this.applied].s <= this.steps) this.apply(L[this.applied++]);
  },

  apply(ev) {
    const it = interactables[ev.i];
    this.replaying = true;
    this.depth += 1;
    try {
      if (ev.k === 'i') it?.onInteract(ev.src);
      else if (ev.k === 'g' && it) {
        const g = (this.interaction.grabbed ??= {});
        g[ev.src] = it;
        it.onGrab?.(ev.src);
      } else if (ev.k === 'r') {
        const g = (this.interaction.grabbed ??= {});
        (g[ev.src] ?? it)?.onRelease?.(ev.src);
        g[ev.src] = null;
      } else if (ev.k === 'st') ctx.state[ev.m](...ev.a.map((x) => (x === null ? undefined : x)));
      else if (ev.k === 'ts') ctx.timeScale = ev.v;
      else if (ev.k === 'tl') ctx.setTools?.(ev.r, ev.t);
    } catch (e) {
      console.warn('[SINCRONIA] evento não aplicado', ev, e);
    } finally {
      this.depth -= 1;
      this.replaying = false;
    }
  },

  /** Depois de cada passo: conferência a cada segundo (72 passos). */
  afterStep() {
    if (this.steps % 72 !== 0 || !this.checksum) return;
    const v = this.checksum();
    if (this.follow) {
      this.myCs.set(this.steps, v);
      if (this.myCs.size > 120) this.myCs.delete(this.myCs.keys().next().value);
    } else {
      this.lastCs = { s: this.steps, v };
    }
  },

  /** Seguidor: a conferência da autoridade bate com a minha no mesmo passo? (null = ainda não sei) */
  matches(cs) {
    if (!cs || !this.myCs.has(cs.s)) return null;
    return this.myCs.get(cs.s) === cs.v;
  },
};
