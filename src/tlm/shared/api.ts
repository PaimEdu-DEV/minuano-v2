import type { Project } from './model'

export type Appearance = 'light' | 'dark' | 'system'
export interface AppearanceState { appearance: Appearance; dark: boolean }
export interface DxfSource { id: string; byteLength: number; format?: 'dwg' | 'dxf' }
export interface OperationProgress {
  id: string; stage: 'conversion' | 'export'; fraction?: number; fileBytes?: number; message?: string
}
export const isAppearance = (value: unknown): value is Appearance => value === 'light' || value === 'dark' || value === 'system'

export interface ProjectFile { filePath: string; project: Project }
export interface RecentEntry { filePath: string; name: string; openedAt: string }

// Browser services. No IPC or privileged runtime.
export interface Api {
  initialAppearance: AppearanceState
  getAppearance(): Promise<AppearanceState>
  setAppearance(appearance: Appearance): Promise<AppearanceState>
  onAppearanceChange(callback: (state: AppearanceState) => void): () => void
  open(): Promise<ProjectFile | null>
  openPath(filePath: string): Promise<ProjectFile | null>
  save(filePath: string | null, project: Project): Promise<string | null> // retorna filePath
  saveAs(project: Project): Promise<string | null>
  recents(): Promise<RecentEntry[]>
  autosave(project: Project, filePath: string | null): Promise<void>
  recover(): Promise<ProjectFile | null>
  importDwg(operationId?: string): Promise<{ fileName: string; source: DxfSource; sourcePath: string } | { error: string } | null>
  readDxfChunk(id: string, offset: number, length: number): Promise<Uint8Array>
  releaseDxf(id: string): Promise<void>
  onOperationProgress(callback: (progress: OperationProgress) => void): () => void
  cancelOperation(operationId: string): Promise<void>
  embedCad(sourceId: string): Promise<string>
  loadCadResource(resource: Project['resources'][number]): Promise<{ fileName: string; source: DxfSource } | { error: string }>
  /** Baixa visualizador HTML com GLB embutido para abrir no navegador. */
  openInBrowser(glb: ArrayBuffer, title: string): Promise<string>
  /** Baixa ZIP com player web e cenário. */
  exportFactory(project: Project, building: boolean, operationId?: string): Promise<string | null>
  exportIhmJson(project: Project): Promise<string | null>
  /** Avisa o navegador se há alterações não salvas (confirmação ao fechar a janela). */
  setDirty(dirty: boolean): Promise<void>
  importJson(): Promise<{ fileName: string; text: string } | null> // diálogo + leitura do JSON da IHM
}
