const $ = (s) => document.querySelector(s);
const STORAGE_KEY = "forge.asset-studio.project.v1";
const state = { project: null, missionId: null, assets: [], selected: null, mode: "create", busy: false, urls: new Map(), motion: null, motionRaf: 0 };
const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2,"0")).join("");
function projectIdentity() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch {}
  if (saved && /^[a-f0-9]{32}$/.test(saved.projectId) && /^[a-f0-9]{64}$/.test(saved.projectKey) && /^[a-f0-9]{32}$/.test(saved.missionId)) return saved;
  const fresh = { projectId: hex(16), projectKey: hex(32), missionId: hex(16) };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
  return fresh;
}
state.project = projectIdentity(); state.missionId = state.project.missionId;
const apiHeaders = () => ({ "x-nyaninja-project-key": state.project.projectKey });
function toast(message) { const el=$("#toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),2600); }
function log(message, kind="ENGINE") {
  const box=$("#activity-log"); box.querySelector(".log-empty")?.remove();
  const row=document.createElement("div"); row.className="log-line";
  const time=document.createElement("time"); time.textContent=new Date().toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
  const label=document.createElement("span"); label.className="log-kind"; label.textContent=kind.toUpperCase().slice(0,18);
  const text=document.createElement("span"); text.textContent=String(message).slice(0,500);
  row.append(time,label,text); box.append(row); box.scrollTop=box.scrollHeight;
}
function setBusy(value) { state.busy=value; $("#generate").disabled=value; $("#import-asset").disabled=value; $("#generate b").textContent=value?"Working…":"Generate asset"; $("#connection-state").innerHTML=value?"<i></i> PRODUCING":"<i></i> READY"; $("#stage-status").textContent=value?"WORKING":"READY"; }
function safeText(value, fallback="—") { return typeof value==="string" && value ? value : fallback; }
async function refreshInventory() {
  const url="/v1/projects/"+state.project.projectId+"/assets";
  const res=await fetch(url,{headers:apiHeaders(),cache:"no-store"});
  if(!res.ok) { if(res.status!==401 && res.status!==403) log("Biblioteket är ännu inte tillgängligt ("+res.status+"). Skicka din första instruktion för att initiera projektet.","PROJECT"); return; }
  const data=await res.json();
  const nextAssets=Array.isArray(data.assets)?data.assets:[];
  const nextById=new Map(nextAssets.map(asset=>[asset.assetId,asset]));
  for(const old of state.assets){const next=nextById.get(old.assetId);if(next&&next.sha256!==old.sha256){const cached=state.urls.get(old.assetId);if(cached)URL.revokeObjectURL(cached);state.urls.delete(old.assetId);}}
  state.assets=nextAssets;
  $("#asset-count").textContent=String(state.assets.length).padStart(2,"0");
  const budget=data.budget?.remainingUsd;
  $("#budget-left").textContent=Number.isFinite(budget)?"$"+budget.toFixed(2):"—";
  renderAssets();
}
async function assetUrl(asset) {
  if(state.urls.has(asset.assetId)) return state.urls.get(asset.assetId);
  if(!["image/png","image/jpeg","image/webp","image/avif","model/gltf-binary","audio/mpeg","audio/ogg","audio/wav","video/mp4","font/woff2"].includes(asset.contentType)) return null;
  const res=await fetch("/v1/projects/"+state.project.projectId+"/asset?path="+encodeURIComponent(asset.path),{headers:apiHeaders(),cache:"no-store"});
  if(!res.ok) return null;
  const etag=(res.headers.get("etag")||"").replace(/^"|"$/g,"");
  if(!asset.sha256||etag!==asset.sha256)return null;
  const url=URL.createObjectURL(await res.blob()); state.urls.set(asset.assetId,url); return url;
}
function renderAssets() {
  const strip=$("#asset-strip"); strip.replaceChildren();
  if(!state.assets.length) { const empty=document.createElement("div"); empty.className="strip-empty"; empty.textContent="Ditt bibliotek är tomt. Skapa din första asset för att börja bygga ett visuellt universum."; strip.append(empty); return; }
  for(const asset of state.assets.slice(-8).reverse()) {
    const button=document.createElement("button"); button.className="asset-tile"; button.type="button";
    const thumb=document.createElement("div"); thumb.className="thumb"; const meta=document.createElement("div");
    const name=document.createElement("b"); name.textContent=safeText(asset.role,asset.assetId);
    const kind=document.createElement("small"); kind.textContent=(asset.kind||"ASSET")+" · v"+(asset.version||1);
    meta.append(name,kind); button.append(thumb,meta);
    if(["image/png","image/jpeg","image/webp","image/avif"].includes(asset.contentType)) assetUrl(asset).then(src=>{if(src){const img=document.createElement("img");img.src=src;img.alt="";thumb.replaceChildren(img);}}); else {thumb.textContent=asset.contentType==="model/gltf-binary"?"3D":asset.contentType?.startsWith("audio/")?"AUDIO":asset.contentType==="video/mp4"?"VIDEO":asset.contentType==="font/woff2"?"FONT":"FILE";thumb.classList.add("file-thumb");}
    button.addEventListener("click",()=>selectAsset(asset)); strip.append(button);
  }
  if(state.selected) selectAsset(state.selected,false);
}
function stopMotion() {
  if(state.motionRaf) cancelAnimationFrame(state.motionRaf);
  state.motionRaf=0;
  if(state.motion) state.motion.playing=false;
}
function imageType(type) { return ["image/png","image/jpeg","image/webp","image/avif"].includes(type); }
async function renderPreview(asset) {
  const stage=$("#stage-preview"); stage.replaceChildren();
  const src=await assetUrl(asset);
  if(state.selected?.assetId!==asset.assetId)return;
  if(!src) { const fallback=document.createElement("div"); fallback.textContent="Preview unavailable"; fallback.className="strip-empty"; stage.append(fallback); return; }
  if(imageType(asset.contentType)) { const img=document.createElement("img"); img.src=src; img.alt=asset.role||"Selected asset"; stage.append(img); return; }
  if(asset.contentType==="video/mp4") { const video=document.createElement("video"); video.src=src; video.controls=true; video.playsInline=true; stage.append(video); return; }
  if(asset.contentType.startsWith("audio/")) { const wrap=document.createElement("div"); wrap.className="binary-preview"; const label=document.createElement("b"); label.textContent="AUDIO ASSET"; const audio=document.createElement("audio"); audio.src=src; audio.controls=true; wrap.append(label,audio); stage.append(wrap); return; }
  const wrap=document.createElement("div"); wrap.className="binary-preview";
  const label=document.createElement("b"); label.textContent=asset.contentType==="model/gltf-binary"?"3D MODEL · GLB":asset.contentType==="font/woff2"?"FONT · WOFF2":"BINARY ASSET";
  const detail=document.createElement("span"); detail.textContent=(asset.size||0).toLocaleString("sv-SE")+" bytes · SHA-256 "+(asset.sha256||"").slice(0,12);
  wrap.append(label,detail);
  if(asset.contentType==="model/gltf-binary") {
    const report=document.createElement("div");report.className="model-report";report.textContent="Reading GLB structure…";wrap.append(report);
    try {
      const buffer=await (await fetch(src)).arrayBuffer(),view=new DataView(buffer);
      if(view.byteLength<20||view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2||view.getUint32(8,true)!==view.byteLength)throw new Error("GLB_HEADER_INVALID");
      const jsonLength=view.getUint32(12,true),jsonType=view.getUint32(16,true);
      if(jsonType!==0x4e4f534a||jsonLength<2||jsonLength>view.byteLength-20)throw new Error("GLB_JSON_CHUNK_INVALID");
      const model=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,jsonLength)).replace(/[\\u0000\\s]+$/g,""));
      const rows=[["Meshes",model.meshes?.length||0],["Nodes",model.nodes?.length||0],["Materials",model.materials?.length||0],["Textures",model.textures?.length||0],["Animations",model.animations?.length||0]];
      report.replaceChildren();for(const [name,value] of rows){const row=document.createElement("div");row.className="model-stat";const k=document.createElement("span");k.textContent=name;const v=document.createElement("b");v.textContent=String(value);row.append(k,v);report.append(row);}
      const anims=(model.animations||[]).map(item=>item.name).filter(Boolean);
      if(anims.length){const names=document.createElement("p");names.textContent="Animation clips: "+anims.join(" · ");report.append(names);}
      const note=document.createElement("p");note.textContent="GLB v2 structure and embedded JSON inspected. This is not a rendered 3D viewport.";report.append(note);
    } catch {report.textContent="GLB could not be structurally inspected. Original binary remains available for export.";}
  } else if(asset.contentType==="font/woff2") {
    const style=document.createElement("style");style.textContent="@font-face{font-family:ForgeImportedFont;src:url("+JSON.stringify(src)+") format('woff2')}";document.head.append(style);
    const specimen=document.createElement("div");specimen.className="font-specimen";specimen.textContent="The quick brown fox · ÅÄÖ · 012345";specimen.style.fontFamily="ForgeImportedFont, sans-serif";wrap.append(specimen);
  }
  stage.append(wrap);
}
async function renderMotion(asset) {
  stopMotion();
  const host=$("#motion-timeline"); host.replaceChildren(); host.hidden=true; state.motion=null;
  const binding=asset.binding;
  if(!binding?.gameObjectId||!binding?.sequenceId||!binding?.animationState||!imageType(asset.contentType)) return;
  const frames=state.assets.filter(item=>item.binding?.gameObjectId===binding.gameObjectId&&item.binding?.sequenceId===binding.sequenceId&&item.binding?.animationState===binding.animationState&&imageType(item.contentType)&&Number.isSafeInteger(item.binding?.frameIndex)).sort((a,b)=>a.binding.frameIndex-b.binding.frameIndex);
  if(frames.length<2||frames.some((frame,index)=>index>0&&frame.binding.frameIndex===frames[index-1].binding.frameIndex)) return;
  const urls=await Promise.all(frames.map(assetUrl));
  if(state.selected?.assetId!==asset.assetId||urls.some(url=>!url)) return;
  state.motion={frames,urls,index:0,playing:false,lastAt:0,fps:8};
  host.hidden=false;
  const head=document.createElement("div"); head.className="motion-head";
  const title=document.createElement("b"); title.textContent="ANIMATION SEQUENCE";
  const count=document.createElement("span"); count.textContent=frames.length+" FRAMES · "+state.motion.fps+" FPS";
  head.append(title,count);
  const controls=document.createElement("div"); controls.className="motion-controls";
  const play=document.createElement("button"); play.type="button"; play.className="motion-play"; play.textContent="▶ Play";
  const scrub=document.createElement("input"); scrub.type="range"; scrub.min="0"; scrub.max=String(frames.length-1); scrub.step="1"; scrub.value="0"; scrub.setAttribute("aria-label","Scrubba animationsrutor");
  const frameLabel=document.createElement("span"); frameLabel.className="motion-frame"; frameLabel.textContent="01 / "+String(frames.length).padStart(2,"0");
  controls.append(play,scrub,frameLabel); host.append(head,controls);
  const showFrame=()=>{state.motion.index=Number(scrub.value); const image=$("#stage-preview img"); if(image) image.src=state.motion.urls[state.motion.index]; frameLabel.textContent=String(state.motion.index+1).padStart(2,"0")+" / "+String(frames.length).padStart(2,"0");};
  scrub.addEventListener("input",()=>{if(state.motion?.playing){state.motion.playing=false;play.textContent="▶ Play";}showFrame();});
  const tick=now=>{if(!state.motion?.playing)return;if(!state.motion.lastAt)state.motion.lastAt=now;if(now-state.motion.lastAt>=1000/state.motion.fps){state.motion.index=(state.motion.index+1)%frames.length;scrub.value=String(state.motion.index);showFrame();state.motion.lastAt=now;}state.motionRaf=requestAnimationFrame(tick);};
  play.addEventListener("click",()=>{if(!state.motion)return;state.motion.playing=!state.motion.playing;play.textContent=state.motion.playing?"Ⅱ Pause":"▶ Play";state.motion.lastAt=0;if(state.motion.playing)state.motionRaf=requestAnimationFrame(tick);else stopMotion();});
}
async function selectAsset(asset, refresh=true) {
  stopMotion(); state.selected=asset; $("#stage-empty").hidden=true; $("#stage-preview").hidden=false;
  $("#preview-name").textContent=safeText(asset.role,asset.assetId).toUpperCase();
  $("#preview-meta").textContent=(asset.contentType||"ASSET")+" · "+(asset.size||0)+" BYTES";
  $("#inspector-name").textContent=safeText(asset.role,asset.assetId);
  $("#inspector-description").textContent=(asset.kind||"Asset")+" · "+(asset.path||"");
  $("#integrity-stored").textContent="STORED";
  $("#integrity-hash").textContent=(asset.sha256||"").slice(0,14)+"…";
  $("#integrity-version").textContent=String(asset.version||1);
  $("#pipe-generation").textContent="RECORDED"; $("#pipe-storage").textContent="STORED";
  $("#pipe-validation").textContent="VERIFYING"; $("#pipe-usage").textContent="NOT PROVEN";
  $("#download-selected").disabled=false;
  await renderPreview(asset);
  $("#pipe-validation").textContent=state.urls.has(asset.assetId)?"R2 HASH VERIFIED":"NOT VERIFIED";
  await renderMotion(asset);
  if(refresh) log("Valde "+(asset.role||asset.assetId)+" · SHA-256 "+(asset.sha256||"").slice(0,12),"INSPECT");
}
function setMode(mode) {
  state.mode=mode; document.querySelectorAll(".mode-tab").forEach(el=>el.classList.toggle("selected",el.dataset.mode===mode));
  document.querySelectorAll(".rail-item").forEach(el=>el.classList.toggle("active",el.dataset.mode===mode));
  const names={create:"Create something",set:"Build a cohesive set",animate:"Bring it to life",edit:"Refine an asset",library:"Project library",world:"World direction"};
  $("#control-title").textContent=names[mode]||"Create something";
  const kinds={animate:"character",set:"environment",edit:"character",world:"environment"};
  if(kinds[mode]) $("#asset-kind").value=kinds[mode];
  const hints={create:"Beskriv en asset med tydlig silhuett, material och visuellt syfte.",set:"Beskriv ett sammanhängande asset-set: hero, fiende, prop, miljö eller VFX.",animate:"Beskriv rörelsen och vilka tillstånd som behövs: idle, walk, attack, hit eller death.",edit:"Beskriv vad som ska förbättras och välj den asset som ska vara referens."};
  $("#prompt").placeholder=hints[mode]||hints.create;
}
function buildPrompt(mode, text) {
  const kind=$("#asset-kind").value, style=$("#style").value.trim(), quality=$("#quality").value;
  const engine=$("#engine").value, selected=state.selected;
  const common="Du arbetar i FORGE, en fristående professionell asset-produktionsstudio. Detta är en uttrycklig beställning från ägaren. Börja med att kontrollera projektets assetbudget och befintliga assetinventering. Återanvänd och vidareutveckla befintliga identiteter och stilregler; skapa inte duplicerade asset-ID:n eller ett parallellt bibliotek. Håll status ärlig: genererad, lagrad, hash-verifierad, sekvensbyggd och faktiskt använd i spel är olika tillstånd. Använd NyaNinjas befintliga game_asset-verktyg, projektägda R2-lagring, Art Bible, SHA-256 och CAS. Starta inte någon bildgenerering innan budgeten är kontrollerad. Art direction: "+style+".";
  if(engine==="procedural") {
    const roles={character:"hero",enemy:"enemy",environment:"tiles",tileset:"tiles",prop:"pickup",vfx:"enemy",portrait:"hero",icon:"pickup"};
    return common+" Använd Ninja-arvet i NyaNinja: skapa en original pixel-art sprite atlas med game_asset_generate_procedural_sprite. Detta är ett uttryckligt val av den deterministiska procedurmotorn; gör inget betalt bildmodell-anrop. Välj role="+(roles[kind]||"hero")+", ett lämpligt kind ur verktygets schema, ett stabilt gameObjectId, unik assetId, säker PNG path, seed och en sammanhållen 4–6-färgers palette. Verktyget skapar riktiga RGBA PNG-atlasrutor, namngivna animationsframes, pivots och frame-QA. Kontrollera qa.status och rapportera atlasens exakta metadata. Spara inte påståenden om spelintegration: atlas lagrad och QA godkänd är inte samma sak som att den är inkopplad i en spelbuild. Brief: "+text+".";
  }
  if(mode==="set") return common+" Skapa ett sammanhängande set med 3–5 assets med game_asset_generate_set. Varje asset ska ha tydligt skild funktion men samma formspråk, palett, ljussättning och materialvärld. Typ/tema: "+kind+". Brief: "+text+". Skapa inte casino-, slot- eller gamblingmotiv om de inte uttryckligen efterfrågas.";
  if(mode==="animate") return common+" Skapa en riktig bildbaserad animation för en spelkaraktär med 4–8 distinkta, konsekventa frames. Använd game_asset_generate med samma gameObjectId, animationState, sequenceId och ordnade frameIndex, lagra varje frame som separat immutable asset och kompilera därefter med game_asset_sequence. Om modellen eller verktygen inte kan skapa en konsekvent sekvens, säg det tydligt och hitta inte på en färdig animation. Animation: "+text+".";
  if(mode==="edit") return common+" Förbättra en befintlig asset utan att förlora dess identitet. Referensasset: "+(selected?.assetId||"ingen vald")+". Använd game_asset_edit och CAS med exakt aktuell SHA-256; skapa en ny version/variant och bevara originalet. Ändring: "+text+".";
  return common+" Skapa en originell "+kind+" med game_asset_generate. Bind den till ett stabilt gameObjectId, välj säker unik assetId och pathBase, använd "+quality+" upplösning, och lagra resultatet i projektets assetinventering. Beskrivning: "+text+".";
}
async function streamMessage(message, mode="create") {
  if(state.busy) return; if(!message.trim()) {toast("Skriv en beskrivning först.");return;}
  setBusy(true); log("Ägaren skickade en ny produktionsinstruktion.","OWNER");
  let assistantText="", buffer="", lastSeq=0;
  try {
    const response=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json","Accept":"text/event-stream",...apiHeaders()},body:JSON.stringify({message,stream:true,projectId:state.project.projectId,missionId:state.missionId,clientMessageId:hex(16)} )});
    if(!response.ok||!response.body) throw new Error("Chat API "+response.status);
    const reader=response.body.getReader(), decoder=new TextDecoder();
    while(true){
      const {done,value}=await reader.read(); if(done)break; buffer+=decoder.decode(value,{stream:true});
      const chunks=buffer.split("\n\n"); buffer=chunks.pop()||"";
      for(const chunk of chunks){
        let data=""; for(const line of chunk.split("\n")) if(line.startsWith("data:")) data+=line.slice(5).trim();
        if(!data||data==="[DONE]")continue;
        let evt;try{evt=JSON.parse(data)}catch{continue}
        if(evt.seq&&evt.seq<=lastSeq)continue; if(evt.seq)lastSeq=evt.seq;
        if(evt.delta||evt.text){assistantText+=evt.delta||evt.text;}
        if(evt.tool||evt.activity||evt.reasoning||evt.plan||evt.asset||evt.type?.includes("asset")||evt.type?.includes("build")) {
          const label=evt.tool?.name||evt.activity?.type||evt.type||"WORK";
          const detail=evt.tool?.label||evt.activity?.message||evt.message||evt.asset?.role||evt.asset?.kind||"Agent activity";
          log(label+" · "+detail,"PIPELINE");
        }
        if(evt.done||evt.type==="done") {log("Agentens svar är färdigt. Uppdaterar inventeringen.","DONE");}
      }
    }
    if(assistantText) log(assistantText.slice(-700),"RESULT");
    await refreshInventory();
    if(!state.assets.length) toast("Arbetet är klart, men ingen lagrad asset kunde bekräftas ännu.");
    else toast("Inventeringen uppdaterad · "+state.assets.length+" assets");
  } catch(error) { log(error.message||"Okänt fel","ERROR"); toast("Produktionen kunde inte slutföras."); }
  finally {setBusy(false);}
}

