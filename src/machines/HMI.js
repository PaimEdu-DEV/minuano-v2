import * as THREE from 'three';
import { ctx } from '../systems/AppContext.js';
import { StateLabels } from '../systems/StateManager.js';
import { PositionStateColor } from '../carousel/CarouselPosition.js';
import { labelAtlas } from '../materials/LabelAtlas.js';

const _p = new THREE.Vector3();
const _c = new THREE.Vector3();
const STATE_COLOR = { RUNNING: '#1fb35a', STOPPED: '#e0a020', WARNING: '#e0a020', FAULT: '#e5484d', MANUAL: '#3b82f6', EMERGENCY_STOP: '#e5484d', CELL_ESTOP: '#e5484d' };
const FONT = "'Segoe UI', 'Archivo', Arial, sans-serif";
const CW = 960;   // largura do canvas (px); a altura segue a proporção da tela

function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/**
 * Tela de IHM (canvas → textura) com dados vivos da célula — interface plana e escura, de painel
 * touchscreen atual: cabeçalho, faixa de estado, indicadores em cartões, posições do carrossel,
 * alarme e (opcional) TECLAS DE TOQUE na base (`keys`: { label, color, isLit, blink }).
 * Atualizada a ~2 Hz e só quando o conteúdo muda.
 */
export class HMI {
  constructor({ cell, width = 0.3, height = 0.2, parent, position, rotationX = 0, mode = 'cell', keys = null }) {
    this.cell = cell;
    this.mode = mode;
    this.keys = keys;
    this.canvas = document.createElement('canvas');
    this.canvas.width = CW;
    this.canvas.height = Math.round((CW * height) / width);
    this.g = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
    this.mesh.position.copy(position);
    this.mesh.rotation.x = rotationX;
    this.mesh.userData.dynamic = true;
    this.mesh.userData.noBake = true; // tela viva (canvas) — desenhada à parte
    parent.add(this.mesh);
    this.timer = 0;
    this.time = 0;
    this.draw();
  }

  /** Retângulo (px do canvas) da tecla i da barra de toque. */
  keyRect(i) {
    const n = this.keys.length, H = this.canvas.height, m = 22, gap = 14, w = (CW - 2 * m - gap * (n - 1)) / n;
    return { x: m + i * (w + gap), y: H - 96, w, h: 74 };
  }

  /** Força o redesenho já (ex.: tecla tocada). */
  poke() {
    this.timer = 0;
    this.lastSig = null;
  }

  /**
   * Atualização econômica: no máximo 2 Hz, apenas com o usuário a menos de 9 m e somente
   * quando o conteúdo mudou (evita reenviar a textura à GPU sem necessidade — importante no VR).
   */
  update(dt) {
    this.time += dt;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.5;
    if (ctx.camera) {
      this.mesh.getWorldPosition(_p);
      ctx.camera.getWorldPosition(_c);
      if (_p.distanceToSquared(_c) > 81) return;
    }
    const sig = this.signature();
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.draw();
  }

  stateKey() {
    return this.cell.estopLatched ? 'CELL_ESTOP' : ctx.state.state;
  }

  signature() {
    const c = this.cell;
    const parts = [this.stateKey(), ctx.state.alarms.join('|'), new Date().getMinutes()];
    if (this.mode === 'panel') parts.push(c.robot.state, c.carousel.state, c.conveyor.running);
    else parts.push(c.robot.cycles, c.robot.layers, c.controller.palletsProduced, ...c.carousel.palletPositions.map((p) => p.state + (p.pallet ? p.pallet.loadCount : '-')));
    if (this.keys) {
      const blink = Math.floor(this.time * 2) % 2;
      parts.push(...this.keys.map((k) => (k.pressT > 0 ? 'P' : '') + (k.isLit() && (!k.blink || blink) ? 1 : 0)));
    }
    return parts.join(',');
  }

