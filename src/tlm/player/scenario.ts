import type { Project } from '../shared/model'
import { migrate } from '../shared/projectValidation'

export interface Scenario { formatVersion: 1; project: Project; building: boolean }

/** Shared by the browser and exporter; never imports Electron, files or DOM. */
export function parseScenario(value: unknown): Scenario {
  if (!value || typeof value !== 'object' || !('formatVersion' in value) || value.formatVersion !== 1 ||
    !('building' in value) || typeof value.building !== 'boolean' || !('project' in value)) {
    throw new Error('Cenário inválido: esperado formatVersion:1, project e building:boolean.')
  }
  const p = value.project
  const project = migrate(p && typeof p === 'object' && 'formatVersion' in p ? p.formatVersion : undefined, p)
  return { formatVersion: 1, project, building: value.building }
}
