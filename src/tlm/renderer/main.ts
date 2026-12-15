import './browser'
import { mountInventory } from './inventory'
import { loadIndustrialAssets } from '../industrial/assets'
import { loadJairo } from '../industrial/jairo'
import type { RouteKey } from '../industrial/vehicleRoute'
import { View3D } from './scene'
import { onThemeChange } from './theme'
import { LoadingOverlay } from './loading'
import { withoutExtracted } from '../import/dxfBudget'
import { loadJsonInWorker } from './jsonLoad'
import { icon } from './icons'
import { openOptions } from './options'
import logo from '../../resources/icon.png'
import { mountHero } from './homeHero'
import { store, newProject } from './store'
import { associateIhmDwg } from '../import/associate'
import { MODEL_EXTENSIONS, bytesToDataUrl, defaultZUp, guessUnit, loadProjectModels, normalizeModel, rawSize, registerModel, toGlb, unitKnown } from './model3d'
import { pickFile } from './files'
import { blockKinds } from '../import/blockLibrary'
import { flattenToFloor } from '../import/floorPlan'
import { readModelFile } from './modelImport'
import { layoutIssues, type LayoutIssue } from './issues'
import { esc, associationReport, dwgModeDialog, importDialog, issuesDialog, modelDialog, mountProps, mountToolbar, mountTree, type Actions } from './ui'
import type { Project } from '../shared/model'
import type { DxfSource } from '../shared/api'
import type { FlattenedDxf } from '../import/dxf'
import { loadDwgInWorker, type DwgLoadResult } from './dwgLoad'
import { cleanBrand } from '../shared/brand'
import { startAgentBridge } from '../agent/bridge'

const home = document.getElementById('home')!
const app = document.getElementById('app')!
let view: View3D | null = null
let simOn = false
let linesOn = false
let refOriginal = false
let markersOn = true
let referenceRevision = 0

function enter(project: Project, filePath: string | null) {
  const revision = ++referenceRevision
  store.load(project, filePath)
  // ímã ao abrir: mesa de mosaico perto de uma célula e fora do alcance vai para a posição de trabalho (sem criar curva; Ctrl+Z desfaz)
  const docked = store.dockStrayMosaics()
  if (docked.length) queueMicrotask(() => { const h = document.querySelector<HTMLElement>('.hint'); if (h) h.textContent = `${docked.join(', ')}: mesa posta na posição de trabalho do robô (Ctrl+Z desfaz).` })
  // projetos antigos: mesa longe do robô já vai para a posição de trabalho (editor e simulação ficam iguais; Ctrl+Z desfaz)
  view?.setReference(null) // referência DWG é por sessão; não vaza para outro projeto
  linesOn = false
  home.hidden = true
  stopHero?.(); stopHero = null
  app.hidden = false
  if (!view) {
    mountToolbar(actions, () => view!)
    mountTree(ids => view?.revealItems(ids))
    mountProps()
    mountInventory(() => view!)
    view = new View3D(document.getElementById('canvas') as HTMLCanvasElement)
    onThemeChange(dark => view!.setTheme(dark))
    window.addEventListener('l3d:route-draw', (ev) => { const d = (ev as CustomEvent<{ id: string; key: RouteKey }>).detail; view!.startRouteDraw(d.id, d.key) })
    window.addEventListener('l3d:gizmo', (ev) => view!.setGizmo((ev as CustomEvent<'off' | 'move' | 'size'>).detail))
    window.addEventListener('l3d:port-place', (ev) => { const d = (ev as CustomEvent<{ id: string; kind: 'in' | 'out' }>).detail; view!.startPortPlace(d.id, d.kind) })
    view.onWalkEnd = () => {
      hintEl().textContent = ''
      app.classList.remove('walking')
      document.querySelector('[data-a="walk"]')?.classList.remove('on')
    }
    const walkText = 'Caminhando: mouse olha (ou arraste), WASD/setas andam, Shift corre, Esc sai. Você não atravessa esteiras nem paredes.'
    view.onManualHint = (t) => { if (view!.walking) hintEl().textContent = t ? `${t} · Esc sai.` : walkText }
    view.onWalkPending = () => { hintEl().textContent = 'Clique na cena para caminhar (Esc ou o botão Caminhar saem).' }
    startAutosave()
    let seen = store.revision
    store.subscribe(() => { if (store.revision !== seen) { seen = store.revision; clearTimeout(issueTimer); issueTimer = window.setTimeout(refreshIssues, 120) } })
  }
  refreshIssues()
  view!.frameProject() // abre olhando para o layout, não para a origem
  if (project.resources.some(r => r.kind === 'model')) void loadProjectModels(project).then(errors => {
    if (revision !== referenceRevision) return
    store.refresh()
    if (errors.length) hintEl().textContent = `Modelo 3D não carregou: ${errors.join('; ')}`
  })
  const res = project.resources.find((r) => r.kind === 'dwg')
  if (res) {
    document.querySelector<HTMLElement>('.hint')!.textContent = 'Carregando DWG do projeto…'
    void window.api.loadCadResource(res).then((r) => {
      if (revision !== referenceRevision) { if ('source' in r) void window.api.releaseDxf(r.source.id); return }
      if ('error' in r) document.querySelector<HTMLElement>('.hint')!.textContent = `DWG do projeto não carregou: ${r.error}`
      else return showDwg(r.source, r.fileName, revision)
    }).catch(e => { if (revision === referenceRevision) hintEl().textContent = `DWG do projeto não carregou: ${(e as Error).message}` })
  }
}

