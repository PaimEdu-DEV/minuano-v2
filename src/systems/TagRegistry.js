/**
 * Registro de TAGS — ponto único de integração futura com CLP / supervisório / telemetria.
 *
 * Cada componente registra suas variáveis com um nome estável (ex.: "C01-P03.state").
 * Um driver externo (OPC UA, MQTT, WebSocket, ADS...) precisará apenas ler/escrever aqui,
 * sem conhecer a cena 3D.
 *
 *   tags.read('C01-P03.state')            → 'OCCUPIED'
 *   tags.write('SYSTEM.cmd', 'ESTOP')     → aciona a emergência
 *   tags.list('C01-')                     → tags do Carrossel 01
 */
export class TagRegistry {
  constructor() {
    this.tags = new Map();
  }

  register(name, { get, set = null, description = '' }) {
    this.tags.set(name, { get, set, description });
  }

  read(name) {
    const t = this.tags.get(name);
    return t ? t.get() : undefined;
  }

  write(name, value) {
    const t = this.tags.get(name);
    if (!t?.set) throw new Error(`Tag somente-leitura ou inexistente: ${name}`);
    t.set(value);
  }

  list(prefix = '') {
    const out = {};
    for (const [name, t] of this.tags) if (name.startsWith(prefix)) out[name] = t.get();
    return out;
  }
}

export const tags = new TagRegistry();
