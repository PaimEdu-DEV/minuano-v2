import type { Pair } from './dxfGeometry'
import type { DxfReadProgress } from './dxf'

export class DxfLimitError extends Error { name = 'DxfLimitError' }

/** Fixed-size numeric pages avoid giant JS number[] growth/reallocation. */
export class DxfNumbers {
  length = 0
  private pages: Float32Array[] = []
  private used = 0
  constructor(private reserve: (bytes: number) => void) {}
  push(...values: number[]) {
    for (const value of values) {
      let page = this.pages.at(-1)
      if (!page || this.used === page.length) {
        const capacity = page ? Math.min(16384, page.length * 2) : 256
        this.reserve(capacity * 4); page = new Float32Array(capacity)
        this.pages.push(page); this.used = 0
      }
      page[this.used++] = value; this.length++
    }
  }
  finish(): Float32Array {
    const result = new Float32Array(this.length)
    let offset = 0
    for (const page of this.pages) {
      const used = Math.min(page.length, this.length - offset)
      result.set(page.subarray(0, used), offset); offset += used
    }
    this.pages = []
    return result
  }
}

/** Keep only fields actually consumed by the preview. ACIS/proxy/XDATA payloads
 * and unsupported sections/entities never accumulate in a record array. */
class RecordBuilder {
  private pairs: Pair[] = []
  private section = ''
  private kind = ''
  private units = false
  constructor(private tolerant = false) {}
  private supported = new Set(['BLOCK','ENDBLK','INSERT','SEQEND','LINE','3DFACE','SOLID','LWPOLYLINE','ARC','CIRCLE','ELLIPSE','SPLINE'])
  push(code: number, value: string): Pair[] | undefined {
    let previous: Pair[] | undefined
    if (code === 0) {
      if (this.pairs.length) previous = this.pairs
      this.pairs = [[0, value]]; this.kind = value; this.units = false
      if (value === 'ENDSEC') this.section = ''
      return previous
    }
    if (this.kind === 'SECTION' && code === 2 && this.pairs.length === 1) { this.section = value; this.pairs.push([code, value]); return }
    if (this.section === 'HEADER') {
      if (code === 9) this.units = value === '$INSUNITS' || value === '$EXTMIN' || value === '$EXTMAX'
      if (this.units && (code === 9 || code === 70 || code === 10 || code === 20 || code === 30)) this.pairs.push([code, value])
    } else if (this.section === 'TABLES' && this.kind === 'LAYER') {
      if (code === 2 || code === 62 || code === 420) this.pairs.push([code, value])
    } else if (this.section === 'BLOCKS' || this.section === 'ENTITIES') {
      if (this.kind === 'ATTRIB' ? code === 1 || code === 2 : this.supported.has(this.kind) &&
        ((code >= 2 && code < 100 && code !== 3 && code !== 5 && code !== 6 && code !== 7 && code !== 9) || code === 210 || code === 220 || code === 230 || code === 420)) this.pairs.push([code, value])
    }
    if (this.pairs.length > 250000) {
      if (!this.tolerant) throw new DxfLimitError('Entidade DXF excede o limite de memória')
      let vertex = 0
      this.pairs = this.pairs.filter(([c]) => { if (c === 10) vertex++; return c === 0 || c === 8 || c === 62 || c === 420 || ((c === 10 || c === 20 || c === 30) && vertex % 4 === 0) })
    }
    return previous
  }
  finish() { return this.pairs.length ? this.pairs : undefined }
}

/** Decoder windows <=64KiB, carry <=1MiB; never concatenate the complete DXF.
 * Source yields owned chunks and can read a file/IPC/network sequentially.
 */
export async function* dxfByteRecords(chunks: AsyncIterable<Uint8Array>, total: number,
  progress?: (value: DxfReadProgress) => void, tolerant = false): AsyncGenerator<Pair[]> {
  const decoder = new TextDecoder('windows-1252'), builder = new RecordBuilder(tolerant)
  let carry = '', code: number | undefined, processed = 0, lines = 0, last = 0, discardLine = false
  const line = (raw: string) => {
    lines++
    if (lines === 1) {
      raw = raw.replace(/^\uFEFF|^\u00EF\u00BB\u00BF/, '')
      if (raw.startsWith('AutoCAD Binary DXF')) throw new Error('DXF binário não suportado')
    }
    const value = raw.trim()
    if (code === undefined) {
      if (!value) return
      code = Number(value)
      if (!Number.isInteger(code) || code < 0 || code > 1071) throw new Error('Pares DXF inválidos')
    } else {
      const result = builder.push(code, value); code = undefined; return result
    }
  }
  progress?.({ processed: 0, total, lines: 0 })
  for await (const bytes of chunks) for (let offset = 0; offset < bytes.length; offset += 65536) {
    const slice = bytes.subarray(offset, offset + 65536), text = decoder.decode(slice)
    let start = 0, end: number
    while ((end = text.indexOf('\n', start)) >= 0) {
      const record = line(discardLine ? '' : carry + text.slice(start, end)); carry = ''; discardLine = false; start = end + 1
      if (record) yield record
    }
    if(!discardLine)carry += text.slice(start)
    if (carry.length > 1048576) {
      if(!tolerant)throw new DxfLimitError('Linha DXF excede 1 MB')
      carry='';discardLine=true // oversized visual/blob value, never an entire-file allocation
    }
    processed += slice.length
    if (processed - last >= Math.max(262144, total / 200)) {
      last = processed; progress?.({ processed, total, lines })
    }
  }
  if (carry||discardLine) { const record = line(discardLine?'':carry); if (record) yield record }
  if (code !== undefined) throw new Error('Par DXF incompleto')
  if (processed !== total) throw new Error('Leitura DXF incompleta')
  const final = builder.finish(); if (final) yield final
  progress?.({ processed, total, lines })
}
