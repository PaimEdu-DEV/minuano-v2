const esc = (value: string) => value.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** Carrega o model-viewer embutido no app (src/renderer/vendor), só quando o usuário exporta. */
export async function viewerRuntime(): Promise<string> {
  return (await import('./vendor/model-viewer/model-viewer.min.js?raw')).default
}

/** Visualizador baixável: GLB e model-viewer embutidos no próprio HTML, que abre offline, sem CDN. */
export function viewerHtml(glb: ArrayBuffer, title: string, runtime: string): string {
  const bytes = new Uint8Array(glb), parts: string[] = []
  for (let i = 0; i < bytes.length; i += 32768) parts.push(String.fromCharCode(...bytes.subarray(i, i + 32768)))
  const base64 = btoa(parts.join(''))
  // "</script" dentro do código encerraria a tag; "<\/script" é o mesmo texto para o JavaScript.
  const script = runtime.replace(/<\/(script)/gi, '<\\/$1')
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Teknike Layout Manager</title>
<script type="module">${script}</script>
<style>html,body{height:100%;margin:0;background:#eef1f0;font:14px system-ui}header{position:fixed;z-index:1;padding:12px;background:#ffffffcc}model-viewer{width:100%;height:100%}</style></head>
<body><header>${esc(title)} · arraste para girar; role para aproximar</header>
<model-viewer id="model" camera-controls touch-action="pan-y" shadow-intensity="0.6" environment-image="neutral"></model-viewer>
<script>const bytes=Uint8Array.from(atob('${base64}'),c=>c.charCodeAt(0));document.getElementById('model').src=URL.createObjectURL(new Blob([bytes],{type:'model/gltf-binary'}));</script></body></html>`
}
