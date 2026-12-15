import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { cellLayout as L, PLANT_GEOM as G } from '../config/cellLayout.js';
import { PLANT, FLOORS, EXITS, plantCells, plantFloorSetting, floorsFor, saveFloorSetting, plantExitSetting, exitsFor, saveExitSetting, applyPlantCells, saveTools, LAYOUT_TOOLS } from '../config/plant.js';
import { TOOLS, toolById, createTool } from '../palletizer/Tools.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const two = (n) => String(n).padStart(2, '0');
const m = (v) => `${v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} m`;
const TOOL_SHORT = { 'GV-01': 'Vácuo', 'GC-01': 'Cortina', none: 'Sem garra' };
const short = (id) => TOOL_SHORT[id] ?? toolById(id)?.name ?? id;
const APPLIED_KEY = 'tk.plantApplied';

/**
 * PERSONALIZAÇÃO DA PLANTA — ambiente de engenharia sobre a MESMA cena 3D:
 *   câmera orbital (perspectiva/superior, enquadrar, zoom) · blueprint vivo da proposta (PlantBlueprint)
 *   · seleção de células clicando na planta · garra por célula ou em todas (com prévia 3D da ferramenta)
 *   · validação clicável · diferenças atual × proposta · desfazer / cancelar / aplicar.
 * Nada muda na planta até "Aplicar": células e garras de cortina recriam a planta (recarga com a
 * configuração nova); trocas simples de garra (vácuo ↔ sem garra) entram na hora.
 */
export class PlantStudio {
  constructor({ scene, camera, renderer, rig, desktop, ui, cells, blueprint, setTools }) {
    Object.assign(this, { scene, camera, renderer, rig, desktop, ui, cells, blueprint, setTools });
    this.active = false;
    this.buildDom();
    this.buildSelection();
    this.applyToAll = false;
  }

  // ───────────────────────────── estado: atual × proposta ─────────────────────────────

  currentState() {
    const tools = {};
    this.cells.forEach((c) => { tools[c.id] = c.robot.pendingTool ?? c.robot.toolId; });
    return { n: plantCells, tools, floors: plantFloorSetting, exits: plantExitSetting };
  }

  /** Linhas de saída de paletes na proposta (automático = 1 a cada 2 células; no máximo 1 por célula). */
  exitsOf(st = this.state) {
    return exitsFor(st.n, st.exits ?? null);
  }

  setExitMode() {}

  setExits() {}

  /** Andares do buffer na proposta (automático = 1 a cada 2 células). */
  floorsOf(st = this.state) {
    return floorsFor(st.n, st.floors ?? null);
  }

  /** Andares: 'auto' acompanha as células; 'custom' fixa a quantidade atual (ajustável com − / +). */
  setFloorMode() {}

  setFloors() {}

  /** Garra de uma célula na proposta (células novas herdam a padrão do modelo). */
  toolOf(i, st = this.state) {
    const id = `CELL${two(i + 1)}`;
    return st.tools[id] ?? 'GV-01';
  }

  set(next) {
    this.history.push(JSON.stringify(this.state));
    this.state = next;
    this.refresh();
  }

  setCount(n) {
    n = Math.max(PLANT.min, Math.min(PLANT.max, n));
    if (n === this.state.n) return;
    const tools = { ...this.state.tools };
    for (let i = 0; i < n; i++) tools[`CELL${two(i + 1)}`] ??= 'GV-01';
    this.set({ ...this.state, n, tools });
    if (this.sel !== null && this.sel >= n) this.select(n - 1, false);
  }

  setTool(toolId) {
    const tools = { ...this.state.tools };
    const ids = this.applyToAll || this.sel === null ? Array.from({ length: this.state.n }, (_, i) => i) : [this.sel];
    for (const i of ids) tools[`CELL${two(i + 1)}`] = toolId;
    this.set({ ...this.state, tools });
  }

