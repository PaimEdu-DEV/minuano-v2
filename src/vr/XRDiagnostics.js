/**
 * DIAGNÓSTICO WebXR — executa os testes REAIS de compatibilidade antes de declarar "VR indisponível"
 * e devolve um veredito com motivo e correção sugerida.
 *
 * Distingue os casos:
 *   insecure     página fora de contexto seguro (HTTP fora de localhost) → navegador oculta navigator.xr
 *   no-api       contexto seguro, mas o navegador não tem WebXR
 *   policy       Permissions-Policy bloqueia xr-spatial-tracking
 *   unsupported  WebXR existe, mas immersive-vr não é suportado (sem headset/runtime)
 *   error        exceção ao consultar o suporte
 *   ready        immersive-vr suportado → sessão pode ser solicitada (por gesto do usuário)
 * Erros posteriores de requestSession/setSession são registrados em `report.session*`.
 */
export const XRVerdict = Object.freeze({
  INSECURE: 'insecure', NO_API: 'no-api', POLICY: 'policy', UNSUPPORTED: 'unsupported', ERROR: 'error', READY: 'ready',
});

export function browserName() {
  const ua = navigator.userAgent;
  if (/OculusBrowser\/([\d.]+)/.test(ua)) return `Meta Quest Browser ${RegExp.$1}`;
  if (/PicoBrowser|Pico/i.test(ua)) return 'Pico Browser';
  if (/Wolvic/i.test(ua)) return 'Wolvic';
  if (/Edg\/([\d.]+)/.test(ua)) return `Edge ${RegExp.$1}`;
  if (/Chrome\/([\d.]+)/.test(ua)) return `Chrome ${RegExp.$1}`;
  if (/Firefox\/([\d.]+)/.test(ua)) return `Firefox ${RegExp.$1}`;
  if (/Safari\//.test(ua)) return 'Safari';
  return 'desconhecido';
}

function policyAllowsXR() {
  try {
    const pp = document.permissionsPolicy ?? document.featurePolicy;
    if (pp?.allowsFeature) return pp.allowsFeature('xr-spatial-tracking');
  } catch { /* API ausente */ }
  return null; // indeterminado (navegador não expõe a API)
}

/** URL HTTPS equivalente (mesmo host, porta do servidor HTTPS de desenvolvimento). */
export function httpsUrl() {
  const port = location.port && location.port !== '5174' ? location.port : '5173';
  return `https://${location.hostname}:${port}${location.pathname}${location.search}`;
}

export async function diagnoseXR(renderer = null) {
  const r = {
    time: new Date().toLocaleTimeString('pt-BR'),
    browser: browserName(),
    userAgent: navigator.userAgent,
    url: location.href,
    protocol: location.protocol.replace(':', ''),
    host: location.hostname,
    secureContext: window.isSecureContext,
    xrApi: 'xr' in navigator && !!navigator.xr,
    isSessionSupportedFn: typeof navigator.xr?.isSessionSupported === 'function',
    permissionsPolicy: policyAllowsXR(),
    immersiveVR: null,
    immersiveAR: null,
    rendererType: renderer ? (renderer.isWebGPURenderer ? 'WebGPURenderer' : 'WebGLRenderer') : '—',
    webgl2: renderer?.capabilities?.isWebGL2 ?? null,
    rendererXR: renderer ? !!renderer.xr?.enabled : null,
    xrCompatible: null,
    error: null,
    verdict: null,
    reason: '',
    fix: '',
  };

  if (!r.secureContext) {
    r.verdict = XRVerdict.INSECURE;
    r.reason = `Página carregada via ${r.protocol.toUpperCase()} em ${r.host}: WebXR exige contexto seguro (HTTPS ou localhost).`;
    r.fix = `Abra ${httpsUrl()} (npm run dev) ou use o cabo USB (npm run vr:usb).`;
    return r;
  }
  if (!r.xrApi) {
    r.verdict = XRVerdict.NO_API;
    r.reason = `O navegador (${r.browser}) não expõe navigator.xr.`;
    r.fix = 'Use o navegador do óculos (Meta Quest Browser) ou Chrome/Edge com o óculos conectado (Link/SteamVR).';
    return r;
  }
  if (r.permissionsPolicy === false) {
    r.verdict = XRVerdict.POLICY;
    r.reason = 'Permissions-Policy bloqueia xr-spatial-tracking neste documento (iframe ou cabeçalho do servidor).';
    r.fix = 'Abra a página diretamente (fora de iframes) ou permita xr-spatial-tracking=(self).';
    return r;
  }
  try {
    r.immersiveVR = await navigator.xr.isSessionSupported('immersive-vr');
  } catch (e) {
    r.verdict = XRVerdict.ERROR;
    r.error = `${e.name}: ${e.message}`;
    r.reason = `isSessionSupported('immersive-vr') falhou — ${r.error}`;
    r.fix = e.name === 'SecurityError' ? 'Bloqueio de segurança/política do navegador.' : 'Veja o console do navegador.';
    console.error('[WebXR] isSessionSupported falhou', e);
    return r;
  }
  try { r.immersiveAR = await navigator.xr.isSessionSupported('immersive-ar'); } catch { r.immersiveAR = false; }

  // contexto WebGL compatível com XR (falha aqui também impede a sessão).
  // Só faz sentido com um dispositivo XR presente: sem ele o Chrome sempre rejeita com InvalidStateError.
  const gl = renderer?.getContext?.();
  if (r.immersiveVR && gl?.makeXRCompatible) {
    try {
      await gl.makeXRCompatible();
      r.xrCompatible = true;
    } catch (e) {
      r.xrCompatible = false;
      r.error = `makeXRCompatible: ${e.name}: ${e.message}`;
      console.error('[WebXR] makeXRCompatible falhou', e);
    }
  }

  if (!r.immersiveVR) {
    r.verdict = XRVerdict.UNSUPPORTED;
    r.reason = 'WebXR disponível, mas immersive-vr não é suportado: nenhum headset/runtime VR ativo neste dispositivo.';
    r.fix = 'No PC: conecte o óculos via Quest Link/Air Link (ou SteamVR). No óculos: use o Meta Quest Browser.';
    return r;
  }
  if (r.xrCompatible === false) {
    r.verdict = XRVerdict.ERROR;
    r.reason = 'O contexto WebGL não pôde ser tornado compatível com XR.';
    r.fix = 'Feche outras abas 3D, atualize o navegador ou reinicie o óculos.';
    return r;
  }
  r.verdict = XRVerdict.READY;
  r.reason = 'immersive-vr suportado — pronto para entrar em VR.';
  return r;
}

/** Linhas "rótulo: valor" para painéis de diagnóstico. */
export function reportRows(r, live = {}) {
  const ok = (v) => (v === true ? 'OK' : v === false ? 'FALHOU' : '—');
  return [
    ['Browser', r.browser],
    ['URL', `${r.protocol}://${r.host}`],
    ['Secure Context', ok(r.secureContext)],
    ['WebXR API (navigator.xr)', r.xrApi ? 'OK' : 'AUSENTE'],
    ['isSessionSupported', r.isSessionSupportedFn ? 'OK' : '—'],
    ['Permissions-Policy (xr)', r.permissionsPolicy === null ? 'não informada' : ok(r.permissionsPolicy)],
    ['Immersive VR', r.immersiveVR === null ? '—' : r.immersiveVR ? 'SUPPORTED' : 'NOT SUPPORTED'],
    ['Immersive AR', r.immersiveAR === null ? '—' : r.immersiveAR ? 'supported' : 'não'],
    ['Renderer', `${r.rendererType}${r.webgl2 ? ' (WebGL2)' : ''}`],
    ['Renderer XR', r.rendererXR === null ? '—' : r.rendererXR ? 'ENABLED' : 'DISABLED'],
    ['XR Compatible (GL)', r.xrCompatible === null && r.immersiveVR === false ? 'n/a (sem dispositivo XR)' : ok(r.xrCompatible)],
    ['Session', live.session ?? 'inactive'],
    ['Reference Space', live.referenceSpace ?? '—'],
    ['Controllers', live.controllers ?? '—'],
    ...(r.sessionError ? [['Último erro', r.sessionError]] : []),
  ];
}

/** 'local-floor' quando o dispositivo oferece; senão 'local'. */
export async function pickReferenceSpace(session) {
  try {
    await session.requestReferenceSpace('local-floor');
    return 'local-floor';
  } catch (e) {
    console.warn('[WebXR] local-floor indisponível, usando local', e);
    return 'local';
  }
}
