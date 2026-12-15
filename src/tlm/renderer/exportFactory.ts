import { zipSync, strToU8 } from 'fflate'
import type { Project } from '../shared/model'
import { parseScenario } from '../player/scenario'

export async function factoryArchive(project: Project, building: boolean, control: {
  signal?: AbortSignal; onProgress?: (fraction: number, message: string) => void
} = {}): Promise<Blob> {
  const scenario = parseScenario({ formatVersion: 1, project, building })
  const root = new URL('./player/', location.href)
  const response = await fetch(new URL('offline-manifest.json', root), { signal: control.signal })
  if (!response.ok) throw new Error('Player não compilado. Execute npm run build antes de exportar.')
  const manifest: { files: string[] } = await response.json()
  const files: Record<string, Uint8Array> = { 'scenario.json': strToU8(JSON.stringify(scenario)) }
  const assets = [...new Set([...manifest.files.filter(f => f !== 'scenario.json'), 'offline-manifest.json'])]
  for (let i = 0; i < assets.length; i++) {
    control.signal?.throwIfAborted()
    const name = assets[i]
    if (name.startsWith('/') || name.split('/').includes('..') || new URL(name, root).origin !== root.origin) throw new Error('Caminho inválido no pacote do player')
    const asset = await fetch(new URL(name, root), { signal: control.signal })
    if (!asset.ok) throw new Error(`Arquivo do player ausente: ${name}`)
    files[name] = new Uint8Array(await asset.arrayBuffer())
    control.onProgress?.((i + 1) / assets.length * 0.95, 'Empacotando player e controles VR')
  }
  control.signal?.throwIfAborted()
  // Stored ZIP avoids blocking compression of already compressed GLB/JS assets.
  return new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}
