import { flatten, parseDxf, parseDxfBytes, type DxfModel, type FlattenedDxf } from '../import/dxf'
import type { DxfSource } from '../shared/api'
import { ReferenceBudget, budgetReference, withoutExtracted } from '../import/dxfBudget'
import { extractDwgEquipment, isExtractedInsert, type DwgEquipmentResult } from '../import/dwgEquipment'
import { finishTeknikeLayout } from '../import/teknikeLayout'
import type { Equipment } from '../shared/model'

export interface DwgLoadOptions { skipExtracted: boolean; analyzeOnly?: boolean; blockKinds?: Record<string, string> }
export type DwgInput = string | DxfSource | Uint8Array | ArrayBuffer
export interface DwgProgress {
  stage: 'conversion' | 'parse' | 'extract' | 'flatten' | 'simplify'; fraction: number; message?: string
  processed?: number; total?: number; lines?: number
}
export interface DwgLoadResult {
  flat: FlattenedDxf
  equipment: Equipment[]
  warnings: string[]
  stats: DwgEquipmentResult['stats']
  units: DxfModel['units']
  referenceReady?: boolean
}
export type DwgWorkerReply = { type: 'read'; offset: number; length: number } | { type: 'progress'; progress: DwgProgress } | { ok: true; result: DwgLoadResult } | { ok: false; error: { name: string; message: string } }

/** Synchronous computational core; no DOM, file IO or worker side effects. Node
 * tests call this directly. Only INSUNITS=4 implies 0.001, matching the renderer's
 * previous readDxf behavior; all other units retain parseDxf's explicit default 1.
 */
export function processDwgText(text: string, opts: DwgLoadOptions, onProgress?: (value: DwgProgress) => void): DwgLoadResult {
  if (typeof text !== 'string' || !opts || typeof opts.skipExtracted !== 'boolean') throw new Error('Pedido DXF inválido')
  const model = parseDxf(text, { onProgress: onProgress && (p => onProgress({ stage: 'parse', fraction: p.total ? p.processed / p.total : 0, ...p })) })
  return finishDwg(model, opts, onProgress)
}

export async function processDwgBytes(chunks: AsyncIterable<Uint8Array>, total: number, opts: DwgLoadOptions,
  onProgress?: (value: DwgProgress) => void): Promise<DwgLoadResult> {
  try {
    const start=performance.now(),budget=new ReferenceBudget()
    const model = await parseDxfBytes(chunks, total, { reference:budget, onProgress: onProgress && (p => onProgress({ stage: 'parse', fraction: p.total ? p.processed / p.total : 0, ...p,
      message:budget.entitiesRead>1000?`Referência simplificada (${(100*budget.retained/budget.entitiesRead).toFixed(1)}% das entidades gráficas).`:undefined })) })
    // Unused library blocks can be discarded before flattening/extraction.
    const reachable = new Set<string>(), queue = model.inserts.map(i => i.block)
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]; if (reachable.has(id)) continue
      reachable.add(id); for (const ins of model.blocks[id]?.inserts ?? []) queue.push(ins.block)
    }
    for (const id of Object.keys(model.blocks)) if (!reachable.has(id)) delete model.blocks[id]
    if(model.units.insunits===4)model.units.unitScale=0.001
    onProgress?.({stage:'extract',fraction:0})
    const extracted=extractDwgEquipment(model,{maxDepth:256,maxVisits:Infinity,blockKinds:opts.blockKinds})
    { const f=finishTeknikeLayout(extracted.equipment); extracted.equipment=f.equipment; extracted.warnings.push(...f.notes) }
    onProgress?.({stage:'extract',fraction:1})
    const percent=budget.entitiesRead?100*budget.kept/budget.entitiesRead:100
    onProgress?.({stage:'simplify',fraction:0,message:`Referência simplificada (${percent.toFixed(1)}% das entidades); equipamentos completos.`})
    let flat=budgetReference(model,budget,total)
    if(opts.skipExtracted)flat=withoutExtracted(flat)
    flat.summary!.elapsedMs=performance.now()-start
    flat.summary!.equipment=extracted.equipment.length
    flat.summary!.motors=flat.inserts.filter(i=>/^M/i.test(i.attribs.NOME??'')).length
    flat.summary!.sensors=flat.inserts.filter(i=>/^S/i.test(i.attribs.NOME??'')).length
    onProgress?.({stage:'simplify',fraction:1,message:flat.warnings[0]})
    onProgress?.({stage:'flatten',fraction:1})
    return {flat,equipment:extracted.equipment,stats:extracted.stats,units:model.units,referenceReady:true,
      warnings:[...model.warnings,...extracted.warnings,...flat.warnings]}
  } catch (error) { throw error }
}

