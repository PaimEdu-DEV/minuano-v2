import { ctx } from '../systems/AppContext.js';
import { SystemState } from '../systems/StateManager.js';
import { labelAtlas } from '../materials/LabelAtlas.js';
import { STATES } from './SupervisoryData.js';

export const SV_W = 1920, SV_H = 1080;
const F = "'Segoe UI', 'Archivo', Arial, sans-serif";
const C = { bg: '#edf0f4', card: '#ffffff', line: '#dde3ea', ink: '#1c2a43', muted: '#7b8797', blue: '#1f4fd1', green: '#1f9d55', red: '#d64545' };
const two = (n) => String(n).padStart(2, '0');
const fmtInt = (n) => n.toLocaleString('pt-BR');
const fmtDur = (s) => (s === null ? '—' : s >= 3600 ? `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m` : `${Math.floor(s / 60)}m ${two(Math.floor(s % 60))}s`);
const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();

function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
function card(g, x, y, w, h, fill = C.card) {
  g.save();
  g.shadowColor = 'rgba(28,42,67,0.08)';
  g.shadowBlur = 10;
  g.shadowOffsetY = 2;
  rr(g, x, y, w, h, 12);
  g.fillStyle = fill;
  g.fill();
  g.restore();
  rr(g, x, y, w, h, 12);
  g.strokeStyle = C.line;
  g.lineWidth = 1.5;
  g.stroke();
}
function text(g, s, x, y, { size = 18, weight = 500, color = C.ink, align = 'left', spacing = 0 } = {}) {
  g.font = `${weight} ${size}px ${F}`;
  g.fillStyle = color;
  g.textAlign = align;
  if (spacing && 'letterSpacing' in g) g.letterSpacing = `${spacing}px`;
  g.fillText(s, x, y);
  if (spacing && 'letterSpacing' in g) g.letterSpacing = '0px';
}

/**
 * TELA DO SUPERVISÓRIO (1920×1080) no estilo do software real da Teknike: barra lateral, abas por
 * célula (Geral = consolidado da planta), indicadores, estados dos equipamentos, linha do tempo dos
 * robôs, produtos em produção e histórico de caixas e paletes. Tudo é gerado a partir das células
 * EXISTENTES (ids reais). Um canvas único: textura dos monitores e vista ampliada.
 */
export class SupervisoryScreen {
  constructor(data) {
    this.data = data;
    this.sel = null;          // null = planta inteira; i = célula i
    this.tabs = [];           // áreas clicáveis das abas (px do canvas)
    this.canvas = document.createElement('canvas');
    this.canvas.width = SV_W;
    this.canvas.height = SV_H;
    this.g = this.canvas.getContext('2d');
  }

  /** Próxima aba (Geral → Célula 01 → …) — VR e teclado. */
  cycle(dir = 1) {
    const n = this.data.cells.length + 1, cur = this.sel === null ? 0 : this.sel + 1;
    const k = (cur + dir + n) % n;
    this.sel = k === 0 ? null : k - 1;
  }

  hit(x, y) {
    const t = this.tabs.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    if (t) this.sel = t.sel;
    return !!t;
  }

  draw() {
    const g = this.g, d = this.data, sel = this.sel;
    g.textBaseline = 'alphabetic';
    g.fillStyle = C.bg;
    g.fillRect(0, 0, SV_W, SV_H);
    this.sidebar(g);
    const c = sel === null ? null : d.cells[sel];
    text(g, c ? cap(c.name) : 'Visão geral da planta', 120, 60, { size: 34, weight: 700 });
    text(g, `Vibra Foods — Sete Lagoas · ${d.cells.length} células · demonstração com dados da simulação`, 120, 90, { size: 17, color: C.muted });
    this.pills(g);
    this.tabsRow(g);
    this.kpis(g, d.kpis(sel));
    this.chips(g);
    this.timeline(g);
    this.table(g);
    this.chart(g);
  }

