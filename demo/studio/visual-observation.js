export async function compressScreenshot(file){
 if(!file||!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error("Använd PNG, JPEG eller WebP.");
 if(file.size>32*1024*1024)throw new Error("Bilden är för stor att bearbeta.");
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement("canvas");
  for(const [limit,quality] of [[2048,.88],[1600,.82],[1280,.76],[960,.72]]){
   const scale=Math.min(1,limit/Math.max(bitmap.width,bitmap.height));
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   const context=canvas.getContext("2d",{alpha:false});if(!context)throw new Error("Bildbearbetning är inte tillgänglig.");
   context.fillStyle="#fff";context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));
   if(blob&&blob.size<=800_000)return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error("Skärmbilden kunde inte läsas."));reader.readAsDataURL(blob);});
  }
  throw new Error("Skärmbilden är för stor. Beskär den och försök igen.");
 }finally{bitmap.close();}
}