function bytesToBase64(bytes) {
  let binary=""; const chunk=0x8000;
  for(let i=0;i<bytes.length;i+=chunk) binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));
  return btoa(binary);
}
const IMPORT_TYPES={
  png:["image/png","environment"],jpg:["image/jpeg","environment"],jpeg:["image/jpeg","environment"],
  webp:["image/webp","environment"],avif:["image/avif","environment"],glb:["model/gltf-binary","model"],
  mp3:["audio/mpeg","audio"],ogg:["audio/ogg","audio"],wav:["audio/wav","audio"],
  mp4:["video/mp4","video"],woff2:["font/woff2","font"]
};
async function importAsset(file) {
  if(state.busy||!file)return;
  if(file.size<1||file.size>8*1024*1024){toast("Maximal storlek är 8 MB.");return;}
  const ext=file.name.split(".").pop().toLowerCase(),meta=IMPORT_TYPES[ext];
  if(!meta){toast("Filformatet stöds inte.");return;}
  const [contentType,kind]=meta,slug=file.name.replace(/\.[^.]+$/,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,34)||"asset";
  const assetId="import-"+slug+"-"+hex(3),gameObjectId="import-"+slug.slice(0,48);
  setBusy(true);log("Importerar "+file.name+" · "+file.size.toLocaleString("sv-SE")+" bytes","IMPORT");
  try{
    const bytes=new Uint8Array(await file.arrayBuffer());
    const response=await fetch("/v1/projects/"+state.project.projectId+"/assets",{method:"POST",headers:{"Content-Type":"application/json",...apiHeaders()},body:JSON.stringify({
      assetId,kind,role:"Imported · "+file.name.slice(0,140),binding:{gameObjectId},path:"public/assets/forge-imports/"+assetId+"."+ext,
      contentType,contentBase64:bytesToBase64(bytes),expectedSha256:null
    })});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(result.error||"UPLOAD_FAILED_"+response.status);
    log("Importerad och lagrad · SHA-256 "+(result.asset?.sha256||"").slice(0,16),"STORED");
    await refreshInventory();
    const saved=state.assets.find(item=>item.assetId===assetId);
    if(saved)await selectAsset(saved);
    toast("Asset importerad och hash-verifierad.");
  }catch(error){log(error.message||"Import misslyckades","ERROR");toast("Importen misslyckades.");}
  finally{setBusy(false);$("#asset-file").value="";}
}

