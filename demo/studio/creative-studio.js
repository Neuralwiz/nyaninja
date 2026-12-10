(() => {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const projectId = (() => { try { return localStorage.getItem("nyaninja.project.v1") || "default"; } catch { return "default"; } })();
  const storageKey = "nyaninja.creative.v1:" + projectId;
  const compositionApi = /^[a-f0-9]{32}$/.test(projectId) ? "/v1/projects/"+encodeURIComponent(projectId)+"/creative-studio/composition" : null;
  let persistenceReady=false, persistenceAvailable=false, persistenceSha=null, persistenceTimer=0, persistenceQueue=Promise.resolve(), persistenceStatus=null, restoreNeedsSync=false, compositionLoaded=false;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  const palette = ["#d98b52", "#f0b27d", "#8ca4ff", "#78d6b0", "#f1e7d5", "#c5a5ef"];
  const state = { name:"Ny komposition", width:960, height:600, duration:2400, loop:true, playing:!reducedMotion, selected:null, layers:[], libraryAssets:[], tick:0 };
  let root, stage, timeline, layerList, titleInput, raf=0, last=0;
  const uid=()=> "layer-"+Math.random().toString(36).slice(2,10);
  const safeAssetUrl=value=>{
    const prefix="/v1/projects/"+projectId+"/asset-packs/";
    if(typeof value!=="string"||!value.startsWith(prefix)||value.length>500||value.includes("%")||value.includes("\\")||/[\u0000-\u0020\u007f?#]/.test(value))return null;
    const segments=value.slice(prefix.length).split("/");
    return segments.length>=2&&segments.every(segment=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(segment)&&segment!=="."&&segment!=="..")?value:null;
  };
  const esc=value=>String(value).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[ch]));
  function applyComposition(saved){
    if(!saved||typeof saved!=="object"||saved.width!==960||saved.height!==600||
       !Array.isArray(saved.layers)||saved.layers.length>40||
       !Array.isArray(saved.libraryAssets)||saved.libraryAssets.length>48||
       typeof saved.name!=="string"||saved.name.length>80||
       !Number.isFinite(saved.duration)||saved.duration<500||saved.duration>10000)return false;
    const idPattern=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
    const libraryIds=new Set(),layerIds=new Set(),libraryById=new Map();
    const libraryAssets=[];
    for(const item of saved.libraryAssets){
      if(!item||typeof item!=="object"||!idPattern.test(item.assetId||"")||
         libraryIds.has(item.assetId)||!safeAssetUrl(item.url)||
         typeof (item.role??"")!=="string"||(item.role??"").length>80)return false;
      libraryIds.add(item.assetId);libraryById.set(item.assetId,item.url);
      libraryAssets.push({assetId:item.assetId,url:item.url,role:item.role||""});
    }
    const layers=[];
    for(const layer of saved.layers){
      if(!layer||typeof layer!=="object"||!idPattern.test(layer.id||"")||layerIds.has(layer.id)||
         !["circle","rect","star","text","image"].includes(layer.type)||
         !["float","spin","pulse","fade","none"].includes(layer.animation??"none")||
         typeof layer.color!=="string"||!/^#[0-9a-f]{6}$/i.test(layer.color)||
         typeof (layer.name??"")!=="string"||(layer.name??"").length>80||
         typeof (layer.text??"")!=="string"||(layer.text??"").length>500||
         !Number.isFinite(layer.x)||layer.x< -1920||layer.x>2880||
         !Number.isFinite(layer.y)||layer.y< -1200||layer.y>1800||
         !Number.isFinite(layer.size)||layer.size<0.05||layer.size>8||
         !Number.isFinite(layer.rotation??0)||(layer.rotation??0)< -3600||(layer.rotation??0)>3600||
         !Number.isFinite(layer.opacity??1)||(layer.opacity??1)<0||(layer.opacity??1)>1)return false;
      if(layer.type==="image"&&(!idPattern.test(layer.assetId||"")||
         !safeAssetUrl(layer.url)||libraryById.get(layer.assetId)!==layer.url||
         typeof (layer.role??"")!=="string"||(layer.role??"").length>80))return false;
      layerIds.add(layer.id);
      layers.push({...layer,animation:layer.animation??"none",rotation:layer.rotation??0,opacity:layer.opacity??1,text:layer.text??"",name:layer.name??""});
    }
    state.name=saved.name.trim()||"Ny komposition";
    state.duration=saved.duration;
    state.loop=saved.loop!==false;
    state.layers=layers;
    state.libraryAssets=libraryAssets;
    return true;
  }
  function setPersistenceStatus(value){if(persistenceStatus)persistenceStatus.textContent=value;}
  function compositionSnapshot(){return {name:state.name,width:960,height:600,duration:state.duration,loop:state.loop,layers:state.layers,libraryAssets:state.libraryAssets};}
  function persist(){
    if(!persistenceReady||!persistenceAvailable||!compositionApi)return;
    const composition=JSON.parse(JSON.stringify(compositionSnapshot()));
    persistenceQueue=persistenceQueue.catch(()=>{}).then(async()=>{
      if(!persistenceAvailable)return;
      setPersistenceStatus("Sparar…");
      const response=await fetch(compositionApi,{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({composition,expectedSha256:persistenceSha})});
      const result=await response.json().catch(()=>({}));
      if(response.status===409){persistenceAvailable=false;setPersistenceStatus("Versionskonflikt · ladda om projektet");return;}
      if(!response.ok||result.ok!==true)throw new Error(result.error||"CREATIVE_STUDIO_SAVE_FAILED");
      persistenceSha=result.sha256;
      setPersistenceStatus("Sparat i projektet · v"+result.version);
    }).catch(()=>setPersistenceStatus("Kunde inte spara · ändringen finns bara lokalt"));
  }
  function save(){
    try{localStorage.setItem(storageKey,JSON.stringify({...compositionSnapshot(),playing:false,tick:0}));}catch{}
    if(!persistenceReady||!persistenceAvailable)return;
    if(persistenceTimer)clearTimeout(persistenceTimer);
    persistenceTimer=setTimeout(()=>{persistenceTimer=0;persist();},450);
  }
  async function load(){
    let cached=null;try{cached=JSON.parse(localStorage.getItem(storageKey)||"null");}catch{}
    if(!compositionApi){compositionLoaded=applyComposition(cached);setPersistenceStatus("Projektkoppling saknas");return;}
    try{
      const response=await fetch(compositionApi,{method:"GET",credentials:"same-origin",headers:{accept:"application/json"}});
      const result=await response.json();
      if(!response.ok||result.ok!==true)throw new Error(result.error||"CREATIVE_STUDIO_LOAD_FAILED");
      if(result.composition){
        if(!applyComposition(result.composition))throw new Error("CREATIVE_STUDIO_REMOTE_DOCUMENT_INVALID");
        compositionLoaded=true;
      }else if(cached&&applyComposition(cached)){
        compositionLoaded=true;
        // Recover a valid offline draft only when the authoritative project has no composition yet.
        restoreNeedsSync=true;
      }
      persistenceSha=result.sha256;
      persistenceAvailable=true;
      setPersistenceStatus(result.composition?"Sparat i projektet":restoreNeedsSync?"Lokal version · synkar…":"Nytt projekt · ännu inte sparat");
    }catch{
      compositionLoaded=applyComposition(cached);
      persistenceAvailable=false;
      setPersistenceStatus("Offline · lokal återställning, ej synkad");
    }
  }
  function el(tag,attrs={},parent){const node=document.createElement(tag);for(const [k,v] of Object.entries(attrs)){if(k==="text")node.textContent=v;else if(k==="class")node.className=v;else node.setAttribute(k,String(v));}if(parent)parent.append(node);return node;}
  function svgEl(tag,attrs={},parent){const node=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));if(parent)parent.append(node);return node;}
  function addLayer(type){
    if(state.layers.length>=40)return;
    const i=state.layers.length, id=uid();
    const layer={id,type,name:type==="text"?"Textlager":type==="circle"?"Cirkel":type==="rect"?"Form":"Stjärna",x:480+(i%3-1)*65,y:300+(i%2-0.5)*55,size:type==="text"?1:1,color:palette[i%palette.length],text:"Din idé",rotation:0,opacity:1,animation:"float"};
    state.layers.push(layer);state.selected=id;render();save();
  }
  function addImageLayer(item){
    const url=safeAssetUrl(item?.url),assetId=String(item?.assetId||"").slice(0,64);
    if(!url||!assetId||state.layers.length>=40)return;
    const existing=state.layers.find(layer=>layer.type==="image"&&layer.assetId===assetId);
    if(existing){state.selected=existing.id;render();return;}
    const layer={id:uid(),type:"image",name:assetId,assetId,url,role:String(item.role||"").slice(0,80),x:480,y:300,size:1,color:palette[0],text:"",rotation:0,opacity:1,animation:"float"};
    state.layers.push(layer);state.selected=layer.id;render();save();
  }
  function current(){return state.layers.find(x=>x.id===state.selected)||null;}
  function render(){
    if(!stage)return;
    renderStage();
    renderLayers();renderLibrary();renderInspector();
  }
  function renderStage(){
    if(!stage)return;
    stage.replaceChildren();
    svgEl("rect",{x:0,y:0,width:960,height:600,fill:"#0b0e14"},stage);
    svgEl("circle",{cx:480,cy:300,r:220,fill:"none",stroke:"#ffffff", "stroke-opacity":".05","stroke-width":"1"},stage);
    svgEl("circle",{cx:480,cy:300,r:150,fill:"none",stroke:"#ffffff","stroke-opacity":".04","stroke-width":"1","stroke-dasharray":"3 10"},stage);
    for(const layer of state.layers){
      const g=svgEl("g",{transform:transformFor(layer,state.tick),opacity:(layer.opacity??1)*(layer.animation==="fade"?.65+.35*Math.sin(state.tick/1000*Math.PI*2/(state.duration/1000)):1),"data-layer":layer.id},stage);
      if(layer.type==="circle")svgEl("circle",{cx:0,cy:0,r:58,fill:layer.color,stroke:"#fff","stroke-opacity":".35","stroke-width":"2"},g);
      if(layer.type==="rect")svgEl("rect",{x:-65,y:-45,width:130,height:90,rx:18,fill:layer.color,stroke:"#fff","stroke-opacity":".35","stroke-width":"2"},g);
      if(layer.type==="star")svgEl("path",{d:"M0 -68 L16 -20 66 -20 26 10 42 58 0 29 -42 58 -26 10 -66 -20 -16 -20Z",fill:layer.color,stroke:"#fff","stroke-opacity":".35","stroke-width":"2","stroke-linejoin":"round"},g);
      if(layer.type==="image")svgEl("image",{href:layer.url,x:-110,y:-110,width:220,height:220,preserveAspectRatio:"xMidYMid meet"},g);
      if(layer.type==="text"){const t=svgEl("text",{x:0,y:0,fill:layer.color,"font-size":"54","font-family":"Arial,sans-serif","font-weight":"700","text-anchor":"middle","dominant-baseline":"middle"},g);t.textContent=layer.text||"Text";}
      if(layer.id===state.selected){const ring=svgEl("circle",{cx:0,cy:0,r:layer.type==="text"?55:78,fill:"none",stroke:"#f0b27d","stroke-width":"1.5","stroke-dasharray":"4 5"},g);}
      g.addEventListener("click",event=>{event.stopPropagation();state.selected=layer.id;renderInspector();render();});
    }
    if(timeline)timeline.value=String(state.tick);
  }
  function transformFor(layer,tick){
    const t=tick/1000, amp=layer.animation==="pulse"?1+Math.sin(t* Math.PI*2/(state.duration/1000))*.12:1;
    const bob=layer.animation==="float"?Math.sin(t*Math.PI*2/(state.duration/1000))*18:0;
    const spin=layer.animation==="spin"?t*360/(state.duration/1000):layer.rotation||0;
    const fade=layer.animation==="fade"?.65+.35*Math.sin(t*Math.PI*2/(state.duration/1000)):1;
    return "translate("+layer.x+" "+(layer.y+bob)+") rotate("+spin+") scale("+(amp*(Number(layer.size)||1))+")";
  }
  function renderLibrary(){
    const panel=root?.querySelector(".creative-library");if(!panel)return;
    panel.replaceChildren();
    if(!state.libraryAssets.length){el("p",{class:"creative-muted",text:"Publicerade bilder från chatten visas här."},panel);return;}
    for(const item of state.libraryAssets){
      const button=el("button",{type:"button",class:"creative-library-item"},panel);
      el("img",{src:item.url,alt:"",loading:"lazy"},button);
      const meta=el("span",{class:"creative-library-meta"},button);
      el("strong",{text:String(item.assetId||"Bild").replace(/[-_]+/g," ")},meta);
      el("small",{text:String(item.role||"Projektasset").slice(0,48)},meta);
      button.addEventListener("click",()=>addImageLayer(item));
    }
  }
  function renderLayers(){
    layerList.replaceChildren();
    for(const layer of state.layers){const b=el("button",{type:"button",class:"creative-layer"+(layer.id===state.selected?" selected":""),text:layer.name},layerList);b.addEventListener("click",()=>{state.selected=layer.id;render();});}
  }
  function renderInspector(){
    const layer=current();const panel=root.querySelector(".creative-inspector");panel.replaceChildren();
    if(!layer){el("p",{class:"creative-muted",text:"Lägg till ett element för att börja."},panel);return;}
    const field=(label,key,type="text")=>{const wrap=el("label",{class:"creative-field"},panel);el("span",{text:label},wrap);const input=el("input",{type,value:layer[key]??"",...(type==="color"?{}:{maxlength:80})},wrap);input.addEventListener("input",()=>{layer[key]=type==="number"?(Number(input.value)||0):input.value;renderStage();if(key==="name")renderLayers();save();});};
    field("Namn","name");
    if(layer.type==="image"){el("p",{class:"creative-muted",text:"Projektasset · "+layer.assetId},panel);}else{field("Text","text");field("Färg","color","color");}
    field("Storlek","size","number");
    field("X-position","x","number");field("Y-position","y","number");
    const select=el("label",{class:"creative-field"},panel);el("span",{text:"Rörelse"},select);
    const choice=el("select",{},select);for(const value of ["float","spin","pulse","fade","none"])el("option",{value,text:({float:"Flyt",spin:"Rotation",pulse:"Puls",fade:"Tona",none:"Ingen"})[value]},choice);choice.value=layer.animation||"none";choice.addEventListener("change",()=>{layer.animation=choice.value;render();save();});
    const remove=el("button",{type:"button",class:"creative-remove",text:"Ta bort lager"},panel);remove.addEventListener("click",()=>{state.layers=state.layers.filter(x=>x.id!==layer.id);state.selected=state.layers.at(-1)?.id||null;render();save();});
  }
  function exportSvg(animated=true){
    const pieces=state.layers.map(layer=>{
      const shape=layer.type==="image" ? '<image href="'+esc(location.origin+layer.url)+'" x="-110" y="-110" width="220" height="220" preserveAspectRatio="xMidYMid meet"/>'
        : layer.type==="circle" ? '<circle cx="0" cy="0" r="58" fill="'+esc(layer.color)+'"/>'
        : layer.type==="rect" ? '<rect x="-65" y="-45" width="130" height="90" rx="18" fill="'+esc(layer.color)+'"/>'
        : layer.type==="star" ? '<path d="M0 -68 L16 -20 66 -20 26 10 42 58 0 29 -42 58 -26 10 -66 -20 -16 -20Z" fill="'+esc(layer.color)+'"/>'
        : '<text x="0" y="0" fill="'+esc(layer.color)+'" font-size="54" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle" dominant-baseline="middle">'+esc(layer.text||"Text")+'</text>';
      const repeat=state.loop?"indefinite":"1";const dur=(state.duration/1000)+"s";const motion=!animated?"":layer.animation==="spin"?'<animateTransform attributeName="transform" type="rotate" values="0;360" dur="'+dur+'" repeatCount="'+repeat+'"/>':layer.animation==="pulse"?'<animateTransform attributeName="transform" type="scale" values="1;1.12;1" dur="'+dur+'" repeatCount="'+repeat+'"/>':layer.animation==="fade"?'<animate attributeName="opacity" values="1;.45;1" dur="'+dur+'" repeatCount="'+repeat+'"/>':layer.animation==="float"?'<animateTransform attributeName="transform" type="translate" values="0 0;0 -18;0 0" dur="'+dur+'" repeatCount="'+repeat+'"/>':"";
      return '<g transform="translate('+layer.x+' '+layer.y+')" opacity="'+(layer.opacity??1)+'" data-layer="'+esc(layer.name)+'"><g>'+shape+motion+'</g></g>';
    }).join("");
    return '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600" role="img" aria-label="'+esc(state.name)+'"><rect width="960" height="600" fill="#0b0e14"/>'+pieces+'</svg>';
  }
  function download(name,blob){const url=URL.createObjectURL(blob),a=el("a",{href:url,download:name});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function exportPng(){const svg=exportSvg(false),url=URL.createObjectURL(new Blob([svg],{type:"image/svg+xml"})),img=new Image();img.onload=()=>{const canvas=document.createElement("canvas");canvas.width=1920;canvas.height=1200;const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0,canvas.width,canvas.height);canvas.toBlob(blob=>{if(blob)download("nyaninja-creative.png",blob);URL.revokeObjectURL(url);},"image/png");};img.onerror=()=>URL.revokeObjectURL(url);img.src=url;}
  function build(){
    if(document.getElementById("creativeStudio"))return;
    const button=el("button",{type:"button",class:"creative-open",text:"✦ Skapa visuellt"});button.setAttribute("aria-label","Öppna Creative Studio");
    const form=document.getElementById("commandForm");form?.insertBefore(button,form.firstChild);
    root=el("section",{id:"creativeStudio",class:"creative-studio",hidden:"", "aria-label":"Creative Studio"});
    root.innerHTML='<div class="creative-top"><div><span class="creative-kicker">NYANINJA / CREATIVE</span><h2>Creative Studio</h2><p>Skapa, animera och för in riktiga tillgångar i projektet.</p><p class="creative-persistence" role="status">Ansluter till projektet…</p></div><button type="button" class="creative-close" aria-label="Stäng">×</button></div><div class="creative-workspace"><aside class="creative-sidebar"><div class="creative-section-title">Lager</div><div class="creative-layers"></div><div class="creative-section-title">Från chatten</div><div class="creative-library"></div><div class="creative-add"><button data-add="circle">＋ Cirkel</button><button data-add="rect">＋ Form</button><button data-add="star">＋ Stjärna</button><button data-add="text">＋ Text</button></div><div class="creative-section-title">Egenskaper</div><div class="creative-inspector"></div></aside><div class="creative-main"><div class="creative-stage-wrap"><svg class="creative-stage" viewBox="0 0 960 600" role="img" aria-label="Animerad arbetsyta"></svg></div><div class="creative-timeline"><div class="creative-timeline-head"><strong>Tidslinje</strong><span class="creative-time">0.0 s</span><button type="button" class="creative-play">Pausa</button></div><input class="creative-scrub" type="range" min="0" max="2400" value="0" aria-label="Tidslinje"><div class="creative-timeline-foot"><label>Varaktighet <input class="creative-duration" type="number" min="500" max="10000" step="100" value="2400"> ms</label><label><input class="creative-loop" type="checkbox" checked> Loopa</label></div></div><label class="creative-prompt-label">Beskriv vad du vill skapa<textarea class="creative-prompt" rows="2" maxlength="1200" placeholder="Exempel: En mystisk portal av svart järn, glödande runor och långsamt svävande partiklar..."></textarea></label><div class="creative-export"><button type="button" data-export="svg">Exportera animerad SVG</button><button type="button" data-export="png">Exportera PNG</button><button type="button" class="creative-send">Fortsätt i chatten</button></div></div></div>';
    document.body.append(root);
    stage=root.querySelector(".creative-stage");timeline=root.querySelector(".creative-scrub");layerList=root.querySelector(".creative-layers");titleInput=root.querySelector(".creative-title");persistenceStatus=root.querySelector(".creative-persistence");button.disabled=true;
    button.addEventListener("click",()=>{root.hidden=false;render();startFrame();});
    window.addEventListener("nyaninja:asset-pack-ready",event=>{
      const items=Array.isArray(event.detail?.items)?event.detail.items.filter(item=>safeAssetUrl(item?.url)&&typeof item?.assetId==="string").slice(0,48):[];
      const merged=new Map([...state.libraryAssets,...items].map(item=>[item.assetId,item]));
      state.libraryAssets=[...merged.values()].slice(-48);save();renderLibrary();
    });
    root.querySelector(".creative-close").addEventListener("click",()=>{root.hidden=true;stopFrame();save();});
    root.querySelectorAll("[data-add]").forEach(b=>b.addEventListener("click",()=>addLayer(b.dataset.add)));
    timeline.addEventListener("input",()=>{state.tick=Number(timeline.value);state.playing=false;stopFrame();updatePlay();root.querySelector(".creative-time").textContent=(state.tick/1000).toFixed(1)+" s";renderStage();});
    root.querySelector(".creative-play").addEventListener("click",()=>{state.playing=!state.playing;if(state.playing&&state.tick>=state.duration&&!state.loop)state.tick=0;updatePlay();if(state.playing)startFrame();else stopFrame();});
    root.querySelector(".creative-duration").addEventListener("change",e=>{state.duration=Math.max(500,Math.min(10000,Number(e.target.value)||2400));timeline.max=String(state.duration);save();});
    root.querySelector(".creative-loop").addEventListener("change",e=>{state.loop=e.target.checked;save();});
    root.querySelectorAll("[data-export]").forEach(b=>b.addEventListener("click",()=>b.dataset.export==="svg"?download("nyaninja-creative.svg",new Blob([exportSvg(true)],{type:"image/svg+xml"})):exportPng()));
    root.querySelector(".creative-send").addEventListener("click",()=>{const input=document.getElementById("commandInput");if(input){const prompt=root.querySelector(".creative-prompt")?.value.trim()||"";input.value=(prompt?"Skapa detta visuella innehåll: "+prompt+"\n\n":"")+"PRODUKTIONSUPPDRAG – använd NyaNinjas riktiga projekt-assetflöde, inte bara en textbeskrivning eller SVG. Börja med game_asset_budget och game_asset_list för att kontrollera budget, befintliga tillgångar och återanvändbar stil. Bevara projektets befintliga art direction och objektidentiteter. Om briefen behöver flera relaterade visuella delar, använd game_asset_generate_set med en gemensam art bible och tydliga roller/bindningar. Om det är en animerad spelkaraktär eller effekt: skapa 3–4 verkliga bildrutor med samma gameObjectId, animationState, sequenceId och sammanhängande frameIndex; använd en referensbaserad edit för att bevara identiteten när det passar, och kompilera därefter med game_asset_sequence. Håll dig inom projektets godkända budget och verktygens körgränser; avbryt tydligt om budget eller lagring saknas. Spara tillgångarna i den befintliga projektinventeringen, koppla in dem i den faktiska spelkoden och kör project_build samt Browser Run. Visa resultatet i chatten med asset_pack_publish när det är relevant. Rapportera asset-ID/hash, faktisk kostnad och exakt vad som byggts/testats; kalla inte en asset integrerad förrän spelet faktiskt laddar och använder den.\n\nKompositionsbrief: "+state.layers.length+" redigerbara SVG-lager, "+(state.duration/1000).toFixed(1)+" sekunders loop, "+(state.loop?"loopad":"enkel")+". Använd SVG:n nedan som visuell riktning och behåll dess färg-/rörelseidé där det passar.\n\nHär är den redigerbara SVG-källan:\n```svg\n"+exportSvg(true)+"\n```";input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();}root.hidden=true;});
    load().finally(()=>{
      persistenceReady=true;
      if(restoreNeedsSync){restoreNeedsSync=false;persist();}
      button.disabled=false;
      timeline.max=String(state.duration);root.querySelector(".creative-duration").value=String(state.duration);root.querySelector(".creative-loop").checked=state.loop;
      if(!compositionLoaded&&!state.layers.length){addLayer("circle");addLayer("star");addLayer("text");const text=state.layers.find(x=>x.type==="text");text.text="Din idé";text.color="#f1e7d5";state.selected=text.id;}
      render();updatePlay();
    });
  }
  function updatePlay(){const b=root?.querySelector(".creative-play");if(b)b.textContent=state.playing?"Pausa":"Spela";}
  function startFrame(){if(!raf&&state.playing&&root&&!root.hidden&&!document.hidden)raf=requestAnimationFrame(frame);}
  function stopFrame(){if(raf)cancelAnimationFrame(raf);raf=0;last=0;}
  function frame(now){raf=0;if(!root||root.hidden||document.hidden||!state.playing){last=0;return;}if(!last)last=now;const delta=Math.min(80,now-last);last=now;state.tick+=delta;if(state.tick>=state.duration){if(state.loop)state.tick%=state.duration;else{state.tick=state.duration;state.playing=false;}}timeline.value=String(state.tick);root.querySelector(".creative-time").textContent=(state.tick/1000).toFixed(1)+" s";renderStage();updatePlay();startFrame();}
  document.addEventListener("visibilitychange",()=>{if(document.hidden)stopFrame();else startFrame();});
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",build,{once:true});else build();
})();