  sidebar(g) {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 86, SV_H);
    g.fillStyle = C.line;
    g.fillRect(86, 0, 1.5, SV_H);
    const icon = labelAtlas.images?.get('logoIcon');
    if (icon) g.drawImage(icon, 19, 22, 48, 48 * (icon.height / icon.width));
    [150, 214, 278, 342].forEach((y, i) => {
      if (i === 0) { rr(g, 18, y - 26, 50, 50, 10); g.fillStyle = '#e4ebff'; g.fill(); }
      g.strokeStyle = i === 0 ? C.blue : '#9aa5b4';
      g.fillStyle = g.strokeStyle;
      g.lineWidth = 2.5;
      const x = 43;
      if (i === 0) { rr(g, x - 13, y - 12, 26, 24, 4); g.stroke(); g.fillRect(x - 13, y - 5, 26, 2); }
      if (i === 1) { for (let k = 0; k < 3; k++) g.fillRect(x - 11 + k * 9, y + 10 - (k + 1) * 7, 5, (k + 1) * 7); g.fillRect(x - 13, y + 11, 26, 2); }
      if (i === 2) { g.beginPath(); g.moveTo(x, y - 13); g.lineTo(x + 12, y - 6); g.lineTo(x + 12, y + 8); g.lineTo(x, y + 14); g.lineTo(x - 12, y + 8); g.lineTo(x - 12, y - 6); g.closePath(); g.stroke(); }
      if (i === 3) { g.beginPath(); g.moveTo(x, y - 13); g.lineTo(x + 13, y + 11); g.lineTo(x - 13, y + 11); g.closePath(); g.stroke(); g.fillRect(x - 1, y - 4, 2.5, 8); g.fillRect(x - 1, y + 6, 2.5, 2.5); }
    });
  }

  /** Estados resumidos (da célula selecionada ou de todas). */
  pills(g) {
    const d = this.data, s = ctx.state.state;
    const cells = this.sel === null ? d.cells : [d.cells[this.sel]];
    const estop = s === SystemState.EMERGENCY_STOP || cells.some((c) => c.estopLatched);
    const door = cells.some((c) => c.fence?.door?.isOpen);
    const run = s === SystemState.RUNNING && !estop;
    const items = [[cells.length > 1 ? 'Robôs operando' : 'Robô operando', run], [cells.length > 1 ? 'Carrosséis operando' : 'Carrossel operando', run], ['Emergência OK', !estop], [cells.length > 1 ? 'Portas fechadas' : 'Porta fechada', !door], ['Cortina livre', true], ['Entrada / saída palete OK', true]];
    g.font = `500 14px ${F}`;
    let x = SV_W - 30;
    for (let i = items.length - 1; i >= 0; i--) {
      const [label, ok] = items[i];
      const w = g.measureText(label).width + 34;
      x -= w;
      rr(g, x, 26, w, 28, 14);
      g.fillStyle = '#ffffff';
      g.fill();
      g.strokeStyle = C.line;
      g.lineWidth = 1.5;
      g.stroke();
      g.beginPath();
      g.arc(x + 14, 40, 5, 0, Math.PI * 2);
      g.fillStyle = ok ? C.green : C.red;
      g.fill();
      text(g, label, x + 24, 45, { size: 14, color: '#4a5668' });
      x -= 10;
    }
  }

  /** Abas: Geral + uma por célula existente (consulta individual). */
  tabsRow(g) {
    const d = this.data, labels = [['Geral', null], ...d.cells.map((c, i) => [cap(c.name), i])];
    g.font = `600 15px ${F}`;
    const ws = labels.map(([l]) => g.measureText(l).width + 34);
    let x = SV_W - 30 - ws.reduce((a, b) => a + b + 8, -8);
    this.tabs = [];
    labels.forEach(([l, sel], k) => {
      const on = sel === this.sel, w = ws[k], y = 66;
      rr(g, x, y, w, 32, 16);
      g.fillStyle = on ? C.blue : '#ffffff';
      g.fill();
      g.strokeStyle = on ? C.blue : '#c9d1dc';
      g.lineWidth = 1.5;
      g.stroke();
      text(g, l, x + w / 2, y + 22, { size: 15, weight: 600, color: on ? '#ffffff' : '#3d4a5e', align: 'center' });
      this.tabs.push({ x, y, w, h: 32, sel });
      x += w + 8;
    });
  }

  kpis(g, k) {
    const y = 116, h = 146, w = 226, gap = 16;
    const items = [
      ['VELOCIDADE ATUAL', k.speed === null ? '—' : fmtInt(k.speed), 'cxs/h', '/ 5 min'],
      ['CAIXAS', fmtInt(k.boxes), '', 'Sessão atual'],
      ['PALLETS', fmtInt(k.pallets), '', 'Sessão atual'],
      ['MTBF', fmtDur(k.mtbf), '', k.mtbf === null ? 'Sem falhas na sessão' : '/ sessão'],
      ['MTTR', fmtDur(k.mttr), '', k.mttr === null ? 'Sem falhas na sessão' : '/ sessão'],
      ['DISPONIBILIDADE', k.availability === null ? '—' : `${Math.round(k.availability)}%`, '', '/ sessão'],
    ];
    items.forEach(([label, value, unit, sub], i) => {
      const x = 120 + i * (w + gap);
      card(g, x, y, w, h);
      text(g, label, x + 22, y + 36, { size: 15, weight: 700, color: C.muted, spacing: 1.2 });
      const size = value.length > 6 ? 42 : 52;
      text(g, value, x + 22, y + 96, { size, weight: 700, color: C.blue });
      if (unit) { g.font = `700 ${size}px ${F}`; const vw = g.measureText(value).width; text(g, unit, x + 30 + vw, y + 96, { size: 20, weight: 600, color: C.blue }); }
      text(g, sub, x + 22, y + 126, { size: 15, color: C.muted });
    });
    // estágio de acúmulo: manual + uma esteira por célula (colunas conforme a quantidade)
    const x = 120 + 6 * (w + gap), cw = SV_W - 30 - x;
    card(g, x, y, cw, h);
    text(g, 'ESTÁGIO DE ACÚMULO', x + 22, y + 32, { size: 15, weight: 700, color: C.muted, spacing: 1.2 });
    const st = this.data.stages(), cols = st.length > 6 ? 3 : 2, rows = Math.ceil(st.length / cols);
    const colW = (cw - 44) / cols, rowH = Math.min(24, 74 / rows), fs = st.length > 6 ? 12 : 14;
    const colors = ['#8b95a3', '#1f9d55', '#2563eb', '#e0a020', '#8b5cf6', '#e0662f', '#0ea5e9', '#d946ef', '#84cc16'];
    st.forEach((s, i) => {
      const cx = x + 22 + Math.floor(i / rows) * colW, cy = y + 56 + (i % rows) * rowH;
      const on = this.sel === null || i === 0 || i - 1 === this.sel;
      g.globalAlpha = on ? 1 : 0.35;
      g.fillStyle = colors[i % colors.length];
      g.fillRect(cx, cy - fs + 2, fs - 2, fs - 2);
      text(g, `${s.id} ${s.name}`, cx + fs + 4, cy, { size: fs, color: '#4a5668' });
      text(g, `${s.n} cx`, cx + colW - 10, cy, { size: fs, weight: 700, align: 'right' });
      g.globalAlpha = 1;
    });
    const tot = st.reduce((a, s) => a + s.n, 0);
    let bx = x + 22;
    if (!tot) { g.fillStyle = C.line; g.fillRect(bx, y + h - 20, cw - 44, 8); }
    st.forEach((s, i) => { const bw = tot ? ((cw - 44) * s.n) / tot : 0; g.fillStyle = colors[i % colors.length]; g.fillRect(bx, y + h - 20, bw, 8); bx += bw; });
  }

  chips(g) {
    const d = this.data, out = [];
    const label = { run: 'OPERANDO', idle: 'AGUARDANDO CAIXAS', stop: 'PARADO', manual: 'MODO MANUAL', door: 'PORTA ABERTA', estop: 'FALHA · EMERGÊNCIA' };
    const detail = this.sel !== null || d.cells.length <= 3;
    const list = this.sel === null ? d.cells.map((c, i) => [c, i]) : [[d.cells[this.sel], this.sel]];
    for (const [c, i] of list) {
      const st = d.cellState(c), bad = st === 'estop' || st === 'door', n = two(i + 1);
      const pal = c.carousel.positionAt('robot')?.pallet;
      out.push({ id: c.def.robot.id, count: pal ? `${pal.loadCount} / ${pal.capacity}` : '0 / 0', status: label[st], bad });
      if (!detail) continue;
      const occ = c.carousel.palletPositions.filter((p) => p.pallet).length;
      out.push({ id: `CAR-${n}`, count: `${occ} / ${c.carousel.palletPositions.length}`, status: c.carousel.isRotating ? 'GIRANDO' : 'INDEXADO', bad: st === 'estop' });
      const t = c.pickTable, j = t.job ?? t.res?.job;
      out.push({ id: `MESA-${n}`, count: `${t.slots.length} / ${j?.capacity ?? 0}`, status: t.ready ? 'CAMADA PRONTA' : j ? 'FORMANDO CAMADA' : 'AGUARDANDO', bad: false });
      if (this.sel !== null) {
        out.push({ id: c.def.palletInfeed.id, count: `${c.magazine?.count ?? '—'}`, status: 'ENTRADA PALETE OK', bad: false });
        out.push({ id: c.def.palletOutfeed.id, count: `${c.controller.palletsProduced ?? 0}`, status: c.outfeed?.moving ? 'TRANSFERINDO' : 'SAÍDA PALETE OK', bad: false });
        out.push({ id: `PORTA-${n}`, count: '', status: c.fence?.door?.isOpen ? 'ABERTA' : 'FECHADA', bad: !!c.fence?.door?.isOpen });
      }
    }
    out.push({ id: 'EXPEDIÇÃO', count: `${d.all.boxes}`, status: 'CAIXA OK', bad: false });
    out.push({ id: 'MANUAL', count: `${d.sorter?.rejected ?? 0}`, status: 'PALETIZAÇÃO MANUAL', bad: false });
    const n = Math.min(out.length, 11), gap = 12, w = (SV_W - 150 - gap * (n - 1)) / n, y = 278;
    out.slice(0, n).forEach((c, i) => {
      const x = 120 + i * (w + gap);
      card(g, x, y, w, 60, c.bad ? '#e35d5d' : C.card);
      const col = c.bad ? '#ffffff' : C.ink;
      text(g, c.id, x + 14, y + 26, { size: 16, weight: 700, color: col });
      if (c.count) text(g, c.count, x + w - 14, y + 26, { size: 15, weight: 600, color: col, align: 'right' });
      text(g, c.status, x + 14, y + 48, { size: 12, weight: 600, color: c.bad ? '#ffe5e5' : C.muted, spacing: 0.6 });
    });
  }

  timeline(g) {
    const d = this.data, x = 120, y = 356, w = SV_W - 150, rows = d.cells.length;
    const rowH = Math.max(12, Math.min(30, 170 / rows - 6)), h = 92 + rows * (rowH + 6);
    card(g, x, y, w, h);
    text(g, 'ROBÔS', x + 22, y + 34, { size: 16, weight: 700, spacing: 1.2 });
    text(g, 'Linha do tempo · últimos 30 min de simulação', x + 92, y + 34, { size: 15, color: C.muted });
    let lx = x + w - 22;
    g.font = `500 14px ${F}`;
    for (const k of Object.keys(STATES).reverse()) {
      const s = STATES[k], tw = g.measureText(s.label).width;
      lx -= tw;
      text(g, s.label, lx, y + 34, { size: 14, color: '#4a5668' });
      g.fillStyle = s.color;
      g.fillRect(lx - 18, y + 22, 12, 12);
      lx -= 40;
    }
    const bx = x + 130, bw = w - 160, KEEP = 900, sw = bw / KEEP, now = d.simTime();
    for (const e of d.events) {
      if (this.sel !== null && e.cell >= 0 && e.cell !== this.sel) continue;
      const ex = bx + bw - ((now - e.t) / 2) * sw;
      if (ex < bx) continue;
      g.fillStyle = e.color;
      g.fillRect(ex - 1.5, y + 50, 3, 14);
    }
    d.timeline.forEach((tl, i) => {
      const ry = y + 72 + i * (rowH + 6);
      g.globalAlpha = this.sel === null || this.sel === i ? 1 : 0.3;
      text(g, cap(d.cells[i].name), x + 22, ry + rowH * 0.75, { size: Math.min(15, rowH), weight: 600 });
      g.fillStyle = '#eef1f5';
      g.fillRect(bx, ry, bw, rowH);
      const x0 = bx + bw - tl.length * sw;
      let k = 0;
      while (k < tl.length) {
        let j = k;
        while (j < tl.length && tl[j] === tl[k]) j++;
        g.fillStyle = STATES[tl[k]].color;
        g.fillRect(x0 + k * sw, ry, (j - k) * sw + 0.5, rowH);
        k = j;
      }
      g.globalAlpha = 1;
    });
    const ay = y + h - 14;
    for (let m = 30; m >= 0; m -= 5) {
      const ax = bx + bw - ((m * 60) / 2) * sw;
      text(g, m ? `−${m} min` : 'agora', ax, ay, { size: 13, color: C.muted, align: m === 30 ? 'left' : m ? 'center' : 'right' });
    }
    this.bottomY = y + h + 18;
  }

  table(g) {
    const d = this.data, x = 120, y = this.bottomY, w = 860, h = SV_H - 24 - y;
    card(g, x, y, w, h);
    const rows = d.rows(this.sel);
    text(g, 'PRODUTOS EM PRODUÇÃO (SESSÃO)', x + 22, y + 36, { size: 16, weight: 700, spacing: 1.2 });
    text(g, `${rows.length} produto${rows.length === 1 ? '' : 's'} · ${rows.reduce((a, r) => a + r.pallets, 0)} pallets fechados · códigos fictícios`, x + 360, y + 36, { size: 14, color: C.muted });
    const cols = [['OP', 22], ['FA', 150], ['PRODUTO', 262], ['LINKUP', 492], ['LOTE', 590], ['CAIXAS', 730], ['PALLETS', 800]];
    const hy = y + 74;
    g.fillStyle = '#f4f6f9';
    g.fillRect(x + 12, hy - 24, w - 24, 34);
    cols.forEach(([c, cx]) => text(g, c, x + cx, hy, { size: 14, weight: 700, color: C.muted, align: cx >= 730 ? 'center' : 'left', spacing: 0.8 }));
    const rowH = 36, max = Math.floor((h - 96) / rowH);
    rows.slice(0, max).forEach((r, i) => {
      const ry = hy + 38 + i * rowH;
      g.fillStyle = C.line;
      g.fillRect(x + 12, ry + 12, w - 24, 1);
      const v = [r.op, r.fa, r.name, r.cells.join(', '), r.lot, fmtInt(r.boxes), String(r.pallets)];
      cols.forEach(([, cx], k) => text(g, v[k], x + cx, ry, { size: 15, weight: k === 2 ? 600 : 400, color: k >= 5 ? C.ink : '#3d4a5e', align: cx >= 730 ? 'center' : 'left' }));
    });
    if (!rows.length) text(g, 'Aguardando a primeira camada paletizada…', x + 22, hy + 50, { size: 16, color: C.muted });
  }

  chart(g) {
    const d = this.data, x = 1000, y = this.bottomY, w = SV_W - 30 - x, h = SV_H - 24 - y;
    card(g, x, y, w, h);
    text(g, 'LINHA DO TEMPO', x + 22, y + 36, { size: 16, weight: 700, spacing: 1.2 });
    text(g, 'Caixas paletizadas e pallets concluídos por período de 2 min', x + 190, y + 36, { size: 14, color: C.muted });
    [['Caixas', '#2563eb'], ['Pallets', '#16a34a']].forEach(([l, c], i) => {
      const lx = x + w - 190 + i * 96;
      g.fillStyle = c;
      g.fillRect(lx, y + 25, 12, 12);
      text(g, l, lx + 18, y + 36, { size: 14, color: '#4a5668' });
    });
    const all = d.bins(this.sel), N = 15, bins = all.slice(-N), first = all.length - bins.length;
    const px = x + 70, pw = w - 130, py = y + 66, ph = h - 112;
    const maxB = Math.max(10, ...bins.map((b) => b.boxes)), maxP = Math.max(2, ...bins.map((b) => b.pallets));
    const niceB = Math.ceil(maxB / 20) * 20, niceP = Math.ceil(maxP / 4) * 4;
    for (let k = 0; k <= 4; k++) {
      const gy = py + ph - (ph * k) / 4;
      g.strokeStyle = '#e6eaf0';
      g.lineWidth = 1;
      g.setLineDash(k ? [5, 5] : []);
      g.beginPath(); g.moveTo(px, gy); g.lineTo(px + pw, gy); g.stroke();
      g.setLineDash([]);
      text(g, String((niceB * k) / 4), px - 12, gy + 5, { size: 13, color: C.muted, align: 'right' });
      text(g, String((niceP * k) / 4), px + pw + 12, gy + 5, { size: 13, color: C.muted });
    }
    const slot = pw / N, bw = Math.min(22, slot * 0.32);
    for (let i = 0; i < N; i++) {
      const b = bins[i], cx = px + slot * (i + 0.5);
      if (b) {
        const hb = (ph * b.boxes) / niceB, hp = (ph * b.pallets) / niceP;
        g.fillStyle = '#2563eb'; g.fillRect(cx - bw - 1, py + ph - hb, bw, hb);
        g.fillStyle = '#16a34a'; g.fillRect(cx + 1, py + ph - hp, bw, hp);
      }
      text(g, `${(first + i) * 2}′`, cx, py + ph + 24, { size: 13, color: C.muted, align: 'center' });
    }
  }
}
