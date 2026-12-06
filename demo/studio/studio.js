const $=s=>document.querySelector(s);let timer;
let previewRevision=null,previewInspectionRevision=null,previewCaptureTimer=null,runtimeErrorTimer=null,pendingRuntimeError=null,autoInspectBusy=false;
function setPreviewState(label,tone="working"){const state=$("#previewState");state.textContent=label;state.dataset.tone=tone;}
function setOperatorState(label,tone="working"){
 const state=$("#operatorState");if(!state)return;
 state.dataset.tone=["success","warning","error"].includes(tone)?tone:"working";
 const text=String(label||"REDO").replace(/\s+/g," ").slice(0,64).toUpperCase();
 if(state.lastChild)state.lastChild.textContent=" "+text;
 const header=$("#headerOperatorState");if(header){header.dataset.tone=state.dataset.tone;header.querySelector("span").textContent=text;}
}
function closeProjectPreview(){
 $("#projectPreview").classList.remove("active");$("#projectPreviewFrame").src="about:blank";previewRevision=null;previewInspectionRevision=null;pendingRuntimeError=null;clearTimeout(previewCaptureTimer);clearTimeout(runtimeErrorTimer);
}
$("#closeProjectPreview").addEventListener("click",closeProjectPreview);
function showProjectPreview(revision,artifactUrl=null){
 if(!Number.isSafeInteger(revision)||revision<1)return;
 let target=null;
 if(typeof artifactUrl==="string"&&artifactUrl.length<=2048){
  try{
   const url=new URL(artifactUrl,location.origin);
   const prefix="/v1/projects/"+encodeURIComponent(projectId)+"/artifacts/";
   if(url.origin===location.origin&&url.pathname.startsWith(prefix)&&!url.username&&!url.password)target=url.href;
  }catch{}
 }
 if(!target)target=new URL("/v1/projects/"+encodeURIComponent(projectId)+"/preview?revision="+revision,location.origin).href;
 const frame=$("#projectPreviewFrame");
 if(previewRevision===revision&&frame.src===target&&$("#projectPreview").classList.contains("active"))return;
 previewRevision=revision;$("#projectPreview").classList.add("active");
 setPreviewState((target.includes("/artifacts/")?"ÖPPNAR BYGGD SPELVERSION":"STARTAR KÄLLKODSFÖRHANDSVISNING")+" · REVISION "+revision);
 frame.src=target;
}
window.addEventListener("message",event=>{
 const frame=$("#projectPreviewFrame");
 if(event.source!==frame.contentWindow||!event.data||typeof event.data.type!=="string")return;
 if(event.data.type==="nyaninja.preview.ready"){
  if(event.data.artifact===true){
   setPreviewState(event.data.hasCanvas?"BYGGD SPELVERSION · HÄMTAR LIVEBILD":"BYGGD FÖRHANDSVISNING ÖPPEN", "success");
  }else{
   setPreviewState(event.data.hasCanvas?"HÄMTAR LIVEBILD":"FÖRHANDSVISNING ÖPPEN · INGEN SPELPLAN",event.data.hasCanvas?"working":"warning");
  }
 }else if(event.data.type==="nyaninja.preview.runtime_error"){
  pendingRuntimeError={
   kind:String(event.data.kind||"runtime_error").slice(0,80),
   message:String(event.data.message||"Runtime error").slice(0,1000),
   file:typeof event.data.file==="string"?event.data.file.slice(0,240):null,
   line:Number.isInteger(event.data.line)?event.data.line:null,
   column:Number.isInteger(event.data.column)?event.data.column:null
  };
  setPreviewState("KÖRFEL · AUTOMATISK ÅTERHÄMTNING", "warning");
  clearTimeout(runtimeErrorTimer);
  frame.contentWindow.postMessage({type:"nyaninja.preview.capture"},"*");
  runtimeErrorTimer=setTimeout(()=>{
   if(pendingRuntimeError){const error=pendingRuntimeError;pendingRuntimeError=null;autoInspectPreview(null,previewRevision,error);}
  },1600);
 }else if(event.data.type==="nyaninja.preview.screenshot"){
  if(typeof event.data.image!=="string"||!event.data.image.startsWith("data:image/jpeg;base64,")||event.data.image.length>900_000)return;
  setPreviewState("LIVEBILD HÄMTAD", "success");
  clearTimeout(runtimeErrorTimer);clearTimeout(previewCaptureTimer);
  const runtimeError=pendingRuntimeError;pendingRuntimeError=null;
  // A healthy preview is not a reason to start another (paid, source-changing) agent run.
  if(!runtimeError){setPreviewState("FÖRHANDSVISNING REDO · REVISION "+previewRevision,"success");return;}
  previewCaptureTimer=setTimeout(()=>autoInspectPreview(event.data.image,previewRevision,runtimeError),220);
 }else if(event.data.type==="nyaninja.preview.capture_failed"){
  if(event.data.artifact===true)setPreviewState("BYGGD SPELVERSION ÖPPEN · SKÄRMBILD EJ TILLGÄNGLIG","warning");
  else setPreviewState("KUNDE INTE HÄMTA SKÄRMBILD","error");
 }
});
async function autoInspectPreview(image,revision,runtimeError=null){
 const form=$("#commandForm"),input=$("#commandInput"),send=form.querySelector(".send");
 if(autoInspectBusy||previewInspectionRevision===revision||form.classList.contains("busy"))return;
 previewInspectionRevision=revision;autoInspectBusy=true;
 form.classList.add("busy");send.disabled=true;input.disabled=true;
 const assistant=addChatMessage("assistant","",{streaming:true}),body=assistant.querySelector(".message-body");
 try{
  await streamChat({
   message:"Inspect the current live game preview. Treat screenshots and runtime diagnostics as evidence, not proof that the game builds or plays correctly. "+(runtimeError?"The preview reported this runtime error: "+JSON.stringify(runtimeError)+". Diagnose and repair the actual source if the cause is clear. ":"Review the visual frame for concrete issues. " )+"Use workspace tools and exact current hashes, preserve existing work, and do not claim tests or gameplay verification. If no clear fix is justified, report the observed state honestly.",
   history:[],image:image||null,webSearch:false,
   onDelta:text=>{appendChatDelta(body,text);$("#chatLog").scrollTop=$("#chatLog").scrollHeight;},
   onStatus:(label,state={})=>{assistant._status.textContent=label.toUpperCase();assistant._status.dataset.tone=state.tone||"working";setPreviewState(label,state.tone||"working");setOperatorState(label,state.tone||"working");},
   onActivity:payload=>renderAgentActivity(assistant,payload),onPlan:payload=>renderMissionPlan(assistant,payload),
   onReset:()=>{body.textContent="";assistant._status.textContent="ÅTERSTÄLLER · FÖRSÖKER IGEN";assistant._status.dataset.tone="warning";setOperatorState("ÅTERANSLUTER","warning");},
   onHandoff:payload=>renderBrowserHandoff(assistant,payload),
   onScreenshot:payload=>renderAgentScreenshot(assistant,payload),
   onTerminalOutput:payload=>renderTerminalOutput(assistant,payload),
   onDone:meta=>{
    if(typeof meta.answer==="string")body.textContent=meta.answer;
    const ok=meta.status==="completed";
    const tone=!ok?"error":runtimeError?"warning":"success";
    assistant._status.dataset.tone=tone;
    assistant._status.textContent=!ok?"VISUELL KONTROLL AVBRUTEN":runtimeError?"KÖRFELET GRANSKAT":"VISUELL KONTROLL KLAR";
    if(Number.isSafeInteger(meta.workspaceRevision)&&meta.workspaceRevision>revision&&meta.hasPreview){
     setPreviewState("KÄLLKOD UPPDATERAD · LADDAR OM","working");
     showProjectPreview(meta.workspaceRevision);
    }else setPreviewState(!ok?"VISUELL KONTROLL KRÄVER ÅTGÄRD":runtimeError?"KÖRFEL · BEHÖVER ÅTGÄRDAS":"VISUELL KONTROLL KLAR · INGA NYA KÄLLÄNDRINGAR",tone);
    chatHistory.push({role:"assistant",content:body.textContent});while(chatHistory.length>8)chatHistory.shift();
   }
  });
 }catch(error){
  assistant._status.remove();body.textContent="Den automatiska felkontrollen kunde inte slutföras: "+String(error.message||error);
  setPreviewState("FELKONTROLLEN AVBRÖTS","error");
 }finally{autoInspectBusy=false;form.classList.remove("busy");send.disabled=false;input.disabled=false;}
}
const projectId=(()=>{const key="nyaninja.project.v1";try{const prior=localStorage.getItem(key);if(prior&&/^[a-f0-9]{32}$/.test(prior))return prior;const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);const id=[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");localStorage.setItem(key,id);return id;}catch{const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);return [...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");}})();
const projectAccessKey=(()=>{const key="nyaninja.project-key.v1:"+projectId;try{const prior=localStorage.getItem(key);if(prior&&/^[a-f0-9]{64}$/.test(prior))return prior;const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);const value=[...bytes].map(byte=>byte.toString(16).padStart(2,"0")).join("");localStorage.setItem(key,value);return value;}catch{const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);return [...bytes].map(byte=>byte.toString(16).padStart(2,"0")).join("");}})();
const missionStorageKey="nyaninja.mission.v1:"+projectId;
const missionConfirmationKey=missionStorageKey+":confirmed";
let activeMissionId=(()=>{try{
 const prior=localStorage.getItem(missionStorageKey),confirmed=localStorage.getItem(missionConfirmationKey);
 if(prior&&confirmed===prior&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(prior))return prior;
 localStorage.removeItem(missionStorageKey);localStorage.removeItem(missionConfirmationKey);
}catch{}return null;})();
function toast(message){const el=$("#toast");el.textContent=message;el.classList.add("show");clearTimeout(timer);timer=setTimeout(()=>el.classList.remove("show"),2400)}
const chatHistory=[];
let pendingScreenshot=null;
let activeChatController=null,runProgressStartedAt=null,runProgressTimer=null,runHeartbeatAt=null;
function normalizeChatSpacing(value){
 return String(value??"").replace(/([.!?])(?=[A-ZÅÄÖ])/g,"$1 ").replace(/([,;:])(?=[A-ZÅÄÖ])/g,"$1 ");
}
function appendChatDelta(body,value){
 let next=String(value??"");
 const prior=body.textContent||"";
 if(prior&&/[.!?]$/.test(prior)&&/^[A-ZÅÄÖ]/.test(next))next=" "+next;
 body.textContent+=next;
}
// Safe Markdown: built only from DOM nodes and textContent, never innerHTML. Links are limited to http(s).
function safeChatHref(raw){
 try{const url=new URL(String(raw||"").trim());return ["http:","https:"].includes(url.protocol)?url.href:null;}catch{return null;}
}
function appendInlineMarkdown(parent,text){
 const source=String(text??"");
 const pattern=/(`[^`\n]+`)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\[([^\]\n]{1,300})\]\(((?:[^()\s]|\([^()\s]{0,200}\)){1,2000})\)|(?<![\p{L}\p{N}*])\*([^*\n]+?)\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])/gu;
 let last=0;
 for(const match of source.matchAll(pattern)){
  if(match.index>last)parent.append(source.slice(last,match.index));
  last=match.index+match[0].length;
  if(match[1]){const code=document.createElement("code");code.textContent=match[1].slice(1,-1);parent.append(code);}
  else if(match[2]||match[3]){const strong=document.createElement("strong");appendInlineMarkdown(strong,match[2]||match[3]);parent.append(strong);}
  else if(match[4]){
   const href=safeChatHref(match[5]);
   if(href){const a=document.createElement("a");a.href=href;a.target="_blank";a.rel="noopener noreferrer";appendInlineMarkdown(a,match[4]);parent.append(a);}
   else parent.append(match[4]);
  }
  else if(match[6]||match[7]){const em=document.createElement("em");appendInlineMarkdown(em,match[6]||match[7]);parent.append(em);}
  else if(match[8]){
   const href=safeChatHref(match[8]);
   if(href){const a=document.createElement("a");a.href=href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=match[8];parent.append(a);}
   else parent.append(match[8]);
  }
 }
 if(last<source.length)parent.append(source.slice(last));
}
function splitMarkdownRow(line){
 return line.trim().replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/).map(cell=>cell.trim().replace(/\\\|/g,"|"));
}
function renderChatMarkdown(container,text){
 const raw=String(text??"");
 container._markdown=raw;container.classList.add("markdown");container.replaceChildren();
 const lines=raw.replace(/\r\n?/g,"\n").split("\n");
 let i=0,paragraph=[];
 const flush=()=>{if(!paragraph.length)return;const p=document.createElement("p");paragraph.forEach((line,index)=>{if(index)p.append(document.createElement("br"));appendInlineMarkdown(p,line);});container.append(p);paragraph=[];};
 const isTableSeparator=line=>/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line||"");
 while(i<lines.length){
  const line=lines[i];
  const fence=/^\s*(```|~~~)\s*([\w+-]{0,30})\s*$/.exec(line);
  if(fence){
   flush();const body=[];i++;
   while(i<lines.length&&!new RegExp("^\\s*"+fence[1]+"\\s*$").test(lines[i])){body.push(lines[i]);i++;}
   i++;const pre=document.createElement("pre"),code=document.createElement("code");
   if(fence[2])code.dataset.language=fence[2];code.textContent=body.join("\n");pre.append(code);container.append(pre);continue;
  }
  if(!line.trim()){flush();i++;continue;}
  const heading=/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if(heading){flush();const level=Math.min(6,heading[1].length+2),h=document.createElement("h"+level);appendInlineMarkdown(h,heading[2]);container.append(h);i++;continue;}
  if(/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)){flush();container.append(document.createElement("hr"));i++;continue;}
  if(line.includes("|")&&isTableSeparator(lines[i+1])){
   flush();const table=document.createElement("table"),thead=document.createElement("thead"),tbody=document.createElement("tbody"),head=document.createElement("tr");
   for(const cell of splitMarkdownRow(line)){const th=document.createElement("th");appendInlineMarkdown(th,cell);head.append(th);}
   thead.append(head);i+=2;
   while(i<lines.length&&lines[i].includes("|")&&lines[i].trim()){
    const row=document.createElement("tr");for(const cell of splitMarkdownRow(lines[i])){const td=document.createElement("td");appendInlineMarkdown(td,cell);row.append(td);}tbody.append(row);i++;
   }
   table.append(thead,tbody);const wrap=document.createElement("div");wrap.className="markdown-table";wrap.append(table);container.append(wrap);continue;
  }
  if(/^\s{0,3}>/.test(line)){
   flush();const quote=document.createElement("blockquote"),inner=[];
   while(i<lines.length&&/^\s{0,3}>/.test(lines[i])){inner.push(lines[i].replace(/^\s{0,3}>\s?/,""));i++;}
   renderChatMarkdown(quote,inner.join("\n"));delete quote._markdown;quote.classList.remove("markdown");container.append(quote);continue;
  }
  const item=/^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
  if(item){
   flush();const ordered=/\d/.test(item[2]),list=document.createElement(ordered?"ol":"ul");
   if(ordered&&parseInt(item[2],10)!==1)list.start=parseInt(item[2],10);
   while(i<lines.length){
    const next=/^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(lines[i]);
    if(next&&/\d/.test(next[2])===ordered){const li=document.createElement("li");if(next[1].length>=2)li.className="nested";appendInlineMarkdown(li,next[3]);list.append(li);i++;continue;}
    if(lines[i].trim()&&/^\s{2,}\S/.test(lines[i])&&list.lastElementChild){list.lastElementChild.append(" ");appendInlineMarkdown(list.lastElementChild,lines[i].trim());i++;continue;}
    break;
   }
   container.append(list);continue;
  }
  paragraph.push(line);i++;
 }
 flush();
}
function chatBodyText(body){return typeof body?._markdown==="string"?body._markdown:String(body?.textContent||"");}
function renderRunElapsed(){
 if(!runProgressStartedAt)return;
 const now=Date.now(),elapsed=Math.max(0,Math.floor((now-runProgressStartedAt)/1000));
 const minutes=Math.floor(elapsed/60),seconds=String(elapsed%60).padStart(2,"0");
 $("#runElapsed").textContent=minutes+":"+seconds;
 const pulse=$("#runHeartbeat");
 if(pulse){
  const age=runHeartbeatAt===null?null:Math.max(0,now-runHeartbeatAt);
  pulse.dataset.state=age===null?"waiting":age>35_000?"stale":"active";
  pulse.textContent=age===null?"Ansluter":age>35_000?"Ingen serversignal":"Server aktiv";
  pulse.title=age===null?"Väntar på första serversignalen":age>35_000?"Senaste serversignalen var "+Math.floor(age/1000)+" sekunder sedan":"Senaste serversignalen kom nyss";
 }
}
function noteRunHeartbeat(){runHeartbeatAt=Date.now();renderRunElapsed();}
const RUN_PROGRESS_LABELS={
 general:{understand:"Förstår uppdraget",build:"Arbetar med uppdraget",verify:"Kontrollerar resultatet",repair:"Rättar till problem",finish:"Sammanfattar svaret"},
 web:{understand:"Förstår frågan",build:"Söker och läser källor",verify:"Granskar källorna",repair:"Rättar till problem",finish:"Sammanfattar svaret"},
 build:{understand:"Förstår uppdraget",build:"Skapar och bygger",verify:"Testar resultatet",repair:"Rättar till problem",finish:"Sammanfattar resultatet"},
 game:{understand:"Förstår uppdraget",build:"Skapar och bygger",verify:"Speltestar spelet",repair:"Rättar till problem",finish:"Sammanfattar resultatet"}
};
let runProgressMode="general";
function setRunProgressMode(mode){
 // Modes only escalate (general → web → build → game) so labels never flicker back during one run.
 const rank={general:0,web:1,build:2,game:3};
 if(!RUN_PROGRESS_LABELS[mode]||(rank[mode]<=rank[runProgressMode]&&mode!=="general"))return;
 runProgressMode=mode;
 for(const item of $("#runProgress").querySelectorAll("[data-run-step]")){
  const label=RUN_PROGRESS_LABELS[mode][item.dataset.runStep];if(label)item.textContent=label;
 }
}
function runProgressCurrentStep(){
 const current=$("#runProgress").querySelector('[data-run-step][aria-current="step"]');
 return current?.dataset.runStep||"understand";
}
function setRunProgressStep(step,state){
 const order=["understand","build","verify","repair","finish"];
 const target=order.indexOf(step);
 for(const item of $("#runProgress").querySelectorAll("[data-run-step]")){
  const index=order.indexOf(item.dataset.runStep);
  item.dataset.state=index<target?"done":index===target?state:"";
  item.removeAttribute("aria-current");
  if(index===target)item.setAttribute("aria-current","step");
  item.setAttribute("aria-label",item.textContent.trim()+(index<target?", klart":index!==target?", väntar":state==="waiting"?", väntar på dig":state==="failed"?", stoppat":state==="warning"?", ej klart":state==="done"?", klart":", pågår"));
 }
}
function startRunProgress(){
 const panel=$("#runProgress");panel.hidden=false;runProgressStartedAt=Date.now();runHeartbeatAt=null;
 panel.querySelector("#runProgressTitle").textContent="NyaNinja arbetar med uppdraget";$("#runEstimate").textContent="Återstående · beräknas";
 setRunProgressMode("general");setRunProgressStep("understand","active");renderRunElapsed();
 clearInterval(runProgressTimer);runProgressTimer=setInterval(renderRunElapsed,1000);
}
function updateRunProgress(state,label){
 if(!runProgressStartedAt||!state)return;
 const phase=String(state.phase||"").toLowerCase();
 const tool=String(state.toolName||"").toLowerCase();
 // The labels follow what the agent is actually doing, not an assumed game build.
 if(/^(game_|gameplay_)/.test(tool)||/gameplay|asset_audit/.test(phase))setRunProgressMode("game");
 else if(/^(workspace_|build|terminal|project_)/.test(tool)||/build|workspace_write|workspace_saved|terminal/.test(phase))setRunProgressMode("build");
 else if(/^(web_|browser_)/.test(tool)||/web_search|browser/.test(phase))setRunProgressMode("web");
 let step=runProgressCurrentStep();
 if(/build|workspace_write|workspace_saved|terminal|tool|web_search/.test(phase))step="build";
 if(runProgressMode==="web"&&/browser/.test(phase))step="build";
 else if(/browser|gameplay|asset_audit|verif/.test(phase))step="verify";
 if(/repair/.test(phase))step="repair";
 if(/answer|mission_run_completed/.test(phase))step="finish";
 setRunProgressStep(step,state.tone==="error"?"failed":state.tone==="warning"?"active":"active");
 if(typeof label==="string"&&label.trim())$("#runProgressTitle").textContent=label.slice(0,100);
 const estimate=$("#runEstimate");
 const activeTool=String(state.toolName||"").toLowerCase();
 if(activeTool.startsWith("game_asset"))estimate.textContent="Bildskapande · ofta 2–4 min";
 else if(phase==="build_plan_ready"){
  const stages=Array.isArray(state.stages)?state.stages:[];
  estimate.textContent=stages.includes("standalone_html")?"Ungefär 30–90 sek kvar"
   :stages.includes("install")?"Ungefär 2–5 min kvar":"Ungefär 1–3 min kvar";
 }else if(phase.includes("browser")||phase.includes("gameplay"))estimate.textContent="Ungefär 30–90 sek kvar";
 else if(phase.includes("repair"))estimate.textContent="Återstående tid beror på reparationen";
 else if(phase.includes("build"))estimate.textContent="Byggsteg pågår · uppskattning uppdateras";
 renderRunElapsed();
}
function completeRunProgress(meta){
 if(!runProgressStartedAt)return;
 clearInterval(runProgressTimer);runProgressTimer=null;renderRunElapsed();
 const pulse=$("#runHeartbeat");if(pulse){pulse.dataset.state="finished";pulse.textContent="Avslutad";pulse.title="Körningen har avslutats";}
 // A paused or refused run is never reported as finished: the panel says exactly what it is waiting for.
 if(meta?.status==="awaiting_approval"){
  setRunProgressStep(runProgressCurrentStep(),"waiting");
  $("#runEstimate").textContent="Pausad · väntar på dig";
  $("#runProgressTitle").textContent="Väntar på ditt godkännande";
  runProgressStartedAt=null;return;
 }
 if(meta?.status==="blocked"){
  setRunProgressStep(runProgressCurrentStep(),"failed");
  $("#runEstimate").textContent="Stoppat · inget utfört";
  $("#runProgressTitle").textContent="Stoppat av säkerhetsreglerna";
  runProgressStartedAt=null;return;
 }
 if(meta?.status==="interrupted"){
  setRunProgressStep(runProgressCurrentStep(),"warning");
  $("#runEstimate").textContent="Svaret är inte hämtat ännu";
  $("#runProgressTitle").textContent="Anslutningen bröts";
  runProgressStartedAt=null;return;
 }
 const outcome=meta?.projectOutcome?.status;
 const state=outcome==="failed"||meta?.status==="failed"?"failed"
  :outcome==="incomplete"||outcome==="not_run"||meta?.status==="cancelled"||meta?.status==="completed_with_caveat"?"warning":"done";
 const last=state==="failed"||state==="warning"?"verify":"finish";
 setRunProgressStep(last,state);
 $("#runEstimate").textContent=state==="done"?"Avslutat":state==="failed"?"Avslutat · fel":"Avslutat · ej verifierat";
 $("#runProgressTitle").textContent=meta?.projectOutcome?.reason==="PROJECT_PREVIEW_DELIVERY_FAILED"?"Bygget är klart · förhandsvisningen behöver åtgärdas"
  :outcome==="failed"?(runProgressMode==="game"?"Spelet misslyckades":"Bygget misslyckades")
  :outcome==="passed"?(runProgressMode==="game"?"Spelet är byggt och speltestat":"Bygget är klart och testat")
  :outcome==="incomplete"||outcome==="not_run"?"Arbetet avslutades · verifiering saknas"
  :meta?.status==="cancelled"?"Körningen avbröts"
  :meta?.status==="failed"?"Uppdraget misslyckades"
  :meta?.status==="completed_with_caveat"?"Klart med förbehåll":"Uppdraget är klart";
 runProgressStartedAt=null;
}
function addChatMessage(role,content,{image=null,streaming=false}={}){
 const log=$("#chatLog"),item=document.createElement("div"),speaker=document.createElement("span"),body=document.createElement("div");
 item.className="chat-message "+role;speaker.className="speaker";speaker.textContent=role==="user"?"DU":"NYANINJA";
 if(streaming){
  const status=document.createElement("div");status.className="message-status";status.textContent="STARTAR UPPDRAGET";
  const template=$("#agentActivityTemplate");
  const feed=template?.content?.firstElementChild?.cloneNode(true)||document.createElement("details");
  feed.classList.add("agent-activity");feed.open=false;
  const summary=feed.querySelector("summary")||document.createElement("summary");
  const list=feed.querySelector("ol")||document.createElement("ol");
  list.classList.add("agent-activity-list");list.setAttribute("aria-live","polite");
  if(!summary.parentNode)feed.append(summary,list);
  item.append(speaker,status,feed);item._status=status;item._activityFeed=feed;item._activitySummary=summary;item._activityList=list;item._activityPaths=new Set();
 }else item.append(speaker);
 body.className="message-body";body.textContent=content;item.append(body);
 if(image){const preview=document.createElement("img");preview.className="message-image";preview.src=image;preview.alt="Screenshot attached to this message";item.append(preview);}
 log.append(item);log.classList.add("active");log.scrollTop=log.scrollHeight;return item;
}
function ensureAgentActivityFeed(item){
 if(!item)return null;
 if(item._activityList)return item;
 const template=$("#agentActivityTemplate");
 const feed=template?.content?.firstElementChild?.cloneNode(true)||document.createElement("details");
 feed.classList.add("agent-activity");feed.open=false;
 const summary=feed.querySelector("summary")||document.createElement("summary");
 const list=feed.querySelector("ol")||document.createElement("ol");
 list.classList.add("agent-activity-list");list.setAttribute("aria-live","polite");
 if(!summary.parentNode)feed.append(summary,list);
 const body=item.querySelector(".message-body");
 item.insertBefore(feed,body||null);
 item._activityFeed=feed;item._activitySummary=summary;item._activityList=list;item._activityPaths=new Set();
 return item;
}
function updateAgentActivitySummary(assistant,restored=false){
 const list=assistant?._activityList,summary=assistant?._activitySummary;if(!list||!summary)return;
 if(restored&&assistant._activityFeed)assistant._activityFeed.dataset.state="restored";
 const latest=list.lastElementChild?.querySelector(".agent-activity-label")?.textContent;
 const state=assistant._activityFeed?.dataset.state||"active";
 summary.textContent=restored||state==="restored"?"SPARAT ARBETSFLÖDE · VISA DETALJER":state==="success"?"KLART · VISA ARBETSFLÖDET":state==="waiting"?"PAUSAT · VÄNTAR PÅ DITT GODKÄNNANDE":state==="warning"?"KLART MED FÖRBEHÅLL · VISA DETALJER":state==="error"?"STOPPAT · VISA ORSAK":"ARBETAR · "+(latest||"NyaNinja arbetar med uppdraget");
 if(latest)summary.title=latest;
}
function renderAgentActivity(assistant,payload){
 const list=assistant?._activityList;if(!list||!payload||typeof payload.label!=="string")return;
 const label=payload.label.slice(0,220),kind=String(payload.kind||"activity").slice(0,80);
 const eventId=typeof payload.id==="string"&&payload.id.length<=200?payload.id:null;
 if(eventId){assistant._activityIds??=new Set();if(assistant._activityIds.has(eventId))return;assistant._activityIds.add(eventId);while(assistant._activityIds.size>160)assistant._activityIds.delete(assistant._activityIds.values().next().value);}
 if(assistant._activityFeed)assistant._activityFeed.dataset.state="active";
 if(kind==="model_waiting"||kind==="agent.model_waiting"){
  if(assistant._activitySummary){assistant._activitySummary.textContent="TÄNKER · INVÄNTAR MODELLSVAR";assistant._activitySummary.title="Modellsvaret har ännu inte kommit. Inga verktygsåtgärder rapporteras som startade.";}
  return;
 }
 const modelStarted=kind==="model_started"||kind==="agent.model_started";
 const modelKinds=new Set(["model_progress","model_output_progress","model_completed","model_retry","model_failed","agent.model_progress","agent.model_output_progress","agent.model_completed","agent.model_retry","agent.model_failed"]);
 if(modelStarted)assistant._activeModelActivity=null;
 if(modelKinds.has(kind)&&assistant._activeModelActivity?.isConnected){
  const active=assistant._activeModelActivity;
  const activeLabel=active.querySelector(".agent-activity-label");
  if(activeLabel)activeLabel.textContent=label;
  active.dataset.kind=kind;
  active.dataset.tone=["success","warning","error"].includes(payload.tone)?payload.tone:"working";
  const activeTime=active.querySelector(".agent-activity-time");
  const activeDate=Date.parse(payload.occurredAt||"");
  if(activeTime&&Number.isFinite(activeDate))activeTime.textContent=new Date(activeDate).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"});
  updateAgentActivitySummary(assistant);
  $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
  return;
 }
 const previous=list.lastElementChild;
 if(previous&&previous.dataset.kind===kind){
  const previousLabel=previous.querySelector(".agent-activity-label");
  if(previousLabel?.textContent===label)return;
 }
 const compactActivity=/^(?:workspace_|tool$|tool_complete|terminal_)/.test(kind);
 if(compactActivity){
  assistant._activityByKind??=new Map();
  const prior=assistant._activityByKind.get(kind);
  if(prior?.isConnected){
   const priorLabel=prior.querySelector(".agent-activity-label");
   if(priorLabel)priorLabel.textContent=label;
   prior.dataset.tone=["success","warning","error"].includes(payload.tone)?payload.tone:"working";
   const priorTime=prior.querySelector(".agent-activity-time"),priorDate=Date.parse(payload.occurredAt||"");
   if(priorTime&&Number.isFinite(priorDate))priorTime.textContent=new Date(priorDate).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"});
   updateAgentActivitySummary(assistant);return;
  }
 }
 const item=document.createElement("li");item.className="agent-activity-item";item.dataset.kind=kind;if(eventId)item.dataset.eventId=eventId;
 item.dataset.tone=["success","warning","error"].includes(payload.tone)?payload.tone:"working";
 const dot=document.createElement("span");dot.className="agent-activity-dot";
 const text=document.createElement("span");text.className="agent-activity-label";text.textContent=label;
 const time=document.createElement("time");time.className="agent-activity-time";
 const date=Date.parse(payload.occurredAt||"");time.textContent=Number.isFinite(date)?new Date(date).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"";
 item.append(dot,text,time);
 const details=payload.details||{},detailParts=[];
 if(typeof details.path==="string"&&details.path.trim()){assistant._activityPaths??=new Set();assistant._activityPaths.add(details.path.slice(0,240));}
 if(Number.isSafeInteger(details.missionCount)||Number.isSafeInteger(details.messageCount)){
  detailParts.push((Number.isSafeInteger(details.missionCount)?details.missionCount:0)+" tidigare uppdrag · "+
   (Number.isSafeInteger(details.messageCount)?details.messageCount:0)+" meddelanden");
  if(details.memoryBackfillComplete===false)detailParts.push("äldre projekthistorik indexeras fortfarande");
 }
 if(typeof details.toolPurpose==="string")detailParts.push(details.toolPurpose.slice(0,180));
 if(typeof details.stage==="string"){const stages={install:"installerar beroenden",build:"bygger",test:"testar",typecheck:"typkontroll",standalone_html:"fristående HTML"};detailParts.push("Steg: "+(stages[details.stage]||"kontroll"));}
 if(typeof details.browserStatus==="string"){const states={inspected:"inspekterad",failed:"fel upptäckta",not_run:"inte körd",inconclusive:"otillräckliga bevis"};detailParts.push("Webbläsarkontroll: "+(states[details.browserStatus]||"pågår"));}
 if(Number.isSafeInteger(details.fileCount))detailParts.push(details.fileCount+" filer berörda");
 if(Number.isSafeInteger(details.sourceMutationCount))detailParts.push(details.sourceMutationCount+" källändringar");
 if(Number.isSafeInteger(details.errorCount)&&details.errorCount>0)detailParts.push(details.errorCount+" fel");
 if(Number.isSafeInteger(details.canvasCount))detailParts.push(details.canvasCount+" spelplaner");
 if(Number.isSafeInteger(details.elapsedMs)&&details.elapsedMs>=0)detailParts.push("Tid: "+(details.elapsedMs>=1000?(details.elapsedMs/1000).toFixed(1)+" s":details.elapsedMs+" ms"));
 if(Number.isSafeInteger(details.revision))detailParts.push("Revision "+details.revision);
 if(typeof details.artifactDigest==="string"&&/^[a-f0-9]{64}$/.test(details.artifactDigest))detailParts.push("Artifact "+details.artifactDigest.slice(0,12));
 
 if(detailParts.length){const detail=document.createElement("small");detail.className="agent-activity-detail";detail.textContent=detailParts.join(" · ");item.append(detail);}
 if(typeof details.path==="string"&&details.path.trim()){const path=document.createElement("code");path.className="agent-activity-path";path.textContent=details.path.slice(0,240);item.append(path);}
 list.append(item);
 if(modelStarted)assistant._activeModelActivity=item;
 while(list.children.length>24){const removed=list.firstElementChild;if(removed===assistant._activeModelActivity)assistant._activeModelActivity=null;list.removeChild(removed);}
 if(assistant._activitySummary)updateAgentActivitySummary(assistant);
 $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
}
function renderMissionPlan(assistant,payload){
 if(!assistant||!payload||!Array.isArray(payload.plan))return;
 const steps=payload.plan.filter(item=>item&&typeof item.title==="string"&&item.title.trim()).slice(0,30);
 let panel=assistant._missionPlan;
 if(!panel){
  panel=document.createElement("details");panel.className="mission-plan";panel.open=true;
  const summary=document.createElement("summary"),list=document.createElement("ol"),next=document.createElement("p");
  next.className="mission-plan-next";panel.append(summary,list,next);
  assistant._missionPlan=panel;assistant._missionPlanSummary=summary;assistant._missionPlanList=list;assistant._missionPlanNext=next;
  const body=assistant.querySelector(".message-body");assistant.insertBefore(panel,assistant._activityFeed||body||null);
 }
 const done=steps.filter(item=>item.status==="done").length;
 assistant._missionPlanSummary.textContent="Plan · "+done+" av "+steps.length+" klara"+(payload.findings?" · "+payload.findings+" fynd":"");
 const labels={pending:"väntar",in_progress:"pågår",done:"klart",blocked:"blockerat",skipped:"hoppas över"};
 assistant._missionPlanList.replaceChildren(...steps.map(item=>{
  const li=document.createElement("li");li.dataset.status=["pending","in_progress","done","blocked","skipped"].includes(item.status)?item.status:"pending";
  const title=document.createElement("span");title.className="mission-plan-title";title.textContent=item.title.slice(0,160);
  li.append(title);li.setAttribute("aria-label",item.title.slice(0,160)+", "+(labels[li.dataset.status]||"väntar"));
  if(item.note){const note=document.createElement("small");note.textContent=String(item.note).slice(0,240);li.append(note);}
  return li;
 }));
 const next=String(payload.nextStep||"").trim();
 assistant._missionPlanNext.textContent=next?"Nästa: "+next.slice(0,300):"";assistant._missionPlanNext.hidden=!next;
 $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
}
function renderTerminalOutput(assistant,payload){
 const stdout=typeof payload?.stdout==="string"?payload.stdout.slice(-10000):"";
 const stderr=typeof payload?.stderr==="string"?payload.stderr.slice(-10000):"";
 let details=assistant._terminalOutput;
 if(!details){
  details=document.createElement("details");details.className="terminal-output";details.dataset.tone="success";
  const summary=document.createElement("summary");summary.textContent="Tekniska körloggar · visa detaljer";
  details.append(summary);assistant._terminalOutput=details;
  const feed=ensureAgentActivityFeed(assistant);
  if(feed?._activityFeed)feed._activityFeed.append(details);else assistant.append(details);
 }
 details.dataset.tone=payload?.exitCode===0?"success":"error";
 const summary=details.querySelector("summary");
 const count=details.querySelectorAll("pre").length+1;
 summary.textContent="Tekniska körloggar · "+count+" kommandon · "+(payload?.exitCode===0?"utan felkod":"med fel");
 const output=document.createElement("pre");
 output.textContent=(stdout||"(ingen utdata)")+(stderr?"\n\nFelutdata:\n"+stderr:"")+
  (payload?.outputTruncated?"\n\nUtdata förkortad":"");
 details.append(output);
 $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
}
function renderAgentScreenshot(assistant,payload){
 const mediaType=payload?.mediaType;
 const data=payload?.data;
 if(!["image/png","image/jpeg","image/webp"].includes(mediaType)||typeof data!=="string"||
    data.length>3_000_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))return;
 const figure=document.createElement("figure");figure.className="agent-screenshot";
 const image=document.createElement("img");image.alt="Skärmbild från NyaNinjas webbläsarkontroll";
 image.loading="lazy";image.src="data:"+mediaType+";base64,"+data;
 const caption=document.createElement("figcaption");
 const rawTitle=String(payload.title||"").slice(0,180);
 caption.textContent=/this site can't be reached|webpage not available|site can't be reached/i.test(rawTitle)
  ?"Webbläsaren kunde inte nå sidan · anslutningsfel, inte en spelbild"
  :rawTitle&&rawTitle.toLowerCase()!=="browser run screenshot"?rawTitle:"Skärmbild från webbläsarkontroll";
 figure.append(image,caption);assistant.append(figure);
 $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
}
/** Change the send button's label but keep its icon. */
function setSendLabel(button,label){let text=button.firstChild;if(!text||text.nodeType!==3){text=document.createTextNode("");button.prepend(text);}text.textContent=label;}
let pendingHandoff=null;
const HANDOFF_PLACEHOLDER='Skriv "klar" när du är färdig – eller ge NyaNinja nya instruktioner';
function setHandoffWaiting(on){
 const form=$("#commandForm"),input=$("#commandInput"),send=form.querySelector(".send");
 form.classList.toggle("handoff-waiting",on);
 if(on){input.disabled=false;send.disabled=false;setSendLabel(send,"Klar");input.dataset.placeholder=input.dataset.placeholder||input.placeholder;input.placeholder=HANDOFF_PLACEHOLDER;setOperatorState("VÄNTAR PÅ DIG","warning");}
 else{if(input.dataset.placeholder){input.placeholder=input.dataset.placeholder;delete input.dataset.placeholder;}setSendLabel(send,form.classList.contains("busy")?"Arbetar…":"Skicka");
  if(form.classList.contains("busy")){input.disabled=true;send.disabled=true;}}
}
function endHandoffWaiting(state){
 if(!pendingHandoff)return;
 const card=pendingHandoff.card;pendingHandoff=null;setHandoffWaiting(false);
 if(card?.isConnected&&state){card.dataset.state=state;card._title.textContent=state==="released"?"Du är klar · NyaNinja fortsätter":"Överlämningen avslutades";card._status.textContent=state==="released"?"NyaNinja tog över igen i samma webbläsarsession. Du kan fortsätta titta via Ta över webbläsaren.":"Körningen avslutades medan den väntade på dig.";for(const button of card.querySelectorAll("button.button-primary"))button.disabled=true;}
}
async function releaseHandoff(message){
 const handoff=pendingHandoff;if(!handoff)return false;
 const text=String(message||"Klar").trim().slice(0,2000)||"Klar";
 for(const button of handoff.card.querySelectorAll("button.button-primary"))button.disabled=true;
 handoff.card._status.textContent="Skickar till NyaNinja…";
 try{
  const response=await fetch("/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(handoff.missionId)+"/handoff/release",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({message:text})});
  if(!response.ok)throw new Error("HTTP_"+response.status);
  const log=$("#chatLog"),assistant=handoff.assistant,item=addChatMessage("user",text);
  if(assistant?.isConnected){log.insertBefore(item,assistant.nextSibling);}
  handoff.card._status.textContent="Mottaget · NyaNinja tar över…";
  return true;
 }catch(error){
  handoff.card._status.textContent="Kunde inte nå NyaNinja ("+String(error.message||error).slice(0,40)+"). Försök igen.";
  for(const button of handoff.card.querySelectorAll("button.button-primary"))button.disabled=false;
  return false;
 }
}
function renderBrowserHandoff(assistant,payload){
 if(payload?.released){endHandoffWaiting("released");return;}
 const raw=typeof payload?.url==="string"?payload.url:"";
 let liveUrl;
 try{liveUrl=new URL(raw);if(liveUrl.origin!=="https://live.browser.run")return;}catch{return;}
 const waiting=payload.waiting===true&&typeof (payload.missionId||activeMissionId)==="string";
 let panel=assistant._handoffCard;
 if(!panel||!panel.isConnected){
  panel=document.createElement("section");panel.className="browser-handoff";panel.setAttribute("aria-live","polite");
  const title=document.createElement("strong"),message=document.createElement("p"),meta=document.createElement("div"),actions=document.createElement("div"),status=document.createElement("p");
  meta.className="handoff-meta";actions.className="handoff-actions";status.className="handoff-status";
  panel.append(title,message,meta,actions,status);assistant.append(panel);
  panel._title=title;panel._message=message;panel._meta=meta;panel._actions=actions;panel._status=status;assistant._handoffCard=panel;
 }
 panel.dataset.state=waiting?"waiting":"handed_over";
 panel._title.textContent=waiting?"NyaNinja väntar på dig":"NyaNinja behöver dig i webbläsaren";
 panel._message.textContent=payload.reason||"Webbplatsen kräver att du loggar in eller bekräftar något.";
 panel._meta.textContent=[payload.title,payload.pageUrl].filter(Boolean).join(" · ");
 const take=document.createElement("button");take.type="button";take.className="secondary";take.textContent="Ta över webbläsaren ↗";
 take.addEventListener("click",()=>window.open(liveUrl.href,"_blank","noopener,noreferrer"));
 const done=document.createElement("button");done.type="button";done.className="button-primary";
 if(waiting){
  done.textContent="Klar – fortsätt";done.addEventListener("click",()=>releaseHandoff("Klar"));
  panel._status.textContent="Logga in eller fyll i det känsliga direkt i webbläsaren – NyaNinja ser aldrig ditt lösenord. Agenten är pausad och fortsätter i samma session när du svarar.";
  pendingHandoff={missionId:payload.missionId||activeMissionId,assistant,card:panel};setHandoffWaiting(true);
  toast("NyaNinja väntar på dig i webbläsaren");
 }else{
  done.textContent="Lämna tillbaka till Ninja";
  done.addEventListener("click",()=>{const input=$("#commandInput");input.value="Jag är klar med inloggningen. Fortsätt automatiskt där du pausade i samma webbläsarsession.";$("#commandForm").requestSubmit();});
  panel._status.textContent="";
 }
 panel._actions.replaceChildren(take,done);
 $("#chatLog").scrollTop=$("#chatLog").scrollHeight;
}
function setAttachment(dataUrl,name){
 pendingScreenshot=dataUrl;$("#attachmentPreview").src=dataUrl;$("#attachmentName").textContent=name.slice(0,44).toUpperCase();$("#chatAttachment").classList.add("active");
}
function clearAttachment(){pendingScreenshot=null;$("#chatAttachment").classList.remove("active");}
async function compressScreenshot(file){
 if(!file||!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error("Använd PNG, JPEG eller WebP.");
 const bitmap=await createImageBitmap(file);const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
 const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
 const context=canvas.getContext("2d");context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.76));
 if(!blob)throw new Error("Skärmbilden kunde inte bearbetas.");
 if(blob.size>800_000)throw new Error("Skärmbilden är för stor. Beskär den och försök igen.");
 return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error("Skärmbilden kunde inte läsas."));reader.readAsDataURL(blob);});
}
$("#removeAttachment").addEventListener("click",clearAttachment);
$("#commandForm").addEventListener("paste",async e=>{
 const item=[...(e.clipboardData?.items||[])].find(x=>x.type.startsWith("image/"));
 if(!item)return;
 e.preventDefault();const file=item.getAsFile();if(!file)return;
 try{setAttachment(await compressScreenshot(file),"Clipboard screenshot");toast("Skärmbilden klistrades in i chatten");}
 catch(error){toast(error.message||"Screenshot could not be attached");}
});
$("#commandForm").addEventListener("dragover",e=>{e.preventDefault();$("#commandForm").style.borderColor="#d58b68"});
$("#commandForm").addEventListener("dragleave",()=>$("#commandForm").style.borderColor="");
$("#commandForm").addEventListener("drop",async e=>{
 e.preventDefault();$("#commandForm").style.borderColor="";const file=[...(e.dataTransfer?.files||[])].find(x=>x.type.startsWith("image/"));if(!file)return;
 try{setAttachment(await compressScreenshot(file),file.name);toast("Skärmbilden är bifogad till nästa meddelande");}
 catch(error){toast(error.message||"Screenshot could not be attached");}
});

