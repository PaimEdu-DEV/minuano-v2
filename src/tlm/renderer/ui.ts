import { manualEvery, manualRole, manualStart } from '../industrial/manualPalletizing'
import type { Equipment, Group } from '../shared/model'
import { freezeTime, portLabel, portWidth, tunnelPorts } from '../shared/tunnel'
import { gizmoState, sizeAxes } from './gizmo'
import { openBoxEditor } from './boxEditor'
import { boxTypes, clampBox, FRIGO_SIZE, sizeLabel } from '../shared/boxTypes'

import { UNIT_SCALE, type ModelUnit } from './model3d'
import { MACHINE_KINDS, rememberBlockKind } from '../import/blockLibrary'
import type { LayoutIssue } from './issues'
import { cellLayout, GRIPPERS, PATTERNS, isPalletizing, validLayer, mosaicMinHeight, mosaicLayers } from '../shared/palletizing'
import { linkedCell, mosaicReach } from '../industrial/kinematics'
import { looseOutlet } from '../industrial/transportGraph'
import { pruneConnections } from './connect'
import { mergeLanes } from '../sim/flowGraph'
import { isPalletConveyor, kukaIds, routeSource, smoothRoute } from '../industrial/vehicleRoute'
import { markedIds, DEFAULT_DELETE_AFTER, DEFAULT_SPAWN_EVERY } from '../industrial/palletFlow'
import { parseIhmLayout, suggestMetersPerUnit } from '../import/ihmJson'
import { loadIhmInWorker } from './jsonLoad'
import { LoadingOverlay } from './loading'
import type { AssociationResult } from '../import/associate'
import type { DwgEquipmentResult } from '../import/dwgEquipment'
import { store } from './store'
import type { View3D } from './scene'

/** Tipos visuais de esteira (attributes.TKF5_TIPO, mesmo código dos blocos Teknike do DWG). */
const BELT_TYPES: [string, string][] = [['ROL', 'Roletada'], ['NOR', 'Nória (aérea)'], ['EMB', 'Emborrachada'], ['LIS', 'Lisa (PVC)'], ['ARB30', 'Roletes 30°'], ['ARB45', 'Roletes 45°']]
const typeSelect = (key: string, cur: string | undefined, blank = false) =>
  `<div class="f"><label>Tipo</label><select data-k="${key}">${blank ? '<option value="">— manter —</option>' : ''}${BELT_TYPES.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`

import { icon, type IconName } from './icons'
import { openOptions } from './options'
import logo from '../../resources/icon.png'

/** Liga/desliga a edição direta no 3D: setas (mover) ou alças (esticar). */
function gizmoButton(mode: 'move' | 'size'): string {
  const on = gizmoState.mode === mode
  const [ic, text, tip] = mode === 'move'
    ? ['move', 'Mover com setas no 3D', 'Setas no item: vermelha = frente, azul = lado, verde = cima. Arraste a seta; Shift = passo de 1 cm']
    : ['resize', 'Esticar no 3D', 'Alças nas pontas, nas laterais e no topo: arraste para esticar; a ponta oposta fica parada. Shift = passo de 1 cm']
  return `<button type="button" class="gz-btn${on ? ' on' : ''}" data-gizmo="${mode}" aria-pressed="${on}" title="${tip}">${icon(ic as 'move')} ${on ? 'Desligar · ' : ''}${text}</button>`
}

/** Diálogo: Esc fecha (aciona Cancelar/Fechar); o foco vai para o primeiro controle. */
function modalKeys(m: HTMLElement) {
  m.querySelector<HTMLElement>('input,select,button.primary,button')?.focus()
  m.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    m.querySelector<HTMLElement>('#no,#b0,#ok')?.click()
  })
}

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export interface Actions {
  save(): void
  saveAs(): void
  open(): void
  home(): void
  importJson(): void
  importDwg(): void
  importModel(): void
  showIssues(): void
  toggleLines(): void
  closeDwg(): void
  checkAssociation(): void
  toggleBuilding(): boolean
  toggleSim(): boolean
  walk(): boolean
  exportFactory(): void
  exportIhmJson(): void
  openInBrowser(): void
  toggleRefColors(): boolean
  toggleMarkers(): boolean
}

let nudgeTimer = 0
const SIM_SPEEDS = [1, 2, 4, 8, 16] as const

export function mountToolbar(a: Actions, view: () => View3D) {
  const el = $('#toolbar')
  const btn = (a: string, ic: IconName, label: string, key = '') =>
    `<button class="ib" data-a="${a}" title="${label}${key ? ` (${key})` : ''}" aria-label="${label}">${icon(ic)}</button>`
  el.innerHTML = `
    <span class="brand"><img src="${logo}" alt="" width="20" height="20"><span>Teknike <b>Layout Manager</b></span></span>
    <details class="menu"><summary>Arquivo${icon('chevronDown', 14)}</summary><div class="dd">
      <button data-a="home">${icon('home')}Início</button><button data-a="open">${icon('folderOpen')}Abrir…</button>
      <button data-a="save">${icon('save')}Salvar<kbd>Ctrl+S</kbd></button><button data-a="saveAs">${icon('save')}Salvar como…<kbd>Ctrl+Shift+S</kbd></button><button data-a="exportIhm">${icon('save')}Exportar JSON (IHM)…</button></div></details>
    <details class="menu"><summary>Importar${icon('chevronDown', 14)}</summary><div class="dd">
      <button data-a="imp">${icon('import')}JSON da IHM…</button><button data-a="dwg">${icon('import')}DWG / DXF…</button><button data-a="model" title="STEP, IGES, OBJ, STL, GLB/glTF, FBX, 3MF, DAE, PLY…">${icon('import')}Modelo 3D (STEP, OBJ, STL…)…</button></div></details>
    <details class="menu"><summary>DWG${icon('chevronDown', 14)}</summary><div class="dd">
      <button data-a="lines">Mostrar/ocultar linhas 2D</button><button data-a="refcol">Cores originais do desenho</button><button data-a="marks">Marcadores de motor/sensor (liga/desliga)</button>
      <button data-a="issues">Pendências do layout…</button><button data-a="assoc">Associar JSON ↔ DWG</button><button data-a="cdwg">Fechar DWG</button></div></details>
    <span class="sep"></span>
    ${btn('save', 'save', 'Salvar', 'Ctrl+S')}${btn('undo', 'undo', 'Desfazer', 'Ctrl+Z')}${btn('redo', 'redo', 'Refazer', 'Ctrl+Y')}
    <span class="sep"></span>
    ${btn('grp', 'folderPlus', 'Novo grupo')}${btn('dup', 'copy', 'Duplicar', 'Ctrl+D')}${btn('del', 'trash', 'Excluir', 'Delete')}
    <span class="sp"><span id="projname"></span></span>
    <button data-a="inv" class="tgl" title="Inventário de itens por categoria (I)">${icon('layers')}Inventário<kbd>I</kbd></button>
    <button data-a="top" class="tgl">${icon('box')}Vista 2D/3D</button>
    <button data-a="bld" class="tgl" title="Envolve o layout num pavilhão do tamanho dele">${icon('warehouse')}Pavilhão</button>
    <button data-a="sim" class="tgl" title="Fábrica Virtual: produtos circulando pelas esteiras e nórias, seguindo o sentido de cada peça">${icon('play')}Simular</button>
    <span class="simspeed" role="group" aria-label="Velocidade da simulação" hidden>${SIM_SPEEDS.map(n => `<button data-speed="${n}" class="${n === 1 ? 'on' : ''}" title="Simulação ${n}× mais rápida (+ / −)" aria-pressed="${n === 1}">${n}×</button>`).join('')}</span>
    <button data-a="walk" class="tgl" title="Andar dentro do galpão: WASD/setas, Shift corre, Esc sai">${icon('walk')}Caminhar</button>
    <button data-a="web" class="tgl" title="Abre uma visualização do modelo no navegador">${icon('external')}Navegador</button>
    <button data-a="fv" class="tgl" title="Exporta a Fábrica Virtual: app para navegador, celular e óculos VR, com o fluxo de produtos simulado">${icon('box')}Fábrica Virtual</button>
    <span class="sep"></span>
    ${btn('opts', 'settings', 'Opções')}`
  // velocidade da simulação: 1× a 16×, botões ao lado do Simular e teclas + / −
  const setSpeed = (n: number) => {
    view().setSimSpeed(n)
    el.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach(b => { const on = Number(b.dataset.speed) === n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) })
  }
  el.addEventListener('click', (e) => {
    const sp = (e.target as HTMLElement).closest<HTMLElement>('[data-speed]')
    if (sp) { setSpeed(Number(sp.dataset.speed)); return }
  })
  window.addEventListener('keydown', (e) => {
    if (!view().simulating || e.ctrlKey || e.metaKey || e.altKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return
    const d = e.key === '+' || e.key === '=' || e.code === 'NumpadAdd' ? 1 : e.key === '-' || e.code === 'NumpadSubtract' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const i = SIM_SPEEDS.indexOf(view().simSpeed as typeof SIM_SPEEDS[number])
    setSpeed(SIM_SPEEDS[Math.max(0, Math.min(SIM_SPEEDS.length - 1, (i < 0 ? 0 : i) + d))])
  })
  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-a]') ?? (e.target as HTMLElement)
    const k = t.dataset.a
    if (k) el.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach((d) => (d.open = false))
    const sel = store.selection
    if (k === 'home') a.home()
    else if (k === 'open') a.open()
    else if (k === 'imp') a.importJson()
    else if (k === 'dwg') a.importDwg()
    else if (k === 'model') a.importModel()
    else if (k === 'issues') a.showIssues()
    else if (k === 'lines') a.toggleLines()
    else if (k === 'cdwg') a.closeDwg()
    else if (k === 'assoc') a.checkAssociation()
    else if (k === 'bld') t.classList.toggle('on', a.toggleBuilding())
    else if (k === 'sim') { const on = a.toggleSim(); t.classList.toggle('on', on); el.querySelector<HTMLElement>('.simspeed')!.hidden = !on; if (!on) setSpeed(1) }
    else if (k === 'walk') t.classList.toggle('on', a.walk())
    else if (k === 'marks') a.toggleMarkers()
    else if (k === 'web') a.openInBrowser()
    else if (k === 'fv') a.exportFactory()
    else if (k === 'refcol') t.textContent = a.toggleRefColors() ? 'Cinza neutro' : 'Cores originais do desenho'

    else if (k === 'save') a.save()
    else if (k === 'saveAs') a.saveAs()
    else if (k === 'exportIhm') a.exportIhmJson()
    else if (k === 'undo') store.undo()
    else if (k === 'redo') store.redo()
    else if (k === 'grp') store.addGroup('line')
    else if (k === 'dup' && sel) { const f = store.activePart(); f?.kind === 'fence' ? store.pasteFence(store.selection!, f) : store.duplicateMany(store.selectedIds()) }
    else if (k === 'del' && sel) store.partSelection ? store.removePart() : store.removeMany(store.selectedIds())
    else if (k === 'top') t.classList.toggle('on', view().toggleTop())
    else if (k === 'opts') openOptions()
  })
  // setas pequenas na base de cada aba; position:fixed (independem das colunas da grade) e seguem a borda do painel
  const handles = { 'no-tree': document.createElement('button'), 'no-props': document.createElement('button') }
  const togglePanel = (cls: 'no-tree' | 'no-props') => {
    const app = $('#app')
    const hidden = app.classList.toggle(cls)
    const left = cls === 'no-tree'
    handles[cls].textContent = hidden === left ? '›' : '‹'
    handles[cls].title = `${hidden ? 'Mostrar' : 'Ocultar'} ${left ? 'árvore' : 'propriedades'} (${left ? 'F2' : 'F3'})`
  }
  for (const cls of ['no-tree', 'no-props'] as const) {
    const h = handles[cls]
    h.className = `edge ${cls === 'no-tree' ? 'l' : 'r'}`
    h.onclick = () => togglePanel(cls)
    $('#app').appendChild(h)
    togglePanel(cls); togglePanel(cls) // define seta/título iniciais (painel visível)
  }
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase()) &&
      (!['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName) || !!(e.target as HTMLElement).closest('#props'))) {
      e.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur()
      if (e.key.toLowerCase() === 'y' || e.shiftKey) store.redo(); else store.undo()
      return
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key]
    if (arrow && store.selection && !view().walking) { // setas movem a seleção; Shift = 0,5 m, Alt = 5 mm (bem devagar)
      e.preventDefault()
      const step = e.altKey ? 0.005 : e.shiftKey ? 0.5 : 0.05
      const [dx, dz] = view().screenAxis(...arrow)
      store.transformMany(store.selectedEquipment(), dx * step, dz * step, 0, 1, false, 'nudge')
      clearTimeout(nudgeTimer)
      nudgeTimer = window.setTimeout(() => store.endCoalesce(), 600) // uma sequência de toques = 1 desfazer
      return
    }
    // PgUp/PgDn sobem/descem a seleção, com os mesmos passos das setas (Shift = 0,5 m, Alt = 5 mm)
    if ((e.key === 'PageUp' || e.key === 'PageDown') && store.selection && !view().walking) {
      e.preventDefault()
      const step = e.altKey ? 0.005 : e.shiftKey ? 0.5 : 0.05
      store.raiseMany(store.selectedEquipment(), e.key === 'PageUp' ? step : -step, 'nudge')
      clearTimeout(nudgeTimer)
      nudgeTimer = window.setTimeout(() => store.endCoalesce(), 600)
      return
    }
    if (e.key === 'F2') { e.preventDefault(); togglePanel('no-tree'); return }
    if (e.key === 'F3') { e.preventDefault(); togglePanel('no-props'); return }
    const c = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase() // Caps Lock ligado manda 'C' maiúsculo
    if (c && key === 's') { e.preventDefault(); e.shiftKey ? a.saveAs() : a.save() }
    else if (c && key === 'z') { e.preventDefault(); store.undo() }
    else if (c && key === 'y') { e.preventDefault(); store.redo() }
    else if (c && key === 'c' && store.selection) { e.preventDefault(); store.copySelection() }
    else if (c && key === 'v') { e.preventDefault(); store.paste(view().spawnPoint()) }
    else if (c && key === 'd' && store.selection) { e.preventDefault(); const f = store.activePart(); f?.kind === 'fence' ? store.pasteFence(store.selection, f) : store.duplicateMany(store.selectedIds()) }
    else if (e.key === 'Delete' && store.selection) store.partSelection ? store.removePart() : store.removeMany(store.selectedIds())
    else if (e.key === 'Escape') store.select(null)
  })
  const refresh = () => {
    const dis = (k: string, v: boolean) => (el.querySelector<HTMLButtonElement>(`[data-a="${k}"]`)!.disabled = v)
    dis('undo', !store.canUndo); dis('redo', !store.canRedo)
    const none = !store.selection || store.selection === store.project.rootId
    dis('dup', none); dis('del', none)
    $('#projname').textContent = store.project.name
    $('#projname').classList.toggle('dirty', store.dirty)
    $('#projname').title = store.dirty ? 'Alterações não salvas' : ''
  }
  store.subscribe(refresh)
  refresh()
}

