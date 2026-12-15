// Tipo de caixa de cada origem (Equipment.attributes.BOX_TYPE): 'normal' (a caixa da linha, padrão), 'frigo' (caixa
// frigorífica: mesmas medidas da caixa do Vibra, 600 × 400 × 150 mm) ou o id de uma caixa personalizada salva no
// projeto (Project.boxTypes), que qualquer origem pode reusar.
import type { BoxType, Equipment, Project } from './model'

export const FRIGO_SIZE: [number, number, number] = [0.6, 0.4, 0.15]
/** Limites da caixa personalizada (m), por eixo: comprimento, largura, altura. Fora disso a caixa não cabe nas
 * esteiras / no robô e bagunça a simulação. */
export const BOX_LIMITS: [number, number][] = [[0.1, 1.2], [0.1, 0.8], [0.1, 0.8]]

export const boxTypes = (p: Project): BoxType[] => (Array.isArray(p.boxTypes) ? p.boxTypes : [])

/** Caixa que a origem gera: null = a normal da linha; senão a chave do SKU e as medidas (m: comprimento, largura, altura). */
export function originBox(p: Project, e: Equipment): { key: string; size: [number, number, number]; label: string } | null {
  const t = e.attributes?.BOX_TYPE
  if (!t || t === 'normal') return null
  if (t === 'frigo') return { key: 'BOX-FRIGO', size: FRIGO_SIZE, label: 'CAIXA FRIGORÍFICA 600×400×150' }
  const c = boxTypes(p).find(b => b.id === t)
  if (!c) return null
  const size = c.size.map((v, i) => clampBox(v, i)) as [number, number, number]   // caixas antigas fora do limite
  return { key: `BOX-${c.id}-${size.join('x')}`, size, label: c.name.toUpperCase() }
}

const mm = (v: number) => Math.round(v * 1000)
export const sizeLabel = (s: [number, number, number]) => s.map(mm).join(' × ') + ' mm'
export const clampBox = (v: number, axis: number) => { const [lo, hi] = BOX_LIMITS[axis]; return Math.round(Math.max(lo, Math.min(hi, v)) * 1000) / 1000 }