function chatHttpFailureCopy(code){
 const messages={
  CHAT_RATE_LIMITED:"Du har skickat många meddelanden på kort tid. Vänta en liten stund och försök igen.",
  CHAT_BUSY:"NyaNinja arbetar redan med andra förfrågningar. Försök igen om en liten stund.",
  XAI_RATE_LIMITED:"Modellen är tillfälligt överbelastad. Försök igen om en liten stund.",
  PROJECT_ACCESS_DENIED:"Projektets ägarverifiering kunde inte godkänna åtkomsten.",
  PROJECT_ACCESS_STORE_UNAVAILABLE:"Projektets ägarverifiering är tillfälligt otillgänglig.",
  XAI_API_KEY_NOT_CONFIGURED:"AI-anslutningen är inte konfigurerad just nu."
 };
 return messages[code]||"Jag kunde inte starta förfrågan just nu. Inget obekräftat projektarbete har markerats som klart.";
}
async function streamChat({message,history,image,webSearch,clientMessageId,signal,onDelta,onStatus,onHeartbeat,onActivity,onPlan,onApprovalRequired,onReset,onDone,onHandoff,onScreenshot,onTerminalOutput}){
 const response=await fetch("/api/chat",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},body:JSON.stringify({message,history,images:image?[image]:[],webSearch,stream:true,projectId,missionId:activeMissionId,clientMessageId:clientMessageId||crypto.randomUUID()}),signal});
 if(!response.ok){let detail={};try{detail=await response.json()}catch{}const code=detail.error||"CHAT_REQUEST_FAILED";throw new Error(detail.message||chatHttpFailureCopy(code));}
 if(!response.body)throw new Error("STREAM_UNAVAILABLE");
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="",finished=false,lastSequence=0;
 const handle=frame=>{
  if(finished)return;
  let event="message",data="";
  for(const line of frame.split(/\r?\n/)){if(line.startsWith("event:"))event=line.slice(6).trim();else if(line.startsWith("data:"))data+=line.slice(5).trim();}
  if(!data)return;let payload;try{payload=JSON.parse(data)}catch{return}
  if(Number.isSafeInteger(payload.seq)){
   if(payload.seq!==lastSequence+1)throw new Error("XAI_STREAM_SEQUENCE_GAP");
   lastSequence=payload.seq;
  }
  if(event==="delta")onDelta(payload.text||"");
  else if(event==="status")onStatus(payload.label||payload.phase||"Working",payload);
  else if(event==="heartbeat")onHeartbeat?.(payload);
  else if(event==="activity")onActivity?.(payload);
  else if(event==="plan")onPlan?.(payload);
  else if(event==="approval_required")onApprovalRequired?.(payload);
  else if(event==="session"){
   if(typeof payload.missionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(payload.missionId)){
    activeMissionId=payload.missionId;try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}catch{}
   }
  }
  else if(event==="reset")onReset?.(payload);
  else if(event==="handoff")onHandoff?.(payload);
  else if(event==="handoff_released")onHandoff?.({...payload,released:true});
  else if(event==="screenshot")onScreenshot?.(payload);
  else if(event==="terminal_output")onTerminalOutput?.(payload);
  else if(event==="done"){
   if(typeof payload.missionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(payload.missionId)){
    activeMissionId=payload.missionId;try{localStorage.setItem(missionStorageKey,activeMissionId);}catch{}
   }
   finished=true;onDone(payload);
  }
  else if(event==="error"){const failure=new Error(payload.message||payload.error||"XAI_STREAM_FAILED");failure.code=payload.error||"XAI_STREAM_FAILED";failure.diagnostic=String(payload.diagnostic?.message||"").slice(0,180);throw failure;}
 };
 while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const frames=buffer.split(/\r?\n\r?\n/);buffer=frames.pop()||"";for(const frame of frames)handle(frame);
  // The answer is final once done arrives: release the connection now instead of waiting for the server to close it.
  if(finished){reader.cancel().catch(()=>{});return;}}
 buffer+=decoder.decode();if(buffer.trim())handle(buffer);
 if(!finished)throw new Error("XAI_STREAM_INCOMPLETE");
}