  undo() {
    if (!this.history.length) return;
    this.state = JSON.parse(this.history.pop());
    if (this.sel !== null && this.sel >= this.state.n) this.sel = this.state.n - 1;
    this.refresh();
  }

  /** Diferenças entre a planta atual e a proposta (texto curto, pronto para a lista). */
  diff() {
    const cur = this.base, st = this.state, out = [];
    if (st.n > cur.n) out.push({ kind: 'add', text: `Adicionar ${st.n - cur.n === 1 ? 'a célula' : 'as células'} ${Array.from({ length: st.n - cur.n }, (_, i) => two(cur.n + i + 1)).join(', ')}` });
    if (st.n < cur.n) out.push({ kind: 'del', text: `Remover ${cur.n - st.n === 1 ? 'a célula' : 'as células'} ${Array.from({ length: cur.n - st.n }, (_, i) => two(st.n + i + 1)).join(', ')}` });
    const fdesc = (s) => `${this.floorsOf(s)} andar${this.floorsOf(s) > 1 ? 'es' : ''} (${(s.floors ?? null) === null ? 'automático' : 'personalizado'})`;
    if (this.floorsOf(st) !== this.floorsOf(cur) || (st.floors ?? null) !== (cur.floors ?? null)) out.push({ kind: 'mod', text: `Buffer: ${fdesc(cur)} → ${fdesc(st)}` });
    const edesc = (s) => `${this.exitsOf(s)} linha${this.exitsOf(s) > 1 ? 's' : ''} (${(s.exits ?? null) === null ? 'automático' : 'personalizado'})`;
    if (this.exitsOf(st) !== this.exitsOf(cur) || (st.exits ?? null) !== (cur.exits ?? null)) out.push({ kind: 'mod', text: `Saídas de paletes: ${edesc(cur)} → ${edesc(st)}` });
    if (st.n !== cur.n) out.push({ kind: 'mod', text: `Galpão: ${m(this.hallLength(cur.n))} → ${m(this.hallLength(st.n))}` });
    for (let i = 0; i < Math.min(cur.n, st.n); i++) {
      const a = this.toolOf(i, cur), b = this.toolOf(i, st);
      if (a !== b) out.push({ kind: 'mod', cell: i, text: `Célula ${two(i + 1)}: ${short(a)} → ${short(b)}` });
    }
    for (let i = cur.n; i < st.n; i++) if (this.toolOf(i) !== 'GV-01') out.push({ kind: 'add', cell: i, text: `Célula ${two(i + 1)}: ${short(this.toolOf(i))}` });
    return out;
  }

  hallLength(n) {
    const B = L.building;
    return B.maxX - B.minX + (n - plantCells) * G.PITCH;
  }

  /** Validação: colisões do blueprint, células sem garra e garras que não cobrem a camada. */
  issues(rep) {
    const out = [];
    for (const l of rep?.lines ?? []) if (!l.ok) out.push({ level: 'bad', text: l.text, cell: rep.conflictCell ?? null });
    for (let i = 0; i < this.state.n; i++) {
      const t = this.toolOf(i);
      if (t === 'none') { out.push({ level: 'warn', cell: i, text: `Célula ${two(i + 1)} sem garra — o robô fica parado` }); continue; }
      const tool = toolById(t), prods = (this.cells[i] ?? this.cells[i % 2] ?? this.cells[0]).products;
      const bad = prods.find((p) => p.palletPattern.half.x * 2 > tool.sizeX + 1e-3 || p.palletPattern.half.z * 2 > tool.sizeZ + 1e-3);
      if (bad) out.push({ level: 'bad', cell: i, text: `${tool.name} não cobre a camada de ${bad.code} (célula ${two(i + 1)})` });
    }
    return out;
  }

  // ───────────────────────────── abrir / fechar ─────────────────────────────

