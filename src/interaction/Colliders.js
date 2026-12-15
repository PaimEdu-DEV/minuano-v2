import {geometryColliders,polygonHit} from './GeometryColliders.js';
import { layout } from '../config/layout.js';

/**
 * Colisão 2D (plano XZ) para locomoção desktop e validação de teleporte.
 * Retângulos alinhados aos eixos e círculos. `enabled()` permite portas abrirem passagem.
 */
class ColliderWorld {
  constructor() {
    this.rects = [];
    this.circles = [];
    this.noTeleport = []; // zonas proibidas para teleporte (áreas cercadas / perigosas)
    this.groundExtensions = [];
  }

  /** Visible loading aprons/trailer floors outside the original hall rectangle. */
  addGroundExtension(polygon) { this.groundExtensions.push(polygon); }
  onGroundExtension(x,z) { return this.groundExtensions.some(p=>polygonHit(p,x,z).inside); }

  fromGeometry(root,tag) { geometryColliders(this,root,tag); }
  nearby(x,z,r) {
    if(this.indexCount!==this.rects.length) {
      this.spatial=new Map();this.indexCount=this.rects.length;
      for(const c of this.rects) for(let ix=Math.floor(c.minX);ix<=Math.floor(c.maxX);ix++) for(let iz=Math.floor(c.minZ);iz<=Math.floor(c.maxZ);iz++) {
        const k=`${ix},${iz}`;if(!this.spatial.has(k))this.spatial.set(k,[]);this.spatial.get(k).push(c);
      }
    }
    const found=new Set();for(let ix=Math.floor(x-r);ix<=Math.floor(x+r);ix++) for(let iz=Math.floor(z-r);iz<=Math.floor(z+r);iz++) for(const c of this.spatial.get(`${ix},${iz}`)??[])found.add(c);return found;
  }
  /** level: null = piso; 'mezz' = só sobre o mezanino (não bloqueia o piso embaixo). */
  addRect(minX, minZ, maxX, maxZ, { enabled = null, tag = '', level = null,polygon=null,source=null,minY=null,maxY=null } = {}) {
    const r = { minX: Math.min(minX, maxX), maxX: Math.max(minX, maxX), minZ: Math.min(minZ, maxZ), maxZ: Math.max(minZ, maxZ), enabled, tag, level,polygon,source,minY,maxY };
    this.rects.push(r);
    return r;
  }

  /** Retângulo centrado (cx,cz) com dimensões w×d e rotação yaw (aproximado pelo AABB). */
  addBox(cx, cz, w, d, yaw = 0, opts) {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    const hw = (w * c + d * s) / 2, hd = (w * s + d * c) / 2;
    return this.addRect(cx - hw, cz - hd, cx + hw, cz + hd, opts);
  }

  /** Segmento de parede/cerca com espessura t. */
  addSegment(x1, z1, x2, z2, t = 0.12, opts) {
    if(Math.abs(x2-x1)>0.001&&Math.abs(z2-z1)>0.001) {
      const n=Math.ceil(Math.hypot(x2-x1,z2-z1)/0.1);let last;
      for(let i=0;i<n;i++) {const a=i/n,b=(i+1)/n;last=this.addRect(Math.min(x1+(x2-x1)*a,x1+(x2-x1)*b)-t/2,Math.min(z1+(z2-z1)*a,z1+(z2-z1)*b)-t/2,Math.max(x1+(x2-x1)*a,x1+(x2-x1)*b)+t/2,Math.max(z1+(z2-z1)*a,z1+(z2-z1)*b)+t/2,opts);}return last;
    }
    return this.addRect(Math.min(x1, x2) - t / 2, Math.min(z1, z2) - t / 2, Math.max(x1, x2) + t / 2, Math.max(z1, z2) + t / 2, opts);
  }

  addCircle(x, z, r, opts = {}) {
    const c = { x, z, r, enabled: opts.enabled ?? null, tag: opts.tag ?? '' };
    this.circles.push(c);
    return c;
  }

  addNoTeleport(minX, minZ, maxX, maxZ, { enabled = null, exclusions = [] } = {}) {
    this.noTeleport.push({ minX, minZ, maxX, maxZ, enabled, exclusions });
  }