const defaultCommandPlaceholder=$("#commandInput")?.placeholder||"Beskriv vad du vill skapa…";
const APPROVAL_WAITING_PLACEHOLDER="Godkänn eller avvisa åtgärden ovan – eller skriv något nytt";
const APPROVAL_ROLE_NAMES={button:"knappen",link:"länken",textbox:"fältet",searchbox:"sökfältet",checkbox:"kryssrutan",radio:"alternativet",combobox:"listan",menuitem:"menyvalet",tab:"fliken",option:"alternativet",switch:"reglaget"};
function approvalPlace(raw){
 try{const url=new URL(String(raw||""));return url.hostname.replace(/^www\./,"")+(url.pathname&&url.pathname!=="/"?url.pathname:"");}catch{return "";}
}
/** A plain-Swedish sentence for the exact action the permit binds to. The JSON stays under "Tekniska detaljer". */
function describeApprovalAction(action,fallback){
 if(action?.kind==="browser.act"){
  const target=action.target||{},type=action.action?.type;
  const what=(APPROVAL_ROLE_NAMES[target.role]||"elementet")+(target.name?" ”"+String(target.name).slice(0,80)+"”":"");
  const verb=type==="press"?"Trycka "+String(action.action?.key||"tangent")+" på":type==="type"?"Skriva i":type==="select"?"Välja i":"Klicka på";
  const place=approvalPlace(action.page);
  const lines=[verb+" "+what+(place?" på "+place:"")+"."];
  if(target.formMethod==="post"){
   const destination=approvalPlace(target.formAction);
   lines.push("Det skickar formuläret"+(destination&&destination!==place?" till "+destination:"")+". Ingenting skickas innan du godkänner.");
  }
  return lines;
 }
 if(action?.kind==="repair.candidate.apply"){
  const files=Array.isArray(action.patch)?new Set(action.patch.map(item=>item?.path).filter(Boolean)).size:0;
  return ["Ändra projektets filer med reparationsförslaget"+(files?" ("+files+(files===1?" fil":" filer")+")":"")+".","Ändringen gäller exakt den här versionen av projektet."];
 }
 return [typeof fallback==="string"&&fallback?fallback:"Utföra en skyddad åtgärd som kräver ditt godkännande."];
}
function supersedeOwnerApprovals(reason="superseded",{deny=false}={}){
 for(const card of document.querySelectorAll('.approval-card[data-state="pending"],.approval-card[data-state="loading"]'))card._supersede?.(reason,{deny});
}
function renderOwnerApproval(assistant,payload){
 if(!assistant||!payload||typeof payload.permitId!=="string"||typeof payload.actionDigest!=="string")return;
 assistant._ownerApprovalIds??=new Set();if(assistant._ownerApprovalIds.has(payload.permitId))return;assistant._ownerApprovalIds.add(payload.permitId);
 const card=document.createElement("section");card.className="approval-card";card.dataset.state="loading";card.setAttribute("aria-label","Godkännande");
 const heading=document.createElement("strong");heading.textContent="Behöver ditt godkännande";
 const summary=document.createElement("div");summary.className="approval-summary";
 const fallbackSummary=typeof payload.summary==="string"&&payload.summary?payload.summary:"";
 const setSummary=lines=>{summary.replaceChildren(...lines.map(line=>{const p=document.createElement("p");p.textContent=line;return p;}));};
 setSummary([fallbackSummary||"Hämtar vad åtgärden gör…"]);
 const details=document.createElement("details");details.className="approval-technical";
 const detailsSummary=document.createElement("summary");detailsSummary.textContent="Tekniska detaljer";
 const digest=document.createElement("code");digest.textContent="Fingeravtryck · "+payload.actionDigest.slice(0,16)+"…";
 const detail=document.createElement("pre");detail.className="approval-detail";detail.textContent="Hämtar…";
 details.append(detailsSummary,detail,digest);
 const status=document.createElement("p");status.className="approval-status";status.setAttribute("role","status");status.textContent="Kontrollerar godkännandet…";
 const actions=document.createElement("div");actions.className="approval-actions";
 const button=document.createElement("button");button.type="button";button.className="button-primary";button.textContent="Godkänn";button.disabled=true;
 const denyButton=document.createElement("button");denyButton.type="button";denyButton.className="button-secondary";denyButton.textContent="Avvisa";denyButton.disabled=true;
 actions.append(button,denyButton);
 card.append(heading,summary,status,actions,details);assistant.append(card);
 assistant._pendingApprovalButtons??=[];assistant._pendingApprovalButtons.push(button);
 const permitUrl="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/permits/"+encodeURIComponent(payload.permitId);
 const redact=value=>{
  if(Array.isArray(value))return value.map(redact);
  if(value&&typeof value==="object"){const out={};for(const [key,item] of Object.entries(value)){out[key]=/(secret|token|password|credential|authorization|api.?key)/i.test(key)?"[REDACTED]":redact(item);}return out;}
  if(typeof value==="string"&&value.length>240)return value.slice(0,240)+"…";
  return value;
 };
 const settle=(state,text)=>{
  card.dataset.state=state;status.textContent=text;
  // The turn's own chips follow the decision, so nothing keeps saying "waiting" once it is settled.
  if(["denied","superseded","expired"].includes(state)&&assistant._status&&assistant._status.textContent==="VÄNTAR PÅ GODKÄNNANDE"){
   assistant._status.textContent=state==="denied"?"AVVISAT · INGET UTFÖRT":"INTE UTFÖRT";assistant._status.dataset.tone="warning";
   if(assistant._activityFeed?.dataset.state==="waiting"){assistant._activityFeed.dataset.state="warning";if(assistant._activitySummary)assistant._activitySummary.textContent=state==="denied"?"AVVISAT · VISA DETALJER":"INTE UTFÖRT · VISA DETALJER";}
  }
  if(["denied","superseded","expired"].includes(state))summary.querySelectorAll("p:not(:first-child)").forEach(line=>line.remove());
  button.disabled=state!=="approved";denyButton.disabled=true;denyButton.hidden=state!=="pending";
  if(!["pending","approved"].includes(state))actions.hidden=true;
  heading.textContent=state==="denied"?"Avvisat":state==="superseded"?"Inte längre aktuellt":state==="expired"?"Godkännandet har gått ut":state==="approved"?"Godkänt":state==="done"?"Godkänt och utfört":"Behöver ditt godkännande";
 };
 let approved=false;
 let approvedContinuePrompt='Fortsätt samma uppdrag nu när den exakta åtgärden har godkänts.';
 card._supersede=(reason,{deny=false}={})=>{
  if(!["pending","loading"].includes(card.dataset.state))return;
  settle("superseded",reason==="new_message"?"Du skickade ett nytt meddelande, så den här åtgärden utförs inte.":"Den här åtgärden hör till en tidigare del av samtalet och utförs inte.");
  if(deny)fetch(permitUrl+"/deny",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({actionDigest:payload.actionDigest})}).catch(()=>{});
 };
 void (async()=>{
  try{
   const response=await fetch(permitUrl,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
   const data=await response.json();if(!response.ok||data?.ok!==true||data.permit?.actionDigest!==payload.actionDigest)throw new Error("Godkännandet kunde inte kontrolleras. Ingenting utförs.");
   if(card.dataset.state==="superseded")return;
   detail.textContent=JSON.stringify(redact(data.permit.action),null,2);
   setSummary(describeApprovalAction(data.permit.action,fallbackSummary));
   const repairAction=data.permit.action?.kind==="repair.candidate.apply";
   if(data.permit.status==="approved"||(data.permit.status==="consumed"&&data.application?.status==="applied")){
    approved=true;
    button.textContent=repairAction&&data.permit.status==="consumed"?"Fortsätt med bygge och verifiering":"Fortsätt uppdraget";
    if(repairAction&&data.permit.status==="consumed"&&data.application?.status==="applied"){
     approvedContinuePrompt="Bygg om den applicerade reparationskandidaten. Kör Browser Run och, om projektet är ett spel, gameplay-verifiering mot exakt det nya artifact-digestet. Rapportera endast verifierade resultat och markera saknad evidens som not_run.";
    }
    settle("approved",repairAction&&data.permit.status==="consumed"
     ?"Reparationskandidaten är applicerad. Nytt bygge och Browser Run återstår."
     :"Du har godkänt åtgärden. Fortsätt uppdraget när du vill.");
   }
   else if(data.permit.status==="consumed"&&!repairAction)settle("done","Åtgärden är godkänd och utförd.");
   else if(data.permit.status==="consumed"){
    approved=true;settle("approved","Godkännandet är förbrukat men appliceringskvittot saknas. Försök återuppta samma exakta applicering.");
    button.textContent="Återuppta godkänd applicering";
   }
   else if(data.permit.status==="pending"){
    if(card.dataset.supersededOnLoad==="true"){card.dataset.state="pending";card._supersede("history");return;}
    settle("pending","Godkännandet gäller bara exakt den här åtgärden, en gång.");button.disabled=false;denyButton.disabled=false;
   }
   else if(data.permit.status==="denied")settle("denied","Du avvisade åtgärden. Ingenting utfördes.");
   else if(data.permit.status==="expired")settle("expired","Åtgärden utfördes inte. Be NyaNinja försöka igen om du fortfarande vill.");
   else settle("superseded","Det här godkännandet kan inte längre användas.");
  }catch(error){settle("error",String(error.message||"Godkännandet kunde inte läsas. Ingenting utförs."));}
 })();
 denyButton.addEventListener("click",async()=>{
  if(denyButton.disabled)return;
  button.disabled=true;denyButton.disabled=true;status.textContent="Avvisar…";
  try{
   const response=await fetch(permitUrl+"/deny",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({actionDigest:payload.actionDigest})});
   const data=await response.json();if(!response.ok||data?.ok!==true||data.permit?.status!=="denied")throw new Error(data?.error||"OWNER_DENY_FAILED");
   settle("denied","Du avvisade åtgärden. Ingenting utfördes.");setOperatorState("AVVISAT · INGET UTFÖRT","warning");
   $("#commandInput").placeholder=defaultCommandPlaceholder;
  }catch{status.textContent="Avvisningen kunde inte sparas. Åtgärden är fortfarande inte godkänd och utförs inte.";button.disabled=false;denyButton.disabled=false;}
 });
 button.addEventListener("click",async()=>{
  if(button.disabled)return;
  if(approved){
   if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen har avslutats.");return;}
   card.dataset.state="continued";
   $("#commandInput").value=approvedContinuePrompt;
   $("#commandForm").requestSubmit();return;
  }
  button.disabled=true;denyButton.disabled=true;status.textContent="Sparar ditt godkännande…";
  try{
   const response=await fetch(permitUrl+"/approve",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({actionDigest:payload.actionDigest})});
   const data=await response.json();if(!response.ok||data?.ok!==true||!["approved","consumed"].includes(data.permit?.status))throw new Error(data?.error||"OWNER_APPROVAL_FAILED");
   approved=true;
   if(data.application?.status==="applied"){
    approvedContinuePrompt="Bygg om den applicerade reparationskandidaten. Kör Browser Run och, om projektet är ett spel, gameplay-verifiering mot exakt det nya artifact-digestet. Rapportera endast verifierade resultat och markera saknad evidens som not_run.";
    settle("approved","Reparationskandidaten applicerades atomiskt. Nytt bygge och Browser Run återstår innan reparationen kan verifieras.");
    button.textContent="Fortsätt med bygge och verifiering";
   }else{
    settle("approved","Godkänt. NyaNinja fortsätter nu.");
    button.textContent="Fortsätt uppdraget";
    // Approving is the decision; continuing is not a second chore for the owner.
    if(!$("#commandForm").classList.contains("busy")){card.dataset.state="continued";$("#commandInput").value=approvedContinuePrompt;$("#commandForm").requestSubmit();}
   }
  }catch(error){status.textContent="Godkännandet kunde inte sparas. Försök igen.";button.disabled=false;denyButton.disabled=false;}
 });
 return card;
}

