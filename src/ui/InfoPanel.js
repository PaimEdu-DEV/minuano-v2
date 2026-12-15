import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { layout } from '../config/layout.js';
import { PositionStateColor } from '../carousel/CarouselPosition.js';
import { interactables } from '../interaction/Interactable.js';
import { colliders } from '../interaction/Colliders.js';
import { box, boxOn } from '../scene/Prims.js';

const W = 640;
const CH = 720;          // canvas 640 × 720 → tela 0,80 × 0,90 m
const SCREEN_W = 0.8;
const SCREEN_H = 0.9;
const CENTER_Y = 2.2;    // centro da tela acima do piso (acima da linha dos olhos, sem tapar a célula)
const HOLD = 6;          // s mantendo o último equipamento selecionado antes de voltar ao padrão
const HEADER = 64;
const FONT = "'Archivo', 'Segoe UI', Arial, sans-serif";
// logo oficial (imagem) no cabeçalho; ao carregar a imagem/fonte, as telas se redesenham
const LOGO = new Image();
const panels = [];
const invalidate = () => { for (const p of panels) for (const d of p.displays ?? []) d.sig = null; };
LOGO.onload = invalidate;
LOGO.src = '/brand/teknike-logo.png';
document.fonts?.ready.then(invalidate);
const sentence = (s) => { const t = String(s).toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };
const _p = new THREE.Vector3();

/**
 * Displays de status INSTALADOS na planta (cellLayout.statusDisplays): tela em caixa metálica,
 * presa por suportes a um poste próprio com placa de base — nada flutua no ar.
 *
 * Mantém a API do antigo painel espacial (usada pelo InteractionSystem):
 *   show(interactable) — equipamento focado → aparece no display responsável pela área dele
 *   hide()             — foco perdido → o display mantém a seleção por HOLD s e volta ao padrão
 *   refreshTimer = 0   — força redesenho imediato (ex.: após uma interação)
 * Sem seleção, cada display mostra o seu equipamento padrão (robô da célula / sorter) ao vivo.
 * O conteúdo continua dinâmico: getInfo() é lido a `panelRefreshHz` e a textura só é reenviada
 * quando o conteúdo muda.
 */
export class InfoPanel {
  constructor(scene, defs = layout.statusDisplays) {
    this.refreshTimer = 0;
    this.focus = null;
    this.lineY = layout.boxLine.top - 0.5; // equipamentos acima disto pertencem à linha aérea
    this.displays = defs.map((def) => this.build(scene, def));
    panels.push(this);
  }

  build(scene, def) {
    const root = new THREE.Group();
    root.name = `StatusDisplay:${def.id}`;
    root.position.set(def.x, def.y ?? 0, def.z);
    root.rotation.y = THREE.MathUtils.degToRad(def.yaw ?? 0);
    scene.add(root);

    // estrutura: placa de base, poste quadrado, suportes e caixa da tela (estática → fundida pelo Batcher)
    const yC = CENTER_Y;
    const housingD = 0.07, housingZ = 0.12;          // caixa à frente do poste
    const top = yC + SCREEN_H / 2 + 0.04;
    boxOn(root, 0.3, 0.012, 0.3, 'steelDark', 0, 0, 0);                         // placa de base
    boxOn(root, 0.08, top, 0.08, 'steelPainted', 0, 0.012, 0);                  // poste 80 × 80
    box(root, 0.09, 0.012, 0.09, 'steelDark', 0, top + 0.018, 0);               // tampa do poste
    for (const dy of [-SCREEN_H / 2 + 0.12, SCREEN_H / 2 - 0.12]) {
      box(root, 0.16, 0.06, housingZ - 0.04 - housingD / 2 + 0.002, 'steelDark', 0, yC + dy, (0.04 + housingZ - housingD / 2) / 2); // suporte
    }
    box(root, SCREEN_W + 0.06, SCREEN_H + 0.06, housingD, 'steelDark', 0, yC, housingZ); // caixa da tela

    // tela (textura dinâmica — fora da fusão estática)
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = CH;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(SCREEN_W, SCREEN_H),
      new THREE.MeshBasicMaterial({ name: `display:${def.id}`, map: texture, toneMapped: false }),
    );
    screen.name = `StatusDisplayScreen:${def.id}`;
    screen.position.set(0, yC, housingZ + housingD / 2 + 0.002);
    screen.userData.noBake = true;
    screen.raycast = () => {};
    root.add(screen);

    // poste no piso: obstáculo para a caminhada / teleporte
    if (!(def.y > 0)) {
      const yaw = root.rotation.y;
      colliders.addBox(def.x + Math.sin(yaw) * 0.05, def.z + Math.cos(yaw) * 0.05, 0.3, 0.4, yaw, { tag: def.id });
    }

