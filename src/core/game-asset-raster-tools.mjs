/**
 * NyaNinja raster tools, adapted from Neuralwiz/Ninja: surgical, deterministic edits of PNG/JPEG Vault images without any
 * dependency or network. Decode (PNG all common types, baseline JPEG) → RGBA → operations →
 * PNG. Used by the Operator (chat), the Vault edit route and region edits around a provider call.
 * Every edit is a new Vault derivative; the source bytes are never touched.
 *
 * Operations: crop, trim, cutout (background removal by border flood fill with soft, despilled
 * edges), resize (area-average down, bilinear up, nearest for pixel art), pad, flip, rotate,
 * adjust (brightness, contrast, saturation, hue, temperature, gamma), outline, seamless, slice.
 */
export const RASTER_TOOLS_SCHEMA='nyaninja.raster-tools/v1';
export const RASTER_TOOL_OPS=Object.freeze(['crop','trim','cutout','resize','pad','flip','rotate','adjust','outline','seamless']);
const MAX_EDGE=4096,MAX_PIXELS=16_777_216;
const fail=code=>{const e=Error(code);e.code=code;return e;};
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const num=(v,lo,hi,d)=>{const n=Number(v);return Number.isFinite(n)?clamp(n,lo,hi):d;};

// ── zlib via the platform streams (Workers and Node 22) ──────────────────────
async function streamBytes(data,stream){
 const out=new Response(new Blob([data]).stream().pipeThrough(stream));
 return new Uint8Array(await out.arrayBuffer());
}
const inflate=data=>streamBytes(data,new DecompressionStream('deflate'));
const deflate=data=>streamBytes(data,new CompressionStream('deflate'));

// ── PNG ──────────────────────────────────────────────────────────────────────
const CRC=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=CRC[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
const u32=(b,o)=>((b[o]<<24)>>>0)+(b[o+1]<<16)+(b[o+2]<<8)+b[o+3];
async function decodePng(b){
 let o=8,w=0,h=0,depth=8,type=6,interlace=0,palette=null,trns=null;const idat=[];
 while(o+8<=b.length){
  const len=u32(b,o),kind=String.fromCharCode(b[o+4],b[o+5],b[o+6],b[o+7]),d=b.subarray(o+8,o+8+len);
  if(kind==='IHDR'){w=u32(d,0);h=u32(d,4);depth=d[8];type=d[9];interlace=d[12];}
  else if(kind==='PLTE')palette=d;else if(kind==='tRNS')trns=d;else if(kind==='IDAT')idat.push(d);else if(kind==='IEND')break;
  o+=12+len;
 }
 if(!w||!h||w>MAX_EDGE||h>MAX_EDGE)throw fail('RASTER_DIMENSIONS_INVALID');
 if(interlace)throw fail('RASTER_PNG_INTERLACED_UNSUPPORTED');
 const channels={0:1,2:3,3:1,4:2,6:4}[type];if(!channels||![1,2,4,8,16].includes(depth))throw fail('RASTER_PNG_TYPE_UNSUPPORTED');
 const all=new Uint8Array(idat.reduce((n,c)=>n+c.length,0));{let p=0;for(const c of idat){all.set(c,p);p+=c.length;}}
 const raw=await inflate(all);
 const bitsPerPixel=channels*depth,stride=Math.ceil(w*bitsPerPixel/8),bpp=Math.max(1,bitsPerPixel>>3);
 if(raw.length<(stride+1)*h)throw fail('RASTER_PNG_DATA_SHORT');
 const rows=new Uint8Array(stride*h);let prev=new Uint8Array(stride);
 for(let y=0;y<h;y++){
  const f=raw[y*(stride+1)],src=raw.subarray(y*(stride+1)+1,(y+1)*(stride+1)),cur=rows.subarray(y*stride,(y+1)*stride);
  for(let i=0;i<stride;i++){
   const a=i>=bpp?cur[i-bpp]:0,up=prev[i],c=i>=bpp?prev[i-bpp]:0;let v=src[i];
   if(f===1)v+=a;else if(f===2)v+=up;else if(f===3)v+=(a+up)>>1;
   else if(f===4){const p=a+up-c,pa=Math.abs(p-a),pb=Math.abs(p-up),pc=Math.abs(p-c);v+=pa<=pb&&pa<=pc?a:pb<=pc?up:c;}
   else if(f!==0)throw fail('RASTER_PNG_FILTER_INVALID');
   cur[i]=v&255;
  }
  prev=cur;
 }
 const out=new Uint8ClampedArray(w*h*4);
 const sample=(row,x,c)=>{ // value of channel c of pixel x, scaled to 8 bits
  if(depth===8)return rows[row*stride+x*channels+c];
  if(depth===16)return rows[row*stride+(x*channels+c)*2];
  const per=8/depth,byte=rows[row*stride+Math.floor(x/per)],shift=(per-1-(x%per))*depth,v=(byte>>shift)&((1<<depth)-1);
  return type===3?v:Math.round(v*255/((1<<depth)-1));
 };
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=(y*w+x)*4;
  if(type===3){const p=sample(y,x,0);out[i]=palette[p*3];out[i+1]=palette[p*3+1];out[i+2]=palette[p*3+2];out[i+3]=trns&&p<trns.length?trns[p]:255;}
  else if(type===0||type===4){const g=sample(y,x,0);out[i]=out[i+1]=out[i+2]=g;out[i+3]=type===4?sample(y,x,1):255;}
  else{out[i]=sample(y,x,0);out[i+1]=sample(y,x,1);out[i+2]=sample(y,x,2);out[i+3]=type===6?sample(y,x,3):255;}
 }
 return {width:w,height:h,data:out};
}
export async function encodePng({width,height,data}){
 const stride=width*4,filtered=new Uint8Array((stride+1)*height);
 const line=new Uint8Array(stride),best=new Uint8Array(stride);
 for(let y=0;y<height;y++){
  const cur=data.subarray(y*stride,(y+1)*stride),prev=y?data.subarray((y-1)*stride,y*stride):null;
  let bestSum=Infinity,bestF=0;
  for(let f=0;f<5;f++){let sum=0;
   for(let i=0;i<stride;i++){const a=i>=4?cur[i-4]:0,up=prev?prev[i]:0,c=i>=4&&prev?prev[i-4]:0;
    let p=f===0?0:f===1?a:f===2?up:f===3?(a+up)>>1:(()=>{const q=a+up-c,pa=Math.abs(q-a),pb=Math.abs(q-up),pc=Math.abs(q-c);return pa<=pb&&pa<=pc?a:pb<=pc?up:c;})();
    const v=(cur[i]-p)&255;line[i]=v;sum+=v<128?v:256-v;if(sum>=bestSum)break;}
   if(sum<bestSum){bestSum=sum;bestF=f;best.set(line);}
  }
  filtered[y*(stride+1)]=bestF;filtered.set(best,y*(stride+1)+1);
 }
 const z=await deflate(filtered);
 const chunk=(type,body)=>{const out=new Uint8Array(12+body.length),dv=new DataView(out.buffer);dv.setUint32(0,body.length);
  for(let i=0;i<4;i++)out[4+i]=type.charCodeAt(i);out.set(body,8);dv.setUint32(8+body.length,crc32(out.subarray(4,8+body.length)));return out;};
 const ihdr=new Uint8Array(13),dv=new DataView(ihdr.buffer);dv.setUint32(0,width);dv.setUint32(4,height);ihdr.set([8,6,0,0,0],8);
 const parts=[new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk('IHDR',ihdr),chunk('IDAT',z),chunk('IEND',new Uint8Array(0))];
 const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let p=0;for(const c of parts){out.set(c,p);p+=c.length;}
 return out;
}