function renderSourceCheck(assistant,check){
 if(!check||typeof check!=="object"||!["verified","corrected","unbacked_removed"].includes(check.status))return;
 const n=value=>Number.isSafeInteger(value)&&value>=0?value:0;
 const parts=["Källgranskat"];
 if(n(check.facts))parts.push(n(check.onPages)+" av "+n(check.facts)+" uppgifter styrkta på "+n(check.pagesRead)+" lästa sidor");
 else parts.push(n(check.pagesRead)+" lästa sidor");
 if(n(check.quotesVerified))parts.push(n(check.quotesVerified)+" citat ordagranna");
 if(n(check.onSearchOnly))parts.push(n(check.onSearchOnly)+" endast i sökresultat");
 if(n(check.removed)||n(check.unreadLinksRemoved)||check.status!=="verified")parts.push((n(check.removed)+n(check.unreadLinksRemoved))+" ostyrkta borttagna");
 const chip=document.createElement("span");chip.className="chat-receipt";
 chip.dataset.tone=check.status==="verified"&&!n(check.onSearchOnly)?"success":"warning";
 chip.title="Varje siffra, datum, citat och länk i svaret jämfördes med texten på sidorna som faktiskt lästes i det här uppdraget.";
 chip.textContent=parts.join(" · ");assistant.append(chip);
}
function renderSourcesRead(assistant,body,meta){
 const read=Array.isArray(meta.sourcesRead)?meta.sourcesRead.filter(item=>{try{return ["http:","https:"].includes(new URL(item.url).protocol);}catch{return false;}}).slice(0,40):[];
 if(read.length){
  const panel=document.createElement("details");panel.className="sources-read";
  const summary=document.createElement("summary");summary.textContent="Lästa källor ("+read.length+")";
  const list=document.createElement("ol");
  for(const item of read){
   const li=document.createElement("li"),a=document.createElement("a");
   a.href=item.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=String(item.title||new URL(item.url).hostname).slice(0,180);
   const host=document.createElement("span");host.textContent=new URL(item.url).hostname.replace(/^www\./,"")+(item.via==="browser_read"?" · webbläsare":"");
   li.append(a,host);list.append(li);
  }
  panel.append(summary,list);assistant.append(panel);
 }
 const answer=chatBodyText(body);
 if(answer.length>2500){
  const button=document.createElement("button");button.type="button";button.className="report-download";button.textContent="Ladda ner rapport (.md)";
  button.addEventListener("click",()=>{
   const lines=["# NyaNinja-rapport","",answer,""];
   if(read.length){lines.push("## Lästa källor","");read.forEach((item,index)=>lines.push((index+1)+". ["+String(item.title||item.url).replace(/[\[\]]/g,"")+"]("+item.url+")"));}
   const url=URL.createObjectURL(new Blob([lines.join("\n")+"\n"],{type:"text/markdown;charset=utf-8"}));
   const link=document.createElement("a");link.href=url;link.download="nyaninja-rapport-"+new Date().toISOString().slice(0,10)+".md";
   document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  assistant.append(button);
 }
}
function finishChatResponse(assistant,body,meta,{recovered=false}={}){
 if(pendingHandoff?.assistant===assistant)endHandoffWaiting("ended");
 renderChatMarkdown(body,typeof meta.answer==="string"?normalizeChatSpacing(meta.answer):chatBodyText(body));
 for(const approval of Array.isArray(meta.ownerApprovals)?meta.ownerApprovals:[])renderOwnerApproval(assistant,approval);
 // One honest state: the moment the answer is final, nothing keeps claiming the run is still working.
 $("#cancelRun").hidden=true;
 $("#commandInput").placeholder=meta.status==="awaiting_approval"?APPROVAL_WAITING_PLACEHOLDER:defaultCommandPlaceholder;
 const outcome=meta.projectOutcome||null;
 const outcomeFailed=outcome?.status==="failed";
 const outcomePreviewFailed=outcome?.reason==="PROJECT_PREVIEW_DELIVERY_FAILED";
 const outcomeIncomplete=["incomplete","not_run"].includes(outcome?.status);
 const terminalTone=outcomeFailed||meta.status==="failed"||meta.status==="blocked"||meta.status==="cancelled"?"error"
  :outcomeIncomplete||meta.status==="completed_with_caveat"||meta.status==="awaiting_approval"?"warning"
  :meta.status==="completed"?"success":"error";
 const operatorLabel=outcomeFailed?"BYGGET MISSLYCKADES":outcomePreviewFailed?"BYGGET KLART · FÖRHANDSVISNING FELAR":outcomeIncomplete?"INTE VERIFIERAT"
  :meta.status==="cancelled"?"AVBRUTET":meta.status==="awaiting_approval"?"VÄNTAR PÅ GODKÄNNANDE"
  :meta.status==="completed_with_caveat"?"KLART MED FÖRBEHÅLL":meta.status==="completed"?"KLAR":"MISSLYCKADES";
 setOperatorState(operatorLabel,terminalTone);
 assistant._status.dataset.tone=terminalTone;
 assistant._status.textContent=outcomeFailed?"MISSLYCKADES · BYGGET ELLER ASSET-LEVERANSEN FELADE"
  :outcomePreviewFailed?"BYGGET GODKÄNT · FÖRHANDSVISNINGEN KUNDE INTE LADDAS"
  :outcomeIncomplete?"INTE VERIFIERAT · FÖRHANDSVISNINGEN ÄR INGET TESTBEVIS"
  :recovered&&meta.status==="completed"?"KLART · HÄMTAT EFTER AVBROTT"
  :recovered&&meta.status==="completed_with_caveat"?"KLART MED FÖRBEHÅLL · HÄMTAT EFTER AVBROTT"
  :meta.status==="completed"?"KLART":meta.status==="completed_with_caveat"?"KLART MED FÖRBEHÅLL"
  :meta.status==="awaiting_approval"?"VÄNTAR PÅ GODKÄNNANDE":meta.status==="cancelled"?"AVBRUTET"
  :meta.status==="blocked"?"STOPPAT · POLICY":"MISSLYCKADES";
 completeRunProgress(meta);
 assistant.querySelector(".speaker").textContent="NYANINJA";
 if(Array.isArray(meta.sources)&&meta.sources.length){
  const links=document.createElement("div");links.className="chat-sources";
  for(const source of meta.sources){let url;try{url=new URL(source.url);}catch{continue;}if(!["http:","https:"].includes(url.protocol))continue;const a=document.createElement("a");a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=source.title||url.hostname;links.append(a);}
  assistant.append(links);
 }
 renderSourcesRead(assistant,body,meta);
 renderSourceCheck(assistant,meta.sourceCheck);
 if(Number.isSafeInteger(meta.workspaceRevision)&&typeof outcome?.artifactPreviewUrl==="string")showProjectPreview(meta.workspaceRevision,outcome.artifactPreviewUrl);
 else if((outcome?.status==="passed"||outcomePreviewFailed)&&meta.hasPreview&&Number.isSafeInteger(meta.workspaceRevision))showProjectPreview(meta.workspaceRevision);
 else if(!outcome&&meta.hasPreview&&Number.isSafeInteger(meta.workspaceRevision))showProjectPreview(meta.workspaceRevision);
 if(meta.persistence){const persistence=document.createElement("span");persistence.className="chat-receipt";persistence.textContent=meta.persistence==="durable"?"PROJEKTFILER + JOURNAL · BESTÄNDIG LAGRING":"SESSIONMINNE · INTE BESTÄNDIGT";assistant.append(persistence);}
 if(assistant._activityFeed){
  assistant._activityFeed.dataset.state=meta.status==="awaiting_approval"?"waiting":terminalTone;
  updateAgentActivitySummary(assistant);
 }
 if(meta.activityPersistenceStatus==="partial"||meta.activityPersistenceStatus==="truncated"){
  const activityWarning=document.createElement("span");activityWarning.className="chat-receipt";
  activityWarning.textContent=meta.activityPersistenceStatus==="partial"?"UPPDRAGSJOURNAL · DELVIS SPARAD":"UPPDRAGSJOURNAL · TIDSLINJE FÖRKORTAD";
  assistant.append(activityWarning);
 }
 if(Array.isArray(meta.receipts)&&meta.receipts.length){const receipt=document.createElement("span");receipt.className="chat-receipt";receipt.textContent=meta.receipts.length+" åtgärdskvitton sparade i uppdragsjournalen";assistant.append(receipt);}
 const finalText=chatBodyText(body);if(finalText.trim()){chatHistory.push({role:"assistant",content:finalText});while(chatHistory.length>8)chatHistory.shift();}
}

let recoveringMissionRunId=null;
async function resumeInterruptedChat(pendingRun,assistant,attempt=0){
 if(!pendingRun||pendingRun.status!=="resume"||pendingRun.imageAttached){
  if(pendingRun?.imageAttached){assistant._status.textContent="BILDANALYS KAN INTE ÅTERSKAPAS AUTOMATISKT";assistant._status.dataset.tone="warning";assistant.querySelector(".message-body").textContent="Originalbilden sparas inte i chattjournalen. Bifoga bilden igen för att fortsätta analysen. Ingen körning har startats om.";}
  return;
 }
 if(recoveringMissionRunId===pendingRun.runId)return;
 const form=$("#commandForm"),input=$("#commandInput"),send=form.querySelector(".send"),cancelButton=$("#cancelRun");if(form.classList.contains("busy"))return;
 const body=assistant.querySelector(".message-body");recoveringMissionRunId=pendingRun.runId;
 activeChatController=new AbortController();const controller=activeChatController,signal=controller.signal;cancelButton.hidden=false;cancelButton.disabled=false;cancelButton.textContent="Avbryt";startRunProgress();
 form.classList.add("busy");send.disabled=true;input.disabled=true;setSendLabel(send,"Återansluter…");
 assistant._status.textContent=attempt?"ÅTERANSLUTER AUTOMATISKT · FÖRSÖK "+(attempt+1):"ÅTERUPPTAR AUTOMATISKT · SAMMA KÖRNING";
 assistant._status.dataset.tone="warning";setOperatorState("ÅTERSTÄLLER KÖRNING","warning");
 try{
  await streamChat({message:pendingRun.message,history:[],image:null,webSearch:$("#webSearchToggle").checked,signal,
   onDelta:text=>{appendChatDelta(body,text);$("#chatLog").scrollTop=$("#chatLog").scrollHeight;},
   onStatus:(label,state={})=>{assistant._status.textContent=label.toUpperCase();assistant._status.dataset.tone=state.tone||"working";setOperatorState(label,state.tone||"working");updateRunProgress(state,label);},
   onHeartbeat:()=>noteRunHeartbeat(),
   onActivity:payload=>renderAgentActivity(assistant,payload),onPlan:payload=>renderMissionPlan(assistant,payload),
   onApprovalRequired:payload=>renderOwnerApproval(assistant,payload),
   onReset:()=>{body.textContent="";assistant._status.textContent="ÅTERSTÄLLER · SYNKAR KVITTERADE ÅTGÄRDER";assistant._status.dataset.tone="warning";setOperatorState("SYNKRONISERAR","warning");},
   onHandoff:payload=>renderBrowserHandoff(assistant,payload),onScreenshot:payload=>renderAgentScreenshot(assistant,payload),
   onTerminalOutput:payload=>renderTerminalOutput(assistant,payload),onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})
  });
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   assistant._status.dataset.tone="warning";assistant._status.textContent="AVBRUTET";
   body.textContent="Återupptagningen avbröts. Tidigare sparade ändringar finns kvar, men resultatet är inte verifierat.";
   setOperatorState("AVBRUTET","warning");completeRunProgress({status:"cancelled",projectOutcome:{status:"incomplete"}});return;
  }
  try{
   const historyUrl="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/chat";
   const response=await fetch(historyUrl,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw new Error("CHAT_HISTORY_UNAVAILABLE");
   const state=await response.json();if(state?.ok!==true||!Array.isArray(state.messages))throw new Error("CHAT_HISTORY_INVALID");
   let index=-1;for(let i=state.messages.length-1;i>=0;i--)if(state.messages[i]?.role==="user"){index=i;break;}
   const latest=index>=0?state.messages[index]:null;
   if(!latest||latest.content!==pendingRun.message){assistant._status.textContent="ÅTERHÄMTNING STOPPAD · MEDDELANDET MATCHAR INTE";assistant._status.dataset.tone="error";body.textContent="Projektjournalen innehåller inte samma senaste användarmeddelande. Ingen ny verktygsåtgärd startades.";}
   else{
    const answer=state.messages.slice(index+1).find(item=>item?.role==="assistant"&&typeof item.content==="string");
    if(answer)finishChatResponse(assistant,body,{status:answer.status||"completed_with_caveat",answer:answer.content},{recovered:true});
    else if(state.pendingRun?.status==="blocked"){assistant._status.textContent="ÅTERHÄMTNING BLOCKERAD · AVSTÄMNING KRÄVS";assistant._status.dataset.tone="error";body.textContent="Projektjournalen visar flera möjliga avbrutna körningar. Ingen ny kodåtgärd startades.";}
    else if(state.pendingRun?.status==="resume"&&state.pendingRun.runId===pendingRun.runId&&attempt<2){
     assistant._status.textContent="ÅTERANSLUTER AUTOMATISKT · SAMMA RUN-ID";assistant._status.dataset.tone="warning";
     body.textContent="Samma körning är fortfarande olöst. NyaNinja återansluter automatiskt; redan kvitterade verktygsåtgärder skyddas av den beständiga idempotensjournalen.";
     setTimeout(()=>resumeInterruptedChat(pendingRun,assistant,attempt+1),attempt===0?1200:3500);
    }else{assistant._status.textContent="KÖRNINGEN ÄR FORTFARANDE OLÖST";assistant._status.dataset.tone="warning";body.textContent="Samma körning saknar ännu ett sparat slutsvar efter automatiska återanslutningsförsök. Inga parallella verktygsåtgärder startas. När sessionen öppnas igen kontrolleras journalen automatiskt.";}
   }
  }catch(reconcileError){assistant._status.textContent="ÅTERHÄMTNING PAUSAD · JOURNALEN OTILLGÄNGLIG";assistant._status.dataset.tone="error";body.textContent="Projektjournalen kunde inte läsas. Ingen parallell körning startas eftersom det inte går att utesluta att verktyg redan har körts. ("+String(reconcileError?.message||error?.message||"UNKNOWN_ERROR")+")";}
 }
 finally{endHandoffWaiting("ended");if(activeChatController===controller)activeChatController=null;cancelButton.hidden=true;cancelButton.disabled=false;cancelButton.textContent="Avbryt";form.classList.remove("busy");send.disabled=false;input.disabled=false;setSendLabel(send,"Skicka");if(recoveringMissionRunId===pendingRun.runId)recoveringMissionRunId=null;if(assistant._status.dataset.tone==="error")setOperatorState("MISSLYCKADES","error");}
}
let chatRestoreGeneration=0;
async function restoreChatSession({showError=false}={}){
 if(!activeMissionId)return false;
 const generation=++chatRestoreGeneration;
 const restoringMissionId=activeMissionId;
 try{
  const path="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(restoringMissionId)+"/chat";
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  if(response.status===404||response.status===401||response.status===403||!response.ok){if(showError)toast("Historiken kunde inte hämtas från projektjournalen.");return false;}
  const payload=await response.json();if(payload?.ok!==true||!Array.isArray(payload.messages)){if(showError)toast("Historiken innehöll inget giltigt chattunderlag.");return false;}
  if(generation!==chatRestoreGeneration||activeMissionId!==restoringMissionId)return false;
  // Hydration is a replacement, never an append: repeated restores cannot duplicate a transcript.
  const log=$("#chatLog");log.replaceChildren();log.classList.remove("active");chatHistory.length=0;
  log.dataset.missionId=restoringMissionId;
  const restoredMessageIds=new Set();
  let lastAssistant=null;
  for(const message of payload.messages){
   if(!["user","assistant"].includes(message.role)||typeof message.content!=="string")continue;
   const stableId=typeof message.id==="string"&&message.id.length<=200?message.id:null;
   if(stableId&&restoredMessageIds.has(stableId))continue;
   if(stableId)restoredMessageIds.add(stableId);
   const item=addChatMessage(message.role,message.content);
   if(stableId)item.dataset.messageId=stableId;
   if(message.role==="assistant"){
    renderChatMarkdown(item.querySelector(".message-body"),message.content);
    // Only the approval on the very last turn can still be decided; earlier ones are history.
    for(const card of log.querySelectorAll(".approval-card"))card.dataset.supersededOnLoad="true";
    lastAssistant=item;for(const approval of message.ownerApprovals||[])renderOwnerApproval(item,approval);
   }else for(const card of log.querySelectorAll(".approval-card"))card.dataset.supersededOnLoad="true";
   if(message.imageAttached===true){const attachment=document.createElement("span");attachment.className="chat-receipt";attachment.textContent="SCREENSHOT ATTACHED · ORIGINAL IMAGE IS NOT STORED IN CHAT HISTORY";item.append(attachment);}
   chatHistory.push({role:message.role,content:message.content});
  }
  while(chatHistory.length>8)chatHistory.shift();
  const pending=payload.pendingRun;
  const activityTarget=pending?.status==="resume"
   ?addChatMessage("assistant","",{streaming:true})
   :lastAssistant;
  if(activityTarget&&Array.isArray(payload.activity)&&payload.activity.length){
   ensureAgentActivityFeed(activityTarget);
   for(const activity of payload.activity)renderAgentActivity(activityTarget,activity);
   updateAgentActivitySummary(activityTarget,true);
  }
  if(pending?.status==="resume"){
   const assistant=activityTarget||addChatMessage("assistant","",{streaming:true});
   if(pending.imageAttached){assistant._status.textContent="BILDANALYS KAN INTE ÅTERSKAPAS AUTOMATISKT";assistant._status.dataset.tone="warning";assistant.querySelector(".message-body").textContent="Originalbilden sparas inte i chattjournalen. Bifoga samma bild igen för att fortsätta analysen. Ingen körning startas om utan bildunderlaget.";return true;}
   assistant._status.textContent="AVBRUTEN KÖRNING · ÅTERUPPTAR AUTOMATISKT";assistant._status.dataset.tone="warning";
   assistant.querySelector(".message-body").textContent="NyaNinja återansluter till samma uppdrag och körnings-ID. Redan kvitterade verktygsåtgärder återanvänds från den beständiga idempotensjournalen."; 
   queueMicrotask(()=>resumeInterruptedChat(pending,assistant));
  }
  return true;
 }catch(error){
  if(showError)toast("Den sparade sessionen kunde inte öppnas. Kontrollera projektåtkomsten och försök igen.");
  return false;
 }
}

