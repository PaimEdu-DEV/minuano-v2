import { cyl } from '../scene/Prims.js';

/** Shared angled pop-up wheels used by the original sorter and the nine Vibra outlets. */
export function sorterWheels(parent) {
  for(let i=0;i<5;i++) for(let k=0;k<4;k++) {
    const wheel=cyl(parent,0.04,0.025,'plasticGray',-0.36+i*0.18,-0.025,-0.21+k*0.14,{segments:10,cast:false});
    wheel.rotation.set(Math.PI/2,0,Math.PI/4,'YXZ');
  }
}
