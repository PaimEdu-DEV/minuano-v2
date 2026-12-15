import * as THREE from 'three';
import { ctx } from '../systems/AppContext.js';
import { StateLabels } from '../systems/StateManager.js';
import { Interactable } from '../interaction/Interactable.js';
import { simSync } from '../systems/SimSync.js';
import { PLANT, FLOORS, EXITS, plantCells, plantFloorSetting, plantFloorCount, floorsFor, saveFloorSetting, plantExitSetting, plantExitCount, exitsFor, saveExitSetting, applyPlantCells, LAYOUT_TOOLS } from '../config/plant.js';
import { TOOLS } from '../palletizer/Tools.js';
import { layout } from '../config/layout.js';

const W = 512, H = 580, PW = 0.16, PH = (PW * H) / W;   // canvas (px) e placa (m)
// botões (px no canvas) por página: planta (− / + / aplicar / abrir garras) e garras (célula ◀ ▶, garras, fechar, aplicar)
const BTN = { tools: [18, 350, 476, 64], balloons: [18, 466, 229, 52], places: [265, 466, 229, 52] };
// página "Ir para": pontos de teleporte (2 colunas × 5) e fechar
const PLACES = () => layout.teleportPoints.slice(0, 10);
const PBTN = { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, [18 + (i % 2) * 246, 136 + Math.floor(i / 2) * 58, 230, 50]])), pclose: [18, 430, 476, 50] };
const TBTN = {
  prev: [18, 140, 70, 60], next: [424, 140, 70, 60],
  ...Object.fromEntries(TOOLS.map((t, k) => [`t${k}`, [18, 222 + k * 76, 476, 64]])),
  close: [18, 400, 200, 60], tapply: [294, 400, 200, 60],
};
// página de configuração (andares do buffer OU saídas de paletes): automático / personalizado, − / +, fechar, aplicar
const FBTN = { fauto: [18, 140, 230, 60], fcustom: [264, 140, 230, 60], fminus: [18, 226, 90, 70], fplus: [404, 226, 90, 70], fclose: [18, 400, 200, 60], fapply: [294, 400, 200, 60] };
const SHORT = { 'GV-01': 'Vácuo', 'GC-01': 'Cortina' };
const two = (n) => String(n).padStart(2, '0');

const COLORS = { RUNNING: '#2fcf5c', STOPPED: '#f0a91c', WARNING: '#f0a91c', FAULT: '#ff5c50', MANUAL: '#8fb0ff', EMERGENCY_STOP: '#ff5c50' };
const FONT = "'Archivo', 'Segoe UI', Arial, sans-serif";
const sentence = (s) => { const t = String(s).toLocaleLowerCase('pt-BR'); return t.charAt(0).toLocaleUpperCase('pt-BR') + t.slice(1); };

/**
 * Painel de pulso no controle esquerdo (VR): estado do sistema, alarme ativo,
 * ajuda de controles e — com debug ativo — FPS / draw calls / triângulos.
 * Fica no pulso (não no rosto) e pode ser ocultado com o GRIP esquerdo.
 * CONFIGURAÇÃO DA PLANTA: botões − / + / Aplicar (gatilho do controle direito) — aplicar recarrega a
 * página com a nova quantidade de células (é preciso entrar no VR de novo).
 * ANDARES / SAÍDAS: os botões abrem a escolha dos andares do buffer ou das linhas de saída de paletes
 * (automático ou personalizado, − / +).
 * GARRAS: o botão "Garras" abre a página de troca (uma célula ou todas → garra → Aplicar); "Fechar" volta.
 */
