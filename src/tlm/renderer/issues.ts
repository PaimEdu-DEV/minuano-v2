// Pendências do layout: o que o DWG não trouxe vira "buraco" e o usuário é avisado, com o local.
//  - saída de esteira sem destino (ou vão até a próxima esteira);
//  - equipamento de terceiro que o sistema não identificou.
// Entradas soltas não são pendência: são os pontos onde o produto entra na linha (túnel, produção).
import type { Equipment, Project, Vec3 } from '../shared/model'
import { localPoints, worldPoint } from './connect'
import { isTunnel, onPort, tunnelPorts } from '../shared/tunnel'

export interface LayoutIssue { id: string; kind: 'saida' | 'vao' | 'maquina'; message: string; position: Vec3; equipmentId: string }

const flow = (e: Equipment) => (e.type === 'conveyor' || e.type === 'curve') && !e.hidden
const pointOf = (e: Equipment, id: string) => { const p = localPoints(e).find(q => q.id === id); return p ? { p: worldPoint(e, p), yaw: e.yaw + p.yaw } : null }

export function layoutIssues(project: Project): LayoutIssue[] {
  const all = Object.values(project.equipment).filter(e => !e.hidden)
  const conv = all.filter(flow), issues: LayoutIssue[] = []
  const ins = conv.flatMap(e => { const q = pointOf(e, 'in'); return q ? [{ e, ...q }] : [] })
  const outputs = conv.flatMap(e => {
    // ponta de esteira de paletes com coleta da empilhadeira ou exclusão: o palete sai dali de propósito
    if (e.attributes?.TKF5_TIPO === 'MESA_PAL' || e.connections.some(c => c.pointId === 'out') || e.attributes?.PAL_COLETA || e.attributes?.PAL_EXCLUIR === '1' || e.attributes?.MANUAL === 'FIM') return []
    const out = pointOf(e, 'out')
    return out ? [{ e, ...out, connected: false, gap: null as { d: number; e: Equipment } | null }] : []
  })
  // Index the points, not the belts: even a very long belt needs just one range query.
  const sorted = [...outputs].sort((a, b) => a.p[0] - b.p[0])
  function* nearby(x: number, radius: number) {
    let lo = 0, hi = sorted.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (sorted[mid].p[0] < x - radius) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < sorted.length && sorted[i].p[0] <= x + radius; i++) yield sorted[i]
  }
  for (const o of conv) {
    if (o.type !== 'conveyor') continue
    const c = Math.cos(o.yaw), s = -Math.sin(o.yaw), L = o.params.length
    const halfL = L / 2 + 0.1, halfW = o.params.width / 2 + 0.35
    for (const out of nearby(o.position[0], Math.abs(c) * halfL + Math.abs(s) * halfW)) {
      if (out.connected || o === out.e) continue
      const rx = out.p[0] - o.position[0], rz = out.p[2] - o.position[2]
      const along = rx * c + rz * s, lat = -rx * s + rz * c
      const top = o.position[1] + o.params.height + (o.params.rise ?? 0) * (0.5 + along / L)
      if (Math.abs(along) <= halfL && Math.abs(lat) <= halfW && Math.abs(top - out.p[1]) < 0.45) out.connected = true
    }
  }
  for (const i of ins) {
    for (const out of nearby(i.p[0], 8)) {
      if (out.connected || out.e === i.e) continue
      const dy = Math.abs(i.p[1] - out.p[1]), vx = i.p[0] - out.p[0], vz = i.p[2] - out.p[2]
      if (dy >= 0.5 || Math.abs(vz) >= 8) continue
      const d = Math.hypot(vx, vz)
      if (dy < 0.45 && d < 0.45) out.connected = true
      else if (d < 8 && (!out.gap || d < out.gap.d) && (vx * Math.cos(out.yaw) - vz * Math.sin(out.yaw)) / d > 0.97)
        out.gap = { d, e: i.e }
    }
  }
  // ponta dentro do vão de uma entrada de túnel (porta larga recebe várias esteiras): entrega no túnel
  const tunnelIns = all.filter(isTunnel).flatMap(t => tunnelPorts(t).filter(q => q.kind === 'in').map(q => ({ t, q })))
  for (const out of outputs) if (!out.connected && tunnelIns.some(({ t, q }) => onPort(t, q, out.p, 0.05, 0.6, 0.6, 3))) out.connected = true
  for (const { e, p, yaw, gap, connected } of outputs) {
    if (connected) continue
    const dx = Math.cos(yaw), dz = -Math.sin(yaw)
    const name = e.tag || e.name
    issues.push(gap
      ? { id: `vao:${e.id}`, kind: 'vao', equipmentId: e.id, position: [p[0] + dx * gap.d / 2, 0, p[2] + dz * gap.d / 2],
          message: `Vão de ${gap.d.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m entre ${name} e ${gap.e.tag || gap.e.name}: o DWG não tem esteira nem equipamento aqui.` }
      : { id: `saida:${e.id}`, kind: 'saida', equipmentId: e.id, position: [p[0], 0, p[2]],
          message: `${name}: a saída não leva a lugar nenhum (o DWG termina aqui).` })
  }
  for (const m of all.filter(e => e.type === 'machine' && e.attributes?.MACHINE === 'TERCEIRO'))
    issues.push({ id: `maq:${m.id}`, kind: 'maquina', equipmentId: m.id, position: [m.position[0], 0, m.position[2]],
      message: `${m.name}: equipamento não identificado, mostrado como gabinete. Escolha o tipo em Propriedades.` })
  return issues
}