  open(robotId = null) {
    if (this.active) return;
    this.active = true;
    this.base = this.currentState();
    this.state = JSON.parse(JSON.stringify(this.base));
    this.history = [];
    this.saved = { rig: this.rig.position.clone(), rigRot: this.rig.rotation.clone(), cam: this.camera.position.clone(), q: this.camera.quaternion.clone() };
    this.ui.showMenu(false);
    this.ui.setVisible(false);
    this.desktop.setEnabled(false);
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    // corte acima de 6,45 m (telhado, luminárias, parte alta das paredes): a planta fica à vista de cima
    this.renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 6.45)];
    this.controls ??= this.makeControls();
    this.controls.enabled = true;
    this.root.classList.add('open');
    document.body.classList.add('studio-on');
    const i = robotId ? this.cells.findIndex((c) => c.def.robot.id === robotId) : -1;
    this.sel = null;
    this.frame(false);
    if (i >= 0) this.select(i, true);
    this.refresh();
  }

  close() {
    if (!this.active) return;
    this.active = false;
    this.blueprint.clear();
    this.selBox.visible = false;
    this.controls.enabled = false;
    this.renderer.clippingPlanes = [];
    this.root.classList.remove('open');
    document.body.classList.remove('studio-on');
    this.rig.position.copy(this.saved.rig);
    this.rig.rotation.copy(this.saved.rigRot);
    this.camera.position.copy(this.saved.cam);
    this.camera.quaternion.copy(this.saved.q);
    this.ui.setVisible(true);
    this.desktop.setEnabled(true);
    this.ui.showMenu(true);
  }

  apply() {
    const diff = this.diff();
    if (!diff.length) return this.close();
    if (this.issues(this.lastReport).some((x) => x.level === 'bad')) return;
    const st = this.state, cur = this.base;
    const tools = {};
    for (let i = 0; i < st.n; i++) tools[`CELL${two(i + 1)}`] = this.toolOf(i);
    const relayout = st.n !== cur.n || this.floorsOf(st) !== this.floorsOf(cur) || this.exitsOf(st) !== this.exitsOf(cur) || Object.entries(tools).some(([id, t]) => {
      const before = cur.tools[id];
      return before !== undefined && before !== t && (LAYOUT_TOOLS.has(t) || LAYOUT_TOOLS.has(before));
    });
    if (relayout) {
      // a planta é recriada exatamente como no blueprint (células + garras)
      saveTools(tools);
      try { sessionStorage.setItem(APPLIED_KEY, '1'); } catch { /* sem armazenamento */ }
      applyPlantCells(st.n, { floors: st.floors ?? null, exits: st.exits ?? null });
      return;
    }
    // mesma quantidade de andares, só o modo mudou (automático ↔ personalizado): guarda a escolha
    if ((st.floors ?? null) !== (cur.floors ?? null)) saveFloorSetting(st.floors ?? null);
    if ((st.exits ?? null) !== (cur.exits ?? null)) saveExitSetting(st.exits ?? null);
    // só trocas simples de garra: entram na hora (replicadas no espelho VR)
    for (let i = 0; i < st.n; i++) {
      const id = `CELL${two(i + 1)}`;
      if (cur.tools[id] !== tools[id]) this.setTools([this.cells[i].def.robot.id], tools[id]);
    }
    this.close();
    this.ui.toast('Configuração aplicada');
  }

  // ───────────────────────────── câmera ─────────────────────────────

  makeControls() {
    const c = new OrbitControls(this.camera, this.renderer.domElement);
    c.enableDamping = true;
    c.dampingFactor = 0.12;
    c.maxPolarAngle = Math.PI * 0.49;
    c.minDistance = 4;
    c.maxDistance = 140;
    c.enabled = false;
    // clique sem arrastar = selecionar célula
    let down = null;
    this.renderer.domElement.addEventListener('pointerdown', (e) => { if (this.active) down = { x: e.clientX, y: e.clientY }; });
    this.renderer.domElement.addEventListener('pointerup', (e) => {
      if (!this.active || !down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved < 5) this.pick(e);
    });
    return c;
  }

  /** Enquadra a planta proposta (ou a célula selecionada). */
  frame(top = this.top) {
    this.top = top;
    const n = this.state?.n ?? plantCells;
    const xs = this.cells.map((c) => c.def.carousel.center.x);
    let cx, span;
    if (this.sel !== null && this.focusCell) { cx = xs[this.sel]; span = 14; } else { cx = (Math.min(...xs) + Math.max(...xs, 16)) / 2; span = Math.max(...xs, 16) - Math.min(...xs) + 16; }
    const center = this.sel !== null && this.focusCell ? this.cells[this.sel].def.carousel.center : { x: 3.34, z: 12.6 };
    cx = center.x;
    const target = new THREE.Vector3(cx, 1.5, center.z);
    const dist = Math.min(130, span * 0.75 + 8);
    this.controls.target.copy(target);
    if (top) this.camera.position.set(cx, dist * 1.25, target.z + 0.01);
    else this.camera.position.set(cx + dist * 0.25, dist * 0.85, target.z + dist * 0.6);
    this.controls.update();
    this.root.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', (b.dataset.view === 'top') === top));
  }

  zoom(f) {
    const c = this.controls, d = this.camera.position.clone().sub(c.target).multiplyScalar(f);
    this.camera.position.copy(c.target).add(d);
    c.update();
  }

  // ───────────────────────────── seleção ─────────────────────────────

  buildSelection() {
    const geo = new THREE.BoxGeometry(2 * G.FENCE, 2.4, 2 * G.FENCE);
    this.selBox = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x13803f, transparent: true, opacity: 0.07, depthWrite: false, toneMapped: false }));
    this.selBox.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x13803f, toneMapped: false })));
    this.selBox.visible = false;
    this.selBox.userData.noBake = true;
    this.selBox.renderOrder = 5;
    this.scene.add(this.selBox);
  }

  pick(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.5), new THREE.Vector3());
    if (!p) return;
    for (let i = 0; i < this.state.n; i++) {
      const { x, z } = this.cells[i].def.carousel.center;
      if (Math.abs(p.x - x) < 3.5 && Math.abs(p.z - z) < 3.5) return this.select(i, false);
    }
    this.select(null, false);
  }

  select(i, focus) {
    this.sel = i;
    this.applyToAll = false;
    if (i !== null) {
      this.selBox.position.set(this.cells[i].def.carousel.center.x, 1.2, this.cells[i].def.carousel.center.z);
      this.selBox.visible = true;
      if (focus) { this.focusCell = true; this.frame(this.top); this.focusCell = false; }
    } else this.selBox.visible = false;
    this.refresh();
  }

  // ───────────────────────────── painel ─────────────────────────────

  buildDom() {
    const root = document.createElement('div');
    root.id = 'studio';
    root.innerHTML = `
      <aside class="st-panel" aria-label="Troca de garras">
        <header class="st-head">
          <div><div class="st-kicker">Vibra Foods — Sete Lagoas</div><h2>Troca de garras</h2></div>
          <button class="st-x" data-act="cancel" aria-label="Fechar">×</button>
        </header>
        <div class="st-state"></div>
        <section class="st-sec">
          <h3>Células</h3>
          <div class="st-count">
            <button data-act="minus" aria-label="Remover célula">−</button>
            <div class="st-n"><b></b><span>células</span></div>
            <button data-act="plus" aria-label="Adicionar célula">+</button>
          </div>
          <div class="st-meta"></div>
        </section>
        <section class="st-sec st-floors">
          <h3>Buffer de caixas · andares</h3>
          <div class="st-scope"><button data-fmode="auto">Automático</button><button data-fmode="custom">Personalizado</button></div>
          <div class="st-count">
            <button data-act="fminus" aria-label="Remover andar">−</button>
            <div class="st-n"><b></b><span>andares</span></div>
            <button data-act="fplus" aria-label="Adicionar andar">+</button>
          </div>
          <div class="st-meta st-fnote"></div>
        </section>
        <section class="st-sec st-exits">
          <h3>Saídas de paletes · envolvedoras</h3>
          <div class="st-scope"><button data-emode="auto">Automático</button><button data-emode="custom">Personalizado</button></div>
          <div class="st-count">
            <button data-act="eminus" aria-label="Remover linha de saída">−</button>
            <div class="st-n"><b></b><span>linhas</span></div>
            <button data-act="eplus" aria-label="Adicionar linha de saída">+</button>
          </div>
          <div class="st-meta st-enote"></div>
        </section>
        <section class="st-sec st-cell"></section>
        <section class="st-sec"><h3>Validação</h3><ul class="st-issues"></ul></section>
        <section class="st-sec"><h3>Alterações</h3><ul class="st-diff"></ul></section>
        <footer class="st-foot">
          <button class="st-btn" data-act="undo">Desfazer</button>
          <span></span>
          <button class="st-btn" data-act="cancel">Cancelar</button>
          <button class="st-btn st-primary" data-act="apply">Aplicar</button>
        </footer>
      </aside>
      <div class="st-view" role="toolbar" aria-label="Vista">
        <button data-view="persp">Perspectiva</button><button data-view="top">Superior</button>
        <i></i><button data-act="frame">Enquadrar</button><button data-act="zin" aria-label="Aproximar">+</button><button data-act="zout" aria-label="Afastar">−</button>
        <span class="st-hint">Arraste para orbitar · roda aproxima · botão direito move · clique numa célula para selecionar</span>
      </div>`;
    document.body.appendChild(root);
    this.root = root;
    root.querySelector('.st-count').closest('section').hidden = true;
    root.querySelector('.st-floors').hidden = true;
    root.querySelector('.st-exits').hidden = true;
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const a = b.dataset.act;
      if (a === 'plus') this.setCount(this.state.n + 1);
      if (a === 'minus') this.setCount(this.state.n - 1);
      if (a === 'fplus') this.setFloors(this.floorsOf() + 1);
      if (a === 'fminus') this.setFloors(this.floorsOf() - 1);
      if (b.dataset.fmode) this.setFloorMode(b.dataset.fmode);
      if (a === 'eplus') this.setExits(this.exitsOf() + 1);
      if (a === 'eminus') this.setExits(this.exitsOf() - 1);
      if (b.dataset.emode) this.setExitMode(b.dataset.emode);
      if (a === 'undo') this.undo();
      if (a === 'cancel') this.close();
      if (a === 'apply') this.apply();
      if (a === 'frame') this.frame(this.top);
      if (a === 'zin') this.zoom(0.75);
      if (a === 'zout') this.zoom(1.33);
      if (b.dataset.view) this.frame(b.dataset.view === 'top');
      if (b.dataset.tool) this.setTool(b.dataset.tool);
      if (b.dataset.scope) { this.applyToAll = b.dataset.scope === 'all'; this.refresh(); }
      if (b.dataset.sel !== undefined) this.select(Number(b.dataset.sel), true);
    });
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.code === 'Escape') this.close();
      if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) this.undo();
    });
    this.toolCanvas = document.createElement('canvas');
    this.toolCanvas.width = 360;
    this.toolCanvas.height = 200;
    this.toolCanvas.className = 'st-preview';
  }

  refresh() {
    if (!this.active) return;
    const st = this.state, R = this.root, q = (s) => R.querySelector(s);
    // blueprint vivo da proposta (células, garras, galpão)
    const changes = {};
    for (let i = 0; i < Math.min(st.n, this.base.n); i++) if (this.toolOf(i) !== this.toolOf(i, this.base)) changes[i] = `${short(this.toolOf(i, this.base))} → ${short(this.toolOf(i))}`;
    const newTools = Array.from({ length: Math.max(0, st.n - this.base.n) }, (_, k) => short(this.toolOf(this.base.n + k)));
    this.lastReport = null; // Vibra has a fixed floor plan; only tools are editable.
    const diff = this.diff(), issues = this.issues(this.lastReport);
    // estado: atual / proposta
    q('.st-state').innerHTML = diff.length
      ? `<span class="st-chip st-pend"><i></i>Proposta · ${diff.length} alteraç${diff.length > 1 ? 'ões' : 'ão'} pendente${diff.length > 1 ? 's' : ''}</span>`
      : '<span class="st-chip"><i></i>Configuração atual</span>';
    q('.st-n b').textContent = String(st.n);
    q('[data-act="minus"]').disabled = st.n <= PLANT.min;
    q('[data-act="plus"]').disabled = st.n >= PLANT.max;
    // andares do buffer: automático (acompanha as células) ou personalizado (− / +)
    const nf = this.floorsOf(), auto = (st.floors ?? null) === null;
    R.querySelectorAll('[data-fmode]').forEach((b) => b.classList.toggle('on', (b.dataset.fmode === 'auto') === auto));
    q('.st-floors .st-n b').textContent = String(nf);
    q('.st-floors .st-n span').textContent = nf > 1 ? 'andares' : 'andar';
    q('[data-act="fminus"]').disabled = auto || nf <= FLOORS.min;
    q('[data-act="fplus"]').disabled = auto || nf >= FLOORS.max;
    q('.st-fnote').innerHTML = auto ? '<span>1 andar a cada 2 células · muda junto com as células</span>' : `<span>Fixo em ${nf} · de ${FLOORS.min} a ${FLOORS.max} andares</span>`;
    // saídas de paletes: automático (1 a cada 2 células) ou personalizado (no máximo 1 por célula)
    const ne = this.exitsOf(), eauto = (st.exits ?? null) === null, emax = Math.min(EXITS.max, st.n);
    R.querySelectorAll('[data-emode]').forEach((b) => b.classList.toggle('on', (b.dataset.emode === 'auto') === eauto));
    q('.st-exits .st-n b').textContent = String(ne);
    q('.st-exits .st-n span').textContent = ne > 1 ? 'linhas' : 'linha';
    q('[data-act="eminus"]').disabled = eauto || ne <= EXITS.min;
    q('[data-act="eplus"]').disabled = eauto || ne >= emax;
    q('.st-enote').innerHTML = eauto ? '<span>1 linha a cada 2 células · cada uma com envolvedora</span>' : `<span>Fixo em ${ne} · até ${emax} (1 por célula) · galpão +3,2 m no fundo por linha</span>`;
    q('.st-meta').innerHTML = `<span>${nf} andar${nf > 1 ? 'es' : ''} de alimentação</span><span>Galpão ${m(this.hallLength(st.n))}</span><span>${st.n * 8} posições</span>`;
    // célula selecionada (ou todas) + garras
    const cell = q('.st-cell');
    const i = this.sel;
    const all = this.applyToAll || i === null;
    const chips = Array.from({ length: st.n }, (_, k) => `<button class="${k === i ? 'on' : ''} ${k >= this.base.n ? 'new' : ''}" data-sel="${k}" title="${short(this.toolOf(k))}">${two(k + 1)}</button>`).join('');
    const cur = all ? (new Set(Array.from({ length: st.n }, (_, k) => this.toolOf(k))).size === 1 ? this.toolOf(0) : null) : this.toolOf(i);
    const isNew = i !== null && i >= this.base.n;
    const head = all
      ? '<div class="st-cellname">Todas as células</div><div class="st-cellsub">A garra escolhida vale para todos os robôs</div>'
      : `<div class="st-cellname">Célula ${two(i + 1)}${isNew ? ' <em>nova</em>' : ''}</div><div class="st-cellsub">Robô R${two(i + 1)} · Carrossel C${two(i + 1)} (8 posições) · Garra: ${esc(short(this.toolOf(i)))}</div>`;
    const cards = TOOLS.map((t) => `<button class="st-tool ${cur === t.id ? 'on' : ''}" data-tool="${t.id}"><b>${esc(t.name)}</b><span>${esc(t.kind)}</span></button>`).join('')
      + `<button class="st-tool ${cur === 'none' ? 'on' : ''}" data-tool="none"><b>Sem garra</b><span>O robô fica parado até receber uma garra</span></button>`;
    cell.innerHTML = `<h3>Seleção</h3><div class="st-chips">${chips}</div>${head}
      <div class="st-scope"><button data-scope="one" class="${!all ? 'on' : ''}" ${i === null ? 'disabled' : ''}>Esta célula</button><button data-scope="all" class="${all ? 'on' : ''}">Todas</button></div>
      <div class="st-tools">${cards}</div>`;
    cell.appendChild(this.toolCanvas);
    this.previewTool = cur && cur !== 'none' ? cur : null;
    this.toolCanvas.style.display = this.previewTool ? '' : 'none';
    // validação e alterações
    q('.st-issues').innerHTML = issues.length
      ? issues.map((x) => `<li class="${x.level}">${x.cell !== null && x.cell !== undefined ? `<button data-sel="${x.cell}">${esc(x.text)}</button>` : esc(x.text)}</li>`).join('')
      : '<li class="ok">Sem colisões ou sobreposições · configuração válida</li>';
    q('.st-diff').innerHTML = diff.length ? diff.map((d) => `<li class="${d.kind}">${d.cell !== undefined ? `<button data-sel="${d.cell}">${esc(d.text)}</button>` : esc(d.text)}</li>`).join('') : '<li class="none">Nenhuma alteração</li>';
    q('[data-act="undo"]').disabled = !this.history.length;
    q('[data-act="apply"]').disabled = !diff.length || issues.some((x) => x.level === 'bad');
  }

  // ───────────────────────────── prévia 3D da garra ─────────────────────────────

  renderToolPreview(dt) {
    if (!this.previewTool) return;
    if (!this.pv) {
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0xf4f6f5);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa39c, 2.2));
      const d = new THREE.DirectionalLight(0xffffff, 1.6);
      d.position.set(2, 4, 3);
      scene.add(d);
      const cam = new THREE.PerspectiveCamera(32, 360 / 200, 0.1, 30);
      cam.position.set(2.6, 0.9, 3.0);
      cam.lookAt(0, -0.55, 0);
      const rt = new THREE.WebGLRenderTarget(360, 200);
      rt.texture.colorSpace = THREE.SRGBColorSpace;
      const holder = new THREE.Group();
      scene.add(holder);
      this.pv = { scene, cam, rt, holder, models: {}, buf: new Uint8Array(360 * 200 * 4), img: this.toolCanvas.getContext('2d').createImageData(360, 200), t: 0 };
    }
    const pv = this.pv;
    if (!pv.models[this.previewTool]) {
      const g = new THREE.Group();
      createTool(this.previewTool, g);
      pv.models[this.previewTool] = g;
      pv.holder.add(g);
    }
    for (const [id, g] of Object.entries(pv.models)) g.visible = id === this.previewTool;
    pv.holder.rotation.y += dt * 0.5;
    pv.t += dt;
    if (pv.t < 1 / 30) return;     // 30 quadros/s bastam para a prévia
    pv.t = 0;
    const r = this.renderer, prev = r.getRenderTarget();
    r.setRenderTarget(pv.rt);
    r.render(pv.scene, pv.cam);
    r.readRenderTargetPixels(pv.rt, 0, 0, 360, 200, pv.buf);
    r.setRenderTarget(prev);
    const row = 360 * 4, data = pv.img.data;
    for (let y = 0; y < 200; y++) data.set(pv.buf.subarray((199 - y) * row, (200 - y) * row), y * row);
    this.toolCanvas.getContext('2d').putImageData(pv.img, 0, 0);
  }

  update(dt) {
    if (!this.active) return;
    this.controls.update();
    this.renderToolPreview(dt);
  }
}
