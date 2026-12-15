import { migrate } from '../shared/projectValidation'
import type { Project } from '../shared/model'
import type { ProjectFile, RecentEntry } from '../shared/api'
import { BrowserStorage } from './browserStorage'
import { pickFile, saveFile, type FileHandle } from './files'

export function parseProject(text: string): Project {
  const data = JSON.parse(text)
  return migrate(data?.formatVersion, data)
}
type Entry = ProjectFile & { handle?: FileHandle; openedAt: string }
export class ProjectFiles {
  constructor(private storage: Pick<BrowserStorage, 'get' | 'set'> = new BrowserStorage()) {}
  private handles = new Map<string, FileHandle>()
  private pending: Promise<unknown> = Promise.resolve()
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const task = this.pending.then(work); this.pending = task.catch(() => {}); return task
  }
  private async remember(filePath: string, project: Project, handle?: FileHandle) {
    const entries = await this.storage.get<Entry[]>('recents') ?? []
    await this.storage.set('recents', [{ filePath, project, handle, openedAt: new Date().toISOString() },
      ...entries.filter(e => e.filePath !== filePath)].slice(0, 10))
  }
  async open(): Promise<ProjectFile | null> {
    const selected = await pickFile(['.l3d'])
    if (!selected) return null
    const project = parseProject(await selected.file.text())
    const filePath = selected.file.name
    if (selected.handle) this.handles.set(filePath, selected.handle)
    await this.serial(() => this.remember(filePath, project, selected.handle))
    return { filePath, project }
  }
  async openPath(filePath: string): Promise<ProjectFile | null> {
    const entry = (await this.storage.get<Entry[]>('recents'))?.find(e => e.filePath === filePath)
    if (!entry) return this.open()
    if (entry.handle) {
      if (await entry.handle.requestPermission?.({ mode: 'read' }) === 'denied') return this.open()
      const project = parseProject(await (await entry.handle.getFile()).text())
      this.handles.set(filePath, entry.handle)
      await this.serial(() => this.remember(filePath, project, entry.handle))
      return { filePath, project }
    }
    return { filePath, project: migrate(entry.project.formatVersion, entry.project) }
  }
  async save(filePath: string | null, project: Project): Promise<string | null> {
    // Invoke picker before any IndexedDB await: preserve transient user activation.
    const valid = parseProject(JSON.stringify(project))
    const result = await saveFile(filePath ?? `${project.name.replace(/[<>:"/\\|?*]/g, '-') || 'Projeto'}.l3d`, JSON.stringify(valid, null, 2), filePath ? this.handles.get(filePath) : undefined)
    if (!result) return null
    if (result.handle) this.handles.set(result.name, result.handle)
    await this.serial(async () => {
      await this.remember(result.name, valid, result.handle)
      await this.storage.set('recovery', undefined)
    })
    return result.name
  }
  async recents(): Promise<RecentEntry[]> {
    return (await this.storage.get<Entry[]>('recents') ?? []).map(e => ({ filePath: e.filePath, name: e.project.name, openedAt: e.openedAt }))
  }
  autosave(project: Project, filePath: string | null) {
    const snapshot = parseProject(JSON.stringify(project))
    return this.serial(() => this.storage.set('recovery', { project: snapshot, filePath: filePath ?? '' }))
  }
  async recover(): Promise<ProjectFile | null> {
    await this.pending
    const value = await this.storage.get<ProjectFile>('recovery')
    return value ? { filePath: value.filePath, project: migrate(value.project.formatVersion, value.project) } : null
  }
}
