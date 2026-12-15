// Marca de fornecedor que o usuário não quer ver no app (pedido de 2026-12-10). O padrão casa o nome sem escrevê-lo.
const BRAND = /\s*\btorf\w*\b\s*/gi

/** Tira a marca de um texto vindo do DWG ou de um projeto antigo (nome, layer, descrição). */
export function cleanBrand(text: string): string {
  if (!BRAND.test(text)) return text
  BRAND.lastIndex = 0
  const out = text.replace(/\bmesas?\s+torf\w*/gi, 'Mesa de paletização').replace(BRAND, ' ').replace(/\s{2,}/g, ' ').trim()
  return out || 'Mesa de paletização'
}
