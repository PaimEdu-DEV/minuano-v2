import { industrialConfig } from '../config/industrialConfig.js';
import { diagnoseXR, reportRows, httpsUrl, pickReferenceSpace, XRVerdict } from './XRDiagnostics.js';

/**
 * Ciclo de vida da sessão WebXR (immersive-vr) integrado à UI do projeto.
 *
 * Estados do botão:   VERIFICANDO VR… → ENTRAR EM VR → CONECTANDO… → SAIR DO VR → ENTRAR EM VR
 *                     ou VR INDISPONÍVEL (somente após TODOS os testes reais do XRDiagnostics),
 *                     sempre com o motivo e a correção visíveis.
 *
 * • requestSession() é chamado de forma síncrona dentro do clique (exigência de gesto do usuário).
 * • Espaço de referência: 'local-floor' (altura real do piso); se o dispositivo não suportar,
 *   cai para 'local' e o app compensa a altura dos olhos (onStart recebe { referenceSpace }).
 * • Toda falha (isSessionSupported, requestSession, setSession) é capturada, exibida e logada.
 */
export class VRSession {
  constructor({ renderer, onStart, onEnd, getLiveInfo = null }) {
    this.renderer = renderer;
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.getLiveInfo = getLiveInfo;
    this.session = null;
    this.state = 'checking';
    this.referenceSpace = null;
    this.report = null;
    this.launchMode = new URLSearchParams(location.search).get('vr') === '1';

    // botão (visual do projeto)
    const b = document.createElement('button');
    b.id = 'vr-button';
    b.type = 'button';
    b.innerHTML = '<span class="t">VERIFICANDO VR…</span><span class="r"></span>';
    b.disabled = true;
    document.body.appendChild(b);
    this.button = b;
    b.addEventListener('click', () => this.onButton());

    // painel WEBXR STATUS (abre sozinho com ?xrdebug ou em falha crítica; o botão também o abre)
    this.panel = document.createElement('div');
    this.panel.id = 'xr-status';
    this.panel.innerHTML = '<div class="h">WEBXR STATUS <button type="button" class="x" title="fechar">×</button></div><div class="rows"></div><div class="fix"></div><div class="links"><a href="/vr-test" target="_blank" rel="noopener">abrir /vr-test</a></div>';
    document.body.appendChild(this.panel);
    this.panel.querySelector('.x').addEventListener('click', () => this.panel.classList.remove('open'));
    const showDebug = new URLSearchParams(location.search).has('xrdebug');
    this.autoPanel = showDebug;

    // Página aberta a partir de uma sessão imersiva: o navegador concede a entrada direta.
    navigator.xr?.addEventListener?.('sessiongranted', () => { if (!this.session) this.enter(); });
    navigator.xr?.addEventListener?.('devicechange', () => this.check());

    this.check();
  }

  setButton(text, reason = '', cls = '') {
    this.button.querySelector('.t').textContent = text;
    this.button.querySelector('.r').textContent = reason;
    this.button.className = cls;
    this.button.title = reason;
  }

  /** Executa os testes reais de compatibilidade e atualiza o botão e o painel. */
  async check() {
    this.state = 'checking';
    this.setButton('VERIFICANDO VR…');
    this.button.disabled = true;
    try {
      this.report = await diagnoseXR(this.renderer);
    } catch (e) {
      console.error('[WebXR] diagnóstico falhou', e);
      this.report = { verdict: XRVerdict.ERROR, reason: `${e.name}: ${e.message}`, fix: 'Veja o console do navegador.' };
    }
    const r = this.report;
    console.info('[WebXR] diagnóstico:', r);
    if (r.verdict === XRVerdict.READY) {
      this.state = 'ready';
      this.button.disabled = false;
      this.setButton('ENTRAR EM VR', '', 'ready');
      if (this.launchMode) this.showLaunchOverlay();
    } else {
      this.state = 'unavailable';
      // clicável: abre o painel com o motivo detalhado e a correção
      this.button.disabled = false;
      this.setButton('VR INDISPONÍVEL', r.reason, 'off');
      if (this.autoPanel || r.verdict === XRVerdict.INSECURE) this.panel.classList.add('open');
    }
    this.renderPanel();
  }

  onButton() {
    if (this.session) {
      this.session.end().catch((e) => console.error('[WebXR] session.end falhou', e));
      return;
    }
    if (this.state === 'ready') this.enter();
    else {
      this.panel.classList.toggle('open');
      this.renderPanel();
    }
  }

