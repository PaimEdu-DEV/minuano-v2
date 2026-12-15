import { bus } from './EventBus.js';
import { tags } from './TagRegistry.js';
import { StateManager } from './StateManager.js';

/**
 * Contexto da aplicação — serviços compartilhados (injeção simples).
 * Preenchido no bootstrap (main.js). Componentes acessam `ctx.state`, `ctx.interaction`, etc.
 */
export const ctx = {
  bus,
  tags,
  state: new StateManager(),
  interaction: null, // InteractionSystem
  scene: null,
  camera: null,
  renderer: null,
  cells: [],
  sensors: new Map(),
  timeScale: 1,
};
