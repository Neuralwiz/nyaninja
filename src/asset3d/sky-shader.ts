/**
 * Ninja Sky: one data recipe → one physically-motivated, animated sky. Pure data + GLSL, no
 * three.js, so the same shader runs in every Foundation game (skyKit.ts) and in the Creative
 * Studio preview (public/sky-core.js, types erased). Ninja's sky director (src/sky-director.mjs)
 * writes the recipe from the owner's words; lighting, fog and reflections follow the same recipe.
 *
 * Layers, back to front: gradient with a sun-side horizon band and haze · stars (twinkling) ·
 * Milky Way with dust lanes · nebula · aurora curtains · up to three celestial bodies (banded
 * planets, rings, eclipse with corona) · sun disc and glow · clouds lit from the sun (silver
 * lining, sunset rims) · lightning.
 */
export const SKY_SCHEMA='ninja.sky/v1';
export type Hex=string;
export interface SkyBody {dir:[number,number,number];radius:number;base:Hex;band:Hex;atmo:Hex;eclipse?:number;rings?:number}
export interface SkyRecipe {
 schema:'ninja.sky/v1';mood:string;seed:number;
 zenith:Hex;horizon:Hex;ground:Hex;haze:Hex;horizonGlow:number;
 sun:{dir:[number,number,number];color:Hex;size:number;glow:number;visible:boolean};
 clouds:{cover:number;density:number;scale:number;speed:number;top:Hex;bottom:Hex;rim:Hex};
 stars:{density:number;brightness:number;milkyWay:number;milkyTilt:number;twinkle:number};
 nebula:{intensity:number;a:Hex;b:Hex};aurora:{intensity:number;a:Hex;b:Hex};
 bodies:SkyBody[];
 particles:{kind:'none'|'embers'|'snow'|'spores'|'dust'|'ash';color:Hex;density:number};
 lightning:number;
 lighting:{key:Hex;keyIntensity:number;hemiSky:Hex;hemiGround:Hex;hemi:number;fog:Hex;fogDensity:number;exposure:number;bloom:number;env:number;godRays:number};
}
const HEX=/^#[0-9a-f]{6}$/i;
const n=(v:unknown,lo:number,hi:number,d:number)=>{const x=Number(v);return Number.isFinite(x)?Math.min(hi,Math.max(lo,x)):d;};
const h=(v:unknown,d:Hex):Hex=>typeof v==='string'&&HEX.test(v)?v.toLowerCase():d;
const dir=(v:unknown,d:[number,number,number]):[number,number,number]=>{
 const a=Array.isArray(v)&&v.length===3?v.map(Number):d;if(!a.every(Number.isFinite))return d;
 const l=Math.hypot(a[0],a[1],a[2])||1;return [a[0]/l,a[1]/l,a[2]/l];
};
/** Bounded copy of a recipe from content.ts, chat or the network. Unknown fields are dropped. */
export function normalizeSky(input:Partial<SkyRecipe>|null|undefined):SkyRecipe{
 const r=(input||{}) as Partial<SkyRecipe>&Record<string,any>,s=r.sun||{} as any,c=r.clouds||{} as any,st=r.stars||{} as any,
  ne=r.nebula||{} as any,au=r.aurora||{} as any,p=r.particles||{} as any,l=r.lighting||{} as any;
 return {schema:'ninja.sky/v1',mood:String(r.mood||'custom').replace(/[^a-z0-9_-]/gi,'').slice(0,40)||'custom',seed:Math.floor(n(r.seed,0,2**31,1)),
  zenith:h(r.zenith,'#1d4f8a'),horizon:h(r.horizon,'#b9d6ea'),ground:h(r.ground,'#4a4036'),haze:h(r.haze,'#c8d8e4'),horizonGlow:n(r.horizonGlow,0,3,.3),
  sun:{dir:dir(s.dir,[.4,.6,-.7]),color:h(s.color,'#fff1d6'),size:n(s.size,.002,.2,.012),glow:n(s.glow,0,4,1),visible:s.visible!==false},
  clouds:{cover:n(c.cover,0,1,.4),density:n(c.density,0,1,.8),scale:n(c.scale,.2,4,1),speed:n(c.speed,0,3,.4),top:h(c.top,'#ffffff'),bottom:h(c.bottom,'#9aa6b4'),rim:h(c.rim,'#fff0d0')},
  stars:{density:n(st.density,0,1,0),brightness:n(st.brightness,0,3,1),milkyWay:n(st.milkyWay,0,2,0),milkyTilt:n(st.milkyTilt,-1.6,1.6,.6),twinkle:n(st.twinkle,0,1,.5)},
  nebula:{intensity:n(ne.intensity,0,2,0),a:h(ne.a,'#5a2a8a'),b:h(ne.b,'#1a6a8a')},
  aurora:{intensity:n(au.intensity,0,2,0),a:h(au.a,'#3affb0'),b:h(au.b,'#8a4aff')},
  bodies:(Array.isArray(r.bodies)?r.bodies:[]).slice(0,3).map((b:any)=>({dir:dir(b?.dir,[0,.3,-1]),radius:n(b?.radius,.01,.6,.1),base:h(b?.base,'#8a9ab0'),
   band:h(b?.band,'#c8d4e0'),atmo:h(b?.atmo,'#a8d8ff'),eclipse:n(b?.eclipse,0,1,0),rings:n(b?.rings,0,1,0)})),
  particles:{kind:['embers','snow','spores','dust','ash'].includes(p.kind)?p.kind:'none',color:h(p.color,'#ffffff'),density:n(p.density,0,1,.5)},
  lightning:n(r.lightning,0,1,0),
  lighting:{key:h(l.key,'#fff1d6'),keyIntensity:n(l.keyIntensity,0,6,2.4),hemiSky:h(l.hemiSky,'#9fc4e8'),hemiGround:h(l.hemiGround,'#4a4036'),hemi:n(l.hemi,0,3,.8),
   fog:h(l.fog,'#c0d0dc'),fogDensity:n(l.fogDensity,0,.08,.016),exposure:n(l.exposure,.3,2.5,1),bloom:n(l.bloom,0,2,.6),env:n(l.env,0,3,1),godRays:n(l.godRays,0,2,.6)}};
}
/** Hex → linear RGB triple (the shader works in linear light). */
export function linear(hex:Hex):[number,number,number]{
 const v=parseInt(hex.slice(1),16),c=(x:number)=>{const s=x/255;return s<=.04045?s/12.92:Math.pow((s+.055)/1.055,2.4);};
 return [c((v>>16)&255),c((v>>8)&255),c(v&255)];
}
/** Uniform values for a recipe (shared by three.js and the raw WebGL preview). */
export function skyUniformValues(recipe:SkyRecipe){
 const r=recipe,b=[0,1,2].map(i=>r.bodies[i]);
 const milkyNormal=[Math.sin(r.stars.milkyTilt),Math.cos(r.stars.milkyTilt)*.35,Math.cos(r.stars.milkyTilt)];
 const ml=Math.hypot(milkyNormal[0],milkyNormal[1],milkyNormal[2]);
 return {
  uZenith:linear(r.zenith),uHorizon:linear(r.horizon),uGround:linear(r.ground),uHaze:linear(r.haze),uHorizonGlow:r.horizonGlow,
  uSunDir:r.sun.dir,uSunColor:linear(r.sun.color),uSunSize:r.sun.size,uSunGlow:r.sun.glow,uSunVisible:r.sun.visible?1:0,
  uCloudCover:r.clouds.cover,uCloudDensity:r.clouds.density,uCloudScale:r.clouds.scale,uCloudSpeed:r.clouds.speed,
  uCloudTop:linear(r.clouds.top),uCloudBottom:linear(r.clouds.bottom),uCloudRim:linear(r.clouds.rim),
  uStars:r.stars.density,uStarBright:r.stars.brightness,uMilky:r.stars.milkyWay,uMilkyNormal:milkyNormal.map(x=>x/ml),uTwinkle:r.stars.twinkle,
  uNebula:r.nebula.intensity,uNebulaA:linear(r.nebula.a),uNebulaB:linear(r.nebula.b),
  uAurora:r.aurora.intensity,uAuroraA:linear(r.aurora.a),uAuroraB:linear(r.aurora.b),
  uBodies:r.bodies.length,
  uBodyDir:b.map(x=>x?[...x.dir,x.radius]:[0,1,0,0]),uBodyBase:b.map(x=>x?[...linear(x.base),x.eclipse||0]:[0,0,0,0]),
  uBodyAtmo:b.map(x=>x?[...linear(x.atmo),x.rings||0]:[0,0,0,0]),uBodyBand:b.map(x=>x?linear(x.band):[0,0,0]),
  uSeed:(r.seed%997)/97,uFlash:0
 };
}
/** GLSL ES 1.0 body shared by both renderers: `vec3 skyColor(vec3 d)` in linear HDR. */
export const SKY_GLSL=`
uniform vec3 uZenith,uHorizon,uGround,uHaze,uSunDir,uSunColor,uCloudTop,uCloudBottom,uCloudRim,uMilkyNormal,uNebulaA,uNebulaB,uAuroraA,uAuroraB;
uniform float uHorizonGlow,uSunSize,uSunGlow,uSunVisible,uCloudCover,uCloudDensity,uCloudScale,uCloudSpeed,uStars,uStarBright,uMilky,uTwinkle,uNebula,uAurora,uBodies,uSeed,uFlash,uTime;
uniform vec4 uBodyDir[3];uniform vec4 uBodyBase[3];uniform vec4 uBodyAtmo[3];uniform vec3 uBodyBand[3];
float skH(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float skN(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
 return mix(mix(mix(skH(i),skH(i+vec3(1,0,0)),f.x),mix(skH(i+vec3(0,1,0)),skH(i+vec3(1,1,0)),f.x),f.y),
  mix(mix(skH(i+vec3(0,0,1)),skH(i+vec3(1,0,1)),f.x),mix(skH(i+vec3(0,1,1)),skH(i+vec3(1,1,1)),f.x),f.y),f.z);}
float skF(vec3 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*skN(p);p=p*2.02+vec3(1.7,9.2,3.1);a*=.5;}return s;}
float skF3(vec3 p){float s=0.,a=.5;for(int i=0;i<3;i++){s+=a*skN(p);p=p*2.03+vec3(5.1,1.3,7.7);a*=.5;}return s;}
vec3 skBodies(vec3 d,vec3 col,out float cover){
 cover=0.;
 for(int i=0;i<3;i++){
  if(float(i)>=uBodies)break;
  vec3 c=normalize(uBodyDir[i].xyz);float r=uBodyDir[i].w,ang=acos(clamp(dot(d,c),-1.,1.));
  vec3 base=uBodyBase[i].rgb,atmo=uBodyAtmo[i].rgb;float ecl=uBodyBase[i].w,rings=uBodyAtmo[i].w;
  vec3 tu=normalize(cross(c,vec3(0,1,0)+vec3(1e-4))),tv=cross(tu,c);
  vec2 q=vec2(dot(d-c,tu),dot(d-c,tv))/max(r,1e-4);
  // Rings behind the disc.
  if(rings>0.){vec2 rq=vec2(q.x*.94+q.y*.34,(q.y*.94-q.x*.34)/.28);float rr=length(rq);
   float band=smoothstep(1.35,1.45,rr)*(1.-smoothstep(2.25,2.4,rr))*(.55+.45*sin(rr*38.+uSeed));
   if(rq.y>0.||length(q)>1.)col=mix(col,mix(base,uBodyBand[i],.6)*(.5+.6*max(dot(normalize(uSunDir),c),.2)),band*rings*.85);}
  if(ang<r){
   float z=sqrt(max(0.,1.-dot(q,q)));vec3 nrm=normalize(q.x*tu+q.y*tv+z*(-c));
   float lam=max(dot(nrm,normalize(uSunDir)),0.);
   float bands=skF3(vec3(q.y*6.+uSeed,q.y*2.,uSeed))*.6+.4*sin(q.y*14.+skN(vec3(q*4.,uSeed))*3.);
   // Day: sky light fills the dark side; night: only the lit crescent shows.
   vec3 surf=mix(base,uBodyBand[i],clamp(bands,0.,1.))*(.06+lam*1.2+uSunVisible*.55);
   surf+=atmo*pow(1.-z,2.5)*(.35+lam);
   float side=smoothstep(-.2,.9,dot(nrm,normalize(uSunDir)));
   vec3 eclipsed=base*.012+mix(uBodyBand[i],base,.5)*bands*.025+atmo*pow(1.-z,7.)*(1.2+5.*side);
   col=mix(surf,eclipsed,ecl);cover=max(cover,smoothstep(r,r*.985,ang));
  }else{
   float e=(ang-r)/r;
   float tow=ecl>.5?.55+.45*smoothstep(-.6,.9,dot(normalize(d-c),normalize(uSunDir-c*dot(uSunDir,c)))):1.;
   col+=atmo*(exp(-e*(ecl>.5?14.:16.))*(ecl>.5?4.5:.5)+exp(-e*(ecl>.5?3.:8.))*(ecl>.5?.5:.12))*tow*(1.-cover);
   col+=atmo*exp(-e*1.6)*.08*ecl;
  }
 }
 return col;
}
vec3 skyColor(vec3 d){
 d=normalize(d);float y=d.y;vec3 sd=normalize(uSunDir);float mu=dot(d,sd);
 vec3 col=y>0.?mix(uHorizon,uZenith,pow(clamp(y,0.,1.),.45)):mix(uHorizon,uGround,pow(clamp(-y*2.5,0.,1.),.6));
 vec2 az=normalize(d.xz+vec2(1e-5)),saz=normalize(sd.xz+vec2(1e-5));
 col+=uSunColor*uHorizonGlow*pow(max(dot(az,saz),0.),3.)*exp(-abs(y)*5.)*.6;
 col=mix(col,uHaze,exp(-abs(y)*9.)*.55);
 float night=uStars;
 if(night>0.||uNebula>0.||uAurora>0.){
  float above=smoothstep(-.04,.2,y);
  float band=exp(-pow(dot(d,uMilkyNormal)/.22,2.));
  if(uMilky>0.){float dust=skF(d*5.+uSeed);float glow=skF3(d*2.3+uSeed*.7);
   col+=mix(vec3(.55,.6,.85),vec3(1.,.85,.7),glow)*band*uMilky*(.12+.25*glow)*smoothstep(.35,.75,glow+.2)*(1.-.75*smoothstep(.5,.7,dust))*above;}
  if(uNebula>0.){float f=skF(d*2.2+vec3(uSeed));col+=mix(uNebulaA,uNebulaB,skF3(d*3.1+4.))*pow(f,3.)*uNebula*1.6*above;}
  if(night>0.){
   for(int k=0;k<2;k++){float scale=k==0?120.:260.;vec3 p=d*scale,id=floor(p);float rnd=skH(id+uSeed);
    float dens=night*(k==0?.06:.22)*(1.+band*uMilky*3.);
    if(rnd>1.-dens){vec3 cpos=id+.5+(vec3(skH(id+1.7),skH(id+3.1),skH(id+5.3))-.5)*.6;float dd=length(p-cpos);
     float tw=1.-uTwinkle*.5*(1.+sin(uTime*(2.+rnd*5.)+rnd*60.));
     vec3 tint=mix(vec3(.7,.8,1.),vec3(1.,.85,.7),skH(id+9.));
     float core=smoothstep(k==0?.42:.3,0.,dd);col+=tint*core*core*uStarBright*(k==0?2.2:1.)*(.4+.6*rnd)*tw*above;}}
  }
  if(uAurora>0.&&y>.02){float x=atan(d.z,d.x);
   for(int k=0;k<2;k++){float fk=float(k);
    float edge=.2+fk*.09+.07*sin(x*(2.+fk)+uTime*.07+fk*2.)+.05*skF3(vec3(x*3.,uTime*.03,fk*7.));
    float above2=y-edge;float rays=.35+.65*pow(skN(vec3(x*55.+fk*9.,uTime*.25,fk)),2.);
    float curtain=above2>0.?exp(-above2*(7.-fk*2.))*rays:exp(above2*60.)*.6;
    float fold=.55+.45*sin(x*(5.+fk*3.)+skN(vec3(x*2.,uTime*.1,fk))*5.);
    col+=mix(uAuroraA,uAuroraB,clamp(above2*4.,0.,1.))*curtain*fold*uAurora*(1.2-fk*.5)*smoothstep(.02,.12,y);}}
 }
 float cover;col=skBodies(d,col,cover);
 if(uSunVisible>.5){float disc=smoothstep(cos(uSunSize),cos(uSunSize*.85),mu);
  col+=uSunColor*(disc*30.*(1.-cover)+pow(max(mu,0.),900./uSunGlow)*4.+pow(max(mu,0.),18.)*.35*uSunGlow);}
 if(uCloudCover>0.&&y>0.){
  vec2 uv=d.xz/(y+.12)*uCloudScale*.9+vec2(uTime,uTime*.4)*uCloudSpeed*.006;
  vec2 warp=vec2(skF3(vec3(uv*.55,uSeed+3.)),skF3(vec3(uv*.55+7.3,uSeed)))*1.4;
  float c=skF(vec3(uv*1.1+warp,uSeed))-.18*skF3(vec3(uv*5.+warp*2.,uSeed+9.));
  float th=.82-uCloudCover*.75;float dens=smoothstep(th,th+.22,c)*uCloudDensity*smoothstep(0.,.14,y);
  float toward=skF(vec3(uv*1.1+warp+saz*.08,uSeed))-.18*skF3(vec3((uv+saz*.016)*5.+warp*2.,uSeed+9.));float lit=clamp(.6+(c-toward)*5.,0.,1.);
  vec3 cc=mix(uCloudBottom,uCloudTop,lit);
  cc+=uCloudRim*pow(max(mu,0.),6.)*(1.-dens)*2.2;
  cc+=uFlash*vec3(.7,.75,.9)*2.;
  col=mix(col,cc,dens);
 }
 col+=uFlash*vec3(.25,.27,.35)*smoothstep(-.1,.5,y);
 return col;
}`;
