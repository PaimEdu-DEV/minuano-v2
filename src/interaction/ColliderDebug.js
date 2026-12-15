import { layout } from '../config/layout.js';
import * as THREE from 'three';
import {colliders} from './Colliders.js';

export class ColliderDebug {
  constructor(scene) {this.root=new THREE.Group();this.root.name='K-AllColliders';this.root.visible=false;this.root.userData.noBake=true;scene.add(this.root);}
  state() {return colliders.rects.filter(c=>c.enabled).map(c=>c.enabled()?1:0).join('');}
  update() {if(this.root.visible&&this.lastState!==this.state()){this.root.visible=false;this.toggle();}}
  toggle() {
    if(this.root.visible){this.root.visible=false;return false;}
    for(const child of [...this.root.children]){child.geometry.dispose();child.material.dispose();this.root.remove(child);}
    const points=[],edge=(a,b)=>points.push(...a,...b);
    for(const c of colliders.rects) {
      if(c.enabled&&!c.enabled())continue;
      const y=c.minY??(c.level?layout.mezzanine.height:0),top=c.maxY??y+1.7;
      const p=c.polygon??[{x:c.minX,z:c.minZ},{x:c.maxX,z:c.minZ},{x:c.maxX,z:c.maxZ},{x:c.minX,z:c.maxZ}];
      for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length];edge([a.x,y,a.z],[b.x,y,b.z]);edge([a.x,top,a.z],[b.x,top,b.z]);edge([a.x,y,a.z],[a.x,top,a.z]);}
    }
    for(const c of colliders.circles)for(let i=0;i<48;i++) {
      if(c.enabled&&!c.enabled())continue;
      const a=i*Math.PI/24,b=(i+1)*Math.PI/24;
      for(const y of [0,1.7])edge([c.x+c.r*Math.cos(a),y,c.z+c.r*Math.sin(a)],[c.x+c.r*Math.cos(b),y,c.z+c.r*Math.sin(b)]);
    }
    for(const c of colliders.noTeleport) {
      const p=[[c.minX,0.03,c.minZ],[c.maxX,0.03,c.minZ],[c.maxX,0.03,c.maxZ],[c.minX,0.03,c.maxZ]];
      for(let i=0;i<4;i++)edge(p[i],p[(i+1)%4]);
    }
    const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
    this.root.add(new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0xff2020,depthTest:false,transparent:true,opacity:0.65})));
    this.lastState=this.state();this.root.visible=true;return true;
  }
}