// ── Baseline JPEG (sequential Huffman, 1 or 3 components, any sampling) ─────
// Zigzag scan order → natural 8×8 index.
const ZZ=[0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63];
const COS=(()=>{const t=new Float32Array(64);for(let x=0;x<8;x++)for(let u=0;u<8;u++)t[x*8+u]=(u?1:Math.SQRT1_2)*Math.cos((2*x+1)*u*Math.PI/16)/2;return t;})();
function huffTable(counts,symbols){
 const maxcode=new Int32Array(18).fill(-1),valptr=new Int32Array(17),mincode=new Int32Array(17);let code=0,k=0;
 for(let l=1;l<=16;l++){valptr[l]=k;mincode[l]=code;code+=counts[l-1];k+=counts[l-1];maxcode[l]=counts[l-1]?code-1:-1;code<<=1;}
 return {maxcode,valptr,mincode,symbols};
}
function decodeJpeg(b){
 const u16=o=>(b[o]<<8)|b[o+1],qt=[],dc=[],ac=[];let frame=null,restart=0,transform=null,pos=2,progressive=false;
 let p=0,bitbuf=0,bits=0,eobrun=0;
 const bit=()=>{if(!bits){let c=b[p++]??0;if(c===0xff){const n=b[p];if(n===0)p++;else{p--;c=0;}}bitbuf=c;bits=8;}bits--;return (bitbuf>>bits)&1;};
 const receive=n=>{let v=0;for(let i=0;i<n;i++)v=(v<<1)|bit();return v;};
 const extend=(v,n)=>n&&v<(1<<(n-1))?v-(1<<n)+1:v;
 const decode=t=>{if(!t)throw fail('RASTER_JPEG_HUFFMAN_MISSING');let code=0;for(let l=1;l<=16;l++){code=(code<<1)|bit();if(t.maxcode[l]!==-1&&t.maxcode[l]>=code)return t.symbols[t.valptr[l]+code-t.mincode[l]];}return 0;};
 while(pos+4<=b.length){
  if(b[pos]!==0xff){pos++;continue;}
  const m=b[pos+1];pos+=2;
  if(m===0xd8||m===0x01||(m>=0xd0&&m<=0xd7))continue;
  if(m===0xff){pos--;continue;}
  if(m===0xd9)break;
  const len=u16(pos),seg=b.subarray(pos+2,pos+len);
  if(m===0xdb){let o=0;while(o<seg.length){const pq=seg[o]>>4,tq=seg[o]&15;o++;const t=new Int32Array(64);for(let i=0;i<64;i++)t[ZZ[i]]=pq?(seg[o+2*i]<<8)|seg[o+2*i+1]:seg[o+i];o+=pq?128:64;qt[tq]=t;}}
  else if(m===0xc4){let o=0;while(o<seg.length){const tc=seg[o]>>4,th=seg[o]&15,counts=seg.subarray(o+1,o+17);o+=17;const n=counts.reduce((a,c)=>a+c,0);
   (tc?ac:dc)[th]=huffTable(counts,seg.slice(o,o+n));o+=n;}}
  else if(m===0xc0||m===0xc1||m===0xc2){
   progressive=m===0xc2;const n=seg[5],comps=[];for(let i=0;i<n;i++)comps.push({id:seg[6+i*3],h:seg[7+i*3]>>4,v:seg[7+i*3]&15,tq:seg[8+i*3]});
   frame={height:u16(pos+3),width:u16(pos+5),comps};
   const {width:w,height:h}=frame;if(!w||!h||w>MAX_EDGE||h>MAX_EDGE)throw fail('RASTER_DIMENSIONS_INVALID');
   if(![1,3].includes(n))throw fail('RASTER_JPEG_COMPONENTS_UNSUPPORTED');
   frame.hmax=Math.max(...comps.map(c=>c.h));frame.vmax=Math.max(...comps.map(c=>c.v));frame.mcux=Math.ceil(w/(8*frame.hmax));frame.mcuy=Math.ceil(h/(8*frame.vmax));
   for(const c of comps){c.bw=frame.mcux*c.h;c.bh=frame.mcuy*c.v;c.coefs=new Int32Array(c.bw*c.bh*64);
    c.used=[Math.ceil(Math.ceil(w*c.h/frame.hmax)/8),Math.ceil(Math.ceil(h*c.v/frame.vmax)/8)];}
  }
  else if(m>=0xc3&&m<=0xcf&&m!==0xc4&&m!==0xc8&&m!==0xcc)throw fail('RASTER_JPEG_TYPE_UNSUPPORTED');
  else if(m===0xdd)restart=u16(pos+2);
  else if(m===0xee&&String.fromCharCode(...seg.subarray(0,5))==='Adobe')transform=seg[11];
  else if(m===0xda){
   if(!frame)throw fail('RASTER_JPEG_FRAME_MISSING');
   const ns=seg[0],scomps=[];
   for(let i=0;i<ns;i++){const c=frame.comps.find(x=>x.id===seg[1+i*2]);if(!c)throw fail('RASTER_JPEG_SCAN_INVALID');c.td=seg[2+i*2]>>4;c.ta=seg[2+i*2]&15;scomps.push(c);}
   const ss=seg[1+ns*2],se=seg[2+ns*2],ah=seg[3+ns*2]>>4,al=seg[3+ns*2]&15;
   p=pos+len;bits=0;eobrun=0;for(const c of scomps)c.pred=0;
   const block=(c,bx,by)=>{
    const off=(by*c.bw+bx)*64,z=c.coefs;
    if(!progressive){const t=decode(dc[c.td]);c.pred+=t?extend(receive(t),t):0;z[off]=c.pred;
     for(let k=1;k<64;){const rs=decode(ac[c.ta]),r=rs>>4,s2=rs&15;if(!s2){if(r===15){k+=16;continue;}break;}k+=r;if(k>63)break;z[off+ZZ[k]]=extend(receive(s2),s2);k++;}return;}
    if(ss===0){ // DC scan
     if(!ah){const t=decode(dc[c.td]);c.pred+=t?extend(receive(t),t):0;z[off]=c.pred*(1<<al);}else if(bit())z[off]|=1<<al;return;}
    if(!ah){ // AC first pass
     if(eobrun>0){eobrun--;return;}
     for(let k=ss;k<=se;){const rs=decode(ac[c.ta]),r=rs>>4,s2=rs&15;
      if(!s2){if(r<15){eobrun=(1<<r)-1;if(r)eobrun+=receive(r);break;}k+=16;continue;}
      k+=r;if(k>63)break;z[off+ZZ[k]]=extend(receive(s2),s2)*(1<<al);k++;}
     return;}
    // AC refinement
    const one=1<<al,mone=-1<<al;let k=ss;
    const refine=q=>{if(bit()&&(z[q]&one)===0)z[q]+=z[q]>=0?one:mone;};
    if(eobrun>0){eobrun--;for(;k<=se;k++){const q=off+ZZ[k];if(z[q]!==0)refine(q);}return;}
    while(k<=se){
     const rs=decode(ac[c.ta]);let r=rs>>4,s2=rs&15,val=0;
     if(!s2){if(r<15){eobrun=(1<<r)-1;if(r)eobrun+=receive(r);r=64;}}
     else val=bit()?one:mone;
     while(k<=se){const q=off+ZZ[k++];if(z[q]!==0)refine(q);else{if(r===0){if(val)z[q]=val;break;}r--;}}
     if(r===64){for(;k<=se;k++){const q=off+ZZ[k];if(z[q]!==0)refine(q);}}
    }
   };
   let mcu=0;
   const resetMarker=()=>{bits=0;eobrun=0;while(p<b.length-1&&!(b[p]===0xff&&b[p+1]>=0xd0&&b[p+1]<=0xd7))p++;p+=2;for(const c of scomps)c.pred=0;};
   if(ns===1){const c=scomps[0];
    for(let by=0;by<c.used[1];by++)for(let bx=0;bx<c.used[0];bx++){if(restart&&mcu&&mcu%restart===0)resetMarker();block(c,bx,by);mcu++;}}
   else for(let my=0;my<frame.mcuy;my++)for(let mx=0;mx<frame.mcux;mx++){if(restart&&mcu&&mcu%restart===0)resetMarker();
    for(const c of scomps)for(let v=0;v<c.v;v++)for(let h2=0;h2<c.h;h2++)block(c,mx*c.h+h2,my*c.v+v);mcu++;}
   pos=p;continue;
  }
  pos+=len;
 }
 if(!frame||!frame.comps[0].coefs)throw fail('RASTER_JPEG_SCAN_MISSING');
 // Dequantize + 8×8 IDCT for every block, after all scans (progressive needs every pass).
 const {width:w,height:h,comps,hmax,vmax}=frame,tmp=new Float32Array(64),coef=new Float32Array(64);
 for(const c of comps){
  const q=qt[c.tq];if(!q)throw fail('RASTER_JPEG_QUANT_MISSING');const stride=c.bw*8;c.plane=new Uint8ClampedArray(stride*c.bh*8);
  for(let by=0;by<c.bh;by++)for(let bx=0;bx<c.bw;bx++){
   const off=(by*c.bw+bx)*64;for(let i=0;i<64;i++)coef[i]=c.coefs[off+i]*q[i];
   for(let y=0;y<8;y++)for(let x=0;x<8;x++){let s=0;for(let u=0;u<8;u++)s+=COS[x*8+u]*coef[y*8+u];tmp[y*8+x]=s;}
   for(let x=0;x<8;x++)for(let y=0;y<8;y++){let s=0;for(let v=0;v<8;v++)s+=COS[y*8+v]*tmp[v*8+x];c.plane[(by*8+y)*stride+bx*8+x]=s+128;}
  }
 }
 const out=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const i=(y*w+x)*4,s0=comps[0].plane[Math.floor(y*comps[0].v/vmax)*comps[0].bw*8+Math.floor(x*comps[0].h/hmax)];
  if(comps.length===1){out[i]=out[i+1]=out[i+2]=s0;out[i+3]=255;continue;}
  const s1=comps[1].plane[Math.floor(y*comps[1].v/vmax)*comps[1].bw*8+Math.floor(x*comps[1].h/hmax)],s2=comps[2].plane[Math.floor(y*comps[2].v/vmax)*comps[2].bw*8+Math.floor(x*comps[2].h/hmax)];
  if(transform===0){out[i]=s0;out[i+1]=s1;out[i+2]=s2;}
  else{const cb=s1-128,cr=s2-128;out[i]=s0+1.402*cr;out[i+1]=s0-.344136*cb-.714136*cr;out[i+2]=s0+1.772*cb;}
  out[i+3]=255;
 }
 return {width:w,height:h,data:out};
}