export class VRWristPanel {
  constructor(debugPanel, cells = []) {
    this.debug = debugPanel;
    this.cells = cells;
    this.page = 'plant';
    this.sel = -1;           // −1 = todas as células
    this.pick = null;        // garra escolhida (ainda não aplicada)
    this.msg = '';
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.g = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false }));
    this.mesh.position.set(0, 0.045, 0.06);
    this.mesh.rotation.x = -Math.PI / 2.6;
    this.mesh.raycast = () => {};
    this.visible = true;
    this.timer = 0;
    this.plantN = plantCells;
    this.floorSet = plantFloorSetting;   // null = automático
    this.exitSet = plantExitSetting;     // null = automático
    this.cfg = 'floors';                 // página de configuração aberta: 'floors' | 'exits'
    const act = {
      // + / − mostram a prévia (blueprint) na fábrica; Aplicar confirma (a planta é recriada)
      minus: () => { this.plantN = Math.max(PLANT.min, this.plantN - 1); this.previewPlant(); },
      plus: () => { this.plantN = Math.min(PLANT.max, this.plantN + 1); this.previewPlant(); },
      apply: () => this.applyPlant(),
      tools: () => this.setPage('tools'),
      balloons: () => this.balloons?.toggle(),
      places: () => this.setPage('places'),
      pclose: () => this.setPage('plant'),
      ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, () => { const t = PLACES()[i]; if (t) { this.onGoTo?.(t.id); this.setPage('plant'); } }])),
      floors: () => { this.cfg = 'floors'; this.setPage('floors'); },
      exits: () => { this.cfg = 'exits'; this.setPage('floors'); },
      // página de configuração (andares ou saídas)
      fauto: () => this.setCfg(null),
      fcustom: () => this.setCfg(this.cfgVal()),
      fminus: () => { if (this.cfgSet() !== null) this.setCfg(this.cfgVal() - 1); },
      fplus: () => { if (this.cfgSet() !== null) this.setCfg(this.cfgVal() + 1); },
      fclose: () => this.setPage('plant'),
      fapply: () => this.applyPlant(),
      // página das garras
      prev: () => this.select(this.sel <= -1 ? this.cells.length - 1 : this.sel - 1),
      next: () => this.select(this.sel >= this.cells.length - 1 ? -1 : this.sel + 1),
      ...Object.fromEntries(TOOLS.map((t, k) => [`t${k}`, () => { this.pick = t.id; this.msg = ''; }])),
      close: () => this.setPage('plant'),
      tapply: () => this.applyTool(),
    };
    const names = {
      minus: 'Remover célula', plus: 'Adicionar célula', apply: 'Aplicar planta', tools: 'Trocar garra', balloons: 'Balões das células', places: 'Ir para um ponto', pclose: 'Fechar',
      ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, PLACES()[i]?.name ?? '—'])), floors: 'Andares do buffer', exits: 'Saídas de paletes',
      fauto: 'Automático', fcustom: 'Personalizado', fminus: 'Menos um', fplus: 'Mais um', fclose: 'Fechar', fapply: 'Aplicar planta',
      prev: 'Célula anterior', next: 'Próxima célula', close: 'Fechar garras', tapply: 'Aplicar garra',
      ...Object.fromEntries(TOOLS.map((t, k) => [`t${k}`, t.name])),
    };
    const make = (page, [k, [x, y, w, h]]) => Object.assign(new Interactable({
      id: `vr-${page}-${k}`, name: names[k], kind: 'button', parent: this.mesh, hint: names[k].toLowerCase(),
      size: [(w / W) * PW, (h / H) * PH, 0.01], offset: [((x + w / 2) / W - 0.5) * PW, (0.5 - (y + h / 2) / H) * PH, 0.004],
      // no PC espelho (seguidor) o óculos é quem decide: a planta chega pelo espelho
      onInteract: () => { if (simSync.follow) return; act[k](); this.timer = 0; },
    }), { page });
    this.buttons = [...Object.entries(BTN).map((e) => make('plant', e)), ...Object.entries(TBTN).map((e) => make('tools', e)), ...Object.entries(PBTN).map((e) => make('places', e))];
    this.syncButtons();   // só valem com o painel no pulso (VR)
  }

  /** Andares do buffer na proposta (automático = 1 a cada 2 células). */
  nf() {
    return floorsFor(this.plantN, this.floorSet);
  }

  /** Linhas de saída de paletes na proposta (automático = 1 a cada 2 células; no máximo 1 por célula). */
  ne() {
    return exitsFor(this.plantN, this.exitSet);
  }

  /** Página de configuração: escolha (null = automático), valor efetivo e limites de andares ou saídas. */
  cfgSet() { return this.cfg === 'exits' ? this.exitSet : this.floorSet; }
  cfgVal() { return this.cfg === 'exits' ? this.ne() : this.nf(); }
  cfgMax() { return this.cfg === 'exits' ? Math.min(EXITS.max, this.plantN) : FLOORS.max; }
  setCfg(v) {
    if (v !== null) v = Math.max(1, Math.min(this.cfgMax(), v));
    if (this.cfg === 'exits') this.exitSet = v; else this.floorSet = v;
    this.previewPlant();
  }

  /** A proposta difere da planta montada (células, andares, saídas ou o modo de cada um)? */
  changed() {
    return this.plantN !== plantCells || this.nf() !== plantFloorCount || this.floorSet !== plantFloorSetting
      || this.ne() !== plantExitCount || this.exitSet !== plantExitSetting;
  }

  /** Recriar a planta é necessário (células, andares ou saídas mudam de quantidade)? */
  recreates() {
    return this.plantN !== plantCells || this.nf() !== plantFloorCount || this.ne() !== plantExitCount;
  }

  previewPlant() {
    this.report = ctx.blueprint?.preview(this.plantN, { floors: this.nf(), exits: this.ne() }) ?? null;
  }

  applyPlant() {
    if (!this.changed() || this.report?.ok === false) return;
    // só o modo mudou (mesma planta): guarda a escolha sem recriar; senão a planta é recriada
    if (!this.recreates()) { saveFloorSetting(this.floorSet); saveExitSetting(this.exitSet); this.timer = 0; return; }
    applyPlantCells(this.plantN, { floors: this.floorSet, exits: this.exitSet });
  }

  /** Só os botões da página aberta respondem (e só com o painel visível no pulso). */
  syncButtons() {
    const on = this.visible && !!this.mesh.parent;
    this.buttons.forEach((b) => { b.enabled = on && b.page === this.page; });
  }

  setPage(p) {
    this.page = p;
    if (p === 'tools') this.select(this.sel);
    this.syncButtons();
  }

  /** Garra atual (ou trocando) da célula i; com i = −1, a comum a todas (null se diferem). */
  toolOf(i) {
    const t = (c) => c.robot.pendingTool ?? c.robot.toolId;
    if (i >= 0) return t(this.cells[i]);
    const set = new Set(this.cells.map(t));
    return set.size === 1 ? [...set][0] : null;
  }

  select(i) {
    this.sel = i;
    this.pick = this.toolOf(i);
    this.msg = '';
  }

  applyTool() {
    const cells = this.sel < 0 ? this.cells : [this.cells[this.sel]];
    const todo = cells.filter((c) => (c.robot.pendingTool ?? c.robot.toolId) !== this.pick);
    if (!this.pick || !todo.length) return;
    const relayout = todo.some((c) => LAYOUT_TOOLS.has(this.pick) || LAYOUT_TOOLS.has(c.robot.toolId));
    this.msg = relayout ? 'Recriando a planta… entre no VR de novo' : 'Troca agendada: entra no fim do ciclo';
    this.draw();
    simSync.setTool(todo.map((c) => c.def.robot.id), this.pick);   // mesmo caminho do PC (replicado no espelho)
  }

  attachTo(grip) {
    if (grip && this.mesh.parent !== grip) grip.add(this.mesh);
    if (!grip) this.setPage('plant');
    this.syncButtons();
  }

  toggle() {
    this.visible = !this.visible;
    this.mesh.visible = this.visible;
    this.syncButtons();
  }

  update(dt) {
    if (!this.mesh.parent || !this.visible) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.5;
    const st = this.debug.stats;
    const sig = [ctx.state.state, ctx.state.alarms[0], this.plantN, this.floorSet, plantFloorSetting, this.exitSet, plantExitSetting, this.cfg, this.page, this.sel, this.pick, this.msg, this.cells.map((c) => c.robot.pendingTool ?? c.robot.toolId).join(':'), this.balloons?.visible,
      this.debug.visible && [st.fps, st.calls, st.triangles].join("|")].join(",");
    if (sig === this.lastSig) return; // sem mudança → sem reenvio de textura
    this.lastSig = sig;
    this.draw();
  }

  draw() {
    const g = this.g;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(16,52,32,0.95)';
    g.fillRect(0, 0, W, H);
    const s = ctx.state.state;
    // estado: ponto colorido + texto grande (legível no pulso)
    g.fillStyle = COLORS[s];
    g.beginPath();
    g.arc(30, 40, 12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = `600 36px ${FONT}`;
    g.fillText(sentence(StateLabels[s]), 54, 53);
    g.fillStyle = COLORS[s];
    g.fillRect(0, 78, 512, 3);
    g.font = `500 26px ${FONT}`;
    const a = ctx.state.alarms;
    g.fillStyle = a.length ? '#ffb4ae' : '#a9c4b3';
    g.fillText(a.length ? sentence(a[0]).slice(0, 34) : 'Sem alarmes', 18, 122);
    if (this.page === 'tools') return this.drawTools();
    if (this.page === 'floors') return this.drawFloors();
    if (this.page === 'places') return this.drawPlaces();
    g.fillStyle = '#d4e5da';
    g.font = `500 22px ${FONT}`;
    g.fillText('Analógico esquerdo ↑: teleporte (até 25 m)', 18, 168);
    g.fillText('Analógico direito: girar · B: binóculo', 18, 198);
    g.fillText('Gatilho: interagir · Grip: pegar caixa', 18, 228);
    // configuração da planta
    g.fillStyle = '#ffffff';
    g.font = `600 22px ${FONT}`;
    g.fillText(globalThis.TEKNIKE_PLANT?.title ?? 'Vibra Foods — Sete Lagoas', 18, 278);
    g.fillText('2 carrosséis · 16 posições de paletes', 18, 312);
    this.btn(BTN.tools, 'Garras ›', this.cells.length > 0, false, false, 22);
    this.btn(BTN.balloons, `Balões ${this.balloons?.visible ? 'ligados' : 'desligados'}`, !!this.balloons, false, !!this.balloons?.visible, 22);
    this.btn(BTN.places, 'Ir para ›', true, true, false, 22);
    if (this.debug.visible) {
      const st = this.debug.stats;
      g.fillStyle = '#eef3f8';
      g.font = `600 22px ${FONT}`;
      g.fillText(`${st.fps} fps · ${st.calls} draws · ${(st.triangles / 1000).toFixed(0)} mil triângulos`, 18, 546);
      g.fillText(`${st.objects} objetos · ${st.textures} texturas`, 18, 572);
    }
    this.texture.needsUpdate = true;
  }

  btn([x, y, w, h], label, on, primary = false, selected = false, size = 26) {
    const g = this.g;
    g.fillStyle = !on ? '#3a4d42' : primary ? '#2fcf5c' : selected ? '#ffffff' : '#e8efe9';
    g.fillRect(x, y, w, h);
    if (selected) { g.strokeStyle = '#2fcf5c'; g.lineWidth = 6; g.strokeRect(x + 3, y + 3, w - 6, h - 6); }
    g.fillStyle = !on ? '#7f9487' : primary ? '#0d2a19' : '#10341f';
    g.font = `700 ${label.length > 1 ? size : 40}px ${FONT}`;
    g.textAlign = 'center';
    g.fillText(label, x + w / 2, y + h / 2 + (label.length > 1 ? size * 0.35 : 13));
    g.textAlign = 'left';
  }

  /** Página de configuração: andares do buffer ou linhas de saída de paletes (automático ou personalizado). */
  drawFloors() {
    const g = this.g, ex = this.cfg === 'exits', auto = this.cfgSet() === null, v = this.cfgVal(), max = this.cfgMax();
    const unit = (k) => (ex ? `${k} linha${k > 1 ? 's' : ''} de saída` : `${k} andar${k > 1 ? 'es' : ''}`);
    this.btn(FBTN.fauto, 'Automático', true, false, auto);
    this.btn(FBTN.fcustom, 'Personalizado', true, false, !auto);
    this.btn(FBTN.fminus, '−', !auto && v > 1);
    this.btn(FBTN.fplus, '+', !auto && v < max);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.font = `600 ${ex ? 32 : 40}px ${FONT}`;
    g.fillText(unit(v), W / 2, 272);
    g.font = `500 20px ${FONT}`;
    g.fillStyle = '#a9c4b3';
    const note = ex ? (auto ? '1 linha (com envolvedora) a cada 2 células' : `Fixo · até ${max} (1 por célula) · galpão +3,2 m/linha`)
      : (auto ? '1 andar a cada 2 células' : `Fixo · de ${FLOORS.min} a ${FLOORS.max} andares`);
    g.fillText(note, W / 2, 330);
    g.textAlign = 'left';
    const changed = this.changed();
    this.btn(FBTN.fclose, 'Fechar', true);
    this.btn(FBTN.fapply, 'Aplicar', changed && this.report?.ok !== false, true);
    g.font = `500 20px ${FONT}`;
    g.fillStyle = '#d4e5da';
    g.fillText(changed && this.recreates() ? 'Aplicar recria a planta (entre no VR de novo)' : `Atual: ${unit(ex ? plantExitCount : plantFloorCount)}`, 18, 556);
    this.texture.needsUpdate = true;
  }

  /** Página "Ir para": um toque leva direto a qualquer ponto da fábrica (sem dar a volta). */
  drawPlaces() {
    const g = this.g, pts = PLACES();
    pts.forEach((t, i) => this.btn(PBTN[`p${i}`], sentence(t.name).slice(0, 22), true, false, false, 19));
    this.btn(PBTN.pclose, 'Fechar', true);
    g.font = `500 20px ${FONT}`;
    g.fillStyle = '#d4e5da';
    g.fillText('B: segure para o binóculo', 18, 556);
    this.texture.needsUpdate = true;
  }

  /** Página das garras: célula (ou todas) → garra → Aplicar; Fechar volta à página principal. */
  drawTools() {
    const g = this.g, i = this.sel, cur = this.toolOf(i);
    const [px, py, , ph] = TBTN.prev;
    this.btn(TBTN.prev, '‹', true);
    this.btn(TBTN.next, '›', true);
    g.fillStyle = '#ffffff';
    g.font = `600 28px ${FONT}`;
    g.textAlign = 'center';
    g.fillText(i < 0 ? 'Todas as células' : `Célula ${two(i + 1)} · Robô R${two(i + 1)}`, W / 2, py + ph / 2 + 2);
    g.font = `500 19px ${FONT}`;
    g.fillStyle = '#a9c4b3';
    g.fillText(`Garra atual: ${cur ? SHORT[cur] ?? cur : 'mistas'}`, W / 2, py + ph / 2 + 26);
    g.textAlign = 'left';
    TOOLS.forEach((t, k) => this.btn(TBTN[`t${k}`], t.name, true, false, this.pick === t.id));
    this.btn(TBTN.close, 'Fechar', true);
    const changed = !!this.pick && (i < 0 ? this.cells.some((c) => (c.robot.pendingTool ?? c.robot.toolId) !== this.pick) : cur !== this.pick);
    this.btn(TBTN.tapply, 'Aplicar', changed, true);
    g.font = `500 20px ${FONT}`;
    g.fillStyle = this.msg ? '#a9e4bd' : '#d4e5da';
    const relayout = changed && LAYOUT_TOOLS.has(this.pick) !== LAYOUT_TOOLS.has(cur ?? '');
    g.fillText(this.msg || (relayout || (changed && !cur) ? 'Cortina muda a mesa: a planta é recriada' : 'Gatilho direito: escolher · Aplicar: trocar'), 18, 556);
    g.textAlign = 'left';
    this.texture.needsUpdate = true;
  }
}
