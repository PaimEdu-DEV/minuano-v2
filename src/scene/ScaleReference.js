import * as THREE from 'three';
import { industrialConfig } from '../config/industrialConfig.js';
import { materials } from '../materials/MaterialLibrary.js';

/**
 * Referência de escala humana (debug): manequim de 1,72 m + régua graduada a cada 0,5 m.
 * Ativar com H (desktop) ou pelo menu.
 */
export class ScaleReference {
  constructor(scene, position) {
    const H = industrialConfig.player.height;
    this.root = new THREE.Group();
    this.root.position.copy(position);
    this.root.visible = false;
    scene.add(this.root);
    const mat = new THREE.MeshStandardMaterial({ color: 0x3d7ec9, roughness: 0.6 });
    const add = (geo, x, y, z, sx = 1, sy = 1, sz = 1) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      this.root.add(m);
      return m;
    };
    // manequim proporcional a 1,72 m
    const head = 0.23, legs = H * 0.47;
    add(new THREE.SphereGeometry(head / 2, 16, 12), 0, H - head / 2, 0);
    add(new THREE.CapsuleGeometry(0.17, H * 0.27, 4, 12), 0, legs + H * 0.15, 0, 1, 1, 0.62);
    add(new THREE.CapsuleGeometry(0.065, legs - 0.1, 4, 8), -0.1, legs / 2, 0);
    add(new THREE.CapsuleGeometry(0.065, legs - 0.1, 4, 8), 0.1, legs / 2, 0);
    add(new THREE.CapsuleGeometry(0.045, H * 0.3, 4, 8), -0.24, legs + H * 0.12, 0);
    add(new THREE.CapsuleGeometry(0.045, H * 0.3, 4, 8), 0.24, legs + H * 0.12, 0);
    // régua
    const ruler = new THREE.Mesh(new THREE.BoxGeometry(0.03, 3, 0.03), materials.get('safetyYellow'));
    ruler.position.set(0.55, 1.5, 0);
    this.root.add(ruler);
    for (let y = 0; y <= 3.001; y += 0.5) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.01, 0.03), materials.get('plasticBlack'));
      t.position.set(0.55, y, 0);
      this.root.add(t);
      const lbl = label(`${y.toFixed(1)} m`, 0.32, 0.08);
      lbl.position.set(0.82, y, 0);
      this.root.add(lbl);
    }
    const top = label('1,72 m', 0.4, 0.1, '#3d7ec9');
    top.position.set(0, H + 0.12, 0);
    this.root.add(top);
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.008, 0.008), mat);
    line.position.set(0.2, H, 0);
    this.root.add(line);
  }

  setVisible(v) {
    this.root.visible = v;
  }
  toggle() {
    this.root.visible = !this.root.visible;
    return this.root.visible;
  }
}

function label(text, w, h, color = '#111') {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(255,255,255,0.92)';
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = color;
  g.font = 'bold 40px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t }));
  s.scale.set(w, h, 1);
  return s;
}
