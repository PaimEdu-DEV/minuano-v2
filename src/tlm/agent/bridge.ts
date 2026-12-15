// Ponte da aba do editor com o servidor MCP local (mcp/server.mjs).
// A aba escuta comandos por Server-Sent Events em http://127.0.0.1:47823/events, executa em commands.ts
// e devolve o resultado por POST /result. Sem o servidor rodando, tenta de novo em silêncio (até 1 min entre tentativas).
// Desligar: localStorage['teknike.mcp'] = 'off'. Outro endereço: localStorage['teknike.mcp.url'].
import { runCommand, type AgentContext } from './commands'

export const MCP_DEFAULT_URL = 'http://127.0.0.1:47823'

export function startAgentBridge(ctx: AgentContext) {
  let setting: string | null = null, custom: string | null = null
  try { setting = localStorage.getItem('teknike.mcp'); custom = localStorage.getItem('teknike.mcp.url') } catch {}
  if (setting === 'off' || typeof EventSource === 'undefined') return
  const base = (custom || MCP_DEFAULT_URL).replace(/\/$/, '')
  const client = crypto.randomUUID()
  let delay = 2000, es: EventSource | null = null, timer = 0

  const badge = document.createElement('div')
  badge.className = 'mcp-badge'
  badge.hidden = true
  badge.setAttribute('role', 'status')
  badge.title = 'O Claude Code está conectado a este editor pelo MCP e pode ler, editar e capturar a cena.'
  document.body.appendChild(badge)
  const show = (text: string, busy = false) => { badge.hidden = false; badge.textContent = text; badge.classList.toggle('busy', busy) }

  const reply = (body: unknown) => fetch(`${base}/result`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) }).catch(() => {})

  const connectNow = () => {
    es = new EventSource(`${base}/events?client=${client}&url=${encodeURIComponent(location.href)}`)
    es.onopen = () => { delay = 2000; show('● Claude conectado') }
    es.addEventListener('command', async (ev) => {
      const { id, name, args } = JSON.parse((ev as MessageEvent<string>).data) as { id: string; name: string; args: Record<string, unknown> }
      if (!name.startsWith('__')) show(`● Claude: ${name.replace(/_/g, ' ')}…`, true)
      try { await reply({ id, ok: true, result: await runCommand(ctx, name, args) }) }
      catch (e) { await reply({ id, ok: false, error: (e as Error).message || String(e) }) }
      finally { show('● Claude conectado') }
    })
    es.onerror = () => {
      // servidor parado: fecha e tenta de novo com espera crescente (evita erro no console a cada 3 s)
      es?.close(); es = null; badge.hidden = true
      clearTimeout(timer); timer = window.setTimeout(connectNow, delay)
      delay = Math.min(60000, delay * 2)
    }
  }
  connectNow()
  // ao voltar para a aba, reconecta logo em vez de esperar a próxima tentativa
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !es) { clearTimeout(timer); delay = 2000; connectNow() } })
}