  renderPanel() {
    if (!this.report) return;
    const live = this.getLiveInfo?.() ?? {};
    live.session = this.session ? 'ACTIVE (immersive-vr)' : this.state === 'connecting' ? 'requesting…' : 'inactive';
    live.referenceSpace = this.referenceSpace ?? '—';
    const rows = reportRows(this.report, live);
    this.panel.querySelector('.rows').innerHTML = rows
      .map(([k, v]) => `<div><span>${k}</span><b class="${/FALHOU|AUSENTE|NOT SUPPORTED|^HTTP/.test(v) ? 'bad' : /OK|SUPPORTED|ENABLED|ACTIVE/.test(v) ? 'ok' : ''}">${escapeHtml(String(v))}</b></div>`)
      .join('');
    const r = this.report;
    const fixEl = this.panel.querySelector('.fix');
    if (r.verdict === XRVerdict.READY && !r.sessionError) fixEl.innerHTML = `<b class="ok">VR Session: READY</b>`;
    else {
      const link = r.verdict === XRVerdict.INSECURE ? ` <a href="${httpsUrl()}">${httpsUrl()}</a>` : '';
      fixEl.innerHTML = `<b class="bad">Motivo:</b> ${escapeHtml(r.sessionError ? `sessão falhou — ${r.sessionError}` : r.reason)}<br><b>Correção:</b> ${escapeHtml(r.fix || '')}${link}`;
    }
  }

  /** Tela cheia "toque para entrar em VR" (abertura direta no óculos, ?vr=1). */
  showLaunchOverlay() {
    if (!this.overlay) {
      const o = document.createElement('div');
      o.id = 'vr-launch';
      o.innerHTML = `
        <div class="box">
          <img class="logo" src="/brand/teknike-logo.png" alt="Teknike" />
          <div class="t1">Célula de paletização robotizada</div>
          <div class="go">Entrar no VR</div>
          <div class="t2">Aperte o gatilho em qualquer ponto da tela</div>
          <button class="skip" type="button">Continuar sem VR</button>
        </div>`;
      o.addEventListener('click', (e) => {
        if (e.target.closest('.skip')) {
          o.classList.remove('open');
          return;
        }
        this.enter();
      });
      document.body.appendChild(o);
      this.overlay = o;
    }
    this.overlay.classList.add('open');
  }

  /** DEVE ser chamado a partir de um gesto do usuário (clique/gatilho). */
  enter() {
    if (this.session || this.state === 'connecting') return;
    const xr = this.renderer.xr;
    if (!navigator.xr) {
      this.check();
      return;
    }
    this.state = 'connecting';
    this.setButton('CONECTANDO…', '', 'busy');
    this.button.disabled = true;
    xr.setReferenceSpaceType('local-floor');
    xr.setFramebufferScaleFactor(industrialConfig.rendering.xrFramebufferScale);
    xr.setFoveation(industrialConfig.rendering.xrFoveation);
    // chamada SÍNCRONA dentro do gesto do usuário (nenhum await antes daqui)
    const request = navigator.xr.requestSession('immersive-vr', {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
    });
    this.start(request);
  }

  async start(request) {
    const xr = this.renderer.xr;
    let session;
    try {
      session = await request;
    } catch (e) {
      return this.fail('requestSession', e);
    }
    session.addEventListener('end', () => this.ended());
    // escolhe o espaço de referência ANTES do setSession (um único setSession por sessão):
    // dispositivo sem 'local-floor' → 'local' (altura dos olhos compensada pelo app)
    this.referenceSpace = await pickReferenceSpace(session);
    try {
      xr.setReferenceSpaceType(this.referenceSpace);
      await xr.setSession(session);
    } catch (e) {
      session.end().catch(() => {});
      return this.fail('renderer.xr.setSession', e);
    }
    try {
      xr.setFoveation(industrialConfig.rendering.xrFoveation);
      const fr = industrialConfig.rendering.xrTargetFrameRate;
      if (session.updateTargetFrameRate && session.supportedFrameRates?.includes(fr)) {
        session.updateTargetFrameRate(fr).catch((e) => console.warn('[WebXR] updateTargetFrameRate', e));
      }
    } catch (e) {
      console.warn('[WebXR] ajuste opcional falhou', e);
    }
    this.session = session;
    this.state = 'active';
    this.report.sessionError = null;
    this.overlay?.classList.remove('open');
    this.button.disabled = false;
    this.setButton('SAIR DO VR', '', 'active');
    console.info(`[WebXR] sessão ativa · referência ${this.referenceSpace} · modo ${session.environmentBlendMode ?? 'opaque'}`);
    this.renderPanel();
    this.onStart?.(session, { referenceSpace: this.referenceSpace });
  }

  fail(where, e) {
    const msg = `${where}: ${e?.name ?? 'Erro'} — ${e?.message ?? e}`;
    console.error(`[WebXR] ${where} falhou`, e);
    this.state = 'ready';
    if (this.report) {
      this.report.sessionError = msg;
      this.report.fix = e?.name === 'SecurityError'
        ? 'O navegador exige um gesto direto do usuário e contexto seguro — toque no botão novamente.'
        : e?.name === 'NotSupportedError'
          ? 'Um recurso obrigatório da sessão não é suportado por este dispositivo.'
          : 'Tente novamente; se persistir, reinicie o navegador do óculos.';
    }
    this.button.disabled = false;
    this.setButton('ENTRAR EM VR', `falhou: ${e?.name ?? 'erro'}`, 'ready warn');
    this.panel.classList.add('open');
    this.renderPanel();
  }

  ended() {
    this.session = null;
    this.state = 'ready';
    this.referenceSpace = null;
    this.button.disabled = false;
    this.setButton('ENTRAR EM VR', '', 'ready');
    this.renderPanel();
    this.onEnd?.();
    if (this.launchMode) this.showLaunchOverlay();
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
