(() => {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const projectId = (() => { try { return localStorage.getItem("nyaninja.project.v1") || "default"; } catch { return "default"; } })();
  const storageKey = "nyaninja.creative.v1:" + projectId;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  const palette = ["#d98b52", "#f0b27d", "#8ca4ff", "#78d6b0", "#f1e7d5", "#c5a5ef"];
  const state = { name:"Ny komposition", width:960, height:600, duration:2400, loop:true, playing:!reducedMotion, selected:null, layers:[], tick:0 };
  let root, stage, timeline, layerList, titleInput, raf=0, last=0;
  const uid=()=> "layer-"+Math.random().toString(36).slice(2,10);
  const esc=value=>String(value).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[ch]));
  function save(){ try{localStorage.setItem(storageKey,JSON.stringify({...state,playing:false,tick:0}));}catch{} }
  function load(){ try{const saved=JSON.parse(localStorage.getItem(storageKey)||"null");if(saved&&saved.width===960&&saved.height===600&&Array.isArray(saved.layers)&&saved.layers.length<=40){state.name=String(saved.name||state.name).slice(0,80);state.duration=Math.max(500,Math.min(10000,Number(saved.duration)||2400));state.loop=saved.loop!==false;state.layers=saved.layers.filter(x=>x&&typeof x.id==="string"&&["circle","rect","star","text"].includes(x.type)).slice(0,40);}}catch{} }
  function el(tag,attrs={},parent){const node=document.createElement(tag);for(const [k,v] of Object.entries(attrs)){if(k==="text")node.textContent=v;else if(k==="class")node.className=v;else node.setAttribute(k,String(v));}if(parent)parent.append(node);return node;}
  function svgEl(tag,attrs={},parent){const node=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));if(parent)parent.append(node);return node;}
  function addLayer(type){
    if(state.layers.length>=40)return;
    const i=state.layers.length, id=uid();
    const layer={id,type,name:type==="text"?"Textlager":type==="circle"?"Cirkel":type==="rect"?"Form":"Stjärna",x:480+(i%3-1)*65,y:300+(i%2-0.5)*55,size:type==="text"?1:1,color:palette[i%palette.length],text:"Din idé",rotation:0,opacity:1,animation:"float"};
    state.layers.push(layer);state.selected=id;render();save();
  }
  function current(){return state.layers.find(x=>x.id===state.selected)||null;}
  function render(){
    if(!stage)return;
    renderStage();
    renderLayers();renderInspector();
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
    return "translate("+layer.x+" "+(layer.y+bob)+") rotate("+spin+") scale("+amp+")";
  }
  function renderLayers(){
    layerList.replaceChildren();
    for(const layer of state.layers){const b=el("button",{type:"button",class:"creative-layer"+(layer.id===state.selected?" selected":""),text:layer.name},layerList);b.addEventListener("click",()=>{state.selected=layer.id;render();});}
  }
  function renderInspector(){
    const layer=current();const panel=root.querySelector(".creative-inspector");panel.replaceChildren();
    if(!layer){el("p",{class:"creative-muted",text:"Lägg till ett element för att börja."},panel);return;}
    const field=(label,key,type="text")=>{const wrap=el("label",{class:"creative-field"},panel);el("span",{text:label},wrap);const input=el("input",{type,value:layer[key]??"",...(type==="color"?{}:{maxlength:80})},wrap);input.addEventListener("input",()=>{layer[key]=type==="number"?(Number(input.value)||0):input.value;renderStage();if(key==="name")renderLayers();save();});};
    field("Namn","name");field("Text","text");
    field("Färg","color","color");
    field("X-position","x","number");field("Y-position","y","number");
    const select=el("label",{class:"creative-field"},panel);el("span",{text:"Rörelse"},select);
    const choice=el("select",{},select);for(const value of ["float","spin","pulse","fade","none"])el("option",{value,text:({float:"Flyt",spin:"Rotation",pulse:"Puls",fade:"Tona",none:"Ingen"})[value]},choice);choice.value=layer.animation||"none";choice.addEventListener("change",()=>{layer.animation=choice.value;render();save();});
    const remove=el("button",{type:"button",class:"creative-remove",text:"Ta bort lager"},panel);remove.addEventListener("click",()=>{state.layers=state.layers.filter(x=>x.id!==layer.id);state.selected=state.layers.at(-1)?.id||null;render();save();});
  }
  function exportSvg(animated=true){
    const pieces=state.layers.map(layer=>{
      const shape=layer.type==="circle"?'<circle cx="0" cy="0" r="58" fill="'+esc(layer.color)+'"/>':layer.type==="rect"?'<rect x="-65" y="-45" width="130" height="90" rx="18" fill="'+esc(layer.color)+'"/>':layer.type==="star"?'<path d="M0 -68 L16 -20 66 -20 26 10 42 58 0 29 -42 58 -26 10 -66 -20 -16 -20Z" fill="'+esc(layer.color)+'"/>':'<text x="0" y="0" fill="'+esc(layer.color)+'" font-size="54" font-family="Arial,sans-serif" font-weight="700" text-anchor="middle" dominant-baseline="middle">'+esc(layer.text||"Text")+'</text>';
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
    root.innerHTML='<div class="creative-top"><div><span class="creative-kicker">NYANINJA / CREATIVE</span><h2>Creative Studio</h2><p>Skapa och animera visuella delar direkt i projektet.</p></div><button type="button" class="creative-close" aria-label="Stäng">×</button></div><div class="creative-workspace"><aside class="creative-sidebar"><div class="creative-section-title">Lager</div><div class="creative-layers"></div><div class="creative-add"><button data-add="circle">＋ Cirkel</button><button data-add="rect">＋ Form</button><button data-add="star">＋ Stjärna</button><button data-add="text">＋ Text</button></div><div class="creative-section-title">Egenskaper</div><div class="creative-inspector"></div></aside><div class="creative-main"><div class="creative-stage-wrap"><svg class="creative-stage" viewBox="0 0 960 600" role="img" aria-label="Animerad arbetsyta"></svg></div><div class="creative-timeline"><div class="creative-timeline-head"><strong>Tidslinje</strong><span class="creative-time">0.0 s</span><button type="button" class="creative-play">Pausa</button></div><input class="creative-scrub" type="range" min="0" max="2400" value="0" aria-label="Tidslinje"><div class="creative-timeline-foot"><label>Varaktighet <input class="creative-duration" type="number" min="500" max="10000" step="100" value="2400"> ms</label><label><input class="creative-loop" type="checkbox" checked> Loopa</label></div></div><label class="creative-prompt-label">Beskriv vad du vill skapa<textarea class="creative-prompt" rows="2" maxlength="1200" placeholder="Exempel: En mystisk portal av svart järn, glödande runor och långsamt svävande partiklar..."></textarea></label><div class="creative-export"><button type="button" data-export="svg">Exportera animerad SVG</button><button type="button" data-export="png">Exportera PNG</button><button type="button" class="creative-send">Fortsätt i chatten</button></div></div></div>';
    document.body.append(root);
    stage=root.querySelector(".creative-stage");timeline=root.querySelector(".creative-scrub");layerList=root.querySelector(".creative-layers");titleInput=root.querySelector(".creative-title");
    button.addEventListener("click",()=>{root.hidden=false;render();});
    root.querySelector(".creative-close").addEventListener("click",()=>{root.hidden=true;save();});
    root.querySelectorAll("[data-add]").forEach(b=>b.addEventListener("click",()=>addLayer(b.dataset.add)));
    timeline.addEventListener("input",()=>{state.tick=Number(timeline.value);state.playing=false;updatePlay();root.querySelector(".creative-time").textContent=(state.tick/1000).toFixed(1)+" s";renderStage();});
    root.querySelector(".creative-play").addEventListener("click",()=>{state.playing=!state.playing;updatePlay();});
    root.querySelector(".creative-duration").addEventListener("change",e=>{state.duration=Math.max(500,Math.min(10000,Number(e.target.value)||2400));timeline.max=String(state.duration);save();});
    root.querySelector(".creative-loop").addEventListener("change",e=>{state.loop=e.target.checked;save();});
    root.querySelectorAll("[data-export]").forEach(b=>b.addEventListener("click",()=>b.dataset.export==="svg"?download("nyaninja-creative.svg",new Blob([exportSvg(true)],{type:"image/svg+xml"})):exportPng()));
    root.querySelector(".creative-send").addEventListener("click",()=>{const input=document.getElementById("commandInput");if(input){const prompt=root.querySelector(".creative-prompt")?.value.trim()||"";input.value=(prompt?"Skapa detta visuella innehåll: "+prompt+"\n\n":"")+"Fortsätt med den här visuella kompositionen i projektet. Den innehåller "+state.layers.length+" lager och en "+(state.duration/1000).toFixed(1)+" sekunders animation. Bevara stilen, förbättra detaljerna och använd den som en faktisk projektresurs.\n\nHär är den redigerbara SVG-källan:\n```svg\n"+exportSvg(true)+"\n```";input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();}root.hidden=true;});
    load();timeline.max=String(state.duration);root.querySelector(".creative-duration").value=String(state.duration);root.querySelector(".creative-loop").checked=state.loop;
    if(!state.layers.length){addLayer("circle");addLayer("star");addLayer("text");const text=state.layers.find(x=>x.type==="text");text.text="Din idé";text.color="#f1e7d5";state.selected=text.id;}
    render();updatePlay();requestAnimationFrame(frame);
  }
  function updatePlay(){const b=root?.querySelector(".creative-play");if(b)b.textContent=state.playing?"Pausa":"Spela";}
  function frame(now){raf=requestAnimationFrame(frame);if(!root||root.hidden)return;if(!last)last=now;const delta=Math.min(80,now-last);last=now;if(state.playing){state.tick+=delta;if(state.tick>=state.duration)state.tick=state.loop?state.tick%state.duration:state.duration;timeline.value=String(state.tick);root.querySelector(".creative-time").textContent=(state.tick/1000).toFixed(1)+" s";renderStage();}}
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",build,{once:true});else build();
})();
