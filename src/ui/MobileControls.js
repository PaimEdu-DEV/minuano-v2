/**
 * CONTROLES DE TOQUE (celular/tablet) sobre os controles do desktop:
 *   · analógico virtual (lado esquerdo; aparece onde o dedo encosta) → andar, velocidade proporcional
 *   · arrastar em qualquer outro ponto → olhar; toque rápido → interagir com o que está na mira
 *   · botões: INTERAGIR, CORRER (segurar), TELA CHEIA e MENU
 *   · ao entrar na célula: tela cheia + horizontal (quando o navegador permite — no iPhone, use
 *     "Adicionar à Tela de Início", que abre o app em tela cheia)
 * Multitoque: andar e olhar ao mesmo tempo (cada dedo é rastreado pelo seu pointerId).
 */
const R = 56;          // raio útil do analógico (px)
const LOOK_K = 0.0055; // rad por pixel arrastado

export class MobileControls {
  constructor(desktop) {
    this.d = desktop;
    this.on = false;
    const el = document.createElement('div');
    el.id = 'touch';
    el.innerHTML = `
      <div class="look"></div>
      <div class="zone"><div class="base"><div class="knob"></div></div></div>
      <button class="act" type="button" aria-label="Interagir"><svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1a6 6 0 0 1-4.6-2.2L4 15.6a1.6 1.6 0 0 1 2.4-2.1L9 16V11"/><path d="M5.5 5.5 4 4M8.5 2.5V1M12.5 3.5 14 2"/></svg></button>
      <button class="run" type="button" aria-label="Correr"><svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="15" cy="4" r="2"/><path d="m6 9 4-3 4 2 2 3h3"/><path d="m10 6-2 6 4 3-1 6"/><path d="m8 12-3 3H2"/></svg></button>
      <button class="full" type="button" aria-label="Tela cheia">⛶</button>
      <button class="menu" type="button" aria-label="Menu">☰</button>`;
    document.body.appendChild(el);
    this.el = el;
    this.base = el.querySelector('.base');
    this.knob = el.querySelector('.knob');

    // analógico (flutuante dentro da zona esquerda)
    const zone = el.querySelector('.zone');
    let sid = null, cx = 0, cy = 0;
    zone.addEventListener('pointerdown', (e) => {
      if (sid !== null) return;
      sid = e.pointerId;
      try { zone.setPointerCapture(sid); } catch { /* ponteiro sintético */ }
      const r = zone.getBoundingClientRect();
      cx = e.clientX; cy = e.clientY;
      this.base.style.left = `${cx - r.left}px`;
      this.base.style.top = `${cy - r.top}px`;
      this.base.classList.add('active');
      e.preventDefault();
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== sid) return;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const m = Math.hypot(dx, dy);
      if (m > R) { dx *= R / m; dy *= R / m; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const dead = 0.12;
      const sx = dx / R, sy = -dy / R;
      this.d.stick.x = Math.abs(sx) < dead ? 0 : sx;
      this.d.stick.y = Math.abs(sy) < dead ? 0 : sy;
    });
    const endStick = (e) => {
      if (e.pointerId !== sid) return;
      sid = null;
      this.d.stick.x = this.d.stick.y = 0;
      this.knob.style.transform = '';
      this.base.classList.remove('active');
      this.base.style.left = this.base.style.top = '';
    };
    zone.addEventListener('pointerup', endStick);
    zone.addEventListener('pointercancel', endStick);

    // olhar (arrastar) / interagir (toque rápido)
    const look = el.querySelector('.look');
    const drags = new Map();
    look.addEventListener('pointerdown', (e) => {
      try { look.setPointerCapture(e.pointerId); } catch { /* ponteiro sintético */ }
      drags.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0, t: performance.now() });
      e.preventDefault();
    });
    look.addEventListener('pointermove', (e) => {
      const g = drags.get(e.pointerId);
      if (!g) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      g.x = e.clientX; g.y = e.clientY;
      g.moved += Math.abs(dx) + Math.abs(dy);
      this.d.look(dx, dy, LOOK_K);
    });
    const endLook = (e) => {
      const g = drags.get(e.pointerId);
      drags.delete(e.pointerId);
      if (g && e.type === 'pointerup' && g.moved < 8 && performance.now() - g.t < 300) this.d.interact();
    };
    look.addEventListener('pointerup', endLook);
    look.addEventListener('pointercancel', endLook);

    // botões
    const tap = (sel, fn) => el.querySelector(sel).addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
    tap('.act', () => this.d.interact());
    tap('.menu', () => this.d.exitTouch());
    // tela cheia: automática ao entrar na célula e alternável pelo botão
    const root = document.documentElement;
    this.canFull = !!(root.requestFullscreen || root.webkitRequestFullscreen);
    el.querySelector('.full').style.display = this.canFull ? '' : 'none';
    tap('.full', () => this.fullscreen(!this.isFull));
    this.d.onTouchEnter = () => this.fullscreen(true);
    const run = el.querySelector('.run');
    run.addEventListener('pointerdown', (e) => { e.preventDefault(); this.d.keys.add('ShiftLeft'); run.classList.add('on'); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) run.addEventListener(ev, () => { this.d.keys.delete('ShiftLeft'); run.classList.remove('on'); });
  }

  get isFull() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  /** Entra/sai da tela cheia (e trava na horizontal quando o navegador permite). */
  fullscreen(on) {
    if (!this.canFull || on === this.isFull) return;
    const root = document.documentElement;
    const p = on
      ? (root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen())
      : (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen());
    Promise.resolve(p)
      .then(() => { if (on) return screen.orientation?.lock?.('landscape'); })
      .catch(() => { /* recusado pelo navegador (ex.: sem gesto) — segue sem tela cheia */ });
  }

  /** Mostra os controles só fora do menu (chamado a cada quadro, sem custo quando nada muda). */
  update() {
    const on = this.d.touchMode && this.d.enabled;
    if (on === this.on) return;
    this.on = on;
    this.el.classList.toggle('on', on);
    document.body.classList.toggle('touch-on', on);
  }
}
