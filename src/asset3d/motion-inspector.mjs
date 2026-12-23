import {readGlb, readAccessor, sampleNodePose} from '../../demo/studio/asset3d/asset-gltf-core.js';
// Measure the exported artifact, not the model's description of its motion.
export function inspectMotion(bytes,{samples=33}={}){
 if(!Number.isInteger(samples)||samples<3||samples>65)throw Error('MOTION_SAMPLE_LIMIT');
 const {doc,bin}=readGlb(bytes);
 const nodes=doc.nodes||[],animations=doc.animations||[];
 if(nodes.length>128||animations.length>16)throw Error('MOTION_COMPLEXITY_LIMIT');
 const joints=[...new Set((doc.skins||[]).flatMap(s=>s.joints||[]))];
 const reports=[];
 for(let index=0;index<animations.length;index++){
  const clip=animations[index];
  if(clip.samplers.length>129||clip.channels.length>129)throw Error('MOTION_COMPLEXITY_LIMIT');
  const duration=Math.max(0,...clip.samplers.map(s=>{
   const a=doc.accessors[s.input];
   if(a?.type!=='SCALAR'||a.componentType!==5126||!Number.isInteger(a.count)||a.count<1||a.count>120)throw Error('MOTION_TIME_ACCESSOR_INVALID');
   const times=readAccessor(doc,bin,s.input);
   for(let i=0;i<times.length;i++)if(!Number.isFinite(times[i])||times[i]<0||(i&&times[i]<=times[i-1]))throw Error('MOTION_TIME_INVALID');
   return times[times.length-1];
  }));
  if(!Number.isFinite(duration)||duration<=0||duration>12){reports.push({name:clip.name,status:'not_run',reason:'duration_unavailable'});continue;}
  // Include authored transform targets, even for rigid or non-skeletal assets.
  const targets=[...new Set([...joints,...clip.channels.filter(c=>['translation','rotation','scale'].includes(c.target?.path)).map(c=>c.target.node)])];
  if(targets.some(n=>!Number.isInteger(n)||n<0||n>=nodes.length))throw Error('MOTION_TARGET_INVALID');
  const cache=new Map(),frames=[];
  for(let i=0;i<samples;i++){
   const pose=sampleNodePose(doc,bin,index,duration*i/(samples-1),cache);
   const frame=targets.map(j=>pose.position[j]);
   if(frame.some(p=>!p||p.length!==3||Array.from(p).some(x=>!Number.isFinite(x))))throw Error('MOTION_NONFINITE');
   frames.push(frame);
  }
  const distance=(a,b)=>Math.hypot(...a.map((x,k)=>x-b[k]));
  const dt=duration/(samples-1);
  if(!Number.isFinite(dt)||dt<=0||dt*dt===0)throw Error('MOTION_SAMPLE_INTERVAL_INVALID');
  const metrics=targets.map((node,j)=>{
   const path=frames.slice(1).map((f,i)=>distance(f[j],frames[i][j]));
   let acceleration=0, peakAccelerationTime=null;
   for(let i=2;i<frames.length;i++){
    const measured=Math.hypot(...frames[i][j].map((x,k)=>x-2*frames[i-1][j][k]+frames[i-2][j][k]))/(dt*dt);
    if(!Number.isFinite(measured))throw Error('MOTION_METRIC_NONFINITE');
    if(measured>acceleration){acceleration=measured;peakAccelerationTime=(i-1)*dt;}
   }
   if(path.some(x=>!Number.isFinite(x))||!Number.isFinite(path.reduce((a,b)=>a+b,0))||!Number.isFinite(Math.max(0,...path)/dt)||!Number.isFinite(distance(frames[0][j],frames.at(-1)[j])))throw Error('MOTION_METRIC_NONFINITE');
   return {node,name:nodes[node]?.name??String(node),travel:path.reduce((a,b)=>a+b,0),peakSpeed:Math.max(0,...path)/dt,peakAcceleration:acceleration,peakAccelerationTime,loopGap:distance(frames[0][j],frames.at(-1)[j])};
  });
  // Refine around observed acceleration peaks, retaining the uniform baseline.
  const centers=[...new Set(metrics.map(m=>m.peakAccelerationTime).filter(Number.isFinite))].sort((a,b)=>a-b).slice(0,8);
  const refinement=[];
  for(const center of centers){
   const times=[center-dt/2,center,center+dt/2];
   if(times[0]<0||times[2]>duration)continue;
   const poses=times.map(t=>sampleNodePose(doc,bin,index,t,cache));
   let peak=0;
   for(const node of targets){
    const p=poses.map(p=>p.position[node]);
    if(p.some(v=>!v||v.length!==3||Array.from(v).some(x=>!Number.isFinite(x))))throw Error('MOTION_NONFINITE');
    const value=Math.hypot(...Array.from(p[1],(x,k)=>p[2][k]-2*x+p[0][k]))/((dt/2)**2);
    if(!Number.isFinite(value))throw Error('MOTION_METRIC_NONFINITE');
    peak=Math.max(peak,value);
   }
   refinement.push({timeSeconds:center,intervalSeconds:dt/2,peakAcceleration:peak});
  }
  reports.push({refinement:{method:'bounded_peak_refinement',windows:refinement,coverage:'observed_peaks_only',missedEventsPossible:true},name:clip.name,status:targets.length?'measured':'not_run',duration,samples,measurement:'world_position_only',metrics});
 }
 return {status:reports.some(r=>r.status==='measured')?'measured':'not_run',clips:reports,visualQuality:'not_run',physicalValidity:'not_run'};
}
