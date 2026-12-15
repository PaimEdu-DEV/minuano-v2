// Explicit feasibility adjustments to DWG v2. The source JSON is never changed.
export const heightAdjustments = [
      'M2-OUT: sobe na reta oeste, depois de passar sob ALIM; os pontos originais exigiam mais de 30 graus.',
      'M3-OUT: passa sob ALIM e sobe na reta oeste, paralela a M2-OUT.'
    ];
export function resolvedVibraConveyors(source) {
    const specs=structuredClone(source.conveyors);
    const north=specs.find(c=>c.id==='L1-N'),mesa=specs.find(c=>c.id==='MESA');
    north.points[0].z=-11.4;
    mesa.points=[{x:6.12,z:-10.4},{x:6.12,z:-11.4}];mesa.width=north.width;mesa.rollers=true;mesa.cornerRadius=0;mesa.levels=[{all:3.3}];
    const f2=specs.find(c=>c.id==='F2'),f3=specs.find(c=>c.id==='F3'),aux=specs.find(c=>c.id==='AUX');
    f2.points=[{x:6.12,z:-10.4},{x:1.13,z:-10.4},{x:1.13,z:-7.2}];f2.cornerRadius=0.75;
    f3.points=[{x:6.12,z:-10.4},{x:4.5,z:-9.3},{x:4.05,z:-8.9},{x:4.05,z:-7.2}];f3.cornerRadius=0.65;f3.maxAngle=35;f3.roughBelt=true;
    aux.points=[{x:6.12,z:-10.4},{x:7.65,z:-10.4},{x:7.65,z:-5.7}];aux.cornerRadius=0.75;aux.endStop=true;
    for(const c of [f2,f3,aux]) {c.inclinedCurves=true;c.levels=[{at:c.points[0],y:3.3},{at:c.points.at(-1),y:0.9}];}
    const m2=specs.find(s=>s.id==='M2-OUT');m2.cornerRadius=0.35;m2.levels=[{at:m2.points[0],y:0.9},{at:{x:-5.42,z:-0.5},y:0.9},{at:{x:-5.42,z:-5.5},y:3.3},{at:m2.points.at(-1),y:3.3}];
    const m3=specs.find(s=>s.id==='M3-OUT');m3.points[1].z=-0.25;m3.points[2].z=-0.25;m3.levels=[{at:m3.points[0],y:0.9},{at:{x:-4.73,z:-1.4},y:0.9},{at:{x:-4.73,z:-6.4},y:3.3},{at:m3.points.at(-1),y:3.3}];
    return specs;
}
export const dispatchRoute={id:'GF-DISPATCH',kind:'box',width:0.65,cornerRadius:0.35,points:[{x:-4.66,z:-20.65},{x:-3,z:-20.65},{x:-3,z:-18.65},{x:-6.3,z:-18.65}],levels:[{at:{x:-4.66,z:-20.65},y:3.3},{at:{x:-4.8,z:-18.65},y:1.2},{at:{x:-6.3,z:-18.65},y:1.2}]};
