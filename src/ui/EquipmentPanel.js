/**
 * EQUIPAMENTOS (dentro do menu) — navegação em listas simples: categoria → item → detalhe curto.
 *
 * Componente desacoplado: recebe os dados por `getData()` no formato
 *   { robots:[{id,name,cellName,model,toolId,teleport,live:{status,layers}}],
 *     tools:[{id,name,kind,specs:[[k,v]],usedBy:[robotId]}],
 *     cells:[{id,name,robotId,toolId,carousel,products:[{label,compatible}]}] }
 * Novos robôs/garras/células entram só nos dados. A troca de equipamento ainda não é funcional.
 */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const CATS = [
  { id: 'robots', label: 'Robôs' },
  { id: 'tools', label: 'Garras e ferramentas' },
  { id: 'cells', label: 'Configuração da célula' },
];

export class EquipmentPanel {
  constructor({ mount, getData, onLocate, onBack }) {
    this.mount = mount;
    this.getData = getData;
    this.onLocate = onLocate;
    this.onBack = onBack;
    this.view = { cat: null, idx: null };
    mount.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.eqBack !== undefined) return this.back();
      if (b.dataset.cat) this.view = { cat: b.dataset.cat, idx: null };
      if (b.dataset.idx !== undefined) this.view.idx = Number(b.dataset.idx);
      if (b.dataset.locate) return this.onLocate?.(b.dataset.locate);
      this.render();
    });
  }

  reset() {
    this.view = { cat: null, idx: null };
  }

  back() {
    if (this.view.idx !== null) this.view.idx = null;
    else if (this.view.cat) this.view.cat = null;
    else return this.onBack?.();
    this.render();
  }

  render() {
    const d = this.getData();
    const { cat, idx } = this.view;
    let html;
    if (!cat) {
      const count = { robots: d.robots.length, tools: d.tools.length, cells: d.cells.length };
      html = `<h2 class="title">Equipamentos</h2><div class="nav">${CATS.map((c) => `<button class="item" data-cat="${c.id}">${c.label}<span class="v">${count[c.id]}</span></button>`).join('')}</div>`;
    } else if (idx === null) {
      const items = d[cat];
      const sub = (it) => (cat === 'robots' ? it.cellName : cat === 'tools' ? it.kind : it.carousel);
      html = `<h2 class="title">${CATS.find((c) => c.id === cat).label}</h2><div class="nav">${items
        .map((it, i) => `<button class="item" data-idx="${i}">${esc(it.name)}<span class="v">${esc(sub(it))}</span></button>`)
        .join('')}</div>`;
    } else {
      html = this.detail(d, cat, d[cat][idx]);
    }
    this.mount.innerHTML = `<button class="back" data-eq-back>Voltar</button>${html}`;
  }

  rows(list) {
    return `<div class="detail">${list.map(([k, v]) => `<div class="row"><span>${esc(k)}</span><span>${v}</span></div>`).join('')}</div>`;
  }

  soon(label) {
    return `<div class="soon">${esc(label)}<span class="tag tag--soon">Em breve</span></div>`;
  }

  detail(d, cat, it) {
    if (cat === 'robots') {
      const tool = d.tools.find((t) => t.id === it.toolId);
      return `<h2 class="title">${esc(it.name)}</h2>${this.rows([
        ['Célula', esc(it.cellName)],
        ['Modelo', esc(it.model)],
        ['Ferramenta', esc(tool?.name ?? '—')],
        ['Estado agora', esc(it.live.status)],
        ['Camadas depositadas', esc(it.live.layers)],
      ])}<button class="btn btn--primary wide" data-locate="${esc(it.teleport)}">Ir até o robô</button>${this.soon('Trocar robô')}`;
    }
    if (cat === 'tools') {
      const users = d.robots.filter((r) => it.usedBy.includes(r.id)).map((r) => r.name).join(', ');
      return `<h2 class="title">${esc(it.name)}</h2>${this.rows([['Usada por', esc(users || '—')], ...it.specs.map(([k, v]) => [k, esc(v)])])}<button class="btn wide" data-studio>Trocar garra</button>`;
    }
    const robot = d.robots.find((r) => r.id === it.robotId);
    const tool = d.tools.find((t) => t.id === it.toolId);
    const ok = it.products.every((p) => p.compatible);
    return `<h2 class="title">${esc(it.name)}</h2>${this.rows([
      ['Robô', esc(robot?.name ?? '—')],
      ['Garra', esc(tool?.name ?? '—')],
      ['Carrossel', esc(it.carousel)],
      ['Robô e garra', ok ? '<span class="ok">Compatíveis</span>' : 'Verificar'],
      ...it.products.map((p, i) => [i === 0 ? 'Produtos' : '', esc(p.label)]),
    ])}${this.soon('Editar configuração')}`;
  }
}
