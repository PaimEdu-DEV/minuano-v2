/**
 * Painel de debug de desempenho: FPS, draw calls, triângulos, objetos, texturas, geometrias.
 * Os mesmos números alimentam o painel de pulso no VR (ver VRDebugPanel).
 */
export class DebugPanel {
  constructor(renderer, scene) {
    this.renderer = renderer;
    this.scene = scene;
    this.stats = { fps: 0, frameMs: 0, calls: 0, triangles: 0, objects: 0, textures: 0, geometries: 0 };
    this.frames = 0;
    this.acc = 0;
    this.visible = new URLSearchParams(location.search).has('debug');
    this.el = document.createElement('div');
    this.el.id = 'debug';
    document.body.appendChild(this.el);
    this.setVisible(this.visible);
    this.countTimer = 0;
  }

  setVisible(v) {
    this.visible = v;
    this.el.style.display = v ? 'block' : 'none';
  }

  toggle() {
    this.setVisible(!this.visible);
  }

  /** Chamar APÓS renderer.render. */
  update(dt) {
    const info = this.renderer.info;
    this.frames += 1;
    this.acc += dt;
    this.stats.calls = info.render.calls;
    this.stats.triangles = info.render.triangles;
    this.countTimer -= dt;
    if (this.countTimer <= 0) {
      this.countTimer = 2;
      let n = 0;
      this.scene.traverse(() => n++);
      this.stats.objects = n;
    }
    if (this.acc >= 0.5) {
      this.stats.fps = Math.round(this.frames / this.acc);
      this.stats.frameMs = (this.acc / this.frames) * 1000;
      this.stats.textures = info.memory.textures;
      this.stats.geometries = info.memory.geometries;
      this.frames = 0;
      this.acc = 0;
      if (this.visible) this.render();
    }
  }

  render() {
    const s = this.stats;
    const fpsClass = s.fps >= 72 ? 'ok' : s.fps >= 50 ? 'warn' : 'bad';
    this.el.innerHTML = `
      <div class="dbg-title">DEBUG · DESEMPENHO</div>
      <div><span>FPS</span><b class="${fpsClass}">${s.fps}</b></div>
      <div><span>FRAME</span><b>${s.frameMs.toFixed(1)} ms</b></div>
      <div><span>DRAW CALLS</span><b>${s.calls}</b></div>
      <div><span>TRIANGLES</span><b>${(s.triangles / 1000).toFixed(1)} k</b></div>
      <div><span>OBJECTS</span><b>${s.objects}</b></div>
      <div><span>TEXTURES</span><b>${s.textures}</b></div>
      <div><span>GEOMETRIES</span><b>${s.geometries}</b></div>
      <div><span>PERFIL</span><b>${this.profile ?? '—'}</b></div>`;
  }
}
