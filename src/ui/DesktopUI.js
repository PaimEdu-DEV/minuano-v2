import { layout } from '../config/layout.js';
import { ctx } from '../systems/AppContext.js';
import { StateLabels } from '../systems/StateManager.js';
import { EquipmentPanel } from './EquipmentPanel.js';


const STATE_CLASS = { RUNNING: 'run', STOPPED: 'stop', WARNING: 'warn', FAULT: 'fault', MANUAL: 'man', EMERGENCY_STOP: 'fault' };
const TOUCH = matchMedia('(pointer: coarse)').matches;

/** Texto de sistema (MAIÚSCULAS, "A · B") → frase legível ("A – b"). */
const sentence = (s) => {
  // siglas (GF-01, M1, C02, ESC-01…) ficam em maiúsculas; o resto vira frase
  const t = String(s).replace(/\s·\s/g, ' – ').split(/(\s+)/).map((w) => (/\d/.test(w) && /^[A-Z0-9/.-]+$/.test(w) ? w : w.toLocaleLowerCase('pt-BR'))).join('');
  return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1);
};

/**
 * HUD do modo desktop/celular (mira, dica, estado, avisos) e MENU: um cartão (PC) ou folha de baixo
 * (celular) com UMA TELA POR VEZ — início (entrar + 5 opções) → Ir para · Operação · Equipamentos ·
 * Planta · Configurações · Ajuda, cada uma com "Voltar". No VR nada disto é exibido.
 */
export class DesktopUI {
  constructor({ onResume, onTeleport, onToggleDebug, onToggleShadows, onToggleScale, onTimeScale, onToggleTop, onTogglePlan, onToggleMarkers, onToggleBalloons, getEquipment, onOpenStudio, onToggleFly }) {
    this.getEquipment = getEquipment;
    this.root = document.createElement('div');
    this.root.id = 'hud';
    this.root.innerHTML = `
      <div id="crosshair"></div>
      <div id="hint"></div>
      <div id="status" role="status"><span class="dot"></span><span class="label">—</span><span class="alarm"></span></div>
      <div id="toasts" aria-live="polite"></div>
      <div id="keys"><span><kbd>W A S D</kbd>mover</span><span><kbd>E</kbd>interagir</span><span><kbd>Esc</kbd>menu</span></div>`;
    document.body.appendChild(this.root);

    const sw = (opt, title, checked = false) => `<label class="switch">${title}<input type="checkbox" data-opt="${opt}"${checked ? ' checked' : ''}></label>`;
    const help = TOUCH
      ? [['Analógico (esquerda)', 'Andar'], ['Arrastar a tela', 'Olhar'], ['Tocar / Interagir', 'Usar o que está na mira'], ['☰', 'Menu']]
      : [['<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd>', 'Andar'], ['<kbd>Shift</kbd>', 'Correr'], ['<kbd>E</kbd> ou clique', 'Interagir'], ['<kbd>1</kbd>–<kbd>9</kbd>', 'Ir para um ponto'], ['<kbd>F</kbd>', 'Modo voar: <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> · <kbd>Espaço</kbd> sobe · <kbd>C</kbd> desce · <kbd>Shift</kbd> rápido'], ['<kbd>Esc</kbd>', 'Menu']];

    this.menu = document.createElement('div');
    this.menu.id = 'menu';
    const plant = globalThis.TEKNIKE_PLANT;   // planta do TLM: sem células nem garras
    this.menu.innerHTML = `
      <div class="card" role="dialog" aria-label="Menu">
        <div class="top">
          <img class="logo" src="/brand/teknike-logo.png" alt="Teknike" />
          <span class="state"><span class="dot"></span><span class="txt">—</span></span>
        </div>
        <section class="screen on" data-screen="home">
          <h2 class="title">${plant ? plant.title : 'Vibra Foods — Sete Lagoas'}</h2>
          <button class="btn btn--primary enter" data-act="resume">${plant ? 'Entrar na fábrica' : 'Entrar na célula'}</button>
          <div class="nav">
            <button class="item" data-go="places">Ir para um ponto</button>
            <button class="item" data-go="op">Operação</button>
            <button class="item" data-go="eq">Equipamentos</button>
            ${plant ? '' : '<button class="item" data-studio>Troca de garras<span class="v">robôs 01 e 02</span></button>'}
            <button class="item" data-go="settings">Configurações</button>
            <button class="item" data-go="help">Ajuda</button>
          </div>
        </section>
        <section class="screen" data-screen="places">
          <button class="back" data-go="home">Voltar</button>
          <h2 class="title">Ir para um ponto</h2>
          <div class="nav">${layout.teleportPoints.map((t) => `<button class="item" data-tp="${t.id}">${sentence(t.name)}</button>`).join('')}</div>
        </section>
        <section class="screen" data-screen="op">
          <button class="back" data-go="home">Voltar</button>
          <h2 class="title">Operação</h2>
          <div class="grid2">
            <button class="btn btn--run" data-sys="start">Ligar</button>
            <button class="btn" data-sys="stop">Parar</button>
            <button class="btn btn--reset" data-sys="reset">Rearmar</button>
            <button class="btn" data-sys="manual">Manual / auto</button>
          </div>
          <button class="btn btn--danger wide" data-sys="estop">Parada de emergência</button>
          <h3>Velocidade</h3>
          <div class="seg" role="group" aria-label="Velocidade">${[1, 2, 4].map((s) => `<button data-speed="${s}" class="${s === 1 ? 'on' : ''}">${s}×</button>`).join('')}</div>
          <h3>Últimos eventos</h3>
          <div class="log" id="log"></div>
        </section>
        <section class="screen" data-screen="eq"><div id="equipment"></div></section>
        <section class="screen" data-screen="settings">
          <button class="back" data-go="home">Voltar</button>
          <h2 class="title">Configurações</h2>
          ${onToggleFly && !TOUCH ? sw('fly', 'Modo voar (tecla F)') : ''}
          ${sw('shadows', 'Sombras', true)}
          ${sw('scale', 'Pessoa de referência (1,72 m)')}
          ${sw('debug', 'Painel de desempenho')}
          <h3>Calibração</h3>
          ${sw('top', 'Vista superior')}
          ${sw('plan', 'Planta 2D')}
          ${sw('markers', 'Marcadores de distância')}
        </section>
        <section class="screen" data-screen="help">
          <button class="back" data-go="home">Voltar</button>
          <h2 class="title">Ajuda</h2>
          <table class="keys">${help.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
        </section>
      </div>`;
    document.body.appendChild(this.menu);

    this.equipment = new EquipmentPanel({
      mount: this.menu.querySelector('#equipment'),
      getData: getEquipment ?? (() => ({ robots: [], tools: [], cells: [] })),
      onLocate: (tp) => { onTeleport(tp); onResume(); },
      onBack: () => this.go('home'),
    });

    this.menu.addEventListener('click', (e) => {
      // toque fora do cartão = voltar à célula (ignora o mesmo toque que acabou de abrir o menu no celular)
      if (e.target === this.menu) { if (performance.now() - (this.openedAt ?? 0) > 450) onResume(); return; }
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.go) this.go(b.dataset.go);
      if (b.dataset.act === 'resume') onResume();
      if (b.dataset.tp) { onTeleport(b.dataset.tp); onResume(); }
      if (b.dataset.sys) {
        const s = ctx.state;
        ({ start: () => s.start('MENU'), stop: () => s.stop('MENU'), reset: () => s.reset('MENU'), estop: () => s.emergencyStop('MENU'), manual: () => s.setManual(!s.manualMode, 'MENU') })[b.dataset.sys]();
      }
      if (b.dataset.studio !== undefined) onOpenStudio?.(b.dataset.robot ?? null);   // personalização da planta (blueprint)
      if (b.dataset.speed) {
        this.menu.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
        onTimeScale(Number(b.dataset.speed));
      }
    });
    this.menu.addEventListener('change', (e) => {
      const o = e.target.dataset.opt;
      if (o === 'debug') onToggleDebug(e.target.checked);
      if (o === 'shadows') onToggleShadows(e.target.checked);
      if (o === 'scale') onToggleScale(e.target.checked);
      if (o === 'top') onToggleTop?.();
      if (o === 'plan') onTogglePlan?.();
      if (o === 'markers') onToggleMarkers?.();
      if (o === 'balloons') onToggleBalloons?.(e.target.checked);
      if (o === 'fly') onToggleFly?.(e.target.checked);
    });