/** PNG or JPEG (baseline and progressive) bytes → RGBA. WebP is reported, not guessed. */
export async function decodeRaster(bytes){
 const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes||[]);
 if(b[0]===0x89&&b[1]===0x50)return decodePng(b);
 if(b[0]===0xff&&b[1]===0xd8)return decodeJpeg(b);
 if(String.fromCharCode(...b.subarray(8,12))==='WEBP')throw fail('RASTER_WEBP_DECODE_UNSUPPORTED');
 throw fail('RASTER_FORMAT_UNSUPPORTED');
}

// ── Operations ───────────────────────────────────────────────────────────────
const blank=(w,h)=>{if(w<1||h<1||w>MAX_EDGE||h>MAX_EDGE||w*h>MAX_PIXELS)throw fail('RASTER_OUTPUT_DIMENSIONS_INVALID');return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)};};
export function crop(img,{x=0,y=0,width,height}){
 const x0=clamp(Math.round(x),0,img.width-1),y0=clamp(Math.round(y),0,img.height-1);
 const w=clamp(Math.round(width??img.width-x0),1,img.width-x0),h=clamp(Math.round(height??img.height-y0),1,img.height-y0),out=blank(w,h);
 for(let r=0;r<h;r++)out.data.set(img.data.subarray(((y0+r)*img.width+x0)*4,((y0+r)*img.width+x0+w)*4),r*w*4);
 return out;
}
function borderColor(img){
 const {width:w,height:h,data}=img,samples=[[],[],[]];const step=Math.max(1,Math.floor((w+h)/400));
 const push=(x,y)=>{const i=(y*w+x)*4;for(let c=0;c<3;c++)samples[c].push(data[i+c]);};
 for(let x=0;x<w;x+=step){push(x,0);push(x,h-1);}for(let y=0;y<h;y+=step){push(0,y);push(w-1,y);}
 return samples.map(s=>{s.sort((a,b)=>a-b);return s[s.length>>1];});
}
const dist=(d,i,c)=>Math.hypot(d[i]-c[0],d[i+1]-c[1],d[i+2]-c[2]);
const hasAlpha=img=>{for(let i=3;i<img.data.length;i+=4)if(img.data[i]<250)return true;return false;};
export function trim(img,{tolerance=26,margin=0}={}){
 const {width:w,height:h,data}=img,alpha=hasAlpha(img),bg=alpha?null:borderColor(img);
 let x0=w,y0=h,x1=-1,y1=-1;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(alpha?data[i+3]>12:dist(data,i,bg)>tolerance){if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;}}
 if(x1<0)return img;
 const m=Math.round(margin);x0=Math.max(0,x0-m);y0=Math.max(0,y0-m);x1=Math.min(w-1,x1+m);y1=Math.min(h-1,y1+m);
 return crop(img,{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1});
}
/** Background removal: flood fill from the border through pixels close to the border colour,
 * then a soft alpha ramp and despill on the edge so no halo of the old background remains. */
