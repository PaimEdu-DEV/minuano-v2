import { createModule } from '@mlightcad/libredwg-web'
import wasmUrl from '../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url'

/** Called only inside the CAD Worker. Terminating it also frees the WASM heap. */
export async function dwgToDxf(bytes: Uint8Array, wasmDirectory?: string): Promise<Uint8Array> {
  if (!/^AC10\d{2}$/.test(new TextDecoder().decode(bytes.subarray(0, 6)))) throw new Error('Arquivo DWG inválido ou versão não suportada')
  const lib = await createModule({ locateFile: (filename: string) => wasmDirectory ? `${wasmDirectory}/${filename}` : wasmUrl })
  // The low-level wrapper may return recoverable decode warnings even when it
  // produces a valid DXF. Check output, rather than discarding it on any warning.
  const input = 'input.dwg', output = 'output.dxf'
  try {
    lib.FS.writeFile(input, bytes)
    const code = lib.dwg_write_dxf(input, output)
    if (!lib.FS.analyzePath(output, false).exists) throw new Error(`LibreDWG não conseguiu converter este desenho (código ${code}).`)
    const dxf = lib.FS.readFile(output) as Uint8Array
    if (dxf.length < 20) throw new Error(`LibreDWG gerou um DXF vazio (código ${code}).`)
    return dxf
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) throw new Error('LibreDWG excedeu a memória ou não suporta este DWG. Tente um desenho menor ou importe DXF.')
    throw error
  } finally {
    for (const file of [input, output]) if (lib.FS.analyzePath(file, false).exists) lib.FS.unlink(file)
  }
}