  /** Resolve a posição (x,z) de um círculo de raio r contra todos os colisores. */
  resolve(p, r) {
    const b = layout.building;
    for (let iter = 0; iter < 3; iter++) {
      for (const c of this.nearby(p.x,p.z,r)) {
        if (c.level || (c.enabled && !c.enabled())) continue;
        if(c.polygon) {
          const h=polygonHit(c.polygon,p.x,p.z);
          if(h.inside) {const d=h.distance||1;p.x=h.x+(h.x-p.x)/d*r;p.z=h.z+(h.z-p.z)/d*r;}
          else if(h.distance<1e-8) {const a=c.polygon[0],b=c.polygon.find(v=>Math.hypot(v.x-a.x,v.z-a.z)>1e-6);if(b){const d=Math.hypot(b.x-a.x,b.z-a.z);p.x+=(b.z-a.z)/d*r;p.z-=(b.x-a.x)/d*r;}}
          else if(h.distance<r) {p.x=h.x+(p.x-h.x)/h.distance*r;p.z=h.z+(p.z-h.z)/h.distance*r;}
          continue;
        }
        const nx = Math.max(c.minX, Math.min(p.x, c.maxX));
        const nz = Math.max(c.minZ, Math.min(p.z, c.maxZ));
        let dx = p.x - nx, dz = p.z - nz;
        const d2 = dx * dx + dz * dz;
        if (d2 < r * r) {
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            p.x = nx + (dx / d) * r;
            p.z = nz + (dz / d) * r;
          } else {
            // centro dentro do retângulo: empurra pela menor penetração
            const pen = [p.x - c.minX + r, c.maxX - p.x + r, p.z - c.minZ + r, c.maxZ - p.z + r];
            const i = pen.indexOf(Math.min(...pen));
            if (i === 0) p.x = c.minX - r; else if (i === 1) p.x = c.maxX + r; else if (i === 2) p.z = c.minZ - r; else p.z = c.maxZ + r;
          }
        }
      }
      for (const c of this.circles) {
        if (c.enabled && !c.enabled()) continue;
        const dx = p.x - c.x, dz = p.z - c.z;
        const d = Math.hypot(dx, dz), min = c.r + r;
        if (d < min && d > 1e-6) {
          p.x = c.x + (dx / d) * min;
          p.z = c.z + (dz / d) * min;
        }
      }
    }
    if(!this.onGroundExtension(p.x,p.z)) {
      p.x = Math.max(b.minX + r, Math.min(b.maxX - r, p.x));
      p.z = Math.max(b.minZ + r, Math.min(b.maxZ - r, p.z));
    }
    return p;
  }

  /** Algum obstáculo do nível `level` a menos de `r` de (x,z)? */
  blockedAt(x, z, r, level,footY=level==='mezz'?layout.mezzanine.height:0) {
    for (const c of this.nearby(x,z,r)) {
      if (c.level !== level || (c.enabled && !c.enabled())) continue;
      if(c.minY!==null&&(c.minY>footY+1.71||c.maxY<footY+0.06))continue;
      if(c.polygon){const h=polygonHit(c.polygon,x,z);if(h.inside||h.distance<r)return true;continue;}
      const dx = Math.max(c.minX - x, 0, x - c.maxX), dz = Math.max(c.minZ - z, 0, z - c.maxZ);
      if (dx * dx + dz * dz < r * r) return true;
    }
    if(level===null&&this.circles.some(c=>(!c.enabled||c.enabled())&&Math.hypot(x-c.x,z-c.z)<r+c.r)) return true;
    return false;
  }

  /** Ponto válido para teleporte? (dentro do galpão, fora de máquinas e áreas perigosas) */
  isTeleportValid(x, z, margin = 0.35) {
    const b = layout.building;
    if ((x < b.minX + margin || x > b.maxX - margin || z < b.minZ + margin || z > b.maxZ - margin) && !this.onGroundExtension(x,z)) return false;
    for (const n of this.noTeleport) if ((!n.enabled || n.enabled()) && x > n.minX - margin && x < n.maxX + margin && z > n.minZ - margin && z < n.maxZ + margin && !n.exclusions.some(e=>x>e.minX&&x<e.maxX&&z>e.minZ&&z<e.maxZ)) return false;
    for (const c of this.nearby(x,z,margin)) {
      if (c.level || (c.enabled && !c.enabled())) continue;
      if(c.polygon) {const h=polygonHit(c.polygon,x,z);if(h.inside||h.distance<margin)return false;continue;}
      if (x > c.minX - margin && x < c.maxX + margin && z > c.minZ - margin && z < c.maxZ + margin) return false;
    }
    for (const c of this.circles) if (Math.hypot(x - c.x, z - c.z) < c.r + margin) return false;
    return true;
  }
}

export const colliders = new ColliderWorld();
