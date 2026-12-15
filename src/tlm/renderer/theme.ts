import { isAppearance, type Appearance, type AppearanceState } from '../shared/api'
export type { Appearance } from '../shared/api'

let appearance: Appearance = 'light', dark = false, initialized = false, revision = 0, writes = 0
let ready: Promise<void> | undefined
const listeners = new Set<(dark: boolean) => void>()
let media: MediaQueryList | undefined

export const resolveDark = (value: Appearance, systemDark: boolean) => value === 'dark' || (value === 'system' && systemDark)
function apply(state: AppearanceState) {
  const changed = appearance !== state.appearance || dark !== state.dark
  appearance = state.appearance; dark = state.dark
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (changed) for (const callback of listeners) callback(dark)
}
export function initTheme(): Promise<void> {
  if (initialized) return ready!
  initialized = true
  media = window.matchMedia?.('(prefers-color-scheme: dark)')
  const api = window.api, initial = api?.initialAppearance
  apply(initial ?? { appearance: 'light', dark: false })
  media?.addEventListener('change', event => {
    if (appearance === 'system') apply({ appearance, dark: event.matches })
  })
  api?.onAppearanceChange(state => { if (!writes) apply(state) })
  const version = revision
  ready = api?.getAppearance().then(state => { if (version === revision) apply(state) }).catch(error => {
    console.warn('Não foi possível ler a preferência de aparência', error)
  }) ?? Promise.resolve()
  return ready
}
export function getAppearance(): Appearance { void initTheme(); return appearance }
export async function setAppearance(value: Appearance): Promise<void> {
  if (!isAppearance(value)) throw new Error('Aparência inválida')
  void initTheme()
  const before = { appearance, dark }, version = ++revision
  apply({ appearance: value, dark: resolveDark(value, media?.matches ?? false) })
  writes++
  try {
    const state = await window.api?.setAppearance(value)
    if (version === revision && state) apply(state)
  } catch (error) {
    if (version === revision) apply(before)
    throw error
  } finally { writes-- }
}
export function onThemeChange(callback: (dark: boolean) => void): () => void {
  void initTheme(); listeners.add(callback); callback(dark)
  return () => { listeners.delete(callback) }
}
if (typeof window !== 'undefined' && typeof document !== 'undefined') void initTheme()
