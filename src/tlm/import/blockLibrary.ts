// Biblioteca "bloco do DWG → tipo de máquina". Blocos de terceiros costumam ter nomes sem sentido (6JUSDJH, A$C…):
// o usuário identifica uma vez no painel de propriedades e os próximos projetos já vêm certos.
// Sementes: identificações confirmadas pelo usuário no Miudos3D (TEKNIKE FLUXO ESTEIRAS, 2026-11/12).

export const MACHINE_KINDS: readonly (readonly [string, string])[] = [
  ['DETECTOR', 'Detector de metais'], ['ETIQUETADORA', 'Etiquetadora (print & apply)'], ['ARQUEADORA', 'Arqueadora automática'],
  ['LIGACAO', 'Só esteira de ligação (sem máquina)'], ['TERCEIRO', 'Equipamento de terceiro (gabinete)'], ['FUTURO', 'Equipamento futuro (fase 2)'],
  ['PALETE', 'Palete · paletização manual'], ['MAGAZINE', 'Magazine de paletes vazios'], ['QUADRO', 'Quadro elétrico da célula'], ['TUNEL', 'Túnel de congelamento'], ['MEZANINO', 'Mezanino com escadas'],
]
export const SEED_BLOCK_KINDS: Record<string, string> = {
  '6JUSDJH': 'ARQUEADORA',
  'A$C283e76f4': 'LIGACAO',
  'A$C3FCC4ACC': 'ETIQUETADORA',
  'A$Cb24ff210': 'FUTURO',
}
const KEY = 'teknike.blockKinds'

/** Biblioteca efetiva (sementes + escolhas do usuário). No Worker não há localStorage: o app passa esta tabela. */
export function blockKinds(): Record<string, string> {
  try { return { ...SEED_BLOCK_KINDS, ...JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') } } catch { return { ...SEED_BLOCK_KINDS } }
}
export function rememberBlockKind(block: string, kind: string) {
  try {
    const own = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}')
    own[block] = kind
    globalThis.localStorage?.setItem(KEY, JSON.stringify(own))
  } catch { /* sem armazenamento: vale só nesta sessão */ }
}
