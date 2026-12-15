import * as THREE from 'three';
import { ctx } from '../systems/AppContext.js';

const CW = 512, CH = 300;            // canvas do balão (px)
const SW = 3.0, SH = (SW * CH) / CW; // tamanho no mundo (m)
const Y = 5.4;                       // altura do balão (acima do robô e das mesas de camada)
const WINDOW = 60;                   // janela da média de caixas por minuto (s de simulação)
const FONT = "'Archivo', 'Segoe UI', Arial, sans-serif";

/**
 * BALÕES 2D das células: um balão sempre virado para quem olha (sprite — PC, celular e VR) acima de
 * cada célula, com as CAIXAS POR MINUTO paletizadas (média dos últimos 60 s) e os PALETES prontos.
 * Começam DESLIGADOS; a tecla Q liga / desliga (e também o menu no celular e o painel do pulso no VR).
 */
export class CellBalloons {
  constructor({ scene, cells, simTime }) {
    this.cells = cells;
    this.simTime = simTime;
    this.visible = false;
    this.root = new THREE.Group();
    this.root.name = 'CellBalloons';
    this.root.visible = this.visible;
    scene.add(this.root);
    this.items = cells.map((cell) => {
      const canvas = document.createElement('canvas');
      canvas.width = CW;
      canvas.height = CH;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
      sprite.scale.set(SW, SH, 1);
      sprite.center.set(0.5, 0);   // a ponta do balão aponta para a célula
      const c = cell.def.carousel.center;
      sprite.position.set(c.x, Y, c.z);
      sprite.renderOrder = 10;
      sprite.raycast = () => {};
      this.root.add(sprite);
      return { cell, canvas, g: canvas.getContext('2d'), tex, times: [], last: new Map(), sig: null };
    });
    // caixas paletizadas: cada camada colocada soma as caixas novas do palete
    ctx.bus.on('layer:placed', ({ cell, pallet, count }) => {
      const it = this.items.find((i) => i.cell.id === cell);
      if (!it) return;
      const n = count - (it.last.get(pallet) ?? 0);
      it.last.set(pallet, count);
      const t = this.simTime();
      for (let k = 0; k < n; k++) it.times.push(t);
    });
    this.timer = 0;
  }

  setVisible(v) {
    this.visible = !!v;
    this.root.visible = this.visible;
    ctx.bus.emit('balloons:changed', this.visible);
  }

  toggle() {
    this.setVisible(!this.visible);
  }

  /** Caixas por minuto da célula (média da janela; no começo, extrapolada do tempo já decorrido). */
  rate(it) {
    const t = this.simTime();
    while (it.times.length && it.times[0] < t - WINDOW) it.times.shift();
    const span = Math.min(WINDOW, Math.max(t, 1));
    return span < 15 ? null : (it.times.length * 60) / span;
  }

  update(dt) {
    if (!this.visible) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.5;
    for (const it of this.items) {
      const r = this.rate(it), pallets = it.cell.controller.palletsProduced ?? 0;
      const halted = !!it.cell.estopLatched;
      const sig = [r === null ? '-' : r.toFixed(1), pallets, halted].join('|');
      if (sig === it.sig) continue;
      it.sig = sig;
      this.draw(it, r, pallets, halted);
    }
  }

  draw(it, rate, pallets, halted) {
    const g = it.g, w = CW, h = CH - 40, r = 26;
    g.clearRect(0, 0, CW, CH);
    // balão: cartão branco arredondado com ponta para baixo
    g.fillStyle = 'rgba(255,255,255,0.96)';
    g.strokeStyle = halted ? '#e5484d' : '#178a3f';
    g.lineWidth = 8;
    g.beginPath();
    g.moveTo(r + 4, 4);
    g.arcTo(w - 4, 4, w - 4, h, r);
    g.arcTo(w - 4, h, 4, h, r);
    g.lineTo(w / 2 + 30, h);
    g.lineTo(w / 2, CH - 4);
    g.lineTo(w / 2 - 30, h);
    g.arcTo(4, h, 4, 4, r);
    g.arcTo(4, 4, w - 4, 4, r);
    g.closePath();
    g.fill();
    g.stroke();
    // título
    g.textBaseline = 'middle';
    g.font = `700 34px ${FONT}`;
    g.fillStyle = '#10261a';
    g.fillText(it.cell.name.charAt(0) + it.cell.name.slice(1).toLowerCase(), 30, 46);
    if (halted) {
      g.textAlign = 'right';
      g.font = `700 24px ${FONT}`;
      g.fillStyle = '#e5484d';
      g.fillText('EMERGÊNCIA', w - 30, 46);
      g.textAlign = 'left';
    }
    g.fillStyle = '#dfe6e1';
    g.fillRect(30, 78, w - 60, 3);
    // dois números grandes: caixas/min e paletes
    const col = (x, value, label) => {
      g.fillStyle = '#10261a';
      g.font = `700 76px ${FONT}`;
      g.fillText(value, x, 150);
      g.fillStyle = '#5b6b62';
      g.font = `500 26px ${FONT}`;
      g.fillText(label, x, 214);
    };
    col(30, rate === null ? '—' : rate.toFixed(1).replace('.', ','), 'caixas / min');
    col(290, String(pallets), pallets === 1 ? 'palete' : 'paletes');
    g.fillStyle = '#dfe6e1';
    g.fillRect(262, 104, 3, 120);
    it.tex.needsUpdate = true;
  }
}