export function mountTree(reveal: (ids: string[]) => void = () => {}) {
  const el = $('#tree')
  let shownSel = ''
  const render = () => {
    const dupTags = store.duplicateTags()
    const selSet = new Set(store.selectedIds())
    const rows: string[] = []
    const walk = (id: string, depth: number) => {
      const n = store.find(id)!
      const isGroup = 'children' in n
      const warn = !isGroup && (n as Equipment).tag && dupTags.has((n as Equipment).tag!)
      rows.push(`<div class="row ${selSet.has(id) ? 'sel' : ''}" data-id="${id}" style="padding-left:${6 + depth * 14}px">
        <span class="ti">${icon(isGroup ? 'folder' : 'piece', 14)}</span>
        <span class="nm">${esc(n.name)}${warn ? ` <span class="warn" title="Tag de IHM duplicada">${icon('alert', 12)} ${esc((n as Equipment).tag!)}</span>` : ''}</span>
        <button class="ic ${n.hidden ? 'on' : ''}" data-t="hidden" title="${n.hidden ? 'Mostrar' : 'Ocultar'}" aria-label="${n.hidden ? 'Mostrar' : 'Ocultar'} ${esc(n.name)}" aria-pressed="${n.hidden}">${icon(n.hidden ? 'eyeOff' : 'eye', 14)}</button>
        <button class="ic ${n.locked ? 'on' : ''}" data-t="locked" title="${n.locked ? 'Desbloquear' : 'Bloquear'}" aria-label="${n.locked ? 'Desbloquear' : 'Bloquear'} ${esc(n.name)}" aria-pressed="${n.locked}">${icon(n.locked ? 'lock' : 'unlock', 14)}</button></div>`)
      if (isGroup) (n as Group).children.forEach((c) => walk(c, depth + 1))
    }
    walk(store.project.rootId, 0)
    el.innerHTML = rows.join('')
    // seleção nova (na cena ou na lista): rola a lista até o item; sem mudar a seleção, não mexe na rolagem
    const key = [...selSet].join(',')
    if (key !== shownSel) {
      shownSel = key
      const row = el.querySelector<HTMLElement>(`.row[data-id="${store.selection ?? ''}"]`) ?? el.querySelector<HTMLElement>('.row.sel')
      if (row) {
        const top = row.offsetTop - el.offsetTop, bottom = top + row.offsetHeight
        if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight) el.scrollTop = top - (el.clientHeight - row.offsetHeight) / 2
      }
    }
  }
  el.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-t]') ?? (e.target as HTMLElement)
    const id = t.closest<HTMLElement>('.row')?.dataset.id
    if (!id) return
    const flag = t.dataset.t as 'hidden' | 'locked' | undefined
    if (flag) store.commit((p) => { const n = p.equipment[id] ?? p.groups[id]; n[flag] = !n[flag] })
    else if ((e as MouseEvent).shiftKey || (e as MouseEvent).ctrlKey) store.toggleSelect(id)
    else { store.select(id); if (id !== store.project.rootId) reveal(store.selectedEquipment()) }   // e a câmera vai até ele
  })
  store.subscribe(render)
  render()
}

/** Paletização manual (igual ao FabricaVirtual): início no sorter, coleta na mão e fim nas esteiras. */
function manualCard(e: Equipment): string {
  const sorter = !!e.attributes?.SORTER && /^DIV_/i.test(e.attributes?.JUNCAO ?? '')
  let h = ''
  if (sorter) {
    const start = manualStart(e), on = !!start
    h += `<div class="src-card${on ? ' on' : ''}"><label class="src-head"><input type="checkbox" data-k="manualStart" ${on ? 'checked' : ''}><span><b>Início da paletização manual</b><small>${on ? 'Este sorter separa as caixas que vão para a paletização manual.' : 'Marque se a paletização manual começa neste sorter.'}</small></span></label>`
    if (on) h += `<fieldset class="src-q"><legend>Quais caixas seguem para a paletização manual?</legend>`
      + `<label><input type="radio" name="manualSide" data-k="manualSide" value="LATERAL" ${start === 'LATERAL' ? 'checked' : ''}><span>As desviadas<small>o sorter aciona e a caixa sai pela lateral</small></span></label>`
      + `<label><input type="radio" name="manualSide" data-k="manualSide" value="RETO" ${start === 'RETO' ? 'checked' : ''}><span>As que passam reto<small>o sorter não aciona e a caixa segue em frente</small></span></label></fieldset>`
      + `<div class="src-row src-every"><span>1 a cada</span><input data-k="manualEvery" type="number" step="1" min="1" value="${manualEvery(e)}"><span>caixas</span></div>`
      + `<p class="src-rate">${manualEvery(e) === 1 ? 'Todas as caixas vão para a paletização manual.' : `1 caixa a cada ${manualEvery(e)} vai para a manual; as outras seguem ${start === 'LATERAL' ? 'reto' : 'pela lateral'}.`}</p>`
    h += '</div>'
  }
  const role = manualRole(e)
  h += `<div class="src-card${role ? ' on' : ''}"><div class="src-head"><span><b>Paletização manual</b><small>${role === 'COLETA' ? 'As caixas podem ser pegas na mão ([E] no Caminhar ou no VR) e postas nos 2 paletes ao lado.' : role === 'FIM' ? 'As caixas que chegam ao fim desta esteira saem da simulação.' : 'Marque as esteiras de coleta e a última como fim.'}</small></span></div>`
    + `<div class="src-row src-sel"><select data-k="manualRole" aria-label="Papel na paletização manual"><option value="">Não faz parte</option><option value="COLETA" ${role === 'COLETA' ? 'selected' : ''}>Coleta manual</option><option value="FIM" ${role === 'FIM' ? 'selected' : ''}>Fim da paletização manual</option></select></div>`
  if (role === 'COLETA') h += `<div class="src-row src-sel"><select data-k="manualPads" aria-label="Lado dos paletes"><option value="D" ${e.attributes?.MANUAL_LADO !== 'E' ? 'selected' : ''}>Paletes à direita do fluxo</option><option value="E" ${e.attributes?.MANUAL_LADO === 'E' ? 'selected' : ''}>Paletes à esquerda do fluxo</option></select></div>`
    + `<label class="src-row src-check"><input type="checkbox" data-k="manualAuto" ${e.attributes?.MANUAL_AUTO !== '0' ? 'checked' : ''}><span>Operador automático quando ninguém pega (1 caixa a cada 8 s)</span></label>`
  return h + '</div>'
}