const setDwgResource = (resource: Project['resources'][number] | null) =>
  store.commit(p => {
    p.resources = p.resources.filter(r => r.kind !== 'dwg')
    if (resource) p.resources.push(resource)
  })

/** Confirma descartar alterações não salvas antes de trocar de projeto. */
const confirmDiscard = () => !store.dirty || app.hidden || confirm('Há alterações não salvas neste projeto. Descartar e continuar?')

/** Painel flutuante de camadas do DWG (vazio e oculto sem DWG). */
function renderLayers() {
  let box = document.getElementById('layers')
  if (!box) { box = document.createElement('details'); box.id = 'layers'; document.getElementById('view')!.appendChild(box) }
  const ls = view?.layers() ?? []
  box.hidden = !ls.length
  if (!ls.length) return
  box.innerHTML = `<summary>Camadas DWG (${ls.length})</summary>` + ls.map((l) =>
    `<label><input type="checkbox" data-l="${encodeURIComponent(l.name)}" ${l.visible ? 'checked' : ''}> ${esc(cleanBrand(l.name))}</label>`).join('')
  box.onchange = (e) => {
    const i = e.target as HTMLInputElement
    view!.setLayerVisible(decodeURIComponent(i.dataset.l!), i.checked)
  }
}

const hintEl = () => document.querySelector<HTMLElement>('.hint')!
// parte do app que carrega sob demanda sumiu (o app foi atualizado com esta aba aberta): avisa em vez de falhar calado
window.addEventListener('vite:preloadError', () => {
  const h = document.querySelector<HTMLElement>('.hint')
  if (h) h.textContent = 'O Layout Manager foi atualizado com esta aba aberta. Salve o projeto e recarregue a página (F5).'
})

/** Lê o DXF num Worker (a interface não trava). `skipExtracted` omite da malha os blocos que viram
 *  equipamentos editáveis (evita esteira dentro de esteira). Uma nova leitura cancela a anterior. */
async function readDwg(source: DxfSource, skipExtracted: boolean, loading?: LoadingOverlay, analyzeOnly = false): Promise<DwgLoadResult> {
  hintEl().textContent = 'Lendo geometria do DWG…'
  return loadDwgInWorker(source, { skipExtracted, analyzeOnly, blockKinds: blockKinds() }, loading ? { signal: loading.signal, onProgress: loading.worker } : {})
}

/** Malha 3D do DWG como referência visual (motores M* em azul, sensores S* em verde). */
/** floor: o desenho vira 2D pintado no chão (quando o DWG gerou a fábrica); sem isso, malha 3D de referência. */
function showReference(flat: FlattenedDxf, unitsName: string, fileName: string, floor = false) {
  view!.setReference(floor ? flattenToFloor(flat) : flat)
  if(floor||flat.summary&&flat.summary.triangles<flat.summary.lineSegments/10){linesOn=true;view!.setReferenceLines(true)}
  renderLayers()
  const motores = flat.inserts.filter((i) => /^M/i.test(i.attribs.NOME ?? '')).length
  const sensores = flat.inserts.filter((i) => /^S/i.test(i.attribs.NOME ?? '')).length
  hintEl().textContent = `DWG ${fileName}: ${unitsName}; ${motores} motores, ${sensores} sensores.`
}

