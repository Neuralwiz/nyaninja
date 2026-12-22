// Integer tick authority; rendering interpolates without advancing simulation.
export function createMotionClock({hz=120,maxCatchUp=8}={}){
 if(!Number.isInteger(hz)||hz<30||hz>240||!Number.isInteger(maxCatchUp)||maxCatchUp<1||maxCatchUp>32)throw Error('CLOCK_CONFIG_INVALID');
 let tick=0,carry=0,playing=false;
 const snapshot=()=>Object.freeze({tick,hz,time:tick/hz,alpha:carry,playing});
 return Object.freeze({
  snapshot,
  play(){playing=true;return snapshot();},
  pause(){playing=false;return snapshot();},
  seek(next){if(!Number.isSafeInteger(next)||next<0)throw Error('CLOCK_TICK_INVALID');tick=next;carry=0;return snapshot();},
  advance(seconds,step){
   if(!Number.isFinite(seconds)||seconds<0||seconds>60||typeof step!=='function')throw Error('CLOCK_ADVANCE_INVALID');
   if(!playing)return {...snapshot(),steps:0,droppedTicks:0};
   const total=carry+seconds*hz,whole=Math.floor(total+1e-9),count=Math.min(whole,maxCatchUp);
   if(!Number.isSafeInteger(tick+count))throw Error('CLOCK_TICK_OVERFLOW');
   carry=Math.max(0,total-whole);
   for(let i=0;i<count;i++){step({tick:tick+1,time:(tick+1)/hz,dt:1/hz});tick++;}
   return {...snapshot(),steps:count,droppedTicks:whole-count};
  }
 });
}