    this.statusEl = this.root.querySelector('#status');
    this.stateEl = this.menu.querySelector('.state');
    this.hintEl = this.root.querySelector('#hint');
    this.toastEl = this.root.querySelector('#toasts');
    this.logEl = this.menu.querySelector('#log');

    ctx.bus.on('state:changed', () => this.refreshStatus());
    ctx.bus.on('alarm:changed', () => this.refreshStatus());
    ctx.bus.on('toast', ({ text }) => this.toast(text));
    ctx.bus.on('reset:denied', ({ reasons }) => this.toast(`Rearme não permitido: ${reasons.join(' / ')}`));
    ctx.bus.on('log', ({ text }) => {
      const d = document.createElement('div');
      d.textContent = text;
      this.logEl.prepend(d);
      while (this.logEl.childElementCount > 20) this.logEl.lastChild.remove();
    });
    this.refreshStatus();
  }

  /** Mostra uma tela do menu (início, ir para, operação, equipamentos, configurações, ajuda). */
  go(id) {
    this.menu.querySelectorAll('[data-screen]').forEach((s) => s.classList.toggle('on', s.dataset.screen === id));
    clearInterval(this.eqTimer);
    if (id === 'eq') {
      this.equipment.reset();
      this.equipment.render();
      // estado ao vivo dos robôs (só enquanto a tela de equipamentos está aberta)
      this.eqTimer = setInterval(() => { if (this.menu.classList.contains('open') && this.equipment.view.idx !== null) this.equipment.render(); }, 2000);
    }
  }

  setOption(name, value) {
    const el = this.menu.querySelector(`[data-opt="${name}"]`);
    if (el) el.checked = value;
  }

  showMenu(show) {
    if (show && !this.menu.classList.contains('open')) {
      this.go('home');
      this.openedAt = performance.now();
    }
    this.menu.classList.toggle('open', show);
    this.root.classList.toggle('dim', show);
  }

  setVisible(v) {
    this.root.style.display = v ? '' : 'none';
    if (!v) this.menu.classList.remove('open');
  }

  setHint(text) {
    this.hintEl.textContent = text ? sentence(text).replace(/ — \[e\] /, ' · E para ') : '';
    this.hintEl.style.opacity = text ? 1 : 0;
  }

  refreshStatus() {
    const s = ctx.state.state;
    const label = sentence(StateLabels[s]);
    const a = ctx.state.alarms;
    this.statusEl.className = STATE_CLASS[s];
    this.statusEl.querySelector('.label').textContent = label;
    this.statusEl.querySelector('.alarm').textContent = a.length ? sentence(a[0]) : '';
    this.stateEl.className = `state ${STATE_CLASS[s]}`;
    this.stateEl.querySelector('.txt').textContent = label;
  }

  toast(text) {
    const d = document.createElement('div');
    d.className = 'toast';
    d.textContent = text;
    this.toastEl.appendChild(d);
    setTimeout(() => d.classList.add('out'), 2800);
    setTimeout(() => d.remove(), 3400);
  }
}