let issueTimer = 0
let issuesRevision = -1
let currentIssues: LayoutIssue[] = []
/** Recalcula as pendências (pontas soltas, vãos, máquinas não identificadas) e marca no chão. */
function refreshIssues() {
  clearTimeout(issueTimer)
  if (issuesRevision === store.revision) return
  issuesRevision = store.revision
  currentIssues = Object.values(store.project.equipment).some(e => e.source === 'dwg') ? layoutIssues(store.project) : []
  view?.setIssues(currentIssues.map(i => i.position))
  const b = document.querySelector<HTMLElement>('[data-a="issues"]')
  if (b) b.textContent = `Pendências do layout (${currentIssues.length})…`
}

const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError'

async function showDwg(source: DxfSource, fileName: string, revision: number) {
  // se o projeto já tem equipamentos gerados do DWG, a malha mostra só o restante (estruturas, plataformas…)
  const hasDwgEquipment = Object.values(store.project.equipment).some((e) => e.source === 'dwg')
  markersOn = !hasDwgEquipment
  view!.setMarkers(markersOn)
  try {
    const r = await readDwg(source, hasDwgEquipment)
    if (revision === referenceRevision) showReference(r.flat, r.units.name, fileName, hasDwgEquipment)
  } catch (e) {
    if (!isAbort(e) && revision === referenceRevision) hintEl().textContent = `DWG do projeto não carregou: ${(e as Error).message}`
  } finally { await window.api.releaseDxf(source.id) }
}