  draw() {
    const g = this.g, W = CW, H = this.canvas.height;
    const c = this.cell, sk = this.stateKey(), col = STATE_COLOR[sk];
    g.textBaseline = 'middle';
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, W, H);
    // cabeçalho: logotipo, célula, relógio
    g.fillStyle = '#e6edf3';
    g.font = `600 30px ${FONT}`;
    g.fillText(this.mode === 'panel' ? `Quadro ${c.def.electricalPanel.id}` : c.name.charAt(0) + c.name.slice(1).toLowerCase(), 28, 40);
    g.fillStyle = '#7d8590';
    g.font = `400 22px ${FONT}`;
    g.textAlign = 'right';
    g.fillText(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), W - 28, 40);
    const logo = labelAtlas.images?.get('logoFull');
    if (logo) {
      // logotipo oficial (recorte sem a margem transparente da imagem)
      const sx = logo.width * 0.085, sy = logo.height * 0.18, sw = logo.width * 0.71, sh = logo.height * 0.74, lh = 46;
      g.drawImage(logo, sx, sy, sw, sh, W - 112 - (lh * sw) / sh, 40 - lh / 2, (lh * sw) / sh, lh);
    } else {
      g.fillStyle = '#2fcf5c';
      g.font = `700 22px ${FONT}`;
      g.fillText('teknike', W - 110, 40);
    }
    g.textAlign = 'left';
    // faixa de estado (pílula)
    rr(g, 22, 76, W - 44, 58, 14);
    g.fillStyle = '#161b22';
    g.fill();
    g.fillStyle = col;
    g.beginPath();
    g.arc(52, 105, 10, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#e6edf3';
    g.font = `600 28px ${FONT}`;
    g.fillText(sk === 'CELL_ESTOP' ? 'Emergência da célula' : cap(StateLabels[sk]), 76, 105);
    g.fillStyle = '#7d8590';
    g.font = `400 20px ${FONT}`;
    g.textAlign = 'right';
    g.fillText(sk === 'CELL_ESTOP' ? 'só esta célula parou · RESET para rearmar' : this.mode === 'panel' ? 'alimentação 380 V · 60 Hz' : 'linha em operação contínua', W - 44, 105);
    g.textAlign = 'left';

    let y = 152;
    if (this.mode === 'panel') {
      const rows = [['CLP', 'RUN (simulado)'], ['Robô', c.robot.state], ['Carrossel', c.carousel.state], ['Transportadores', c.conveyor.running ? 'em movimento' : 'parados']];
      rows.forEach(([k, v], i) => {
        rr(g, 22, y + i * 62, W - 44, 52, 12);
        g.fillStyle = '#161b22';
        g.fill();
        g.fillStyle = '#7d8590';
        g.font = `400 22px ${FONT}`;
        g.fillText(k, 44, y + i * 62 + 26);
        g.fillStyle = '#e6edf3';
        g.font = `600 22px ${FONT}`;
        g.fillText(String(v), 360, y + i * 62 + 26);
      });
      y += rows.length * 62;
    } else {
      // indicadores em cartões
      const kpis = [['Camadas', c.robot.layers ?? c.robot.cycles], ['Paletes prontos', c.controller.palletsProduced], ['Carrossel', `${c.carousel.occupiedCount}/8`]];
      const kw = (W - 44 - 2 * 14) / 3;
      kpis.forEach(([k, v], i) => {
        const x = 22 + i * (kw + 14);
        rr(g, x, y, kw, 92, 14);
        g.fillStyle = '#161b22';
        g.fill();
        g.fillStyle = '#7d8590';
        g.font = `400 20px ${FONT}`;
        g.fillText(k, x + 20, y + 28);
        g.fillStyle = '#e6edf3';
        g.font = `600 38px ${FONT}`;
        g.fillText(String(v), x + 20, y + 64);
      });
      y += 108;
      // posições do carrossel (blocos com faixa de estado)
      const ps = c.carousel.palletPositions, tw = (W - 44 - 3 * 10) / 4;
      ps.forEach((p, i) => {
        const x = 22 + (i % 4) * (tw + 10), yy = y + Math.floor(i / 4) * 64;
        rr(g, x, yy, tw, 54, 10);
        g.fillStyle = '#161b22';
        g.fill();
        g.fillStyle = PositionStateColor[p.state];
        rr(g, x, yy, 6, 54, 3);
        g.fill();
        g.fillStyle = '#e6edf3';
        g.font = `600 19px ${FONT}`;
        g.fillText(p.id, x + 18, yy + 18);
        g.fillStyle = '#7d8590';
        g.font = `400 17px ${FONT}`;
        g.fillText(p.pallet ? `${p.pallet.loadCount}/${p.pallet.capacity || '—'} cx` : 'vazia', x + 18, yy + 39);
      });
      y += 128;
    }
    // alarme
    const alarms = ctx.state.alarms, ay = this.keys ? H - 150 : H - 66;
    rr(g, 22, ay, W - 44, 44, 12);
    g.fillStyle = alarms.length ? '#3d1418' : '#161b22';
    g.fill();
    g.fillStyle = alarms.length ? '#ff9b9e' : '#7d8590';
    g.font = `400 19px ${FONT}`;
    g.fillText(alarms.length ? `${cap(alarms[0])}${alarms.length > 1 ? `  ·  +${alarms.length - 1}` : ''}` : 'Sem alarmes ativos', 40, ay + 22);
    // teclas de toque
    if (this.keys) {
      const blink = Math.floor(this.time * 2) % 2 === 0;
      this.keys.forEach((k, i) => {
        const r = this.keyRect(i), lit = k.isLit() && (!k.blink || blink), pressed = k.pressT > 0;
        rr(g, r.x, r.y, r.w, r.h, 16);
        g.fillStyle = pressed ? k.color : lit ? hexA(k.color, 0.28) : '#161b22';
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = lit || pressed ? k.color : '#30363d';
        g.stroke();
        g.fillStyle = pressed ? '#0d1117' : lit ? '#ffffff' : '#c9d1d9';
        g.font = `600 24px ${FONT}`;
        g.textAlign = 'center';
        g.fillText(k.label, r.x + r.w / 2, r.y + r.h / 2 + 1);
        g.textAlign = 'left';
      });
    }
    this.texture.needsUpdate = true;
  }
}

const cap = (s) => { const t = String(s).toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
