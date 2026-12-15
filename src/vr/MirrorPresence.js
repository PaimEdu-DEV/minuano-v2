import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';

const p=new THREE.Vector3(),q=new THREE.Quaternion(),s=new THREE.Vector3();
const qa=new THREE.Quaternion(),qb=new THREE.Quaternion();
const names=['left','right'];
const round=n=>Math.round(n*10000)/10000;
function pose(object){object.updateWorldMatrix(true,false);object.matrixWorld.decompose(p,q,s);return [p.x,p.y,p.z,q.x,q.y,q.z,q.w].map(round);}
function applyPose(object,a,b,k){
  object.position.set(a[0],a[1],a[2]).lerp(p.set(b[0],b[1],b[2]),k);
  qa.fromArray(a,3);qb.fromArray(b,3);object.quaternion.slerpQuaternions(qa,qb,k);
}

/** The same controller assets and wrist UI, driven by the authority's real input state. */
export class MirrorPresence {
  constructor(app,mirror){
    this.app=app;this.mirror=mirror;this.controllers={};
    this.factory=new XRControllerModelFactory();
    this.factory.setPath(new URL(`${import.meta.env.BASE_URL}xr-profiles`,location.href).href);
    for(const name of names){
      const grip=mirror.hands[name],rayRoot=new THREE.Group();rayRoot.visible=false;app.scene.add(rayRoot);
      const ray=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,0,-1)]),new THREE.LineBasicMaterial({transparent:true,opacity:.6}));
      rayRoot.add(ray);
      const dot=new THREE.Mesh(new THREE.SphereGeometry(.012,10,8),new THREE.MeshBasicMaterial({color:0x4cd07d}));dot.visible=false;app.scene.add(dot);
      const model=this.factory.createControllerModel(grip);grip.add(model);
      this.controllers[name]={grip,rayRoot,ray,dot,model,input:null};
    }
  }

  capture(){
    const app=this.app;
    const hands=names.map(name=>{
      const hand=app.vrControllers.hands[name];if(!hand)return null;
      const gamepad=hand.source?.gamepad;
      return {profiles:hand.source?.profiles??['generic-trigger-squeeze-thumbstick'],
        p:pose(hand.ctrl),rv:+hand.ray.visible,rl:round(hand.ray.scale.z),rc:hand.rayMat.color.getHex(),
        dot:hand.dot.visible?pose(hand.dot).slice(0,3):null,
        buttons:gamepad?Array.from(gamepad.buttons,b=>[Math.round(b.value*255),+b.pressed,+b.touched]):[],
        axes:gamepad?Array.from(gamepad.axes,x=>Math.round(x*127)):[],
        trigger:+hand.triggerHeld,squeeze:+hand.squeezeHeld,teleport:+hand.teleportAim};
    });
    const t=app.teleport,w=app.wrist;
    const arc=[];
    if(t.arc.visible){const a=t.arc.geometry.attributes.position;for(let i=0;i<t.arc.geometry.drawRange.count;i++)arc.push(Math.round(a.getX(i)*1000),Math.round(a.getY(i)*1000),Math.round(a.getZ(i)*1000));}
    return {hands,arc,teleport:[+t.arc.visible,+t.reticle.visible,+t.pads.visible,t.arcMat.color.getHex(),...pose(t.reticle)],
      fade:[+t.fade.visible,round(t.fadeMat.opacity)],
      wrist:{visible:!!w.mesh.parent&&w.visible,page:w.page,sel:w.sel,pick:w.pick,msg:w.msg,plantN:w.plantN,floorSet:w.floorSet,exitSet:w.exitSet,cfg:w.cfg,
        p:[w.mesh.position.x,w.mesh.position.y,w.mesh.position.z],q:w.mesh.quaternion.toArray()}};
  }

  apply(a,b,k){
    if(!a)return;b??=a;
    for(let i=0;i<names.length;i++){
      const remote=a.hands?.[i],next=b.hands?.[i]??remote,c=this.controllers[names[i]];
      c.grip.visible=!!remote;c.rayRoot.visible=!!remote&&!!remote.rv;c.dot.visible=!!remote?.dot;
      if(!remote)continue;
      if(!c.input||c.profile!==remote.profiles.join('|')){
        if(c.input)c.grip.dispatchEvent({type:'disconnected'});
        c.profile=remote.profiles.join('|');
        c.input={handedness:names[i],profiles:remote.profiles,targetRayMode:'tracked-pointer',gamepad:{buttons:[],axes:[]}};
        c.grip.dispatchEvent({type:'connected',data:c.input});
      }
      const pad=c.input.gamepad;
      const values=remote.buttons??[],axes=remote.axes??[];
      for(let j=0;j<values.length;j++){
        const v=values[j],button=pad.buttons[j]??= {};
        button.value=v[0]/255;button.pressed=!!v[1];button.touched=!!v[2];
      }
      pad.buttons.length=values.length;
      for(let j=0;j<axes.length;j++)pad.axes[j]=axes[j]/127;
      applyPose(c.rayRoot,remote.p,next.p,k);
      c.ray.scale.z=THREE.MathUtils.lerp(remote.rl,next.rl,k);c.ray.material.color.setHex(remote.rc);
      if(remote.dot){c.dot.position.fromArray(remote.dot);if(next.dot)c.dot.position.lerp(p.fromArray(next.dot),k);}
      c.triggerHeld=!!remote.trigger;c.squeezeHeld=!!remote.squeeze;
    }
    const t=this.app.teleport,data=a.teleport,next=b.teleport;
    t.arc.visible=!!data[0];t.reticle.visible=!!data[1];t.pads.visible=!!data[2];
    t.arcMat.color.setHex(data[3]);t.reticleMat.color.setHex(data[3]);
    applyPose(t.reticle,data.slice(4),next.slice(4),k);
    const arc=a.arc??[],nextArc=b.arc??arc;
    if(arc.length){const positions=t.arc.geometry.attributes.position;const blend=arc.length===nextArc.length;
      for(let i=0;i<arc.length/3;i++)positions.setXYZ(i,(blend?THREE.MathUtils.lerp(arc[i*3],nextArc[i*3],k):arc[i*3])/1000,(blend?THREE.MathUtils.lerp(arc[i*3+1],nextArc[i*3+1],k):arc[i*3+1])/1000,(blend?THREE.MathUtils.lerp(arc[i*3+2],nextArc[i*3+2],k):arc[i*3+2])/1000);
      positions.needsUpdate=true;t.arc.geometry.setDrawRange(0,arc.length/3);
    }
    const w=this.app.wrist;
    if(w.mesh.parent!==this.mirror.hands.left)this.mirror.hands.left.add(w.mesh);Object.assign(w,a.wrist);
    w.pick=a.wrist.pick??null;w.floorSet=a.wrist.floorSet??null;w.exitSet=a.wrist.exitSet??null;
    w.mesh.visible=a.wrist.visible;w.mesh.position.fromArray(a.wrist.p);w.mesh.quaternion.fromArray(a.wrist.q);
    const signature=JSON.stringify(a.wrist);
    if(signature!==this.wristSignature){this.wristSignature=signature;w.draw();w.syncButtons();}
    t.fade.visible=!!a.fade[0];t.fadeMat.opacity=a.fade[1];
    if(t.fade.parent!==this.mirror.camera)this.mirror.camera.add(t.fade);
  }

  applyFastInputs(inputs){
    if(!inputs)return;
    for(let i=0;i<2;i++){
      const controller=this.controllers[names[i]],buttons=controller.input?.gamepad.buttons;if(!buttons)continue;
      for(let j=0;j<inputs[i].length;j++){const value=inputs[i][j],button=buttons[j]??={};button.value=(value>>2)/255;button.pressed=!!(value&2);button.touched=!!(value&1);}
    }
  }
}