const actions: Actions = {
  async save() {
    const prev = store.filePath
    try {
      const path = await window.api.save(prev, store.project)
      if (path) store.markSaved(path)
    } catch (e) { alert(`Não foi possível salvar: ${(e as Error).message}`) }
  },
  async saveAs() {
    try {
      const path = await window.api.saveAs(store.project)
      if (path) store.markSaved(path)
    } catch (e) { alert(`Não foi possível salvar: ${(e as Error).message}`) }
  },
  async open() {
    if (!confirmDiscard()) return
    try {
      const f = await window.api.open()
      if (f) enter(f.project, f.filePath)
    } catch (e) { alert(`Não foi possível abrir: ${(e as Error).message}`) }
  },
  async importJson() {
    let loading = new LoadingOverlay('Importar JSON', 'json', 300)
    try {
      const f = await loading.wait(window.api.importJson())
      if (!f) { loading.dispose(); return }
      await loading.checkpoint()
      const json = await loadJsonInWorker(f.text, loading.signal)
      loading.dispose() // scale/preview dialog needs to be interactive
      const res = await importDialog(f.fileName, json)
      if (!res || !res.equipment.length) return
      loading = new LoadingOverlay('Importar JSON', 'scene', 300)
      loading.update('scene', 0)
      await loading.checkpoint()
      loading.seal() // scene mutation is atomic; cancellation remains available up to this point
      const parent = store.targetGroup()
      const g = { id: crypto.randomUUID(), name: `Importado: ${f.fileName}`, kind: 'line' as const, hidden: false, locked: false, children: res.equipment.map((e) => e.id) }
      store.commit((p) => {
        p.groups[g.id] = g
        if (res.document) (p.ihmDocuments ??= {})[res.document.id] = res.document.value
        p.groups[parent.id].children.push(g.id)
        for (const e of res.equipment) p.equipment[e.id] = e
      })
      store.select(g.id)
      await loading.done()
    } catch (e) { if (isAbort(e)) loading.dispose(); else loading.fail(e) }
  },
  async importDwg() {
    const started=performance.now()
    const hint = document.querySelector<HTMLElement>('.hint')!
    let loading = new LoadingOverlay('Importar DWG / DXF', 'conversion')
    let source: DxfSource | undefined
    loading.update('conversion', 0, 'Escolha um arquivo DWG ou DXF.')
    try {
      const conversion = window.api.importDwg(loading.id).then(f => {
        if (f && !('error' in f)) {
          source = f.source
          if (loading.signal.aborted) void window.api.releaseDxf(source.id)
        }
        return f
      })
      const f = await loading.wait(conversion)
      if (!f) { loading.dispose(); return }
      if ('error' in f) throw new Error(f.error)
      ++referenceRevision
      const ext = await readDwg(f.source, false, loading, true)
      hint.textContent = ''
      if(ext.flat.summary?.is3D===false&&!ext.equipment.length){
        const s=ext.flat.summary
        loading.complete(`Este DWG contém apenas um desenho 2D. Abra um arquivo DWG com geometria 3D para importar o modelo. Arquivo analisado: ${(s.bytes/1048576).toFixed(1)} MiB de DXF; ${s.entitiesRead.toLocaleString('pt-BR')} entidades.`, 'Desenho 2D identificado')
        return
      }
      loading.dispose()
      const mode = await dwgModeDialog(f.fileName, ext)
      if (!mode) return
      loading = new LoadingOverlay('Montar DWG', ext.referenceReady || mode === 'edit' ? 'scene' : 'parse')
      loading.update(ext.referenceReady || mode === 'edit' ? 'scene' : 'parse', 0)
      await loading.checkpoint()
      const flat = ext.referenceReady ? (mode==='edit+ref'?withoutExtracted(ext.flat):ext.flat) : mode !== 'edit' ? (await readDwg(f.source, mode === 'edit+ref', loading)).flat : ext.flat
      loading.update('scene', 0)
      await loading.checkpoint()
      loading.seal()
      if (mode !== 'edit') {
        // com equipamentos gerados, os marcadores M/S só poluem a vista (ficam no menu DWG)
        markersOn = mode === 'ref'
        view!.setMarkers(markersOn)
        // no modo editável + malha, relê sem os blocos que viraram equipamentos
        showReference(flat, ext.units.name, f.fileName, mode === 'edit+ref')
        const data = await window.api.embedCad(f.sourcePath)
        setDwgResource({ id: crypto.randomUUID(), kind: 'dwg', relativePath: f.fileName, data })
        store.dirty = true
      }
      loading.update('scene', 0.5)
      await loading.checkpoint()
      if (mode !== 'ref') {
        const parent = store.targetGroup()
        const g = { id: crypto.randomUUID(), name: `DWG: ${f.fileName}`, kind: 'line' as const, hidden: false, locked: false, children: ext.equipment.map((e) => e.id) }
        store.commit((p) => {
          p.groups[g.id] = g
          p.groups[parent.id].children.push(g.id)
          for (const e of ext.equipment) p.equipment[e.id] = e
        })
        store.dockStrayMosaics() // mesa de camada da célula do DWG vai ao alcance do robô
        store.select(g.id)
        if (mode === 'edit') view!.frameContent()
        hint.textContent = `${ext.equipment.length} equipamentos gerados do DWG. Medidas vêm dos atributos do desenho; edite como quiser.`
        refreshIssues()
        if (currentIssues.length) queueMicrotask(() => hint.textContent += ` ${currentIssues.length} pendências marcadas no chão (menu DWG → Pendências).`)
      }
      if(flat.summary){
        const s=flat.summary,percent=s.entitiesRead?100*s.entitiesKept/s.entitiesRead:100
        const text=`${(s.bytes/1048576).toFixed(1)} MiB de DXF · ${s.entitiesRead.toLocaleString('pt-BR')} entidades lidas / ${s.entitiesKept.toLocaleString('pt-BR')} mantidas · ${s.triangles.toLocaleString('pt-BR')} triângulos · ${((performance.now()-started)/1000).toFixed(1)} s. ${ext.equipment.length} equipamentos, ${s.motors??0} motores e ${s.sensors??0} sensores; atributos completos.${s.simplified?` Referência simplificada (${percent.toFixed(1)}% das entidades gráficas).`:''}`
        hint.textContent=text;await loading.done()   // terminou bem: fecha sozinha; o resumo fica na barra de status
      }else await loading.done()
    } catch (e) {
      hint.textContent = ''
      if (isAbort(e)) loading.dispose(); else loading.fail(e)
    } finally { if (source) await window.api.releaseDxf(source.id) }
  },
  showIssues() {
    refreshIssues()
    issuesDialog(currentIssues, i => { store.select(i.equipmentId); view!.focusPoint(i.position) })
  },
  async importModel() {
    const hint = hintEl()
    let loading: LoadingOverlay | null = null
    try {
      const picked = await pickFile(MODEL_EXTENSIONS)
      if (!picked) return
      const file = picked.file
      loading = new LoadingOverlay('Importar modelo 3D', 'model')
      loading.update('model', undefined, `${file.name}: convertendo dentro do app (${(file.size / 1048576).toFixed(1)} MiB).`, file.size)
      const raw = await loading.wait(readModelFile(file, loading.signal))
      loading.dispose(); loading = null
      const zUp0 = defaultZUp(file.name)
      const choice = await modelDialog(file.name, { unitKnown: unitKnown(file.name), unit: guessUnit(file.name, rawSize(raw, zUp0)), zUp: zUp0,
        size: z => rawSize(raw, z).toArray() as [number, number, number] })
      if (!choice) return
      loading = new LoadingOverlay('Importar modelo 3D', 'scene')
      loading.update('scene', 0, 'Otimizando malhas e gravando no projeto.')
      await loading.checkpoint()
      const { object, warnings } = normalizeModel(raw, choice.unit, choice.zUp)
      const data = await bytesToDataUrl(await toGlb(object))
      const id = crypto.randomUUID()
      registerModel(id, object)
      const size = (object.userData.size as number[]).map(v => Math.max(0.01, Math.round(v * 1000) / 1000))
      const name = file.name.replace(/\.[^.]+$/, '')
      store.commit(p => { p.resources.push({ id, kind: 'model', relativePath: file.name, data }) })
      store.addPieces(name, [{ type: 'model', position: [0, 0, 0], yaw: 0, params: { length: size[0], height: size[1], width: size[2] },
        attributes: { MODEL: id, MODEL_FILE: file.name, MODEL_SIZE: size.join(',') } }], view!.spawnPoint())
      const tris = object.children.reduce((n, c) => n + (((c as import('three').Mesh).geometry.index?.count ?? 0) / 3), 0)
      const text = `${file.name}: ${size.map(v => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })).join(' × ')} m · ${Math.round(tris).toLocaleString('pt-BR')} triângulos.${warnings.length ? ' ' + warnings.join(' ') : ''}`
      hint.textContent = text
      await loading.done()   // terminou bem: fecha sozinha; o resumo fica na barra de status
    } catch (e) {
      if (isAbort(e)) loading?.dispose(); else if (loading) loading.fail(e); else alert(`Não foi possível importar: ${(e as Error).message}`)
    }
  },
  toggleLines() {
    linesOn = !linesOn
    view!.setReferenceLines(linesOn)
  },
  closeDwg() {
    ++referenceRevision
    view?.setReference(null)
    renderLayers()
    linesOn = false
    if (store.project.resources.some((r) => r.kind === 'dwg')) setDwgResource(null)
    document.querySelector<HTMLElement>('.hint')!.textContent = ''
  },
  checkAssociation() {
    const ref = view?.reference
    const eq = Object.values(store.project.equipment).filter((e) => e.tag)
    if (!ref) return void alert('Importe o DWG primeiro.')
    if (!eq.length) return void alert('Importe o JSON da IHM (com tags) primeiro.')
    const r = associateIhmDwg(eq, ref.inserts)
    associationReport(r, () => {
      store.commit((p) => {
        for (const m of r.matches) { const e = p.equipment[m.equipmentId]; if (e) e.position = [m.dwgPos[0], e.position[1], m.dwgPos[2]] }
      })
      document.querySelector<HTMLElement>('.hint')!.textContent = `${r.matches.length} equipamentos posicionados nos motores do DWG (Ctrl+Z desfaz).`
    })
  },
  toggleBuilding() {
    view!.setBuilding(!view!.buildingOn)
    return view!.buildingOn
  },
  toggleSim() {
    simOn = view!.setSimulation(!simOn) // simular não move nada: a mesa já fica no lugar certo na montagem
    view!.onSimStats = simOn ? (st, warn) => {
      // O primeiro aviso aparece por extenso: é ele que explica por que um robô/célula está parado.
      const manual = (st as { manual?: { placed: number; palletsClosed: number; discarded: number } }).manual, hasManual = Object.values(store.project.equipment).some(q => q.attributes?.MANUAL)
      if (view!.walking) return // caminhando, a barra mostra a dica da paletização manual
      hintEl().textContent = `Simulando: ${st.active} produtos circulando, ${st.delivered} entregues, ${st.blocked} parados` +
        (manual && hasManual ? ` · manual: ${manual.placed} paletizadas, ${manual.palletsClosed} paletes, ${manual.discarded} no fim` : '') +
        (warn.length ? ` · ⚠ ${warn[0]}${warn.length > 1 ? ` (+${warn.length - 1} avisos)` : ''}` : '')
      hintEl().title = warn.join(String.fromCharCode(10))
    } : null
    if (!simOn) hintEl().textContent = ''
    return simOn
  },
  walk() {
    if (!view!.walking) store.select(null) // contornos de seleção atrapalham a vista em 1ª pessoa
    view!.startWalk()
    const on = view!.walking
    app.classList.toggle('walking', on) // painéis laterais saem enquanto caminha
    hintEl().textContent = on ? 'Caminhando: mouse olha (ou arraste), WASD/setas andam, Shift corre, Esc sai. Você não atravessa esteiras nem paredes.' : ''
    return on
  },
  async exportIhmJson() {
    try {
      const path = await window.api.exportIhmJson(store.project)
      if (path) document.querySelector<HTMLElement>('.hint')!.textContent = `JSON IHM exportado: ${path}`
    } catch (e) { alert(`Não foi possível exportar o JSON IHM: ${(e as Error).message}`) }
  },
  async exportFactory() {
    const loading = new LoadingOverlay('Exportar Fábrica Virtual', 'export')
    loading.update('export', 0, 'Preparando a Fábrica Virtual.')
    try {
      const dir = await loading.wait(window.api.exportFactory(store.project, view!.buildingOn, loading.id))
      hintEl().textContent = !dir ? '' : dir.includes('aberta em') ? `Fábrica Virtual gerada em ${dir}. Para subir na Vercel, use a pasta (vercel.json incluso).` : `Fábrica Virtual baixada: ${dir}. Extraia e sirva por HTTP/HTTPS (veja LEIA-ME.txt).`
      if (dir) await loading.done(); else loading.dispose()
    } catch (e) {
      hintEl().textContent = ''
      if (isAbort(e)) loading.dispose(); else loading.fail(e)
    }
  },
  async openInBrowser() {
    hintEl().textContent = 'Gerando visualização para o navegador…'
    try {
      const glb = await view!.exportGlb()
      await window.api.openInBrowser(glb, store.project.name)
      hintEl().textContent = 'Visualização baixada para abrir no navegador.'
    } catch (e) {
      hintEl().textContent = ''
      alert(`Falha ao gerar a visualização: ${(e as Error).message}`)
    }
  },
  toggleMarkers() {
    markersOn = !markersOn
    view!.setMarkers(markersOn)
    return markersOn
  },
  toggleRefColors() {
    refOriginal = !refOriginal
    view!.setReferenceColors(refOriginal)
    return refOriginal
  },
  home() {
    if (store.dirty && !confirm('Há alterações não salvas neste projeto. Voltar ao início mesmo assim?')) return
    app.hidden = true
    showHome()
  }
}