export function cutout(img,{tolerance=42,feather=1.6,color=null}={}){
 const {width:w,height:h}=img,data=new Uint8ClampedArray(img.data),bg=color||borderColor(img),n=w*h;
 const mark=new Uint8Array(n),queue=new Int32Array(n);let head=0,tail=0;
 const near=p=>dist(data,p*4,bg)<tolerance;
 const seed=p=>{if(!mark[p]&&near(p)){mark[p]=1;queue[tail++]=p;}};
 for(let x=0;x<w;x++){seed(x);seed((h-1)*w+x);}for(let y=0;y<h;y++){seed(y*w);seed(y*w+w-1);}
 while(head<tail){const p=queue[head++],x=p%w,y=(p/w)|0;if(x>0)seed(p-1);if(x<w-1)seed(p+1);if(y>0)seed(p-w);if(y<h-1)seed(p+w);}
 for(let p=0;p<n;p++){
  const i=p*4;if(mark[p]){data[i+3]=0;continue;}
  // Edge pixels next to removed background: alpha from colour distance, colour un-mixed from bg.
  const x=p%w,y=(p/w)|0;const edge=(x>0&&mark[p-1])||(x<w-1&&mark[p+1])||(y>0&&mark[p-w])||(y<h-1&&mark[p+w]);if(!edge)continue;
  const a=clamp((dist(data,i,bg)-tolerance*.5)/(tolerance*feather),0,1);
  if(a<1&&a>0)for(let c=0;c<3;c++)data[i+c]=clamp((data[i+c]-bg[c]*(1-a))/a,0,255);
  data[i+3]=Math.round(data[i+3]*a);
 }
 return {width:w,height:h,data,background:bg};
}
export function resize(img,{width,height,fit='contain',pixelArt=false}={}){
 const tw=Math.round(width||img.width*(height/img.height)),th=Math.round(height||img.height*(tw/img.width));
 const out=blank(tw,th);
 let sx=0,sy=0,sw=img.width,sh=img.height,dx=0,dy=0,dw=tw,dh=th;
 if(fit==='contain'){const k=Math.min(tw/sw,th/sh);dw=Math.max(1,Math.round(sw*k));dh=Math.max(1,Math.round(sh*k));dx=(tw-dw)>>1;dy=(th-dh)>>1;}
 else if(fit==='cover'){const k=Math.max(tw/sw,th/sh);sw=Math.round(tw/k);sh=Math.round(th/k);sx=(img.width-sw)>>1;sy=(img.height-sh)>>1;}
 const src=img.data,W=img.width;
 for(let y=0;y<dh;y++)for(let x=0;x<dw;x++){
  const o=((y+dy)*tw+x+dx)*4,fx=sx+(x+.5)*sw/dw-.5,fy=sy+(y+.5)*sh/dh-.5;
  if(pixelArt){const i=(clamp(Math.round(fy),0,img.height-1)*W+clamp(Math.round(fx),0,W-1))*4;for(let c=0;c<4;c++)out.data[o+c]=src[i+c];continue;}
  if(sw/dw>1.01||sh/dh>1.01){ // shrink: average the covered source area (premultiplied)
   const x0=Math.floor(sx+x*sw/dw),x1=Math.max(x0+1,Math.floor(sx+(x+1)*sw/dw)),y0=Math.floor(sy+y*sh/dh),y1=Math.max(y0+1,Math.floor(sy+(y+1)*sh/dh));
   let r=0,g=0,b=0,a=0,k=0;for(let yy=y0;yy<y1;yy++)for(let xx=x0;xx<x1;xx++){const i=(yy*W+xx)*4,al=src[i+3];r+=src[i]*al;g+=src[i+1]*al;b+=src[i+2]*al;a+=al;k++;}
   out.data[o]=a?r/a:0;out.data[o+1]=a?g/a:0;out.data[o+2]=a?b/a:0;out.data[o+3]=a/k;continue;}
  const x0=clamp(Math.floor(fx),0,W-1),y0=clamp(Math.floor(fy),0,img.height-1),x1=Math.min(W-1,x0+1),y1=Math.min(img.height-1,y0+1),tx=clamp(fx-x0,0,1),ty=clamp(fy-y0,0,1);
  for(let c=0;c<4;c++){const v=(src[(y0*W+x0)*4+c]*(1-tx)+src[(y0*W+x1)*4+c]*tx)*(1-ty)+(src[(y1*W+x0)*4+c]*(1-tx)+src[(y1*W+x1)*4+c]*tx)*ty;out.data[o+c]=v;}
 }
 return out;
}
export function pad(img,{square=true,margin=0}={}){
 const m=Math.round(margin),side=Math.max(img.width,img.height),w=(square?side:img.width)+2*m,h=(square?side:img.height)+2*m,out=blank(w,h);
 const ox=(w-img.width)>>1,oy=(h-img.height)>>1;
 for(let y=0;y<img.height;y++)out.data.set(img.data.subarray(y*img.width*4,(y+1)*img.width*4),((y+oy)*w+ox)*4);
 return out;
}
export function flip(img,{axis='x'}={}){
 const {width:w,height:h}=img,out=blank(w,h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const s=axis==='y'?((h-1-y)*w+x)*4:(y*w+(w-1-x))*4,d=(y*w+x)*4;for(let c=0;c<4;c++)out.data[d+c]=img.data[s+c];}
 return out;
}
export function rotate(img,{degrees=90}={}){
 const d=((Math.round(degrees/90)%4)+4)%4;if(!d)return img;
 const {width:w,height:h}=img,out=blank(d===2?w:h,d===2?h:w);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const nx=d===1?h-1-y:d===2?w-1-x:y,ny=d===1?x:d===2?h-1-y:w-1-x,s=(y*w+x)*4,t=(ny*out.width+nx)*4;for(let c=0;c<4;c++)out.data[t+c]=img.data[s+c];}
 return out;
}
export function adjust(img,{brightness=0,contrast=0,saturation=0,hue=0,temperature=0,gamma=1}={}){
 const out={...img,data:new Uint8ClampedArray(img.data)},d=out.data,rad=hue*Math.PI/180,cs=Math.cos(rad),sn=Math.sin(rad);
 const lut=new Float32Array(256);for(let v=0;v<256;v++){let x=Math.pow(v/255,1/gamma);x=(x-.5)*(1+contrast)+.5+brightness;lut[v]=x;}
 for(let i=0;i<d.length;i+=4){
  let r=lut[d[i]],g=lut[d[i+1]],b=lut[d[i+2]];
  if(hue){const y=.299*r+.587*g+.114*b,ii=.596*r-.274*g-.322*b,q=.211*r-.523*g+.312*b,i2=ii*cs-q*sn,q2=ii*sn+q*cs;r=y+.956*i2+.621*q2;g=y-.272*i2-.647*q2;b=y-1.106*i2+1.703*q2;}
  if(saturation){const l=.299*r+.587*g+.114*b;r=l+(r-l)*(1+saturation);g=l+(g-l)*(1+saturation);b=l+(b-l)*(1+saturation);}
  if(temperature){r+=temperature*.08;b-=temperature*.08;}
  d[i]=r*255;d[i+1]=g*255;d[i+2]=b*255;
 }
 return out;
}
export function outline(img,{width=3,color=[255,255,255]}={}){
 const {width:w,height:h,data}=img,r=Math.round(clamp(width,1,16)),out={...img,data:new Uint8ClampedArray(data)};
 const offs=[];for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++)if(dx*dx+dy*dy<=r*r+r)offs.push([dx,dy]);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(data[i+3]>128)continue;
  let cover=0;for(const [dx,dy] of offs){const X=x+dx,Y=y+dy;if(X<0||Y<0||X>=w||Y>=h)continue;const a=data[(Y*w+X)*4+3];if(a>cover){cover=a;if(cover>250)break;}}
  if(cover>128){const a=data[i+3]/255;for(let c=0;c<3;c++)out.data[i+c]=data[i+c]*a+color[c]*(1-a);out.data[i+3]=255;}}
 return out;
}
/** Make a texture tile: cross-fade toward a half-offset copy near the edges, so the wrap is invisible. */
export function seamless(img,{blend=.22}={}){
 const {width:w,height:h,data}=img,out={...img,data:new Uint8ClampedArray(data)},bw=Math.max(2,blend*w),bh=Math.max(2,blend*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const k=Math.min(1,Math.min(x,w-1-x)/bw,Math.min(y,h-1-y)/bh),wgt=k*k*(3-2*k),i=(y*w+x)*4,j=(((y+(h>>1))%h)*w+(x+(w>>1))%w)*4;
  for(let c=0;c<4;c++)out.data[i+c]=data[i+c]*wgt+data[j+c]*(1-wgt);
 }
 return out;
}
/** Split a sheet into a cols×rows grid of frames (left→right, top→bottom). */
export function slice(img,{cols=4,rows=4}={}){
 const c=clamp(Math.round(cols),1,16),r=clamp(Math.round(rows),1,16),fw=Math.floor(img.width/c),fh=Math.floor(img.height/r),frames=[];
 for(let y=0;y<r;y++)for(let x=0;x<c;x++)frames.push(crop(img,{x:x*fw,y:y*fh,width:fw,height:fh}));
 return frames;
}