    return { def, root, canvas, g: canvas.getContext('2d'), texture, screen, selected: null, hold: 0, sig: null, fallback: null };
  }

  /** Display responsável pelo equipamento: linha aérea de caixas (acima de ~2,8 m) ou a célula mais próxima. */
  displayFor(it) {
    it.proxy.getWorldPosition(_p);
    const onLine = _p.y >= this.lineY && it.kind !== 'robot' && it.kind !== 'table';
    let best = null, bestD = Infinity;
    for (const d of this.displays) {
      if ((d.def.scope === 'line') !== onLine) continue;
      const dist = Math.hypot(d.def.x - _p.x, d.def.z - _p.z);
      if (dist < bestD) { bestD = dist; best = d; }
    }
    return best ?? this.displays[0];
  }

  show(interactable) {
    this.focus = interactable;
    const d = this.displayFor(interactable);
    if (!d) return;   // planta sem painel de informações nesta área
    if (d.selected !== interactable) this.refreshTimer = 0;
    d.selected = interactable;
    d.hold = HOLD;
  }

  hide() {
    this.focus = null;
  }

  update(dt) {
    for (const d of this.displays) {
      if (d.selected && d.selected !== this.focus) {
        d.hold -= dt;
        if (d.hold <= 0) d.selected = null;
      }
    }
    this.refreshTimer -= dt;
    if (this.refreshTimer > 0) return;
    this.refreshTimer = 1 / industrialConfig.ui.panelRefreshHz;
    for (const d of this.displays) {
      if (d.def.default && !d.fallback) d.fallback = interactables.find((i) => i.id === d.def.default) ?? null;
      const it = d.selected ?? d.fallback;
      const info = it ? it.getInfo() : { title: d.def.name, rows: [] };
      const mode = d.selected ? 'SELECIONADO' : 'AO VIVO';
      // só redesenha (e reenvia a textura à GPU) quando o conteúdo realmente mudou
      const sig = mode + JSON.stringify(info);
      if (sig === d.sig) continue;
      d.sig = sig;
      draw(d, info, mode);
    }
  }
}

function draw(d, info, mode) {
  const g = d.g;
  g.fillStyle = '#123a24';
  g.fillRect(0, 0, W, CH);
  // cabeçalho claro com o logo oficial e a identificação do display
  g.fillStyle = '#f3f5f7';
  g.fillRect(0, 0, W, HEADER);
  if (LOGO.complete && LOGO.naturalWidth) {
    const h = HEADER - 18, w = (LOGO.naturalWidth / LOGO.naturalHeight) * h;
    g.drawImage(LOGO, 18, 9, w, h);
  }
  g.textBaseline = 'middle';
  g.fillStyle = '#172331';
  g.font = `600 22px ${FONT}`;
  g.textAlign = 'right';
  g.fillText(sentence(d.def.name), W - 24, HEADER / 2 - 11);
  g.fillStyle = mode === 'SELECIONADO' ? '#2c5fc7' : '#17803c';
  g.font = `600 16px ${FONT}`;
  g.fillText(`● ${mode === 'SELECIONADO' ? 'Selecionado' : 'Ao vivo'}`, W - 24, HEADER / 2 + 15);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';

  const rows = info.rows ?? [];
  let y = HEADER + 56;
  g.fillStyle = info.statusColor ?? '#4c9dff';
  g.fillRect(24, HEADER + 14, 120, 5);
  g.fillStyle = '#ffffff';
  g.font = `600 38px ${FONT}`;
  g.fillText(fit(g, info.title, W - 48), 24, y);
  y += 22;
  if (info.status) {
    y += 30;
    g.fillStyle = '#a9c4b3';
    g.font = `500 20px ${FONT}`;
    g.fillText('Estado', 24, y - 2);
    g.beginPath();
    g.fillStyle = info.statusColor ?? '#33d17a';
    g.arc(146, y - 9, 9, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = `600 28px ${FONT}`;
    g.fillText(fit(g, info.status, W - 190), 166, y);
    y += 16;
  }
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(24, y);
  g.lineTo(W - 24, y);
  g.stroke();
  for (const [k, v] of rows) {
    if (y + 40 > CH - 20) break;
    y += 40;
    g.fillStyle = '#a9c4b3';
    g.font = `500 20px ${FONT}`;
    g.fillText(fit(g, sentence(k), 260), 24, y);
    g.fillStyle = '#eef3f8';
    g.font = `500 26px ${FONT}`;
    g.textAlign = 'right';
    g.fillText(fit(g, String(v), W - 300), W - 24, y);
    g.textAlign = 'left';
  }
  if (info.grid && y + 120 < CH) {
    y += 22;
    info.grid.forEach((cell, i) => {
      const x = 24 + (i % 4) * 149, yy = y + Math.floor(i / 4) * 46;
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect(x, yy, 139, 40);
      g.fillStyle = PositionStateColor[cell.state];
      g.fillRect(x, yy, 7, 40);
      g.fillStyle = '#eef3f8';
      g.font = `600 22px ${FONT}`;
      g.fillText(cell.id, x + 18, yy + 28);
    });
    y += 92;
  }
  if (info.footer && y + 40 < CH - 10) {
    y += 40;
    g.fillStyle = '#9fc3ff';
    g.font = `italic 22px ${FONT}`;
    g.fillText(fit(g, info.footer, W - 48), 24, y);
  }
  d.texture.needsUpdate = true;
}

function fit(g, text, maxW) {
  if (g.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 3 && g.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}
