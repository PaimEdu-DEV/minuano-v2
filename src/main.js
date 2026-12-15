import './ui/styles.css';
import * as THREE from 'three';
import { SceneManager } from './scene/SceneManager.js';
import { ctx } from './systems/AppContext.js';
import { tags } from './systems/TagRegistry.js';
import { productBank } from './systems/ProductBank.js';
import { officialAsset } from './assets/OfficialPalletizerAsset.js';
import { labelAtlas } from './materials/LabelAtlas.js';
import { cellLayout } from './config/cellLayout.js';
import { StandardBeltSkin } from './conveyors/StandardBeltSkin.js';
import { loadRotoplat } from './conveyors/RotoplatWrapper.js';
// logos OFICIAIS da Teknike (pasta imagens/ do projeto) — reutilizadas, não recriadas
import logoFullUrl from '../imagens/teknike-logo-atualizada.png';
import logoIconUrl from '../imagens/TEK.png';

/**
 * Bootstrap — Célula de Paletização Robotizada Teknike (Three.js + WebXR).
 * 1. carrega as logos oficiais e o modelo oficial da paletizadora (derivado VR)
 * 2. monta a cena (layout real: 2 carrosséis × 8 posições, mezanino, sorter elevado)
 */
const loading = document.getElementById('loading');
const step = document.getElementById('loading-step');
const $ = (id) => document.getElementById(id);

// ── tela de carregamento: ícone Teknike que se preenche com o progresso, barra e % (etapas com peso) ──
const STEPS = { brand: [0, 6], model: [6, 34], env: [34, 50], line: [50, 66], cells: [66, 84], opt: [84, 99] };
let shown = 0;
function setPct(p) {
  shown = Math.max(shown, Math.min(100, p));
  const fill = $('ld-fill'), pct = $('ld-pct'), mark = $('ld-mark');
  if (fill) fill.style.width = `${shown}%`;
  if (pct) pct.textContent = `${Math.round(shown)}%`;
  mark?.style.setProperty('--fill', `${100 - shown}%`);   // o ícone enche de baixo para cima
}
/** Etapa `key` em andamento: % de início da etapa; espera a tela pintar. (Sem textos na tela.) */
const loadT = []; let loadLast = performance.now();
function progress(key, text) {
  const now = performance.now(); loadT.push(`${key}${text ? ' (' + text.slice(0, 24) + ')' : ''} ${Math.round(now - loadLast)}ms`); loadLast = now;   // tempo da etapa anterior
  if (STEPS[key]) setPct(STEPS[key][0]);
  // pinta antes de seguir; em aba de fundo (sem quadros) segue pelo tempo — o carregamento nunca para
  return new Promise((r) => {
    let done = false;
    const go = () => { if (!done) { done = true; r(); } };
    requestAnimationFrame(() => requestAnimationFrame(go));
    setTimeout(go, 60);
  });
}
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Imagem não carregada: ${url}`));
    img.src = url;
  });
}

async function boot() {
  await new Promise((r) => setTimeout(r, 0)); // deixa a tela de carregamento aparecer
  await progress('brand', 'Identidade Teknike');
  const [full, icon] = await Promise.all([loadImage(logoFullUrl), loadImage(logoIconUrl)]);
  labelAtlas.registerImage('logoFull', full);
  labelAtlas.registerImage('logoIcon', icon);
  await progress('model', 'Modelo oficial da paletizadora');
  const [m0, m1] = STEPS.model;
  const [, standardSkin, rotoplat] = await Promise.all([officialAsset.load(import.meta.env.BASE_URL + cellLayout.officialModel.url, (e) => {
    if (!e.total) return;
    setPct(m0 + ((m1 - m0) * e.loaded) / e.total);
  }), StandardBeltSkin.load(), loadRotoplat()]);

  const app = new SceneManager(document.getElementById('app'));
  await app.build(progress, { standardSkin, rotoplat });
  progress('fim'); console.info('[CARREGAMENTO]', Math.round(performance.now()), 'ms total ·', loadT.slice(1).join(' · '));
  app.start();
  setPct(100);
  setTimeout(() => loading?.classList.add('done'), 250);
  setTimeout(() => loading?.remove(), 1000);

  // API de depuração / integração futura (console do navegador)
  window.teknike = {
    ctx,
    tags,
    app,
    auditLayout: () => app.auditLayout(),
    snapshot: () => app.cells.map((c) => c.snapshot()),
    positions: () => app.cells.flatMap((c) => c.carousel.palletPositions.map((p) => p.toJSON())),
    bench: () => app.bench(),
    productBank,
    profile: (p) => app.setProfile(p),
    asset: officialAsset,
    THREE, // depuração no console
  };
}

// offline: guarda o app no aparelho (óculos / PC) depois da primeira abertura
if (import.meta.env.PROD && 'serviceWorker' in navigator && !window.TEKNIKE_LOCAL) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  // versão nova do app instalada por cima de uma antiga: recarrega 1 vez para não ficar mostrando a cópia velha
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
}

boot().catch((err) => {
  console.error(err);
  loading?.classList.add('error');
  if (step) step.textContent = `Erro: ${err.message}`;
});
