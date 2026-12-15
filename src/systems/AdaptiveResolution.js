/** Pixel density governor for touch-screen devices; XR and explicit diagnostic overrides are excluded. */
export class AdaptiveResolution {
  constructor(renderer, ceiling) {
    this.renderer=renderer;this.ceiling=ceiling;this.enabled=true;this.lastRatio=renderer.getPixelRatio();
    this.reset();
  }
  reset(){this.elapsed=0;this.frames=0;this.fastSeconds=0;}
  update(frameMs,inVR=false){
    if(!this.enabled||inVR||this.renderer.xr.isPresenting){this.reset();return;}
    if(Math.abs(this.renderer.getPixelRatio()-this.lastRatio)>.001){this.enabled=false;this.reset();return;}
    if(!Number.isFinite(frameMs)||frameMs<=0){this.reset();return;}
    this.elapsed+=frameMs;this.frames++;
    if(this.elapsed<1000)return;
    const mean=this.elapsed/this.frames,seconds=this.elapsed/1000;let ratio=this.lastRatio;
    if(mean>28){ratio=Math.max(.6,ratio-.1);this.fastSeconds=0;}
    else if(mean<18){this.fastSeconds+=seconds;if(this.fastSeconds>=3){ratio=Math.min(this.ceiling,ratio+.1);this.fastSeconds=0;}}
    else this.fastSeconds=0;
    this.elapsed=0;this.frames=0;
    if(Math.abs(ratio-this.lastRatio)>.001){this.renderer.setPixelRatio(+ratio.toFixed(3));this.lastRatio=this.renderer.getPixelRatio();}
  }
}
