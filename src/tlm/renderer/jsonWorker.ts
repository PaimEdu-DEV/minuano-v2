import { parseIhmLayout, type IhmImportOptions } from '../import/ihmJson'
export type JsonJob = { kind: 'read'; text: string } | { kind: 'layout'; json: unknown; opts: IhmImportOptions }
// Parsing and SVG geometry run away from the UI so the 300ms delay can fire.
if (typeof document === 'undefined' && typeof self !== 'undefined') {
  const scope = self as unknown as { onmessage: (event: MessageEvent<JsonJob>) => void; postMessage: (value: unknown) => void }
  scope.onmessage = event => {
    try {
      const job = event.data
      scope.postMessage({ ok: true, value: job.kind === 'read' ? JSON.parse(job.text) : parseIhmLayout(job.json, job.opts) })
    } catch (error) { scope.postMessage({ ok: false, error: error instanceof SyntaxError ? 'Arquivo JSON inválido. Verifique o formato e tente novamente.' : (error as Error).message }) }
  }
}
export {}
