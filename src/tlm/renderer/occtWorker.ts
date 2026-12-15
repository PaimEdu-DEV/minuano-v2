// Converte STEP/IGES/BREP dentro do app (OpenCascade em WebAssembly), sem programa externo.
// Roda num Worker: a triangulação de montagens grandes não trava a tela. Terminar o Worker libera o heap WASM.
import occtimportjs from 'occt-import-js'
import wasmUrl from '../../node_modules/occt-import-js/dist/occt-import-js.wasm?url'

export type CadFormat = 'step' | 'iges' | 'brep'
export interface CadMesh { name: string; color: [number, number, number] | null; positions: Float32Array; normals: Float32Array | null; index: Uint32Array }
export interface CadResult { meshes: CadMesh[]; warnings: string[] }
export type CadRequest = { bytes: Uint8Array; format: CadFormat; wasmPath?: string }
export type CadReply = { ok: true; result: CadResult } | { ok: false; error: string }

interface OcctMesh {
  name?: string; color?: number[]
  attributes: { position: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } }
  index: { array: ArrayLike<number> }
  brep_faces?: { first: number; last: number; color: number[] | null }[]
}

/** Núcleo sem DOM nem Worker: o teste em Node chama direto. Saída em metros. */
export async function readCad(bytes: Uint8Array, format: CadFormat, wasmPath?: string): Promise<CadResult> {
  const occt = await occtimportjs({ locateFile: (f: string) => wasmPath ? `${wasmPath}/${f}` : wasmUrl })
  const params = { linearUnit: 'meter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 }
  const read = format === 'step' ? occt.ReadStepFile : format === 'iges' ? occt.ReadIgesFile : occt.ReadBrepFile
  const r = read.call(occt, bytes, params) as { success: boolean; meshes: OcctMesh[] }
  if (!r?.success) throw new Error(`OpenCascade não conseguiu ler este arquivo ${format.toUpperCase()}.`)
  const meshes: CadMesh[] = [], warnings: string[] = []
  for (const m of r.meshes) {
    const positions = Float32Array.from(m.attributes.position.array)
    const normals = m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null
    const index = Uint32Array.from(m.index.array)
    const base = m.color && m.color.length >= 3 ? [m.color[0], m.color[1], m.color[2]] as [number, number, number] : null
    // Faces com cor própria viram malhas separadas (a cor da peça fica certa sem material por vértice).
    const faces = (m.brep_faces ?? []).filter(f => f.color && f.color.length >= 3)
    if (!faces.length) { meshes.push({ name: m.name ?? '', color: base, positions, normals, index }); continue }
    const byColor = new Map<string, number[]>(), rest: number[] = []
    const colored = new Uint8Array(index.length / 3)
    for (const f of faces) {
      const key = f.color!.slice(0, 3).join(',')
      let list = byColor.get(key); if (!list) byColor.set(key, list = [])
      for (let t = f.first; t <= f.last; t++) { colored[t] = 1; list.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]) }
    }
    for (let t = 0; t < colored.length; t++) if (!colored[t]) rest.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2])
    if (rest.length) meshes.push({ name: m.name ?? '', color: base, positions, normals, index: Uint32Array.from(rest) })
    for (const [key, list] of byColor) meshes.push({ name: m.name ?? '', color: key.split(',').map(Number) as [number, number, number], positions, normals, index: Uint32Array.from(list) })
  }
  if (!meshes.length) warnings.push('O arquivo não tem sólidos ou superfícies para triangular.')
  return { meshes, warnings }
}

type Scope = { onmessage: ((e: MessageEvent<CadRequest>) => void) | null; postMessage: (m: CadReply, t?: ArrayBuffer[]) => void }
if (typeof document === 'undefined' && typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const scope = self as unknown as Scope
  scope.onmessage = async ({ data }) => {
    try {
      const result = await readCad(data.bytes, data.format, data.wasmPath)
      const buffers = new Set<ArrayBuffer>()
      for (const m of result.meshes) for (const a of [m.positions, m.normals, m.index]) if (a) buffers.add(a.buffer as ArrayBuffer)
      scope.postMessage({ ok: true, result }, [...buffers])
    } catch (e) {
      scope.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
}
