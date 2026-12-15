import type { DwgInput, DwgLoadOptions, DwgLoadResult, DwgProgress, DwgWorkerReply } from './dxfWorker'

/** O leitor de DWG não abriu: quase sempre a aba ficou aberta durante uma atualização do app. */
export const STALE_APP = 'Não consegui abrir o leitor de DWG. O Layout Manager foi atualizado com esta aba aberta: recarregue a página (F5) e importe de novo.'

export type { DwgLoadOptions, DwgLoadResult } from './dxfWorker'

let active: { cancel: () => void } | null = null

/** Latest request wins. A new call terminates the old worker immediately, freeing
 * its parse/flatten buffers and rejecting the previous Promise with AbortError.
 * Callers should ignore AbortError and show other failures. No heavy parsing code
 * is imported into this window module; Vite bundles the worker separately.
 */
export async function loadDwgInWorker(text: DwgInput, opts: DwgLoadOptions, control: {
  signal?: AbortSignal; onProgress?: (progress: DwgProgress) => void
} = {}): Promise<DwgLoadResult> {
  active?.cancel()
  if (control.signal?.aborted) throw new DOMException('Importação cancelada', 'AbortError')
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      // Keep literal URL and options inline for Vite's worker transform.
      worker = new Worker(new URL('./dxfWorker.ts', import.meta.url), { type: 'module' })
    } catch (error) { reject(error); return }
    let settled = false
    const cleanup = () => {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
      control.signal?.removeEventListener('abort', abort)
      if (active === current) active = null
    }
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const current = { cancel: () => fail(new DOMException('Importação DWG substituída por uma nova solicitação', 'AbortError')) }
    const abort = () => fail(new DOMException('Importação cancelada', 'AbortError'))
    active = current
    control.signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = (event: MessageEvent<DwgWorkerReply>) => {
      if (settled) return
      const reply = event.data
      if (reply && 'type' in reply && reply.type === 'read') {
        if (typeof text !== 'object' || !('id' in text)) { fail(new Error('Fonte DXF inválida')); return }
        void window.api.readDxfChunk(text.id, reply.offset, reply.length).then(bytes => {
          if (settled) return
          const owned = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()
          worker.postMessage({ type: 'chunk', bytes: owned }, [owned.buffer])
        }).catch(error => { if (!settled) fail(error) })
        return
      }
      if (reply && 'type' in reply && reply.type === 'progress') {
        try { control.onProgress?.(reply.progress) } catch (error) { fail(error) }
        return
      }
      if (!reply || !('ok' in reply) || typeof reply.ok !== 'boolean') { fail(new Error('Resposta DXF inválida')); return }
      if (!reply.ok) {
        const error = new Error(reply.error.message)
        error.name = reply.error.name
        fail(error)
        return
      }
      settled = true
      cleanup()
      resolve(reply.result)
    }
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault()
      // sem mensagem = o script do worker nem carregou (em geral: o app foi atualizado com esta aba aberta)
      fail(new Error(event.message || STALE_APP))
    }
    worker.onmessageerror = () => fail(new Error('Falha ao transferir resultado DXF'))
    try { worker.postMessage({ text, opts }) } catch (error) { fail(error) }
  })
}