/**
 * Normalize a sprite strip without changing the source: crop visible alpha bounds per
 * frame, compute one shared scale from the largest pose, then align every pose to the
 * same bottom-centre canvas. This stabilizes geometric size/placement; it cannot infer
 * semantic foot contact, identity, or whether the motion is aesthetically correct.
 */
export function normalizeSpriteFrames(frames,{padding=2,pixelArt=false,alphaThreshold=12}={}){
 if(!Array.isArray(frames)||frames.length<2||frames.length>64)throw fail('RASTER_SPRITE_FRAME_COUNT_INVALID');
 const width=frames[0]?.width,height=frames[0]?.height,pad=Math.round(padding),threshold=Math.round(alphaThreshold);
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
    !Number.isSafeInteger(pad)||pad<0||pad>64||!Number.isSafeInteger(threshold)||threshold<1||threshold>255||
    typeof pixelArt!=='boolean'||width<=pad*2||height<=pad*2)throw fail('RASTER_SPRITE_NORMALIZE_OPTIONS_INVALID');
 const bounds=frames.map(frame=>{
  if(frame?.width!==width||frame?.height!==height||!(frame.data instanceof Uint8Array||frame.data instanceof Uint8ClampedArray)||
     frame.data.length!==width*height*4)throw fail('RASTER_SPRITE_FRAME_SHAPE_INVALID');
  let x0=width,y0=height,x1=-1,y1=-1,hasTransparent=false;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const alpha=frame.data[(y*width+x)*4+3];
   if(alpha<threshold){hasTransparent=true;continue;}
   if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
  }
  if(!hasTransparent)throw fail('RASTER_SPRITE_FRAME_TRANSPARENCY_REQUIRED');
  if(x1<0)throw fail('RASTER_SPRITE_FRAME_EMPTY');
  return {x:x0,y:y0,width:x1-x0+1,height:y1-y0+1};
 });
 const maxWidth=Math.max(...bounds.map(row=>row.width)),maxHeight=Math.max(...bounds.map(row=>row.height));
 const sharedScale=Math.min(1,(width-pad*2)/maxWidth,(height-pad*2)/maxHeight);
 if(!Number.isFinite(sharedScale)||sharedScale<=0)throw fail('RASTER_SPRITE_NORMALIZE_SCALE_INVALID');
 const normalized=frames.map((frame,index)=>{
  const box=bounds[index],content=crop(frame,box);
  const outWidth=Math.max(1,Math.round(box.width*sharedScale)),outHeight=Math.max(1,Math.round(box.height*sharedScale));
  const resized=resize(content,{width:outWidth,height:outHeight,fit:'stretch',pixelArt});
  const out=blank(width,height),x=Math.floor((width-outWidth)/2),y=height-pad-outHeight;
  for(let row=0;row<outHeight;row++)out.data.set(resized.data.subarray(row*outWidth*4,(row+1)*outWidth*4),((y+row)*width+x)*4);
  return {image:out,bounds:{x,y,width:outWidth,height:outHeight},sourceBounds:box,opaquePixels:box.width*box.height};
 });
 const areas=normalized.map(row=>row.bounds.width*row.bounds.height);
 return {
  frames:normalized.map(row=>row.image),
  report:{
   mode:'shared-scale-bottom-center',frameCount:frames.length,frameWidth:width,frameHeight:height,
   sharedScale:Number(sharedScale.toFixed(6)),padding:pad,pixelArt,
   sourceBounds:bounds,normalizedBounds:normalized.map(row=>row.bounds),
   contentArea:{min:Math.min(...areas),max:Math.max(...areas),ratio:Number((Math.min(...areas)/Math.max(...areas)).toFixed(4))},
   geometricAnchor:'bottom-center-of-visible-alpha-bounds',semanticFootContact:'not_inferred'
  }
 };
}