function finishDwg(model: DxfModel, opts: DwgLoadOptions, onProgress?: (value: DwgProgress) => void): DwgLoadResult {
  if (model.units.insunits === 4) model.units.unitScale = 0.001
  onProgress?.({ stage: 'extract', fraction: 0 })
  const extracted = extractDwgEquipment(model, { blockKinds: opts.blockKinds })
  { const f = finishTeknikeLayout(extracted.equipment); extracted.equipment = f.equipment; extracted.warnings.push(...f.notes) }
  onProgress?.({ stage: 'extract', fraction: 1 })
  if (opts.analyzeOnly) return { equipment: extracted.equipment, stats: extracted.stats, units: model.units, warnings: [...model.warnings, ...extracted.warnings],
    flat: { meshes: [], lines: [], inserts: [], warnings: [], stats: { triangleColors: {}, trianglesBySource: { byLayer: 0, byBlock: 0, explicit: 0 }, offLayers: model.offLayers ?? [] } } }
  onProgress?.({ stage: 'flatten', fraction: 0 })
  const flat = flatten(model, opts.skipExtracted ? { skipInsert: isExtractedInsert } : {})
  onProgress?.({ stage: 'flatten', fraction: 1 })
  return {
    flat, equipment: extracted.equipment, stats: extracted.stats, units: model.units,
    warnings: [...new Set([...model.warnings, ...extracted.warnings, ...flat.warnings])]
  }
}

/** Transfer each backing buffer exactly once; structured cloning retains typed
 * array views but moves their storage instead of copying the large mesh/lines.
 */
export function dwgTransferBuffers(result: DwgLoadResult): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const group of [...result.flat.meshes, ...result.flat.lines, ...result.flat.instances??[]]) {
    const buffer = group.positions.buffer
    if (!(buffer instanceof ArrayBuffer)) throw new Error('Buffer DXF não transferível')
    buffers.add(buffer)
    if('matrices' in group)buffers.add((group.matrices as Float32Array).buffer as ArrayBuffer)
  }
  return [...buffers]
}

// Avoid WebWorker lib globals (the project's tsconfig uses DOM) and do not attach
// handlers when this module is imported by Node tests or the renderer window.
type WorkerScope = {
  onmessage: ((event: MessageEvent<{ text: DwgInput; opts: DwgLoadOptions } | { type: 'chunk'; bytes?: Uint8Array; error?: string }>) => void) | null
  postMessage: (reply: DwgWorkerReply, transfer: ArrayBuffer[]) => void
}
if (typeof document === 'undefined' && typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const scope = self as unknown as WorkerScope
  let receive: ((value: Uint8Array) => void) | undefined, rejectRead: ((error: Error) => void) | undefined
  scope.onmessage = async event => {
    if ('type' in event.data && event.data.type === 'chunk') {
      const { bytes, error } = event.data
      if (error) rejectRead?.(new Error(error)); else receive?.(bytes!)
      receive = rejectRead = undefined; return
    }
    if (!('text' in event.data)) return
    try {
      const { text: input, opts } = event.data
      const progress = (progress: DwgProgress) => scope.postMessage({ type: 'progress', progress }, [])
      let result: DwgLoadResult
      if (typeof input === 'string') result = processDwgText(input, opts, progress)
      else {
        const direct = input instanceof ArrayBuffer ? new Uint8Array(input) : input instanceof Uint8Array ? input : null
        const total = direct ? direct.byteLength : (input as DxfSource).byteLength
        async function* chunks() {
          for (let offset = 0; offset < total;) {
            const length = Math.min(524288, total - offset)
            const bytes: Uint8Array = direct ? direct.subarray(offset, offset + length) : await new Promise((resolve, reject) => {
              receive = resolve; rejectRead = reject; scope.postMessage({ type: 'read', offset, length }, [])
            })
            if (!bytes?.length) throw new Error('Leitura DXF interrompida')
            offset += bytes.length; yield bytes
          }
        }
        if (!direct && (input as DxfSource).format === 'dwg' || direct && new TextDecoder().decode(direct.subarray(0, 4)) === 'AC10') {
          progress({ stage: 'conversion', fraction: 0, message: 'Carregando LibreDWG / WebAssembly' })
          // Assemble only the compressed DWG; DXF stays entirely in this Worker.
          const bytes = direct ?? new Uint8Array(total)
          if (!direct) { let offset = 0; for await (const chunk of chunks()) { bytes.set(chunk, offset); offset += chunk.length } }
          const { dwgToDxf } = await import('../import/libredwg')
          const dxf = await dwgToDxf(bytes)
          progress({ stage: 'conversion', fraction: 1 })
          async function* converted() { for (let i = 0; i < dxf.length; i += 524288) yield dxf.subarray(i, i + 524288) }
          result = await processDwgBytes(converted(), dxf.length, opts, progress)
        } else result = await processDwgBytes(chunks(), total, opts, progress)
      }
      scope.postMessage({ ok: true, result }, dwgTransferBuffers(result))
    } catch (error) {
      scope.postMessage({ ok: false, error: {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error)
      } }, [])
    }
  }
}
