// Reused deterministic mathematical primitives from Ninja textures.ts; no renderer dependency.
export function createRng(seed:number){
 let a=(seed>>>0)||1;
 return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}
const hash2=(x:number,y:number,seed:number)=>{
 let h=(x*374761393+y*668265263+seed*1442695041)|0;
 h=Math.imul(h^(h>>>13),1274126177);h^=h>>>16;return (h>>>0)/4294967296;
};
const fade=(t:number)=>t*t*(3-2*t);
/** Periodic value noise: tiles over `period` lattice cells. */
export function valueNoise(x:number,y:number,period:number,seed:number){
 const xi=Math.floor(x),yi=Math.floor(y),xf=x-xi,yf=y-yi;
 const w=(v:number)=>((v%period)+period)%period;
 const a=hash2(w(xi),w(yi),seed),b=hash2(w(xi+1),w(yi),seed),c=hash2(w(xi),w(yi+1),seed),d=hash2(w(xi+1),w(yi+1),seed);
 const u=fade(xf),v=fade(yf);
 return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
}
/** Tileable fractal noise in 0..1 for texture coordinates u,v in 0..1. */
export function fbm(u:number,v:number,octaves:number,basePeriod:number,seed:number){
 let sum=0,amp=.5,norm=0,period=basePeriod;
 for(let o=0;o<octaves;o++){sum+=amp*valueNoise(u*period,v*period,period,seed+o*97);norm+=amp;amp*=.5;period*=2;}
 return sum/norm;
}
/** Smooth 3D-ish noise for world space (non periodic), used by terrain and rocks. */
export function noise2(x:number,y:number,seed=1){
 const xi=Math.floor(x),yi=Math.floor(y),xf=x-xi,yf=y-yi;
 const a=hash2(xi,yi,seed),b=hash2(xi+1,yi,seed),c=hash2(xi,yi+1,seed),d=hash2(xi+1,yi+1,seed);
 const u=fade(xf),v=fade(yf);
 return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v;
}
export function fbm2(x:number,y:number,octaves=4,seed=1){
 let sum=0,amp=.5,norm=0,f=1;
 for(let o=0;o<octaves;o++){sum+=amp*noise2(x*f,y*f,seed+o*31);norm+=amp;amp*=.5;f*=2.03;}
 return sum/norm;
}
export function noise3(x:number,y:number,z:number,seed=1){
 return (noise2(x+z*.71,y-z*.37,seed)+noise2(y+x*.53,z+y*.29,seed+7)+noise2(z-x*.41,x+z*.61,seed+13))/3;
}

/** Tileable Voronoi (F1, F2, cell id) over a jittered `cells`×`cells` grid. */
export function voronoi(u:number,v:number,cells:number,seed:number,jitter=.85){
 const x=u*cells,y=v*cells,xi=Math.floor(x),yi=Math.floor(y);
 let f1=9,f2=9,id=0;
 for(let oy=-1;oy<=1;oy++)for(let ox=-1;ox<=1;ox++){
  const cx=xi+ox,cy=yi+oy,wx=((cx%cells)+cells)%cells,wy=((cy%cells)+cells)%cells;
  const px=cx+.5+(hash2(wx,wy,seed)-.5)*jitter,py=cy+.5+(hash2(wx,wy,seed+3)-.5)*jitter;
  const d=Math.hypot(px-x,py-y);
  if(d<f1){f2=f1;f1=d;id=hash2(wx,wy,seed+11);}else if(d<f2)f2=d;
 }
 return {f1,f2,edge:f2-f1,id};
}