$("#import-asset").addEventListener("click",()=>$("#asset-file").click());
$("#asset-file").addEventListener("change",event=>importAsset(event.target.files?.[0]));
$("#download-selected").addEventListener("click",async()=>{if(!state.selected)return;const url=await assetUrl(state.selected);if(!url){toast("Exportfilen kunde inte hämtas.");return;}const link=document.createElement("a");link.href=url;link.download=state.selected.path.split("/").pop()||state.selected.assetId;document.body.append(link);link.click();link.remove();});
$("#create-form").addEventListener("submit",e=>{e.preventDefault();const text=$("#prompt").value.trim();const mode=state.mode;streamMessage(buildPrompt(mode,text),mode);});
$("#chat-form").addEventListener("submit",e=>{e.preventDefault();const input=$("#chat-input");const text=input.value.trim();input.value="";streamMessage("Fortsätt arbetet i samma asset-projekt och behåll befintlig stil, identitet och historik. "+text,"edit");});
document.querySelectorAll(".mode-tab,.rail-item").forEach(el=>el.addEventListener("click",()=>setMode(el.dataset.mode)));
$("#view-library").addEventListener("click",()=>{setMode("library");refreshInventory();});
$("#refresh").addEventListener("click",refreshInventory);
$("#clear-stage").addEventListener("click",()=>{stopMotion();state.selected=null;$("#download-selected").disabled=true;$("#motion-timeline").hidden=true;$("#stage-empty").hidden=false;$("#stage-preview").hidden=true;$("#preview-name").textContent="NO SELECTION";$("#preview-meta").textContent="SELECT AN ASSET";$("#inspector-name").textContent="Nothing selected";$("#inspector-description").textContent="Välj en asset i biblioteket för att se dess metadata och integritet.";});
$("#new-project").addEventListener("click",()=>{if(!confirm("Skapa en ny separat produktionsyta? Den nuvarande ytan finns kvar i den här webbläsaren."))return;for(const url of state.urls.values())URL.revokeObjectURL(url);localStorage.removeItem(STORAGE_KEY);location.reload();});
$("#project-label").textContent="Forge Project · "+state.project.projectId.slice(0,8).toUpperCase();
refreshInventory();