export function mountProps() {
  const el = $('#props')
  let shown: string | null = '__none__'
  // posição copiada com o botão "Copiar" (X, Y, Z e giro), para colar em outro objeto
  let copiedPose: { p: [number, number, number]; yaw: number } | null = null
  let boxDelAsk: string | null = null   // caixa personalizada aguardando confirmação de exclusão
  const fmtN = (v: number) => (+v.toFixed(3)).toLocaleString('pt-BR')
  const field = (label: string, key: string, val: string | number, type = 'text', step = '') =>
    `<div class="f"><label>${label}</label><input data-k="${key}" type="${type}" ${step ? `step="${step}"` : ''} value="${esc(String(typeof val === 'number' ? +val.toFixed(3) : val))}"></div>`  // mostra até 3 casas (mm), sem 1,26900000001
  const render = () => {
    const id = store.selection
    const n = id ? store.find(id) : undefined
    if (store.multi.length > 1) { // seleção múltipla: só ações em lote
      const key = store.multi.join()
      if (shown === key) return
      shown = key
      el.innerHTML = `<h4>${store.multi.length} itens selecionados</h4><div class="mut" style="margin-bottom:8px">${store.selectedEquipment().length} equipamentos. Arraste um deles para mover todos; Ctrl+roda gira em conjunto (Shift = 1°); Delete exclui; Ctrl+D duplica; Esc limpa.</div>${typeSelect('gtype', undefined, true)}<button id="flip" style="margin-top:8px">Inverter sentido do fluxo</button>`
      return
    }
    // Evita recriar inputs durante a digitação: só redesenha se a seleção mudou, ou foi undo/arraste externo.
    if (!n) { el.innerHTML = '<h4>Propriedades</h4><span class="mut">Selecione um item.</span>'; shown = null; return }
    const selectionKey = `${id}:${store.partSelection ?? ''}`
    if (shown === selectionKey && el.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return
    shown = selectionKey
    const part = store.activePart()
    if (part) {
      el.innerHTML = `<button data-cell-back>${icon('chevronLeft')} Voltar à célula</button><h4>${part.kind === 'infeed' ? 'Entrada de paletes vazios' : part.kind === 'outfeed' ? 'Saída de paletes cheios' : 'Cerca'}</h4>` + (part.kind === 'fence'
          ? `<p class="mut">Arraste esta peça com o mouse. Coordenadas relativas à célula.</p>` + field('X (m)', 'part-x', part.position[0], 'number', '0.05') + field('Z (m)', 'part-z', part.position[2], 'number', '0.05') + field('Giro (°)', 'part-yaw', part.yaw * 180 / Math.PI, 'number', '5')
          : `<p class="mut">Arraste com o mouse: a esteira sai reta da posição do carrossel mais próxima, e a distância define onde fica a ponta. A cerca abre sozinha onde ela passa.</p>`) +
        field('Comprimento (m)', 'part-length', part.length, 'number', '0.1') +
        field('Altura (m)', 'part-height', part.height, 'number', '0.05') + (part.kind === 'fence' ? `<button data-remove-fence>${icon('trash')} Excluir cerca</button>` : '')
      return
    }
    const kindName = (e: Equipment) => e.type === 'vehicle' ? 'Empilhadeira autônoma KUKA' : e.type === 'model' ? 'Modelo 3D importado' : e.type === 'carousel' ? 'Carrossel paletizador' : e.type === 'mosaic' ? 'Esteira de mosaico' : e.type === 'robopac' ? 'Robopac' : mergeLanes(e) ? `Merge ${mergeLanes(e)!.length}→1` : e.attributes?.SORTER === 'WHEEL' ? 'Sorter de rodinhas' : e.attributes?.MODULE === 'KIT_OFFSET' ? 'Esteira em S' : e.attributes?.JUNCAO ? (/^DIV/i.test(e.attributes.JUNCAO) ? 'Desvio' : 'Junção') : (e.attributes?.TKF5_TIPO ?? '').toUpperCase() === 'NOR' ? 'Nória' : e.type === 'curve' ? 'Curva' : e.params.rise ? 'Rampa' : 'Esteira'
    let h = `<h4>${'children' in n ? 'Grupo' : kindName(n as Equipment)}</h4>` + field('Nome', 'name', n.name)
    if (!('children' in n)) {
      const e = n as Equipment
      h += `<button type="button" class="replace-btn" data-replace title="Abre o inventário para trocar este item por outro (mesmo lugar, mesmas ligações)">${icon('refresh')} Substituir por…</button>`
      h += field('Tag IHM', 'tag', e.tag ?? '')
      if (e.type !== 'elevator' && e.type !== 'model' && e.type !== 'vehicle' && !isPalletizing(e)) h += typeSelect('btype', e.attributes?.TKF5_TIPO ?? 'LIS')
      if (e.type !== 'elevator' && e.type !== 'model' && e.type !== 'vehicle' && !isPalletizing(e)) h += `<div class="f"><label>Sentido</label><button id="flip" title="Inverte o sentido em que os produtos andam (setas e simulação)">${e.attributes?.FLUXO === 'INVERSO' ? '← Invertido (voltar)' : '→ Normal (inverter)'}</button></div>`
      const lado = e.type === 'curve' ? (e.params.angle > 0 ? 'Direita' : 'Esquerda') : e.attributes?.JUNCAO ? (/_E$/i.test(e.attributes.JUNCAO) ? 'Esquerda' : 'Direita') : ''
      if (lado) h += `<div class="f"><label>${e.type === 'curve' ? 'Vira para' : 'Lateral'}</label><button id="side" title="Espelha para o outro lado, mantendo a entrada no lugar">${lado} ⇄</button></div>`
      if (['conveyor','curve'].includes(e.type) && !['NOR','PAL'].includes(e.attributes?.TKF5_TIPO ?? '') && !isPalletizing(e)) {
        // origem das caixas: o usuário decide onde as caixas nascem (na simulação, só nas esteiras marcadas)
        const on = e.params.spawn === 1
        h += `<div class="src-card${on ? ' on' : ''}"><label class="src-head"><input type="checkbox" data-k="spawn" ${on ? 'checked' : ''}><span><b>Origem de caixas</b><small>${on ? 'As caixas nascem nesta esteira.' : 'Marque nas esteiras onde as caixas entram na linha.'}</small></span></label>`
        if (on) h += `<div class="src-row src-burst"><input data-k="spawnBurst" type="number" step="1" min="1" value="${e.params.spawnBurst ?? 1}"><span>caixa(s) a cada</span><input data-k="spawnInterval" type="number" step="0.1" min="0.1" placeholder="auto" value="${esc(String(e.params.spawnInterval ?? ''))}"><span>s</span></div>`
          + (() => {
            // tipo de caixa: normal, frigorífica (medidas do Vibra) ou personalizada salva no projeto (qualquer origem reusa)
            const cur = e.attributes?.BOX_TYPE ?? 'normal', custom = boxTypes(store.project)
            const opt = (v: string, l: string) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`
            return `<div class="src-row src-box"><span>Caixa</span><select data-k="boxType">${opt('normal', 'Caixa normal')}${opt('frigo', `Caixa frigorífica (${sizeLabel(FRIGO_SIZE)})`)}`
              + (custom.length ? `<optgroup label="Personalizadas do projeto">${custom.map(b => opt(b.id, `${b.name} (${sizeLabel(b.size.map((v, i) => clampBox(v, i)) as [number, number, number])})`)).join('')}</optgroup>` : '')
              + `<option value="__new">+ Nova caixa personalizada…</option></select></div>`
              + (custom.some(b => b.id === cur) ? (() => {
                const users = Object.values(store.project.equipment).filter(q => q.attributes?.BOX_TYPE === cur).length
                return boxDelAsk === cur
                  ? `<div class="src-row src-boxact ask"><span>Excluir esta caixa?${users > 1 ? ` ${users} origens a usam e voltam para a caixa normal.` : ' Esta origem volta para a caixa normal.'}</span><button type="button" data-box-del-no>Cancelar</button><button type="button" class="danger" data-box-del-yes="${esc(cur)}">${icon('trash')}Excluir</button></div>`
                  : `<div class="src-row src-boxact"><button type="button" data-box-edit="${esc(cur)}">${icon('edit')}Editar caixa</button><button type="button" data-box-del="${esc(cur)}">${icon('trash')}Excluir</button></div>`
              })() : '')
          })()
        if (on) {
          // caixas/min desta origem e de todas juntas (ritmo "auto" = do perfil de transporte), comparado ao ritmo do robô
          const perMin = (q: Equipment) => 60 * Math.max(1, Math.round(q.params.spawnBurst ?? 1)) / (q.params.spawnInterval > 0 ? q.params.spawnInterval : ({ MINUANO: 1.15 / 1.2, VIBRA: 5.5, BOXPRINT: 1.6 } as Record<string, number>)[q.attributes?.PROFILE ?? 'BOXPRINT'] ?? 1.6)
          const all = Object.values(store.project.equipment).filter(q => q.params.spawn === 1 && !q.hidden), total = all.reduce((n, q) => n + perMin(q), 0)
          const cells = Object.values(store.project.equipment).filter(q => q.type === 'carousel' && !q.hidden).length, robot = 20 * Math.max(1, cells)
          h += `<p class="src-rate${total > robot ? ' warn' : ''}">≈ ${Math.round(perMin(e))} caixas/min nesta origem · ${Math.round(total)}/min somando as ${all.length} origens.${cells ? ` O robô paletiza ~${robot}/min (1 camada a cada ~15 s)${total > robot ? ': a linha vai encher.' : '.'}` : ''}</p>`
        }
        h += '</div>'
      }
      if (['conveyor','curve'].includes(e.type) && !['NOR','PAL'].includes(e.attributes?.TKF5_TIPO ?? '') && !isPalletizing(e)) h += manualCard(e)
      h += `<h4 class="pos-head">Posição (m)<span class="pos-copy"><button type="button" data-pose-copy title="Copia X, Y, Z e giro deste objeto">${icon('copy')} Copiar</button><button type="button" data-pose-paste ${copiedPose ? '' : 'disabled'} title="${copiedPose ? `Cola X ${fmtN(copiedPose.p[0])} · Y ${fmtN(copiedPose.p[1])} · Z ${fmtN(copiedPose.p[2])} · giro ${fmtN(copiedPose.yaw * 180 / Math.PI)}°` : 'Copie a posição de outro objeto primeiro'}">Colar</button></span></h4>` + field('X', 'px', e.position[0], 'number', '0.05') + field('Y', 'py', e.position[1], 'number', '0.05') + field('Z', 'pz', e.position[2], 'number', '0.05')
      h += field('Giro (°)', 'yaw', Math.round((e.yaw * 180) / Math.PI), 'number', '15')
      h += gizmoButton('move')
      const choice = (label: string, key: string, current: string, options: readonly (readonly [string, string])[]) => `<div class="f"><label>${label}</label><select data-k="${key}" aria-label="${label}">${options.map(([value, label]) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></div>`
      if (e.type === 'carousel') {
        h += '<h4>Célula paletizadora</h4>' + choice('Posições', 'cellPositions', String(e.params.positions), [['8', '8'], ['12', '12']])
        h += choice('Garra', 'tool', e.attributes?.GRIPPER ?? 'GC-01', GRIPPERS)
        h += field('Altura de pega (m)', 'height', e.params.height, 'number', '0.05')
        h += '<h4>Paletes</h4><p class="mut">Um alimentador por célula. Clique na entrada ou saída e arraste livremente.</p><button data-part="infeed">Editar entrada de vazios</button><button data-part="outfeed">Editar saída de cheios</button>'
        const layout = cellLayout(e)
        h += `<h4>Cercamento</h4><label><input type="checkbox" data-k="editFences" ${layout.editFences ? 'checked' : ''}> Habilitar edição de cercas</label>`
        if (layout.editFences) {
          h += `<button data-add-fence>${icon('plus')} Adicionar cerca</button>`
          layout.parts.filter(p => p.kind === 'fence').forEach((p, i) => { h += `<button data-part="${esc(p.id)}">Cerca ${i + 1} · ${p.length.toFixed(2)} m</button>` })
        }
        for (const table of Object.values(store.project.equipment).filter(t => t.type === 'mosaic' && linkedCell(store.project, t)?.id === e.id)) {
          const reach = mosaicReach(e, table)
          h += `<p data-reach="${esc(table.id)}" data-reach-cell="${esc(e.id)}" class="${reach.reachable ? 'mut' : 'warn'}">${esc(table.name)}: ${reach.reachable ? 'dentro do alcance' : 'fora do alcance do robô — reposicione o mosaico'}.</p>`
        }
      }
      if (e.type === 'mosaic') {
        const topo = e.position[1] + e.params.height
        h += '<h4>Mesa</h4>' + field('Altura da mesa (m)', 'tableHeight', e.params.height, 'number', '0.05')
        const minH = mosaicMinHeight(e), low = e.params.height < minH - 1e-9
        h += `<p class="${low ? 'warn' : 'mut'}">Topo a ${topo.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m do chão${e.position[1] ? ` (Y = ${e.position[1].toLocaleString('pt-BR')} m soma na altura)` : ''}. ${low ? `Abaixo de ${minH.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m o palete cheio (${mosaicLayers(e)} camadas) bate na mesa ao passar por baixo: o robô fica parado.` : `Palete cheio (${mosaicLayers(e)} camadas) passa por baixo; mínimo ${minH.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m. A esteira`} ligada na entrada vira rampa até o topo da mesa.'}</p>`
        h += '<h4>Mosaico da camada</h4>' + choice('Padrão', 'pattern', e.attributes?.PATTERN ?? '3+2', PATTERNS.map(id => [id, id]))
        h += field('Caixa: comprimento', 'boxLength', e.params.boxLength, 'number', '0.005') + field('Caixa: largura', 'boxWidth', e.params.boxWidth, 'number', '0.005') + field('Caixa: altura', 'boxHeight', e.params.boxHeight, 'number', '0.005')
        const cell = linkedCell(store.project, e)
        h += choice('Célula atendida', 'servedCell', cell?.id ?? '', [['', 'Sem célula'], ...Object.values(store.project.equipment).filter(c => c.type === 'carousel').map(c => [c.id, c.name] as [string, string])])
        h += field('Camadas por palete', 'layers', e.params.layers ?? Math.max(2,Math.round(1.2/e.params.boxHeight)), 'number', '1')
        if (cell) { const reach = mosaicReach(cell, e); h += `<p data-reach="${esc(e.id)}" data-reach-cell="${esc(cell.id)}" class="${reach.reachable ? 'mut' : 'warn'}">${reach.reachable ? 'Mosaico e aproximação dentro do alcance do robô.' : 'Fora do alcance do robô: o robô fica parado.'}</p>` + (reach.reachable ? '' : `<button data-bring-reach>${icon('layers')} Trazer ao alcance do robô</button>`) }
      }
      if (e.type === 'robopac') h += field('Altura do transportador (m)', 'height', e.params.height, 'number', '0.05')
      if (e.type === 'vehicle') {
        const kid = e.attributes?.KUKA_ID ?? '1'
        const pal = Object.values(store.project.equipment).filter(isPalletConveyor)
        const nPick = pal.filter(q => markedIds(q, 'PAL_COLETA').includes(kid)).length, nDrop = pal.filter(q => markedIds(q, 'PAL_DEPOSITO').includes(kid)).length
        h += '<h4>Empilhadeira</h4>' + field('ID da empilhadeira', 'kukaId', kid)
        h += `<p class="${nPick && nDrop ? 'mut' : 'warn'}">Coleta em ${nPick} e depósito em ${nDrop} esteira(s) de paletes com o id ${esc(kid)}. Marque nas propriedades de cada esteira de paletes. Empilhadeiras com o mesmo id dividem o serviço.</p>`
        const routeInfo = (key: 'route' | 'routeLoaded', title: string, empty: string) => {
          const route = e[key] ?? [], sm = smoothRoute(route)
          const len = sm.points.reduce((s, p, i, a) => i ? s + Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) : 0, 0) + (sm.closed && sm.points.length ? Math.hypot(sm.points[0][0] - sm.points.at(-1)![0], sm.points[0][1] - sm.points.at(-1)![1]) : 0)
          let r = `<h4>${title}</h4>` + (route.length >= 2
            ? `<p class="mut">${route.length} pontos · ${len.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} m${sm.closed ? ' · circuito fechado (sentido único, o das setas)' : ' · ida e volta'}</p>`
            : `<p class="${key === 'route' ? 'warn' : 'mut'}">${empty}</p>`)
          r += `<button data-route-draw="${key}">${icon('route')} ${route.length ? 'Redesenhar' : 'Desenhar'}</button>` + (route.length ? ` <button data-route-clear="${key}">${icon('trash')} Apagar</button>` : '')
          return r
        }
        // herdar rota: usa as rotas (amarela e laranja) de outra KUKA em vez de desenhar
        const sources = Object.values(store.project.equipment).filter(q => q.type === 'vehicle' && q.id !== e.id && !q.attributes?.ROUTE_FROM)
        const from = routeSource(store.project, e)
        if (sources.length) h += '<h4>Rota</h4>' + choice('Rota', 'routeFrom', from === e ? '' : from.id, [['', 'Própria (desenhar)'], ...sources.map(q => [q.id, `Herdar de ${q.name.replace(/^Empilhadeira\s+/, '')}`] as [string, string])])
        if (from !== e) h += `<p class="${(from.route?.length ?? 0) >= 2 ? 'mut' : 'warn'}">${(from.route?.length ?? 0) >= 2 ? `Anda pelas rotas amarela e laranja de ${esc(from.name)}. Para mudar o caminho, redesenhe nela.` : `${esc(from.name)} ainda não tem rota desenhada.`}</p>`
        else {
          h += routeInfo('route', 'Rota sem palete (amarela)', 'Sem rota: desenhe por onde ela pode andar.')
          h += routeInfo('routeLoaded', 'Rota com palete (laranja)', 'Opcional: sem ela, carregada usa a mesma rota amarela. Duas rotas separadas evitam que duas KUKAs se cruzem.')
        }
        h += '<p class="mut">Na simulação ela anda pela rota, sai dela só para encaixar os garfos no eixo da esteira e escolhe a altura dos garfos sozinha.</p>'
      }
      if (isPalletConveyor(e)) {
        const ids = kukaIds(store.project), a = e.attributes ?? {}
        const opt = (key: string, on: boolean, title: string, hint: string, sub: string) =>
          `<label class="pal-opt"><input type="checkbox" data-k="${key}" ${on ? 'checked' : ''}><span><b>${title}</b><small>${hint}</small></span></label>` + (on ? sub : '')
        const num = (key: string, val: number, pre: string, post: string) => `<div class="pal-sub">${pre}<input data-k="${key}" type="number" step="1" min="1" value="${val}" aria-label="${pre} ${post}">${post}</div>`
        h += '<h4>Paletes nesta esteira</h4><div class="pal-card">'
        h += opt('palGen', a.PAL_GERAR === '1', 'Gerar paletes', 'Entram cheios pela entrada da esteira', num('palletSpawnEvery', e.params.palletSpawnEvery ?? DEFAULT_SPAWN_EVERY, 'Um a cada', 's'))
        h += opt('palExclude', a.PAL_EXCLUIR === '1', 'Excluir paletes', 'Somem depois de um tempo na esteira', num('palletDeleteAfter', e.params.palletDeleteAfter ?? DEFAULT_DELETE_AFTER, 'Depois de', 's'))
        h += '</div><h4>Empilhadeira KUKA</h4>'
        if (!ids.length) h += '<p class="mut">Adicione uma KUKA (Inventário › Veículos) para usar esta esteira como coleta ou depósito.</p>'
        else {
          const chip = (key: string, kid: string, on: boolean, label: string) => `<label class="chip"><input type="checkbox" data-k="${key}" data-kid="${esc(kid)}" ${on ? 'checked' : ''}><span>${label}</span></label>`
          h += '<div class="kuka-roles">' + ids.map(i => `<div class="kuka-row"><span class="kuka-id">KUKA ${esc(i)}</span>${chip('palPick', i, markedIds(e, 'PAL_COLETA').includes(i), 'Coleta')}${chip('palDrop', i, markedIds(e, 'PAL_DEPOSITO').includes(i), 'Depósito')}</div>`).join('') + '</div>'
          h += '<p class="mut pal-hint"><b>Coleta:</b> ela pega o palete na ponta de saída (→).<br><b>Depósito:</b> larga na ponta mais perto da rota dela.</p>'
        }
      }
      if (e.type === 'machine') {
        h += `<p class="mut">Bloco do DWG: ${esc(e.attributes?.DWG_BLOCK ?? '—')}${e.attributes?.DWG_LAYER ? ` · layer ${esc(e.attributes.DWG_LAYER)}` : ''}</p>`
        h += choice('Tipo de equipamento', 'machineKind', e.attributes?.MACHINE ?? 'TERCEIRO', MACHINE_KINDS)
        h += '<p class="mut">O tipo escolhido vale para todos os blocos iguais deste projeto e para os próximos DWGs.</p>'
      }
      if (e.type === 'model') {
        const size = (e.attributes?.MODEL_SIZE ?? '').split(',').map(Number)
        h += `<p class="mut">Arquivo: ${esc(e.attributes?.MODEL_FILE ?? '')}. Convertido dentro do app; medidas editáveis abaixo.</p>`
        if (size.length === 3 && size.every(v => v > 0)) h += field('Escala × (proporcional)', 'modelScale', +(e.params.length / size[0]).toFixed(4), 'number', '0.1')
      }
      if (e.type !== 'carousel' && e.type !== 'robopac' && e.type !== 'vehicle') {
      h += '<h4>Dimensões (m)</h4>'
      if (sizeAxes(e).length) h += gizmoButton('size')
      if (e.type === 'curve') h += field('Raio', 'radius', e.params.radius, 'number', '0.1') + field('Ângulo (°)', 'angleDeg', Math.round((e.params.angle * 180) / Math.PI), 'number', '5')
      else h += field('Comprimento', 'length', e.params.length, 'number', '0.1')
      if (e.attributes?.MACHINE === 'MEZANINO') {
        const n = e.attributes?.STAIRS !== undefined ? Number(e.attributes.STAIRS) : (e.params.length > 12 ? 2 : 1)
        h += `<div class="mut" style="margin:4px 0">Altura = piso do mezanino. Escadas descem pelo lado da frente (seta azul), uma perto de cada ponta.</div>`
        h += field('Escadas (0 a 2)', 'mezzStairs', n, 'number', '1')
      }
      if (e.attributes?.MACHINE === 'TUNEL') {
        h += field('Base do corpo (m)', 'base', e.params.base ?? 0.45, 'number', '0.05')
        // entradas e saídas escolhidas pelo usuário: a caixa entra, congela por N s e sai pelas saídas em rodízio
        const ports = tunnelPorts(e)
        h += `<h4>Entradas e saídas</h4><div class="mut tport-help">Clique em <b>+ Entrada</b> ou <b>+ Saída</b> e depois na parede do túnel. A porta fica na altura da esteira mais próxima; arraste a seta para mudar de lugar. Aumente a largura para várias esteiras usarem a mesma porta. As caixas saem congeladas, em rodízio entre as saídas.</div>`
        h += field('Congelamento (s)', 'freezeTime', freezeTime(e), 'number', '5')
        h += `<div class="tport-add"><button data-port-add="in">${icon('plus')} Entrada</button><button data-port-add="out">${icon('plus')} Saída</button></div>`
        const wall = (yaw: number) => ['leste', 'norte', 'oeste', 'sul'][((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4]
        for (const q of ports) h += `<div class="tport"><div class="tport-h"><span class="tport-dot ${q.kind}"></span><b>${portLabel(q)}</b><span class="mut">parede ${wall(q.yaw)}</span><button class="ib" data-port-del="${esc(q.id)}" title="Apagar ${portLabel(q)}" aria-label="Apagar ${portLabel(q)}">${icon('trash')}</button></div>`
          + `<div class="f"><label for="pw-${esc(q.id)}">Largura (m)</label><input id="pw-${esc(q.id)}" data-k="portW:${esc(q.id)}" type="number" step="0.1" min="0.4" inputmode="decimal" value="${+portWidth(q).toFixed(2)}" title="Porta larga recebe várias esteiras lado a lado (ex.: 2,6 m para 3 esteiras de 0,6 m)"></div>`
          + `<div class="f"><label for="py-${esc(q.id)}">Altura (m)</label><input id="py-${esc(q.id)}" data-k="portY:${esc(q.id)}" type="number" step="0.05" min="0.2" inputmode="decimal" value="${+q.position[1].toFixed(3)}"></div></div>`
        if (ports.length && (!ports.some(q => q.kind === 'in') || !ports.some(q => q.kind === 'out'))) h += `<div class="warn">${ports.some(q => q.kind === 'in') ? 'Falta pelo menos uma saída.' : 'Falta pelo menos uma entrada.'}</div>`
      }
      if (e.attributes?.SORTER === 'WHEEL' || (e.attributes?.SORTER === 'SHOE' && e.params.exit1 != null)) {
        h += choice('Tipo do sorter', 'sorterKind', e.attributes.SORTER, [['WHEEL', 'Rodinhas'], ['SHOE', 'Shoe sorter (sapatas)']])
        h += field('Ângulo das saídas (°)', 'divertAngle', e.params.divertAngle ?? (e.attributes.SORTER === 'SHOE' ? 45 : 30), 'number', '5')
        for (const k of [1, 2, 3, 4, 5, 6]) if (e.params[`exit${k}`] != null || k === 1 || e.params[`exit${k - 1}`] != null) h += field(`Saída ${k} · início do desvio (m)`, `exit${k}`, e.params[`exit${k}`] ?? '', 'number', '0.05')
      }
      if (e.attributes?.MODULE === 'KIT_OFFSET') h += field('Desvio lateral (+ direita, − esquerda)', 'offset', e.params.offset ?? 0, 'number', '0.05')
      h += field('Largura', 'width', e.params.width, 'number', '0.05')
      if (e.type === 'conveyor' && e.attributes?.TKF5_TIPO !== 'NOR') h += field('Altura de entrada', 'heightIn', e.params.height, 'number', '0.05') + field('Altura de saída', 'heightOut', e.params.height + (e.params.rise ?? 0), 'number', '0.05')
      else if (e.type !== 'mosaic') h += field('Altura', 'height', e.params.height, 'number', '0.05')
      if (['conveyor','curve'].includes(e.type) && !['NOR','PAL'].includes(e.attributes?.TKF5_TIPO ?? '')) {
        h += choice('Perfil de transporte', 'transportProfile', e.attributes?.PROFILE ?? 'BOXPRINT', [['MINUANO','Minuano'],['VIBRA','Vibra'],['BOXPRINT','BoxPrint']])
        h += `<label><input type="checkbox" data-k="accumulateSku" ${e.params.accumulateSku === 1 ? 'checked' : ''}> Acúmulo de SKU</label>`
        if (e.params.accumulateSku === 1) h += field('Quantidade', 'accumulateCount', e.params.accumulateCount ?? 5, 'number', '1')
        if(looseOutlet(store.project,e.id))h+='<div class="warn">Ponta de saída solta: conecte ao destino ou à lateral de outra esteira.</div>'
      }
      }
    } else {
      h += `<h4>Transformar grupo</h4><div class="mut" style="margin-bottom:6px">Move, gira e escala todos os equipamentos do grupo em conjunto (em torno do centro do grupo).</div>
        ${field('Mover X (m)', 'gx', 0, 'number', '0.5')}${field('Mover Z (m)', 'gz', 0, 'number', '0.5')}
        ${field('Girar (°)', 'gr', 0, 'number', '5')}${field('Escala ×', 'gs', 1, 'number', '0.1')}
        <label style="display:flex;gap:6px;margin:4px 0 8px"><input id="gm" type="checkbox" checked style="width:auto"> escalar também comprimento/largura/raio</label>
        <button id="gapply" class="primary">Aplicar transformação</button>
        <h4>Tipo de todas as esteiras do grupo</h4>${typeSelect('gtype', undefined, true)}`
    }
    el.innerHTML = h
  }
  el.addEventListener('input', (e) => {
    const inp = e.target as HTMLInputElement
    const id = store.selection
    const k = inp.dataset.k
    if (!id || !k || k.startsWith('g') || k === 'btype' || inp.tagName !== 'INPUT') return
    const num = parseFloat(inp.value)
    if (k === 'mezzStairs') { if (num >= 0 && num <= 2) store.commit(p => { const q = p.equipment[id]; if (q) q.attributes = { ...q.attributes, STAIRS: String(Math.round(num)) } }); return }
    if (k.startsWith('portY:')) { if (num > 0) store.setTunnelPortHeight(id, k.slice(6), num); return }
    if (k.startsWith('portW:')) { if (num >= 0.4) store.setTunnelPortWidth(id, k.slice(6), num); return }
    if (k === 'kukaId') {
      const v = inp.value.trim().replace(/[^\w-]/g, '')
      inp.setCustomValidity(v ? '' : 'Informe um id (ex.: 1).'); if (!v) return
      store.commit(p => { const eq = p.equipment[id]; eq.attributes = { ...eq.attributes, KUKA_ID: v }; eq.name = eq.name.replace(/·\s*id\s*\S+$/, `· id ${v}`) }, `prop:${id}:${k}`)
      return
    }
    if (k === 'palExclude' || k === 'palGen' || k === 'palPick' || k === 'palDrop') {
      store.commit(p => {
        const eq = p.equipment[id], attrs = { ...eq.attributes }
        if (k === 'palExclude') { if (inp.checked) attrs.PAL_EXCLUIR = '1'; else delete attrs.PAL_EXCLUIR }
        else if (k === 'palGen') { if (inp.checked) attrs.PAL_GERAR = '1'; else delete attrs.PAL_GERAR }
        else {
          const key = k === 'palPick' ? 'PAL_COLETA' : 'PAL_DEPOSITO', kid = inp.dataset.kid!
          const list = new Set(markedIds(eq, key)); if (inp.checked) list.add(kid); else list.delete(kid)
          if (list.size) attrs[key] = [...list].join(','); else delete attrs[key]
        }
        eq.attributes = attrs
      })
      shown = null; render(); return
    }
    if (k === 'manualStart' || k === 'manualSide' || k === 'manualAuto') {
      store.commit(p => {
        const q = p.equipment[id], attrs = { ...q.attributes }
        if (k === 'manualStart') { if (inp.checked) attrs.MANUAL_PAL = attrs.MANUAL_PAL ?? 'LATERAL'; else { delete attrs.MANUAL_PAL; delete attrs.MANUAL_CADA } }
        else if (k === 'manualSide') attrs.MANUAL_PAL = inp.value
        else if (inp.checked) delete attrs.MANUAL_AUTO; else attrs.MANUAL_AUTO = '0'
        q.attributes = attrs
      })
      shown = null; render(); return
    }
    if (k === 'manualEvery') {
      const bad = !Number.isInteger(num) || num < 1 || num > 100
      inp.setCustomValidity(bad ? 'Informe um número inteiro de 1 a 100.' : '')
      if (bad) return
      store.commit(p => { const q = p.equipment[id]; q.attributes = { ...q.attributes, MANUAL_CADA: String(num) } }, `prop:${id}:${k}`)
      const note = el.querySelector<HTMLElement>('.src-q ~ .src-rate'), start = manualStart(store.project.equipment[id])
      if (note) note.textContent = num === 1 ? 'Todas as caixas vão para a paletização manual.' : `1 caixa a cada ${num} vai para a manual; as outras seguem ${start === 'LATERAL' ? 'reto' : 'pela lateral'}.`
      return
    }
    if(k==='spawn') {
      store.commit(p=>{p.equipment[id].params.spawn=inp.checked?1:0})
      shown=null;render();return
    }
    if(k==='spawnSku') {
      store.commit(p=>{const eq=p.equipment[id];eq.attributes={...eq.attributes};if(inp.value.trim())eq.attributes.SPAWN_SKU=inp.value.trim();else delete eq.attributes.SPAWN_SKU},`prop:${id}:${k}`)
      return
    }
    if(k==='spawnBurst') {
      const bad=!Number.isFinite(num)||num<1||Math.round(num)!==num
      inp.setCustomValidity(bad?'Informe um número inteiro de caixas (1 ou mais).':'')
      if(bad)return
      store.commit(p=>{if(num===1)delete p.equipment[id].params.spawnBurst;else p.equipment[id].params.spawnBurst=num},`prop:${id}:${k}`)
      return
    }
    if(k==='spawnInterval') {
      const blank=!inp.value.trim(),bad=!blank&&(!Number.isFinite(num)||num<=0)
      inp.setCustomValidity(bad?'Informe um intervalo maior que zero ou deixe vazio.':'')
      if(bad)return
      store.commit(p=>{if(blank)delete p.equipment[id].params.spawnInterval;else p.equipment[id].params.spawnInterval=num},`prop:${id}:${k}`)
      return
    }
    if (k === 'accumulateSku') {
      store.commit(p => { const eq = p.equipment[id]; eq.params.accumulateSku = inp.checked ? 1 : 0; eq.params.accumulateCount ??= 5 })
      shown = null; render(); return
    }
    if (k === 'accumulateCount' && (!Number.isInteger(num) || num < 1 || num > 1000)) {
      inp.setCustomValidity('Informe uma quantidade inteira de 1 a 1000.'); return
    }
    if (k.startsWith('part-')) {
      if (!Number.isFinite(num) || (['part-length','part-height'].includes(k) && (num <= 0.1 || num > 1000))) return
      store.editPart(part => {
        if (k === 'part-x') part.position[0] = num
        if (k === 'part-z') part.position[2] = num
        if (k === 'part-yaw') part.yaw = num * Math.PI / 180
        if (k === 'part-length') part.length = num
        if (k === 'part-height') part.height = num
      }, `part:${id}:${store.partSelection}:${k}`)
      return
    }
    if (k === 'editFences') {
      store.commit(p => { const eq = p.equipment[id]; eq.cell = structuredClone(cellLayout(eq)); eq.cell.editFences = inp.checked })
      shown = null; render(); return
    }
    if (['heightIn','heightOut'].includes(k) && !(num > 0.05)) { inp.setCustomValidity('A altura deve ser maior que 0,05 m.'); return }
    // curva: largura < 2×raio e ângulo ≠ 0; valor inválido não é gravado (campo fica vermelho)
    const eqv = store.project.equipment[id]
    const badLayer = eqv?.type === 'mosaic' && ['boxLength', 'boxWidth', 'length', 'width'].includes(k) &&
      (!(num > 0) || !validLayer({ ...eqv, params: { ...eqv.params, [k]: num } }))
    inp.setCustomValidity(badLayer ? 'As caixas devem caber no palete sem sobreposição.' : '')
    inp.style.borderColor = badLayer ? 'var(--danger)' : ''
    inp.title = inp.validationMessage
    if (badLayer) return
    if (eqv?.type === 'curve' && ['radius', 'width', 'angleDeg'].includes(k)) {
      const r = k === 'radius' ? num : eqv.params.radius, w = k === 'width' ? num : eqv.params.width
      const bad = !(r > 0 && w > 0 && w < 2 * r) || (k === 'angleDeg' && !(Number.isFinite(num) && num !== 0))
      inp.style.borderColor = bad ? 'var(--danger)' : ''
      inp.title = bad ? 'Valor inválido: a largura deve ser menor que 2× o raio e o ângulo diferente de 0.' : ''
      if (bad) return
    }
    store.commit((p) => {
      const n = p.equipment[id] ?? p.groups[id]
      if (k === 'name') n.name = inp.value
      else if (k === 'tag') (n as Equipment).tag = inp.value || undefined
      else if (!Number.isFinite(num)) return
      else {
        const eq = n as Equipment
        if (k === 'px') eq.position[0] = num
        else if (k === 'py') eq.position[1] = num
        else if (k === 'pz') eq.position[2] = num
        else if (k === 'yaw') eq.yaw = (num * Math.PI) / 180
        else if (k === 'angleDeg') eq.params.angle = (num * Math.PI) / 180
        else if (k === 'heightIn') { const end = eq.params.height + (eq.params.rise ?? 0); eq.params.height = num; eq.params.rise = end - num; eq.params.ramp = 1 }
        else if (k === 'heightOut') { eq.params.rise = num - eq.params.height; eq.params.ramp = 1 }
        else if (k === 'base') eq.params.base = Math.max(0, num) // túnel: altura onde começa o corpo
        else if (k === 'offset') eq.params.offset = num // esteira em S: pode ser negativo (para a esquerda)
        else if (k === 'rise') eq.params.rise = num // rampa: + sobe, − desce, 0 = plana
        else if (k === 'tableHeight' && num > 0.3) {
          eq.params.height = num
          // a esteira que entrega na mesa sobe/desce até o topo novo (rampa), para a caixa continuar chegando
          for (const f of Object.values(p.equipment)) if (f.type === 'conveyor' && f.attributes?.TKF5_TIPO !== 'NOR' && f.connections.some(c => c.targetId === id && c.pointId === 'out')) {
            f.params.rise = eq.position[1] + num - f.position[1] - f.params.height; f.params.ramp = 1
          }
        }
        else if (k === 'modelScale') {
          const [x, y, z] = (eq.attributes?.MODEL_SIZE ?? '').split(',').map(Number)
          if (num > 0 && x > 0 && y > 0 && z > 0) Object.assign(eq.params, { length: x * num, height: y * num, width: z * num })
        }
        else if (num > 0) eq.params[k] = num
        if (isPalletizing(eq)) pruneConnections(p, id)
      }
    }, `prop:${id}:${k}`)
    el.querySelectorAll<HTMLElement>('[data-reach]').forEach(label => {
      const table = store.project.equipment[label.dataset.reach!], cell = store.project.equipment[label.dataset.reachCell!]
      if (!table || !cell) return
      const reachable = mosaicReach(cell, table).reachable
      label.className = reachable ? 'mut' : 'warn'
      label.textContent = `${table.name}: ${reachable ? 'dentro do alcance do robô.' : 'fora do alcance do robô — reposicione a mesa ou ajuste altura/giro.'}`
    })
  })
  el.addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement
    const id = store.selection
    if (sel.tagName === 'INPUT') { store.endCoalesce(); return }
    if (sel.tagName !== 'SELECT' || !id) return
    const key = sel.dataset.k, eq = store.project.equipment[id]
    if (eq && key === 'boxType') {
      const setType = (v: string) => store.commit(p => { const q = p.equipment[id]; q.attributes = { ...q.attributes, BOX_TYPE: v }; if (v === 'normal') delete q.attributes.BOX_TYPE })
      if (sel.value !== '__new') { setType(sel.value); return }
      void openBoxEditor(null, `Caixa ${boxTypes(store.project).length + 1}`).then(r => {
        if (!r) { shown = null; render(); return }
        const nid = crypto.randomUUID()
        store.commit(p => { p.boxTypes = [...boxTypes(p), { id: nid, name: r.name, size: r.size }]; const q = p.equipment[id]; q.attributes = { ...q.attributes, BOX_TYPE: nid } })
        shown = null; render()
      })
      return
    }
    if (eq && (key === 'servedCell' || key === 'transportProfile')) {
      store.commit(p => {
        const q = p.equipment[id]
        q.attributes = { ...q.attributes, [key === 'servedCell' ? 'CELL_ID' : 'PROFILE']: sel.value }
        if (key === 'servedCell') {
          q.connections = q.connections.filter(c => c.pointId !== 'out')
          for (const other of Object.values(p.equipment)) other.connections = other.connections.filter(c => c.targetId !== id || c.targetPointId !== 'out')
        }
      })
      return
    }
    if (eq && key === 'sorterKind') {
      // troca rodinhas ↔ shoe sorter no mesmo lugar: mesmo tamanho, mesmas saídas e ligações
      store.commit(p => {
        const q = p.equipment[id], attrs: Record<string, string> = { ...q.attributes, SORTER: sel.value }
        if (sel.value === 'SHOE') { attrs.TKF5_TIPO = 'LIS'; delete attrs.KIT_TIPO } else { attrs.TKF5_TIPO = 'ROL'; attrs.KIT_TIPO = 'roller' }
        q.attributes = attrs
        q.params = { divertAngle: 30, ...q.params }
      })
      shown = null; render(); return
    }
    if (eq && (key === 'manualRole' || key === 'manualPads')) {
      store.commit(p => {
        const q = p.equipment[id], attrs = { ...q.attributes }
        if (key === 'manualPads') attrs.MANUAL_LADO = sel.value
        else if (sel.value) attrs.MANUAL = sel.value
        else { delete attrs.MANUAL; delete attrs.MANUAL_LADO; delete attrs.MANUAL_AUTO }
        q.attributes = attrs
      })
      shown = null; render(); return
    }
    if (eq && key === 'routeFrom') {
      store.commit(p => { const q = p.equipment[id], attrs = { ...q.attributes }; if (sel.value) attrs.ROUTE_FROM = sel.value; else delete attrs.ROUTE_FROM; q.attributes = attrs })
      shown = null; render(); return
    }
    if (eq && key === 'machineKind' && sel.value) {
      // vale para todos os blocos iguais do projeto e entra na biblioteca (próximos DWGs já vêm certos)
      const block = eq.attributes?.DWG_BLOCK
      if (block) rememberBlockKind(block, sel.value)
      store.commit(p => {
        for (const q of Object.values(p.equipment)) if (q.type === 'machine' && (q.id === id || (block && q.attributes?.DWG_BLOCK === block)))
          q.attributes = { ...q.attributes, MACHINE: sel.value }
      })
      return
    }
    if (!sel.value) return
    if (eq && ['cellPositions', 'tool', 'pattern'].includes(key ?? '')) {
      if (key === 'pattern' && !validLayer({ ...eq, attributes: { ...eq.attributes, PATTERN: sel.value } })) {
        sel.value = eq.attributes?.PATTERN ?? '3+2'
        sel.title = 'Este padrão não cabe com as dimensões atuais das caixas.'
        return
      }
      store.commit(p => {
        const q = p.equipment[id]
        if (key === 'cellPositions') q.params.positions = Number(sel.value)
        else q.attributes = { ...q.attributes, [key === 'tool' ? 'GRIPPER' : 'PATTERN']: sel.value }
      })
      return
    }
    if (key !== 'btype' && key !== 'gtype') return
    const ids = sel.dataset.k === 'gtype' ? store.selectedEquipment() : [id]
    store.commit((p) => {
      for (const i of ids) {
        const q = p.equipment[i]
        if (q && q.type !== 'elevator' && !isPalletizing(q)) q.attributes = { ...q.attributes, TKF5_TIPO: sel.value }
      }
    })
  })
  el.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('[data-cell-back]')) { store.select(store.selection); return }
    // excluir caixa personalizada: pede confirmação na própria linha; as origens que a usavam voltam para a normal
    const boxDel = target.closest<HTMLElement>('[data-box-del]'), boxDelYes = target.closest<HTMLElement>('[data-box-del-yes]')
    if (boxDel) { boxDelAsk = boxDel.dataset.boxDel!; shown = null; render(); return }
    if (target.closest('[data-box-del-no]')) { boxDelAsk = null; shown = null; render(); return }
    if (boxDelYes) {
      const bid = boxDelYes.dataset.boxDelYes!
      boxDelAsk = null
      store.commit(p => {
        p.boxTypes = boxTypes(p).filter(b => b.id !== bid)
        if (!p.boxTypes.length) delete p.boxTypes
        for (const q of Object.values(p.equipment)) if (q.attributes?.BOX_TYPE === bid) { q.attributes = { ...q.attributes }; delete q.attributes.BOX_TYPE }
      })
      shown = null; render(); return
    }
    const boxEdit = target.closest<HTMLElement>('[data-box-edit]')
    if (boxEdit) {
      const bid = boxEdit.dataset.boxEdit!, cur = boxTypes(store.project).find(b => b.id === bid)
      if (cur) void openBoxEditor(cur, cur.name).then(r => {
        if (!r) return
        store.commit(p => { p.boxTypes = boxTypes(p).map(b => b.id === bid ? { ...b, name: r.name, size: r.size } : b) })
        shown = null; render()
      })
      return
    }
    const partButton = target.closest<HTMLElement>('[data-part]')
    if (partButton && store.selection) { store.selectPart(store.selection, partButton.dataset.part!); return }
    if (target.closest('[data-add-fence]')) { store.addFence(); return }
    if (target.closest('[data-pose-copy]') && store.selection) {
      const q = store.project.equipment[store.selection]
      if (q) {
        copiedPose = { p: [...q.position] as [number, number, number], yaw: q.yaw }
        void navigator.clipboard?.writeText(`X ${q.position[0]}; Y ${q.position[1]}; Z ${q.position[2]}; Giro ${(q.yaw * 180 / Math.PI).toFixed(2)}°`).catch(() => {})
        shown = null; render()
      }
      return
    }
    if (target.closest('[data-pose-paste]') && store.selection && copiedPose) {
      const pose = copiedPose, ids = store.selectedEquipment().length ? store.selectedEquipment() : [store.selection]
      store.commit(p => { for (const i of ids) { const q = p.equipment[i]; if (q) { q.position = [...pose.p]; q.yaw = pose.yaw } } })
      shown = null; render(); return
    }
    if (target.closest('[data-bring-reach]') && store.selection) { store.bringMosaicIntoReach(store.selection); return }
    if (target.closest('[data-replace]')) { if (store.selection) window.dispatchEvent(new CustomEvent('tlm:replace', { detail: store.selection })); return }
    if (target.closest('[data-remove-fence]')) { store.removePart(); return }
    const gz = target.closest<HTMLElement>('[data-gizmo]')
    if (gz) { const m = gz.dataset.gizmo as 'move' | 'size'; window.dispatchEvent(new CustomEvent('l3d:gizmo', { detail: gizmoState.mode === m ? 'off' : m })); shown = null; render(); return }
    const portAdd = target.closest<HTMLElement>('[data-port-add]'), portDel = target.closest<HTMLElement>('[data-port-del]')
    if (portAdd && store.selection) { window.dispatchEvent(new CustomEvent('l3d:port-place', { detail: { id: store.selection, kind: portAdd.dataset.portAdd } })); return }
    if (portDel && store.selection) { store.removeTunnelPort(store.selection, portDel.dataset.portDel!); shown = null; render(); return }
    const draw = target.closest<HTMLElement>('[data-route-draw]'), clear = target.closest<HTMLElement>('[data-route-clear]')
    if (draw && store.selection) { window.dispatchEvent(new CustomEvent('l3d:route-draw', { detail: { id: store.selection, key: draw.dataset.routeDraw || 'route' } })); return }
    if (clear && store.selection) { const sid = store.selection, key = (clear.dataset.routeClear || 'route') as 'route' | 'routeLoaded'; store.commit(p => { delete p.equipment[sid][key] }); shown = null; render(); return }
    if ((e.target as HTMLElement).closest('#side')) {
      store.commit((p) => {
        for (const i of store.selectedEquipment()) {
          const q = p.equipment[i]
          if (q?.type === 'curve') q.params.angle = -q.params.angle
          else if (q?.attributes?.JUNCAO) q.attributes.JUNCAO = q.attributes.JUNCAO.replace(/_(E|D)$/i, (_, s: string) => (s.toUpperCase() === 'E' ? '_D' : '_E'))
        }
      })
      shown = '__side__'; render(); return
    }
    if ((e.target as HTMLElement).closest('#flip')) {
      const ids = store.selectedEquipment()
      store.commit((p) => {
        for (const i of ids) {
          const q = p.equipment[i]
          if (!q || q.type === 'elevator' || isPalletizing(q)) continue
          const { FLUXO, ...rest } = q.attributes ?? {}
          q.attributes = FLUXO === 'INVERSO' ? rest : { ...rest, FLUXO: 'INVERSO' }
        }
      })
      shown = '__flip__' // força redesenhar o rótulo
      render()
      return
    }
    if ((e.target as HTMLElement).id !== 'gapply' || !store.selection) return
    const val = (k: string) => parseFloat(el.querySelector<HTMLInputElement>(`[data-k="${k}"]`)!.value) || 0
    const [dx, dz, rot, sc] = [val('gx'), val('gz'), (val('gr') * Math.PI) / 180, val('gs') || 1]
    const withSize = el.querySelector<HTMLInputElement>('#gm')!.checked
    store.applyGroupTransform(store.selection, dx, dz, rot, sc, withSize)
    shown = '__none__'; render()
  })
  el.addEventListener('focusout', e => {
    store.endCoalesce()
    const next=e.relatedTarget as HTMLElement|null
    // Replacing the destination input during focus transfer drops its first edit.
    if(next&&el.contains(next)&&['spawnInterval','spawnSku','spawnBurst'].includes(next.dataset.k??''))return
    shown = '__none__'; render()
  })
  store.subscribe(render)
  render()
}

/** Modal de importação: escala (m por unidade de tela) com prévia do resultado. Retorna o resultado aceito ou null. */
export function importDialog(fileName: string, json: unknown): Promise<ReturnType<typeof parseIhmLayout> | null> {
  return new Promise((resolve) => {
    const m = document.createElement('div')
    m.className = 'scrim'
    m.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" style="width:460px"><h3>Importar ${esc(fileName)}</h3>
      <p class="mut">O JSON traz coordenadas de tela, sem medida física. A escala sugerida faz a largura típica das esteiras virar ~0,5 m; ajuste à vontade — depois tudo pode ser editado (medidas, tipo, posição, escala do grupo).</p>
      <div class="f"><label>Metros/unidade</label><input id="sc" type="number" step="0.005" min="0.001" value="${suggestMetersPerUnit(json)}"></div>
      <label style="display:flex;gap:6px;margin-bottom:8px"><input id="nv" type="checkbox" style="width:auto"> usar o campo "nivel" do JSON como altura da base (m)</label>
      <div class="f"><label>Tipo das esteiras</label><select id="bt">${BELT_TYPES.map(([v, l]) => `<option value="${v}" ${v === 'EMB' ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div id="pv" class="mut"></div>
      <div class="dialog-actions"><button id="no">Cancelar</button><button id="ok" class="primary">Importar</button></div></div>`
    document.body.appendChild(m)
    modalKeys(m)
    const sc = m.querySelector<HTMLInputElement>('#sc')!, pv = m.querySelector<HTMLElement>('#pv')!, nv = m.querySelector<HTMLInputElement>('#nv')!, bt = m.querySelector<HTMLSelectElement>('#bt')!
    let res: ReturnType<typeof parseIhmLayout> | null = null
    let pending: LoadingOverlay | null = null
    const ok = m.querySelector<HTMLButtonElement>('#ok')!
    const done = (r: typeof res) => {
      const old = pending; pending = null; old?.cancel()
      m.remove(); resolve(r)
    }
    const preview = async () => {
      const old = pending; pending = null; old?.cancel()
      const v = parseFloat(sc.value)
      res = null; ok.disabled = true
      if (!(v > 0)) { pv.textContent = 'Escala inválida.'; return }
      const loading = new LoadingOverlay('Preparar importação JSON', 'json', 300)
      pending = loading
      loading.signal.addEventListener('abort', () => { if (pending === loading) done(null) }, { once: true })
      pv.textContent = 'Calculando a prévia…'
      try {
        const value = await loadIhmInWorker(json, { metersPerUnit: v, useNivelAsElevation: nv.checked, beltType: bt.value }, loading.signal)
        if (pending !== loading || !m.isConnected) return
        res = value
        const tipos = Object.entries(res.stats.porTipo).map(([k, n]) => `${n} ${k}`).join(', ')
        pv.innerHTML = `<b>${res.equipment.length}</b> equipamentos (${esc(tipos)}); ${res.stats.ignorados} ignorados.<br>` +
          `<details><summary class="warn">${res.warnings.length} avisos</summary>${res.warnings.map((w) => `<div>• ${esc(w)}</div>`).join('')}</details>`
        loading.dispose()
      } catch (e) {
        if ((e as Error).name !== 'AbortError') { pv.textContent = `Arquivo inválido: ${(e as Error).message}`; loading.fail(e) }
      } finally { if (pending === loading) { pending = null; ok.disabled = !res } }
    }
    sc.oninput = preview
    nv.onchange = preview
    bt.onchange = preview
    m.querySelector<HTMLElement>('#no')!.onclick = () => done(null)
    m.querySelector<HTMLElement>('#ok')!.onclick = () => done(res)
    preview()
  })
}

/** Relatório da associação JSON↔DWG por tag. Só informa: não move equipamentos. */
export function associationReport(r: AssociationResult, applyToMotors: () => void) {
  const m = document.createElement('div')
  m.className = 'scrim'
  const col = { bom: 'var(--ok)', duvidoso: 'var(--warn)', ruim: 'var(--danger)' }[r.quality]
  const t = r.transform
  m.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" style="width:520px"><h3>Associação JSON ↔ DWG</h3>
    <p><b>${r.matches.length}</b> tags casadas · ${r.unmatchedIhm.length} só no JSON · ${r.unmatchedDwg.length} só no DWG ·
      <span class="warn">${r.duplicateTags.length} tags repetidas (não casadas)</span></p>
    <p>Encaixe geométrico: <b style="color:${col}">${r.quality}</b>${t ? ` — erro médio ${r.residual.rms.toFixed(1)} m, máx ${r.residual.max.toFixed(1)} m (escala ${t.scale.toFixed(2)})` : ''}</p>
    ${r.notes.map((n) => `<div class="mut">• ${esc(n)}</div>`).join('')}
    <p class="mut">${r.quality === 'ruim' ? 'O diagrama da IHM não é semelhante à planta, então não há um único ajuste que sirva para tudo. Você pode posicionar cada equipamento no motor de mesma tag; o restante segue o desenho do JSON.' : 'Nada foi movido ainda.'}</p>
    <details><summary>Tags repetidas</summary>${r.duplicateTags.map((d) => `<div>${esc(d.tag)} ×${d.count} (${d.where})</div>`).join('') || '—'}</details>
    <div class="dialog-actions">
      ${r.matches.length ? `<button id="pos" title="Move cada equipamento com tag única para o ponto do motor de mesma tag no DWG. Comprimento, largura e giro continuam vindo do JSON. Dá para desfazer (Ctrl+Z).">Posicionar ${r.matches.length} equipamentos nos motores do DWG</button>` : ''}
      <button id="ok" class="primary">Fechar</button></div></div>`
  document.body.appendChild(m)
    modalKeys(m)
  m.querySelector<HTMLElement>('#ok')!.onclick = () => m.remove()
  const pos = m.querySelector<HTMLElement>('#pos')
  if (pos) pos.onclick = () => { applyToMotors(); m.remove() }
}

/** Pergunta o que fazer com o DWG: gerar equipamentos editáveis (a partir dos atributos do desenho) e/ou manter a malha como referência. */
export function dwgModeDialog(fileName: string, ext: DwgEquipmentResult): Promise<'edit' | 'edit+ref' | 'ref' | null> {
  return new Promise((resolve) => {
    const n = ext.equipment.length
    const m = document.createElement('div')
    m.className = 'scrim'
    m.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" style="width:520px"><h3>Importar ${esc(fileName)}</h3>
      <p>${n ? `Encontrei <b>${n}</b> equipamentos com medidas no desenho (${ext.stats.retas} retos, ${ext.stats.curvas} curvas${ext.stats.desnivel ? `, ${ext.stats.desnivel} com desnível` : ''}).` : 'Não encontrei equipamentos com medidas no desenho; só dá para usar a malha como referência.'}</p>
      <div class="dialog-stack">
        ${n ? '<button id="b1" class="primary">Gerar a fábrica 3D + o resto do desenho em 2D no chão</button><button id="b2">Gerar modelo 3D editável (sem a malha)</button>' : ''}
        <button id="b3">Só a malha do DWG, como referência visual</button><button id="b0">Cancelar</button></div>
      ${ext.warnings.length ? `<details style="margin-top:10px"><summary class="warn">${ext.warnings.length} avisos</summary>${ext.warnings.slice(0, 40).map((w) => `<div class="mut">• ${esc(w)}</div>`).join('')}</details>` : ''}</div>`
    document.body.appendChild(m)
    modalKeys(m)
    const done = (v: 'edit' | 'edit+ref' | 'ref' | null) => { m.remove(); resolve(v) }
    const on = (id: string, v: 'edit' | 'edit+ref' | 'ref' | null) => { const b = m.querySelector<HTMLElement>('#' + id); if (b) b.onclick = () => done(v) }
    on('b1', 'edit+ref'); on('b2', 'edit'); on('b3', 'ref'); on('b0', null)
  })
}

/** Unidade e eixo vertical de um modelo 3D importado, com as medidas resultantes ao vivo. */
export function modelDialog(fileName: string, info: { unitKnown: boolean; unit: ModelUnit; zUp: boolean; size: (zUp: boolean) => [number, number, number] }): Promise<{ unit: ModelUnit; zUp: boolean } | null> {
  return new Promise((resolve) => {
    const m = document.createElement('div')
    m.className = 'scrim'
    const units: [ModelUnit, string][] = [['mm', 'Milímetros'], ['cm', 'Centímetros'], ['m', 'Metros'], ['in', 'Polegadas']]
    m.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" style="width:480px"><h3>Importar ${esc(fileName)}</h3>
      <p class="mut">Arquivo convertido aqui mesmo, sem programa externo.</p>
      ${info.unitKnown ? '<p>Unidade lida do próprio arquivo.</p>' : `<div class="f"><label>Unidade do arquivo</label><select id="mu">${units.map(([v, l]) => `<option value="${v}" ${v === info.unit ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`}
      <div class="f"><label>Eixo vertical</label><select id="mz"><option value="z" ${info.zUp ? 'selected' : ''}>Z para cima (CAD)</option><option value="y" ${info.zUp ? '' : 'selected'}>Y para cima</option></select></div>
      <p id="msz"></p>
      <div class="dialog-stack"><button id="b1" class="primary">Importar</button><button id="b0">Cancelar</button></div></div>`
    document.body.appendChild(m)
    modalKeys(m)
    const unit = () => (m.querySelector<HTMLSelectElement>('#mu')?.value ?? info.unit) as ModelUnit
    const zUp = () => m.querySelector<HTMLSelectElement>('#mz')!.value === 'z'
    const show = () => {
      const s = info.size(zUp()).map(v => v * UNIT_SCALE[unit()])
      const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 3 })
      m.querySelector('#msz')!.innerHTML = `Tamanho: <b>${fmt(s[0])} × ${fmt(s[2])} m</b> de planta, <b>${fmt(s[1])} m</b> de altura.` +
        (Math.max(...s) > 500 || Math.max(...s) < 0.01 ? ' <span class="warn">Confira a unidade.</span>' : '')
    }
    m.addEventListener('change', show); show()
    const done = (v: { unit: ModelUnit; zUp: boolean } | null) => { m.remove(); resolve(v) }
    m.querySelector<HTMLElement>('#b1')!.onclick = () => done({ unit: unit(), zUp: zUp() })
    m.querySelector<HTMLElement>('#b0')!.onclick = () => done(null)
  })
}

/** Lista de pendências do layout, com botão para ir até cada uma. */
export function issuesDialog(list: LayoutIssue[], go: (i: LayoutIssue) => void) {
  const m = document.createElement('div')
  m.className = 'scrim'
  const label = { saida: 'Saída sem destino', vao: 'Vão na linha', maquina: 'Equipamento não identificado' } as const
  m.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" style="width:620px"><h3>Pendências do layout (${list.length})</h3>
    <p class="mut">O que o DWG não trouxe ficou como buraco, marcado com um anel vermelho no chão. Corrija no editor (acrescente a esteira ou o equipamento) ou confirme o tipo da máquina em Propriedades.</p>
    <div style="max-height:52vh;overflow:auto">${list.length ? list.map((i, k) => `<div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--line,#ddd)">
      <div style="flex:1"><b>${label[i.kind]}</b><div class="mut">${esc(i.message)}</div></div><button data-go="${k}">Ver</button></div>`).join('') : '<p>Nenhuma pendência: tudo o que veio do DWG está ligado.</p>'}</div>
    <div class="dialog-stack"><button id="ok" class="primary">Fechar</button></div></div>`
  document.body.appendChild(m)
  modalKeys(m)
  m.addEventListener('click', ev => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-go]')
    if (b) { m.remove(); go(list[Number(b.dataset.go)]) }
  })
  m.querySelector<HTMLElement>('#ok')!.onclick = () => m.remove()
}
