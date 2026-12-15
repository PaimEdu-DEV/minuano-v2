declare module '*.png' {
  const src: string
  export default src
}
declare module '*.glb?url' { const src: string; export default src }
declare module '*.wasm?url' {
  const src: string
  export default src
}
declare module 'occt-import-js' {
  const occtimportjs: (options?: { locateFile?: (file: string) => string }) => Promise<{
    ReadStepFile(content: Uint8Array, params: unknown): unknown
    ReadIgesFile(content: Uint8Array, params: unknown): unknown
    ReadBrepFile(content: Uint8Array, params: unknown): unknown
  }>
  export default occtimportjs
}
declare module '*.js?raw' { const src: string; export default src }
