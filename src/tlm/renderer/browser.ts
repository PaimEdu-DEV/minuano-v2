import { isAppearance, type Api, type Appearance, type AppearanceState, type OperationProgress } from '../shared/api'
import { ProjectFiles } from './projectFiles'
import type { Project } from '../shared/model'
import { download, pickFile, saveFile } from './files'
import { factoryArchive } from './exportFactory'
import { exportIhmJson } from '../import/ihmExport'
import { migrate } from '../shared/projectValidation'
import { viewerHtml, viewerRuntime } from './viewer'

const projects = new ProjectFiles()
const sources = new Map<string, Blob>()
const operations = new Map<string, AbortController>()
const progressListeners = new Set<(value: OperationProgress) => void>()
const appearanceListeners = new Set<(value: AppearanceState) => void>()
let appearance: Appearance = 'light', dirty = false
try { const saved = localStorage.getItem('teknike.appearance'); if (isAppearance(saved)) appearance = saved } catch {}
const state = (): AppearanceState => ({ appearance, dark: appearance === 'dark' || (appearance === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) })
document.documentElement.dataset.theme = state().dark ? 'dark' : 'light'
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { for (const fn of appearanceListeners) fn(state()) })
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = '' } })
const source = (blob: Blob, name: string) => {
  const id = crypto.randomUUID(); sources.set(id, blob)
  return { id, byteLength: blob.size, format: /\.dwg$/i.test(name) ? 'dwg' as const : 'dxf' as const }
}
const api: Api = {
  initialAppearance: state(), getAppearance: async () => state(),
  async setAppearance(value) {
    if (!isAppearance(value)) throw new Error('Aparência inválida')
    localStorage.setItem('teknike.appearance', value); appearance = value
    for (const fn of appearanceListeners) fn(state())
    return state()
  },
  onAppearanceChange(fn) { appearanceListeners.add(fn); return () => { appearanceListeners.delete(fn) } },
  open: () => projects.open(), openPath: path => projects.openPath(path),
  save: (path, project) => projects.save(path, project), saveAs: project => projects.save(null, project),
  recents: () => projects.recents(), autosave: (project, path) => projects.autosave(project, path), recover: () => projects.recover(),
  async importJson() {
    const selected = await pickFile(['.json'])
    return selected ? { fileName: selected.file.name, text: await selected.file.text() } : null
  },
  async importDwg() {
    const selected = await pickFile(['.dwg', '.dxf'])
    if (!selected) return null
    const ref = source(selected.file, selected.file.name)
    return { fileName: selected.file.name, source: ref, sourcePath: ref.id }
  },
  async readDxfChunk(id, offset, length) {
    const blob = sources.get(id)
    if (!blob) throw new Error('Fonte CAD não disponível')
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > 524288) throw new Error('Intervalo CAD inválido')
    return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
  },
  async releaseDxf(id) { sources.delete(id) },
  async embedCad(id) {
    const blob = sources.get(id)
    if (!blob) throw new Error('Fonte CAD não disponível')
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  },
  async loadCadResource(resource) {
    if (!resource.data) return { error: 'Referência externa de projeto antigo: importe o DWG/DXF novamente e salve para incorporá-lo.' }
    if (!/^data:[^,]*;base64,/.test(resource.data)) return { error: 'Recurso CAD inválido' }
    const blob = await (await fetch(resource.data)).blob()
    return { fileName: resource.relativePath, source: source(blob, resource.relativePath) }
  },
  onOperationProgress(fn) { progressListeners.add(fn); return () => { progressListeners.delete(fn) } },
  async cancelOperation(id) { operations.get(id)?.abort() },
  async setDirty(value) { dirty = value },
  async exportIhmJson(project) {
    const text = JSON.stringify(exportIhmJson(migrate(project.formatVersion, project)), null, 2)
    return (await saveFile('LayoutEsteiras.json', text))?.name ?? null
  },
  async exportFactory(project, building, id = '') {
    // TLM aberto pelo atalho do PC: o servidor local gera a pasta em Documentos no casco da Vibra e abre a prévia
    const local = await exportVibra(project, building, id)
    if (local) return local
    const controller = new AbortController(); operations.set(id, controller)
    try {
      const blob = await factoryArchive(project, building, { signal: controller.signal, onProgress: (fraction, message) => {
        for (const fn of progressListeners) fn({ id, stage: 'export', fraction, message })
      } })
      controller.signal.throwIfAborted()
      return download(blob, `${project.name.replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'fabrica'}.zip`)
    } finally { operations.delete(id) }
  },
  async openInBrowser(glb, title) {
    return download(new Blob([viewerHtml(glb, title, await viewerRuntime())], { type: 'text/html' }), `${title.replace(/[<>:"/\\|?*]/g, '-') || 'layout'}.html`)
  }
}
/** Exportação de um clique (servidor local do TLM). null = servidor sem essa rota (ex.: site hospedado): usa o ZIP. */
async function exportVibra(project: Project, building: boolean, id: string): Promise<string | null> {
  const emit = (fraction: number, message: string) => { for (const fn of progressListeners) fn({ id, stage: 'export', fraction, message }) }
  if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return null
  emit(0.1, 'Gerando a Fábrica Virtual em Documentos (casco Vibra + este layout)…')
  let r: Response
  try { r = await fetch('/api/export-vibra', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, building }) }) }
  catch { return null }
  if (r.status === 404 || r.status === 405) return null
  const out = await r.json()
  if (!r.ok) throw new Error(out.error ?? 'Falha ao exportar')
  emit(1, 'Pronto')
  window.open(out.url, '_blank')
  return `${out.dir} · aberta em ${out.url}`
}
window.api = api