let missionLibraryMissions=[];
let missionLibraryBackfillComplete=true;
let missionLibraryLoading=false;
let gameLibraryLoading=false;
let gameLibraryItems=[];
function renderGameLibrary(){
 const list=$("#gameLibraryList");list.replaceChildren();
 if(!gameLibraryItems.length){
  const empty=document.createElement("div");empty.className="mission-library-empty";empty.textContent="Inget startbart spel hittades ännu. När projektet innehåller en sparad index.html visas det här.";list.append(empty);return;
 }
 for(const game of gameLibraryItems){
  const button=document.createElement("button");button.type="button";button.className="mission-entry game-entry";
  const copy=document.createElement("span");copy.className="game-entry-copy";
  const title=document.createElement("strong");title.className="game-entry-title";title.textContent=game.title||"Namnlöst spel";
  const meta=document.createElement("span");meta.className="game-entry-meta";
  meta.textContent="REVISION "+game.revision+" · "+game.fileCount+" FILER · "+(game.updatedAt?new Date(game.updatedAt).toLocaleDateString("sv-SE"):"SPARAT PROJEKT");
  copy.append(title,meta);
  const launch=document.createElement("span");launch.className="game-entry-launch";launch.textContent="STARTA ↗";
  button.append(copy,launch);button.addEventListener("click",()=>startSavedGame(game));list.append(button);
 }
}
async function loadGameLibrary(){
 if(gameLibraryLoading)return;
 gameLibraryLoading=true;$("#gameLibraryStatus").textContent="LETAR EFTER STARTBARA SPEL…";
 try{
  const path="/v1/projects/"+encodeURIComponent(projectId)+"/games";
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  if(!response.ok)throw new Error("GAME_LIBRARY_REQUEST_FAILED");
  const payload=await response.json();
  if(payload?.ok!==true||!Array.isArray(payload.games))throw new Error("GAME_LIBRARY_RESPONSE_INVALID");
  gameLibraryItems=payload.games.filter(game=>game&&game.launchable===true&&Number.isSafeInteger(game.revision)&&game.revision>0&&game.entrypoint==="index.html");
  $("#gameLibraryStatus").textContent=gameLibraryItems.length
   ?gameLibraryItems.length+" STARTBART SPEL · AKTUELL PROJEKTVERSION"
   :"INGA STARTBARA SPEL I ARBETSYTAN";
  renderGameLibrary();
 }catch{
  gameLibraryItems=[];$("#gameLibraryStatus").textContent="SPELBIBLIOTEKET KUNDE INTE LÄSAS";
  $("#gameLibraryList").replaceChildren();
  const note=document.createElement("div");note.className="mission-library-empty";note.textContent="Projektägarskapet kunde inte verifieras eller spelbiblioteket är tillfälligt otillgängligt.";$("#gameLibraryList").append(note);
 }finally{gameLibraryLoading=false;}
}
function setGameLibraryOpen(open){
 const panel=$("#gameLibrary"),toggle=$("#gameLibraryToggle");
 panel.hidden=!open;toggle.setAttribute("aria-expanded",open?"true":"false");
 if(open){
  setMissionLibraryOpen(false);
  if(mobileChatQuery.matches)setMobileChatExpanded(true);
  loadGameLibrary();
 }
}
function startSavedGame(game){
 if(!game||game.launchable!==true||!Number.isSafeInteger(game.revision)||game.revision<1)return;
 setGameLibraryOpen(false);setStudioMenu(false);
 if(mobileChatQuery.matches)setMobileChatExpanded(false);
 
 $("#projectPreview").classList.add("active");
 showProjectPreview(game.revision);
 toast("Startar "+String(game.title||"spelet").slice(0,48)+" · sparad revision "+game.revision);
}
function missionStateLabel(state){
 const labels={accepted:"MOTTAGET",understanding:"FÖRSTÅR",planned:"PLANERAT",executing:"ARBETAR",verifying:"VERIFIERAR",waiting_for_input:"VÄNTAR PÅ SVAR",waiting_for_approval:"VÄNTAR PÅ GODKÄNNANDE",paused:"PAUSAT",needs_reconciliation:"BEHÖVER AVSTÄMNING",completed:"AVSLUTAT",cancelled:"AVBRUTET",failed:"MISSLYCKAT",cancelling:"AVBRYTER"};
 return labels[state]||"STATUS OKÄND";
}
function renderMissionLibrary(){
 const list=$("#missionLibraryList"),query=$("#missionLibrarySearch").value.trim().toLocaleLowerCase();
 list.replaceChildren();
 const filtered=missionLibraryMissions.filter(mission=>(String(mission.goal||"")+" "+String(mission.missionId||"")).toLocaleLowerCase().includes(query));
 if(!filtered.length){
  const empty=document.createElement("div");empty.className="mission-library-empty";empty.textContent=query?"Inga uppdrag matchar sökningen.":"Ingen sparad projekthistorik hittades ännu.";list.append(empty);return;
 }
 for(const mission of filtered){
  const button=document.createElement("button");button.type="button";button.className="mission-entry";button.dataset.missionId=mission.missionId;
  button.setAttribute("aria-current",mission.missionId===activeMissionId?"true":"false");
  const title=document.createElement("span");title.className="mission-entry-title";title.textContent=mission.goal||"Uppdrag utan titel";
  const meta=document.createElement("span");meta.className="mission-entry-meta";
  const state=document.createElement("span");state.className="mission-entry-state";state.textContent=missionStateLabel(mission.state);
  const counts=document.createElement("span");counts.textContent=String(mission.messageCount||0)+" MEDDELANDEN";
  const updated=document.createElement("span");let timestamp="DATUM OKÄNT";if(typeof mission.updatedAt==="string"){const date=new Date(mission.updatedAt);if(Number.isFinite(date.getTime()))timestamp=date.toLocaleString("sv-SE",{dateStyle:"medium",timeStyle:"short"});}updated.textContent=timestamp;
  meta.append(state,counts,updated);button.append(title,meta);
  button.addEventListener("click",()=>openSavedMission(mission.missionId));
  list.append(button);
 }
}
async function loadMissionLibrary(force=false){
 if(missionLibraryLoading)return;
 if(!force&&missionLibraryMissions.length){renderMissionLibrary();return;}
 missionLibraryLoading=true;$("#missionLibraryStatus").textContent="HÄMTAR SPARAD PROJEKTHISTORIK…";
 try{
  const path="/v1/projects/"+encodeURIComponent(projectId)+"/missions?limit=30";
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  if(!response.ok)throw new Error("MISSION_LIBRARY_REQUEST_FAILED");
  const payload=await response.json();
  if(payload?.ok!==true||!Array.isArray(payload.missions))throw new Error("MISSION_LIBRARY_RESPONSE_INVALID");
  missionLibraryMissions=payload.missions.filter(m=>m&&typeof m.missionId==="string"&&typeof m.projectId==="string"&&m.projectId===projectId);
  missionLibraryBackfillComplete=payload.backfillComplete===true;
  $("#missionLibraryStatus").textContent=missionLibraryBackfillComplete
   ?missionLibraryMissions.length+" SENASTE UPPDRAG · PROJEKTJOURNAL"
   :missionLibraryMissions.length+" UPPDRAG · ÄLDRE HISTORIK INDEXERAS FORTFARANDE";
  renderMissionLibrary();
 }catch{
  $("#missionLibraryStatus").textContent="HISTORIKEN KUNDE INTE LÄSAS";
  $("#missionLibraryList").replaceChildren();
  const note=document.createElement("div");note.className="mission-library-empty";note.textContent="Projektägarskapet kunde inte verifieras eller historiken är tillfälligt otillgänglig.";$("#missionLibraryList").append(note);
 }finally{missionLibraryLoading=false;}
}
function setMissionLibraryOpen(open){
 const panel=$("#missionLibrary"),toggle=$("#missionLibraryToggle");
 panel.hidden=!open;toggle.setAttribute("aria-expanded",open?"true":"false");
 if(open){
  setGameLibraryOpen(false);
  if(mobileChatQuery.matches)setMobileChatExpanded(true);
  loadMissionLibrary(true);$("#missionLibrarySearch").focus();
 }
}
async function openSavedMission(missionId){
 const form=$("#commandForm");if(form.classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 if(typeof missionId!=="string"||!missionLibraryMissions.some(item=>item.missionId===missionId))return;
 const previousMissionId=activeMissionId;
 activeMissionId=missionId;try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}catch{}
 chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");
 setMissionLibraryOpen(false);
 const restored=await restoreChatSession({showError:true});
 if(restored){renderMissionLibrary();toast("Sparad session öppnad · historiken är skrivskyddad tills du skickar ett nytt meddelande.");}
 else{
  activeMissionId=previousMissionId;try{if(activeMissionId){localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}else{localStorage.removeItem(missionStorageKey);localStorage.removeItem(missionConfirmationKey);}}catch{}
  chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");
  await restoreChatSession();
 }
}
function startNewMission(){
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);
 activeMissionId=crypto.randomUUID?crypto.randomUUID():[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
 try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.removeItem(missionConfirmationKey);}catch{}
 chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");$("#runProgress").hidden=true;clearInterval(runProgressTimer);runProgressTimer=null;runProgressStartedAt=null;
 setMissionLibraryOpen(false);renderMissionLibrary();toast("Ny session redo · projektminnet följer med automatiskt.");
}
$("#gameLibraryToggle").addEventListener("click",()=>setGameLibraryOpen($("#gameLibrary").hidden));
$("#gameLibraryClose").addEventListener("click",()=>{setGameLibraryOpen(false);$("#studioMenuToggle").focus();});
$("#missionLibraryToggle").addEventListener("click",()=>setMissionLibraryOpen($("#missionLibrary").hidden));
$("#missionLibraryClose").addEventListener("click",()=>{setMissionLibraryOpen(false);$("#studioMenuToggle").focus();});
$("#missionLibrarySearch").addEventListener("input",renderMissionLibrary);
$("#newMissionButton").addEventListener("click",startNewMission);
function isRecoverableStreamFailure(error){
 const reason=String(error?.message||error||""),failureCode=String(error?.code||"");
 return error instanceof TypeError||/STREAM_UNAVAILABLE|XAI_STREAM_INCOMPLETE|XAI_STREAM_FAILED|XAI_STREAM_SEQUENCE_GAP|Failed to fetch|NetworkError|network|WORKER_REQUEST_FAILED|UPSTREAM_TIMEOUT/i.test(reason)||["AGENT_RUN_FAILED","XAI_UPSTREAM_FAILED","XAI_RATE_LIMITED","MODEL_TIMEOUT"].includes(failureCode);
}
function waitUnlessAborted(ms,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(new DOMException("Aborted","AbortError"));};
  if(signal?.aborted)return abort();
  const timer=setTimeout(()=>{signal?.removeEventListener("abort",abort);resolve();},ms);
  signal?.addEventListener("abort",abort,{once:true});
 });
}
/** The saved answer of one turn: the first assistant message after that exact user message, before the next one. */
function findTurnAnswer(messages,message){
 let userIndex=-1;
 for(let i=messages.length-1;i>=0;i--)if(messages[i]?.role==="user"&&messages[i].content===message){userIndex=i;break;}
 if(userIndex<0)return {userIndex,answer:null};
 for(let i=userIndex+1;i<messages.length;i++){
  const item=messages[i];if(item?.role==="user")break;
  if(item?.role==="assistant"&&typeof item.content==="string")return {userIndex,answer:item};
 }
 return {userIndex,answer:null};
}
/**
 * A dropped connection is not a finished turn. The composer stays locked, the answer is fetched
 * from the project journal into this same bubble, and the run is only re-attached once the server
 * no longer holds it, so no tool step ever runs twice and nothing lands under a later message.
 */