/** Cópia de recuperação a cada 15 s quando há alterações; só marca como gravada após sucesso (falha tenta de novo). */
function startAutosave() {
  let last = '', busy = false
  setInterval(async () => {
    const snap = store.project.updatedAt
    if (!store.dirty || busy || snap === last) return
    busy = true
    try {
      await window.api.autosave(store.project, store.filePath)
      last = snap
    } catch {
      hintEl().textContent = 'Falha no salvamento automático; nova tentativa em 15 s.'
    } finally {
      busy = false
    }
  }, 15000)
}

/** Caminho abreviado: só as duas últimas pastas ("…\Documentos\Layouts"). */
const shortDir = (f: string) => {
  const parts = f.split(/[\\/]/).slice(0, -1)
  return parts.length > 3 ? `…\\${parts.slice(-2).join('\\')}` : parts.join('\\')
}
/** "Hoje, 14:32", "Ontem, 09:10" ou "3 de nov. de 2026". */
const when = (iso: string) => {
  const d = new Date(iso)
  if (isNaN(+d)) return ''
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(new Date()) - day(d)) / 864e5)
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return diff === 0 ? `Hoje, ${hm}` : diff === 1 ? `Ontem, ${hm}` : d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' })
}

let stopHero: (() => void) | null = null

async function showHome() {
  home.hidden = false
  const [recents, recovered] = await Promise.all([window.api.recents(), window.api.recover()])
  const recSub = recovered
    ? `${esc(recovered.project.name)} · ${esc(when(recovered.project.updatedAt))}`
    : 'Nenhuma sessão para recuperar'
  home.innerHTML = `
    <section class="hero" aria-label="Teknike Layout Manager">
      <canvas id="heroCanvas" aria-hidden="true"></canvas>
      <div class="hero-top"><img src="${logo}" alt="" width="28" height="28"><span>Teknike</span></div>
      <div class="hero-copy">
        <h1>Teknike<br>Layout Manager</h1>
        <p>Crie e visualize linhas industriais em 3D</p>
        <ul>
          <li>${icon('import')}DWG ou JSON da IHM viram modelo 3D editável</li>
          <li>${icon('box')}Esteiras, curvas e nórias com medidas reais</li>
          <li>${icon('play')}Fluxo de produtos simulado no próprio layout</li>
        </ul>
      </div>
    </section>
    <section class="start">
      <div class="home-bar"><button class="ghost" id="hOpts">${icon('settings')}Opções</button></div>
      <div class="start-body">
        <h2>Começar</h2>
        <div class="home-acts">
          <button class="action primary" id="hNew">${icon('plus', 18)}<span><b>Novo projeto</b><small>Comece um layout em branco ou importe DWG/JSON</small></span></button>
          <button class="action" id="hOpen">${icon('folderOpen', 18)}<span><b>Abrir projeto</b><small>Arquivo de projeto .l3d</small></span></button>
          <button class="action" id="hRec" ${recovered ? '' : 'disabled'}>${icon('history', 18)}<span><b>Recuperar sessão</b><small>${recSub}</small></span></button>
        </div>
        <h2 id="recT">Recentes</h2>
        ${recents.length
          ? `<ul class="rec-list" aria-labelledby="recT">${recents.map((r) => `<li><button class="rec" data-p="${encodeURIComponent(r.filePath)}" title="${esc(r.filePath)}">
              ${icon('file')}<span class="rec-nm">${esc(r.name)}</span><span class="rec-path">${esc(shortDir(r.filePath))}</span><span class="rec-date">${esc(when(r.openedAt))}</span></button></li>`).join('')}</ul>`
          : `<div class="empty">${icon('folder', 22)}<span><b>Nenhum projeto recente</b><br>Os projetos que você abrir ou salvar aparecem aqui.</span></div>`}
      </div>
    </section>`
  stopHero?.()
  stopHero = mountHero(document.getElementById('heroCanvas') as HTMLCanvasElement)
  document.getElementById('hNew')!.onclick = () => enter(newProject(), null)
  document.getElementById('hOpen')!.onclick = () => actions.open()
  document.getElementById('hOpts')!.onclick = () => openOptions()
  if (recovered) document.getElementById('hRec')!.onclick = () => enter(recovered.project, recovered.filePath)
  home.querySelectorAll<HTMLElement>('.rec[data-p]').forEach((r) => {
    r.onclick = async () => {
      const f = await window.api.openPath(decodeURIComponent(r.dataset.p!))
      if (f) enter(f.project, f.filePath)
    }
  })
}

const modelLoading = new LoadingOverlay('Modelos industriais', 'scene')
modelLoading.update('scene', 0, 'Carregando paletizadora, esteiras e Robopac.')
void loadIndustrialAssets().then(() => {
  modelLoading.dispose()
  // MCP: o Claude Code conecta neste editor (servidor local em mcp/server.mjs) e opera o layout. Só depois dos modelos industriais.
  startAgentBridge({
    store, view: () => view, actions, enter: (p, f) => enter(p, f), inEditor: () => !app.hidden && !!view,
    click: (selector) => document.querySelector<HTMLElement>(selector)?.click()
  })
  // empilhadeira do Jaíro: chega depois (8 MB); quando chegar, os veículos dele trocam o modelo provisório
  void loadJairo().then(() => store.refresh()).catch(() => {})
  return showHome()
}).catch(error => modelLoading.fail(error))

// Mantém o aviso do navegador ao sair com alterações não salvas.
let lastDirty = false
store.subscribe(() => { if (store.dirty !== lastDirty) { lastDirty = store.dirty; void window.api.setDirty(lastDirty) } })

// gancho para testes automáticos (capturas de tela)
Object.assign(window, { __l3d: { actions, store, newProject, enter, get view() { return view } } })
