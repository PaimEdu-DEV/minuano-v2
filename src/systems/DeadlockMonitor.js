/** Development diagnostic: reports individual cartons, including intentional holding zones. */
export class DeadlockMonitor {
  constructor(){this.states=new WeakMap();this.events=[];this.maxStopped=0;this.maxTransitStopped=0;}
  update(network,dt,running) {
    if(!running)return;
    for(const line of network.lines)for(const b of line.boxes) {
      const p=b.tp;if(!p)continue;
      let state=this.states.get(b);
      if(!state||Math.hypot(p.x-state.x,p.y-state.y,p.z-state.z)>0.005) {
        state={x:p.x,y:p.y,z:p.z,seconds:0,reported:false};this.states.set(b,state);
      } else state.seconds+=dt;
      const planned=!!line.spec.endStop||line.id.startsWith('DIST-')||(!line.output&&line.id.endsWith('-FEED'));
      this.maxStopped=Math.max(this.maxStopped,state.seconds);
      if(!planned)this.maxTransitStopped=Math.max(this.maxTransitStopped,state.seconds);
      if(state.seconds<=10||state.reported)continue;
      state.reported=true;
      const ahead=line.boxes[line.boxes.indexOf(b)-1];
      const event={time:+network.time.toFixed(2),box:b.id,line:line.id,seconds:+state.seconds.toFixed(2),planned,
        reason:b.blockedBy?`BoxTraffic: ${b.blockedBy.id} / ${b.blockedBy.onConveyor?.id}`:b.waitReason??(ahead?`fila atras de ${ahead.id}`:planned?'aguarda retirada / mesa de camada':'limite de transferencia'),next:b.itinerary?.[1]?.id};
      this.events.push(event);console.warn('[VIBRA DEADLOCK >10s]',event);
    }
  }
}