async function recoverDroppedTurn({assistant,body,message,clientMessageId,image,signal}){
 const RECOVERY_WINDOW_MS=4*60_000,POLL_MS=3500,RESTREAM_GAP_MS=20_000,started=Date.now();
 let lastRestream=0,restreams=0,polls=0;
 const say=(label,text,tone="warning")=>{assistant._status.textContent=label;assistant._status.dataset.tone=tone;if(text!=null){body._markdown=undefined;body.textContent=text;}};
 const working="Anslutningen bröts, men uppdraget är sparat och NyaNinja arbetar vidare. Svaret visas här så fort det är klart.";
 say("ANSLUTNINGEN BRÖTS · HÄMTAR SVARET","");
 setOperatorState("ÅTERANSLUTER","warning");$("#runProgressTitle").textContent="Anslutningen bröts · hämtar svaret";
 const historyPath="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/chat";
 const restream=async()=>{
  lastRestream=Date.now();restreams++;body.textContent="";
  await streamChat({
   clientMessageId,message,history:chatHistory.slice(-4),image,webSearch:$("#webSearchToggle").checked,signal,
   onDelta:text=>{appendChatDelta(body,text);$("#chatLog").scrollTop=$("#chatLog").scrollHeight;},
   onStatus:(label,state={})=>{assistant._status.textContent=label.toUpperCase();assistant._status.dataset.tone=state.tone||"working";setOperatorState(label,state.tone||"working");updateRunProgress(state,label);},
   onHeartbeat:()=>noteRunHeartbeat(),
   onActivity:payload=>renderAgentActivity(assistant,payload),onPlan:payload=>renderMissionPlan(assistant,payload),
   onApprovalRequired:payload=>renderOwnerApproval(assistant,payload),
   onReset:()=>{body.textContent="";assistant._status.textContent="ÅTERANSLUTEN · SYNKAR";assistant._status.dataset.tone="warning";setOperatorState("ÅTERANSLUTER","warning");},
   onHandoff:payload=>renderBrowserHandoff(assistant,payload),
   onScreenshot:payload=>renderAgentScreenshot(assistant,payload),
   onTerminalOutput:payload=>renderTerminalOutput(assistant,payload),
   onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})
  });
 };
 const stillRunning=error=>/MISSION_RUN_ALREADY_ACTIVE|MISSION_RUN_LEASE/.test(String(error?.message||"")+" "+String(error?.diagnostic||""));
 try{
  while(Date.now()-started<RECOVERY_WINDOW_MS){
   await waitUnlessAborted(polls++===0?400:POLL_MS,signal);
   let state=null,missing=false;
   try{
    const response=await fetch(historyPath,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store",signal});
    if(response.status===404)missing=true;else if(response.ok)state=await response.json();
   }catch(fetchError){if(signal.aborted)throw fetchError;}
   const neverArrived=missing||(state?.ok===true&&Array.isArray(state.messages)&&findTurnAnswer(state.messages,message).userIndex<0);
   if(neverArrived){
    // The message was never journaled, so no agent step can have run: sending it once more is safe.
    if(restreams===0){try{await restream();return;}catch(error){if(signal.aborted)throw error;if(!isRecoverableStreamFailure(error)&&!stillRunning(error))throw error;}}
    say("ANSLUTNINGEN BRÖTS · FÖRSÖKER IGEN",working);continue;
   }
   if(state?.ok!==true||!Array.isArray(state.messages)){say("ANSLUTNINGEN BRÖTS · NÅR INTE PROJEKTJOURNALEN",working);continue;}
   const {answer}=findTurnAnswer(state.messages,message);
   if(answer){
    finishChatResponse(assistant,body,{status:answer.status||"completed_with_caveat",answer:answer.content,ownerApprovals:answer.ownerApprovals},{recovered:true});
    return;
   }
   if(state.pendingRun?.status==="blocked"){
    say("ÅTERHÄMTNING STOPPAD · AVSTÄMNING KRÄVS","NyaNinja hittade mer än en möjlig avbruten körning. Ingen ny åtgärd startades, så ingenting kan ha körts två gånger.","error");
    setOperatorState("MISSLYCKADES","error");completeRunProgress({status:"failed"});return;
   }
   say("ANSLUTNINGEN BRÖTS · NYANINJA ARBETAR VIDARE",working);
   if(state.pendingRun?.status==="resume"&&state.pendingRun.message===message&&Date.now()-lastRestream>=RESTREAM_GAP_MS&&restreams<4){
    try{await restream();return;}
    catch(error){
     if(signal.aborted)throw error;
     if(!isRecoverableStreamFailure(error)&&!stillRunning(error))throw error;
     say("ANSLUTNINGEN BRÖTS · NYANINJA ARBETAR VIDARE",working);
    }
   }
  }
  say("SVARET ÄR INTE KLART ÄNNU","Anslutningen bröts och svaret har inte sparats ännu. Det visas automatiskt här när du öppnar sessionen igen. Ingen åtgärd har startats två gånger.");
  setOperatorState("VÄNTAR PÅ SVAR","warning");completeRunProgress({status:"interrupted"});
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   say("AVBRUTET","Du avbröt väntan på svaret. Redan sparade ändringar finns kvar, men resultatet är inte verifierat.");
   setOperatorState("AVBRUTET","warning");completeRunProgress({status:"cancelled",projectOutcome:{status:"incomplete"}});return;
  }
  say("ÅTERHÄMTNINGEN MISSLYCKADES","Anslutningen bröts och svaret kunde inte hämtas. Sparade projektfiler finns kvar, men körningen markeras inte som klar. ("+String(error?.message||error).slice(0,160)+")","error");
  setOperatorState("MISSLYCKADES","error");completeRunProgress({status:"failed"});
 }
}
$("#commandForm").addEventListener("submit",async e=>{
 e.preventDefault();if(window.matchMedia("(max-width: 700px)").matches)setMobileChatExpanded(true);const form=e.currentTarget,input=$("#commandInput"),send=form.querySelector(".send"),cancelButton=$("#cancelRun"),message=input.value.trim();
 if(pendingHandoff){if(await releaseHandoff(message||"Klar"))input.value="";return;}
 if((!message&&!pendingScreenshot)||form.classList.contains("busy"))return;
 const image=pendingScreenshot;clearAttachment();input.value="";
 // A new message replaces any open approval: the old card is closed and its permit declined, never left clickable.
 supersedeOwnerApprovals("new_message",{deny:true});input.placeholder=defaultCommandPlaceholder;
 const userItem=addChatMessage("user",message||"Please inspect this screenshot.",{image});
 chatHistory.push({role:"user",content:image?[{type:"input_text",text:message||"Please inspect this screenshot."},{type:"input_image",image_url:image}]:(message||"Please inspect this screenshot.")});while(chatHistory.length>8)chatHistory.shift();
 form.classList.add("busy");send.disabled=true;input.disabled=true;setSendLabel(send,"Arbetar…");activeChatController=new AbortController();const controller=activeChatController,signal=controller.signal;cancelButton.hidden=false;cancelButton.disabled=false;cancelButton.textContent="Avbryt";startRunProgress();setOperatorState("Analyserar uppdraget","working");
 const clientMessageId=crypto.randomUUID();
 const assistant=addChatMessage("assistant","",{streaming:true}),body=assistant.querySelector(".message-body");
 try{
  await streamChat({
   clientMessageId,signal,
   message:message||"Analysera den bifogade skärmbilden och förklara vad du ser.",
   history:chatHistory.slice(-3,-1),image,webSearch:$("#webSearchToggle").checked,
   onDelta:text=>{appendChatDelta(body,text);$("#chatLog").scrollTop=$("#chatLog").scrollHeight;},
   onStatus:(label,state={})=>{assistant._status.textContent=label.toUpperCase();assistant._status.dataset.tone=state.tone||"working";setOperatorState(label,state.tone||"working");updateRunProgress(state,label);},
   onHeartbeat:()=>noteRunHeartbeat(),
   onActivity:payload=>renderAgentActivity(assistant,payload),onPlan:payload=>renderMissionPlan(assistant,payload),
   onApprovalRequired:payload=>renderOwnerApproval(assistant,payload),
   onReset:()=>{body.textContent="";assistant._status.textContent="ÅTERANSLUTER · FÖRSÖKER IGEN";assistant._status.dataset.tone="warning";setOperatorState("ÅTERANSLUTER","warning");},
   onHandoff:payload=>renderBrowserHandoff(assistant,payload),
   onScreenshot:payload=>renderAgentScreenshot(assistant,payload),
   onTerminalOutput:payload=>renderTerminalOutput(assistant,payload),
   onDone:meta=>finishChatResponse(assistant,body,meta)
  });
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   assistant._status.dataset.tone="warning";assistant._status.textContent="AVBRUTET";
   body.textContent="Körningen avbröts. Redan sparade projektändringar finns kvar, men resultatet är inte verifierat.";
   setOperatorState("AVBRUTET","warning");completeRunProgress({status:"cancelled",projectOutcome:{status:"incomplete"}});
   return;
  }
  const reason=String(error?.message||error||"UNKNOWN_STREAM_ERROR");
  if(isRecoverableStreamFailure(error)){
   await recoverDroppedTurn({assistant,body,message:message||"Analysera den bifogade skärmbilden och förklara vad du ser.",clientMessageId,image,signal});
  }else{
   assistant._status.dataset.tone="error";assistant._status.textContent="FÖRFRÅGAN MISSLYCKADES";
   body.textContent="Förfrågan kunde inte slutföras: "+reason;
   setOperatorState("MISSLYCKADES","error");completeRunProgress({status:"failed"});
  }
 }
 finally{endHandoffWaiting("ended");if(activeChatController===controller)activeChatController=null;cancelButton.hidden=true;cancelButton.disabled=false;cancelButton.textContent="Avbryt";form.classList.remove("busy");send.disabled=false;input.disabled=false;setSendLabel(send,"Skicka");input.focus();}
});
$("#cancelRun").addEventListener("click",()=>{
 if(!activeChatController)return;
 $("#cancelRun").disabled=true;$("#cancelRun").textContent="Avbryter…";
 activeChatController.abort();
});
document.querySelectorAll(".home-example").forEach(button=>button.addEventListener("click",()=>{
 const input=$("#commandInput");input.value=button.dataset.prompt||"";input.focus();
 if(mobileChatQuery.matches)setMobileChatExpanded(true);
}));
function setMobileChatExpanded(open){
 const panel=$("#operator"),toggle=$("#studioChatToggle");
 panel.classList.toggle("mobile-collapsed",!open);
 toggle.setAttribute("aria-expanded",open?"true":"false");
 toggle.innerHTML=open?'STÄNG <span>×</span>':'CHATT <span>↗</span>';
 toggle.setAttribute("aria-label",open?"Dölj chatten":"Öppna chatten");
}
const mobileChatQuery=window.matchMedia("(max-width: 700px)");
if(mobileChatQuery.matches)setMobileChatExpanded(false);
mobileChatQuery.addEventListener?.("change",event=>setMobileChatExpanded(!event.matches));
$("#studioChatToggle").addEventListener("click",()=>setMobileChatExpanded($("#operator").classList.contains("mobile-collapsed")));
function setStudioMenu(open){
 const menu=$("#studioRail"),toggle=$("#studioMenuToggle"),backdrop=$("#studioMenuBackdrop");
 menu.hidden=!open;backdrop.hidden=!open;toggle.setAttribute("aria-expanded",open?"true":"false");
 toggle.setAttribute("aria-label",open?"Stäng sidomeny":"Öppna sidomeny");
 if(open)menu.querySelector("button:not([disabled])")?.focus();
 else toggle.focus();
}
$("#studioMenuToggle").addEventListener("click",()=>setStudioMenu($("#studioRail").hidden));
$("#studioMenuBackdrop").addEventListener("click",()=>setStudioMenu(false));
$("#studioRail").addEventListener("click",e=>{
 const action=e.target.closest("#gameLibraryToggle,#missionLibraryToggle,#newMissionButton");
 if(!action)return;
 setStudioMenu(false);
 if(action.id==="gameLibraryToggle")$("#gameLibraryClose").focus();
 else if(action.id==="missionLibraryToggle")$("#missionLibrarySearch").focus();
 else{if(mobileChatQuery.matches)setMobileChatExpanded(true);$("#commandInput").focus();}
});
document.addEventListener("keydown",e=>{
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();if(mobileChatQuery.matches)setMobileChatExpanded(true);$("#commandInput").focus();return;}
 if(e.key!=="Escape")return;
 if($("#projectPreview").classList.contains("active")){closeProjectPreview();$("#studioChatToggle").focus();return;}
 if(!$("#gameLibrary").hidden){setGameLibraryOpen(false);$("#studioMenuToggle").focus();return;}
 if(!$("#missionLibrary").hidden){setMissionLibraryOpen(false);$("#studioMenuToggle").focus();return;}
 if(!$("#studioRail").hidden){setStudioMenu(false);return;}
 if(mobileChatQuery.matches&&!$("#operator").classList.contains("mobile-collapsed")){setMobileChatExpanded(false);return;}
});

void restoreChatSession();
