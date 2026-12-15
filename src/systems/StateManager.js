import { bus } from './EventBus.js';
import { industrialConfig } from '../config/industrialConfig.js';

/** Estados gerais do sistema. */
export const SystemState = Object.freeze({
  RUNNING: 'RUNNING',
  STOPPED: 'STOPPED',
  WARNING: 'WARNING',
  FAULT: 'FAULT',
  MANUAL: 'MANUAL',
  EMERGENCY_STOP: 'EMERGENCY_STOP',
});

export const StateLabels = {
  RUNNING: 'OPERACIONAL',
  STOPPED: 'PARADO',
  WARNING: 'ALERTA / PARTIDA',
  FAULT: 'FALHA',
  MANUAL: 'MANUAL',
  EMERGENCY_STOP: 'EMERGÊNCIA',
};

/**
 * Máquina de estados global da célula.
 *
 * O estado é DERIVADO de entradas (como num CLP):
 *   emergência travada → EMERGENCY_STOP
 *   falhas ativas      → FAULT
 *   aviso de partida   → WARNING
 *   modo manual        → MANUAL
 *   comando de marcha  → RUNNING  (senão STOPPED)
 *
 * Eventos emitidos: 'state:changed' {state, previous}, 'alarm:changed' {alarms}
 */
export class StateManager {
  constructor() {
    this.emergencyLatched = false;
    this.runCommand = false;
    this.manualMode = false;
    this.warningTimer = 0;
    this.faults = new Map();      // fonte → mensagem (travadas até RESET)
    this.conditions = new Map();  // condições que impedem o RESET (ex.: porta aberta)
    this.cellStops = new Map();   // emergências LOCAIS (célula → mensagem): param só a célula, não a linha
    this.state = SystemState.STOPPED;
    this.history = [];
  }

  /** O movimento automático está liberado? */
  get autoMotionAllowed() {
    return this.state === SystemState.RUNNING;
  }
  /** Movimento manual (jog) liberado? */
  get manualMotionAllowed() {
    return this.state === SystemState.MANUAL;
  }
  get isHalted() {
    return this.state === SystemState.EMERGENCY_STOP || this.state === SystemState.FAULT;
  }

  start(source = 'IHM') {
    if (this.isHalted) return false;
    this.manualMode = false;
    this.runCommand = true;
    this.warningTimer = industrialConfig.safety.restartWarningTime;
    this.log(`Partida solicitada (${source})`);
    this.evaluate();
    return true;
  }

  stop(source = 'IHM') {
    this.runCommand = false;
    this.warningTimer = 0;
    this.log(`Parada solicitada (${source})`);
    this.evaluate();
  }

  setManual(on, source = 'IHM') {
    this.manualMode = on;
    if (on) this.warningTimer = 0;
    this.log(`Modo ${on ? 'MANUAL' : 'AUTOMÁTICO'} (${source})`);
    this.evaluate();
  }

  emergencyStop(source = 'BOTÃO') {
    if (!this.emergencyLatched) this.log(`PARADA DE EMERGÊNCIA acionada (${source})`);
    this.emergencyLatched = true;
    this.warningTimer = 0;
    this.evaluate();
  }

  /** Falha travada (precisa de RESET). */
  raiseFault(source, message) {
    if (!this.faults.has(source)) this.log(`FALHA ${source}: ${message}`);
    this.faults.set(source, message);
    this.evaluate();
  }

  /** Condição física ativa/inativa (ex.: porta aberta). Bloqueia o RESET enquanto ativa. */
  setCondition(source, message, active) {
    if (active) this.conditions.set(source, message);
    else this.conditions.delete(source);
    this.emitAlarms();
  }

  /** Emergência local de uma célula acionada / rearmada (alarme + registro; o estado geral não muda). */
  cellEmergency(cellId, label, on, source = '', msg = null) {
    if (on) {
      const text = msg ?? `EMERGÊNCIA DA ${label}`;
      if (this.cellStops.get(cellId) !== text) this.log(`${text} (${source}) — só a célula parou`);
      this.cellStops.set(cellId, text);
    } else if (this.cellStops.delete(cellId)) this.log(`${label}: emergência rearmada (${source})`);
    bus.emit('estop:changed', { cellId, on });
    this.emitAlarms();
  }

  /** RESET: libera emergência e falhas se nenhuma condição ainda estiver ativa. */
  reset(source = 'IHM') {
    if (this.conditions.size) {
      const msg = [...this.conditions.values()].join(' / ');
      this.log(`RESET negado: ${msg}`);
      bus.emit('reset:denied', { reasons: [...this.conditions.values()] });
      return false;
    }
    const wasHalted = this.isHalted;
    this.emergencyLatched = false;
    this.faults.clear();
    this.log(`RESET (${source})`);
    bus.emit('system:reset', { source });
    if (wasHalted && this.runCommand && !this.manualMode) {
      this.warningTimer = industrialConfig.safety.restartWarningTime;
    }
    this.evaluate();
    return true;
  }

  update(dt) {
    if (this.warningTimer > 0) {
      this.warningTimer -= dt;
      if (this.warningTimer <= 0) {
        this.warningTimer = 0;
        this.evaluate();
      }
    }
  }

  evaluate() {
    let next;
    if (this.emergencyLatched) next = SystemState.EMERGENCY_STOP;
    else if (this.faults.size) next = SystemState.FAULT;
    else if (this.manualMode) next = SystemState.MANUAL;
    else if (this.warningTimer > 0 && this.runCommand) next = SystemState.WARNING;
    else if (this.runCommand) next = SystemState.RUNNING;
    else next = SystemState.STOPPED;

    if (next !== this.state) {
      const previous = this.state;
      this.state = next;
      bus.emit('state:changed', { state: next, previous });
    }
    this.emitAlarms();
  }

  get alarms() {
    const list = [];
    if (this.emergencyLatched) list.push('PARADA DE EMERGÊNCIA ATIVA');
    this.cellStops.forEach((m) => list.push(m));
    this.faults.forEach((m) => list.push(m));
    this.conditions.forEach((m, k) => { if (!this.faults.has(k) && !list.includes(m)) list.push(m); });
    return list;
  }

  emitAlarms() {
    bus.emit('alarm:changed', { alarms: this.alarms });
  }

  log(text) {
    const t = new Date().toLocaleTimeString('pt-BR');
    this.history.push(`${t}  ${text}`);
    if (this.history.length > 50) this.history.shift();
    bus.emit('log', { text: `${t}  ${text}` });
  }
}
