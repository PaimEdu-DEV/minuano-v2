import type { IhmImportOptions, IhmImportResult } from '../import/ihmJson'
import type { JsonJob } from './jsonWorker'

export const loadJsonInWorker = (text: string, signal: AbortSignal) => run<unknown>({ kind: 'read', text }, signal)
export const loadIhmInWorker = (json: unknown, opts: IhmImportOptions, signal: AbortSignal) => run<IhmImportResult>({ kind: 'layout', json, opts }, signal)

function run<T>(job: JsonJob, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Importação cancelada', 'AbortError'))
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./jsonWorker.ts', import.meta.url), { type: 'module' })
    const clean = () => { worker.terminate(); signal.removeEventListener('abort', abort) }
    const abort = () => { clean(); reject(new DOMException('Importação cancelada', 'AbortError')) }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = event => {
      clean()
      if (event.data.ok) resolve(event.data.value)
      else reject(new Error(event.data.error))
    }
    worker.onerror = event => { event.preventDefault(); clean(); reject(new Error(event.message || 'Falha ao ler JSON')) }
    worker.onmessageerror = () => { clean(); reject(new Error('Falha ao transferir JSON')) }
    try { worker.postMessage(job) } catch (error) { clean(); reject(error) }
  })
}
