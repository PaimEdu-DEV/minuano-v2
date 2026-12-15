import type { DwgProgress } from './dxfWorker'

type Stage = DwgProgress['stage'] | 'conversion' | 'scene' | 'json' | 'export' | 'model'
const labels: Record<Stage, string> = { conversion: 'Convertendo DWG com LibreDWG', parse: 'Lendo o DXF',
  extract: 'Extraindo equipamentos', simplify: 'Otimizando a referência', flatten: 'Preparando a geometria', scene: 'Montando a cena', json: 'Lendo o JSON', export: 'Exportando a Fábrica Virtual', model: 'Convertendo o modelo 3D' }
// DWG: LibreDWG 25%, leitura 40%, extração 10%, geometria 10%, cena 15%.
const weights: Record<Stage, [number, number]> = { conversion: [0, 25], parse: [25, 40], extract: [65, 10], simplify: [75,5], flatten: [80, 5], scene: [85, 15], json: [0, 70], export: [0, 100], model: [0, 85] }
export const weightedProgress = (stage: Stage, fraction: number) => {
  const [start, size] = weights[stage]
  return start + size * Math.max(0, Math.min(1, fraction))
}

/** LibreDWG exposes no progress. This is explicitly an estimate, never completion. */
export const conversionEstimate = (seconds: number, bytes = 0) => Math.min(0.95, 1 - Math.exp(-seconds / (5 + bytes / 1048576 * 0.7)))

export class LoadingOverlay {
  readonly id = crypto.randomUUID()
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private root = document.createElement('div')
  private title: HTMLElement
  private stageText: HTMLElement
  private detail: HTMLElement
  private percent: HTMLElement
  private fill: HTMLElement
  private track: HTMLElement
  private elapsed: HTMLElement
  private button: HTMLButtonElement
  private stage: Stage
  private fraction: number | undefined
  private fileBytes = 0
  private started = performance.now()
  private stageStarted = this.started
  private timer: ReturnType<typeof setInterval>
  private delayed: ReturnType<typeof setTimeout>
  private unsubscribe: () => void
  private disposed = false
  private failed = false
  private inert = new Map<HTMLElement, boolean>()
  private previous = document.activeElement as HTMLElement | null

