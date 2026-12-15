import { CATALOG, CATEGORIES, itemsOf, thumb, type CatalogItem } from './catalog'
import { renderThumb } from './thumb3d'
import { esc } from './ui'
import { store } from './store'
import type { View3D } from './scene'

/** Inventário: painel de itens por categoria (busca, miniatura 3D). Clique insere no centro da vista; Shift mantém aberto.
 * Modo "Substituir por" (botão nas propriedades, evento `tlm:replace`): clique escolhe o item e "Substituir" troca a peça. */
export function mountInventory(view: () => View3D) {
  const root = document.createElement('div')
  root.id = 'inv'; root.hidden = true; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Inventário')
  root.innerHTML = `<div class="inv-box">
    <aside class="inv-cats"><h3>Inventário</h3><div class="inv-catlist"></div></aside>
    <section class="inv-main"><header><input class="inv-q" type="search" placeholder="Buscar item…" aria-label="Buscar item"><button class="ghost inv-x" aria-label="Fechar" title="Fechar (Esc)">✕</button></header><div class="inv-rep" hidden><span class="inv-rep-txt"></span><button class="primary inv-rep-go" disabled>Substituir</button></div><div class="inv-grid"></div></section></div>`
  document.body.appendChild(root)
  const q = root.querySelector<HTMLInputElement>('.inv-q')!, list = root.querySelector<HTMLElement>('.inv-catlist')!, grid = root.querySelector<HTMLElement>('.inv-grid')!
  const rep = root.querySelector<HTMLElement>('.inv-rep')!, repTxt = root.querySelector<HTMLElement>('.inv-rep-txt')!, repGo = root.querySelector<HTMLButtonElement>('.inv-rep-go')!
  let cat = CATEGORIES[0].id
  /** Modo substituir: id do equipamento a trocar e o item escolhido. */
  let replacing: string | null = null, picked: string | null = null
  const thumbs = new Map<string, string>()
  const img = (c: CatalogItem) => {
    let url = thumbs.get(c.id)
    if (!url) { try { url = renderThumb(c); thumbs.set(c.id, url) } catch { /* cai no SVG */ } }
    return url ? `<img class="inv-thumb" alt="" src="${url}">` : thumb(c, 64)
  }
  const card = (c: CatalogItem) => replacing
    ? `<button class="inv-card" data-c="${c.id}" aria-pressed="${picked === c.id}" title="Escolher ${esc(c.name)} (duplo clique substitui)">${img(c)}<b>${esc(c.name)}</b><small>${esc(c.desc)}</small></button>`
    : `<button class="inv-card" data-c="${c.id}" title="Inserir ${esc(c.name)} no centro da vista">${img(c)}<b>${esc(c.name)}</b><small>${esc(c.desc)}</small></button>`
  const syncRep = () => {
    rep.hidden = !replacing
    const old = replacing ? store.project.equipment[replacing] : undefined, item = CATALOG.find((c) => c.id === picked)
    repTxt.innerHTML = old ? `Substituir <b>${esc(old.name)}</b> por ${item ? `<b>${esc(item.name)}</b>` : '… escolha um item abaixo'}` : ''
    repGo.disabled = !item
  }
  const render = () => {
    const term = q.value.trim().toLowerCase()
    list.innerHTML = CATEGORIES.map((c) => `<button class="inv-cat" data-cat="${c.id}" aria-selected="${!term && c.id === cat}"><span>${c.name}</span><em>${itemsOf(c).length || 'em breve'}</em></button>`).join('')
    if (term) { // busca atravessa todas as categorias
      const hit = CATALOG.filter((i) => `${i.name} ${i.desc} ${i.group}`.toLowerCase().includes(term))
      grid.innerHTML = hit.length ? `<div class="inv-items">${hit.map(card).join('')}</div>` : '<p class="inv-empty">Nenhum item encontrado.</p>'
      return
    }
    const c = CATEGORIES.find((x) => x.id === cat)!, items = itemsOf(c)
    if (!items.length) { grid.innerHTML = `<p class="inv-empty"><b>${c.name}: em breve</b><br>${c.hint}</p>`; return }
    grid.innerHTML = c.groups.map((g) => ({ g, its: items.filter((i) => i.group === g) })).filter((x) => x.its.length)
      .map((x) => `<h4>${x.g}</h4><div class="inv-items">${x.its.map(card).join('')}</div>`).join('')
  }
  const open = (replace: string | null = null) => { replacing = replace; picked = null; root.hidden = false; syncRep(); render(); q.focus() }
  const close = () => { root.hidden = true; q.value = ''; replacing = null; picked = null; syncRep() }
  const doReplace = () => {
    const item = CATALOG.find((c) => c.id === picked)
    if (!replacing || !item || !store.project.equipment[replacing]) return
    store.replaceWith(replacing, item.name, item.build(), item.links)
    close()
  }
  const toggle = () => (root.hidden ? open() : close())
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement
    if (t === root || t.closest('.inv-x')) return close()
    const k = t.closest<HTMLElement>('[data-cat]')
    if (k) { cat = k.dataset.cat!; q.value = ''; render(); return }
    if (t.closest('.inv-rep-go')) return doReplace()
    const b = t.closest<HTMLElement>('[data-c]'), item = b && CATALOG.find((c) => c.id === b.dataset.c)
    if (!item) return
    if (replacing) { // escolhe; o botão "Substituir" (ou duplo clique) confirma
      picked = item.id; syncRep()
      grid.querySelectorAll<HTMLElement>('[data-c]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.c === picked)))
      return
    }
    store.addPieces(item.name, item.build(), view().spawnPoint(), item.links)
    if (!(e as MouseEvent).shiftKey) close()
  })
  root.addEventListener('dblclick', (e) => { if (replacing && (e.target as HTMLElement).closest('[data-c]')) doReplace() })
  window.addEventListener('tlm:replace', (e) => { const id = (e as CustomEvent<string>).detail; if (store.project.equipment[id]) open(id) })
  q.addEventListener('input', render)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !root.hidden) { e.preventDefault(); close(); return }
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)
    if (e.key.toLowerCase() === 'i' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); toggle() }
  })
  document.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('#toolbar [data-a="inv"]')) toggle() })
  return { open, close, toggle }
}
