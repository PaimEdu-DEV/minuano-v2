/** Small structural types keep File System Access optional in every browser. */
export interface FileHandle {
  name: string
  getFile(): Promise<File>
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>
  requestPermission?(options: { mode: 'read' | 'readwrite' }): Promise<string>
}
type Pickers = {
  showOpenFilePicker?: (options: unknown) => Promise<FileHandle[]>
  showSaveFilePicker?: (options: unknown) => Promise<FileHandle>
}
export const cancelled = (error: unknown) => (error as Error)?.name === 'AbortError'
const types = (extensions: string[]) => [{ description: 'Arquivo Teknike', accept: { 'application/octet-stream': extensions } }]

export async function pickFile(extensions: string[]): Promise<{ file: File; handle?: FileHandle } | null> {
  const picker = (window as unknown as Pickers).showOpenFilePicker
  if (picker) {
    try {
      const [handle] = await picker.call(window, { multiple: false, types: types(extensions) })
      return { file: await handle.getFile(), handle }
    } catch (error) { if (cancelled(error)) return null; throw error }
  }
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'; input.accept = extensions.join(','); input.hidden = true
    const finish = (file?: File) => { input.remove(); resolve(file ? { file } : null) }
    input.onchange = () => finish(input.files?.[0])
    input.addEventListener('cancel', () => finish(), { once: true })
    document.body.append(input); input.click()
  })
}

export function download(data: Blob, name: string): string {
  const url = URL.createObjectURL(data), link = document.createElement('a')
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return name
}

export async function saveFile(name: string, data: Blob | string, existing?: FileHandle): Promise<{ name: string; handle?: FileHandle } | null> {
  let handle = existing
  if (!handle && (window as unknown as Pickers).showSaveFilePicker) {
    try { handle = await (window as unknown as Pickers).showSaveFilePicker!({ suggestedName: name, types: types([`.${name.split('.').pop()}`]) }) }
    catch (error) { if (cancelled(error)) return null; throw error }
  }
  if (handle) {
    const writer = await handle.createWritable()
    try { await writer.write(data); await writer.close() }
    catch (error) { await writer.abort().catch(() => {}); throw error }
    return { name: handle.name, handle }
  }
  return { name: download(typeof data === 'string' ? new Blob([data], { type: 'application/json' }) : data, name) }
}
