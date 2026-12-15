import { getAppearance, initTheme, onThemeChange, setAppearance, type Appearance } from './theme'

let opened: HTMLDivElement | null = null
/** Uses the UI_CONTRACT markup; styling belongs to Claude's styles.css. */
export function openOptions(): void {
  if (opened) { opened.querySelector<HTMLInputElement>('input:checked')?.focus(); return }
  const previous = document.activeElement as HTMLElement | null
  const scrim = document.createElement('div')
  opened = scrim; scrim.className = 'scrim'
  scrim.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="appearance-title">
    <h3 id="appearance-title">Opções</h3><h4 id="appearance-label">Aparência</h4>
    <div class="seg" role="radiogroup" aria-labelledby="appearance-label">
      <label><input type="radio" name="appearance" value="light"><span>Claro</span></label>
      <label><input type="radio" name="appearance" value="dark"><span>Escuro</span></label>
      <label><input type="radio" name="appearance" value="system"><span>Seguir sistema</span></label>
    </div><p class="mut">A alteração é aplicada imediatamente.</p><p role="status" aria-live="polite"></p>
    <div class="dialog-actions"><button type="button">Fechar</button></div></div>`
  document.body.appendChild(scrim)
  const refresh = () => {
    scrim.querySelectorAll<HTMLInputElement>('input').forEach(input => { input.checked = input.value === getAppearance() })
  }
  const unsubscribe = onThemeChange(refresh)
  const close = () => { unsubscribe(); scrim.remove(); opened = null; document.removeEventListener('keydown', keydown, true); previous?.focus() }
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    if (event.key === 'Tab') {
      const radio = scrim.querySelector<HTMLInputElement>('input:checked')!, button = scrim.querySelector<HTMLButtonElement>('button')!
      if (event.shiftKey && document.activeElement === radio) { event.preventDefault(); button.focus() }
      else if (!event.shiftKey && document.activeElement === button) { event.preventDefault(); radio.focus() }
    }
  }
  document.addEventListener('keydown', keydown, true)
  scrim.querySelector('button')!.onclick = close
  scrim.addEventListener('change', event => {
    const input = event.target as HTMLInputElement
    if (input.name !== 'appearance') return
    const status = scrim.querySelector<HTMLElement>('[role=status]')!
    status.textContent = ''
    void setAppearance(input.value as Appearance).catch(() => { status.textContent = 'Não foi possível salvar a aparência. Tente novamente.'; refresh() })
  })
  void initTheme().then(refresh)
  refresh(); scrim.querySelector<HTMLInputElement>('input:checked')?.focus()
}
