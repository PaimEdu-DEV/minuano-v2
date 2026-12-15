/**
 * Utilitários de animação baseados em geradores.
 *
 * Uma "tarefa" é um generator que recebe `dt` (segundos) a cada `next(dt)`.
 * Isso permite escrever sequências industriais legíveis (aguardar sensor, mover robô...)
 * que podem ser PAUSADAS simplesmente deixando de chamar `next` (ex.: parada de emergência).
 */

export const ease = {
  linear: (t) => t,
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
};

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;

/** Menor diferença angular (rad) de a para b. */
export function angleDelta(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Aguarda `seconds`. */
export function* wait(seconds) {
  let t = 0;
  while (t < seconds) t += yield;
}

/** Aguarda até `predicate()` ser verdadeiro. */
export function* waitUntil(predicate) {
  while (!predicate()) yield;
}

/** Interpola de 0..1 durante `duration`, chamando onUpdate(k) com easing. */
export function* tween(duration, onUpdate, easing = ease.inOutSine) {
  let t = 0;
  onUpdate(0);
  while (t < duration) {
    t += yield;
    onUpdate(easing(clamp(t / duration, 0, 1)));
  }
}

/** Executa várias tarefas em paralelo até todas terminarem. */
export function* parallel(...tasks) {
  let alive = tasks.slice();
  let dt = 0;
  while (alive.length) {
    alive = alive.filter((g) => !g.next(dt).done);
    if (alive.length) dt = yield;
  }
}

/**
 * Executor de uma tarefa geradora. `step(dt)` avança; `paused` congela.
 */
export class TaskRunner {
  constructor() {
    this.task = null;
    this.paused = false;
  }
  start(generator) {
    this.task = generator;
    this.task.next(0); // avança até o primeiro yield
  }
  stop() {
    this.task = null;
  }
  get running() {
    return !!this.task;
  }
  step(dt) {
    if (!this.task || this.paused) return;
    const r = this.task.next(dt);
    if (r.done) this.task = null;
  }
}