/** Validate an op list from chat/UI/network into bounded parameters. */
export function normalizeOps(list){
 if(!Array.isArray(list)||!list.length||list.length>12)throw fail('RASTER_OPS_INVALID');
 return list.map(op=>{
  const t=String(op?.op||'');if(!RASTER_TOOL_OPS.includes(t))throw fail('RASTER_OP_UNKNOWN');
  if(t==='crop'){const f=op.fraction===true;const v=k=>num(op[k],0,f?1:MAX_EDGE,null);const o={op:t,fraction:f,x:v('x')??0,y:v('y')??0,width:v('width'),height:v('height')};if(o.width===null||o.height===null)throw fail('RASTER_CROP_INVALID');return o;}
  if(t==='trim')return {op:t,tolerance:num(op.tolerance,1,120,26),margin:num(op.margin,0,256,0)};
  if(t==='cutout'){const c=Array.isArray(op.color)&&op.color.length===3&&op.color.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?op.color:null;return {op:t,tolerance:num(op.tolerance,4,160,42),feather:num(op.feather,.2,6,1.6),color:c};}
  if(t==='resize')return {op:t,width:num(op.width,8,MAX_EDGE,null),height:num(op.height,8,MAX_EDGE,null),fit:['contain','cover','stretch'].includes(op.fit)?op.fit:'contain',pixelArt:op.pixelArt===true};
  if(t==='pad')return {op:t,square:op.square!==false,margin:num(op.margin,0,512,0)};
  if(t==='flip')return {op:t,axis:op.axis==='y'?'y':'x'};
  if(t==='rotate')return {op:t,degrees:[90,180,270,-90].includes(Number(op.degrees))?Number(op.degrees):90};
  if(t==='adjust')return {op:t,brightness:num(op.brightness,-.8,.8,0),contrast:num(op.contrast,-.9,1.5,0),saturation:num(op.saturation,-1,1.5,0),hue:num(op.hue,-180,180,0),temperature:num(op.temperature,-1,1,0),gamma:num(op.gamma,.3,3,1)};
  if(t==='outline'){const c=Array.isArray(op.color)&&op.color.length===3&&op.color.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?op.color:[255,255,255];return {op:t,width:num(op.width,1,16,3),color:c};}
  return {op:t,blend:num(op.blend,.05,.45,.22)};
 });
}
export function applyOps(img,ops){
 let cur=img;
 for(const op of ops){
  if(op.op==='crop')cur=crop(cur,op.fraction?{x:op.x*cur.width,y:op.y*cur.height,width:op.width*cur.width,height:op.height*cur.height}:op);
  else if(op.op==='trim')cur=trim(cur,op);else if(op.op==='cutout')cur=cutout(cur,op);
  else if(op.op==='resize'){if(!op.width&&!op.height)throw fail('RASTER_RESIZE_INVALID');cur=op.fit==='stretch'?resize(cur,{...op,fit:'stretch'}):resize(cur,op);}
  else if(op.op==='pad')cur=pad(cur,op);else if(op.op==='flip')cur=flip(cur,op);else if(op.op==='rotate')cur=rotate(cur,op);
  else if(op.op==='adjust')cur=adjust(cur,op);else if(op.op==='outline')cur=outline(cur,op);else if(op.op==='seamless')cur=seamless(cur,op);
 }
 return cur;
}
/** Paste `patch` into `img` at rect with a feathered edge (region edits around a provider call). */
export function composite(img,patch,{x,y,width,height,feather=.12}){
 const fitted=resize(patch,{width,height,fit:'stretch'}),out={...img,data:new Uint8ClampedArray(img.data)},fw=Math.max(1,feather*Math.min(width,height));
 for(let r=0;r<height;r++)for(let c=0;c<width;c++){
  const X=x+c,Y=y+r;if(X<0||Y<0||X>=img.width||Y>=img.height)continue;
  const e=Math.min(c,width-1-c,r,height-1-r),k=Math.min(1,e/fw),wgt=k*k*(3-2*k),i=(Y*img.width+X)*4,j=(r*width+c)*4;
  for(let ch=0;ch<4;ch++)out.data[i+ch]=img.data[i+ch]*(1-wgt)+fitted.data[j+ch]*wgt;
 }
 return out;
}


export async function runRasterOps(bytes, ops = []) {
  const img = await decodeRaster(bytes);
  const fixed = ops.map(op => op.op === 'crop' && op.square
    ? (() => { const side = Math.min(img.width, img.height); return { op:'crop', x:(img.width-side)>>1, y:(img.height-side)>>1, width:side, height:side }; })()
    : op);
  const normalized = fixed.length ? normalizeOps(fixed) : [];
  const out = normalized.length ? applyOps(img, normalized) : img;
  return { png:await encodePng(out), width:out.width, height:out.height, ops:normalized };
}
export async function runRasterSlice(bytes, { cols, rows, normalize = null } = {}) {
  const sourceFrames = slice(await decodeRaster(bytes), { cols, rows });
  const result = normalize ? normalizeSpriteFrames(sourceFrames, normalize) : { frames: sourceFrames, report: null };
  return {
    frames: await Promise.all(result.frames.map(async frame => ({ png:await encodePng(frame), width:frame.width, height:frame.height }))),
    normalization: result.report
  };
}