  constructor(title: string, stage: Stage, delay = 0) {
    this.stage = stage
    this.root.className = 'scrim loading-overlay'
    this.root.innerHTML = `<section class="dialog loading-dialog" role="dialog" aria-modal="true" aria-labelledby="loading-title">
      <h3 id="loading-title"></h3><div class="loading-status"><span class="loading-stage" role="status" aria-live="polite"></span><b class="loading-percent"></b></div>
      <div class="loading-track" role="progressbar" aria-label="Progresso da operação" aria-valuemin="0" aria-valuemax="100"><div class="loading-fill"></div></div>
      <p class="loading-detail mut"></p><p class="loading-elapsed mut"></p><div class="dialog-actions"><button type="button">Cancelar</button></div></section>`
    const el = <T extends HTMLElement>(selector: string) => this.root.querySelector<T>(selector)!
    this.title = el('#loading-title'); this.title.textContent = title
    this.stageText = el('.loading-stage'); this.detail = el('.loading-detail'); this.percent = el('.loading-percent')
    this.track = el('.loading-track'); this.fill = el('.loading-fill'); this.elapsed = el('.loading-elapsed'); this.button = el('button')
    this.button.onclick = () => { if (this.failed) this.dispose(); else this.cancel() }
    this.unsubscribe = window.api.onOperationProgress(p => {
      if (p.id !== this.id || this.signal.aborted) return
      this.update(p.stage, p.fraction, p.message, p.fileBytes)
    })
    this.timer = setInterval(() => this.render(), 200)
    this.delayed = setTimeout(() => this.show(), delay)
    this.render()
    if (!delay) this.show()
  }
  private keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); this.button.click() }
    else if (event.key === 'Tab') { event.preventDefault(); this.button.focus() }
    else event.stopPropagation() // editor shortcuts never run behind a modal
  }
  private show() {
    if (this.disposed || this.root.isConnected) return
    document.querySelectorAll<HTMLElement>('#app,#home').forEach(el => { this.inert.set(el, el.inert); el.inert = true })
    document.body.appendChild(this.root); document.addEventListener('keydown', this.keydown, true); this.button.focus()
  }
  private render() {
    if (this.disposed || this.failed) return
    const seconds = (performance.now() - this.started) / 1000
    const estimated = this.stage === 'conversion' && this.fraction === undefined
    const fraction = estimated ? conversionEstimate((performance.now() - this.stageStarted) / 1000, this.fileBytes) : this.fraction ?? 0
    const value = weightedProgress(this.stage, fraction)
    if (this.root.dataset.stage !== this.stage) this.root.dataset.stage = this.stage
    if (this.stageText.textContent !== labels[this.stage]) this.stageText.textContent = labels[this.stage]
    this.percent.textContent = `${Math.floor(value)}%${estimated ? ' estimado' : ''}`
    this.fill.style.width = `${value}%`
    this.track.classList.toggle('is-estimated', estimated || this.fraction === undefined)
    this.track.setAttribute('aria-valuenow', String(Math.floor(value)))
    this.track.setAttribute('aria-valuetext', this.percent.textContent)
    this.elapsed.textContent = `Tempo decorrido: ${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
    if (estimated) this.detail.textContent = `${this.fileBytes ? `${(this.fileBytes / 1048576).toFixed(1)} MB · ` : ''}O conversor não informa progresso; estimativa por tempo e tamanho. Ao cancelar, o resultado será ignorado.`
  }
  update(stage: Stage, fraction?: number, message?: string, fileBytes?: number) {
    this.signal.throwIfAborted()
    if (this.disposed) return
    if (stage !== this.stage) { this.stageStarted = performance.now(); this.detail.textContent = '' }
    this.stage = stage; this.fraction = fraction
    if (fileBytes !== undefined) { this.fileBytes = fileBytes; this.stageStarted = performance.now() }
    if (message) this.detail.textContent = message
    this.render()
  }
  worker = (progress: DwgProgress) => {
    const detail = progress.total === undefined ? undefined : `${((progress.processed ?? 0) / 1048576).toFixed(1)} / ${(progress.total / 1048576).toFixed(1)} MB · ${(progress.lines ?? 0).toLocaleString('pt-BR')} linhas`
    this.update(progress.stage, progress.fraction, [detail,progress.message].filter(Boolean).join(' · ') || undefined)
  }
  async checkpoint() {
    this.signal.throwIfAborted()
    await new Promise(resolve => setTimeout(resolve, 32)) // give paint/cancel a turn before heavy scene work
    this.signal.throwIfAborted()
  }
  wait<T>(promise: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException('Operação cancelada', 'AbortError'))
      if (this.signal.aborted) { promise.catch(() => {}); abort(); return }
      this.signal.addEventListener('abort', abort, { once: true })
      promise.then(resolve, reject).finally(() => this.signal.removeEventListener('abort', abort))
    })
  }
  cancel() {
    if (this.button.disabled) return
    this.controller.abort()
    void window.api.cancelOperation(this.id).catch(() => {})
    this.dispose()
  }
  fail(error: unknown) {
    if (this.signal.aborted) return
    if (this.disposed) { new LoadingOverlay(this.title.textContent ?? 'Carregamento', this.stage).fail(error); return }
    this.failed = true; clearInterval(this.timer); clearTimeout(this.delayed)
    this.root.dataset.state = 'error'; this.stageText.textContent = 'Não foi possível concluir'
    this.detail.textContent = error instanceof Error ? error.message : String(error)
    this.detail.setAttribute('role', 'alert'); this.percent.textContent = ''; this.track.hidden = true
    this.button.disabled = false; this.button.textContent = 'Fechar'; this.show()
  }
  seal() { this.button.disabled = true; this.button.textContent = 'Concluindo…' }
  complete(message: string, heading = 'Importação concluída') {
    this.failed=true;clearInterval(this.timer);clearTimeout(this.delayed)
    this.stageText.textContent=heading;this.percent.textContent='100%';this.fill.style.width='100%'
    this.track.classList.remove('is-estimated');this.track.setAttribute('aria-valuenow','100')
    this.detail.textContent=message;this.button.disabled=false;this.button.textContent='Fechar';this.show()
  }
  async done() {
    this.update(this.stage === 'export' ? 'export' : 'scene', 1)
    await this.checkpoint(); this.dispose()
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true; clearTimeout(this.delayed); clearInterval(this.timer); this.unsubscribe()
    const wasShown = this.root.isConnected
    this.root.remove(); document.removeEventListener('keydown', this.keydown, true)
    for (const [el, value] of this.inert) el.inert = value
    this.inert.clear(); if (wasShown) this.previous?.focus()
  }
}
