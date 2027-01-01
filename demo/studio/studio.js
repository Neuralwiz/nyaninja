const sentence=s=>{const t=String(s);return t.charAt(0).toLocaleUpperCase("sv")+t.slice(1);};
const $=s=>document.querySelector(s);let timer;
const journalProgress=()=>window.NyaNinjaJournalProgress||null;
let previewRevision=null,previewProjectId=null,previewInspectionRevision=null,previewCaptureTimer=null,runtimeErrorTimer=null,pendingRuntimeError=null,autoInspectBusy=false,pendingInspection=null;
let previewCapture=null,previewGeneration=0;
function cancelPreviewCapture(){
 if(previewCapture)previewCapture.finish(null);
}
function acceptPreviewCapture(data){
 const job=previewCapture;
 if(!job||data.captureId!==job.id)return false;
 const frame=$("#projectPreviewFrame");
 if(job.generation!==previewGeneration||job.url!==frame?.src||!previewSessionActive()){
  job.finish(null);return false;
 }
 const image=data.type==="nyaninja.preview.screenshot"&&typeof data.image==="string"&&data.image.startsWith("data:image/jpeg;base64,")&&data.image.length<=900_000?data.image:null;
 job.finish(image);return true;
}
async function captureOpenPreviewShot(){
 if(!previewSessionActive()||$("#projectPreview").classList.contains("browser-live"))return null;
 const frame=$("#projectPreviewFrame");
 if(!frame?.contentWindow||!frame.src||frame.src==="about:blank"||previewCapture)return null;
 return new Promise(resolve=>{
  const job={id:crypto.randomUUID(),generation:previewGeneration,url:frame.src,finish:null};
  let timer;
  job.finish=image=>{if(previewCapture!==job)return;clearTimeout(timer);previewCapture=null;resolve(image);};
  previewCapture=job;timer=setTimeout(()=>job.finish(null),1400);
  try{frame.contentWindow.postMessage({type:"nyaninja.preview.capture",captureId:job.id},"*");}
  catch{job.finish(null);}
 });
}
/** A preview error is only ever *offered* for inspection. The inspection is a paid agent run, so it starts on a click. */
function offerPreviewInspection(patch){
 pendingInspection={image:null,revision:previewRevision,error:null,...pendingInspection,...patch};
 let button=document.getElementById("previewInspect");
 if(!button){
  button=document.createElement("button");button.type="button";button.id="previewInspect";button.className="preview-inspect";
  button.textContent="Undersök felet · använder krediter";
  button.addEventListener("click",()=>{const job=pendingInspection;pendingInspection=null;button.hidden=true;if(job)inspectPreview(job.image,job.revision,job.error);});
  document.getElementById("projectPreview").append(button);
 }
 button.hidden=false;
}
function clearPreviewInspectionOffer(){pendingInspection=null;const button=document.getElementById("previewInspect");if(button)button.hidden=true;}
function setPreviewState(label,tone="working"){
 const state=$("#previewState");if(!state)return;
 const text=String(label||"").trim();
 state.textContent=text;state.dataset.tone=tone;
 // Success/idle chips are noise once the frame is open; keep warnings and errors visible.
 state.hidden=!text||(tone==="success"&&!/fel|error|kräver|stopp/i.test(text));
}
/** The header pill is the one global live state. */
function setOperatorState(label,tone="working"){
 const header=$("#headerOperatorState");if(!header)return;
 header.dataset.tone=["success","warning","error"].includes(tone)?tone:"working";
 const text=sentence(String(label||"Redo").replace(/\s+/g," ").slice(0,64));
 header.querySelector("span").textContent=text;
 header.dataset.idle=header.dataset.tone==="success"&&text==="Redo"?"true":"false";
}
function previewSessionActive(){return $("#projectPreview")?.classList.contains("active")===true;}
function playChatViewportIsPhone(){return window.matchMedia("(max-width: 700px)").matches;}
function syncPlayChatChrome(){
 const studio=$("#studio"),toggle=$("#playChatToggle"),preview=previewSessionActive();
 studio.classList.toggle("preview-active",preview);
 if(!toggle)return;
 const expanded=studio.classList.contains("preview-expanded");
 toggle.hidden=!(preview&&(expanded||playChatViewportIsPhone()));
 const open=studio.classList.contains("play-chat-open");
 const label=toggle.querySelector(".play-chat-label");
 const caption=open?"Dölj chatten":"Chatt";
 if(label)label.textContent=caption;
 toggle.title=caption;
 toggle.setAttribute("aria-pressed",open?"true":"false");
 toggle.setAttribute("aria-label",open?"Dölj chatten":"Visa chatten");
}
function setPlayChatOpen(open){
 const studio=$("#studio");
 if(open&&playChatViewportIsPhone())liveKeyboard.clear();
 studio.classList.toggle("play-chat-open",open===true);
 studio.classList.toggle("play-chat-hidden",open!==true);
 syncPlayChatChrome();
}
function setPreviewExpanded(expanded){
 const studio=$("#studio"),button=$("#expandProjectPreview");
 studio.classList.toggle("preview-expanded",expanded);
 button.setAttribute("aria-pressed",expanded?"true":"false");
 button.setAttribute("aria-label",expanded?"Återställ förhandsvisningen":"Utöka förhandsvisningen");
 button.title=expanded?"Återställ":"Helskärm";
 const enter=button.querySelector(".preview-expand-enter"),exit=button.querySelector(".preview-expand-exit");
 const label=button.querySelector(".preview-expand-label");
 if(enter)enter.hidden=expanded;if(exit)exit.hidden=!expanded;
 if(label)label.textContent=expanded?"Återställ":"Utöka";
 button.setAttribute("aria-label",expanded?"Återställ förhandsvisningen":"Utöka förhandsvisningen");
 button.querySelector("span").textContent=expanded?"Återställ":"Utöka";
 if(expanded)setPlayChatOpen(!playChatViewportIsPhone());
 else if(previewSessionActive()&&playChatViewportIsPhone())setPlayChatOpen(false);
 else syncPlayChatChrome();
}
function closeProjectPreview(){
 previewGeneration++;cancelPreviewCapture();
 setPreviewExpanded(false);$("#studio").classList.remove("preview-active","play-chat-open","play-chat-hidden");$("#projectPreview").classList.remove("active","browser-live");syncPlayChatChrome();$("#studioEmpty").hidden=studioHasContent();showChatSurface();restoreProjectPreviewSandbox();$("#projectPreviewFrame").src="about:blank";previewRevision=null;previewProjectId=null;previewInspectionRevision=null;pendingRuntimeError=null;clearTimeout(previewCaptureTimer);clearTimeout(runtimeErrorTimer);clearPreviewInspectionOffer();
}
$("#closeProjectPreview").addEventListener("click",closeProjectPreview);
$("#expandProjectPreview").addEventListener("click",()=>setPreviewExpanded(!$("#studio").classList.contains("preview-expanded")));
$("#playChatToggle")?.addEventListener("click",()=>setPlayChatOpen(!$("#studio").classList.contains("play-chat-open")));
function configuredArtifactOrigin(){
 const raw=document.querySelector('meta[name="nyaninja-artifact-origin"]')?.content?.trim()||"";
 if(!raw)return null;
 try{
  const url=new URL(raw);
  if(url.username||url.password||url.search||url.hash||url.pathname!=="/")return null;
  if(url.protocol!=="https:"&&url.hostname!=="localhost"&&url.hostname!=="127.0.0.1")return null;
  return url.origin;
 }catch{return null;}
}
function projectArtifactUrl(artifactUrl,digest=null){
 if(typeof artifactUrl==="string"&&artifactUrl.length<=2048){
  try{
   const allowed=configuredArtifactOrigin();
   if(allowed===null||allowed===location.origin)return null;
   const url=new URL(artifactUrl,allowed);
   const prefix="/v1/projects/"+encodeURIComponent(projectId)+"/artifacts/";
   if(url.origin!==allowed||url.username||url.password||url.search||url.hash)return null;
   if(!url.pathname.startsWith(prefix))return null;
   const parts=url.pathname.split("/");
   if(parts.length<7||parts[6]&&parts[6].includes("."))return null;
   if(digest!==null&&!(/^[a-f0-9]{64}$/.test(digest)&&url.pathname.startsWith(prefix+digest+"/")))return null;
   return url.href;
  }catch{}
 }
 return null;
}
async function launchIsolatedPreview(kind,digest=null,path=null){
 const allowed=configuredArtifactOrigin();
 const generation=previewGeneration;
 if(allowed===null||allowed===location.origin)return false;
 const endpoint=kind==="artifact"
  ?"/v1/projects/"+encodeURIComponent(projectId)+"/artifacts/"+digest+"/launch"
  :"/v1/projects/"+encodeURIComponent(projectId)+"/preview-launch";
 const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey||""},body:JSON.stringify(path?{path}:{})});
 if(!response.ok)return false;
 const launch=await response.json();
 if(launch?.ok!==true||typeof launch.action!=="string"||typeof launch.code!=="string")return false;
 let action;
 try{action=new URL(launch.action);}catch{return false;}
 if(action.origin!==allowed||action.username||action.password||generation!==previewGeneration||!previewSessionActive())return false;
 const frame=$("#projectPreviewFrame");
 restoreProjectPreviewSandbox(action.href);
 const form=document.createElement("form");
 form.method="POST";form.action=action.href;form.target="projectPreviewFrame";form.hidden=true;
 const input=document.createElement("input");input.name="code";input.value=launch.code;form.append(input);
 document.body.append(form);form.submit();form.remove();
 frame.dataset.launch="1";
 return true;
}
function previewBelongsToCurrentProject(){
 return previewProjectId===projectId&&previewSessionActive();
}
function showProjectPreview(revision,artifactUrl=null){
 if(!/^[a-f0-9]{32}$/.test(projectId||""))return;
 const hasRevision=Number.isSafeInteger(revision)&&revision>=1;
 const target=projectArtifactUrl(artifactUrl);
 if(artifactUrl!==null&&!target)return;
 if(!target&&!hasRevision)return;
 studioDismissed=false;setStudioOpen(true);$("#projectPreview").classList.remove("browser-live");
 const keepPlayChat=previewBelongsToCurrentProject()&&$("#studio").classList.contains("play-chat-open");
 const revisionKey=hasRevision?revision:null;
 previewGeneration++;cancelPreviewCapture();previewRevision=revisionKey;previewProjectId=projectId;$("#projectPreview").classList.add("active");
 if(playChatViewportIsPhone())setPlayChatOpen(keepPlayChat);else syncPlayChatChrome();
 workspacePanel.show("preview");
 const label=target?"Öppnar byggd version":"Startar källkodsförhandsvisning";
 setPreviewState(label+(hasRevision?" · revision "+revision:""));
 const digest=target?new URL(target).pathname.split("/")[5]:null;
 const path=target?new URL(target).pathname.split("/").slice(6).map(decodeURIComponent).join("/"):null;
 launchIsolatedPreview(target?"artifact":"preview",digest,path).then(ok=>{if(!ok)setPreviewState("Förhandsvisningen kunde inte öppnas","warning");});
}
const PROJECT_PREVIEW_SANDBOX="allow-scripts allow-modals allow-downloads";
function restoreProjectPreviewSandbox(target=null){
 liveKeyboard.close();
 const frame=$("#projectPreviewFrame");
 if(!frame)return;
 let sandbox=PROJECT_PREVIEW_SANDBOX;
 const allowed=configuredArtifactOrigin();
 try{
  if(allowed&&allowed!==location.origin&&target&&new URL(target).origin===allowed)sandbox+=" allow-same-origin";
 }catch{}
 frame.setAttribute("sandbox",sandbox);
}
// Cloudflare's tab view is a cross-origin canvas, not an editable DOM field.
// Use only the page-scoped connection from this handoff. Never send the draft
// through the composer, a Worker endpoint, the clipboard or a preview message.
function liveKeyboardEndpoint(target){
 if(target.origin!=="https://live.browser.run"||target.username||target.password||
    target.searchParams.has("ws")||target.searchParams.getAll("wss").length!==1)return null;
 const raw=target.searchParams.get("wss");
 if(!/^live\.browser\.run\/api\/devtools\/browser\/[\w-]+\/page\/[\w-]+\?/.test(raw))return null;
 const endpoint=new URL("wss://"+raw);
 return !endpoint.hash&&endpoint.searchParams.get("jwt")?endpoint.href:null;
}
/** Prefer Cloudflare's clean tab UI without dropping the signed wss/jwt query. */
function normalizeBrowserLiveViewUrl(raw){
 let target;
 try{target=new URL(String(raw||""));}catch{return null;}
 if(target.origin!=="https://live.browser.run"||target.username||target.password)return null;
 const path=target.pathname;
 if(path==="/ui/view"||path==="/ui/inspector"||path==="/"||path===""){
  target.pathname="/ui/view";
 }else if(!path.startsWith("/session/")&&!path.startsWith("/ui/")){
  return null;
 }
 target.searchParams.set("mode","tab");
 return target;
}
const liveKeyboard=(()=>{
 const bar=$("#liveKeyboard"),input=$("#liveText"),insert=$("#liveInsert"),hint=$("#liveKeyboardHint");
 const instruction="Tryck på ett fält i webbvyn. Skriv här och välj Infoga.";
 let endpoint=null,socket=null,deadline=null,awaiting=null,seq=0;
 function refresh(){
  insert.disabled=!input.value||socket?.readyState!==WebSocket.OPEN||awaiting!==null;
 }
 function clear(){
  input.value="";input.blur();refresh();
 }
 function disconnect(){
  clearTimeout(deadline);
  const previous=socket;socket=null;awaiting=null;
  previous?.close();
  clear();
 }
 function close(){
  disconnect();endpoint=null;input.disabled=true;bar.hidden=true;hint.textContent="";
  if(pendingHandoff&&playChatViewportIsPhone()&&$("#projectPreview")?.classList.contains("browser-live"))setPlayChatOpen(true);
 }
 function open(target){
  close();
  endpoint=liveKeyboardEndpoint(target);
  bar.hidden=false;
  input.disabled=!endpoint;
  hint.textContent=endpoint?instruction:"Tangentbord saknas för den här länken. Öppna en ny webbvy.";
 }
 function failed(){
  hint.textContent=awaiting!==null?"Ingen bekräftelse. Kontrollera fältet innan du försöker igen.":"Anslutningen bröts. Tryck här för att försöka igen.";
  disconnect();
 }
 function connect(){
  if(!endpoint||socket)return;
  hint.textContent="Ansluter tangentbordet…";
  let current;
  try{current=new WebSocket(endpoint);}
  catch{hint.textContent="Kunde inte ansluta. Öppna webbvyn igen.";clear();return;}
  socket=current;
  deadline=setTimeout(failed,8000);
  current.onclose=current.onerror=()=>{if(current===socket)failed();};
  current.onopen=()=>{
   if(current!==socket)return;
   clearTimeout(deadline);hint.textContent=instruction;refresh();
  };
  current.onmessage=event=>{
   if(current!==socket||awaiting===null)return;
   let reply;
   try{reply=JSON.parse(event.data);}catch{return;}
   if(reply?.id!==awaiting)return;
   clearTimeout(deadline);awaiting=null;refresh();
   hint.textContent=reply.result&&!reply.error?"Kontrollera texten i webbvyn.":"Kunde inte infoga. Välj fältet igen.";
  };
 }
 input.addEventListener("focus",()=>{
  connect();
  // Phone Live View typing needs the remote field, not the chat sheet, above the keyboard.
  if(playChatViewportIsPhone()&&$("#projectPreview")?.classList.contains("browser-live"))setPlayChatOpen(false);
 });
 input.addEventListener("input",refresh);
 input.addEventListener("keydown",event=>{
  if(event.key==="Enter"&&!event.isComposing&&event.keyCode!==229){
   event.preventDefault();input.blur();
  }
 });
 insert.addEventListener("click",()=>{
  if(insert.disabled||!input.value||socket?.readyState!==WebSocket.OPEN||awaiting!==null)return;
  awaiting=++seq;
  hint.textContent="Infogar…";
  try{
   socket.send(JSON.stringify({id:awaiting,method:"Input.insertText",params:{text:input.value}}));
   deadline=setTimeout(failed,8000);
  }catch{failed();}
  clear();
 });
 window.addEventListener("pagehide",()=>{if($("#projectPreview").classList.contains("browser-live"))closeProjectPreview();});
 document.addEventListener("visibilitychange",()=>{if(document.hidden)clear();});
 return {open,close,clear};
})();
function showBrowserLiveView(liveUrl,pageUrl){
 const target=liveUrl instanceof URL?normalizeBrowserLiveViewUrl(liveUrl.href):normalizeBrowserLiveViewUrl(liveUrl);
 if(!target)return false;
 const frame=$("#projectPreviewFrame"),preview=$("#projectPreview");
 if(!frame||!preview)return false;
 previewGeneration++;cancelPreviewCapture();clearPreviewInspectionOffer();
 clearTimeout(previewCaptureTimer);clearTimeout(runtimeErrorTimer);
 previewRevision=null;previewProjectId=null;previewInspectionRevision=null;pendingRuntimeError=null;
 // The project preview stays opaque-origin. Live View is a different, trusted origin and
 // needs its own origin for the interactive session. It never receives the Studio origin.
 frame.setAttribute("sandbox",PROJECT_PREVIEW_SANDBOX+" allow-same-origin");
 preview.classList.add("active","browser-live");
 studioDismissed=false;setStudioOpen(true);
 if(workspacePanel?.show)workspacePanel.show("preview");
 if(playChatViewportIsPhone()){
  setPreviewExpanded(true);
  // Keep the handoff card reachable: the owner still needs Öppna i egen flik, Jag är klar and Avbryt.
  if(pendingHandoff)setPlayChatOpen(true);
 }else syncPlayChatChrome();
 let host="live.browser.run";
 try{host=new URL(pageUrl||target.href).hostname.replace(/^www\./,"");}catch{}
 setPreviewState("Live webbläsare · "+host,"working");
 frame.src=target.href;
 liveKeyboard.open(target);
 return true;
}
window.addEventListener("message",event=>{
 const frame=$("#projectPreviewFrame");
 if($("#projectPreview").classList.contains("browser-live")){
  if(event.source===frame.contentWindow&&event.origin==="https://live.browser.run"&&event.data?.type==="browser-run:disconnected"){
   closeProjectPreview();toast("Webbvyn kopplades från. Tryck på Ta över igen.");
  }
  return;
 }
 if(event.source!==frame.contentWindow||!event.data||typeof event.data.type!=="string"||!previewSessionActive())return;
 // Correlated captures are ephemeral chat context, not a runtime-health or repair receipt.
 if(typeof event.data.captureId==="string"&&(event.data.type==="nyaninja.preview.screenshot"||event.data.type==="nyaninja.preview.capture_failed")){
  acceptPreviewCapture(event.data);return;
 }
 if(event.data.type==="nyaninja.preview.ready"){
  if(event.data.artifact===true){
   setPreviewState(event.data.hasCanvas?"Byggd spelversion · hämtar livebild":"Byggd förhandsvisning öppen", "success");
  }else{
   setPreviewState(event.data.hasCanvas?"Hämtar livebild":"Förhandsvisning öppen · ingen spelplan",event.data.hasCanvas?"working":"warning");
  }
 }else if(event.data.type==="nyaninja.preview.runtime_error"){
  pendingRuntimeError={
   kind:String(event.data.kind||"runtime_error").slice(0,80),
   message:String(event.data.message||"Runtime error").slice(0,1000),
   file:typeof event.data.file==="string"?event.data.file.slice(0,240):null,
   line:Number.isInteger(event.data.line)?event.data.line:null,
   column:Number.isInteger(event.data.column)?event.data.column:null
  };
  setPreviewState("Körfel i förhandsvisningen · inget körs automatiskt", "warning");
  // Taking a picture of the preview is free; spending credits on a diagnosis waits for the owner.
  offerPreviewInspection({error:pendingRuntimeError,revision:previewRevision});
  frame.contentWindow.postMessage({type:"nyaninja.preview.capture"},"*");
 }else if(event.data.type==="nyaninja.preview.screenshot"){
  if(typeof event.data.image!=="string"||!event.data.image.startsWith("data:image/jpeg;base64,")||event.data.image.length>900_000)return;
  setPreviewState("Livebild hämtad", "success");
  clearTimeout(runtimeErrorTimer);clearTimeout(previewCaptureTimer);
  const runtimeError=pendingRuntimeError;pendingRuntimeError=null;
  // Neither a healthy preview nor a broken one starts a (paid, source-changing) agent run by itself.
  if(!runtimeError){setPreviewState("Förhandsvisning redo · revision "+previewRevision,"success");return;}
  setPreviewState("Körfel i förhandsvisningen · tryck för att undersöka","warning");
  offerPreviewInspection({image:event.data.image,error:runtimeError,revision:previewRevision});
 }else if(event.data.type==="nyaninja.preview.capture_failed"){
  if(event.data.artifact===true)setPreviewState("Byggd spelversion öppen · skärmbild ej tillgänglig","warning");
  else setPreviewState("Kunde inte hämta skärmbild","error");
 }
});
async function inspectPreview(image,revision,runtimeError=null){
 const form=$("#commandForm");
 if(autoInspectBusy||previewInspectionRevision===revision||form.classList.contains("busy"))return;
 previewInspectionRevision=revision;autoInspectBusy=true;
 activeChatController=new AbortController();const inspectController=activeChatController;
 setComposerBusy(true);showChatSurface();
 const context=runtimeError
  ?"Körfel: "+String(runtimeError.message||runtimeError.kind||"Okänt körfel")+(runtimeError.file?" · "+runtimeError.file:"")+(Number.isInteger(runtimeError.line)?":"+runtimeError.line:"")
  :"Ingen specifik kördiagnostik rapporterades.";
 const requestMessage="Undersök förhandsvisningen. "+context+" Kontrollera den faktiska källkoden och använd skärmbilden och kördiagnostiken som ledtrådar, inte som bevis för att bygget eller spelet fungerar. Reparera bara om du hittar en tydlig grundorsak. Bevara befintligt arbete, använd aktuella filhashar och kör relevanta tester. Påstå inte att något är verifierat om det inte faktiskt har testats.";
 const priorHistory=chatHistory.slice(-8);
 const firstMessage=!$("#chatLog").classList.contains("active");
 if(firstMessage)setChatTitle(requestMessage);
 nameCurrentProject(requestMessage);
 addChatMessage("user",requestMessage,{image:image||null});
 chatHistory.push({role:"user",content:requestMessage});while(chatHistory.length>8)chatHistory.shift();
 renderMissionLibrary();
 const assistant=addChatMessage("assistant","",{streaming:true}),body=assistant.querySelector(".message-body");
 setTurnLive(assistant._turn,runtimeError?"Undersöker ett körfel i förhandsvisningen":"Granskar förhandsvisningen");
 let inspectionFinished=false;
 try{
  await streamChat({
   message:requestMessage,clientMessageId:crypto.randomUUID(),
   history:priorHistory.map(item=>({...item,content:clipHistoryContent(item.content)})),image:image||null,webSearch:false,signal:inspectController.signal,
   authorizeMissionCostUsd:firstMessage?selectedAuthorizeMissionCostUsd():null,
   ...turnStreamHandlers(assistant,body,meta=>{
    body.classList.remove("is-draft");renderChatMarkdown(body,typeof meta.answer==="string"?meta.answer:body._raw?draftText(body._raw):chatBodyText(body));
    const ok=meta.status==="completed";inspectionFinished=ok;
    const tone=!ok?"error":runtimeError?"warning":"success";
    finishTurn(assistant,{state:tone,text:!ok?"Granskningen avbröts":runtimeError?"Körfelet är granskat":"Förhandsvisningen är granskad"});
    if(Number.isSafeInteger(meta.workspaceRevision)&&meta.workspaceRevision>revision&&meta.hasPreview){
     setPreviewState("Källkod uppdaterad · laddar om","working");
     showProjectPreview(meta.workspaceRevision);
    }else setPreviewState(!ok?"Visuell kontroll kräver åtgärd":runtimeError?"Körfel · behöver åtgärdas":"Visuell kontroll klar · inga nya källändringar",tone);
    chatHistory.push({role:"assistant",content:chatBodyText(body)});while(chatHistory.length>8)chatHistory.shift();
   }),
   onStatus:(label,state={})=>{turnEvent(assistant,{...state,label});setPreviewState(assistant._turn.label.textContent,state.tone||"working");}
  });
 }catch(error){
  if(inspectController.signal.aborted||error?.name==="AbortError"){finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du stoppade granskningen.");setPreviewState("Granskningen stoppades","warning");}
  else{
   finishTurn(assistant,{state:"error",text:"Granskningen kunde inte slutföras"});
   setPlainBody(body,"Felkontrollen kunde inte slutföras: "+String(error.message||error));
   setPreviewState("Felkontrollen avbröts","error");
  }
 }finally{if(!inspectionFinished)previewInspectionRevision=null;autoInspectBusy=false;if(activeChatController===inspectController)activeChatController=null;setComposerBusy(false);}
}
let requestedStartupProjectId=new URLSearchParams(location.search).get("projectId");
const requestedStartupMissionId=new URLSearchParams(location.search).get("mission");
let landingDraft=!requestedStartupProjectId&&!requestedStartupMissionId;
function randomHex(length){
 return [...crypto.getRandomValues(new Uint8Array(length))].map(byte=>byte.toString(16).padStart(2,"0")).join("");
}
function navigationWasReload(){
 try{return performance.getEntriesByType("navigation")[0]?.type==="reload";}catch{return false;}
}
function storedProjectId(){
 try{
  const id=localStorage.getItem("nyaninja.project.v1");
  return /^[a-f0-9]{32}$/.test(id||"")&&/^[a-f0-9]{64}$/.test(localStorage.getItem("nyaninja.project-key.v1:"+id)||"")?id:null;
 }catch{return null;}
}
let adoptedStoredProjectOnReload=false;
const projectId=(()=>{
 if(landingDraft)return randomHex(16);
 try{
  const key="nyaninja.project.v1";
  // A reload keeps the project the owner last selected in this browser, even if
  // the address bar still names the project that was open before that selection.
  const stored=storedProjectId();
  if(navigationWasReload()&&stored&&requestedStartupProjectId&&stored!==requestedStartupProjectId){
   localStorage.setItem(key,stored);adoptedStoredProjectOnReload=true;return stored;
  }
  let id=requestedStartupProjectId;
  // Older bookmarks only carry a mission. Prefer its confirmed owner over the last tab.
  if(!id&&requestedStartupMissionId){
   const list=JSON.parse(localStorage.getItem("nyaninja.projects.v1")||"[]");
   if(Array.isArray(list))id=list.find(item=>item?.id&&localStorage.getItem("nyaninja.mission.v1:"+item.id+":confirmed")===requestedStartupMissionId)?.id;
  }
  if(/^[a-f0-9]{32}$/.test(id||"")&&/^[a-f0-9]{64}$/.test(localStorage.getItem("nyaninja.project-key.v1:"+id)||"")){
   localStorage.setItem(key,id);return id;
  }
  const prior=localStorage.getItem(key);
  if(/^[a-f0-9]{32}$/.test(prior||""))return prior;
 }catch{}
 return randomHex(16);
})();
const projectAccessKey=(()=>{
 if(landingDraft)return randomHex(32);
 const key="nyaninja.project-key.v1:"+projectId;
 try{
  const prior=localStorage.getItem(key);
  if(/^[a-f0-9]{64}$/.test(prior||""))return prior;
  const value=randomHex(32);localStorage.setItem(key,value);return value;
 }catch{return randomHex(32);}
})();
window.nyaNinjaProjectContext=Object.freeze({projectId,projectAccessKey,get draft(){return landingDraft;}});
window.nyaNinjaPersistLanding=()=>persistLanding();
function persistLanding(){
 if(!landingDraft)return;
 try{
  localStorage.setItem("nyaninja.project-key.v1:"+projectId,projectAccessKey);
  localStorage.setItem("nyaninja.project.v1",projectId);
  landingDraft=false;
  saveProjects(knownProjects());
  renderProjectTitle();
  setMissionLocation(null);
 }catch{toast("Projektet kunde inte sparas i webbläsaren.");}
}
/** Every game is its own project: own workspace, assets, budget and history. The shared list is restored from the owner workspace and cached here. */
const PROJECTS_KEY="nyaninja.projects.v1";
function knownProjects(){
 let list=[];try{list=JSON.parse(localStorage.getItem(PROJECTS_KEY)||"[]");}catch{list=[];}
 list=Array.isArray(list)?list.filter(item=>item&&/^[a-f0-9]{32}$/.test(item.id)):[];
 if(!list.some(item=>item.id===projectId))list.unshift({id:projectId,title:"",createdAt:Date.now()});
 return list;
}
function saveProjects(list){try{localStorage.setItem(PROJECTS_KEY,JSON.stringify(landingDraft?list.filter(item=>item.id!==projectId):list));}catch{}}
if(!landingDraft)saveProjects(knownProjects());
function shortProjectTitle(message){
 const words=String(message||"").replace(/\s+/g," ").trim().split(" ").filter(Boolean).slice(0,8);
 const title=words.join(" ").slice(0,52).trim().replace(/[,;:–-]+$/,"");
 return title||"Nytt projekt";
}
function nameCurrentProject(message){
 persistLanding();
 const list=knownProjects(),current=list.find(item=>item.id===projectId);
 if(!current||current.title)return;
 current.title=shortProjectTitle(message);saveProjects(list);renderProjectTitle();window.nyaNinjaClaimWorkspace?.();
}
/** The header names the project you are in; a new one is named by its first message.
 * The empty start screen stays untitled so a leftover game name cannot sit there. */
function startScreenActive(){return !$("#chatLog")?.classList.contains("active");}
function renderProjectTitle(){
 const el=$("#projectTitle");if(!el)return;
 const stored=knownProjects().find(item=>item.id===projectId)?.title||"";
 const title=stored;
 $("#newMissionButton").hidden=landingDraft;
 $("#newMissionButton").disabled=landingDraft;
 const newLabel=$("#newProjectButton span");
 if(newLabel)newLabel.textContent=landingDraft?"Ny chatt":"Nytt projekt";
 $("#quickChat").hidden=landingDraft;
 el.textContent=title||"Nytt projekt";el.title=title||"Aktuellt projekt";
 syncCrumbs();
 syncComposerContext();
}
/** A saved game names its project. */
function titleCurrentProject(title){
 const clean=String(title||"").replace(/\s+/g," ").trim().slice(0,60);if(!clean)return;
 const list=knownProjects(),current=list.find(item=>item.id===projectId);if(!current)return;
 current.title=clean;saveProjects(list);renderProjectTitle();window.nyaNinjaClaimWorkspace?.();
}
/** Web search is always offered to the model; it decides per turn whether to use it. */
const WEB_SEARCH=true;
renderProjectTitle();
function switchProject(id,{autoplay=null,autoplayUrl=null,newChat=false,draft=null,missionId=null}={}){
 if(!/^[a-f0-9]{32}$/.test(id))return false;
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return false;}
 try{
  if(newChat){localStorage.removeItem("nyaninja.mission.v1:"+id);localStorage.removeItem("nyaninja.mission.v1:"+id+":confirmed");}
  if(autoplay){sessionStorage.setItem("nyaninja.autoplay",String(autoplay));sessionStorage.setItem("nyaninja.autoplay-project",id);}else{sessionStorage.removeItem("nyaninja.autoplay");sessionStorage.removeItem("nyaninja.autoplay-project");}
  if(autoplay&&autoplayUrl)sessionStorage.setItem("nyaninja.autoplay-url",String(autoplayUrl).slice(0,2048));else sessionStorage.removeItem("nyaninja.autoplay-url");
  if(typeof draft==="string"&&draft.trim())sessionStorage.setItem("nyaninja.new-project-draft.v1",JSON.stringify({projectId:id,prompt:draft.trim().slice(0,6000),createdAt:Date.now()}));
  localStorage.setItem("nyaninja.project.v1",id);
  if(localStorage.getItem("nyaninja.project.v1")!==id)throw new Error("PROJECT_SWITCH_NOT_PERSISTED");
 }catch{try{sessionStorage.removeItem("nyaninja.new-project-draft.v1");}catch{}toast("Kunde inte öppna ett separat projekt. Ditt nuvarande projekt är oförändrat.");return false;}
 // Only an explicitly selected conversation follows a project switch.
 setMissionLocation(missionId,id);
 window.nyaNinjaRememberWorkspaceActive?.({projectId:id,missionId});
 location.reload();return true;
}
function startNewProject({prompt=null}={}){
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return false;}
 const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);const id=[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
 const list=knownProjects();list.unshift({id,title:"",createdAt:Date.now()});saveProjects(list);
 const opened=switchProject(id,{newChat:true,draft:prompt});
 if(opened)window.nyaNinjaClaimWorkspace?.();
 return opened;
}
/** Explicit "nytt spel/projekt" phrases always fork; broader game creation is handled below. */
function requestsNewProject(message){
 const value=String(message||"").replace(/\s+/g," ").trim();
 if(!value)return false;
 // Project switching is deliberately conservative for feature talk, but an explicit
 // "new game/project" phrase must never inherit the current workspace.
 return /^(?:(?:skapa|bygg(?:a)?|starta|gör)\s+(?:ett\s+)?nytt\s+(?:spel|projekt)(?![-\s]+(?:läge|mode|level|feature|karaktär|character)\b)|(?:create|build|make|start)\s+(?:a\s+)?new\s+(?:game|project)(?!\s+(?:mode|level|feature|character)\b)|(?:jag vill|vi vill)\s+(?:skapa|bygga|göra)\s+(?:ett\s+)?nytt\s+(?:spel|projekt))\b/i.test(value);
}
/** A creative "skapa … spel" request is a new identity even without the word "nytt". */
function requestsNewGameCreation(message){
 const value=String(message||"").replace(/\s+/g," ").trim();
 if(!value||value.length>2000)return false;
 if(continuesCurrentProject(value)||promptNamesCurrentProject(value)||repairsCurrentGame(value))return false;
 // Asset Studio: a boss/model that would fit a genre must not fork a new game project.
 if(/\b(?:modell|model|3d|glb|gltf|asset)\b/i.test(value)&&/\b(?:passa(?:r)?\s+i|för\s+ett|for\s+(?:a|an)|in\s+(?:a|an)|som\s+skulle\s+passa)\b/i.test(value))return false;
 if(/\b(?:slutboss|boss|fiende|enemy|karaktär|character|monster|creature|varelse)\b/i.test(value)&&/\b(?:passa(?:r)?\s+i|som\s+skulle\s+passa|för\s+ett\s+\p{L}*spel|for\s+(?:a|an)\s+\w*game)\b/iu.test(value)&&!/\b(?:skapa|bygg(?:a)?|create|build|make)\s+(?:ett\s+|a\s+)?(?:\p{L}+\s+){0,4}(?:\p{L}*spel|game)\b/iu.test(value))return false;
 if(requestsNewProject(value))return true;
 if(/^(?:vad|hur|varför|vilken|vilka|what|why|how|explain|describe|förklara)\b|[?？]\s*$/i.test(value)&&!/^(?:skapa|bygg(?:a)?|gör|create|build|make)\b/i.test(value))return false;
 if(/\b(?:spel[- ]?läge|game[- ]?mode|level|feature|karaktär|character|fiende|enemy)\b/i.test(value)&&/\b(?:i\s+(?:det\s+här\s+)?spelet|in\s+(?:this\s+)?(?:game|project)|till\s+spelet)\b/i.test(value))return false;
 if(/\b(?:nytt|new)\s+(?:spel|game)[- ]?(?:läge|mode|level|feature|karaktär|character)\b/i.test(value))return false;
 const lead=value.match(/^(?:(?:skapa|bygg(?:a)?|starta|gör|designa|utveckla)|(?:create|build|make|start|design|develop)|(?:jag|vi)\s+vill\s+(?:skapa|bygga|göra|designa)|(?:i\s+want\s+to|we\s+want\s+to)\s+(?:create|build|make|design))\b/i);
 if(!lead)return false;
 const window=value.slice(lead.index||0,(lead.index||0)+140);
 return /\b(?:\p{L}*spel|projekt|games?|projects?)\b/iu.test(window);
}
let resumingFreshProjectDraft=false;
async function resumeFreshProjectDraft(){
 let pending=null;
 try{pending=JSON.parse(sessionStorage.getItem("nyaninja.new-project-draft.v1")||"null");}catch{}
 if(!pending)return;
 try{sessionStorage.removeItem("nyaninja.new-project-draft.v1");}catch{}
 if(pending.projectId!==projectId||typeof pending.prompt!=="string"||!pending.prompt.trim())return;
 const input=$("#commandInput");if(!input||$("#commandForm").classList.contains("busy"))return;
 input.value=pending.prompt.slice(0,6000);input.dispatchEvent(new Event("input",{bubbles:true}));
 if(!Number.isSafeInteger(pending.createdAt)||Math.abs(Date.now()-pending.createdAt)>60_000)return;
 await new Promise(resolve=>requestAnimationFrame(resolve));
 if(input.value!==pending.prompt||pendingScreenshot||pendingHandoff)return;
 resumingFreshProjectDraft=true;try{$("#commandForm").requestSubmit();}finally{resumingFreshProjectDraft=false;}
}
function startsFreshGameFromStartScreen(message){
 if(!startScreenActive())return false;
 const stored=knownProjects().find(item=>item.id===projectId)?.title||"";
 if(!stored)return false;
 return requestsNewGameCreation(message);
}
function refersToCurrentGame(message){
 return /\b(?:spelet|spelets|karaktären|karaktärerna|karaktärernas|bakgrunden|striden|striderna|this game|the current game|the game|this character|the characters|the background)\b/i.test(String(message||""));
}
function repairsCurrentGame(message){
 return refersToCurrentGame(message)&&/\b(?:fixa|reparera|rätta|ta bort|fix|repair|remove)\b/i.test(String(message||""));
}
function leftoverNamedProjectOnStartScreen(){
 const stored=knownProjects().find(item=>item.id===projectId)?.title||"";
 return startScreenActive()&&Boolean(stored)&&!activeMissionId&&!pendingHandoff&&
  !(typeof requestedStartupProjectId==="string"&&requestedStartupProjectId===projectId);
}
function promptNamesCurrentProject(message){
 const stored=(knownProjects().find(item=>item.id===projectId)?.title||"").trim();
 return stored.length>=2&&String(message||"").toLocaleLowerCase("sv-SE").includes(stored.toLocaleLowerCase("sv-SE"));
}
function continuesCurrentProject(message){
 const value=String(message||"").replace(/\s+/g," ").trim();
 if(!value)return false;
 // Bare "utveckla" alone is not continuation: "Utveckla ett diablo-liknande spel" is a new game.
 if(/^(?:fortsätt|continue|förbättra|improve|gör\s+spelet|bygg\s+vidare|ta\s+det\s+(?:här|detta)\s+spelet|take\s+this\s+game)\b/i.test(value))return true;
 if(/^(?:utveckla|develop)\b/i.test(value)&&/\b(?:det\s+här|this|befintliga?|existing|spelet|the\s+game|projektet|the\s+project)\b/i.test(value))return true;
 if(/\b(?:det här spelet|this game|current project|det här projektet|i projektet|in this project|this project|workspace)\b/i.test(value))return true;
 return promptNamesCurrentProject(value);
}
function startsIndependentWebMission(message){
 if(continuesCurrentProject(message)||requestsNewProject(message)||requestsNewGameCreation(message)||startsFreshGameFromStartScreen(message))return false;
 const value=String(message||"").replace(/\s+/g," ").trim();
 if(!value)return false;
 const fileLikeHost=/\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|markdown|css|html?|py|rb|go|rs|java|ya?ml|toml|xml|svg|png|jpe?g|webp|gif|txt|pdf)$/i;
 const hostTarget=(value.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi)||[]).some(host=>!fileLikeHost.test(host));
 const namedSurface=/\b(?:website|web\s*site|site|page|browser|hemsida|webbsida|webbplats|sajt|webbläsare|url|domain)\b|https?:\/\//i.test(value);
 const action=/\b(?:go to|open|visit|navigate|browse|inspect|investigate|check|click|review|audit)\b|undersök\w*|granska\w*|kolla|öppna|besök|gå\s+(?:in\s+på|till)|logga\s+in|klicka/i.test(value);
 const bareTarget=/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i.test(value);
 return bareTarget||((hostTarget||namedSurface)&&action);
}
function requestsIndependentWebsiteCreation(message){
 const value=String(message||"").replace(/\s+/g," ").trim();
 if(continuesCurrentProject(value)||promptNamesCurrentProject(value))return false;
 return /^(?:(?:skapa|bygg(?:a)?|gör|designa|utveckla|create|build|make|design|develop)|(?:jag|vi)\s+vill\s+(?:skapa|bygga|göra))\b/i.test(value)
 && /\b(?:hemsida|webbsida|webbplats|sajt|website|web\s*site)\b/i.test(value.slice(0,160))
 && !/\b(?:till|för|for)\s+(?:det här spelet|spelet|this game|the game)\b/i.test(value);
}
function submitNewProjectPrompt(message,resumed=false){
 if(resumed)return true;
 // An explicitly targeted repository task must not inherit an unrelated game preview.
 const repositoryTarget=/\b(?:github\.com\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\b/i.test(String(message||""));
 const repositoryWork=/\b(?:github|repository|repo|pull requests?|commits?|main|ci)\b/i.test(String(message||""));
 if(!pendingHandoff&&previewSessionActive()&&repositoryTarget&&repositoryWork&&!refersToCurrentGame(message)&&!promptNamesCurrentProject(message)){
  if(pendingScreenshot){toast("Öppna ett nytt projekt först och bifoga bilden där, så att den inte försvinner.");return false;}
  startNewProject({prompt:message});return false;
 }
 // A new creative game request must fork even when Askvakt (or any prior game) is open
 // with chat, mission or preview active — unless the owner continues/repairs/names it.
 if(!pendingHandoff&&message&&(requestsNewProject(message)||requestsNewGameCreation(message)||startsFreshGameFromStartScreen(message)||requestsIndependentWebsiteCreation(message))){
  if(pendingScreenshot){toast("Öppna ett nytt projekt först och bifoga bilden där, så att den inte försvinner.");return false;}
  startNewProject({prompt:message});return false;
 }
 // A leftover titled project on the start screen is previous work, not the default home for a new prompt.
 // Stay when the owner names that project, continues it, repairs the open game, or already has its preview open.
 if(message&&leftoverNamedProjectOnStartScreen()&&!promptNamesCurrentProject(message)&&!continuesCurrentProject(message)&&!repairsCurrentGame(message)&&!refersToCurrentGame(message)){
  if(pendingScreenshot){toast("Öppna ett nytt projekt först och bifoga bilden där, så att den inte försvinner.");return false;}
  startNewProject({prompt:message});return false;
 }
 if(!pendingHandoff&&message&&startsIndependentWebMission(message)){
  if(pendingScreenshot){toast("Öppna ett nytt projekt först och bifoga bilden där, så att den inte försvinner.");return false;}
  startNewProject({prompt:message});return false;
 }
 return true;
}
const missionStorageKey="nyaninja.mission.v1:"+projectId;
const missionConfirmationKey=missionStorageKey+":confirmed";
function setMissionLocation(missionId=null,owner=projectId){
 const url=new URL(location.href);
 if(!landingDraft||owner!==projectId)url.searchParams.delete("new");
 if(!landingDraft||owner!==projectId)url.searchParams.set("projectId",owner);
 if(typeof missionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId))url.searchParams.set("mission",missionId);
 else url.searchParams.delete("mission");
 history.replaceState(null,"",url.pathname+url.search+url.hash);
}
if(adoptedStoredProjectOnReload){
 const url=new URL(location.href);
 url.searchParams.set("projectId",projectId);
 if(requestedStartupMissionId){
  try{
   if(localStorage.getItem("nyaninja.mission.v1:"+projectId+":confirmed")!==requestedStartupMissionId)url.searchParams.delete("mission");
  }catch{url.searchParams.delete("mission");}
 }
 history.replaceState(null,"",url.pathname+url.search+url.hash);
 requestedStartupProjectId=projectId;
}
// Reload keeps the confirmed open conversation. A first visit still opens the start screen.
// Restoring history is a read; it never starts a paid model run.
function missionBoundToOtherProject(missionId){
 try{
  return knownProjects().some(item=>item.id!==projectId&&(
   localStorage.getItem("nyaninja.mission.v1:"+item.id)===missionId||
   localStorage.getItem("nyaninja.mission.v1:"+item.id+":confirmed")===missionId
  ));
 }catch{return false;}
}
let activeMissionId=(()=>{try{
 const prior=localStorage.getItem(missionStorageKey),confirmed=localStorage.getItem(missionConfirmationKey);
 // A ?mission= deep link must belong to this project. A leftover Mission id from another
 // game in the same conversation must never be written onto the newly opened project.
 // A ?projectId= link can arrive before that project's key is stored. Keep its
 // Mission on the URL and do not write it onto the browser's current project.
 const requestedProjectPending=Boolean(requestedStartupProjectId&&requestedStartupProjectId!==projectId);
 if(!requestedProjectPending&&requestedStartupMissionId&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestedStartupMissionId)&&!missionBoundToOtherProject(requestedStartupMissionId)){
  localStorage.setItem(missionStorageKey,requestedStartupMissionId);
  localStorage.setItem(missionConfirmationKey,requestedStartupMissionId);
  return requestedStartupMissionId;
 }
 if(requestedStartupMissionId&&!requestedProjectPending)setMissionLocation(null);
 // A bare URL is the landing page; retain saved history without opening it.
 if(prior&&confirmed!==prior){localStorage.removeItem(missionStorageKey);localStorage.removeItem(missionConfirmationKey);}
}catch{}return null;})();
/** A paid model run always belongs to a real Mission, including the first chat turn
 * and owner-triggered preview inspections that can happen before the composer is used. */
function ensureActiveMissionId(){
 if(activeMissionId&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(activeMissionId))return activeMissionId;
 // A send from the start screen with no open Mission is a new chat. Resume the
 // confirmed Mission only while that conversation is already open, or after an
 // explicit "Fortsätt uppdraget" / saved-chat open that sets activeMissionId.
 if(!startScreenActive()){
  try{
   const confirmed=localStorage.getItem(missionConfirmationKey);
   if(confirmed&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(confirmed)&&!missionBoundToOtherProject(confirmed)){
    activeMissionId=confirmed;setMissionLocation(activeMissionId);announceMissionReplayContext();
    try{localStorage.setItem(missionStorageKey,activeMissionId);}catch{}
    return activeMissionId;
   }
  }catch{}
 }
 const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);
 activeMissionId=crypto.randomUUID?crypto.randomUUID():[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
 try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.removeItem(missionConfirmationKey);}catch{}
 announceMissionReplayContext();
 return activeMissionId;
}
function announceMissionReplayContext(){
 window.dispatchEvent(new CustomEvent("nyaninja:mission-replay-context",{detail:{missionId:activeMissionId||null}}));
}
document.addEventListener("DOMContentLoaded",announceMissionReplayContext,{once:true});
window.addEventListener("nyaninja:mission-replay-request",async event=>{
 const missionId=event.detail?.missionId;
 if(typeof missionId!=="string"||missionId!==activeMissionId||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId))return;
 const path="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(missionId)+"/replay?limit=600";
 try{
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  const payload=await response.json();
  window.dispatchEvent(new CustomEvent("nyaninja:mission-replay-snapshot",{detail:{missionId,payload}}));
 }catch{
  window.dispatchEvent(new CustomEvent("nyaninja:mission-replay-snapshot",{detail:{missionId,payload:{ok:false,error:"MISSION_REPLAY_NETWORK_FAILED"}}}));
 }
});
function toast(message){const el=$("#toast");el.textContent=message;el.classList.add("show");clearTimeout(timer);timer=setTimeout(()=>el.classList.remove("show"),2400)}
const chatHistory=[];
let pendingScreenshot=null,attachmentGeneration=0;
let activeChatController=null;
function normalizeChatSpacing(value){
 const parts=String(value??"").split(/(~~~[\s\S]*?(?:~~~|$)|```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|https?:\/\/[^\s<>()]+)/gi);
 return parts.map(part=>/^(?:~~~|```|`|https?:\/\/)/i.test(part)?part:
  part.replace(/([.!?])(?=[A-ZÅÄÖ])/g,"$1 ").replace(/([,;:])(?=[A-ZÅÄÖ])/g,"$1 ")).join("");
}
/* While NyaNinja writes, coalesce deltas without simulating a typing delay.
 * A trailing [[förslag: …]] line from the model is never shown as text. */
function appendDraft(body,value){
 // A network boundary can split a URL or identifier. Preserve the bytes
 // until the Markdown-aware spacing pass, even for "object." + "Name".
 body._raw=(body._raw||"")+String(value??"");body.classList.add("is-draft");
 if(!Number.isFinite(body._shown))body._shown=0;
 if(body._frame||body._renderTimer)return;
 // Coalesce provider token bursts. Rebuilding the complete Markdown tree on every
 // animation frame causes visible layout churn; a short cadence keeps the stream calm.
 const tick=()=>{
  body._frame=0;if(!body.classList.contains("is-draft"))return;
  const raw=body._raw||"";
  if(body._shown>=raw.length)return;
  body._shown=raw.length;
  renderChatMarkdown(body,draftText(raw));
  followChat();
  if(body._shown<(body._raw||"").length)schedule();
 };
 const schedule=()=>{
  if(body._frame||body._renderTimer||!body.classList.contains("is-draft"))return;
  // Show the first available text immediately; coalesce later bursts.
  if(body._shown===0){body._frame=requestAnimationFrame(tick);return;}
  body._renderTimer=setTimeout(()=>{
   body._renderTimer=0;
   body._frame=requestAnimationFrame(tick);
  },64);
 };
 schedule();
}
function draftText(raw){
 // Do not expose unfinished inline Markdown delimiters or half-written links.
 // Final reconciliation still renders the complete provider response.
 const text=raw.replace(/\n?[ \t]*\[\[[^\]\n]*\]?\]?[ \t]*$/u,"");
 const lineStart=text.lastIndexOf("\n")+1,tail=text.slice(lineStart);
 const fences=text.slice(0,lineStart).match(/^\s*(?:```|~~~)/gm)||[];
 if(fences.length%2===1)return normalizeChatSpacing(text);
 const pending=tail.match(/(?:!?)\[[^\]\n]*(?:\]\([^\n)]*)?$/u);
 if(pending)return normalizeChatSpacing(text.slice(0,lineStart+pending.index));
 return normalizeChatSpacing(text);
}
/** Plain text for the body (notices, failures): never a stale draft or Markdown. */
function setPlainBody(body,text){if(body._renderTimer)clearTimeout(body._renderTimer);if(body._frame)cancelAnimationFrame(body._frame);body._renderTimer=0;body._frame=0;body._raw="";body._shown=0;body._markdown=undefined;body.classList.remove("is-draft","markdown");body.textContent=text;}
// Safe Markdown: built only from DOM nodes and textContent, never innerHTML. Links are limited to http(s).
function safeChatHref(raw){
 const text=String(raw||"").trim();
 // The one relative link allowed: this project's own asset-pack downloads.
 if(text.startsWith("/v1/projects/"+projectId+"/asset-packs/")&&!text.includes(".."))return new URL(text,location.origin).href;
 try{const url=new URL(text);return ["http:","https:"].includes(url.protocol)?url.href:null;}catch{return null;}
}
function safeChatImageHref(raw){
 const href=safeChatHref(raw);if(!href)return null;
 try{const url=new URL(href,location.origin);return url.origin===location.origin||(url.protocol==="https:"&&url.hostname==="upload.wikimedia.org")?url.href:null;}catch{return null;}
}
function appendInlineMarkdown(parent,text){
 const source=String(text??"");
 const pattern=/(\x60[^\x60\n]+\x60)|!\[([^\]\n]{1,300})\]\((https:\/\/[^\s)]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|\[([^\]\n]{1,300})\]\(((?:[^()\s]|\([^()\s]{0,200}\)){1,2000})\)|(?<![\p{L}\p{N}*])\*([^*\n]+?)\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]])/gu;
 let last=0;
 for(const match of source.matchAll(pattern)){
  if(match.index>last)parent.append(source.slice(last,match.index));
  last=match.index+match[0].length;
  if(match[1]){const code=document.createElement("code");code.textContent=match[1].slice(1,-1);parent.append(code);}
  else if(match[2]){
   const href=safeChatImageHref(match[3]);
   if(href){
    const figure=document.createElement("span");figure.className="chat-inline-image";
    const img=document.createElement("img");img.src=href;img.alt=match[2];img.loading="lazy";img.decoding="async";img.referrerPolicy="no-referrer";
    img.addEventListener("error",()=>{img.hidden=true;figure.classList.add("image-unavailable");caption.textContent=match[2]+" · Bilden kunde inte laddas";},{once:true});
    figure.append(img);
    const caption=document.createElement("span");caption.className="chat-image-caption";caption.textContent=match[2];figure.append(caption);
    parent.append(figure);
   }else parent.append(match[2]);
  }
  else if(match[4]||match[5]){const strong=document.createElement("strong");appendInlineMarkdown(strong,match[4]||match[5]);parent.append(strong);}
  else if(match[6]){
   const href=safeChatHref(match[7]);
   if(href){const a=document.createElement("a");a.href=href;a.target="_blank";a.rel="noopener noreferrer";appendInlineMarkdown(a,match[6]);parent.append(a);}
   else parent.append(match[6]);
  }
  else if(match[8]||match[9]){const em=document.createElement("em");appendInlineMarkdown(em,match[8]||match[9]);parent.append(em);}
  else if(match[10]){
   const href=safeChatHref(match[10]);
   if(href){const a=document.createElement("a");a.href=href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=match[10];parent.append(a);}
   else parent.append(match[10]);
  }
 }
 if(last<source.length)parent.append(source.slice(last));
}
function splitMarkdownRow(line){
 return line.trim().replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/).map(cell=>cell.trim().replace(/\\\|/g,"|"));
}
// Only skip blocks closed by a blank line outside a fence. The tail may
// still turn into a table, list, link or preview on the next provider delta.
function renderChatMarkdown(container,text){
 const raw=String(text??"");
 const draft=container.classList.contains("is-draft");
 const resume=draft&&container._markdown&&raw.startsWith(container._markdown)?container._stable:null;
 const buffer=document.createElement("div");
 if(draft)buffer.classList.add("is-draft");
 const stable=parseChatBlocks(buffer,raw,resume);
 container._markdown=raw;
 container._stable=draft?stable:null;
 container.classList.add("markdown");
 let current=container.childNodes[resume?.count??0];
 for(const next of Array.from(buffer.children)){
  if(!current){container.append(next);continue;}
  const after=current.nextSibling;
  if(current.matches?.(".code-block")&&next.matches(".code-block")&&current.dataset.language===next.dataset.language){
   const code=current.querySelector("code"),source=next.querySelector("code").textContent;
   if(code.firstChild&&source.startsWith(code.textContent))code.firstChild.appendData(source.slice(code.textContent.length));
   else code.textContent=source;
  }else if(current.matches?.(".visual-cards")&&next.matches(".visual-cards")&&current._visualSource===next._visualSource){
   // Preserve loaded or failed media and focus across streaming and final reconciliation.
  }else if(!current.isEqualNode(next)){
   // Preserve the text node under a selection as ordinary prose grows.
   if(current.nodeName==="P"&&next.nodeName==="P"&&current.childNodes.length===1&&next.childNodes.length===1&&
      current.firstChild.nodeType===Node.TEXT_NODE&&next.firstChild.nodeType===Node.TEXT_NODE&&next.textContent.startsWith(current.textContent)){
    current.firstChild.appendData(next.textContent.slice(current.textContent.length));
   }else current.replaceWith(next);
  }
  current=after;
 }
 while(current){const after=current.nextSibling;current.remove();current=after;}
}
function parseChatBlocks(container,text,resume){
 const raw=String(text??"");

 const lines=raw.replace(/\r\n?/g,"\n").split("\n");
 let i=resume?.line??0,paragraph=[],stable=resume;
 const flush=()=>{if(!paragraph.length)return;const p=document.createElement("p");paragraph.forEach((line,index)=>{if(index){const previous=paragraph[index-1];if(/(?: {2}|\\)$/.test(previous))p.append(document.createElement("br"));else p.append(" ");}appendInlineMarkdown(p,line.replace(/(?: {2}|\\)$/,""));});container.append(p);paragraph=[];};
 const isTableSeparator=line=>/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line||"");
 while(i<lines.length){
  const line=lines[i];
  const fence=/^\s*(```|~~~)\s*([\w+-]{0,30})\s*$/.exec(line);
  if(fence){
   flush();const body=[];i++;let closed=false;
   while(i<lines.length&&!new RegExp("^\\s*"+fence[1]+"\\s*$").test(lines[i])){body.push(lines[i]);i++;}
   if(i<lines.length){closed=true;i++;}
   const source=body.join("\n"),language=String(fence[2]||"").toLowerCase();
   if(!closed&&language==="visual-cards"&&container.classList.contains("is-draft")){
    const pending=document.createElement("p");pending.className="visual-cards-pending";pending.setAttribute("role","status");pending.textContent="Förbereder visuellt svar…";container.append(pending);continue;
   }
   if(closed&&language==="visual-cards"&&source.length<=12000){
    let items=null;try{items=JSON.parse(source);}catch{}
    if(Array.isArray(items)&&items.length>0&&items.length<=6&&items.every(item=>item&&typeof item.title==="string"&&item.title.trim().length>0&&item.title.length<=120&&typeof item.description==="string"&&item.description.trim().length>0&&item.description.length<=600)){
     const group=document.createElement("section");group.className="visual-cards";group._visualSource=source;group.setAttribute("aria-label","Visuellt svar");
     for(const item of items){
      const card=document.createElement("article");card.className="visual-card";
      const href=typeof item.image==="string"&&typeof item.source==="string"&&safeChatHref(item.source)&&typeof item.credit==="string"&&item.credit.trim()?safeChatImageHref(item.image):null;
      if(href){const img=document.createElement("img");img.alt=typeof item.alt==="string"?item.alt.slice(0,300):item.title;img.loading="lazy";img.decoding="async";img.referrerPolicy="no-referrer";img.addEventListener("error",()=>{img.hidden=true;},{once:true});img.src=href;card.append(img);}
      const content=document.createElement("div");content.className="visual-card-content";
      const title=document.createElement("strong");title.textContent=item.title.trim();
      const description=document.createElement("p");description.textContent=item.description;content.append(title,description);
      const link=typeof item.source==="string"?safeChatHref(item.source):null;
      if(link){const a=document.createElement("a");a.href=link;a.target="_blank";a.rel="noopener noreferrer";a.textContent=typeof item.credit==="string"?item.credit.slice(0,200):"Källa";content.append(a);}
      card.append(content);group.append(card);
     }
     container.append(group);continue;
    }
   }
   if(closed&&["html","htm","html-preview"].includes(language)&&source.length<=48000){createHtmlPreview(container,source,{draft:container.classList.contains("is-draft")});continue;}
   const block=document.createElement("div"),bar=document.createElement("div");
   block.className="code-block";block.dataset.language=language;
   bar.className="code-bar";
   const label=document.createElement("span");label.textContent=language||"Kod";
   const wrap=document.createElement("button");wrap.type="button";wrap.textContent="Radbryt";
   wrap.setAttribute("aria-pressed","false");
   wrap.addEventListener("click",()=>wrap.setAttribute("aria-pressed",String(block.classList.toggle("wrap-lines"))));
   const pre=document.createElement("pre"),code=document.createElement("code");
   pre.tabIndex=0;
   if(fence[2])code.dataset.language=fence[2];code.textContent=source;pre.append(code);
   const copy=document.createElement("button");copy.type="button";copy.className="code-copy";copy.textContent="Kopiera";
   copy.addEventListener("click",()=>copyText(code.textContent,copy));
   bar.append(label,wrap,copy);block.append(bar,pre);container.append(block);continue;
  }
  if(!line.trim()){
   flush();i++;
   if(i<lines.length)stable={line:i,count:(resume?.count??0)+container.childElementCount};
   continue;
  }
  const heading=/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if(heading){flush();const level=Math.min(4,heading[1].length+1),h=document.createElement("h"+level);appendInlineMarkdown(h,heading[2]);container.append(h);i++;continue;}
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
   if(container.classList.contains("is-draft"))quote.classList.add("is-draft");
   renderChatMarkdown(quote,inner.join("\n"));delete quote._markdown;quote.classList.remove("markdown","is-draft");container.append(quote);continue;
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
 return stable;
}
function createHtmlPreview(container,source,{draft=false}={}){
 const card=document.createElement("section");card.className="html-preview-card";
 const head=document.createElement("header");head.className="html-preview-head";
 const identity=document.createElement("div");identity.className="html-preview-identity";
 const eyebrow=document.createElement("span");eyebrow.className="html-preview-eyebrow";eyebrow.textContent="HTML · FÖRHANDSVISNING";
 const title=document.createElement("strong");title.className="html-preview-title";title.textContent="Designförslag";identity.append(eyebrow,title);
 const actions=document.createElement("div");actions.className="html-preview-actions";
 const toggle=document.createElement("button");toggle.type="button";toggle.className="html-preview-code-toggle";toggle.textContent="Visa kod";toggle.setAttribute("aria-expanded","false");
 actions.append(toggle);head.append(identity,actions);
 const frameWrap=document.createElement("div");frameWrap.className="html-preview-frame-wrap";
 if(draft){const pending=document.createElement("div");pending.className="html-preview-pending";pending.textContent="Förbereder visuell förhandsvisning…";frameWrap.append(pending);}
 else{
  const frame=document.createElement("iframe");frame.className="html-preview-frame";frame.title="Isolerad HTML-designförhandsvisning";frame.setAttribute("sandbox","allow-scripts");frame.setAttribute("referrerpolicy","no-referrer");frame.setAttribute("loading","lazy");
  const policy="default-src 'none'; script-src 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com; img-src data: blob: https:; style-src 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://fonts.googleapis.com; font-src data: https://fonts.gstatic.com; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; media-src 'none'";
  const safeSource=String(source).slice(0,48000);
  frame.srcdoc='<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{min-height:100%;background:#f5f6f8}body{box-sizing:border-box;min-height:100vh;margin:0;padding:0;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}*,*::before,*::after{box-sizing:border-box}img{max-width:100%}</style></head><body>'+safeSource+'</body></html>';
  frameWrap.append(frame);
 }
 const codePanel=document.createElement("div");codePanel.className="html-preview-source";codePanel.hidden=true;
 const pre=document.createElement("pre"),code=document.createElement("code");code.textContent=source;pre.append(code);codePanel.append(pre);
 toggle.addEventListener("click",()=>{const open=codePanel.hidden;codePanel.hidden=!open;toggle.textContent=open?"Dölj kod":"Visa kod";toggle.setAttribute("aria-expanded",String(open));});
 const copy=document.createElement("button");copy.type="button";copy.className="html-preview-copy";copy.textContent="Kopiera HTML";copy.addEventListener("click",()=>copyText(source,copy));
 actions.append(copy);card.append(head,frameWrap,codePanel);container.append(card);
}
function chatBodyText(body){return typeof body?._markdown==="string"?body._markdown:String(body?.textContent||"");}
/* ── Turn view ────────────────────────────────────────────────────────────────
 * Each assistant turn reads like a conversation, not a dashboard. What NyaNinja says while it works is
 * written into the turn as it goes; the steps between those sentences form a group. A working group is one
 * quiet line (what it does right now and for how long) with its real steps listed under it; a finished
 * group folds into one grey summary ("Sökte på webben, läste 2 sidor ›") that opens to show every step.
 * The plan lives in "Förlopp" on the stage. Plumbing (journal writes, memory loads, model hand-offs)
 * never reaches the person. */
let activeTurn=null,turnTicker=null;
function formatClock(ms){const s=Math.max(0,Math.floor(ms/1000));return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");}
function formatDuration(ms){const s=Math.max(1,Math.round(ms/1000));if(s<60)return s+" s";const m=Math.floor(s/60),r=s%60;return m+" min"+(r?" "+r+" s":"");}
/* The transcript follows new content only while you are at the bottom; otherwise a quiet button offers the way back. */
function followChat(force=false){
 const log=$("#chatLog");
 if(force||log._pinned!==false){
  if(force)log._pinned=true;
  if(log._followFrame)return;
  log._followFrame=requestAnimationFrame(()=>{
   log._followFrame=0;
   if(log._pinned!==false){log.scrollTop=log.scrollHeight;$("#jumpToLatest").hidden=true;}
  });
 }
 else $("#jumpToLatest").hidden=false;
}
$("#chatLog").addEventListener("scroll",()=>{const log=$("#chatLog");log._pinned=log.scrollHeight-log.scrollTop-log.clientHeight<96;if(log._pinned)$("#jumpToLatest").hidden=true;},{passive:true});
const SVG_NS="http://www.w3.org/2000/svg";
function chatIcon(paths){const svg=document.createElementNS(SVG_NS,"svg");svg.setAttribute("viewBox","0 0 16 16");svg.setAttribute("aria-hidden","true");for(const d of paths){const path=document.createElementNS(SVG_NS,"path");path.setAttribute("d",d);svg.append(path);}return svg;}
const ICONS={copy:["M5.5 5.5h7v7h-7z","M3.5 10.5v-7h7"],retry:["M12.8 6.2A5 5 0 1 0 13 9.5","M13 3v3.4H9.6"],edit:["M3 13l.6-2.6 7-7 2 2-7 7z","M9.6 4.4l2 2"],check:["M3.5 8.4 6.4 11.3 12.5 4.8"],trash:["M3 4.5h10","M6.3 4.5V3h3.4v1.5","M4.6 4.5l.7 8.5h5.4l.7-8.5"]};
async function copyText(text,button){
 try{await navigator.clipboard.writeText(String(text||""));
  if(button){
   const label=button.classList.contains("code-copy")?"Kopiera":null;
   clearTimeout(button._copiedTimer);
   button.dataset.copied="true";if(label)button.textContent="Kopierat";
   button._copiedTimer=setTimeout(()=>{delete button.dataset.copied;if(label)button.textContent=label;},1400);
  }else toast("Kopierat");
 }catch{toast("Kunde inte kopiera");}
}
function iconButton(className,label,icon,onClick){
 const button=document.createElement("button");button.type="button";button.className=className;button.title=label;button.setAttribute("aria-label",label);
 button.append(chatIcon(ICONS[icon]));button.addEventListener("click",onClick);return button;
}
function createTurn(item,{live=true}={}){
 const turn={item,groups:[],open:[],count:0,startedAt:live?Date.now():null,endedAt:null,signalAt:null,progressAt:null,state:live?"working":"restored",planDone:0,planTotal:0,game:false};
 const planCard=document.createElement("section");planCard.className="mission-plan-card";planCard.hidden=true;planCard.setAttribute("aria-label","Uppgiftsplan");
 const planHead=document.createElement("div");planHead.className="mission-plan-head";
 const planEyebrow=document.createElement("span");planEyebrow.className="mission-plan-eyebrow";planEyebrow.textContent="Uppgifter";
 const planCount=document.createElement("span");planCount.className="mission-plan-count";planCount.textContent="0 av 0 klara";
 const planTrack=document.createElement("span");planTrack.className="mission-plan-track";planTrack.setAttribute("role","progressbar");planTrack.setAttribute("aria-label","Slutförda uppgifter");planTrack.setAttribute("aria-valuemin","0");planTrack.setAttribute("aria-valuemax","0");planTrack.setAttribute("aria-valuenow","0");
 const planFill=document.createElement("span");planFill.className="mission-plan-fill";planTrack.append(planFill);
 const planToggle=document.createElement("button");planToggle.type="button";planToggle.className="mission-plan-toggle";planToggle.textContent="Visa alla";planToggle.setAttribute("aria-expanded","false");
 planToggle.addEventListener("click",()=>{turn.planExpanded=!turn.planExpanded;planToggle.setAttribute("aria-expanded",String(turn.planExpanded));planToggle.textContent=turn.planExpanded?"Visa färre":"Visa alla";for(const li of turn.plan.children)li.hidden=!turn.planExpanded&&!["in_progress","blocked"].includes(li.dataset.status);});
 const planMeta=document.createElement("div");planMeta.className="mission-plan-meta";planMeta.append(planCount,planToggle);
 planHead.append(planEyebrow,planMeta);planCard.append(planHead,planTrack);
 const plan=document.createElement("ol");plan.className="turn-plan";plan.hidden=true;plan.setAttribute("aria-label","Plan");planCard.append(plan);
 const next=document.createElement("p");next.className="turn-plan-next";next.hidden=true;planCard.append(next);
 Object.assign(turn,{plan,planCard,planCount,planFill,planTrack,next,planToggle,planExpanded:false});
 item._turn=turn;
 newTurnGroup(turn);
 if(live){
  setTurnLive(turn,"Tänker");activeTurn=turn;renderTurnMeta(turn);
  clearInterval(turnTicker);turnTicker=setInterval(()=>{if(activeTurn){renderTurnMeta(activeTurn);maybePollJournalProgress(activeTurn);}else{clearInterval(turnTicker);turnTicker=null;}},1000);
 }
 return turn;
}
/** A new group of steps. The previous one folds into its summary line. */
function newTurnGroup(turn,{before=null}={}){
 const work=document.createElement("details");work.className="turn-work";work.dataset.state=turn.state==="restored"?"restored":"working";
 const summary=document.createElement("summary"),dot=document.createElement("span"),label=document.createElement("span"),meta=document.createElement("span");
 dot.className="turn-dot";dot.setAttribute("aria-hidden","true");label.className="turn-label";meta.className="turn-meta";
 // The line changes every few seconds; screen readers hear the final state, not each tick.
 summary.setAttribute("aria-live","off");summary.append(dot,label,meta);
 const panel=document.createElement("div");panel.className="turn-panel";
 const steps=document.createElement("ol");steps.className="turn-steps";steps.setAttribute("aria-label","Steg");
 panel.append(steps);work.append(summary,panel);
 turn.item.insertBefore(work,before||turn.item.querySelector(".message-body"));
 work.after(turn.planCard);
 const previous=turn.work;
 if(previous)settleTurnGroup(previous,"done");
 Object.assign(turn,{work,label,meta,panel,steps});turn.groups.push(work);
 // Keep the live feed a single readable status line by default. The owner can
 // expand its real steps at any time; never auto-close an actively opened group.
 // Finished groups still fold on settlement as before.
 return work;
}
function settleTurnGroup(work,state){
 // A settled group with failed steps is not a successful group.
 const failed=work.querySelector('.turn-step[data-state="failed"]');
 work.dataset.state=state==="done"&&failed?"warning":state;work.open=false;
 const label=work.querySelector(".turn-label"),meta=work.querySelector(".turn-meta");
 label.textContent=groupSummary(work)||label.textContent;work.title=label.textContent;meta.textContent="";
}
/* One plain sentence for a group of steps, the way a person would say what was done. */
const STEP_KINDS=[
 ["search",li=>/^(search_web|x_search)$/.test(li._toolName||"")||li._group==="web_search",(n,one)=>n===1?(one?._subject?"sökte efter "+one._subject:"sökte på webben"):"sökte "+n+" gånger"],
 ["read",li=>/^(web_read|browser_read)$/.test(li._toolName||""),(n,one)=>n===1?"läste "+(one?._subject||"en sida"):"läste "+n+" sidor"],
 ["browse",li=>/^browser_/.test(li._toolName||"")||li._group==="browser",()=>"använde webbläsaren"],
 ["inspect",li=>/^(workspace_(list_files|read_file|search|analyze)|game_inspect_project)/.test(li._toolName||""),n=>n===1?"tittade i projektet":"tittade i projektet "+n+" gånger"],
 ["write",li=>/^workspace_(write|edit|apply|append|delete|restore)/.test(li._toolName||"")||li._group==="write",n=>n===1?"ändrade en fil":"ändrade "+n+" filer"],
 ["art",li=>/^asset:/.test(li._group||"")||/^game_asset/.test(li._toolName||""),n=>n===1?"ritade en bild":"ritade "+n+" bilder"],
 ["math",li=>/^slot_/.test(li._toolName||""),()=>"räknade på matematiken"],
 ["setup",li=>/^game_(install|register|save)|^web_scaffold/.test(li._toolName||""),n=>n===1?"satte upp spelkoden":"satte upp spelkoden i "+n+" steg"],
 ["build",li=>/^stage:/.test(li._group||"")||li._toolName==="project_build"||li._group==="build",()=>"byggde projektet"],
 ["test",li=>li._group==="gameplay"||/^gameplay_/.test(li._toolName||""),()=>"speltestade"],
 ["github",li=>/^github_/.test(li._toolName||"")||/^product_source_/.test(li._toolName||""),n=>n===1?"läste GitHub-källkod":"läste GitHub-källkod "+n+" gånger"],
 ["terminal",li=>li._toolName==="terminal_exec"||li._group==="terminal",(n,one)=>{const count=one?._terminalCount||n;return count===1?"körde ett kommando":"körde "+count+" kommandon";}],
 ["memory",li=>li._toolName==="project_memory"||li._group==="memory",()=>"uppdaterade projektminnet"]
];
function groupSummary(work){
 const items=[...work.querySelectorAll(".turn-step")];
 if(!items.length)return "";
 if(items.length===1){
  const kind=STEP_KINDS.find(([,match])=>match(items[0]));
  const text=kind?sentence(kind[2](1,items[0])):(items[0]._text||items[0].textContent);
  return items[0].dataset.state==="failed"?text+" · misslyckades":text;
 }
 const counts=new Map(),first=new Map();let other=0,failed=0;
 for(const li of items){
  if(li.dataset.state==="failed")failed++;
  const kind=STEP_KINDS.find(([,match])=>match(li));
  if(kind){counts.set(kind[0],(counts.get(kind[0])||0)+1);if(!first.has(kind[0]))first.set(kind[0],li);}else other++;
 }
 const parts=STEP_KINDS.filter(([id])=>counts.has(id)).map(([id,,say])=>say(counts.get(id),first.get(id)));
 if(other)parts.push(other===1?"ett steg till":other+" steg till");
 const text=sentence(parts.join(", "));
 return failed?text+" · "+failed+" misslyckades":text;
}
/* ── Förlopp ─────────────────────────────────────────────────────────────────
 * The open conversation's plan and what it has used so far, on the stage beside the chat (on wide
 * screens the plan is shown only here; smaller screens keep it inside the working step group). */
const progress={plan:null,used:new Set(),shot:null,caption:"",budgetUsd:null,costUsd:0,reservedUsd:0,uncertainUsd:0,remainingUsd:null,sources:[],browserSteps:[]};
const USED_LABELS={math:"Slotmatematik",setup:"Spelkod",search:"Webbsökning",read:"Webbsidor",browse:"Webbläsare",inspect:"Projektfiler",github:"GitHub-källkod",write:"Kodändringar",art:"Grafik",build:"Bygge",test:"Speltest",terminal:"Terminal",memory:"Projektminne"};
function noteStepUsed(li){
 const kind=STEP_KINDS.find(([,match])=>match(li));
 if(kind&&!progress.used.has(kind[0])){progress.used.add(kind[0]);renderProgressPanel();}
}
function resetProgress(){progress.plan=null;progress.used.clear();progress.shot=null;progress.caption="";progress.budgetUsd=null;progress.costUsd=0;progress.reservedUsd=0;progress.uncertainUsd=0;progress.remainingUsd=null;progress.sources=[];progress.browserSteps=[];renderProgressPanel();}
function applyMissionBudget(budget){
 if(!budget||typeof budget!=="object")return;
 if(Number.isSafeInteger(budget.budgetMicroUsd))progress.budgetUsd=budget.budgetMicroUsd/1e6;
 if(Number.isSafeInteger(budget.spentMicroUsd))progress.costUsd=budget.spentMicroUsd/1e6;
 if(Number.isSafeInteger(budget.reservedMicroUsd))progress.reservedUsd=budget.reservedMicroUsd/1e6;
 if(Number.isSafeInteger(budget.uncertainSpentMicroUsd))progress.uncertainUsd=budget.uncertainSpentMicroUsd/1e6;
 if(Number.isSafeInteger(budget.remainingMicroUsd))progress.remainingUsd=budget.remainingMicroUsd/1e6;
 renderProgressPanel();
}
function displayedRemainingUsd(snapshotRemaining=progress.remainingUsd,budgetUsd=progress.budgetUsd,costUsd=progress.costUsd,reservedUsd=progress.reservedUsd){
 const spent=(Number.isFinite(costUsd)?costUsd:0)+(Number.isFinite(reservedUsd)?reservedUsd:0);
 const fromBudget=Number.isFinite(budgetUsd)?budgetUsd-spent:null;
 if(!Number.isFinite(snapshotRemaining)&&!Number.isFinite(fromBudget))return null;
 const remaining=Number.isFinite(snapshotRemaining)?Math.min(snapshotRemaining,Number.isFinite(fromBudget)?fromBudget:snapshotRemaining):fromBudget;
 return Math.max(0,remaining);
}
function selectedAuthorizeMissionCostUsd(){
 const value=Number($("#missionBudgetSelect")?.value);
 return value===5?5:null;
}
function renderProgressPanel(){
 const panel=$("#progressPanel");if(!panel)return;
 const hasPlan=Boolean(progress.plan?.steps?.length),used=[...progress.used];
 const hasLive=Boolean(progress.shot),hasBrowser=progress.browserSteps.length>0,hasSources=progress.sources.length>0,hasCost=progress.costUsd>0||progress.reservedUsd>0||progress.uncertainUsd>0||Number.isFinite(progress.remainingUsd)||Number.isFinite(progress.budgetUsd);
 panel.hidden=!hasPlan&&!used.length&&!hasLive&&!hasBrowser&&!hasSources&&!hasCost;
 workspacePanel.setProgressAvailable(!panel.hidden);
 $("#gameRoom").classList.toggle("has-progress",!panel.hidden);
 // A plan is not a reason to move the chat: it stays inline in the turn, Studio just gets a dot.
 if(hasPlan)studioHasQuietNews();
 else if(hasLive)studioHasQuietNews();
 else if($("#studioEmpty"))$("#studioEmpty").hidden=studioHasContent();
 $("#progressLiveSection").hidden=!hasLive;
 if(hasLive){$("#progressLiveShot").hidden=false;$("#progressLiveShot").src=progress.shot;$("#progressLiveCaption").textContent=progress.caption||"Senaste skärmbilden";}
 else {$("#progressLiveShot").removeAttribute("src");$("#progressLiveShot").hidden=true;$("#progressLiveCaption").textContent="";}
 const cost=$("#progressCost");cost.hidden=!hasCost;cost.textContent=hasCost?["Uppdragsbudget "+(Number.isFinite(progress.budgetUsd)?"$"+progress.budgetUsd.toFixed(2):"Okänt"),"förbrukat $"+progress.costUsd.toFixed(4),progress.reservedUsd>0?"reserverat $"+progress.reservedUsd.toFixed(4):null,progress.uncertainUsd>0?"osäkert $"+progress.uncertainUsd.toFixed(4):null,"kvar "+(Number.isFinite(displayedRemainingUsd())?"$"+displayedRemainingUsd().toFixed(4):"Okänt")].filter(Boolean).join(" · "):"";
 $("#progressPlanSection").hidden=!hasPlan;
 if(hasPlan){
  $("#progressSteps").replaceChildren(...progress.plan.steps);
  const next=$("#progressNext");next.textContent=progress.plan.next?"Nästa: "+progress.plan.next.slice(0,300):"";next.hidden=!progress.plan.next;
 }
 $("#progressBrowserSection").hidden=!hasBrowser;
 if(hasBrowser)$("#progressBrowserSteps").replaceChildren(...progress.browserSteps.map(step=>{
  const li=document.createElement("li");
  if(step.url){const a=document.createElement("a");a.href=step.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=step.text;li.append(a);}
  else li.textContent=step.text;
  if(step.errorCode){const code=document.createElement("span");code.className="progress-error";code.textContent=" · "+step.errorCode;li.append(code);}
  return li;
 }));
 $("#progressSourcesSection").hidden=!hasSources;
 if(hasSources)$("#progressSources").replaceChildren(...progress.sources.map(source=>{
  const li=document.createElement("li");const a=document.createElement("a");a.href=source.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent=source.title||source.url;li.append(a);return li;
 }));
 $("#progressUsedSection").hidden=!used.length;
 $("#progressUsed").replaceChildren(...used.map(kind=>{const li=document.createElement("li");li.dataset.kind=kind;li.textContent=USED_LABELS[kind];return li;}));
}
/** What NyaNinja wrote before it moved on becomes part of the turn, and the next steps start a new group. */
function freezeNarration(turn){
 const body=turn.item.querySelector(".message-body");
 const text=String(body?._raw||"").replace(/\n?[ \t]*\[\[[^\]\n]*\]?\]?[ \t]*$/u,"").trim();
 if(!text)return;
 const narrationKey=text.normalize("NFC").replace(/\s+/gu," ").trim();
 const duplicate=turn.lastFrozenNarration===narrationKey;
 const note=duplicate?null:document.createElement("div");
 if(note){note.className="turn-narration message-body markdown";renderChatMarkdown(note,text);delete note._markdown;note.classList.remove("message-body");}
 if(body._renderTimer)clearTimeout(body._renderTimer);cancelAnimationFrame(body._frame);body._renderTimer=0;body._frame=0;body._raw="";body._shown=0;body._markdown=undefined;body._stable=null;body.classList.remove("is-draft","markdown");body.replaceChildren();
 if(duplicate)return;
 turn.lastFrozenNarration=narrationKey;
 if(!turn.steps.children.length){turn.item.insertBefore(note,turn.work);return;}
 turn.item.insertBefore(note,body);
 newTurnGroup(turn);
}
function setTurnLive(turn,text){if(turn&&text){turn.label.textContent=text;turn.work.title=text;}}
// Heartbeats prove the connection is alive, not that useful work has advanced.
function noteTurnSignal(item){const turn=item?._turn;if(turn&&turn.state==="working"){turn.signalAt=Date.now();stopJournalFallback();renderTurnMeta(turn);}}
function noteTurnProgress(item){const turn=item?._turn;if(turn&&turn.state==="working"){turn.signalAt=Date.now();turn.progressAt=turn.signalAt;stopJournalFallback();renderTurnMeta(turn);}}
function setTurnClockPaused(turn,paused,now=Date.now()){
 if(!turn)return;
 if(paused){if(!Number.isFinite(turn.pauseStartedAt))turn.pauseStartedAt=now;}
 else if(Number.isFinite(turn.pauseStartedAt)){
  turn.pausedMs=(turn.pausedMs||0)+Math.max(0,now-turn.pauseStartedAt);delete turn.pauseStartedAt;
 }
}
function activeTurnElapsedMs(turn,now=Date.now()){
 const currentPause=Number.isFinite(turn?.pauseStartedAt)?Math.max(0,now-turn.pauseStartedAt):0;
 return Math.max(0,now-(turn?.startedAt||now)-(turn?.pausedMs||0)-currentPause);
}
function renderTurnMeta(turn){
 const parts=[],now=Date.now(),elapsed=activeTurnElapsedMs(turn,now);
 const silent=turn.state==="working"?now-(turn.signalAt||turn.startedAt||now):0;
 const idle=turn.state==="working"?now-(turn.progressAt||turn.startedAt||now):0;
 const stale=silent>35_000,quiet=!stale&&idle>25_000;
 const journal=journalFallback&&journalFallback.missionId===activeMissionId?journalFallback.classified:null;
 turn.work.dataset.signal=stale?"stale":quiet?"quiet":"ok";
 if(journal?.connectionLabel){
  parts.push(journal.connectionLabel);
  if(journal.label)parts.push(journal.label);
  if(Number.isFinite(journal.ageMs))parts.push("senaste serverhändelse för "+Math.round(journal.ageMs/1000)+" s sedan");
 }else if(stale)parts.push("Ingen anslutningssignal på "+Math.round(silent/1000)+" s");
 else if(quiet)parts.push("Inget nytt arbetssteg på "+Math.round(idle/1000)+" s");
 if(turn.state==="working")parts.push(formatDuration(elapsed));
 else if(turn.startedAt&&turn.endedAt)parts.push(formatDuration(activeTurnElapsedMs(turn,turn.endedAt)));
 turn.meta.textContent=parts.join(" · ");
 turn.meta.title=formatClock(elapsed);
 if(turn===activeTurn&&!pendingHandoff)setOperatorState(journal?.connectionLabel?journal.connectionLabel:stale?"Ingen anslutningssignal":quiet?"Väntar på nytt steg · "+formatClock(elapsed):"Arbetar · "+formatClock(elapsed),journal||stale?"warning":"working");
}
const INSPECT_TOOLS=/^(workspace_(list_files|read_file|search|analyze)|game_inspect_project)$/;
function addTurnStep(turn,{text,state="working",group=null,toolName=null,subject=null,at=Date.now()}){
 const last=turn.steps.lastElementChild;
 if(last&&last._text===text&&last.dataset.state===state)return last;
 if(toolName==="terminal_exec"&&last&&last._toolName==="terminal_exec"&&
    state!=="failed"&&last.dataset.state!=="failed"){
  last._terminalCount=(last._terminalCount||1)+1;
  const grouped=last._terminalCount+" kommandon i den isolerade miljön";
  last.querySelector(".turn-step-label").textContent=grouped;last._text=grouped;last.dataset.state=state;
  if((state==="working"||state==="waiting")&&!turn.open.includes(last))turn.open.push(last);
  else if(state!=="working"&&state!=="waiting")turn.open=turn.open.filter(li=>li!==last);
  followChat();return last;
 }
 // Same-family project inspects stack into one expandable line instead of a noisy ladder.
 if(toolName&&INSPECT_TOOLS.test(toolName)&&last&&INSPECT_TOOLS.test(last._toolName||"")&&
    state!=="failed"&&last.dataset.state!=="failed"&&
    (last.dataset.state==="working"||last.dataset.state==="done"||last.dataset.state===state)){
  last._inspectCount=(last._inspectCount||1)+1;
  const subjects=[...new Set([last._subject,subject].filter(Boolean))].slice(0,2);
  const grouped=last._inspectCount===1?(text||"Tittar i projektet")
   :"Tittar i projektet · "+last._inspectCount+" steg"+(subjects.length?" · "+subjects.join(", "):"");
  last.querySelector(".turn-step-label").textContent=grouped;
  Object.assign(last,{_text:grouped,_toolName:toolName,_subject:subject||last._subject});
  last.dataset.state=state;
  if((state==="working"||state==="waiting")&&!turn.open.includes(last))turn.open.push(last);
  followChat();return last;
 }
 const li=document.createElement("li");li.className="turn-step";li.dataset.state=state;
 const label=document.createElement("span");label.className="turn-step-label";label.textContent=text;
 const time=document.createElement("time");time.className="turn-step-time";
 time.textContent=turn.startedAt?formatClock(at-turn.startedAt):new Date(at).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"});
 // A row of 0:00 says nothing: offsets show once the turn has been going for a second.
 if(turn.startedAt&&at-turn.startedAt<1000)time.hidden=true;
 li.append(label,time);Object.assign(li,{_text:text,_group:group,_toolName:toolName,_subject:subject});
 if(Number.isSafeInteger(turn._sonicCurrentSeq))li.dataset.eventSeq=String(turn._sonicCurrentSeq);
 turn.steps.append(li);noteStepUsed(li);turn.count++;if(state==="working"||state==="waiting")turn.open.push(li);followChat();
 while(turn.steps.children.length>80)turn.steps.firstElementChild.remove();
 return li;
}
function closeTurnSteps(turn,match,state,limit=Infinity){
 let closed=0;
 for(const li of [...turn.open]){
  if(closed>=limit)break;if(!match(li))continue;
  li.dataset.state=state;
  if(Number.isSafeInteger(turn._sonicCurrentSeq))li.dataset.lastEventSeq=String(turn._sonicCurrentSeq);
  turn.open.splice(turn.open.indexOf(li),1);closed++;
 }
 return closed;
}
const TURN_TOOL_TEXT={
 game_asset_generate:()=>"Skapar en bild",game_asset_edit:()=>"Bearbetar bilden",game_asset_inspect:()=>"Inspekterar bilden",
 search_web:s=>s?"Söker: "+s:"Söker på webben",x_search:s=>s?"Söker på X: "+s:"Söker på X",
 web_read:s=>s?"Läser "+s:"Läser en webbsida",browser_read:s=>s?"Läser "+s:"Läser sidan i webbläsaren",
 browser_snapshot:s=>s?"Tittar på "+s:"Tittar på webbsidan",browser_act:s=>s?"Gör ett steg på "+s:"Gör ett steg på sidan",browser_act_sequence:s=>s?"Gör flera steg på "+s:"Gör flera steg på sidan",browser_tabs:()=>"Byter flik i webbläsaren",browser_download:()=>"Laddar ned en fil",browser_find:s=>s?"Söker efter "+s:"Söker på sidan",browser_extract:()=>"Hämtar data från sidan",browser_devtools:()=>"Läser sidans fel och anrop",browser_upload:()=>"Laddar upp en fil",terminal_job:()=>"Hanterar en bakgrundsprocess",terminal_job_inspect:()=>"Läser jobbstatus och loggar",
 browser_handoff:()=>"Lämnar över webbläsaren till dig",
 workspace_list_files:()=>"Går igenom projektets filer",workspace_read_file:s=>s?"Läser "+s:"Läser en projektfil",
 workspace_search:s=>s?"Söker i projektet: "+s:"Söker i projektet",workspace_analyze_project:()=>"Analyserar projektet",
 workspace_write_file:s=>s?"Skriver "+s:"Skriver kod",workspace_edit_file:s=>s?"Ändrar "+s:"Ändrar kod",
 workspace_delete_file:s=>s?"Tar bort "+s:"Tar bort en fil",project_build:()=>"Bygger och testar projektet",
 github_connection_check:()=>"Kontrollerar GitHub-anslutningen",github_diagnose_source:s=>s?"Kontrollerar källåtkomst för "+s:"Kontrollerar källåtkomst",github_list_repositories:()=>"Listar GitHub-repon",
 github_inspect_source:s=>s?"Läser "+s:"Läser GitHub-källkod",github_inspect_public_source:s=>s?"Läser "+s:"Läser publik GitHub-källkod",github_list_snapshots:()=>"Listar låsta källversioner",
 github_snapshot_repository:s=>s?"Låser "+s:"Låser en GitHub-källversion",github_materialize_workspace:()=>"Importerar GitHub-källan till projektet",
 github_writeback_prepare:s=>s?"Förbereder publicering av "+s:"Förbereder GitHub-publicering",github_writeback_publish:s=>s?"Publicerar "+s:"Publicerar en godkänd GitHub-ändring",github_writeback_verify:()=>"Verifierar GitHub-publiceringen",
 product_source_checkout:s=>s?"Hämtar "+s:"Hämtar källkoden",product_source_save_patch:()=>"Sparar ändringarna som en patch",
 terminal_exec:()=>"Kör kommandon i en isolerad miljö",game_inspect_project:()=>"Går igenom spelprojektet",
 engine_runtime_probe:()=>"Kontrollerar tillgängliga motorer",computer_observe:()=>"Läser av Linux-datorn",chat_asset_compile_graph:()=>"Konstruerar en 3D-modell",chat_asset_revise_graph:()=>"Förfinar 3D-modellen",chat_asset_render_evidence:()=>"Hämtar modellens renderade vyer",chat_asset_reference_brief:()=>"Bearbetar modellens referenser",chat_asset_reference_comparison:()=>"Jämför modellen med referenserna"
};
function plainServerLabel(label){return String(label||"").split(" · ")[0].trim().slice(0,120);}
function turnToolText(name,subject,fallback){
 const text=TURN_TOOL_TEXT[name];if(text)return text(subject);
 if(/^gameplay_/.test(name))return "Speltestar kontrollerna";
 if(/^game_asset/.test(name))return "Skapar grafik";
 if(/^browser_/.test(name))return subject?"I webbläsaren: "+subject:"Arbetar i webbläsaren";
 if(/^workspace_/.test(name))return subject?"Arbetar med "+subject:"Arbetar med projektfiler";
 return plainServerLabel(fallback)||"Utför ett steg";
}
const TURN_HISTORY_PHASES={
 "agent.tool_started":"tool","agent.tool_completed":"tool_complete","agent.tool_reused":"tool_complete","agent.tool_failed":"tool_issue","agent.tool_blocked":"tool_issue",
 "agent.step_started":"thinking","agent.model_started":"model_started","agent.model_progress":"model_progress","agent.model_output_progress":"model_output_progress",
 "agent.model_completed":"model_completed","agent.model_retry":"model_retry","agent.model_failed":"model_failed","agent.answer_ready":"answer",
 "agent.answer_repair_started":"answer_repair_started","agent.answer_repair_completed":"answer_repair_completed","agent.answer_repair_unavailable":"answer_repair_unavailable",
 "agent.cancelled":"cancelled","agent.run_budget_exhausted":"run_budget_exhausted","mission.task_completed":"runner_task_completed","workspace.write_started":"workspace_write","workspace.append_started":"workspace_write",
 "workspace.write_completed":"workspace_saved","project.memory_loaded":"project_memory","project.memory_unavailable":"project_memory","browser.handoff":"handoff_waiting",
 "build.command_started":"build_stage_started","build.command_completed":"build_stage_completed",
 "workspace.asset_generation_started":"asset_generation_started","workspace.asset_generation_completed":"asset_generation_completed",
 "workspace.asset_set_item_started":"asset_item_started","workspace.asset_set_item_completed":"asset_item_completed",
 "workspace.asset_set_item_failed":"asset_item_failed","workspace.asset_set_item_skipped":"asset_item_skipped",
 "workspace.art_bible_created":"art_bible_created","workspace.art_bible_reused":"art_bible_reused",
 "workspace.art_bible_restyled":"art_bible_restyled","workspace.art_bible_anchor_set":"art_bible_anchor_set"
};
const TURN_QUIET_PHASES=new Set(["agent_start","mission_run_started","project_memory","persistence","workspace_snapshot","workspace_snapshot_ready",
 "workspace_snapshot_started","mission_run_completed","plan_updated","plan_continuation","context_rebased","model_completed","answer_repair_completed",
 "status","cancelled","build_plan_ready","tool_parallel","agent_tool_parallel"]);
const BUILD_STAGE_TEXT={install:"Installerar beroenden",build:"Kompilerar projektet",test:"Kör projektets tester",typecheck:"Kontrollerar typerna",standalone_html:"Kontrollerar HTML-filen"};
function turnPhaseFamily(phase){
 return /gameplay/.test(phase)?"gameplay":/asset/.test(phase)?"asset":/repair/.test(phase)?"repair"
  :/terminal|workspace_sync/.test(phase)?"terminal":/browser/.test(phase)?"browser":/build|artifact|preview/.test(phase)?"build":phase;
}
const TURN_FAMILY_TEXT={gameplay:"Speltestar kontrollerna",asset:"Skapar grafik",repair:"Reparerar felet",terminal:"Kör kommandon i en isolerad miljö",browser:"Testar i webbläsaren",build:"Bygger projektet"};
function turnBudgetText(reason){
 if(reason==="COST_CEILING_EXCEEDED")return "Kostnadsgränsen nådd · sparat arbete finns kvar";
 if(reason==="RUN_TIME_BUDGET")return "Tiden för körningen tog slut · sparat arbete finns kvar";
 return "Körningsgränsen nådd · sparat arbete finns kvar";
}
/** Every streamed status and every replayed journal activity goes through here. */
function turnEvent(item,payload,{replay=false,journal=false}={}){
 const turn=item?._turn;if(!turn||!payload)return;
 const api=journalProgress();
 if(api&&payload.id){
  turn.seenActivityIds=turn.seenActivityIds||new Set();
  const key=api.activityKey(payload);
  if(key&&turn.seenActivityIds.has(key))return;
  if(key)turn.seenActivityIds.add(key);
 }
 const raw=String(payload.phase||payload.kind||"");
 const phase=TURN_HISTORY_PHASES[raw]||raw.toLowerCase().replace(/\./g,"_");
 if(api){
  turn.renderedActivityFingerprints=turn.renderedActivityFingerprints||new Map();
  if(journal&&api.consumeRenderedFingerprint(payload,turn.renderedActivityFingerprints))return;
  if(!journal)api.rememberRenderedFingerprint(payload,turn.renderedActivityFingerprints);
 }
 const details=payload.details&&typeof payload.details==="object"?payload.details:{};
 const toolName=String(payload.toolName||details.toolName||"").split(",")[0].trim();
 const pick=key=>typeof payload[key]==="string"&&payload[key]?payload[key]:typeof details[key]==="string"&&details[key]?details[key]:null;
 const subject=pick("subject")||pick("assetId"),path=pick("path"),stage=pick("stage");
 const tone=["success","warning","error"].includes(payload.tone)?payload.tone:"working";
 const label=typeof payload.label==="string"?payload.label:"";
 const at=Date.parse(payload.occurredAt||"")||Date.now();
 if(!replay)turn.signalAt=Date.now();
 if(journal){turn.progressAt=Date.now();turn.journalEventAt=Date.parse(payload.occurredAt||"")||Date.now();}
 turn._sonicCurrentSeq=Number.isSafeInteger(payload.seq)?payload.seq:null;
 window.dispatchEvent(new CustomEvent("nyaninja:sonic-event",{detail:{
  phase,tone,toolName,label,occurredAt:payload.occurredAt||null,replay,
  missionId:activeMissionId||null,epoch:payload.epoch||(liveCursor?.missionId===activeMissionId?liveCursor.epoch:null)||"mission",
  seq:turn._sonicCurrentSeq,turnElement:item
 }}));
 const live=text=>{if(!replay)setTurnLive(turn,text);};
 const finishState=tone==="error"?"failed":tone==="warning"?"warning":"done";
 if((/^(gameplay|game_)/.test(toolName)&&!/^game_asset(?:_|$)/.test(toolName))||/gameplay/.test(phase))turn.game=true;
 if(TURN_QUIET_PHASES.has(phase))return;
 if(!replay)turn.progressAt=Date.now();
 switch(phase){
  case "thinking":case "model_started":case "model_progress":
   if(turn.open.length)return;
   live(/webb/i.test(label)?"Söker på webben":"Tänker");return;
  case "project_memory":return;
  case "computer_observe":live("Läser av Linux-datorn");return;
  case "computer_observe_completed":live(plainServerLabel(label)||"Linux-datorn är avläst");return;
  case "terminal_started":live("Kör ett Linux-kommando");return;
  case "model_output_progress":
   if(turn.open.length)return;
   live("Skriver svaret");return;
  case "answer":live("Sammanställer svaret");closeTurnSteps(turn,li=>li._group!=="tool"&&li._group!=="handoff","done");return;
  case "answer_repair_started":live("Dubbelkollar svaret mot det som faktiskt gjordes");return;
  case "answer_repair_unavailable":addTurnStep(turn,{text:"Svaret kunde inte dubbelkollas helt",state:"warning",at});return;
  case "model_retry":live("Nytt modellförsök · tidigare försök kan ha debiterats");addTurnStep(turn,{text:"Nytt modell-anrop planerat · tidigare försök kan ha medfört kostnad",state:"warning",group:"note",at});return;
  case "model_failed":addTurnStep(turn,{text:plainServerLabel(label)||"AI-motorn svarade inte",state:"failed",group:"note",at});return;
  case "runner_task_completed":{
   const taskId=pick("taskId"),runnerJobId=pick("runnerJobId");
   const text=plainServerLabel(label)||"En bakgrundsuppgift är klar";
   addTurnStep(turn,{text,state:finishState,group:"runner-task:"+String(taskId||runnerJobId||at),at});
   return;
  }
  case "mission_run_resumed":live("Fortsätter där körningen avbröts");addTurnStep(turn,{text:"Fortsatte efter ett avbrott · inget gjordes två gånger",state:"note",group:"note",at});return;
  case "run_budget_exhausted":addTurnStep(turn,{text:turnBudgetText(pick("reason")),state:"warning",group:"note",at});return;
  case "stall_detected":live("Byter angreppssätt");addTurnStep(turn,{text:"Kom inte vidare · byter angreppssätt",state:"warning",group:"note",at});return;
  case "stall_stop":addTurnStep(turn,{text:"Fastnade · sammanfattar vad som blockerar",state:"warning",group:"note",at});return;
  case "memory_updated":addTurnStep(turn,{text:plainServerLabel(label)||"Sparade i projektminnet",state:"done",group:"memory",at});return;
  case "web_search":
   live("Söker på webben");
   if(!turn.open.some(li=>li._group==="web_search"))addTurnStep(turn,{text:"Söker på webben",group:"web_search",at});
   return;
  case "tool":{
   if(!replay)freezeNarration(turn);
   closeTurnSteps(turn,li=>li._group==="web_search","done");
   const text=turnToolText(toolName,subject,label);live(text);
   addTurnStep(turn,{text,group:"tool",toolName,subject,at});return;
  }
  case "tool_complete":case "tool_issue":{
   const state=phase==="tool_issue"?(tone==="warning"?"warning":"failed"):finishState;
   const matchTool=li=>li._group==="tool"&&(!toolName||li._toolName===toolName)&&(!subject||!li._subject||li._subject===subject);
   const closed=closeTurnSteps(turn,matchTool,state,1);
   const alreadyClosed=[...turn.steps.children].some(li=>matchTool(li)&&li.dataset.state===state);
   if(!closed&&!alreadyClosed&&state!=="done")addTurnStep(turn,{text:turnToolText(toolName,subject,label)+(state==="failed"?" · misslyckades":" · gav inget resultat"),state,group:"tool-result",at});
   if(/^browser_/.test(toolName)){
    const errorCode=pick("errorCode")||pick("reason");
    const url=typeof subject==="string"&&/^https?:\/\//.test(subject)?subject:null;
    progress.browserSteps=[...progress.browserSteps,{text:turnToolText(toolName,subject,label),url,errorCode:errorCode||null}].slice(-12);
    renderProgressPanel();
   }
   return;
  }
  case "workspace_write":{
   const file=path||subject;const text=file?"Skriver "+file:"Skriver kod";live(text);
   // A write made by a file tool is already that tool's step.
   if(turn.open.some(li=>li._group==="tool"&&/^workspace_/.test(li._toolName||"")&&(!li._subject||li._subject===file)))return;
   if(!turn.open.some(li=>li._group==="write"&&li._subject===file))addTurnStep(turn,{text,group:"write",subject:file,at});
   return;
  }
  case "workspace_saved":{const file=path||subject;closeTurnSteps(turn,li=>li._group==="write"&&(!file||!li._subject||li._subject===file),"done",1);return;}
  case "handoff_waiting":
   live("Väntar på dig i webbläsaren");if(!replay)turn.work.dataset.state="waiting";
   if(!turn.open.some(li=>li._group==="handoff"))addTurnStep(turn,{text:"Väntar på att du loggar in eller bekräftar",state:"waiting",group:"handoff",at});
   return;
  case "handoff_released":closeTurnSteps(turn,li=>li._group==="handoff","done");live("Tar över igen");if(!replay&&turn.state==="working")turn.work.dataset.state="working";return;
  // Single image provider events update the live label; the enclosing tool owns its history row and outcome.
  case "asset_generation_started":live("Skapar bilden");return;
  case "asset_generation_completed":live("Bilden är sparad");return;
  // Pictures and the game's locked style are steps of their own.
  case "asset_item_started":{if(!replay)freezeNarration(turn);const text=subject?"Ritar "+subject:"Ritar en bild";live(text);addTurnStep(turn,{text,group:"asset:"+subject,at});return;}
  case "asset_item_completed":case "asset_item_failed":case "asset_item_skipped":{
   const state=phase==="asset_item_completed"?"done":phase==="asset_item_failed"?"failed":"warning";
   const closed=closeTurnSteps(turn,li=>li._group==="asset:"+subject,state,1);
   if(!closed&&state!=="done")addTurnStep(turn,{text:(subject?"Bilden "+subject:"En bild")+(state==="failed"?" misslyckades":" hoppades över"),state,at});
   return;
  }
  case "art_bible_created":case "art_bible_reused":case "art_bible_restyled":case "art_bible_anchor_set":
   addTurnStep(turn,{text:plainServerLabel(label.replace(" · ",": "))||"Spelets stil",state:phase==="art_bible_restyled"?"warning":"done",group:"style",at});return;
  case "build_stage_started":{if(!replay)freezeNarration(turn);const text=BUILD_STAGE_TEXT[stage]||"Kör ett byggsteg";live(text);addTurnStep(turn,{text,group:"stage:"+stage,at});return;}
  case "build_stage_completed":{
   const closed=closeTurnSteps(turn,li=>li._group==="stage:"+stage,finishState,1);
   if(!closed&&finishState!=="done")addTurnStep(turn,{text:(BUILD_STAGE_TEXT[stage]||"Byggsteget")+" · misslyckades",state:finishState,at});
   return;
  }
 }
 // Browser and terminal executions belong to the tool step that started them.
 // tool_complete / tool_issue own the outcome so a failed browser step stays one row.
 if(/^(browser|terminal|workspace_sync)/.test(phase)){
  if(tone==="working")live(plainServerLabel(label)||"");
  return;
 }
 const family=turnPhaseFamily(phase),text=TURN_FAMILY_TEXT[family]||plainServerLabel(label);
 if(!text)return;
 if(tone!=="working"||/_(completed|complete|done|ready|passed|failed|synced|saved|reused)$/.test(phase)){
  const closed=closeTurnSteps(turn,li=>li._group===family,finishState,1);
  if(!closed&&finishState!=="done")addTurnStep(turn,{text:plainServerLabel(label)||text,state:finishState,group:family,at});
  return;
 }
 live(text);
 if(!turn.open.some(li=>li._group===family))addTurnStep(turn,{text,group:family,at});
}
function turnVerdict(meta,{recovered=false,game=false}={}){
 const outcome=meta?.projectOutcome||null,status=meta?.status;
 const receiptsPresent=Number.isSafeInteger(meta?.receiptCount)?meta.receiptCount>0:Array.isArray(meta?.receipts)&&meta.receipts.length>0;
 const independentlyVerified=meta?.outcomeVerification==="passed"&&meta?.deliveryStatus!=="completed_unverified"&&receiptsPresent;
 let state,text;
 if(status==="blocked"&&meta?.reason==="SOURCE_NOT_READ"){state="warning";text="Källan lästes inte";}
 else if(status==="blocked"&&["COST_CEILING_EXCEEDED","ZERO_CREDITS","XAI_CREDITS_EXHAUSTED","MODEL_TIMEOUT"].includes(meta?.reason)){state="warning";text="Pausad · arbetet finns kvar";}
 else if(status==="failed"){state="error";text="Körningen misslyckades";}
 else if(outcome?.reason==="PROJECT_CHANGED_AFTER_BUILD"){state="warning";text="Projektet har ändrats och behöver byggas om";}
 else if(outcome?.reason==="PROJECT_ASSET_DELIVERY_FAILED"){state="error";text="Resurserna kunde inte verifieras";}
 else if(["GAME_UNPLAYABLE","GAMEPLAY_CONTRACT_FAILED"].includes(outcome?.reason)){state="error";text="Speltestet misslyckades";}
 else if(outcome?.status==="failed"){state="error";text="Bygget misslyckades";}
 else if(outcome?.reason==="PROJECT_PREVIEW_DELIVERY_FAILED"){state="warning";text="Byggt · förhandsvisningen laddar inte";}
 else if(status==="awaiting_approval"){state="waiting";text="Väntar på ditt godkännande";}
 else if(status==="awaiting_input"){state="waiting";text="Väntar på ditt val";}
 else if(status==="cancelled"){state="warning";text="Avbrutet";}

 else if(status==="blocked"){state="error";text="Körningen stoppades";}
 else if(outcome?.reason==="GAME_CLAIMS_UNPROVEN"){state="warning";text="Speltestet bekräftade inte alla funktioner";}
 else if(outcome?.reason==="LATEST_PROJECT_BUILD_UNAVAILABLE"){state="warning";text="Det senaste bygget kunde inte verifieras";}
 else if(["incomplete","not_run"].includes(outcome?.status)){state="warning";text=outcome.gameRequired?"Spelversionen är inte verifierad":"Verifieringen är ofullständig";}
 else if(outcome?.status==="passed"){
  if(independentlyVerified){state="success";text=(outcome.gameRequired??game)?"Spelet är byggt och speltestat":"Byggt och testat";}
  else{state="warning";text="Klart men inte oberoende verifierat";}
 }
 else if(meta?.deliveryStatus==="blocked"||meta?.constructionIncomplete===true||((Number.isSafeInteger(meta?.planOpenCount)?meta.planOpenCount:meta?.progress?.openPlanSteps)>0&&status!=="awaiting_approval"&&status!=="awaiting_input")){
  state="warning";text="Ofullständigt · obligatoriskt arbete återstår";
 }
 else if(status==="completed"||status==="completed_with_caveat"||meta?.deliveryStatus==="completed_unverified"||meta?.deliveryStatus==="verified"||meta?.deliveryStatus==="verification_failed"){
  if(meta?.outcomeVerification==="failed"||meta?.deliveryStatus==="verification_failed"){state="error";text="Verifieringen misslyckades";}
  else if(independentlyVerified){state="success";text=status==="completed_with_caveat"?"Verifierat klart med förbehåll":"Verifierat klart";}
  else{state="warning";text="Klart men inte oberoende verifierat";}
 }
 else{state="error";text="Det gick inte hela vägen";}
 const nextSteps={diagnose:"Nästa: åtgärda den misslyckade kontrollen",verify:"Nästa: kör kontrollen på den ändrade koden",independent_verify:"Nästa: oberoende verifiering",review_check_inputs:"Nästa: granska de ändrade testerna",reconcile:"Nästa: stäm av ett avbrutet steg",review_pull_request:"Pull request väntar på granskning"};
 if(["completed","completed_with_caveat"].includes(status)&&Object.hasOwn(nextSteps,outcome?.nextStep??"")&&(state!=="success"||outcome.nextStep==="review_pull_request"))text+=" · "+nextSteps[outcome.nextStep];
 if(recovered&&["success","warning"].includes(state)&&status!=="cancelled")text+=" · hämtat efter avbrott";
 return {state,text};
}
const GLOBAL_STATE_TEXT={success:"Verifierat klart",warning:"Klart med förbehåll",waiting:"Väntar på dig",error:"Stoppat",working:"Arbetar"};
function finishTurn(item,{state,text},{steps=0}={}){
 const turn=item?._turn;if(!turn)return;
 turn.state=state;turn.endedAt=turn.startedAt?Date.now():null;
 // Unfinished steps are only marked done when the turn finished; cancelled, paused, waiting and failed turns stop.
 const cancelledOrPaused=state==="warning"&&/Avbrutet|Pausad/.test(text);
 closeTurnSteps(turn,()=>true,state==="waiting"?"waiting":state==="success"||(state==="warning"&&!cancelledOrPaused)?"done":"stopped");
 if(!turn.count&&steps)turn.count=steps;
 for(const work of turn.groups)if(work!==turn.work)settleTurnGroup(work,"done");
 turn.work.dataset.state=state;turn.work.open=false;
 // A plain success says what was done; anything else (waiting, failed, not tested, recovered) says so plainly.
 setTurnLive(turn,text==="Klart"?(groupSummary(turn.work)||(turn.panel.querySelector(".terminal-output")?"Körde ett kommando":text)):text);renderTurnMeta(turn);
 // A plain answer with no steps needs no work line at all.
 turn.work.hidden=state==="success"&&!turn.steps.children.length&&!turn.panel.querySelector(".agent-screenshot,.terminal-output");
 if(activeTurn===turn){activeTurn=null;clearInterval(turnTicker);turnTicker=null;}
 setOperatorState(state==="warning"&&/Avbrutet/.test(text)?"Avbrutet":state==="warning"&&/Pausad/.test(text)?"Pausad":GLOBAL_STATE_TEXT[state]||"Redo",state==="waiting"?"warning":state==="success"?"success":state);
 renderProgressPanel();
}
function setTurnStateText(item,text,state){
 const turn=item?._turn;if(!turn)return;
 setTurnLive(turn,text);if(state){turn.work.dataset.state=state;}
}
function renderMissionPlan(assistant,payload){
 const turn=assistant?._turn;if(!turn||!payload||!Array.isArray(payload.plan))return;
 const steps=payload.plan.filter(item=>item&&typeof item.title==="string"&&item.title.trim()).slice(0,30);
 const labels={pending:"väntar",in_progress:"pågår",done:"klart",blocked:"blockerat",skipped:"hoppas över"};
 const rows=()=>steps.map(item=>{
  const li=document.createElement("li");li.dataset.status=Object.hasOwn(labels,item.status)?item.status:"pending";
  const title=document.createElement("span");title.className="turn-plan-title";title.textContent=item.title.slice(0,160);li.append(title);
  li.setAttribute("aria-label",item.title.slice(0,160)+", "+labels[li.dataset.status]);
  if(item.note){const note=document.createElement("small");note.textContent=String(item.note).slice(0,240);li.append(note);}
  return li;
 });
 const planKey=JSON.stringify(steps.map(item=>[item.title,item.status,item.note]));
 if(turn.planKey!==planKey){turn.plan.replaceChildren(...rows());turn.planKey=planKey;}
 for(const li of turn.plan.children)li.hidden=!turn.planExpanded&&!["in_progress","blocked"].includes(li.dataset.status);
 turn.plan.hidden=!steps.length;turn.planCard.hidden=!steps.length;turn.planTotal=steps.length;turn.planDone=steps.filter(item=>item.status==="done").length;
 const skipped=steps.filter(item=>item.status==="skipped").length;
 const blocked=steps.filter(item=>item.status==="blocked").length;
 turn.planCount.textContent=turn.planDone+" av "+steps.length+" klara"+(skipped?" · "+skipped+" överhoppade":"");
 turn.planCount.dataset.complete=String(turn.planDone===steps.length);
 const completion=steps.length?Math.round(turn.planDone/steps.length*100):0;
 turn.planFill.style.width=completion+"%";
 turn.planTrack.setAttribute("aria-valuemax",String(steps.length));
 turn.planTrack.setAttribute("aria-valuenow",String(turn.planDone));
 turn.planTrack.setAttribute("aria-valuetext",turn.planDone+" av "+steps.length+" klara"+(skipped?", "+skipped+" överhoppade":"")+(blocked?", "+blocked+" blockerade":""));
 turn.planCard.dataset.progress=turn.planDone===steps.length?"complete":steps.some(item=>item.status==="blocked")?"blocked":"active";
 const next=String(payload.nextStep||"").trim();
 turn.next.textContent=next?"Nästa steg · "+next.slice(0,300):"";turn.next.hidden=!next;
 progress.plan={steps:rows(),next};
 renderTurnMeta(turn);renderProgressPanel();followChat();
}
const HISTORY_CONTENT_LIMIT=12000;
function clipHistoryContent(content){
 if(typeof content==="string")return content.length>HISTORY_CONTENT_LIMIT?content.slice(0,HISTORY_CONTENT_LIMIT):content;
 if(!Array.isArray(content))return content;
 return content.map(item=>{
  if(!item||typeof item!=="object")return item;
  if(item.type==="input_text"&&typeof item.text==="string"&&item.text.length>HISTORY_CONTENT_LIMIT)return {...item,text:item.text.slice(0,HISTORY_CONTENT_LIMIT)};
  return item;
 });
}
const workspacePanel=(()=>{
 let files=[],selected=null,tab="files",terminalEntries=[],workspaceRevision=null,filesKey="",openedKey="",fileQuery="",openedContent="";
 const panel=()=>$("#workspacePanel");
 const headers=()=>({"accept":"application/json","x-nyaninja-project-key":projectAccessKey});
 function hidePreviewOverlay(){
  if(!$("#projectPreview")?.classList.contains("active"))return;
  // Leaving preview invalidates outstanding captures and runtime diagnostics.
  previewGeneration++;cancelPreviewCapture();clearPreviewInspectionOffer();
  clearTimeout(previewCaptureTimer);clearTimeout(runtimeErrorTimer);pendingRuntimeError=null;
  if($("#projectPreview").classList.contains("browser-live")){closeProjectPreview();return;}
  setPreviewExpanded(false);$("#projectPreview").classList.remove("active","browser-live");
  syncPlayChatChrome();
 }
 function setTab(next){
  tab=next;
  for(const button of panel()?.querySelectorAll(".workspace-tab")||[]){
   const on=button.dataset.tab===next;
   button.setAttribute("aria-selected",on?"true":"false");
   button.tabIndex=on?0:-1;
   if(on&&studioOpen())button.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  $("#workspaceFilesPane").hidden=next!=="files";
  $("#workspaceDiffPane").hidden=next!=="diff";
  $("#workspaceTerminalPane").hidden=next!=="terminal";
  const previewPane=$("#workspacePreviewPane");if(previewPane)previewPane.hidden=next!=="preview";
  if(next==="preview"){
   const hasPreview=files.some(file=>file.path==="index.html");
   const empty=$("#workspacePreviewEmpty");if(empty)empty.hidden=hasPreview;
   if(hasPreview&&previewRevision){$("#projectPreview").classList.add("active");syncPlayChatChrome();}
  }else hidePreviewOverlay();
 }
 function show(next="files"){
  const root=panel();if(!root)return;
  root.hidden=false;setTab(next);studioHasNews();
 }
 function lineDiff(before,after){
  const left=String(before||"").split("\n"),right=String(after||"").split("\n");
  const rows=[];
  const max=Math.max(left.length,right.length);
  if(max>800)return right.map(line=>"  "+line);
  let i=0,j=0;
  while(i<left.length||j<right.length){
   if(i<left.length&&j<right.length&&left[i]===right[j]){rows.push("  "+left[i]);i++;j++;continue;}
   if(j<right.length&&(i>=left.length||!left.slice(i,i+8).includes(right[j]))){rows.push("+ "+right[j]);j++;continue;}
   if(i<left.length){rows.push("- "+left[i]);i++;continue;}
   rows.push("+ "+right[j]);j++;
  }
  return rows;
 }
 function renderDiff(title,rows){
  const pane=$("#workspaceDiffPane");if(!pane)return;
  pane.replaceChildren();
  const head=document.createElement("header");head.className="workspace-pane-head";
  const label=document.createElement("span");label.textContent=title;
  const copy=document.createElement("button");copy.type="button";copy.className="workspace-copy";copy.textContent="Kopiera";
  copy.addEventListener("click",()=>copyText(rows.join("\n"),copy));
  head.append(label,copy);
  const pre=document.createElement("pre");pre.className="workspace-diff-body";
  for(const row of rows){
   const line=document.createElement("span");
   line.className=row.startsWith("+ ")?"diff-add":row.startsWith("- ")?"diff-del":"diff-ctx";
   line.textContent=row+"\n";
   pre.append(line);
  }
  pane.append(head,pre);
 }
 function renderDiffEmpty(message){
  const pane=$("#workspaceDiffPane");if(!pane)return;
  pane.replaceChildren();
  const empty=document.createElement("p");empty.className="workspace-empty";empty.textContent=message;
  pane.append(empty);
 }
 async function readFile(path,version=null){
  const query="path="+encodeURIComponent(path)+(version?"&version="+encodeURIComponent(version):"");
  const response=await fetch("/v1/projects/"+encodeURIComponent(projectId)+"/workspace/file?"+query,{headers:headers(),credentials:"same-origin",cache:"no-store"});
  if(!response.ok)throw new Error("WORKSPACE_FILE_UNAVAILABLE");
  const payload=await response.json();
  if(payload?.ok!==true||typeof payload.file?.content!=="string")throw new Error("WORKSPACE_FILE_INVALID");
  return payload.file;
 }
 function markSelected(path){
  for(const button of $("#workspaceFileList").querySelectorAll("button"))button.setAttribute("aria-current",button.dataset.path===path?"true":"false");
 }
 function renderFileView(content,{truncated=false,loading=false}={}){
  const view=$("#workspaceFileView");if(!view)return;
  view.hidden=false;view.replaceChildren();
  if(loading){view.textContent=content;return;}
  const lines=String(content||"").split("\n");
  lines.forEach((line,index)=>{
   const no=document.createElement("span");no.className="workspace-line-no";no.textContent=String(index+1);
   const text=document.createElement("span");text.className="workspace-line";text.textContent=line||" ";
   view.append(no,text);
  });
  if(truncated){
   const note=document.createElement("span");note.className="workspace-line";note.textContent="Filen är förkortad i visningen.";
   view.append(document.createElement("span"),note);
  }
 }
 async function openFile(path,{force=false}={}){
  selected=path;markSelected(path);
  const head=$("#workspaceFileHead"),pathLabel=$("#workspaceFilePath"),copy=$("#workspaceFileCopy"),view=$("#workspaceFileView");
  if(head)head.hidden=false;
  if(pathLabel){pathLabel.textContent=path;pathLabel.title=path;}
  const key=path+"@"+workspaceRevision;
  if(!force&&openedKey===key&&view&&!view.hidden&&openedContent)return;
  renderFileView("Läser "+path+"…",{loading:true});
  if(copy)copy.hidden=true;
  try{
   const file=await readFile(path);
   openedContent=file.content+(file.truncated?"\n\nFilen är förkortad i visningen.":"");
   renderFileView(file.content,{truncated:file.truncated===true});
   openedKey=key;
   if(copy)copy.hidden=false;
   if(Number.isSafeInteger(file.version)&&file.version>1){
    try{
     const previous=await readFile(path,file.version-1);
     renderDiff(path+" · version "+(file.version-1)+" → "+file.version,lineDiff(previous.content,file.content));
    }catch{renderDiff(path,String(file.content).split("\n").map(line=>"  "+line));}
   }else renderDiff(path+" · ny fil",String(file.content).split("\n").map(line=>"+ "+line));
  }catch{renderFileView("Filen kunde inte läsas.",{loading:true});openedKey="";openedContent="";}
 }
 function renderFiles({reopen=true}={}){
  const list=$("#workspaceFileList"),empty=$("#workspaceFilesEmpty");
  list.replaceChildren();
  const query=fileQuery.trim().toLocaleLowerCase("sv");
  const visible=files.filter(file=>!query||file.path.toLocaleLowerCase("sv").includes(query));
  empty.hidden=files.length>0;
  empty.textContent=files.length&&!visible.length?"Ingen fil matchar sökningen.":"Inga projektfiler ännu.";
  if(files.length&&!visible.length)empty.hidden=false;
  const sorted=[...visible].sort((a,b)=>a.path.localeCompare(b.path,"sv"));
  let lastDir=null;
  for(const file of sorted){
   const slash=file.path.lastIndexOf("/");
   const dir=slash===-1?"":file.path.slice(0,slash);
   const name=slash===-1?file.path:file.path.slice(slash+1);
   if(dir&&dir!==lastDir){
    const folder=document.createElement("li");folder.className="workspace-folder";folder.textContent=dir;
    list.append(folder);
   }
   lastDir=dir;
   const item=document.createElement("li");
   const button=document.createElement("button");button.type="button";button.dataset.path=file.path;button.title=file.path;
   if(dir)button.className="in-folder";
   const label=document.createElement("span");label.className="workspace-file-name";label.textContent=name;
   const meta=document.createElement("span");meta.className="workspace-file-meta";
   meta.textContent=Number.isSafeInteger(file.version)?"v"+file.version:"";
   button.append(label,meta);
   button.addEventListener("click",()=>openFile(file.path,{force:true}));
   item.append(button);list.append(item);
  }
  if(selected&&visible.some(file=>file.path===selected)){if(reopen)openFile(selected);else markSelected(selected);}
  else if(sorted[0]&&tab==="files"&&!panel().hidden)openFile(sorted[0].path,{force:true});
  else{$("#workspaceFileView").hidden=true;const head=$("#workspaceFileHead");if(head)head.hidden=true;renderDiffEmpty("Ingen diff ännu. Öppna en ändrad fil för att jämföra med föregående version.");}
 }
 function renderTerminalLog(){
  const log=$("#workspaceTerminalLog"),empty=$("#workspaceTerminalEmpty");
  if(!log)return;
  empty.hidden=terminalEntries.length>0;
  log.replaceChildren(...terminalEntries.map(entry=>{
   const block=document.createElement("article");block.className="workspace-terminal-entry";
   const head=document.createElement("header");
   const title=document.createElement("span");
   title.textContent=(entry.command||"kommando")+(entry.exitCode==null?"":" · exit "+entry.exitCode);
   title.title=entry.command||"kommando";
   const copy=document.createElement("button");copy.type="button";copy.className="workspace-copy";copy.textContent="Kopiera";
   const body=(entry.command?entry.command+"\n\n":"")+(entry.stdout||"(ingen utdata)")+(entry.stderr?"\n\nFelutdata:\n"+entry.stderr:"")+(entry.truncated?"\n\nUtdata förkortad":"");
   copy.addEventListener("click",()=>copyText(body,copy));
   head.append(title,copy);
   const pre=document.createElement("pre");
   pre.textContent=(entry.stdout||"(ingen utdata)")+(entry.stderr?"\n\nFelutdata:\n"+entry.stderr:"")+(entry.truncated?"\n\nUtdata förkortad":"");
   block.append(head,pre);return block;
  }));
 }
 function recordTerminal(payload,{reveal=true}={}){
  terminalEntries.push({
   command:typeof payload?.command==="string"?payload.command:"",
   stdout:typeof payload?.stdout==="string"?payload.stdout.slice(-10000):"",
   stderr:typeof payload?.stderr==="string"?payload.stderr.slice(-10000):"",
   exitCode:Number.isInteger(payload?.exitCode)?payload.exitCode:null,
   truncated:payload?.outputTruncated===true
  });
  if(terminalEntries.length>20)terminalEntries=terminalEntries.slice(-20);
  renderTerminalLog();
  if(reveal)show("terminal");
 }
 function restoreFromActivity(activity){
  if(terminalEntries.length)return;
  for(const item of Array.isArray(activity)?activity:[]){
   const kind=String(item?.kind||item?.phase||item?.activityType||"");
   if(!/terminal_output|terminal_completed/.test(kind))continue;
   const details=item.details&&typeof item.details==="object"?item.details:item;
   const stdout=typeof details.stdout==="string"?details.stdout:typeof item.stdout==="string"?item.stdout:"";
   const command=typeof details.command==="string"?details.command:typeof item.command==="string"?item.command:"";
   if(!stdout&&!command&&typeof details.stderr!=="string")continue;
   recordTerminal({
    command,
    stdout,
    stderr:typeof details.stderr==="string"?details.stderr:typeof item.stderr==="string"?item.stderr:"",
    exitCode:Number.isInteger(details.exitCode)?details.exitCode:Number.isInteger(item.exitCode)?item.exitCode:null,
    outputTruncated:details.outputTruncated===true||item.outputTruncated===true
   },{reveal:false});
  }
 }
 async function refresh(){
  if(!projectId||!projectAccessKey)return;
  try{
   const boundProjectId=projectId,boundAccessKey=projectAccessKey;
   const response=await fetch("/v1/projects/"+encodeURIComponent(boundProjectId)+"/workspace",{headers:headers(),credentials:"same-origin",cache:"no-store"});
   if(!response.ok)return;
   const payload=await response.json();
   if(projectId!==boundProjectId||projectAccessKey!==boundAccessKey)return;
   if(Number.isSafeInteger(payload?.revision)&&payload.revision<workspaceRevision)return;
   files=Array.isArray(payload?.files)?payload.files.filter(file=>typeof file?.path==="string"):[];
   if(Number.isSafeInteger(payload?.revision)&&payload.revision>=0)workspaceRevision=payload.revision;
   const nextKey=files.map(file=>file.path+":"+(file.version??"")).join("|")+"@"+workspaceRevision;
   const same=nextKey===filesKey;filesKey=nextKey;
   if(!files.length&&!terminalEntries.length)return;
   if($("#gameRoom").querySelector(".build-board")){renderFiles({reopen:!same});return;}
   renderFiles({reopen:!same});
   if(previewSessionActive()&&previewProjectId&&previewProjectId!==projectId)closeProjectPreview();
   if(!panel().hidden){setTab(tab);return;}
   if(files.some(file=>file.path==="index.html")&&tab==="preview")show("preview");
   else studioHasQuietNews();
  }catch{}
 }
 function bind(){
  const root=panel();if(!root||root.dataset.bound==="true")return;
  root.dataset.bound="true";
  const tabs=root.querySelector(".workspace-tabs");
  for(const button of root.querySelectorAll(".workspace-tab"))button.addEventListener("click",()=>{
   if(button.dataset.tab==="preview"){
    const revision=previewBelongsToCurrentProject()&&Number.isSafeInteger(previewRevision)&&previewRevision>=1?previewRevision:workspaceRevision;
    if(files.some(file=>file.path==="index.html")&&Number.isSafeInteger(revision)&&revision>=1)showProjectPreview(revision);
    setTab("preview");return;
   }
   setTab(button.dataset.tab);
  });
  tabs?.addEventListener("keydown",event=>{
   if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
   const items=[...root.querySelectorAll(".workspace-tab:not([hidden])")];
   const index=items.indexOf(document.activeElement);if(index<0)return;
   event.preventDefault();
   const next=event.key==="Home"?0:event.key==="End"?items.length-1:event.key==="ArrowRight"?(index+1)%items.length:(index-1+items.length)%items.length;
   items[next].focus();items[next].click();
  });
  $("#workspaceFileSearch")?.addEventListener("input",event=>{
   fileQuery=String(event.target.value||"");
   renderFiles({reopen:false});
  });
  $("#workspaceFileCopy")?.addEventListener("click",()=>copyText(openedContent,$("#workspaceFileCopy")));
 }
 bind();
 function setProgressAvailable(available){
  $("#workspaceTabProgress").hidden=!available;
  if(!available&&tab==="progress")setTab("files");
 }
 return {refresh,recordTerminal,restoreFromActivity,show,setProgressAvailable,openOverview(){
  panel().hidden=false;
  // Workspace navigation must never launch an artifact.
  if(!$("#progressPanel").hidden){setTab("progress");return;}
  setTab("files");
 },focusSearch(){show("files");renderFiles();$("#workspaceFileSearch")?.focus();}};
})();
function restoreChatTerminal(assistant,activity){
 if(!assistant?._turn)return;
 for(const item of Array.isArray(activity)?activity:[]){
  const kind=String(item?.kind||"");
  if(!/terminal_output/.test(kind))continue;
  const details=item.details&&typeof item.details==="object"?item.details:{};
  if(typeof details.stdout!=="string"&&typeof details.command!=="string")continue;
  renderTerminalOutput(assistant,{...details,outputTruncated:details.outputTruncated===true},{record:false,reveal:false});
 }
}
function decodePythonJsonUnicode(text){
 // Python json.dumps defaults to ensure_ascii, so Studio can receive literal \u00f6.
 // Decode only well-formed \\uXXXX sequences in terminal JSON; do not unescape chat answers.
 const source=String(text??"");
 if(!/\\u[0-9a-fA-F]{4}/.test(source))return source;
 return source.replace(/\\u([0-9a-fA-F]{4})/g,(match,hex)=>String.fromCharCode(parseInt(hex,16)));
}
function renderTerminalOutput(assistant,payload,{record=true,reveal=true}={}){
 const turn=assistant?._turn;if(!turn)return;
 const stdout=typeof payload?.stdout==="string"?decodePythonJsonUnicode(payload.stdout).slice(-10000):"";
 const stderr=typeof payload?.stderr==="string"?decodePythonJsonUnicode(payload.stderr).slice(-10000):"";
 if(record)workspacePanel.recordTerminal(payload,{reveal});
 let details=turn.terminal;
 if(!details){
  details=document.createElement("details");details.className="terminal-output";
  details.append(document.createElement("summary"));turn.panel.append(details);turn.terminal=details;
 }
 details.dataset.tone=payload?.exitCode===0?"success":"error";
 const output=document.createElement("pre");
 const command=typeof payload?.command==="string"&&payload.command.trim()?payload.command.trim()+"\n\n":"";
 output.textContent=command+(stdout||"(ingen utdata)")+(stderr?"\n\nFelutdata:\n"+stderr:"")+(payload?.outputTruncated?"\n\nUtdata förkortad":"");
 details.append(output);
 const count=details.querySelectorAll("pre").length;
 details.querySelector("summary").textContent="Terminalutdata · "+count+(count===1?" kommando":" kommandon")+(payload?.exitCode===0?"":" · med fel");
 followChat();
}
function pageHost(value){
 try{return new URL(String(value||"")).hostname.replace(/^www\./,"");}catch{return "";}
}
function ensureWebView(assistant){
 if(!assistant)return null;
 let card=assistant.querySelector(":scope > .web-view");
 if(card)return card;
 card=document.createElement("section");card.className="web-view";
 const bar=document.createElement("header");bar.className="web-view-bar";
 const host=document.createElement("span");host.className="web-view-host";
 const title=document.createElement("span");title.className="web-view-title";
 bar.append(host,title);
 const shot=document.createElement("button");shot.type="button";shot.className="web-view-shot";shot.hidden=true;shot.setAttribute("aria-label","Visa webbsidan större");
 const image=document.createElement("img");image.alt="";shot.append(image);
 shot.addEventListener("click",()=>{if(image.src)openLedgerFrame(image.src,title.textContent||"Webbläsaren");});
 card.append(bar,shot);assistant.append(card);
 return card;
}
function updateWebView(assistant,{src,caption,pageUrl}={}){
 const card=ensureWebView(assistant);if(!card)return null;
 const shot=card.querySelector(".web-view-shot"),image=shot?.querySelector("img");
 if(src&&image){image.src=src;image.alt=caption||"Webbsida";shot.hidden=false;}
 const host=pageHost(pageUrl);
 const hostNode=card.querySelector(".web-view-host");
 if(hostNode&&host)hostNode.textContent=host;
 const title=card.querySelector(".web-view-title");
 const pageTitle=String(caption||"").replace(/^Webbläsaren ·\s*/,"");
 if(title){title.textContent=pageTitle;title.hidden=!pageTitle;}
 return card;
}
function renderAgentScreenshot(assistant,payload){
 const mediaType=payload?.mediaType,data=payload?.data;
 if(!["image/png","image/jpeg","image/webp"].includes(mediaType)||typeof data!=="string"||
    data.length>3_000_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))return;
 const rawTitle=String(payload.title||"").slice(0,180);
 const caption=/this site can't be reached|webpage not available|site can't be reached/i.test(rawTitle)
  ?"Webbläsaren kunde inte nå sidan"
  :rawTitle&&rawTitle.toLowerCase()!=="browser run screenshot"?rawTitle:"Skärmbild från webbläsaren";
 const src="data:"+mediaType+";base64,"+data;
 const pageUrl=typeof payload.pageUrl==="string"?payload.pageUrl:"";
 const previous=assistant._lastVisualObservation;
 // Identical pixels on a different page are not the same observation.
 if(previous?.src===src&&previous.pageUrl===pageUrl&&previous.caption===caption)return;
 assistant._lastVisualObservation={src,pageUrl,caption};
 updateWebView(assistant,{src,caption,pageUrl});
 const turn=assistant?._turn;
 // The picture belongs to the browser step that took it, as a small thumbnail on that row,
 // and to the one web view in the conversation, which updates in place.
 const step=turn?[...turn.steps.querySelectorAll(".turn-step")].reverse().find(li=>/^browser_/.test(li._toolName||"")&&!li.querySelector(".turn-step-thumb")):null;
 if(step){
  const thumb=document.createElement("button");thumb.type="button";thumb.className="turn-step-thumb";thumb.setAttribute("aria-label","Visa skärmbilden: "+caption);
  const image=document.createElement("img");image.alt="";image.src=src;thumb.append(image);
  thumb.addEventListener("click",event=>{event.preventDefault();openLedgerFrame(src,caption);});
  step.append(thumb);
 }
 progress.shot=src;progress.caption=caption;renderProgressPanel();followChat();
}
const LEDGER_STATUS={proven:{icon:"✓",word:"Bevisad"},failed:{icon:"✕",word:"Fungerar inte"},not_implemented:{icon:"–",word:"Saknas"},not_run:{icon:"○",word:"Inte testad"}};
const LEDGER_FRAME_TEXT={start:"Start",move:"Rörelse",chase:"Fiender jagar","attack-1":"Attack","attack-2":"Träff","attack-3":"Attack",kill:"Besegrad",pickup:"Loot",inventory:"Inventarie",equip:"Utrustning",area:"Nytt område",boss:"Boss",pause:"Paus",death:"Död",restart:"Omstart","contact-sheet":"All grafik",moment:"Stor stund","moment-phone":"Stor stund · mobil","moment-desktop":"Stor stund · dator",spin:"Snurr",win:"Vinst",bonus:"Bonus"};
const frameText=label=>LEDGER_FRAME_TEXT[label]||(s=>s.charAt(0).toUpperCase()+s.slice(1))(String(label).replace(/[-_]+/g," ").replace(/\bphone\b/g,"· mobil").replace(/\bdesktop\b/g,"· dator").trim());
/** The autonomous playtester's claim ledger: a checklist with the frames it actually saw. Only proven rows are claimed. */
function renderClaimLedger(assistant,payload){
 const ledger=payload?.ledger;if(!ledger||!Array.isArray(ledger.claims))return;
 const host=assistant;host.querySelector(".claim-ledger")?.remove();
 const card=document.createElement("section");card.className="claim-ledger";card.dataset.verdict=String(ledger.verdict||"not_run");
 const summary=ledger.summary||{},total=summary.total??ledger.claims.length,proven=summary.proven??ledger.claims.filter(row=>row.status==="proven").length;
 const head=document.createElement("header");
 const title=document.createElement("strong");title.textContent="Speltestarens protokoll";
 const count=document.createElement("span");count.className="claim-ledger-count";count.textContent=proven+" av "+total+" funktioner bevisade";
 const bar=document.createElement("i");bar.className="claim-ledger-bar";bar.style.setProperty("--p",total?Math.round(100*proven/total)+"%":"0%");
 head.append(title,count,bar);
 const note=document.createElement("p");note.className="claim-ledger-note";
 note.textContent="Spelat med riktiga tangent- och musklick. Bara bevisat räknas som klart.";
 const frames=new Map((Array.isArray(payload.frames)?payload.frames:[]).filter(frame=>["image/jpeg","image/png","image/webp"].includes(frame?.mediaType)&&typeof frame.data==="string"&&frame.data.length<1_500_000&&/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data)).map(frame=>[String(frame.label),"data:"+frame.mediaType+";base64,"+frame.data]));
 const list=document.createElement("ul");list.className="claim-ledger-list";
 const provenList=document.createElement("ul");provenList.className="claim-ledger-list";
 const untestedList=document.createElement("ul");untestedList.className="claim-ledger-list";
 const untested=row=>row.status==="not_run"&&row.reason==="PROJECT_REQUIREMENT_NOT_COVERED";
 const order={failed:0,not_implemented:1,not_run:2,proven:3};
 for(const row of [...ledger.claims].sort((a,b)=>(order[a.status]??4)-(order[b.status]??4))){
  const meta=LEDGER_STATUS[row.status]||LEDGER_STATUS.not_run;
  const li=document.createElement("li");li.dataset.status=row.status;
  const icon=document.createElement("span");icon.className="claim-icon";icon.textContent=meta.icon;icon.setAttribute("aria-label",meta.word);
  const text=document.createElement("span");text.className="claim-text";text.textContent=String(row.label||row.id).slice(0,120);
  const why=document.createElement("small");why.textContent=row.status==="proven"?(row.method==="arranged_input"?"Bevisad med testuppställning":"Bevisad"):(row.reasonText||meta.word);
  text.append(why);li.append(icon,text);
  const frameLabel=(row.frames||[]).find(label=>frames.has(label));
  if(frameLabel){const thumb=document.createElement("img");thumb.className="claim-thumb";thumb.alt=frameText(frameLabel);thumb.loading="lazy";thumb.src=frames.get(frameLabel);thumb.addEventListener("click",()=>openLedgerFrame(thumb.src,thumb.alt));li.append(thumb);}
  (untested(row)?untestedList:row.status==="proven"&&ledger.claims.length>8?provenList:list).append(li);
 }
 card.append(head,note,list);
 if(untestedList.childElementCount){
  const fold=document.createElement("details");fold.className="claim-ledger-fold";
  const label=document.createElement("summary");label.textContent=untestedList.childElementCount+(untestedList.childElementCount===1?" krav har":" krav har")+" inget eget speltest än";
  fold.append(label,untestedList);card.append(fold);
 }
 if(provenList.childElementCount){
  const fold=document.createElement("details");fold.className="claim-ledger-fold";
  const label=document.createElement("summary");label.textContent="Visa "+provenList.childElementCount+" bevisade funktioner";
  fold.append(label,provenList);card.append(fold);
 }
 if(frames.size){
  const strip=document.createElement("div");strip.className="claim-ledger-strip";
  for(const [label,src] of frames){const fig=document.createElement("figure");const img=document.createElement("img");img.src=src;img.alt=frameText(label);img.loading="lazy";img.addEventListener("click",()=>openLedgerFrame(src,img.alt));const cap=document.createElement("figcaption");cap.textContent=frameText(label);fig.append(img,cap);strip.append(fig);}
  card.append(strip);
 }
 const anchor=host.querySelector(".message-body");if(anchor)anchor.before(card);else host.append(card);
}
const packUrl=raw=>{const text=String(raw||"");return text.startsWith("/v1/projects/"+projectId+"/asset-packs/")&&!text.includes("..")?text:null;};
const PACK_ROLE_LABEL=[[/high/,"Hög symbol"],[/low/,"Låg symbol"],[/wild/,"Wild"],[/scatter/,"Scatter"],[/bonus|multiplier/,"Bonus"],[/background/,"Bakgrund"],[/logo/,"Logotyp"],[/frame|reel/,"Hjulram"],[/ui|button/,"UI"]];
/** The asset pack, delivered in the chat: a gallery on a transparency grid, per-file and whole-pack downloads. */
function renderAssetPack(assistant,payload){
 const zip=packUrl(payload?.downloadUrl);const items=Array.isArray(payload?.items)?payload.items.filter(item=>packUrl(item?.url)):[];
 if(!items.length)return;
 assistant.querySelector('.asset-pack[data-pack="'+CSS.escape(String(payload.packId||""))+'"]')?.remove();
 const card=document.createElement("section");card.className="asset-pack"+(items.length===1?" single":"");card.dataset.pack=String(payload.packId||"");card.setAttribute("aria-label","Visuellt resultat: "+String(payload.title||"Asset-paket").slice(0,100));
 const head=document.createElement("header");
 const kicker=document.createElement("span");kicker.className="asset-pack-kicker";kicker.textContent="Asset-paket";
 const title=document.createElement("strong");title.textContent=String(payload.title||"Asset-paket").slice(0,100);
 const meta=document.createElement("span");meta.className="asset-pack-meta";
 const mb=Number.isFinite(payload.zipBytes)?(payload.zipBytes/1048576).toLocaleString("sv-SE",{maximumFractionDigits:1})+" MB":"";
 meta.textContent=[items.length+" bilder",items.some(i=>i.transparent)?"transparent PNG":"PNG",Number.isSafeInteger(payload.size)?payload.size+" px":"",mb].filter(Boolean).join(" · ");
 head.append(kicker,title,meta);
 const grid=document.createElement("div");grid.className="asset-pack-grid";
 for(const item of items.slice(0,48)){
  const fig=document.createElement("figure");fig.className="asset-pack-item"+(item.transparent?"":" full");
  const frame=document.createElement("button");frame.type="button";frame.className="asset-pack-frame";frame.setAttribute("aria-label","Visa "+String(item.assetId||"bild"));
  const img=document.createElement("img");img.src=item.url;img.alt=String(item.assetId||"");img.loading="lazy";img.decoding="async";
  frame.append(img);frame.addEventListener("click",()=>openLedgerFrame(item.url,String(item.assetId||"")));
  const cap=document.createElement("figcaption");
  const name=document.createElement("span");name.textContent=String(item.assetId||"").replace(/[-_]+/g," ");
  const role=(PACK_ROLE_LABEL.find(([re])=>re.test(String(item.role||"")))||[])[1];
  const dl=document.createElement("a");dl.href=item.url;dl.download=String(item.assetId||"bild")+".png";dl.className="asset-pack-dl";dl.setAttribute("aria-label","Ladda ner "+String(item.assetId||"bilden"));dl.textContent="↓";
  cap.append(name);if(role){const r=document.createElement("small");r.textContent=role;cap.append(r);}cap.append(dl);
  fig.append(frame,cap);grid.append(fig);
 }
 const actions=document.createElement("div");actions.className="asset-pack-actions";
 if(zip){const main=document.createElement("a");main.className="asset-pack-download";main.href=zip;main.download="";main.textContent="Ladda ner paketet (.zip)";actions.append(main);}
 const sheet=packUrl(payload.contactSheetUrl);
 if(sheet){const b=document.createElement("button");b.type="button";b.className="asset-pack-secondary";b.textContent="Kontaktark";b.addEventListener("click",()=>openLedgerFrame(sheet,"Kontaktark"));actions.append(b);}
 card.append(head,grid,actions);
 const anchor=assistant.querySelector(".message-body");if(anchor)anchor.before(card);else assistant.append(card);
 window.dispatchEvent(new CustomEvent("nyaninja:asset-pack-ready",{detail:{packId:String(payload.packId||""),title:String(payload.title||"Asset-paket"),items:items.slice(0,48).map(item=>({assetId:String(item.assetId||""),role:String(item.role||""),url:item.url,width:item.width,height:item.height,transparent:item.transparent===true}))}}));
}
function openLedgerFrame(src,alt){
 const shade=document.createElement("button");shade.type="button";shade.className="ledger-lightbox";shade.setAttribute("aria-label","Stäng bilden");
 const img=document.createElement("img");img.src=src;img.alt=alt||"Bild från speltestet";shade.append(img);
 const close=()=>{shade.remove();document.removeEventListener("keydown",onKey);};const onKey=e=>{if(e.key==="Escape")close();};
 shade.addEventListener("click",close);document.addEventListener("keydown",onKey);document.body.append(shade);
}
/**
 * Live build board: while NyaNinja builds a game, the stage shows the real production steps as they
 * happen — style, art (each picture as it lands), slot maths, code, build, playtest, saved. Every
 * state comes from a streamed event; nothing is inferred, timed or estimated.
 */
const BOARD_STAGES=[["style","Stil"],["art","Grafik"],["math","Matematik"],["code","Kod"],["build","Bygge"],["test","Speltest"],["saved","Sparat"]];
const BOARD_TOOL_STAGE={web_scaffold_app:"style",game_generate_asset_set:"art",game_generate_asset:"art",game_edit_asset:"art",slot_design_math:"math",project_build:"build",game_install_runtime_kit:"code",game_install_moments:"code",workspace_write_file:"code",workspace_edit_file:"code",workspace_append_file:"code"};
const buildBoard=(()=>{
 let turn=null,el=null,stages={},assets=new Map(),files=new Set(),seenMath=false;
 const ensure=()=>{
  if(el)return el;
  el=document.createElement("section");el.className="build-board";el.id="buildBoard";el.setAttribute("aria-label","Bygget live");
  el.innerHTML='<header class="bb-head"><span class="bb-kicker">Bygger live</span><strong class="bb-title">Projekt</strong><span class="bb-now" role="status" aria-live="polite"></span></header>'+
   '<ol class="bb-stages"></ol><div class="bb-body"><div class="bb-col bb-art" hidden><h3>Grafik</h3><div class="bb-assets"></div></div>'+
   '<div class="bb-col bb-math" hidden><h3>Matematik</h3><dl class="bb-math-grid"></dl></div>'+
   '<div class="bb-col bb-test" hidden><h3>Speltest</h3><div class="bb-frames"></div><p class="bb-verdict"></p></div>'+
   '<div class="bb-col bb-code" hidden><h3>Kod</h3><ul class="bb-files"></ul></div></div>';
  $("#gameRoom").append(el);return el;
 };
 const renderStages=()=>{
  const list=el.querySelector(".bb-stages");list.replaceChildren();
  for(const [id,label] of BOARD_STAGES){
   // Render only stages that the stream has actually observed; do not imply a fixed pipeline.
   if(!stages[id]||(id==="math"&&!seenMath))continue;
   const li=document.createElement("li");li.className="bb-stage";li.dataset.state=stages[id];
   li.innerHTML='<i aria-hidden="true"></i><span></span>';li.querySelector("span").textContent=label;
   list.append(li);
  }
 };
 const mark=(id,state)=>{
  if(!id)return;
  // A step another step takes over from is done if it produced something (code: saved files), otherwise paused.
  if(state==="active")for(const key of Object.keys(stages))if(stages[key]==="active"&&key!==id)stages[key]=key==="code"&&files.size?"done":"paused";
  if(stages[id]==="done"&&state==="active")return;
  stages[id]=state;renderStages();
 };
 const reset=assistant=>{
  turn=assistant;stages={};assets=new Map();files=new Set();seenMath=false;ensure();
  el.querySelector(".bb-title").textContent=$("#projectTitle")?.textContent||"Projekt";el.querySelector(".bb-now").textContent="";
  for(const sel of [".bb-assets",".bb-math-grid",".bb-frames",".bb-files"])el.querySelector(sel).replaceChildren();
  const verdict=el.querySelector(".bb-verdict");verdict.textContent="";delete verdict.dataset.verdict;
  for(const col of el.querySelectorAll(".bb-col"))col.hidden=true;
  renderStages();
  $("#gameRoom").classList.add("building");studioHasNews();
 };
 const isGameEvent=p=>/^(?:web_scaffold_app|game_|slot_|project_build)/.test(String(p?.toolName||""))||/^(asset_item_|art_bible_|slot_math|playtest|exploration|game_saved|closing_build|closing_retest)/.test(String(p?.phase||""));
 const assetTile=(id,state,path)=>{
  const host=el.querySelector(".bb-assets");el.querySelector(".bb-art").hidden=false;
  let tile=assets.get(id);
  if(!tile){tile=document.createElement("figure");tile.className="bb-asset";tile.innerHTML='<span class="bb-asset-img"></span><figcaption></figcaption>';tile.querySelector("figcaption").textContent=id;host.append(tile);assets.set(id,tile);}
  tile.dataset.state=state;
  if(path&&state==="done"&&projectId){
   const img=new Image();img.alt=id;img.decoding="async";
   img.src="/v1/projects/"+encodeURIComponent(projectId)+"/asset?path="+encodeURIComponent(String(path).replace(/^public\//,""));
   img.addEventListener("load",()=>{const slot=tile.querySelector(".bb-asset-img");slot.replaceChildren(img);tile.classList.add("loaded");},{once:true});
  }
 };
 const status=(assistant,p)=>{
  if(!p||typeof p!=="object")return;
  if(turn!==assistant){if(!isGameEvent(p))return;reset(assistant);}
  const phase=String(p.phase||"");
  if(p.label)el.querySelector(".bb-now").textContent=String(p.label).slice(0,140);
  const toolStage=BOARD_TOOL_STAGE[p.toolName];
  if(phase==="tool"&&toolStage){if(toolStage==="math"){seenMath=true;}mark(toolStage,"active");}
  if(phase==="tool_complete"&&toolStage)mark(toolStage,p.tone==="error"?"warn":"done");
  if(phase.startsWith("art_bible_"))mark("style","done");
  if(phase==="asset_item_started"){mark("art","active");assetTile(p.subject||"bild","working",null);}
  if(phase==="asset_item_completed"){mark("art","active");assetTile(p.subject||"bild","done",p.path);}
  if(phase==="asset_item_failed")assetTile(p.subject||"bild","failed",null);
  if(phase==="slot_math_started"){seenMath=true;mark("math","active");}
  if(phase==="slot_math"){
   seenMath=true;mark("math",p.tone==="success"?"done":"warn");
   const grid=el.querySelector(".bb-math-grid");el.querySelector(".bb-math").hidden=false;grid.replaceChildren();
   const pct=bp=>(Math.round(bp/10)/10).toLocaleString("sv-SE")+" %";
   const rows=[["RTP",Number.isSafeInteger(p.rtpBp)?pct(p.rtpBp):null],["Vinstfrekvens",Number.isSafeInteger(p.hitRateBp)?pct(p.hitRateBp):null],["Free spins",Number.isSafeInteger(p.featureEvery)?"1 på "+p.featureEvery:null],["Volatilitet",{low:"Låg",medium:"Medel",high:"Hög","very high":"Mycket hög"}[p.volatility]||null],["Största vinst",Number.isSafeInteger(p.maxWinX)?p.maxWinX.toLocaleString("sv-SE")+"×":null],["Feature buy",Number.isSafeInteger(p.buyCost)?p.buyCost+"× insats":null]];
   for(const [k,v] of rows){if(!v)continue;const dt=document.createElement("dt");dt.textContent=k;const dd=document.createElement("dd");dd.textContent=v;grid.append(dt,dd);}
  }
  if(phase==="workspace_saved"&&typeof p.path==="string"){
   mark("code","active");files.add(p.path);el.querySelector(".bb-code").hidden=false;
   const ul=el.querySelector(".bb-files");ul.replaceChildren(...[...files].slice(-8).map(path=>{const li=document.createElement("li");li.textContent=path;return li;}));
   workspacePanel.refresh();
  }
  if(phase==="closing_build")mark("build","active");
  if(phase==="playtest"){mark("test",p.tone==="working"?"active":p.tone==="success"?"done":"warn");el.querySelector(".bb-test").hidden=false;}
  if(phase==="exploration"){
   el.querySelector(".bb-test").hidden=false;
   const verdict=el.querySelector(".bb-verdict");
   if(!verdict.dataset.verdict||verdict.dataset.verdict==="exploration_only"){
    verdict.dataset.verdict="exploration_only";
    verdict.textContent=String(p.label||"Provar spelet · detta är inte ett godkänt speltest").slice(0,180);
    mark("test",p.tone==="working"?"active":"warn");
   }
  }
  if(phase==="game_saved"){mark("saved","done");if(p.title){el.querySelector(".bb-title").textContent=p.title;titleCurrentProject(p.title);}gameLibraryItems=[];loadGameLibrary();}
 };
 const ledger=(assistant,payload)=>{
  if(turn!==assistant||!el)return;
  const led=payload?.ledger;if(!led)return;
  el.querySelector(".bb-test").hidden=false;
  const sum=led.summary||{};
  el.querySelector(".bb-verdict").textContent=(led.verdict==="proven"?"Allt bevisat":led.verdict==="partial"?"Delvis bevisat":led.verdict==="unplayable"?"Inte spelbart än":"Ej testat")+(Number.isSafeInteger(sum.total)?" · "+(sum.proven??0)+" av "+sum.total:"");
  el.querySelector(".bb-verdict").dataset.verdict=String(led.verdict||"");
  mark("test",led.verdict==="proven"?"done":"warn");
  const frames=(Array.isArray(payload.frames)?payload.frames:[]).filter(f=>f&&f.mediaType==="image/jpeg"&&typeof f.data==="string"&&/^[A-Za-z0-9+/]+=*$/.test(f.data)).slice(0,4);
  el.querySelector(".bb-frames").replaceChildren(...frames.map(f=>{const img=document.createElement("img");img.alt="Speltestbild "+String(f.label||"");img.src="data:image/jpeg;base64,"+f.data;return img;}));
 };
 const finish=(assistant,meta)=>{
  if(turn!==assistant||!el)return;
  for(const key of Object.keys(stages))if(stages[key]==="active")stages[key]=key==="code"&&files.size?"done":"paused";
  if(meta.projectOutcome?.status&&meta.projectOutcome.status!=="passed"&&stages.test==="done"){
   stages.test="warn";
   const verdict=el.querySelector(".bb-verdict");
   verdict.dataset.verdict="not_run";verdict.textContent=turnVerdict(meta).text;
   el.querySelector(".bb-frames").replaceChildren();
  }
  renderStages();el.classList.add("finished");el.querySelector(".bb-kicker").textContent="Senaste bygget";
 };
 /** A build belongs to its conversation: switching chats takes it off Studio. */
 const clear=()=>{el?.remove();el=null;turn=null;$("#gameRoom").classList.remove("building");$("#studioEmpty").hidden=studioHasContent();};
 return {status,ledger,finish,clear};
})();
/** The same handlers for every stream: a new message, a resumed run and a recovered one. */
function turnStreamHandlers(assistant,body,onDone){
 const streamProjectId=projectId,streamAccessKey=projectAccessKey;
 const ownsStream=()=>projectId===streamProjectId&&projectAccessKey===streamAccessKey&&assistant.isConnected;
 return {
  onDelta:text=>{if(ownsStream()){appendDraft(body,text);if(text)noteTurnProgress(assistant);}},
  onStatus:(label,state={})=>{if(!ownsStream())return;turnEvent(assistant,{...state,label});buildBoard.status(assistant,{...state,label});},
  onHeartbeat:()=>{if(ownsStream())noteTurnSignal(assistant);},
  onArtifact:payload=>{if(!ownsStream())return;const digest=payload?.artifactDigest;if(!/^[a-f0-9]{64}$/.test(digest||""))return;const url=projectArtifactUrl(payload?.artifactUrl,digest);if(!url)return;assistant._gameArtifactUrl=url;let link=assistant.querySelector(".turn-live-preview");if(!link){link=document.createElement("button");link.type="button";link.className="turn-live-preview";assistant.append(link);}const previous=link.dataset.digest;if(previous!==digest){link.dataset.digest=digest;link.dataset.revision=String(Number(link.dataset.revision||0)+1);}link.textContent="Öppna byggd version "+link.dataset.revision;link.title="Byggd mellanversion · slutlig verifiering kan återstå";link.onclick=()=>{if(ownsStream())showProjectPreview(null,url);};if(!studioDismissed)showProjectPreview(null,url);},
  onPlan:payload=>{if(ownsStream()){renderMissionPlan(assistant,payload);noteTurnProgress(assistant);}},
  onApprovalRequired:payload=>{if(!ownsStream())return;renderOwnerApproval(assistant,payload);followChat();},
  onOwnerDecisionRequired:payload=>{if(!ownsStream())return;renderOwnerDecision(assistant,payload);followChat();},
  onReset:(payload)=>{if(!ownsStream())return;setPlainBody(body,"");if(payload?.live&&payload.fresh&&assistant._turn){const turn=assistant._turn;turn.steps.replaceChildren();turn.open=[];turn.count=0;}},
  onHandoff:payload=>{if(!ownsStream())return;renderBrowserHandoff(assistant,payload);followChat();},
  onScreenshot:payload=>{if(ownsStream())renderAgentScreenshot(assistant,payload);},
  onSources:payload=>{
   if(!ownsStream())return;
   const next=Array.isArray(payload?.sources)?payload.sources.filter(item=>{try{return ["http:","https:"].includes(new URL(item.url).protocol);}catch{return false;}}).slice(0,12):[];
   if(next.length){progress.sources=next;renderProgressPanel();}
  },
  onLedger:payload=>{if(!ownsStream())return;renderClaimLedger(assistant,payload);buildBoard.ledger(assistant,payload);followChat();},
  onAssetPack:payload=>{if(!ownsStream())return;renderAssetPack(assistant,payload);followChat();},
  onTerminalOutput:payload=>{if(ownsStream())renderTerminalOutput(assistant,payload);},
  onDone:meta=>{
   if(!ownsStream())return;
   // Streaming artifacts are previews. Only the final outcome can select a playable version.
   const outcome=meta.projectOutcome;
   // Durable receipts omit the signed URL. Rejoin it only for the same project and digest.
   const draft=projectArtifactUrl(assistant._gameArtifactUrl);
   const verified=outcome?.status==="passed"&&outcome.artifactDigest
    ?projectArtifactUrl(outcome.artifactPreviewUrl??draft,outcome.artifactDigest):null;
   if(draft&&draft!==verified)closeProjectPreview();
   if(outcome?.status==="passed"){
    meta={...meta,projectOutcome:{...outcome,artifactPreviewUrl:verified}};
   }else if(outcome?.status||draft){
    assistant._gameArtifactUrl=null;
    assistant.querySelector('.claim-ledger[data-verdict="proven"]')?.remove();
   }
   if(meta.missionBudget&&typeof meta.missionBudget==="object")applyMissionBudget(meta.missionBudget);
   else if(["completed","completed_with_caveat","blocked","failed","cancelled"].includes(meta.status)&&!Number.isFinite(progress.budgetUsd)&&progress.costUsd===0){
    progress.budgetUsd=null;progress.remainingUsd=null;renderProgressPanel();
    const cost=$("#progressCost");if(cost){cost.hidden=false;cost.textContent="Kostnad: Okänt";$("#progressPanel").hidden=false;}
   }
   const doneSources=Array.isArray(meta.sourcesRead)&&meta.sourcesRead.length?meta.sourcesRead:Array.isArray(meta.sources)?meta.sources:[];
   if(doneSources.length){progress.sources=doneSources.filter(item=>{try{return ["http:","https:"].includes(new URL(item.url).protocol);}catch{return false;}}).slice(0,12);renderProgressPanel();}
   buildBoard.finish(assistant,meta);return onDone?.(meta);
  }
 };
}
function addChatMessage(role,content,{image=null,streaming=false}={}){
 const log=$("#chatLog"),item=document.createElement("div"),speaker=document.createElement("span"),body=document.createElement("div");
 item.className="chat-message "+role;speaker.className="speaker";speaker.textContent=role==="user"?"Du":"NyaNinja";
 body.className="message-body";body.textContent=content;item.append(speaker,body);
 if(image){const preview=document.createElement("img");preview.className="message-image";preview.src=image;preview.alt="Bifogad skärmbild";item.append(preview);}
 if(role==="user"){
  item._text=String(content||"");
  item.append(iconButton("message-edit","Redigera och skicka igen","edit",()=>{
   const input=$("#commandInput");if($("#commandForm").classList.contains("busy")){toast("Vänta tills NyaNinja är klar.");return;}
   input.value=item._text;fitComposer();input.focus();input.setSelectionRange(input.value.length,input.value.length);
  }));
 }
 log.append(item);log.classList.add("active");renderProjectTitle();syncComposerContext();
 if(streaming)createTurn(item);
 if(role==="user")log._pinned=true;
 followChat(role==="user");
 return item;
}
/** Change the send button's label but keep its icon. */
function setSendLabel(button,label){let text=button.querySelector(".send-label");if(!text){text=document.createElement("span");text.className="send-label";button.prepend(text);}text.textContent=label;}
/* ── Composer ───────────────────────────────────────────────────────────────
 * One button that is always the right action: Skicka, Stoppa while a run can be
 * stopped, Klar while NyaNinja waits for you in the browser. The text field grows
 * with what you write; Enter sends and Shift+Enter makes a new line. */
const COMPOSER_LABELS={idle:"Skicka",stop:"Stoppa",stopping:"Stoppar…",locked:"Arbetar…",handoff:"Klar"};
function renderComposer(){
 const form=$("#commandForm"),input=$("#commandInput"),send=form.querySelector(".send"),attach=$("#attachScreenshot");
 const busy=form.classList.contains("busy"),handoff=form.classList.contains("handoff-waiting");
 const mode=handoff?"handoff":!busy?"idle":form.dataset.stopping==="true"?"stopping":activeChatController?"stop":"locked";
 form.dataset.mode=mode;
 input.disabled=busy&&!handoff;
 send.disabled=mode==="locked"||mode==="stopping";
 if(attach)attach.disabled=busy;
 setSendLabel(send,COMPOSER_LABELS[mode]);
 send.setAttribute("aria-label",mode==="stop"?"Stoppa körningen":mode==="handoff"?"Jag är klar, fortsätt":COMPOSER_LABELS[mode]);
 if(!busy)delete form.dataset.stopping;
 // The credits widget shows a visible "Stoppa" for as long as something is running.
 window.dispatchEvent(new CustomEvent("nyaninja:run",{detail:{busy,mode,missionId:activeMissionId||null}}));
}
window.addEventListener("nyaninja:stop",()=>stopActiveRun());
function setComposerBusy(on){const form=$("#commandForm");form.classList.toggle("busy",on);if(!on)delete form.dataset.stopping;renderComposer();}
function stopActiveRun(){
 if(!activeChatController)return;
 // The run lives on the server now; closing this connection alone would only stop listening.
 if(liveCursor&&liveCursor.missionId===activeMissionId){
  fetch(liveRunPath(liveCursor.missionId)+"/stop",{method:"POST",headers:{"x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",keepalive:true}).catch(()=>{});
  liveCursor=null;
 }
 $("#commandForm").dataset.stopping="true";renderComposer();activeChatController.abort();
}
function fitComposer(){const input=$("#commandInput");input.style.height="";
 input.style.overflowY="hidden";
 if(input.value){
  input.style.height=Math.min(Math.max(input.scrollHeight,40),168)+"px";
  if(input.scrollHeight>input.clientHeight)input.style.overflowY="auto";
 }
 // An empty composer shows a quiet send button; text makes it the one lit control on the page.
 const form=$("#commandForm");if(form)form.dataset.empty=input.value.trim()?"false":"true";}
function sendChatMessage(text){
 const form=$("#commandForm"),input=$("#commandInput");
 if(form.classList.contains("busy")){toast("Vänta tills NyaNinja är klar, eller stoppa körningen.");return;}
 input.value=String(text||"").slice(0,4000);fitComposer();form.requestSubmit();
}
$("#commandInput").addEventListener("input",fitComposer);fitComposer();
// Wrapping can change without a keystroke, e.g. when opening the split view.
let composerWidth=0;
new ResizeObserver(([entry])=>{
 const width=entry.contentRect.width;
 if(width!==composerWidth){composerWidth=width;fitComposer();}
}).observe($("#commandInput"));
$("#commandInput").addEventListener("keydown",e=>{
 if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();$("#commandForm").requestSubmit();}
});
let pendingHandoff=null;
const HANDOFF_PLACEHOLDER='Skriv "klar" när du är färdig – eller ge NyaNinja nya instruktioner';
function setHandoffWaiting(on){
 const form=$("#commandForm"),input=$("#commandInput");
 form.classList.toggle("handoff-waiting",on);
 if(on){
  if(!("placeholder" in input.dataset))input.dataset.placeholder=input.placeholder;
  if(!("ariaLabel" in input.dataset))input.dataset.ariaLabel=input.getAttribute("aria-label")||"";
  input.placeholder=HANDOFF_PLACEHOLDER;
  input.setAttribute("aria-label","Skriv när du är klar med webbläsarsteget eller ge NyaNinja nya instruktioner");
  setOperatorState("Väntar på dig","warning");
 }else{
  if("placeholder" in input.dataset){input.placeholder=input.dataset.placeholder;delete input.dataset.placeholder;}
  if("ariaLabel" in input.dataset){if(input.dataset.ariaLabel)input.setAttribute("aria-label",input.dataset.ariaLabel);else input.removeAttribute("aria-label");delete input.dataset.ariaLabel;}
 }
 renderComposer();
}
const HANDOFF_REASON_LABELS={auth:"Inloggning",captcha:"CAPTCHA",payment:"Betalning",manual:"Manuellt steg"};
function endHandoffWaiting(state,verification=null){
 if(!pendingHandoff)return;
 const handoff=pendingHandoff,card=handoff.card;
 if($("#projectPreview").classList.contains("browser-live"))closeProjectPreview();
 setTurnClockPaused(handoff.assistant?._turn,false);pendingHandoff=null;setHandoffWaiting(false);
 if(handoff.assistant?._turn)renderTurnMeta(handoff.assistant._turn);
 if(card?.isConnected&&state){
  card.dataset.state=state;
  const vStatus=verification?.status||null;
  card._title.textContent=vStatus==="handoff_declined"?"Överlämning avbruten":vStatus==="handoff_still_blocked"?"Blockerare kvarstår · NyaNinja granskar":state==="released"?"Du är klar · NyaNinja fortsätter":state==="sent"?"Bekräftelsen är skickad":"Överlämningen avslutades";
  card._message.textContent=verification?.summary||(state==="released"?"Webbläsaren är tillbaka hos NyaNinja.":state==="sent"?"Ditt svar har tagits emot.":"Körningen avslutades medan den väntade på dig.");
  card._status.textContent=vStatus==="handoff_declined"?"NyaNinja pausar utan att fråga igen.":vStatus==="handoff_still_blocked"?"NyaNinja inspekterar fliken innan nästa steg.":state==="released"?"NyaNinja fortsätter i samma webbläsarsession.":"";
  card._actions.replaceChildren();
 }
}
function ownerStillHoldsBrowser(signal){
 if(pendingHandoff?.accepted)endHandoffWaiting("sent");
 return pendingHandoff?.card?.dataset.state==="waiting"&&signal?.aborted!==true;
}
async function releaseHandoff(message,{silent=false}={}){
 const handoff=pendingHandoff;if(!handoff||handoff.releasing||handoff.missionId!==activeMissionId)return false;
 handoff.releasing=true;
 if($("#projectPreview").classList.contains("browser-live"))closeProjectPreview();
 const text=String(message||"Klar").trim().slice(0,2000)||"Klar";
 for(const button of handoff.card._actions.querySelectorAll("button:not(.handoff-cancel)"))button.disabled=true;
 handoff.card._status.textContent="Skickar till NyaNinja…";
 try{
  const response=await fetch("/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(handoff.missionId)+"/handoff/release",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",redirect:"error",signal:AbortSignal.timeout(15000),body:JSON.stringify({message:text,handoffId:handoff.handoffId||undefined})});
  if(!response.ok)throw new Error("HTTP_"+response.status);
  const receipt=await response.json();
  if(receipt?.ok!==true||receipt.missionId!==handoff.missionId)throw new Error("HANDOFF_RELEASE_UNCONFIRMED");
  if(activeMissionId!==handoff.missionId||(pendingHandoff!==handoff&&handoff.card.dataset.state!=="released"))return false;
  if(!silent){
   const log=$("#chatLog"),assistant=handoff.assistant,item=addChatMessage("user",text);
   if(assistant?.isConnected){log.insertBefore(item,assistant.nextSibling);}
  }
  // HTTP 202 confirms the reply was recorded, not that the browser resumed.
  // The release frame can arrive on either side of the HTTP acknowledgement.
  if(pendingHandoff===handoff){
   handoff.accepted=true;
   handoff.card._status.textContent="Mottaget · NyaNinja tar över…";
   if(!activeChatController)endHandoffWaiting("sent");
  }
  return true;
 }catch(error){
  if(pendingHandoff!==handoff)return false;
  handoff.releasing=false;
  handoff.card._status.textContent="Kunde inte nå NyaNinja ("+String(error.message||error).slice(0,40)+"). Försök igen.";
  for(const button of handoff.card._actions.querySelectorAll("button"))button.disabled=false;
  return false;
 }
}
function renderBrowserHandoff(assistant,payload){
 if(payload?.missionId&&payload.missionId!==activeMissionId)return;
 if(payload?.released){
  if(pendingHandoff?.assistant===assistant&&(payload.handoffId||null)===pendingHandoff.handoffId)endHandoffWaiting(payload.verification?.status==="handoff_declined"?"ended":"released",payload.verification||null);
  return;
 }
 const liveUrl=normalizeBrowserLiveViewUrl(typeof payload?.url==="string"?payload.url:"");
 if(!liveUrl)return;
 const waiting=payload.waiting===true&&typeof (payload.missionId||activeMissionId)==="string";
 const same=pendingHandoff?.assistant===assistant&&pendingHandoff.handoffId===(payload.handoffId||null);
 if(same&&pendingHandoff.releasing)return;
 if(pendingHandoff&&!same)endHandoffWaiting("ended");
 const panel=ensureWebView(assistant);
 if(!panel)return;
 panel.classList.add("browser-handoff");panel.setAttribute("aria-live","polite");
 if(!panel._title){
  const title=document.createElement("strong"),message=document.createElement("p"),meta=document.createElement("div"),actions=document.createElement("div"),status=document.createElement("p");
  meta.className="handoff-meta";actions.className="handoff-actions";status.className="handoff-status";
  panel.append(title,message,meta,actions,status);
  panel._title=title;panel._message=message;panel._meta=meta;panel._actions=actions;panel._status=status;
 }
 assistant._handoffCard=panel;
 panel.dataset.state=waiting?"waiting":"handed_over";
 const takeover=payload?.takeover&&typeof payload.takeover==="object"?payload.takeover:null;
 const reasonBadge=takeover?.reason&&HANDOFF_REASON_LABELS[takeover.reason]?HANDOFF_REASON_LABELS[takeover.reason]:null;
 panel._title.textContent=waiting?(reasonBadge?"Din tur · "+reasonBadge:"Din tur i webbläsaren"):"Öppna webbläsaren";
 panel._message.textContent=takeover?.instruction||payload?.reason||(waiting
  ?"Logga in eller slutför steget i webbläsaren. Uppdraget är pausat och fortsätter här när du är klar."
  :"NyaNinja behöver att du slutför ett steg i webbläsaren.");
 let host=takeover?.domain||"Säker webbläsarsession";
 if(!takeover?.domain){try{host=new URL(payload.pageUrl||liveUrl.href).hostname.replace(/^www\./,"");}catch{}}
 const metaLabel=takeover?.idpDomain&&takeover.idpDomain!==host?host+" via "+takeover.idpDomain:host;
 panel._meta.textContent=reasonBadge?reasonBadge+" · "+metaLabel:metaLabel;
 const hostNode=panel.querySelector(".web-view-host");
 if(hostNode)hostNode.textContent=host;
 const take=document.createElement("button");take.type="button";take.className="button-primary handoff-takeover";take.textContent="Ta över";
 take.addEventListener("click",()=>{showBrowserLiveView(liveUrl,payload.pageUrl);});
 const open=document.createElement("button");open.type="button";open.className="secondary handoff-open";open.textContent="Öppna i egen flik";
 open.addEventListener("click",()=>window.open(liveUrl.href,"_blank","noopener,noreferrer"));
 const done=document.createElement("button");done.type="button";done.className=waiting?"secondary handoff-return":"button-primary";
 if(waiting){
  done.textContent="Jag är klar";done.addEventListener("click",()=>{
   if(activeChatController)return releaseHandoff("Klar");
   // A disconnected stream needs the same explicit continuation as the composer.
   if($("#commandInput").value.trim()){toast("Skicka eller rensa din instruktion i chatten först.");return;}
   $("#commandForm").requestSubmit();
  });
  const stop=document.createElement("button");stop.type="button";stop.className="handoff-cancel";stop.textContent="Avbryt uppdraget";
  stop.addEventListener("click",()=>{
   endHandoffWaiting("ended");
   // stopActiveRun no-ops without a local AbortController; still stop a hosted live run.
   if(activeChatController)stopActiveRun();
   else if(liveCursor?.missionId===(payload.missionId||activeMissionId)){
    fetch(liveRunPath(liveCursor.missionId)+"/stop",{method:"POST",headers:{"x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",keepalive:true}).catch(()=>{});
    liveCursor=null;
   }
  });panel._stop=stop;
  panel._status.textContent="Välj ett fält i webbvyn och använd Skriv här. Skriv aldrig lösenord i chatten.";
  setTurnClockPaused(assistant._turn,true);
  pendingHandoff={missionId:payload.missionId||activeMissionId,handoffId:payload.handoffId||null,assistant,card:panel};setHandoffWaiting(true);
 }else{
  done.textContent="Lämna tillbaka";
  done.addEventListener("click",()=>{const input=$("#commandInput");input.value="Jag är klar med inloggningen. Fortsätt automatiskt där du pausade i samma webbläsarsession.";$("#commandForm").requestSubmit();});
  panel._status.textContent="";
 }
 panel._actions.replaceChildren(...[take,open,done,panel._stop].filter(Boolean));
 followChat();
}
function updateComposerContext(hasImage){
 const input=$("#commandInput"),form=$("#commandForm");
 if(!input||form.classList.contains("handoff-waiting"))return;
 input.placeholder=hasImage?"Vad vill du att jag ska titta efter i bilden?":"Fråga NyaNinja…";
 input.setAttribute("aria-label",hasImage?"Beskriv vad NyaNinja ska undersöka i den bifogade bilden":"Beskriv vad du vill bygga, ändra eller undersöka");
 syncComposerContext();
}
function syncComposerContext(){
 const project=$("#contextProject"),search=$("#contextSearch"),budget=$("#missionBudgetControl");
 const headerProject=($("#projectTitle")?.textContent||"").trim();
 if(project){const title=headerProject||"Nytt projekt";project.textContent=title;project.title=title;project.hidden=Boolean(headerProject);}
 if(search)search.hidden=true;
 if(budget)budget.hidden=$("#chatLog")?.classList.contains("active")===true;
 const context=$("#composerContext");
 if(context)context.hidden=[project,search,budget].every(chip=>!chip||chip.hidden);
}
function setAttachment(dataUrl,name){
 pendingScreenshot=dataUrl;$("#attachmentPreview").src=dataUrl;$("#attachmentName").textContent=name.slice(0,44);$("#chatAttachment").classList.add("active");updateComposerContext(true);
}
function clearAttachment(){attachmentGeneration++;pendingScreenshot=null;$("#chatAttachment").classList.remove("active");const picker=$("#chatImageInput");if(picker)picker.value="";updateComposerContext(false);}
$("#attachScreenshot").addEventListener("click",()=>$("#chatImageInput").click());
async function prepareChatAttachment(file,name,success){
 const generation=++attachmentGeneration,project=projectId,mission=activeMissionId;
 const current=()=>generation===attachmentGeneration&&project===projectId&&mission===activeMissionId;
 try{const image=await compressScreenshot(file);if(!current())return;setAttachment(image,name);toast(success);}
 catch(error){if(current())toast(error.message||"Bilden kunde inte bifogas");}
}
$("#chatImageInput").addEventListener("change",event=>{
 const file=event.currentTarget.files?.[0];if(!file)return;
 event.currentTarget.value="";
 void prepareChatAttachment(file,file.name,"Bilden är bifogad till nästa meddelande");
});
async function compressScreenshot(file){
 const visual=await import("./visual-observation.js");
 return visual.compressScreenshot(file);
}
$("#removeAttachment").addEventListener("click",clearAttachment);
$("#commandForm").addEventListener("paste",async e=>{
 const item=[...(e.clipboardData?.items||[])].find(x=>x.type.startsWith("image/"));
 if(!item)return;
 e.preventDefault();const file=item.getAsFile();if(!file)return;
 await prepareChatAttachment(file,"Skärmbild från urklipp","Skärmbilden klistrades in i chatten");
});
$("#commandForm").addEventListener("dragover",e=>{e.preventDefault();$("#commandForm").classList.add("drag-over");});
$("#commandForm").addEventListener("dragleave",()=>$("#commandForm").classList.remove("drag-over"));
$("#commandForm").addEventListener("drop",async e=>{
 e.preventDefault();$("#commandForm").classList.remove("drag-over");const file=[...(e.dataTransfer?.files||[])].find(x=>x.type.startsWith("image/"));if(!file)return;
 await prepareChatAttachment(file,file.name,"Skärmbilden är bifogad till nästa meddelande");
});

function chatHttpFailureCopy(code){
 const messages={
  CHAT_HISTORY_INVALID:"Den sparade chatten kunde inte skickas vidare. Ladda om sidan och försök igen.",
  CHAT_RATE_LIMITED:"Du har skickat många meddelanden på kort tid. Vänta en liten stund och försök igen.",
  CHAT_BUSY:"NyaNinja arbetar redan med andra förfrågningar. Försök igen om en liten stund.",
  LIVE_RUN_TIMED_OUT:"Körningen stoppades automatiskt vid den serverstyrda tidsgränsen. Inget fortsätter i bakgrunden; granska sparade steg och fortsätt uttryckligen om du vill.",
  XAI_RATE_LIMITED:"Modellen är tillfälligt överbelastad. Försök igen om en liten stund.",
  PROJECT_ACCESS_DENIED:"Projektets ägarverifiering kunde inte godkänna åtkomsten.",
  PROJECT_ACCESS_STORE_UNAVAILABLE:"Projektets ägarverifiering är tillfälligt otillgänglig.",
  XAI_API_KEY_NOT_CONFIGURED:"AI-anslutningen är inte konfigurerad just nu.",
  MISSION_RUN_ALREADY_ACTIVE:"NyaNinja arbetar redan i det här uppdraget. Du följer samma körning.",
  LIVE_RUN_PAUSED:"Körningen pausades. Öppna uppdraget igen och fortsätt själv om du vill.",
  LIVE_RUN_FAILED:"Körningen misslyckades innan den blev klar. Ingenting startas om automatiskt.",
  LIVE_RUN_ENDED:"Körningen är avslutad. Hämta resultatet från uppdragshistoriken.",
  LIVE_RUN_NOT_FOUND:"Den live-körningen finns inte längre på servern. Ingenting startas om automatiskt.",
  CHAT_MISSION_COST_AUTHORIZE_INVALID:"Uppdragsbudgeten måste vara ett belopp upp till $5.",
  CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED:"Bara du som ägare kan höja uppdragsbudgeten.",
  CHAT_MISSION_COST_AUTHORIZE_UNAVAILABLE:"Uppdragsbudgeten kunde inte sparas just nu. Försök igen om en liten stund.",
  MISSION_COST_AUTHORIZE_AFTER_SPEND:"Uppdragsbudgeten kan bara höjas innan uppdraget har börjat förbruka.",
  MISSION_COST_AUTHORIZE_CAPPED:"Den här uppdragsbudgeten är redan sänkt och kan inte höjas igen.",
  MISSION_COST_AUTHORIZE_LOCKED:"Uppdragsbudgeten är redan satt för det här uppdraget.",
  MISSION_COST_AUTHORIZE_PROJECT_MISMATCH:"Uppdragsbudgeten hör till ett annat projekt.",
  MISSION_COST_AUTHORIZE_BELOW_CURRENT:"Den valda uppdragsbudgeten är lägre än den budget som redan gäller.",
  MISSION_COST_AUTHORIZE_MAX_EXCEEDED:"Uppdragsbudgeten kan vara högst $5.",
  CHAT_MESSAGE_INVALID:"Meddelandet är tomt eller längre än 4000 tecken. Korta texten och skicka igen."
 };
 return messages[code]||"Jag kunde inte starta förfrågan just nu. Inget obekräftat projektarbete har markerats som klart.";
}
/**
 * Where this browser is in the mission's live run: the host's epoch and the last event seen.
 * A dropped connection re-attaches from exactly here instead of sending the message again.
 */
let liveCursor=null;
let liveStream=null;
/** What a model call or an image cost, handed to the credits widget (credits.js), which keeps the per-mission total. */
function reportCost(event,payload,missionId,epoch){
 let costUsd=null,kind=null,estimated=false;
 if(event==="status"&&payload.telemetry&&Number.isFinite(payload.telemetry.costUsd)){costUsd=payload.telemetry.costUsd;kind="model";estimated=payload.telemetry.costSource!=="provider";}
 else if(event==="activity"&&payload.kind==="workspace.asset_budget_updated"&&Number.isFinite(payload.details?.costUsd)){costUsd=payload.details.costUsd;kind="image";estimated=payload.details.costSource!=="provider";}
 if(Number.isFinite(payload?.runCostUsd)&&payload.runCostUsd>=0){progress.costUsd=payload.runCostUsd;renderProgressPanel();}
 if(payload?.missionBudget&&typeof payload.missionBudget==="object"){
  applyMissionBudget(payload.missionBudget);
 }
 else if(costUsd!==null){progress.costUsd=Math.round((progress.costUsd+costUsd)*10000)/10000;renderProgressPanel();}
 if(costUsd===null||!Number.isSafeInteger(payload.seq))return;
 window.dispatchEvent(new CustomEvent("nyaninja:cost",{detail:{missionId,epoch:epoch||"direct",seq:payload.seq,costUsd,kind,estimated}}));
}
const STREAM_STALL_MS=40_000;
function liveRunPath(missionId){return "/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(missionId)+"/live";}
async function streamChat({message,history,image,webSearch,clientMessageId,signal,attach=null,ownerContinuation=null,authorizeMissionCostUsd=null,onDelta,onStatus,onHeartbeat,onActivity,onPlan,onApprovalRequired,onOwnerDecisionRequired,onReset,onDone,onHandoff,onScreenshot,onSources,onTerminalOutput,onLedger,onAssetPack,onArtifact}){
 // Only an initial owner-triggered run may create a Mission. A reconnect must retain
 // the exact Mission identity it is attaching to and must never manufacture a new one.
 if(!attach)ensureActiveMissionId();
 const missionId=activeMissionId;
 if(!missionId)throw new Error("MISSION_ID_REQUIRED");
 const response=attach
  ?await fetch(liveRunPath(missionId)+"?after="+attach.after+"&epoch="+encodeURIComponent(attach.epoch||""),{headers:{accept:"text/event-stream","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store",signal})
  :await fetch("/api/chat",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},body:JSON.stringify({message,history,images:image?[image]:[],webSearch,stream:true,projectId,missionId,clientMessageId:clientMessageId||crypto.randomUUID(),...(ownerContinuation?{ownerContinuation}:{}),...(!attach&&!ownerContinuation&&authorizeMissionCostUsd===5?{authorizeMissionCostUsd:5}:{})}),signal});
 if(!response.ok){
  let detail={};try{detail=await response.json()}catch{}
  const code=detail.error||(attach&&(response.status===404||response.status===410)?"LIVE_RUN_NOT_FOUND":"CHAT_REQUEST_FAILED");
  const failure=new Error((detail.message||chatHttpFailureCopy(code)||code)+(code?" ("+code+")":""));
  failure.code=code;failure.status=detail.status||null;failure.httpStatus=response.status;throw failure;
 }
 if(!response.body)throw new Error("STREAM_UNAVAILABLE");
 return consumeChatResponse(response,{missionId,attach,signal,onDelta,onStatus,onHeartbeat,onActivity,onPlan,onApprovalRequired,onOwnerDecisionRequired,onReset,onDone,onHandoff,onScreenshot,onSources,onTerminalOutput,onLedger,onAssetPack,onArtifact});
}
async function consumeChatResponse(response,{missionId,attach=null,lockMission=false,signal=null,onDelta,onStatus,onHeartbeat,onActivity,onPlan,onApprovalRequired,onOwnerDecisionRequired,onReset,onDone,onHandoff,onScreenshot,onSources,onTerminalOutput,onLedger,onAssetPack,onArtifact}={}){
 const epoch=response.headers.get("x-nyaninja-live-epoch");
 // Only a hosted run can be re-attached; the direct path keeps the journal recovery.
 if(epoch!==null)liveCursor={missionId,epoch,seq:attach&&attach.epoch===epoch?attach.after:0};
 else if(!attach)liveCursor=null;
 if(!response.body)throw new Error("XAI_STREAM_INCOMPLETE");
 const {parseSseFrame}=await import("./chat-stream.js");
 if(signal?.aborted)throw new DOMException("Aborted","AbortError");
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="",finished=false,lastSequence=attach&&liveCursor?liveCursor.seq:0,ended=null;
 // A suspended phone can leave the socket open but silent; heartbeats arrive every 15 s, so 40 s of nothing is a dead line.
 const watch={lastByteAt:Date.now(),stalled:false,cancel:()=>{watch.stalled=true;reader.cancel().catch(()=>{});}};
 liveStream=watch;
 const abortStream=()=>{watch.cancel();};
 if(signal){
  if(signal.aborted){abortStream();if(liveStream===watch)liveStream=null;throw new DOMException("Aborted","AbortError");}
  signal.addEventListener("abort",abortStream,{once:true});
 }
 const stallTimer=setInterval(()=>{if(Date.now()-watch.lastByteAt>STREAM_STALL_MS)watch.cancel();},5_000);
 const handle=frame=>{
  if(finished)return;
  const parsed=parseSseFrame(frame),event=parsed.event,data=parsed.data;
  if(!data)return;let payload;try{payload=JSON.parse(data)}catch{return}
  if(lockMission&&typeof payload.missionId==="string"&&payload.missionId!==missionId){
   liveCursor=null;throw new Error("MISSION_CONTINUATION_STREAM_MISMATCH");
  }
  if(event==="live_reset"){
   // The host started a new attempt (or this browser had nothing yet): numbering restarts and the draft is rebuilt.
   lastSequence=0;if(liveCursor){liveCursor.epoch=typeof payload.epoch==="string"?payload.epoch:liveCursor.epoch;liveCursor.seq=0;}
   onReset?.({live:true,fresh:!attach?.epoch});return;
  }
  if(event==="live_end"){ended=payload.status||"ended";return;}
  if(Number.isSafeInteger(payload.seq)){
   // Replay delivery may repeat an event already applied by this browser.
   // Ignore duplicates, but fail closed on a forward gap.
   if(payload.seq<=lastSequence)return;
   if(payload.seq!==lastSequence+1)throw new Error("XAI_STREAM_SEQUENCE_GAP");
   lastSequence=payload.seq;if(liveCursor&&liveCursor.missionId===missionId)liveCursor.seq=payload.seq;
  }
  reportCost(event,payload,missionId,epoch);
  if(event==="delta")onDelta(payload.text||"");
  else if(event==="status")onStatus(payload.label||payload.phase||"Working",payload);
  else if(event==="heartbeat")onHeartbeat?.(payload);
  else if(event==="artifact")onArtifact?.(payload);
  else if(event==="activity")onActivity?.(payload);
  else if(event==="plan")onPlan?.(payload);
  else if(event==="approval_required")onApprovalRequired?.(payload);
  else if(event==="owner_decision_required")onOwnerDecisionRequired?.(payload);
  else if(event==="session"){
   if(typeof payload.missionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(payload.missionId)){
    if(lockMission&&missionId&&payload.missionId!==missionId)return;
    const changed=activeMissionId!==payload.missionId;
    activeMissionId=payload.missionId;setMissionLocation(activeMissionId);announceMissionReplayContext();try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}catch{}
    if(changed)renderMissionLibrary();
    window.nyaNinjaRememberWorkspaceActive?.();
   }
  }
  else if(event==="reset")onReset?.(payload);
  else if(event==="handoff")onHandoff?.(payload);
  else if(event==="handoff_released")onHandoff?.({...payload,released:true});
  else if(event==="screenshot")onScreenshot?.(payload);
  else if(event==="sources")onSources?.(payload);
  else if(event==="ledger")onLedger?.(payload);
  else if(event==="asset_pack")onAssetPack?.(payload);
  else if(event==="terminal_output")onTerminalOutput?.(payload);
  else if(event==="done"){
   if(typeof payload.missionId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(payload.missionId)){
    if(!(lockMission&&missionId&&payload.missionId!==missionId)){
     activeMissionId=payload.missionId;announceMissionReplayContext();try{localStorage.setItem(missionStorageKey,activeMissionId);}catch{}
    }
   }
   liveCursor=null;finished=true;onDone(payload);
  }
  else if(event==="error"){liveCursor=null;const failure=new Error(payload.message||payload.error||"XAI_STREAM_FAILED");failure.code=payload.error||"XAI_STREAM_FAILED";failure.fromServer=true;failure.diagnostic=String(payload.diagnostic?.message||"").slice(0,180);throw failure;}
 };
 try{
  while(true){
   let chunk;
   try{chunk=await reader.read();}catch(error){if(signal?.aborted)throw new DOMException("Aborted","AbortError");if(watch.stalled)throw new Error("STREAM_STALLED");throw error;}
   const {value,done}=chunk;if(done)break;watch.lastByteAt=Date.now();
   buffer+=decoder.decode(value,{stream:true});const frames=buffer.split(/\r?\n\r?\n/);buffer=frames.pop()||"";for(const frame of frames)handle(frame);
   if(buffer.length>8*1024*1024)throw new Error("XAI_STREAM_FRAME_TOO_LARGE");
   // The answer is final once done arrives: release the connection now instead of waiting for the server to close it.
   if(finished){reader.cancel().catch(()=>{});return;}
  }
  if(signal?.aborted)throw new DOMException("Aborted","AbortError");
  if(watch.stalled)throw new Error("STREAM_STALLED");
  buffer+=decoder.decode();if(buffer.trim())handle(buffer);
  if(!finished){
   if(ended){liveCursor=null;const timedOut=ended==="timed_out";const failure=new Error(timedOut?"Körningen nådde sin serverstyrda tidsgräns. Du kan fortsätta uttryckligen.":"LIVE_RUN_ENDED");failure.code=timedOut?"LIVE_RUN_TIMED_OUT":"LIVE_RUN_NOT_FOUND";failure.status=ended;throw failure;}
   throw new Error("XAI_STREAM_INCOMPLETE");
  }
 }finally{clearInterval(stallTimer);signal?.removeEventListener("abort",abortStream);reader.cancel().catch(()=>{});if(liveStream===watch)liveStream=null;}
}
/** Wait before the next re-attach, but go at once when the phone wakes up or gets its network back. */
function waitForReconnectChance(ms,signal){
 return new Promise((resolve,reject)=>{
  const done=()=>{clearTimeout(timer);document.removeEventListener("visibilitychange",onVisible);window.removeEventListener("online",done);signal?.removeEventListener("abort",abort);resolve();};
  const onVisible=()=>{if(document.visibilityState==="visible")done();};
  const abort=()=>{done();reject(new DOMException("Aborted","AbortError"));};
  if(signal?.aborted)return reject(new DOMException("Aborted","AbortError"));
  const timer=setTimeout(done,ms);
  document.addEventListener("visibilitychange",onVisible);window.addEventListener("online",done);signal?.addEventListener("abort",abort,{once:true});
 });
}
/**
 * Re-attach to the hosted run from the last event this browser saw. The agent never depended on this
 * connection, so this is only about catching up: no message is sent again and no step can run twice.
 * Returns false when there is no live run to follow (finished long ago, or never hosted).
 */
async function followLiveRun({assistant,body,signal,onDone,windowMs=45*60_000}){
 const started=Date.now();let attempt=0;
 while(Date.now()-started<windowMs){
  const cursor=liveCursor;
  if(!cursor||cursor.missionId!==activeMissionId)return false;
  setTurnLive(assistant._turn,attempt?"Ansluter igen · NyaNinja jobbar vidare på servern":"Hämtar det du missade …");
  try{
   await streamChat({attach:{after:cursor.seq,epoch:cursor.epoch},signal,...turnStreamHandlers(assistant,body,onDone)});
   return true;
  }catch(error){
   if(signal?.aborted||error?.name==="AbortError")throw error;
   if(["LIVE_RUN_NOT_FOUND","LIVE_RUN_PAUSED","LIVE_RUN_FAILED","LIVE_RUN_ENDED"].includes(error?.code))return false;
   if(error?.fromServer||(!isRecoverableStreamFailure(error)&&![408,502,503,504].includes(error?.httpStatus)))throw error;
  }
  if(++attempt>=3)throw new Error("STREAM_STALLED");
  await waitForReconnectChance(Math.min(600*2**Math.min(attempt,5),15_000),signal);
 }
 throw new Error("STREAM_STALLED");
}
// Coming back to the tab: a socket that iOS froze in the background is cut now instead of after the stall timeout.
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&liveStream&&Date.now()-liveStream.lastByteAt>20_000)liveStream.cancel();});
window.addEventListener("online",()=>{if(liveStream&&Date.now()-liveStream.lastByteAt>5_000)liveStream.cancel();});

let journalFallback=null;
function stopJournalFallback(){
 if(journalFallback?.timer)clearInterval(journalFallback.timer);
 journalFallback=null;
}
function chatHistoryPath(missionId=activeMissionId){
 return "/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(missionId)+"/chat";
}
async function fetchMissionChatPage({missionId=activeMissionId,cursor={afterSeq:0,afterIndex:0,afterId:null},signal=null}={}){
 const api=journalProgress();
 const path=api?api.chatActivityPath(projectId,missionId,cursor):chatHistoryPath(missionId);
 const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store",signal});
 return response;
}
async function loadAllMissionChat(missionId=activeMissionId,signal=null){
 const api=journalProgress();
 let cursor={afterSeq:0,afterIndex:0,afterId:null},payload=null,activity=[],seen=new Set(),guard=0;
 do{
  const response=await fetchMissionChatPage({missionId,cursor,signal});
  if(response.status===404||response.status===401||response.status===403||!response.ok)return {ok:false,status:response.status,payload:null,activity:[]};
  payload=await response.json();
  if(payload?.ok!==true||!Array.isArray(payload.messages))return {ok:false,status:response.status,payload,activity:[]};
  if(payload.mission?.missionId&&payload.mission.missionId!==missionId)return {ok:false,status:response.status,payload,activity:[]};
  const page=Array.isArray(payload.activity)?payload.activity:[];
  activity.push(...(api?api.dedupActivity(page,seen):page));
  if(!api||!payload.activityCursor?.hasMore)break;
  const next={afterSeq:payload.activityCursor.nextAfterSeq,afterIndex:payload.activityCursor.nextAfterIndex,afterId:payload.activityCursor.nextAfterId};
  if(next.afterSeq===cursor.afterSeq&&next.afterIndex===cursor.afterIndex&&next.afterId===cursor.afterId)break;
  cursor=next;
 }while(++guard<64);
 return {ok:true,status:200,payload:{...payload,activity},activity};
}
function applyJournalActivity(assistant,items){
 const turn=assistant?._turn;if(!turn)return [];
 const api=journalProgress();
 const rows=Array.isArray(items)?items:[];
 const before=turn.seenActivityIds?turn.seenActivityIds.size:0;
 for(const item of rows)turnEvent(assistant,item,{replay:true,journal:true});
 const after=turn.seenActivityIds?turn.seenActivityIds.size:before;
 return after>before?rows.filter(item=>{const key=api?.activityKey(item);return key&&turn.seenActivityIds.has(key);}):rows;
}
function renderJournalProgress(assistant,state,classified){
 const turn=assistant?._turn;if(!turn||turn.state!=="working"||!classified)return;
 const age=Number.isFinite(classified.ageMs)?"senaste serverhändelse för "+Math.round(classified.ageMs/1000)+" s sedan":null;
 setTurnLive(turn,[classified.connectionLabel,classified.label,age].filter(Boolean).join(" · "));
 if(classified.state==="paused"||classified.state==="waiting")setTurnClockPaused(turn,classified.state==="paused");
 else setTurnClockPaused(turn,false);
 if(journalFallback)journalFallback.classified=classified;
 renderTurnMeta(turn);
}
async function pollJournalProgress(assistant,{signal=null,liveSignalLost=true}={}){
 const api=journalProgress();
 const turn=assistant?._turn;
 if(!api||!turn||turn.state!=="working"||!activeMissionId)return null;
 if(!journalFallback||journalFallback.missionId!==activeMissionId){
  journalFallback={missionId:activeMissionId,cursor:{afterSeq:0,afterIndex:0,afterId:null},seen:turn.seenActivityIds||(turn.seenActivityIds=new Set()),busy:false,classified:null,latest:null,timer:null};
 }
 if(journalFallback.busy)return journalFallback.classified;
 journalFallback.busy=true;
 try{
  const response=await fetchMissionChatPage({missionId:activeMissionId,cursor:journalFallback.cursor,signal});
  if(!response.ok)return journalFallback.classified;
  const payload=await response.json();
  if(payload?.ok!==true||payload.mission?.missionId&&payload.mission.missionId!==activeMissionId)return journalFallback.classified;
  const fresh=applyJournalActivity(assistant,payload.activity);
  const last=fresh.at(-1)||api.latestActivity(payload.activity)||journalFallback.latest;
  if(last){journalFallback.latest=last;journalFallback.cursor=api.nextActivityCursor(last,journalFallback.cursor);}
  if(payload.activityCursor?.hasMore){
   journalFallback.cursor={afterSeq:payload.activityCursor.nextAfterSeq,afterIndex:payload.activityCursor.nextAfterIndex,afterId:payload.activityCursor.nextAfterId};
  }
  const classified=api.classifyJournalProgress({
   activity:fresh.length?fresh:(journalFallback.latest?[journalFallback.latest]:(Array.isArray(payload.activity)?payload.activity:[])),
   pendingRun:payload.pendingRun,mission:payload.mission,messages:payload.messages,liveSignalLost,pollingLive:true,serverReachable:true,now:Date.now()
  });
  renderJournalProgress(assistant,payload,classified);
  return {classified,payload};
 }catch(error){
  if(signal?.aborted||error?.name==="AbortError")throw error;
  return journalFallback?.classified||null;
 }finally{if(journalFallback)journalFallback.busy=false;}
}
function maybePollJournalProgress(turn){
 const api=journalProgress();
 if(!api||!turn||turn.state!=="working"||!activeMissionId)return;
 const silent=Date.now()-(turn.signalAt||turn.startedAt||Date.now());
 if(silent<api.SILENCE_MS)return;
 if(!journalFallback){
  journalFallback={missionId:activeMissionId,cursor:{afterSeq:0,afterIndex:0,afterId:null},seen:turn.seenActivityIds||(turn.seenActivityIds=new Set()),busy:false,classified:null,latest:null,timer:null};
 }
 if(journalFallback.polling)return;
 journalFallback.polling=true;
 pollJournalProgress(turn.item,{liveSignalLost:true}).catch(()=>{}).finally(()=>{if(journalFallback)journalFallback.polling=false;});
}

const defaultCommandPlaceholder=$("#commandInput")?.placeholder||"Beskriv vad du vill skapa…";
const APPROVAL_WAITING_PLACEHOLDER="Godkänn eller avvisa";
const DECISION_WAITING_PLACEHOLDER="Välj ett alternativ";
function latestOwnerGoal(){
 const users=[...document.querySelectorAll("#chatLog .chat-message.user")];
 return String(users.at(-1)?._text||"").trim();
}
// Approval can arrive before the paused SSE stream closes. Wait for that exact run,
// not a second click or a synthetic user message. A stop or context switch cancels auto-resume.
function waitForOwnerRunIdle(controller){
 const form=$("#commandForm");
 if(controller?.signal.aborted)return Promise.resolve(false);
 if(!form.classList.contains("busy"))return Promise.resolve(true);
 if(!controller||activeChatController!==controller)return Promise.resolve(false);
 return new Promise(resolve=>{
  let timer;
  const finish=ok=>{clearTimeout(timer);window.removeEventListener("nyaninja:run",onState);controller.signal.removeEventListener("abort",onAbort);resolve(ok);};
  const onAbort=()=>finish(false);
  const onState=()=>{if(controller.signal.aborted)finish(false);else if(!form.classList.contains("busy"))finish(true);else if(activeChatController!==controller)finish(false);};
  window.addEventListener("nyaninja:run",onState);controller.signal.addEventListener("abort",onAbort,{once:true});
  timer=setTimeout(()=>finish(false),15000);onState();
 });
}
async function continueOwnerRun({goal,ownerContinuation,sourceCard=null,ownerMission=activeMissionId,ownerProject=projectId,priorController=activeChatController}={}){
 const form=$("#commandForm");
 const sameContext=()=>ownerMission===activeMissionId&&ownerProject===projectId&&(!sourceCard||sourceCard.isConnected);
 if(!sameContext()||priorController?.signal.aborted)return false;
 if(!await waitForOwnerRunIdle(priorController)||!sameContext()||priorController?.signal.aborted||form.classList.contains("busy"))return false;
 const message=String(goal||latestOwnerGoal()||"").trim();
 if(!message||!ownerContinuation){toast("Fortsättningen saknar det ursprungliga uppdraget.");return false;}
 lastTurnReadyForContinuation=false;
 if(sourceCard)sourceCard.dataset.state="continued";
 showChatSurface();
 const assistant=addChatMessage("assistant","",{streaming:true}),body=assistant.querySelector(".message-body");
 activeChatController=new AbortController();const controller=activeChatController,signal=controller.signal;setComposerBusy(true);
 const clientMessageId=crypto.randomUUID();
 let continued=false;
 try{
  await streamChat({
   clientMessageId,signal,message,history:[],image:null,webSearch:WEB_SEARCH,ownerContinuation,
   ...turnStreamHandlers(assistant,body,meta=>finishChatResponse(assistant,body,meta))
  });
  continued=true;
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt körningen. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");
   return false;
  }
  if(!error?.fromServer&&liveCursor&&isRecoverableStreamFailure(error)){
   try{if(await followLiveRun({assistant,body,signal,onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})})){continued=true;return true;}}
   catch(followError){if(signal.aborted||followError?.name==="AbortError"){finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt körningen. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");return false;}error=followError;}
  }
  if(isRecoverableStreamFailure(error)||error?.code==="LIVE_RUN_NOT_FOUND"){
   await recoverDroppedTurn({assistant,body,message,clientMessageId,image:null,history:[],webSearch:WEB_SEARCH,signal,ownerContinuation});
   continued=true;
  }else{
   finishTurn(assistant,{state:"error",text:"Kunde inte fortsätta"});body.classList.remove("is-draft");
   setPlainBody(body,String(error?.message||error||"Okänt fel"));
   if(sourceCard){sourceCard.dataset.state=sourceCard.classList.contains("decision-card")?"pending":"approved";}
  }
 }finally{
  if(activeChatController===controller)activeChatController=null;setComposerBusy(false);
  // The paused turn must stop saying it is waiting once the same run has continued.
  if(continued&&sourceCard){
   const prior=sourceCard.closest(".chat-message");
   if(prior?._turn?.work.dataset.state==="waiting")
    setTurnStateText(prior,ownerContinuation.kind==="choice"?"Valet är sparat":"Godkänt · fortsätter","success");
  }
 }
 return continued;
}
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
 if(action?.kind==="github.workspace.materialize"){
  const repo=typeof action.repository==="string"?action.repository:"det valda repot";
  const commit=typeof action.commitSha==="string"?action.commitSha.slice(0,12):"";
  return ["Importera "+repo+(commit?" @ "+commit:"")+" till den tomma projektarbetsytan.","Inga filer kopieras innan du godkänner. GitHub ändras inte."];
 }
 return [typeof fallback==="string"&&fallback?fallback:"Utföra en skyddad åtgärd som kräver ditt godkännande."];
}
function supersedeOwnerApprovals(reason="superseded",{deny=false}={}){
 for(const card of document.querySelectorAll('.approval-card[data-state="pending"],.approval-card[data-state="loading"],.decision-card[data-state="pending"]'))card._supersede?.(reason,{deny});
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
 const button=document.createElement("button");button.type="button";button.className="button-primary";button.textContent="Godkänn · rekommenderas";button.disabled=true;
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
  if(["denied","superseded","expired"].includes(state)&&assistant._turn?.work.dataset.state==="waiting")
   setTurnStateText(assistant,state==="denied"?"Avvisat · inget utfört":"Inte utfört","warning");
  if(["denied","superseded","expired"].includes(state))summary.querySelectorAll("p:not(:first-child)").forEach(line=>line.remove());
  button.disabled=state!=="approved";denyButton.disabled=true;denyButton.hidden=state!=="pending";
  if(!["pending","approved"].includes(state))actions.hidden=true;
  heading.textContent=state==="denied"?"Avvisat":state==="superseded"?"Inte längre aktuellt":state==="expired"?"Godkännandet har gått ut":state==="approved"?"Godkänt":state==="done"?"Godkänt":"Behöver ditt godkännande";
 };
 let approved=false,continueLabel="Fortsätt uppdraget · rekommenderas";
 const ownerGoal=latestOwnerGoal(),ownerMission=activeMissionId,ownerProject=projectId;
 const approvalContinuation=()=>({kind:"approval",permitId:payload.permitId,actionDigest:payload.actionDigest});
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
    continueLabel=repairAction&&data.permit.status==="consumed"?"Fortsätt med bygge och verifiering":"Fortsätt uppdraget · rekommenderas";
    button.textContent=continueLabel;
    settle("approved",repairAction&&data.permit.status==="consumed"
     ?"Reparationskandidaten är applicerad. Nytt bygge och Browser Run återstår."
     :"Du har godkänt åtgärden. Fortsätt uppdraget när du vill.");
   }
   else if(data.permit.status==="consumed"&&!repairAction)settle("done","Godkännandet har använts. Se uppdragets resultat för verifiering.");
   else if(data.permit.status==="consumed"){
    approved=true;settle("approved","Godkännandet är förbrukat men appliceringskvittot saknas. Försök återuppta samma exakta applicering.");
    continueLabel="Återuppta godkänd applicering";button.textContent=continueLabel;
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
   settle("denied","Du avvisade åtgärden. Ingenting utfördes.");setOperatorState("Avvisat","warning");
   $("#commandInput").placeholder=defaultCommandPlaceholder;
  }catch{status.textContent="Avvisningen kunde inte sparas. Åtgärden är fortfarande inte godkänd och utförs inte.";button.disabled=false;denyButton.disabled=false;}
 });
 let resuming=false;
 const continueApproved=async(priorController=activeChatController)=>{
  if(resuming)return;
  resuming=true;button.disabled=true;actions.hidden=true;
  status.textContent="Godkänt. Fortsätter när föregående steg är sparat…";
  let continued=false;
  try{continued=await continueOwnerRun({goal:ownerGoal,ownerContinuation:approvalContinuation(),sourceCard:card,ownerMission,ownerProject,priorController});}
  finally{resuming=false;}
  if(continued){settle("done","Godkänt · uppdraget återupptaget.");void maybeContinueAuthorizedMission();return;}
  if(!card.isConnected||ownerMission!==activeMissionId||ownerProject!==projectId)return;
  actions.hidden=false;
  settle("approved",continueLabel==="Återuppta godkänd applicering"
   ?"Godkännandet är förbrukat men appliceringskvittot saknas. Försök återuppta samma exakta applicering."
   :continueLabel==="Fortsätt med bygge och verifiering"
   ?"Reparationskandidaten är applicerad. Nytt bygge och Browser Run återstår."
   :"Du har godkänt åtgärden. Fortsätt uppdraget när du vill.");
  button.textContent=continueLabel;button.disabled=false;
 };
 button.addEventListener("click",async()=>{
  if(button.disabled)return;
  if(approved){
   await continueApproved();
   return;
  }
  const priorController=activeChatController;
  button.disabled=true;denyButton.disabled=true;status.textContent="Sparar ditt godkännande…";
  try{
   const response=await fetch(permitUrl+"/approve",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({actionDigest:payload.actionDigest})});
   const data=await response.json();if(!response.ok||data?.ok!==true||!["approved","consumed"].includes(data.permit?.status))throw new Error(data?.error||"OWNER_APPROVAL_FAILED");
   approved=true;
   if(data.application?.status==="applied"){
    settle("approved","Reparationskandidaten applicerades atomiskt. Nytt bygge och Browser Run återstår innan reparationen kan verifieras.");
    continueLabel="Fortsätt med bygge och verifiering";button.textContent=continueLabel;
   }else{
    settle("approved","Godkänt. NyaNinja fortsätter nu.");
    continueLabel="Fortsätt uppdraget · rekommenderas";button.textContent=continueLabel;
    // Approving is the decision; continuing is not a second chore for the owner.
    await continueApproved(priorController);
   }
  }catch(error){status.textContent="Godkännandet kunde inte sparas. Försök igen.";button.disabled=false;denyButton.disabled=false;}
 });
 return card;
}

function renderOwnerDecision(assistant,payload){
 if(!assistant||!payload||typeof payload.decisionId!=="string"||!/^d_[a-f0-9]{32}$/.test(payload.decisionId)||typeof payload.prompt!=="string"||!Array.isArray(payload.options))return;
 assistant._ownerDecisionIds??=new Set();if(assistant._ownerDecisionIds.has(payload.decisionId))return;assistant._ownerDecisionIds.add(payload.decisionId);
 const card=document.createElement("section");card.className="decision-card approval-card";card.dataset.state="pending";card.setAttribute("aria-label","Ditt val");
 const heading=document.createElement("strong");heading.textContent="Behöver ditt val";
 const summary=document.createElement("div");summary.className="approval-summary";
 const prompt=document.createElement("p");prompt.textContent=payload.prompt;summary.append(prompt);
 const status=document.createElement("p");status.className="approval-status";status.setAttribute("role","status");status.textContent="Välj ett alternativ. Det rekommenderade valet är markerat.";
 const actions=document.createElement("div");actions.className="approval-actions decision-actions";
 const ownerGoal=latestOwnerGoal(),ownerMission=activeMissionId,ownerProject=projectId;
 const settle=(state,text)=>{
  card.dataset.state=state;status.textContent=text;
  if(["superseded","answered","continued"].includes(state))actions.hidden=true;
  heading.textContent=state==="superseded"?"Inte längre aktuellt":state==="answered"||state==="continued"?"Valet är sparat":"Behöver ditt val";
 };
 card._supersede=()=>{
  if(card.dataset.state!=="pending")return;
  settle("superseded","Du skickade ett nytt meddelande, så det här valet gäller inte längre.");
 };
 const choose=async(optionId,otherText=null)=>{
  if(card.dataset.state!=="pending")return;
  for(const button of actions.querySelectorAll("button,input"))button.disabled=true;
  status.textContent="Sparar ditt val…";
  try{
   const continued=await continueOwnerRun({
    goal:ownerGoal,
    ownerContinuation:{kind:"choice",decisionId:payload.decisionId,optionId,...(otherText?{otherText}:{})},
    sourceCard:card,ownerMission,ownerProject
   });
   if(!continued)throw new Error("OWNER_CONTINUATION_FAILED");
   settle("answered","Valet är sparat. NyaNinja fortsätter i samma uppdrag.");void maybeContinueAuthorizedMission();
  }catch(error){
   status.textContent="Valet kunde inte skickas. Försök igen.";
   card.dataset.state="pending";
   for(const button of actions.querySelectorAll("button,input"))button.disabled=false;
  }
 };
 for(const option of payload.options.slice(0,6)){
  if(!option||typeof option.id!=="string"||typeof option.label!=="string")continue;
  const button=document.createElement("button");button.type="button";
  button.className=option.recommended===true?"button-primary":"button-secondary";
  button.textContent=option.recommended===true?option.label+" · rekommenderas":option.label;
  if(option.detail)button.title=option.detail;
  button.addEventListener("click",()=>choose(option.id));
  actions.append(button);
 }
 if(payload.allowOther!==false){
  const other=document.createElement("input");other.type="text";other.maxLength=400;other.placeholder="Annat svar";other.className="decision-other";
  const sendOther=document.createElement("button");sendOther.type="button";sendOther.className="button-secondary";sendOther.textContent="Skicka annat";
  sendOther.addEventListener("click",()=>{const text=other.value.trim();if(!text){other.focus();return;}choose("other",text);});
  actions.append(other,sendOther);
 }
 card.append(heading,summary,status,actions);assistant.append(card);
 if(card.dataset.supersededOnLoad==="true")card._supersede();
 return card;
}

function renderSourceCheck(check){
 if(!check||typeof check!=="object"||!["verified","corrected","unbacked_removed"].includes(check.status))return null;
 const n=value=>Number.isSafeInteger(value)&&value>=0?value:0;
 const removed=n(check.removed)+n(check.unreadLinksRemoved);
 const parts=["Källgranskat"];
 if(n(check.facts))parts.push(n(check.onPages)+" av "+n(check.facts)+" uppgifter styrkta");
 if(removed)parts.push(removed+" ostyrkt"+(removed===1?"":"a")+" borttag"+(removed===1?"en":"na"));
 const detail=[n(check.pagesRead)+" lästa sidor"];
 if(n(check.quotesVerified))detail.push(n(check.quotesVerified)+" citat ordagranna");
 if(n(check.onSearchOnly))detail.push(n(check.onSearchOnly)+" bara i sökresultat");
 const chip=document.createElement("span");chip.className="chat-receipt";
 chip.dataset.tone=check.status==="verified"&&!n(check.onSearchOnly)?"success":"warning";
 chip.title="Siffror, datum, citat och länkar i svaret jämfördes med sidorna som faktiskt lästes: "+detail.join(", ")+".";
 chip.textContent=parts.join(" · ");
 return chip;
}
const MISSION_PROOF_LABELS=Object.freeze({
 verified:"Verifierat",partial:"Delvis klart",in_progress:"Pågår",planned:"Planerat",
 blocked:"Blockerat",not_planned:"Inte planerat",not_evaluated:"Inte utvärderat"
});
function renderMissionProof(assistant,progress){
 if(!assistant)return;
 const previous=assistant.querySelector(":scope > .mission-proof-receipt");
 if(!progress||progress.status!=="evaluated"||!Array.isArray(progress.requirements)||
    !progress.summary||!Number.isSafeInteger(progress.summary.verified)||
    !Number.isSafeInteger(progress.summary.total)||progress.summary.total<1){
  previous?.remove();
  return;
 }
 const proofStates=["verified","partial","in_progress","planned","blocked","not_planned"];
 const rows=progress.requirements.filter(item=>{
  const status=proofStates.includes(item.proofStatus)?item.proofStatus:item.status;
  return proofStates.includes(status);
 });
 if(!rows.length){previous?.remove();return;}
 const verified=Math.max(0,Math.min(progress.summary.verified,progress.summary.total));
 const receipt=document.createElement("details");
 receipt.className="mission-proof-receipt";
 receipt.setAttribute("aria-label","Verifierade krav");
 const summary=document.createElement("summary");
 summary.textContent=verified+" av "+progress.summary.total+" krav verifierade";
 const list=document.createElement("ul");
 list.className="mission-proof-list";
 for(const item of rows.slice(0,24)){
  const row=document.createElement("li"),name=document.createElement("span"),status=document.createElement("span");
  const statusKey=proofStates.includes(item.proofStatus)?item.proofStatus:item.status;
  name.textContent=String(item.outcome||item.id||"Krav").slice(0,180);
  status.textContent=MISSION_PROOF_LABELS[statusKey]||"Inte utvärderat";
  status.dataset.status=statusKey||"unknown";
  row.append(name,status);list.append(row);
 }
 receipt.append(summary,list);
 if(previous)previous.replaceWith(receipt);else assistant.append(receipt);
}
function shouldRefreshMissionProof(meta){
 if(meta?.projectOutcome&&typeof meta.projectOutcome==="object"&&meta.projectOutcome.status!=="not_applicable")return true;
 const proofTools=/^(?:project_register_requirements|game_register_requirements|project_build|repository_repair|workspace_(?:write_file|edit_file|apply_edits|append_file|delete_file|restore_file)|mission_task_(?:plan|dispatch|execute))$/;
 return Array.isArray(meta?.receipts)&&meta.receipts.some(receipt=>
  receipt?.kind==="tool"&&receipt.status==="ok"&&typeof receipt.name==="string"&&proofTools.test(receipt.name)
 );
}
async function refreshMissionProof(assistant,missionId){
 if(typeof missionId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId))return;
 const path="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(missionId)+"/progress";
 try{
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  if(!response.ok)throw new Error("MISSION_PROGRESS_UNAVAILABLE");
  const payload=await response.json();
  if(payload?.ok!==true||!payload.progress||activeMissionId!==missionId)return;
  if(payload.progress.status==="plan_not_committed"){
   renderMissionProof(assistant,null);
   const note=document.createElement("p");note.className="mission-progress-note";note.textContent="Ingen committad uppdragsplan. Förloppet visar uppdragets sparade tillstånd, inte en verifierad leverans.";
   assistant.querySelector(".mission-progress-note")?.remove();assistant.append(note);
   return;
  }
  renderMissionProof(assistant,payload.progress);
 }catch{
  if(activeMissionId!==missionId)return;
  // A missing progress response is not a failed requirement and must not create a placeholder card.
  renderMissionProof(assistant,null);
 }
}
let lastTurnReadyForContinuation=false;
function showChatAsset(assistant,asset){
 if(!assistant||!asset||typeof asset.path!=="string")return;
 import("./asset-chat.js").then(module=>module.renderChatAsset(assistant,asset)).catch(()=>{
  if(assistant.querySelector(".chat-asset-missing"))return;
  const note=document.createElement("p");note.className="chat-asset-missing";note.textContent="3D-vyn kunde inte öppnas.";assistant.append(note);
 });
}
function finishChatResponse(assistant,body,meta,{recovered=false}={}){
 lastTurnReadyForContinuation=["completed","completed_with_caveat"].includes(meta?.status);
 // The owner may still hold the browser after the stream ends. Keep that card until
 // release, cancel, or an explicit Mission change — not until a plain done frame.
 if(pendingHandoff?.assistant===assistant&&pendingHandoff.card?.dataset.state!=="waiting")endHandoffWaiting("ended");
 if(body._renderTimer)clearTimeout(body._renderTimer);if(body._frame)cancelAnimationFrame(body._frame);body._renderTimer=0;body._frame=0;
 body.classList.remove("is-draft");
 renderChatMarkdown(body,typeof meta.answer==="string"?normalizeChatSpacing(meta.answer):body._raw?draftText(body._raw):chatBodyText(body));
 for(const approval of Array.isArray(meta.ownerApprovals)?meta.ownerApprovals:[])renderOwnerApproval(assistant,approval);
 for(const decision of Array.isArray(meta.ownerDecisions)?meta.ownerDecisions:[])renderOwnerDecision(assistant,decision);
 if(meta.chatAsset)showChatAsset(assistant,meta.chatAsset);
 // One honest state: the moment the answer is final, nothing keeps claiming the run is still working.
 $("#commandInput").placeholder=meta.status==="awaiting_approval"?APPROVAL_WAITING_PLACEHOLDER:meta.status==="awaiting_input"?DECISION_WAITING_PLACEHOLDER:defaultCommandPlaceholder;
 if(!assistant._turn)createTurn(assistant,{live:false});
 finishTurn(assistant,turnVerdict(meta,{recovered,game:assistant._turn.game}),{steps:Array.isArray(meta.receipts)?meta.receipts.length:0});
 renderTurnFooter(assistant,body,meta);
 renderTurnActions(assistant,body,meta);
 if(assistant===$("#chatLog").lastElementChild)renderSuggestions(assistant,meta.suggestions);
 if(shouldRefreshMissionProof(meta))refreshMissionProof(assistant,activeMissionId);else renderMissionProof(assistant,null);
 const outcome=meta.projectOutcome||null;
 if(outcome?.status==="passed"&&Number.isSafeInteger(meta.workspaceRevision)&&typeof outcome.artifactPreviewUrl==="string")showProjectPreview(meta.workspaceRevision,outcome.artifactPreviewUrl);
 else if(meta.hasPreview&&Number.isSafeInteger(meta.workspaceRevision)&&(!outcome||outcome.status==="passed"||outcome.gameRequired!==true))showProjectPreview(meta.workspaceRevision);
 const finalText=chatBodyText(body);if(finalText.trim()){chatHistory.push({role:"assistant",content:clipHistoryContent(finalText)});while(chatHistory.length>8)chatHistory.shift();}
 workspacePanel.refresh();
 refreshChatMenu();
 followChat();
 void refreshContinuationControl();
}
let continuationRefreshGeneration=0;
async function continuationRequest(path,{method="GET",body=null,projectId:boundProjectId=projectId,missionId=activeMissionId,projectKey=projectAccessKey,signal=null}={}){
 if(!missionId)throw new Error("MISSION_ID_REQUIRED");
 const response=await fetch("/v1/projects/"+encodeURIComponent(boundProjectId)+"/missions/"+encodeURIComponent(missionId)+"/continuation"+path,{
  method,credentials:"same-origin",cache:"no-store",signal,
  headers:{accept:path==="/run"?"text/event-stream":"application/json","x-nyaninja-project-key":projectKey,...(body?{"content-type":"application/json"}:{})},
  ...(body?{body:JSON.stringify(body)}:{})
 });
 return response;
}
async function refreshContinuationControl({projectId:boundProjectId=projectId,missionId=activeMissionId,projectKey=projectAccessKey,signal=null}={}){
 const button=$("#continuationToggle");if(!button)return;
 const generation=++continuationRefreshGeneration;
 const stale=()=>generation!==continuationRefreshGeneration||projectId!==boundProjectId||activeMissionId!==missionId;
 if(!missionId||!projectKey){if(!stale())button.hidden=true;return;}
 try{
  const response=await continuationRequest("",{projectId:boundProjectId,missionId,projectKey,signal});
  const payload=await response.json().catch(()=>({}));
  if(stale())return;
  const canAuthorize=response.ok&&payload?.ok===true&&/^[a-f0-9]{64}$/.test(payload.planDigest||"")&&["planned","executing","verifying","paused"].includes(payload.missionState);
  button.hidden=!canAuthorize;
  const enabled=payload?.continuation?.enabled===true;
  button.setAttribute("aria-pressed",enabled?"true":"false");
  button.textContent=enabled?"Automatisk fortsättning på":"Fortsätt uppdraget automatiskt";
  button.dataset.planDigest=canAuthorize?payload.planDigest:"";
 }catch(error){
  if(signal?.aborted||error?.name==="AbortError")throw error;
  if(stale())return;
  button.hidden=true;
 }
}
function continuationStopState(payload){
 const reason=payload?.decision?.reason||payload?.error;
 if(["ALL_MISSION_TASKS_VERIFIED","MISSION_TERMINAL_VERIFIED"].includes(reason))return {label:"Redo",tone:"success"};
 if(reason==="MISSION_TASK_REQUIRES_VERIFICATION")return {label:"Pausad · verifiering återstår",tone:"warning"};
 if(reason==="MISSION_TASK_GRAPH_BLOCKED")return {label:"Pausad · uppgift blockerad",tone:"warning"};
 if(["MISSION_CONTINUATION_BUDGET_EXHAUSTED","AUTONOMOUS_CONTINUATION_NOT_AUTHORIZED_OR_BUDGET_EXHAUSTED","MISSION_CONTINUATION_NOT_AUTHORIZED"].includes(reason))return {label:"Automatisk fortsättning pausad",tone:"warning"};
 if(reason==="MISSION_TASKS_STILL_RUNNING"||reason==="MISSION_CONTINUATION_PREVIOUS_RUN_NOT_SETTLED")return {label:"Pausad · tidigare körning ej klar",tone:"warning"};
 return {label:"Fortsättning kunde inte startas",tone:"warning"};
}
async function maybeContinueAuthorizedMission(){
 const button=$("#continuationToggle");
 while(lastTurnReadyForContinuation&&!$("#commandForm").classList.contains("busy")){
  lastTurnReadyForContinuation=false;
  const boundProjectId=projectId,boundMissionId=activeMissionId,boundProjectKey=projectAccessKey;
  if(!boundProjectId||!boundMissionId||!boundProjectKey)return;
  try{
   await refreshContinuationControl({projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey});
  }catch{return;}
  if(projectId!==boundProjectId||activeMissionId!==boundMissionId||$("#commandForm").classList.contains("busy"))return;
  const boundPlanDigest=button?.dataset.planDigest||"";
  if(!button||button.hidden||button.getAttribute("aria-pressed")!=="true"||!/^[a-f0-9]{64}$/.test(boundPlanDigest))return;
  activeChatController=new AbortController();
  const controller=activeChatController,signal=controller.signal;
  setComposerBusy(true);
  let assistant=null,body=null;
  try{
   setOperatorState("Fortsätter uppdraget","working");
   const response=await continuationRequest("/run",{method:"POST",projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey,signal});
   if(signal.aborted)throw new DOMException("Aborted","AbortError");
   if(projectId!==boundProjectId||activeMissionId!==boundMissionId)return;
   if(!response.ok||!response.body){
    const payload=await response.json().catch(()=>({}));
    if(!signal.aborted&&projectId===boundProjectId&&activeMissionId===boundMissionId){
     const result=continuationStopState(payload);setOperatorState(result.label,result.tone);
    }
    return;
   }
   assistant=addChatMessage("assistant","",{streaming:true});
   body=assistant.querySelector(".message-body");
   await consumeChatResponse(response,{missionId:boundMissionId,lockMission:true,signal,...turnStreamHandlers(assistant,body,meta=>finishChatResponse(assistant,body,meta))});
  }catch(error){
   if(signal.aborted||error?.name==="AbortError"){
    if(assistant&&body){finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt körningen. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");}
    return;
   }
   if(assistant&&body){
    finishTurn(assistant,{state:"warning",text:"Fortsättningen pausades"});
    setPlainBody(body,String(error?.message||error||"Fortsättningen kunde inte startas."));
   }else if(projectId===boundProjectId&&activeMissionId===boundMissionId){
    const result=continuationStopState(null);setOperatorState(result.label,result.tone);
   }
   return;
  }finally{
   if(activeChatController===controller)activeChatController=null;
   setComposerBusy(false);
  }
  if(projectId!==boundProjectId||activeMissionId!==boundMissionId)return;
 }
}
/** Copy and "Gör om" sit quietly at the end of the answer's row. "Gör om" only shows on the newest answer. */
function renderTurnActions(assistant,body,meta){
 if(!chatBodyText(body).trim())return;
 let footer=assistant.querySelector(":scope > .turn-footer");
 if(!footer){footer=document.createElement("div");footer.className="turn-footer";assistant.append(footer);}
 footer.querySelector(".turn-actions")?.remove();
 const actions=document.createElement("div");actions.className="turn-actions";
 const outcome=meta.projectOutcome;
 const gamePreviewUrl=outcome?.status==="passed"&&outcome.gameRequired&&outcome.gameplayStatus==="passed"
  ?outcome.artifactPreviewUrl:null;
 if(typeof gamePreviewUrl==="string"&&gamePreviewUrl){
  const play=document.createElement("button");play.type="button";play.className="suggestion turn-play";play.dataset.action="play";
  play.textContent="Spela spelet";play.addEventListener("click",()=>showProjectPreview(Number.isSafeInteger(meta.workspaceRevision)?meta.workspaceRevision:null,gamePreviewUrl));
  actions.append(play);
 }
 const copy=iconButton("turn-action","Kopiera svaret","copy",()=>copyText(chatBodyText(body),copy));copy.append(chatIcon(ICONS.check));
 actions.append(copy);
 if(!["awaiting_approval","awaiting_input"].includes(meta.status)){
  actions.append(iconButton("turn-action","Gör om","retry",()=>{
   let previous=assistant.previousElementSibling;while(previous&&!previous.classList.contains("user"))previous=previous.previousElementSibling;
   if(previous?._text)sendChatMessage(previous._text);
  }));
  actions.lastElementChild.dataset.action="retry";
 }
 footer.append(actions);
}
/** The model's own ideas for what to ask next, as one-tap chips under the newest answer. */
function renderSuggestions(assistant,suggestions){
 assistant.querySelector(":scope > .turn-suggestions")?.remove();
 const seen=new Set();
 const list=(Array.isArray(suggestions)?suggestions:[]).filter(item=>typeof item==="string").map(item=>item.trim()).filter(item=>{
  const key=item.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\s]+/gu," ").trim();
  if(!key||item.length>80||seen.has(key))return false;
  seen.add(key);return true;
 }).slice(0,3);
 if(!list.length)return;
 const row=document.createElement("div");row.className="turn-suggestions";row.setAttribute("role","group");row.setAttribute("aria-label","Fortsätt samtalet");
 let selected=false;
 for(const text of list){
  const button=document.createElement("button");button.type="button";button.className="suggestion";button.textContent=text;button.title=text;
  button.addEventListener("click",()=>{
   if(selected||!row.isConnected||assistant!==$("#chatLog").lastElementChild)return;
   selected=true;
   for(const option of row.querySelectorAll("button"))option.disabled=true;
   sendChatMessage(text);
  });row.append(button);
 }
 assistant.append(row);followChat();
}
/** Sources, source check and warnings in one quiet row under the answer. The normal case (durably saved) says nothing. */
function renderTurnFooter(assistant,body,meta){
 assistant.querySelector(":scope > .turn-footer")?.remove();
 const footer=document.createElement("div");footer.className="turn-footer";
 const read=Array.isArray(meta.sourcesRead)?meta.sourcesRead.filter(item=>{try{return ["http:","https:"].includes(new URL(item.url).protocol);}catch{return false;}}).slice(0,40):[];
 if(read.length){
  const panel=document.createElement("details");panel.className="sources-read";
  const summary=document.createElement("summary");summary.textContent=read.length===1?"1 läst källa":read.length+" lästa källor";
  const list=document.createElement("ol");
  for(const item of read){
   const li=document.createElement("li"),a=document.createElement("a"),url=new URL(item.url);
   a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=String(item.title||url.hostname).slice(0,180);
   const host=document.createElement("span");host.textContent=url.hostname.replace(/^www\./,"")+(item.via==="browser_read"?" · via webbläsaren":"");
   li.append(a,host);list.append(li);
  }
  panel.append(summary,list);footer.append(panel);
 }else if(Array.isArray(meta.sources)&&meta.sources.length){
  const links=document.createElement("div");links.className="chat-sources";
  for(const source of meta.sources.slice(0,8)){let url;try{url=new URL(source.url);}catch{continue;}if(!["http:","https:"].includes(url.protocol))continue;const a=document.createElement("a");a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=source.title||url.hostname.replace(/^www\./,"");links.append(a);}
  if(links.children.length)footer.append(links);
 }
 const check=renderSourceCheck(meta.sourceCheck);if(check)footer.append(check);
 const answer=chatBodyText(body);
 if(answer.length>2500){
  const button=document.createElement("button");button.type="button";button.className="report-download";button.textContent="Ladda ner som .md";
  button.addEventListener("click",()=>{
   const lines=["# NyaNinja-rapport","",answer,""];
   if(read.length){lines.push("## Lästa källor","");read.forEach((item,index)=>lines.push((index+1)+". ["+String(item.title||item.url).replace(/[\[\]]/g,"")+"]("+item.url+")"));}
   const url=URL.createObjectURL(new Blob([lines.join("\n")+"\n"],{type:"text/markdown;charset=utf-8"}));
   const link=document.createElement("a");link.href=url;link.download="nyaninja-rapport-"+new Date().toISOString().slice(0,10)+".md";
   document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  footer.append(button);
 }
 const warn=text=>{const chip=document.createElement("span");chip.className="chat-receipt";chip.dataset.tone="warning";chip.textContent=text;footer.append(chip);};
 if(meta.persistence&&meta.persistence!=="durable")warn("Sparat bara i den här sessionen");
 if(meta.activityPersistenceStatus==="partial")warn("Stegen sparades bara delvis");
 else if(meta.activityPersistenceStatus==="truncated")warn("Steglistan är förkortad");
 if(footer.children.length)assistant.append(footer);
}

let recoveringMissionRunId=null;
/**
 * A run the journal still lists as interrupted. Opening the page only ever *follows* it if the server is
 * still running it (free: nothing new starts). If the server's run is gone, nothing is sent: a card
 * explains that it is paused and the owner decides. `explicit` is true only for the click on "Fortsätt".
 */
const RESUME_FAILURE_TEXT={
 MISSION_RUN_ALREADY_ACTIVE:"Den avbrutna körningen höll fortfarande sitt lås en kort stund. Försök igen.",
 MISSION_RECOVERY_REQUIRED:"Ett tidigare meddelande i uppdraget avbröts och måste fortsätta först.",
 LIVE_RUN_START_FAILED:"Servern kunde inte starta körningen just nu.",
 LIVE_RUN_TIMED_OUT:"Körningen stoppades automatiskt när den nådde den serverstyrda tidsgränsen. Inget fortsätter i bakgrunden. Granska sparade steg och välj Fortsätt uppdraget om du vill fortsätta.",
 LIVE_RUN_PAUSED:"Körningen pausades. Den startas inte om automatiskt.",
 LIVE_RUN_FAILED:"Körningen misslyckades innan den blev klar. Den startas inte om automatiskt.",
 LIVE_RUN_ENDED:"Körningen är avslutad. Hämta resultatet från historiken eller fortsätt uttryckligen.",
 LIVE_RUN_NOT_FOUND:"Den live-körningen finns inte längre på servern. Ingenting startas om automatiskt.",
 AGENT_RUN_FAILED:"Körningen avbröts av ett serverfel innan något modellsteg hann slutföras.",
 CHAT_BUSY:"Servern har för många körningar igång just nu. Försök igen om en liten stund.",
 CHAT_RATE_LIMITED:"För många försök på kort tid. Vänta en minut och försök igen.",
 XAI_CREDITS_EXHAUSTED:"xAI-krediterna är slut eller utgiftsgränsen är nådd."
};
function showPausedRun(assistant,pendingRun,failure=null){
 const body=assistant.querySelector(".message-body");
 const code=(failure?.code||pendingRun?.reason)&&/^[A-Z0-9_]{3,80}$/.test(failure?.code||pendingRun?.reason)?(failure?.code||pendingRun.reason):null;
 const needsImage=pendingRun?.imageAttached===true&&pendingRun.imageAvailable!==true;
 if(!assistant._turn)createTurn(assistant,{live:false});
 finishTurn(assistant,{state:"warning",text:needsImage?"Pausad · bifoga bilden igen":failure||code?"Pausad · kunde inte fortsätta":"Pausad · väntar på ditt val"});
 setPlainBody(body,!needsImage&&(failure||code)
  ?(RESUME_FAILURE_TEXT[code]||"Servern svarade"+(code?" "+code:" med ett fel")+".")+" Välj Fortsätt uppdraget för att försöka igen med sparade steg. Det kan kosta xAI-krediter."
  :needsImage
   ?"Den här äldre körningen har en bild som inte finns kvar i den privata bilageförvaringen. Ingenting körs om automatiskt. Starta en ny chatt i samma projekt och bifoga bilden igen; den här historiken lämnas kvar."
   :"Fortsätt där arbetet slutade. Sparade steg återanvänds. Ingenting startas automatiskt; en fortsättning använder xAI-krediter.");
 assistant.querySelector(".approval-actions.paused-run")?.remove();
 const actions=document.createElement("div");actions.className="approval-actions paused-run";
 const resumeButton=document.createElement("button");resumeButton.type="button";resumeButton.className="button-primary";
 resumeButton.textContent=needsImage?"Fortsätt i en ny chatt":"Fortsätt uppdraget";
 resumeButton.addEventListener("click",()=>{
  if($("#commandForm").classList.contains("busy")){toast("Vänta tills NyaNinja är klar, eller stoppa körningen.");return;}
  if(needsImage){
   actions.remove();startNewMission({quiet:true});
   const input=$("#commandInput");input.value=String(pendingRun.message||"").slice(0,4000);fitComposer();input.focus();
   toast("Bifoga bilden igen och skicka för att fortsätta i projektet.");return;
  }
  resumeButton.disabled=true;resumeButton.textContent="Ansluter…";
  actions.remove();setPlainBody(body,"");assistant.querySelector(".turn-work")?.remove();assistant._turn=null;
  resumeInterruptedChat(pendingRun,assistant,0,{explicit:true});
 });
 actions.append(resumeButton);assistant.append(actions);followChat();
}
/** On load: if the server is still running this very mission, show it live (and stoppable). Looking never starts anything. */
async function attachIfLive(pendingRun,assistant){
 const boundMissionId=activeMissionId;
 if(!boundMissionId||!assistant.isConnected)return;
 const probe=new AbortController();
 try{
  const response=await fetch(liveRunPath(boundMissionId)+"?after=0&epoch=",{headers:{accept:"text/event-stream","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store",signal:probe.signal});
  if(!response.ok){
   let detail={};try{detail=await response.json()}catch{}
   probe.abort();
   if(activeMissionId!==boundMissionId||!assistant.isConnected)return;
   const code=["LIVE_RUN_PAUSED","LIVE_RUN_FAILED","LIVE_RUN_ENDED","LIVE_RUN_NOT_FOUND"].includes(detail.error)?detail.error:(pendingRun?.reason||"LIVE_RUN_NOT_FOUND");
   if(pendingRun?.live===true||assistant._turn?.state==="working"){
    const failure=Object.assign(new Error(detail.message||code),{code});
    showPausedRun(assistant,{...pendingRun,reason:pendingRun?.reason||code},failure);
   }
   return;
  }
  probe.abort();
 }catch{return;}
 if(activeMissionId!==boundMissionId||!assistant.isConnected||$("#commandForm").classList.contains("busy"))return;
 assistant.querySelector(".approval-actions.paused-run")?.remove();assistant.querySelector(".turn-work")?.remove();assistant._turn=null;
 resumeInterruptedChat(pendingRun,assistant,0,{explicit:false});
}
async function resumeInterruptedChat(pendingRun,assistant,attempt=0,{explicit=false}={}){
 const body=assistant.querySelector(".message-body");
 if(!assistant.isConnected||!pendingRun||pendingRun.status!=="resume")return;
 if(recoveringMissionRunId===pendingRun.runId)return;
 const form=$("#commandForm");if(form.classList.contains("busy"))return;
 recoveringMissionRunId=pendingRun.runId;
 if(!assistant._turn||assistant._turn.state!=="working")createTurn(assistant);
 activeChatController=new AbortController();const controller=activeChatController,signal=controller.signal;setComposerBusy(true);
 setTurnLive(assistant._turn,attempt?"Ansluter igen · försök "+(attempt+1):explicit?"Fortsätter där körningen avbröts":"Kontrollerar om körningen fortfarande pågår");
 try{
  if(attempt===0||!explicit){
   // A run that is still going on the server is followed, not restarted: the whole run so far is replayed.
   liveCursor={missionId:activeMissionId,epoch:"",seq:0};
   if(await followLiveRun({assistant,body,signal,onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})}))return;
  }
  // Nothing is left to follow. Sending the message again starts a new, paid run, so only a click does it.
  if(!explicit){showPausedRun(assistant,pendingRun);return;}
  await streamChat({message:pendingRun.message,history:[],image:null,webSearch:WEB_SEARCH,signal,
   ...turnStreamHandlers(assistant,body,meta=>finishChatResponse(assistant,body,meta,{recovered:true}))});
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");return;
  }
  try{
   const historyUrl="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/chat";
   const response=await fetch(historyUrl,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw new Error("CHAT_HISTORY_UNAVAILABLE");
   const state=await response.json();if(state?.ok!==true||!Array.isArray(state.messages))throw new Error("CHAT_HISTORY_INVALID");
   const {userIndex,answer}=findTurnAnswer(state.messages,pendingRun.message);
   if(userIndex<0){finishTurn(assistant,{state:"error",text:"Kunde inte återuppta"});setPlainBody(body,"Historiken innehåller inte det här meddelandet längre. Ingenting nytt startades.");}
   else if(answer)finishChatResponse(assistant,body,{status:answer.status||"completed_with_caveat",answer:answer.content,ownerApprovals:answer.ownerApprovals,ownerDecisions:answer.ownerDecisions},{recovered:true});
   else if(state.pendingRun?.status==="blocked"){finishTurn(assistant,{state:"error",text:"Kunde inte återuppta säkert"});setPlainBody(body,"Det finns mer än en avbruten körning att stämma av. Ingenting startades, så inget kan ha körts två gånger.");}
   else if(state.pendingRun?.status==="resume"&&state.pendingRun.runId===pendingRun.runId&&attempt<2){
    setTurnLive(assistant._turn,"Ansluter igen strax");
    setTimeout(()=>resumeInterruptedChat(pendingRun,assistant,attempt+1,{explicit:false}),attempt===0?1200:3500);
   }else if(["LIVE_RUN_ENDED","LIVE_RUN_FAILED","LIVE_RUN_PAUSED"].includes(error?.code)){
    showPausedRun(assistant,state.pendingRun?.status==="resume"?(state.pendingRun.runId===pendingRun.runId?pendingRun:{...pendingRun,...state.pendingRun}):pendingRun,error);
   }else if(state.pendingRun?.status==="resume"){
    // Nothing is running and nothing will appear by itself: say what happened and offer the same Continue as a paused run.
    showPausedRun(assistant,state.pendingRun.runId===pendingRun.runId?pendingRun:{...pendingRun,...state.pendingRun},error);
   }else{finishTurn(assistant,{state:"warning",text:"Inget svar sparades"});setPlainBody(body,"Körningen avslutades utan ett sparat svar"+(error?.code&&/^[A-Z0-9_]{3,80}$/.test(error.code)?" ("+error.code+")":"")+". Ingenting körs nu. Skicka meddelandet igen om du vill att NyaNinja gör om det.");}
  }catch{finishTurn(assistant,{state:"error",text:"Historiken gick inte att läsa"});setPlainBody(body,"Historiken kunde inte läsas, så ingen ny körning startades. Försök igen om en stund.");}
 }
 finally{if(!ownerStillHoldsBrowser(signal))endHandoffWaiting("ended");if(activeChatController===controller)activeChatController=null;setComposerBusy(false);if(recoveringMissionRunId===pendingRun.runId)recoveringMissionRunId=null;}
}
let chatRestoreGeneration=0;
async function restoreChatSession({showError=false,sharedRefresh=false,loadedChat=null}={}){
 const restoringProjectId=projectId;
 if(!activeMissionId)return false;
 const generation=++chatRestoreGeneration;
 const restoringMissionId=activeMissionId;
 try{
  const firstRead=generation===1&&restoringMissionId===requestedStartupMissionId&&!loadedChat?openingJournal:null;
  openingJournal=null;
  const early=firstRead?await firstRead:null;
  if(firstRead&&!chatSelection)$("#chatLoading").hidden=true;
  if(historyRevoked||generation!==chatRestoreGeneration||activeMissionId!==restoringMissionId)return false;
  const loaded=loadedChat??(early?.ok?early:await loadAllMissionChat(restoringMissionId));
  if(!loaded.ok){if(showError)toast("Historiken kunde inte hämtas från projektjournalen.");return false;}
  const payload=loaded.payload;
  if(generation!==chatRestoreGeneration||activeMissionId!==restoringMissionId||projectId!==restoringProjectId||historyRevoked)return false;
  if(payload.mission?.projectId&&payload.mission.projectId!==restoringProjectId)return false;
  if(sharedRefresh&&!studioIdleForSharedFollow())return false;
  if(payload.budget&&typeof payload.budget==="object")applyMissionBudget(payload.budget);
  // Hydration is a replacement, never an append: repeated restores cannot duplicate a transcript.
  const log=$("#chatLog");log.replaceChildren();log.classList.remove("active");chatHistory.length=0;
  log.dataset.missionId=restoringMissionId;
  const restoredMessageIds=new Set();
  let lastAssistant=null;
  setChatTitle(payload.messages.find(message=>message?.role==="user"&&typeof message.content==="string")?.content||"");
  for(const message of payload.messages){
   if(!["user","assistant"].includes(message.role)||typeof message.content!=="string")continue;
   const stableId=typeof message.id==="string"&&message.id.length<=200?message.id:null;
   if(stableId&&restoredMessageIds.has(stableId))continue;
   if(stableId)restoredMessageIds.add(stableId);
   const item=addChatMessage(message.role,message.content);
   if(stableId)item.dataset.messageId=stableId;
   if(message.role==="assistant"){
    renderChatMarkdown(item.querySelector(".message-body"),message.content);
    renderTurnActions(item,item.querySelector(".message-body"),{status:message.status});
    // Only the approval on the very last turn can still be decided; earlier ones are history.
    for(const card of log.querySelectorAll(".approval-card,.decision-card"))card.dataset.supersededOnLoad="true";
    lastAssistant=item;lastAssistant._savedStatus=typeof message.status==="string"?message.status:null;
    lastAssistant._savedReason=typeof message.reason==="string"?message.reason:null;
    lastAssistant._savedOutcomeVerification=typeof message.outcomeVerification==="string"?message.outcomeVerification:null;
    lastAssistant._savedDeliveryStatus=typeof message.deliveryStatus==="string"?message.deliveryStatus:null;
    lastAssistant._savedReceiptCount=Number.isSafeInteger(message.receiptCount)?message.receiptCount:null;
    lastAssistant._savedProjectOutcome=message.projectOutcome&&typeof message.projectOutcome==="object"?message.projectOutcome:null;
    for(const approval of message.ownerApprovals||[])renderOwnerApproval(item,approval);
    for(const decision of message.ownerDecisions||[])renderOwnerDecision(item,decision);
    if(message.chatAsset)showChatAsset(item,message.chatAsset);
   }else for(const card of log.querySelectorAll(".approval-card,.decision-card"))card.dataset.supersededOnLoad="true";
   if(message.imageAttached===true){const attachment=document.createElement("span");attachment.className="chat-receipt";attachment.textContent=message.attachmentAvailable===true?"Skärmbild sparad privat · kan användas vid återupptagning":"Skärmbild bifogad · behöver bifogas igen för en ny körning";item.append(attachment);}
   chatHistory.push({role:message.role,content:clipHistoryContent(message.content)});
  }
  while(chatHistory.length>8)chatHistory.shift();
  const pending=payload.pendingRun;
  const activity=Array.isArray(payload.activity)?payload.activity:[];
  if(pending?.status==="resume"){
   // The interrupted turn gets a live line; its saved steps are replayed into it, nothing is written into the answer.
   const assistant=addChatMessage("assistant","",{streaming:true});
   for(const item of activity)turnEvent(assistant,item,{replay:true});
   if(pending.live===true){
    if(!assistant._turn||assistant._turn.state!=="working")createTurn(assistant);
    setTurnLive(assistant._turn,"Arbetar");
    queueMicrotask(()=>attachIfLive(pending,assistant));
   }else{
    showPausedRun(assistant,pending);
    queueMicrotask(()=>attachIfLive(pending,assistant));
   }
  }else if(pending?.status==="blocked"){
   const assistant=addChatMessage("assistant","");
   const body=assistant.querySelector(".message-body");
   finishTurn(assistant,{state:"warning",text:"Återupptagning blockerad · säkerhetskontroll"});
   setPlainBody(body,pending.reason==="MISSION_MULTIPLE_INTERRUPTED_RUNS"
    ?"Flera avbrutna körningar hittades i samma uppdrag. För att undvika dubbelarbete startar NyaNinja ingenting automatiskt. Starta en ny chatt i samma projekt för att fortsätta; den här historiken finns kvar."
    :"Ett tidigare uppdrag behöver stämmas av innan det kan fortsätta. NyaNinja har inte startat något nytt. Starta en ny chatt i samma projekt om du vill fortsätta arbetet.");
   const actions=document.createElement("div");actions.className="approval-actions paused-run";
   const fresh=document.createElement("button");fresh.type="button";fresh.className="button-primary";fresh.textContent="Ny chatt i projektet";
   fresh.addEventListener("click",()=>startNewMission());
   actions.append(fresh);assistant.append(actions);
  }else if(lastAssistant){
   if(activity.length||lastAssistant._savedStatus){
    createTurn(lastAssistant,{live:false});
    for(const item of activity)turnEvent(lastAssistant,item,{replay:true});
    restoreChatTerminal(lastAssistant,activity);
    const verdict=turnVerdict({
     status:lastAssistant._savedStatus||"completed",
     reason:lastAssistant._savedReason,
     outcomeVerification:lastAssistant._savedOutcomeVerification,
     deliveryStatus:lastAssistant._savedDeliveryStatus,
     receiptCount:lastAssistant._savedReceiptCount,
     projectOutcome:lastAssistant._savedProjectOutcome
    },{game:lastAssistant._turn.game});
    finishTurn(lastAssistant,verdict);
    if(verdict.state==="waiting")setOperatorState("Väntar på dig","warning");
    else if(verdict.state==="error"||["failed","blocked"].includes(lastAssistant._savedStatus))setOperatorState("Stoppat","error");
    else setOperatorState("Redo","success");
   }else restoreChatTerminal(lastAssistant,activity);
  }
  if(["awaiting_approval","awaiting_input"].includes(lastAssistant?._savedStatus)){
   $("#commandInput").placeholder=lastAssistant._savedStatus==="awaiting_input"?DECISION_WAITING_PLACEHOLDER:APPROVAL_WAITING_PLACEHOLDER;
  }else{
   for(const card of log.querySelectorAll(".decision-card"))card._supersede?.();
  }
  if(lastAssistant?._savedStatus==="awaiting_input"){
   for(const card of log.querySelectorAll(".decision-card")){
    if(card.closest(".chat-message")!==lastAssistant)card._supersede?.();
   }
  }
  workspacePanel.restoreFromActivity(activity);
  workspacePanel.refresh();
  renderProjectTitle();
  return true;
 }catch(error){
  if(showError)toast("Den sparade sessionen kunde inte öppnas. Kontrollera projektåtkomsten och försök igen.");
  renderProjectTitle();
  return false;
 }
}

let missionLibraryMissions=[];
let missionLibraryLoading=false;
let missionLibraryError=false;
let gameLibraryLoading=false,gameLibraryGeneration=0;
const erasedChats=new Set();
let gameLibraryItems=[];
async function readProjectGames(id,key){
 const response=await fetch("/v1/projects/"+encodeURIComponent(id)+"/games",{headers:{accept:"application/json","x-nyaninja-project-key":key},credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error("GAME_LIBRARY_REQUEST_FAILED");
 const payload=await response.json();
 if(payload?.ok!==true||!Array.isArray(payload.games))throw new Error("GAME_LIBRARY_RESPONSE_INVALID");
 return payload;
}
const gameTitleKey=value=>String(value||"").normalize("NFC").trim().replace(/\s+/g," ").toLocaleLowerCase("sv-SE");
function namedGameContinuation(message){
 // Only explicit requests with a complete title may cross project boundaries.
 const text=gameTitleKey(message).replace(/[.!]+$/,"");
 const match=/^(?:fortsätt(?: att)?(?: utveckla)?(?: och förbättra)?|förbättra|bygg vidare på) (?:spelet (.{1,60})|(.{1,60})-spelet)$/.exec(text)
  ||/^continue (?:working on |developing )?(?:the )?(.{1,60}) game$/.exec(text);
 return match?gameTitleKey(match[1]||match[2]):null;
}
let resolvingGame=false;
async function verifyNamedGame(name,message,resumed){
 const matches=()=>knownProjects().filter(item=>gameTitleKey(item.title)===name);
 const candidates=matches();
 if(candidates.length!==1){
  toast(candidates.length?"Flera projekt har det namnet. Välj rätt projekt i menyn.":"Jag hittar inte spelet. Kontrollera projektnamnet i menyn.");
  return false;
 }
 const id=candidates[0].id,key=projectKeyFor(id),mission=activeMissionId;
 if(!key){toast("Projektets åtkomstnyckel saknas.");return false;}
 if(id!==projectId&&(pendingScreenshot||resumed)){
  toast("Öppna spelprojektet i menyn innan du skickar meddelandet.");return false;
 }
 resolvingGame=true;
 try{
  const {games,workspaceRevision}=await readProjectGames(id,key);
  // A historical build is insufficient if the working copy now names a different game.
  const current=games.find(game=>game?.gameId==="current-workspace");
  const live=game=>game?.launchable===true&&game.revision===workspaceRevision&&gameTitleKey(game.title)===name;
  const confirmed=Number.isSafeInteger(workspaceRevision)&&workspaceRevision>0&&
   (current?live(current):games.some(game=>game?.saved===true&&live(game)));
  const now=matches();
  if(!confirmed||now.length!==1||now[0].id!==id||projectKeyFor(id)!==key){
   toast("Kunde inte bekräfta spelets aktuella version. Öppna projektet i menyn.");return false;
  }
  if(activeMissionId!==mission||pendingHandoff||$("#commandInput").value.trim()!==message||
     $("#commandForm").classList.contains("busy")||(id!==projectId&&pendingScreenshot))return false;
  if(id===projectId)return true;
  // Send only the explicit text through the existing one-shot draft. No other project's chat or attachments.
  switchProject(id,{draft:message});
  return false;
 }catch{toast("Kunde inte kontrollera spelprojektet. Inget uppdrag har startats.");return false;}
 finally{resolvingGame=false;}
}
const GAME_VERDICT_LABEL={proven:"Bevisat",partial:"Delvis bevisat",unplayable:"Ospelbart",not_run:"Ej testat"};
async function deleteSavedGame(game,button){
 if(!game?.saved||!game.projectId||!/^[a-f0-9]{32}$/.test(game.projectId)||!/^[a-f0-9]{64}$/.test(game.gameId||""))return;
 const title=String(game.title||"den här spelversionen").slice(0,80);
 if(!window.confirm("Radera den sparade versionen \""+title+"\" från biblioteket? Arbetsfiler och eventuell bygghistorik behålls."))return;
 button.disabled=true;button.textContent="Raderar…";
 try{
  const key=projectKeyFor(game.projectId);
  if(!key)throw new Error("PROJECT_ACCESS_KEY_MISSING");
  const response=await fetch("/v1/projects/"+encodeURIComponent(game.projectId)+"/games/"+encodeURIComponent(game.gameId),{
   method:"DELETE",credentials:"same-origin",cache:"no-store",
   headers:{accept:"application/json","x-nyaninja-project-key":key}
  });
  const payload=await response.json().catch(()=>null);
  if(!(response.ok&&payload?.ok===true&&payload.deleted===true)&&!(response.status===404&&payload?.error==="SAVED_GAME_NOT_FOUND"))throw new Error(payload?.error||"SAVED_GAME_DELETE_FAILED");
  gameLibraryGeneration++;
  if(game.projectId===projectId&&previewBelongsToCurrentProject())closeProjectPreview();
  gameLibraryItems=gameLibraryItems.filter(item=>!(item.projectId===game.projectId&&item.gameId===game.gameId));
  $("#gameLibraryStatus").textContent=gameLibraryItems.length+" versioner i "+new Set(gameLibraryItems.map(item=>item.projectId)).size+" projekt";
  renderGameLibrary();toast(payload?.artifactRetained?"Spelversionen raderades från biblioteket. Bygghistoriken finns kvar.":"Spelversionen raderades från biblioteket.");
 }catch(error){button.disabled=false;button.textContent="Radera";toast(error.message==="PROJECT_ACCESS_KEY_MISSING"?"Projektets åtkomstnyckel saknas.":"Kunde inte radera spelversionen.");}
}
function gameCard(game,{compact=false}={}){
 const card=document.createElement("article");card.className="game-card"+(compact?" compact":"");
 const launch=document.createElement("button");launch.type="button";launch.className="game-card-launch";
 const thumb=document.createElement("span");thumb.className="game-card-thumb";
 if(game.thumbnailUrl){const img=document.createElement("img");img.alt="";img.loading="lazy";img.decoding="async";img.src=game.thumbnailUrl;img.addEventListener("error",()=>img.remove(),{once:true});thumb.append(img);}
 else{const glyph=document.createElement("span");glyph.className="game-card-glyph";glyph.textContent=game.kind==="slot"?"◆":"▶";thumb.append(glyph);}
 const badges=document.createElement("span");badges.className="game-card-badges";
 if(game.kind==="slot"){const b=document.createElement("span");b.className="game-badge slot";b.textContent="Slot"+(Number.isFinite(game.rtp)?(compact?" · ":" · RTP ")+(Math.round(game.rtp*1000)/10).toLocaleString("sv-SE")+" %":"");badges.append(b);}
 if(GAME_VERDICT_LABEL[game.verdict]){const b=document.createElement("span");b.className="game-badge verdict "+game.verdict;const ratio=Number.isSafeInteger(game.proven)&&Number.isSafeInteger(game.total)&&game.total?game.proven+"/"+game.total:"";b.textContent=compact?(game.verdict==="proven"?"✓ ":game.verdict==="partial"?"◐ ":"")+(ratio||GAME_VERDICT_LABEL[game.verdict]):GAME_VERDICT_LABEL[game.verdict]+(ratio?" "+ratio:"");b.title=GAME_VERDICT_LABEL[game.verdict]+(ratio?" "+ratio:"");badges.append(b);}
 thumb.append(badges);
 const copy=document.createElement("span");copy.className="game-card-copy";
 const title=document.createElement("strong");title.className="game-card-title";title.textContent=game.title&&game.title!=="index.html"?game.title:(game.projectTitle||"Namnlöst spel");
 const meta=document.createElement("span");meta.className="game-card-meta";
 const when=game.savedAt?new Date(game.savedAt):game.updatedAt?new Date(game.updatedAt):null;
 meta.textContent=(game.launchable?"Sparad version":"Förhandsvisning ej tillgänglig")+(when&&!isNaN(when)?" · "+when.toLocaleDateString("sv-SE",{day:"numeric",month:"short"}):"")+(game.current?"":" · annat projekt");
 copy.append(title,meta);
 const play=document.createElement("span");play.className="game-card-play";play.setAttribute("aria-hidden","true");play.textContent=game.launchable?"▶":"–";
 launch.append(thumb,copy,play);launch.setAttribute("aria-label","Starta "+title.textContent);
 if(!game.launchable||!game.artifactUrl){launch.disabled=true;launch.title="Förhandsvisning ej tillgänglig";}
 launch.addEventListener("click",()=>startSavedGame(game));card.append(launch);
 if(game.saved&&!compact){
  const actions=document.createElement("div");actions.className="game-card-actions";
  const remove=document.createElement("button");remove.type="button";remove.className="game-card-delete";remove.textContent="Radera";
  remove.setAttribute("aria-label","Radera sparad version av "+title.textContent);
  remove.addEventListener("click",()=>deleteSavedGame(game,remove));actions.append(remove);card.append(actions);
 }
 return card;
}
function renderGameLibrary(){
 const list=$("#gameLibraryList");list.replaceChildren();
 if(!gameLibraryItems.length){
  const empty=document.createElement("div");empty.className="mission-library-empty";empty.textContent=$("#gameLibraryStatus").textContent.includes("kunde inte läsas")?"Inga spel kunde visas från de lästa projekten.":"Inga sparade spel ännu.";list.append(empty);renderRecentGames();return;
 }
 const groups=new Map();
 for(const game of gameLibraryItems){const key=game.projectId||"unknown";if(!groups.has(key))groups.set(key,[]);groups.get(key).push(game);}
 for(const [id,games] of groups){
  const group=document.createElement("section");group.className="game-project-group";
  const heading=document.createElement("div");heading.className="game-project-heading";
  const name=document.createElement("strong");name.textContent=games[0].projectTitle||games[0].title||"Namnlöst projekt";
  const count=document.createElement("span");count.textContent=games.length+" "+(games.length===1?"version":"versioner");
  heading.append(name,count);group.append(heading);
  const cards=document.createElement("div");cards.className="game-project-cards";
  for(const game of games)cards.append(gameCard(game));
  group.append(cards);list.append(group);
 }
 renderRecentGames();
}
function renderRecentGames(){
 const shelf=$("#recentGames");if(!shelf)return;
 const items=gameLibraryItems.filter(game=>game.saved).slice(0,4);
 shelf.hidden=!items.length;
 const row=$("#recentGamesList");row.replaceChildren(...items.map(game=>gameCard(game,{compact:true})));
}
async function loadGameLibrary(){
 if(gameLibraryLoading)return;
 const generation=gameLibraryGeneration;
 gameLibraryLoading=true;$("#gameLibraryStatus").textContent="Letar efter startbara spel…";
 try{
  const persisted=knownProjects().filter(item=>!landingDraft||item.id!==projectId).map(item=>{let key=null;try{key=localStorage.getItem("nyaninja.project-key.v1:"+item.id);}catch{}return {...item,key:item.id===projectId?projectAccessKey:key};}).filter(item=>item.key&&/^[a-f0-9]{64}$/.test(item.key));
  // Home is an unpublished draft, so saved games come from the owner's persisted projects.
  // A first visit has none yet; read the in-memory draft identity without writing it to storage.
  const projects=landingDraft&&!persisted.length?[{id:projectId,title:"",key:projectAccessKey}]:persisted;
  const results=await Promise.all(projects.map(async item=>{
   try{
    const payload=await readProjectGames(item.id,item.key);
    const games=payload.games.filter(game=>game&&game.saved===true&&/^[a-f0-9]{64}$/.test(game.gameId||""));
    return {games:games.map(game=>({...game,projectId:item.id,projectTitle:item.title||"",current:!landingDraft&&item.id===projectId})),partial:payload.savedInventoryComplete===false};
   }catch{return landingDraft&&item.id===projectId?{games:[],partial:false}:null;}
  }));
  const failed=results.filter(result=>result===null||result.partial).length;
  if(results.length&&results.every(result=>result===null))throw new Error("GAME_LIBRARY_UNAVAILABLE");
  if(generation!==gameLibraryGeneration)return;
  gameLibraryItems=results.filter(Boolean).flatMap(result=>result.games).sort((a,b)=>(b.savedAt||Date.parse(b.updatedAt||"")||0)-(a.savedAt||Date.parse(a.updatedAt||"")||0));
  $("#gameLibraryStatus").textContent=gameLibraryItems.length
   ?gameLibraryItems.length+" versioner i "+new Set(gameLibraryItems.map(item=>item.projectId)).size+" projekt"
   :"";
  if(failed)$("#gameLibraryStatus").textContent+=($("#gameLibraryStatus").textContent?" · ":"")+failed+" projekt kunde inte läsas";
  renderGameLibrary();
 }catch{
  gameLibraryItems=[];  $("#gameLibraryStatus").textContent="";
  $("#gameLibraryList").replaceChildren();
  const note=document.createElement("div");note.className="mission-library-empty";note.textContent="Spelen kunde inte läsas just nu.";$("#gameLibraryList").append(note);
 }finally{gameLibraryLoading=false;if(generation!==gameLibraryGeneration)void loadGameLibrary();}
}
function setGameLibraryOpen(open){
 const panel=$("#gameLibrary"),toggle=$("#gameLibraryToggle");
 panel.hidden=!open;toggle.setAttribute("aria-expanded",open?"true":"false");
 if(open){
  setMemoryOpen(false);
  showChatSurface();
  loadGameLibrary();
 }
}
function startSavedGame(game){
 if(!game||game.launchable!==true)return;
 const revision=Number.isSafeInteger(game.revision)&&game.revision>0?game.revision:1;
 if(game.projectId&&game.projectId!==projectId){switchProject(game.projectId,{autoplay:revision,autoplayUrl:game.saved?game.artifactUrl:null});return;}
 setGameLibraryOpen(false);setStudioMenu(false,{focus:false});
 $("#projectPreview").classList.add("active");
 showProjectPreview(revision,game.saved?game.artifactUrl:null);
 toast("Startar "+String(game.title||"spelet").slice(0,48));
}
/* ── Chats & projects menu ─────────────────────────────────────────────────────
 * Every conversation of this project, newest first, straight from the project's journal, plus the
 * other projects in this browser. Opening a chat continues that same conversation; deleting one
 * erases it on the server for real (DELETE /missions/:id). Wide screens keep the menu docked beside
 * the stage; phones and tablets open it as a drawer. */
const RAIL_PREF_KEY="nyaninja.rail.v2";
const otherProjectChats=new Map();
let projectView=false,historyLimit=8,historyWorkers=0,historyRevoked=false;
function historyProjects(){
 const projects=new Map();
 for(const project of knownProjects()){
  if(project.id!==projectId&&projectKeyFor(project.id))projects.set(project.id,project);
 }
 return [...projects.values()].sort((a,b)=>Number(b.createdAt)-Number(a.createdAt));
}
// Read summaries only, two at a time. Never preload a transcript or start a run.
function fillHistory(){
 if(historyRevoked||$("#studioRail").hidden||projectView||historyWorkers>=2)return;
 for(const {id} of historyProjects().slice(0,historyLimit)){
  if(historyWorkers>=2)break;
  if(otherProjectChats.has(id))continue;
  const state={open:false,missions:null,loading:true,error:false};
  otherProjectChats.set(id,state);
  historyWorkers++;
  fetchMissions(id).then(rows=>{state.missions=rows;}).catch(()=>{state.error=true;}).finally(()=>{
   historyWorkers--;state.loading=false;
   fillHistory();
   if(!historyRevoked&&(!projectView||state.open))renderMissionLibrary();
  });
 }
}
function selectHistoryView(projects){
 projectView=projects;
 $("#viewChats").setAttribute("aria-pressed",String(!projects));
 $("#viewProjects").setAttribute("aria-pressed",String(projects));
 $("#railHistory").hidden=projects;
 $("#railProjects").hidden=!projects;
 $("#studioRail .rail-scroll").scrollTop=0;
 fillHistory();renderMissionLibrary({force:true});
}
$("#viewChats").addEventListener("click",()=>selectHistoryView(false));
$("#viewProjects").addEventListener("click",()=>selectHistoryView(true));
$("#railMore").addEventListener("click",()=>{
 let retry=missionLibraryError;
 for(const [id,state] of otherProjectChats)if(state.error){otherProjectChats.delete(id);retry=true;}
 if(!retry)historyLimit+=8;
 fillHistory();loadMissionLibrary();
});
function relativeWhen(iso){
 const time=Date.parse(iso||"");if(!Number.isFinite(time))return "";
 const date=new Date(time),now=new Date(),yesterday=new Date(now);yesterday.setDate(now.getDate()-1);
 if(date.toDateString()===now.toDateString())return date.toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"});
 if(date.toDateString()===yesterday.toDateString())return "igår";
 return date.toLocaleDateString("sv-SE",{day:"numeric",month:"short"});
}
function chatGroup(iso){
 const time=Date.parse(iso||"");if(!Number.isFinite(time))return "Tidigare";
 const day=new Date();day.setHours(0,0,0,0);const start=day.getTime();
 if(time>=start)return "Idag";
 if(time>=start-86_400_000)return "Igår";
 if(time>=start-6*86_400_000)return "Senaste veckan";
 if(time>=start-29*86_400_000)return "Senaste 30 dagarna";
 return "Tidigare";
}
function projectKeyFor(id){
 if(id===projectId)return projectAccessKey;
 try{const key=localStorage.getItem("nyaninja.project-key.v1:"+id);return /^[a-f0-9]{64}$/.test(key||"")?key:null;}catch{return null;}
}
function conversationTitle(text){
 const clean=String(text||"").replace(/\s+/g," ").trim();
 if(!clean)return "";
 const first=clean.split(/(?<=[.!?])\s/)[0];
 return first.length>56?first.slice(0,55).trimEnd()+"…":first;
}
function missionTitle(mission){return conversationTitle(mission?.goal)||"Chatt utan titel";}
/** The open conversation's name, above the chat. */
function setChatTitle(text){
 const title=conversationTitle(text)||"Ny chatt";
 const el=$("#chatTitle");if(el){el.textContent=title;el.title=title;}
 // The header reads project › chat, so the conversation needs no title bar of its own.
 const crumb=$("#headerChatTitle");if(crumb){crumb.textContent=title==="Ny chatt"?"":title;crumb.title=title;}
 syncCrumbs();
 syncComposerContext();
}
/** Projects are named by their first message, so project and chat are often the same words: say them once. */
function syncCrumbs(){
 const brand=document.querySelector(".studio-brand");if(!brand)return;
 const norm=text=>String(text||"").replace(/\s+/g," ").trim().toLocaleLowerCase("sv");
 const chat=norm($("#headerChatTitle")?.textContent),project=norm($("#projectTitle")?.textContent);
 const identical=Boolean(chat&&project)&&chat===project;
 const generatedPrefix=project.length>=12&&(chat.startsWith(project+" ")||chat.startsWith(project+",")||(project.length>=50&&shortProjectTitle(chat)===project));
 brand.classList.toggle("crumb-same",identical||generatedPrefix);
}
async function fetchMissions(id){
 const key=projectKeyFor(id);if(!key)throw new Error("PROJECT_KEY_MISSING");
 const response=await fetch("/v1/projects/"+encodeURIComponent(id)+"/missions?limit=30",{headers:{accept:"application/json","x-nyaninja-project-key":key},credentials:"same-origin",cache:"no-store"});
 if(!response.ok)throw new Error("MISSION_LIBRARY_REQUEST_FAILED");
 const payload=await response.json();
 if(payload?.ok!==true||!Array.isArray(payload.missions))throw new Error("MISSION_LIBRARY_RESPONSE_INVALID");
 return payload.missions.filter(mission=>mission&&typeof mission.missionId==="string"&&mission.projectId===id&&!erasedChats.has(id+":"+mission.missionId));
}
function chatRow(mission,ownerProjectId=projectId){
 const li=document.createElement("li");li.className="rail-chat";li.dataset.missionId=mission.missionId;li.dataset.owner=ownerProjectId;
 if(ownerProjectId===projectId&&mission.missionId===activeMissionId)li.setAttribute("aria-current","true");
 const open=document.createElement("button");open.type="button";open.className="rail-chat-open";open.title=String(mission.goal||missionTitle(mission));
 const title=document.createElement("span");title.className="rail-chat-title";title.textContent=missionTitle(mission);
 const when=document.createElement("span");when.className="rail-chat-when";when.textContent=relativeWhen(mission.updatedAt);
 open.append(title,when);
 if(!projectView){
  const project=railNames.get(ownerProjectId);
  if(project&&project!==missionTitle(mission)&&!String(mission.goal||"").startsWith(project)){
   const context=document.createElement("small");context.textContent=project;
   title.append(context);
   open.title+=" · "+project;
  }
 }
 open.addEventListener("click",()=>ownerProjectId===projectId?openSavedMission(mission.missionId):openOtherProjectChat(ownerProjectId,mission.missionId));
 const remove=iconButton("rail-chat-delete","Radera chatten "+missionTitle(mission),"trash",()=>confirmChatErase(li,mission,ownerProjectId));
 li.append(open,remove);
 return li;
}
/** Deleting asks once, in place, and says plainly that it cannot be undone. */
function confirmChatErase(li,mission,ownerProjectId){
 if(li.querySelector(".rail-confirm"))return;
 const bar=document.createElement("div");bar.className="rail-confirm";bar.setAttribute("role","group");bar.setAttribute("aria-label","Bekräfta radering");
 const text=document.createElement("span");text.className="rail-confirm-text";text.textContent="Radera för alltid?";
 const yes=document.createElement("button");yes.type="button";yes.className="rail-confirm-yes";yes.textContent="Radera";
 const no=document.createElement("button");no.type="button";no.className="rail-confirm-no";no.textContent="Avbryt";
 const close=()=>{bar.remove();li.querySelector(".rail-chat-delete")?.focus();if(railRenderDeferred)renderMissionLibrary({force:true});};
 no.addEventListener("click",close);
 bar.addEventListener("keydown",event=>{if(event.key==="Escape"){event.stopPropagation();close();}});
 yes.addEventListener("click",()=>eraseChat(li,mission,ownerProjectId,{yes,no,text}));
 bar.append(text,yes,no);li.append(bar);yes.focus();
}
async function eraseChat(li,mission,ownerProjectId,{yes,no,text}){
 const isOpen=ownerProjectId===projectId&&mission.missionId===activeMissionId;
 if(isOpen&&$("#commandForm").classList.contains("busy")){text.textContent="Stoppa körningen först.";return;}
 yes.disabled=true;no.disabled=true;text.textContent="Raderar…";
 try{
  const response=await fetch("/v1/projects/"+encodeURIComponent(ownerProjectId)+"/missions/"+encodeURIComponent(mission.missionId),{method:"DELETE",headers:{accept:"application/json","x-nyaninja-project-key":projectKeyFor(ownerProjectId)||""},credentials:"same-origin"});
  if(response.status===409){text.textContent="Chatten arbetar just nu. Stoppa den först.";yes.disabled=false;no.disabled=false;return;}
  // 404: already gone on the server, so it goes from the list too.
  const payload=await response.json().catch(()=>null);
  if(!(response.ok&&payload?.ok===true&&payload.missionId===mission.missionId)&&!(response.status===404&&payload?.error==="MISSION_NOT_FOUND"))throw new Error("CHAT_DELETE_UNCONFIRMED");
  erasedChats.add(ownerProjectId+":"+mission.missionId);
  try{
   localStorage.removeItem("nyaninja.cost.v1:"+mission.missionId);
   const key="nyaninja.mission.v1:"+ownerProjectId;
   if(localStorage.getItem(key)===mission.missionId){localStorage.removeItem(key);localStorage.removeItem(key+":confirmed");}
  }catch{}
  if(ownerProjectId===projectId)missionLibraryMissions=missionLibraryMissions.filter(item=>item.missionId!==mission.missionId);
  else{const entry=otherProjectChats.get(ownerProjectId);if(entry?.missions)entry.missions=entry.missions.filter(item=>item.missionId!==mission.missionId);}
  li.remove();
  if(isOpen)startNewMission({quiet:true});
  renderMissionLibrary({force:true});
  toast(payload?.erased?.runnerArtifactObjectsPending||payload?.erased?.attachmentObjectsPending?"Chatten raderades. Vissa lagringsobjekt väntar på städning.":"Chatten raderades. Projektets filer finns kvar.");
 }catch{text.textContent="Kunde inte radera. Försök igen.";yes.disabled=false;no.disabled=false;}
}
let railRenderDeferred=false;
const railNames=new Map();
function renderMissionLibrary({force=false}={}){
 if(historyRevoked)return;
 if(!force&&document.querySelector("#studioRail .rail-confirm")){railRenderDeferred=true;return;}
 railRenderDeferred=false;
 const list=$("#missionLibraryList"),status=$("#missionLibraryStatus"),more=$("#railMore");
 const query=$("#missionLibrarySearch").value.trim().toLocaleLowerCase("sv");
 const includes=value=>String(value||"").toLocaleLowerCase("sv").includes(query);
 const matches=mission=>includes(mission.goal||missionTitle(mission));
 if(projectView){list.replaceChildren();renderOtherProjects(matches,query);return;}
 $("#railProjectList").replaceChildren();
 const projects=historyProjects();
 railNames.clear();
 railNames.set(projectId,$("#projectTitle").textContent);
 const entries=new Map();
 function add(owner,missions){
  for(const mission of missions||[]){
   const key=owner+":"+mission.missionId;
   if(erasedChats.has(key)||entries.has(key)||(!matches(mission)&&!includes(railNames.get(owner))))continue;
   entries.set(key,{owner,mission,time:Date.parse(mission.updatedAt)||0});
  }
 }
 add(projectId,missionLibraryMissions);
 if(activeMissionId&&$("#chatLog").classList.contains("active")&&!missionLibraryMissions.some(m=>m.missionId===activeMissionId)){
  add(projectId,[{missionId:activeMissionId,goal:$("#chatTitle").textContent,updatedAt:new Date().toISOString()}]);
 }
 let failed=missionLibraryError,remaining=false;
 for(const {id,title} of projects){
  railNames.set(id,title);
  const state=otherProjectChats.get(id);
  if(!state)remaining=true;
  if(state?.error)failed=true;
  add(id,state?.missions);
 }
 const rows=[...entries.values()].sort((a,b)=>b.time-a.time);
 const nodes=[];let group="";
 const focused=document.activeElement?.closest?.("#missionLibraryList .rail-chat");
 let refocus=null;
 for(const {owner,mission} of rows){
  const label=chatGroup(mission.updatedAt);
  if(label!==group){group=label;const head=document.createElement("li");head.className="rail-group";head.textContent=label;nodes.push(head);}
  const row=chatRow(mission,owner);
  if(focused?.dataset.owner===owner&&focused.dataset.missionId===mission.missionId)
   refocus=row.querySelector(document.activeElement.classList.contains("rail-chat-delete")?".rail-chat-delete":".rail-chat-open");
  nodes.push(row);
 }
 list.replaceChildren(...nodes);
 refocus?.focus({preventScroll:true});
 const loading=missionLibraryLoading||historyWorkers>0;
 status.textContent=failed?"Delar av historiken kunde inte hämtas.":rows.length?"":loading?"Hämtar chattar…":query?"Inga träffar i hämtade chattar.":remaining?"Inga chattar i de senaste projekten.":"Dina chattar visas här.";
 status.hidden=!status.textContent;
 more.hidden=loading||(!remaining&&!failed);
 more.textContent=failed?"Försök igen":query?"Sök i fler projekt":"Visa fler chattar";
}
function renderOtherProjects(matches,query){
 const others=historyProjects();
 $("#railProjectsTitle").textContent=landingDraft?"Projekt":"Andra projekt";
 const host=$("#railProjectList");host.replaceChildren();
 for(const project of others){
  const state=otherProjectChats.get(project.id)||{open:false,missions:null,loading:false,error:false};
  if(query&&!String(project.title||"").toLocaleLowerCase("sv").includes(query)&&!state.missions?.some(matches))continue;
  const li=document.createElement("li");li.className="rail-project";
  const head=document.createElement("button");head.type="button";head.className="rail-project-head";head.setAttribute("aria-expanded",state.open?"true":"false");
  const name=document.createElement("span");name.className="rail-project-name";name.textContent=project.title||"Namnlöst projekt";
  head.title=name.textContent;head.append(name);head.addEventListener("click",()=>toggleOtherProject(project.id));
  li.append(head);
  if(state.open){
   const chats=document.createElement("ol");chats.className="rail-chats";
   const go=document.createElement("li");go.className="rail-chat rail-chat-start";
   const start=document.createElement("button");start.type="button";start.className="rail-chat-open";start.textContent="Ny chatt i projektet";
   start.addEventListener("click",()=>{if(allowChatChange())switchProject(project.id,{newChat:true});});go.append(start);chats.append(go);
   if(state.loading||state.error){const note=document.createElement("li");note.className="rail-status";note.textContent=state.loading?"Hämtar chattar…":"Chattarna kunde inte läsas.";chats.append(note);}
   else for(const mission of (state.missions||[]).filter(matches))chats.append(chatRow(mission,project.id));
   li.append(chats);
  }
  host.append(li);
 }
 $("#railProjects").hidden=false;
 if(!host.childElementCount){
  const note=document.createElement("li");note.className="rail-status";
  note.textContent=query?"Inga matchande projekt.":"Inga andra projekt ännu.";host.append(note);
 }
 const status=$("#missionLibraryStatus");
 if(landingDraft)status.hidden=!query||Boolean(host.childElementCount);
 else if(query&&host.childElementCount)status.hidden=true;
}
async function toggleOtherProject(id){
 const state=otherProjectChats.get(id)||{open:false,missions:null,loading:false,error:false};
 state.open=!state.open;otherProjectChats.set(id,state);
 if(state.open&&!state.missions&&!state.loading){
  state.loading=true;state.error=false;renderMissionLibrary();
  try{state.missions=await fetchMissions(id);}catch{state.error=true;}
  state.loading=false;
 }
 renderMissionLibrary();
}
async function loadMissionLibrary(){
 fillHistory();
 if(missionLibraryLoading)return;
 if(landingDraft){renderMissionLibrary();return;}
 missionLibraryLoading=true;renderMissionLibrary();
 try{missionLibraryMissions=await fetchMissions(projectId);missionLibraryError=false;}
 catch{missionLibraryError=true;}
 finally{missionLibraryLoading=false;}
 renderMissionLibrary();
 const open=missionLibraryMissions.find(mission=>mission.missionId===activeMissionId);
 if(open)setChatTitle(missionTitle(open));
}
let chatMenuRefresh=0;
/** After each finished turn the list picks up the new or reordered conversation. */
function refreshChatMenu(){clearTimeout(chatMenuRefresh);chatMenuRefresh=setTimeout(()=>loadMissionLibrary(),600);}
let chatSelection=null;
function cancelChatSelection(){
 openingJournal=null;
 chatSelection?.abort();
 chatSelection=null;
 $("#chatLog").removeAttribute("aria-busy");
 $("#chatLoading").hidden=true;
}
function allowChatChange(){
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return false;}
 if(($("#commandInput").value.trim()||pendingScreenshot)&&!confirm("Lämna det oskickade utkastet och byta chatt?"))return false;
 cancelChatSelection();
 return true;
}
function resetChatDraft(){
 $("#commandInput").value="";clearAttachment();fitComposer();
}
function openOtherProjectChat(id,missionId){
 if(historyRevoked||!projectKeyFor(id)||!allowChatChange())return;
 afterMenuChoice();
 $("#chatLoading").hidden=false;
 try{localStorage.setItem("nyaninja.mission.v1:"+id,missionId);localStorage.setItem("nyaninja.mission.v1:"+id+":confirmed",missionId);}catch{}
 if(!switchProject(id,{missionId}))$("#chatLoading").hidden=true;
}
function afterMenuChoice(){
 if(!railDockQuery.matches)setStudioMenu(false,{focus:false,remember:false});
 showChatSurface();
}
async function openSavedMission(missionId){
 const form=$("#commandForm");if(form.classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 if(typeof missionId!=="string"||!missionLibraryMissions.some(item=>item.missionId===missionId))return;
 if(missionId===activeMissionId&&$("#chatLog").classList.contains("active")){cancelChatSelection();afterMenuChoice();return;}
 if(historyRevoked||!allowChatChange())return;
 const selection=chatSelection=new AbortController();
 const previousDraft=$("#commandInput").value,previousImage=pendingScreenshot,origin=activeMissionId;
 afterMenuChoice();
 $("#chatLog").setAttribute("aria-busy","true");$("#chatLoading").hidden=false;
 let loadedChat;
 try{loadedChat=await loadAllMissionChat(missionId,selection.signal);}
 catch{if(selection.signal.aborted)return;}
 finally{if(chatSelection===selection){chatSelection=null;$("#chatLoading").hidden=true;$("#chatLog").removeAttribute("aria-busy");}}
 if(selection.signal.aborted||activeMissionId!==origin||form.classList.contains("busy"))return;
 if(previousDraft!==$("#commandInput").value||previousImage!==pendingScreenshot){toast("Ditt utkast är kvar. Välj chatten igen för att byta.");return;}
 if(!loadedChat?.ok||(loadedChat.payload.mission?.projectId&&loadedChat.payload.mission.projectId!==projectId)||erasedChats.has(projectId+":"+missionId)){
  toast("Chatten kunde inte öppnas. Försök igen.");return;
 }
 resetChatDraft();
 setMissionLocation(missionId);
 endHandoffWaiting("ended");
 const previousMissionId=activeMissionId;
 activeMissionId=missionId;announceMissionReplayContext();try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}catch{}
 chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");setGameLibraryOpen(false);resetProgress();buildBoard.clear();
 const restored=await restoreChatSession({showError:true,loadedChat});
 if(activeMissionId!==missionId)return;
 if(!studioHasContent())setStudioOpen(false,{auto:true});
 if(restored){
  setChatTitle(missionTitle(missionLibraryMissions.find(item=>item.missionId===missionId)));
  renderMissionLibrary();
  window.nyaNinjaRememberWorkspaceActive?.();
  if(!window.matchMedia("(hover: none)").matches)$("#commandInput").focus();
 }else{
  activeMissionId=previousMissionId;setMissionLocation(activeMissionId);announceMissionReplayContext();try{if(activeMissionId){localStorage.setItem(missionStorageKey,activeMissionId);localStorage.setItem(missionConfirmationKey,activeMissionId);}else{localStorage.removeItem(missionStorageKey);localStorage.removeItem(missionConfirmationKey);}}catch{}
  chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");
  await restoreChatSession();
 }
}
function startNewMission({quiet=false}={}){
 if(!quiet){if(!allowChatChange())return;resetChatDraft();}
 else cancelChatSelection();
 $("#missionLibrarySearch").value="";
 if(projectView)selectHistoryView(false);
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 endHandoffWaiting("ended");
 setMissionLocation(null);
 const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);
 activeMissionId=crypto.randomUUID?crypto.randomUUID():[...bytes].map(value=>value.toString(16).padStart(2,"0")).join("");
 announceMissionReplayContext();
 try{localStorage.setItem(missionStorageKey,activeMissionId);localStorage.removeItem(missionConfirmationKey);}catch{}
 chatHistory.length=0;$("#chatLog").replaceChildren();$("#chatLog").classList.remove("active");activeTurn=null;clearInterval(turnTicker);turnTicker=null;setOperatorState("Redo","success");
 const budgetSelect=$("#missionBudgetSelect");if(budgetSelect)budgetSelect.value="2";
 setGameLibraryOpen(false);setMemoryOpen(false);setChatTitle("");resetProgress();buildBoard.clear();studioDismissed=false;if(!studioHasContent())setStudioOpen(false,{auto:true});renderMissionLibrary();renderProjectTitle();syncComposerContext();
 // A new chat keeps the project. The header already names it, so the transcript stays quiet.
 if(!quiet)$("#commandInput").focus();
 if(!quiet&&memoryRecords.length)toast("Ny chatt · NyaNinja minns fortfarande projektet");
 window.nyaNinjaRememberWorkspaceActive?.({missionId:null});
}
/* ── Projektminne ───────────────────────────────────────────────────────────────
 * What NyaNinja carries into every new chat in this project, straight from the project's memory store.
 * The owner reads, adds, pins and forgets records here; forgetting deletes them on the server. */
let memoryRecords=[],memoryLoading=false;
const MEMORY_KIND_LABEL={decision:"Beslut",preference:"Önskemål",style:"Stil",fact:"Fakta",constraint:"Begränsning",open_issue:"Öppen fråga",lesson:"Lärdom"};
const MEMORY_ERRORS={PROJECT_MEMORY_SECRET_REFUSED:"Det där ser ut som en hemlighet (lösenord eller nyckel). Sådant sparas aldrig i minnet.",PROJECT_MEMORY_FULL:"Minnet är fullt. Glöm något du inte behöver först.",PROJECT_MEMORY_TEXT_INVALID:"Skriv en mening på högst 400 tecken."};
async function memoryRequest(path,{method="GET",body=null}={}){
 const response=await fetch("/v1/projects/"+encodeURIComponent(projectId)+"/memory"+path,{method,credentials:"same-origin",cache:"no-store",
  headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey,...(body?{"content-type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const payload=await response.json().catch(()=>({}));
 if(!response.ok||payload?.ok!==true){const error=new Error(payload?.error||"PROJECT_MEMORY_FAILED");error.status=response.status;throw error;}
 return payload;
}
async function loadMemory(){
 if(memoryLoading)return;
 memoryLoading=true;$("#memoryStatus").textContent="Hämtar projektminnet…";
 try{memoryRecords=(await memoryRequest("")).records||[];$("#memoryStatus").textContent="";}
 catch{$("#memoryStatus").textContent="Projektminnet kunde inte läsas just nu.";}
 finally{memoryLoading=false;}
 renderMemory();
}
function renderMemory(){
 const list=$("#memoryList");list.replaceChildren();
 if(!memoryRecords.length){
  if(!$("#memoryStatus").textContent){const empty=document.createElement("div");empty.className="mission-library-empty";empty.textContent="Inget sparat än. NyaNinja sparar beslut, stil och lärdomar här medan ni arbetar, och du kan lägga till själv.";list.append(empty);}
  return;
 }
 for(const kind of Object.keys(MEMORY_KIND_LABEL)){
  const records=memoryRecords.filter(record=>record.kind===kind);if(!records.length)continue;
  const group=document.createElement("section");group.className="memory-group";
  const heading=document.createElement("h3");heading.textContent=MEMORY_KIND_LABEL[kind];group.append(heading);
  for(const record of records){
   const item=document.createElement("article");item.className="memory-item";item.dataset.by=record.by;if(record.pinned)item.dataset.pinned="true";
   const text=document.createElement("p");text.textContent=record.text;
   const meta=document.createElement("span");meta.className="memory-meta";
   meta.textContent=(record.by==="owner"?"Du":"NyaNinja")+" · "+relativeWhen(record.updatedAt)+(record.pinned?" · fäst":"");
   const actions=document.createElement("div");actions.className="memory-actions";
   const pin=document.createElement("button");pin.type="button";pin.className="memory-pin";pin.textContent=record.pinned?"Lossa":"Fäst";pin.setAttribute("aria-pressed",record.pinned?"true":"false");
   pin.addEventListener("click",async()=>{pin.disabled=true;try{await memoryRequest("/"+record.id+"/pin",{method:"POST",body:{pinned:!record.pinned}});await loadMemory();}catch{pin.disabled=false;toast("Kunde inte ändra.");}});
   const forget=document.createElement("button");forget.type="button";forget.className="memory-forget";forget.textContent="Glöm";
   forget.addEventListener("click",async()=>{
    if(forget.dataset.confirm!=="true"){forget.dataset.confirm="true";forget.textContent="Glöm för alltid?";return;}
    forget.disabled=true;
    try{await memoryRequest("/"+record.id,{method:"DELETE"});memoryRecords=memoryRecords.filter(item=>item.id!==record.id);renderMemory();toast("Glömt");}
    catch{forget.disabled=false;toast("Kunde inte glömma just nu.");}
   });
   actions.append(pin,forget);item.append(text,meta,actions);group.append(item);
  }
  list.append(group);
 }
}
function setMemoryOpen(open){
 const panel=$("#memoryPanel"),toggle=$("#memoryToggle");if(!panel)return;
 panel.hidden=!open;toggle.setAttribute("aria-expanded",open?"true":"false");
 if(open){setGameLibraryOpen(false);showChatSurface();loadMemory();}
}
$("#memoryToggle").addEventListener("click",()=>{setMemoryOpen($("#memoryPanel").hidden);setStudioMenu(false,{focus:false});if(!$("#memoryPanel").hidden)$("#memoryText").focus();});
$("#memoryClose").addEventListener("click",()=>{setMemoryOpen(false);$("#commandInput").focus();});
$("#continuationToggle")?.addEventListener("click",async()=>{
 const button=$("#continuationToggle");if(!button||!activeMissionId)return;
 const enable=button.getAttribute("aria-pressed")!=="true";
 const boundProjectId=projectId,boundMissionId=activeMissionId,boundProjectKey=projectAccessKey,boundPlanDigest=button.dataset.planDigest;
 button.disabled=true;
 try{
  if(enable){
   if(!/^[a-f0-9]{64}$/.test(boundPlanDigest||""))throw new Error("MISSION_CONTINUATION_PLAN_OR_STATE_INVALID");
   const response=await continuationRequest("",{method:"POST",projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey,body:{
    enabled:true,planDigest:boundPlanDigest,expiresAt:Date.now()+6*60*60_000,
    maxWakeups:4,maxRunMs:15*60_000,maxToolCalls:80,maxModelCostMicroUsd:1_000_000
   }});
   const payload=await response.json().catch(()=>({}));
   if(!response.ok||payload?.ok!==true)throw new Error(payload?.error||"MISSION_CONTINUATION_AUTHORIZATION_FAILED");
   toast("Uppdraget får fortsätta i begränsade steg");
  }else{
   const response=await continuationRequest("",{method:"DELETE",projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey});
   if(!response.ok)throw new Error("MISSION_CONTINUATION_REVOKE_FAILED");
   toast("Automatisk fortsättning avstängd");
  }
  if(projectId===boundProjectId&&activeMissionId===boundMissionId)await refreshContinuationControl({projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey});
 }catch{toast("Kunde inte ändra fortsättningen just nu.");}
 finally{button.disabled=false;}
});
$("#memoryForm").addEventListener("submit",async event=>{
 event.preventDefault();
 const input=$("#memoryText"),text=input.value.trim();if(!text)return;
 persistLanding();
 const save=$("#memoryForm .memory-save");save.disabled=true;
 try{await memoryRequest("",{method:"POST",body:{kind:$("#memoryKind").value,text}});input.value="";toast("Sparat i projektminnet");await loadMemory();}
 catch(error){$("#memoryStatus").textContent=MEMORY_ERRORS[error.message]||"Kunde inte spara just nu.";}
 finally{save.disabled=false;}
});
$("#gameLibraryToggle").addEventListener("click",()=>setGameLibraryOpen($("#gameLibrary").hidden));
$("#recentGamesAll")?.addEventListener("click",()=>{setGameLibraryOpen(true);$("#gameLibraryClose").focus();});
$("#gameLibraryClose").addEventListener("click",()=>{setGameLibraryOpen(false);$("#commandInput").focus();});
$("#missionLibrarySearch").addEventListener("keydown",event=>{
 if(event.key==="Escape"&&event.currentTarget.value){
  event.preventDefault();event.stopPropagation();event.currentTarget.value="";renderMissionLibrary({force:true});
 }else if(event.key==="Enter"&&!event.isComposing&&event.currentTarget.value.trim()){
  event.preventDefault();$(projectView?"#railProjectList .rail-project-head":"#missionLibraryList .rail-chat-open")?.click();
 }
});
$("#missionLibrarySearch").addEventListener("input",()=>renderMissionLibrary({force:true}));
function goHome(){
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 if(landingDraft&&!$("#commandInput").value&&!pendingScreenshot){afterMenuChoice();$("#commandInput").focus();return;}
 if(($("#commandInput").value.trim()||pendingScreenshot)&&!confirm("Lämna det oskickade utkastet och öppna ett nytt projekt?"))return;
 location.assign(location.pathname+"?new=1");
}
$("#studioHome").addEventListener("click",goHome);
$("#newProjectButton").addEventListener("click",goHome);
$("#quickChat").addEventListener("click",()=>$("#newMissionButton").click());
$("#newMissionButton").addEventListener("click",()=>{
 if(!landingDraft)startNewMission();
});
$("#connectionsLink").addEventListener("click",persistLanding);
/* ── Importera spel ─────────────────────────────────────────────────────────────
 * A game folder from this computer (a Frankstudio title, say) becomes a new project, so nothing of
 * yours is overwritten. Source text goes to the project's files, images/audio/fonts under
 * public/assets/ to its asset store; node_modules, builds and hidden files stay behind. Nothing is
 * built or run here: the chat gets a ready prompt and NyaNinja's normal build shows the game in Studio. */
const IMPORT_TEXT=/\.(?:ts|tsx|js|mjs|cjs|jsx|json|css|html|svg|md|txt|glsl|frag|vert|wgsl|xml|csv|ya?ml|toml)$/i;
const IMPORT_BINARY={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",webp:"image/webp",avif:"image/avif",mp3:"audio/mpeg",ogg:"audio/ogg",wav:"audio/wav",mp4:"video/mp4",woff2:"font/woff2",glb:"model/gltf-binary"};
const IMPORT_LEFT_BEHIND=/^(?:node_modules|dist|build|qa-out|coverage)$/;
function planImport(fileList){
 const files=[...fileList];const root=(files[0]?.webkitRelativePath||"").split("/")[0]||"";
 const plan={name:root||"Importerat spel",text:[],assets:[],skipped:[]};
 for(const file of files){
  const parts=(file.webkitRelativePath||file.name).split("/");if(root&&parts[0]===root)parts.shift();
  if(!parts.length||parts.some(part=>IMPORT_LEFT_BEHIND.test(part)||part.startsWith(".")))continue;
  const path=parts.join("/"),type=IMPORT_BINARY[path.split(".").pop().toLowerCase()];
  if(IMPORT_TEXT.test(path))file.size>256*1024?plan.skipped.push({path,reason:"textfilen är större än 256 KB"}):plan.text.push({path,file});
  else if(type)!path.startsWith("public/assets/")?plan.skipped.push({path,reason:"ligger utanför public/assets"}):file.size>24*1024*1024?plan.skipped.push({path,reason:"större än 24 MB"}):plan.assets.push({path,file,type});
  else plan.skipped.push({path,reason:"filtypen stöds inte"});
 }
 return plan;
}
async function importGameFolder(fileList,labDraft=null){
 if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen är klar.");return;}
 const plan=planImport(fileList);
 if(labDraft)plan.name="Robotlabbet · Rover";
 if(!plan.text.some(item=>item.path==="package.json"||item.path==="index.html")){toast("Välj själva spelmappen, den med package.json eller index.html.");return;}
 if(plan.text.length>280){toast("Spelet har fler än 280 källfiler. Det får inte plats i ett projekt.");return;}
 const hex=n=>{const b=new Uint8Array(n);crypto.getRandomValues(b);return [...b].map(v=>v.toString(16).padStart(2,"0")).join("");};
 const id=hex(16),key=hex(32);try{localStorage.setItem("nyaninja.project-key.v1:"+id,key);}catch{}
 if(labDraft){
  try{if(localStorage.getItem("nyaninja.project-key.v1:"+id)!==key)throw Error();}
  catch{toast("Tillåt lokal lagring för att skapa ett projekt.");return;}
 }
 const total=plan.text.length+plan.assets.length;let done=0;
 const button=$("#importGameButton");button.disabled=true;
 const send=async(path,init)=>{
  for(let attempt=0;attempt<5;attempt++){
   const response=await fetch("/v1/projects/"+id+"/import/"+path,{...init,method:"PUT",credentials:"same-origin",headers:{...init.headers,"x-nyaninja-project-key":key}});
   if(response.status===429){toast("Pausar en stund så servern hinner med…");await new Promise(resolve=>setTimeout(resolve,20000));continue;}
   const body=await response.json().catch(()=>({}));if(!response.ok||body?.ok!==true)throw new Error(body?.error||"IMPORT_FAILED");return body;
  }
  throw new Error("RATE_LIMITED");
 };
 const step=async(item,run)=>{try{await run();}catch(error){plan.skipped.push({path:item.path,reason:String(error.message||error)});}done++;toast("Importerar "+plan.name+" · "+done+" av "+total);};
 try{
  for(const item of plan.text)await step(item,async()=>send("file",{headers:{"content-type":"application/json"},body:JSON.stringify({path:item.path,text:await item.file.text()})}));
  for(const item of plan.assets)await step(item,()=>send("asset?path="+encodeURIComponent(item.path),{headers:{"content-type":item.type},body:item.file}));
 }finally{button.disabled=false;}
 const sent=total-plan.skipped.filter(item=>plan.text.concat(plan.assets).some(entry=>entry.path===item.path)).length;
 if(labDraft&&plan.skipped.length){toast("Robotprojektet blev ofullständigt. Återgå till labbet och försök igen.");return;}
 if(!sent){toast("Inget kunde importeras. Försök igen.");return;}
 const list=knownProjects();list.unshift({id,title:plan.name.slice(0,60),createdAt:Date.now()});saveProjects(list);
 const left=plan.skipped.slice(0,6).map(item=>item.path+" ("+item.reason+")").join(", ");
 const prompt=labDraft||"Jag har importerat spelet "+plan.name+" ("+plan.text.length+" källfiler, "+plan.assets.length+" mediafiler). Bygg det med projektets eget byggsteg, kör det och visa det i Studio. Ändra inget i spelet än, säg bara vad som fungerar och vad som inte gör det."+(left?" Det här kom inte med: "+left+(plan.skipped.length>6?" med flera":"")+".":"");
 try{sessionStorage.setItem("nyaninja.import-prompt",prompt);}catch{}
 switchProject(id,{newChat:true});
}
$("#importGameButton")?.addEventListener("click",()=>{const input=$("#importGameInput");input.value="";input.click();});
$("#importGameInput")?.addEventListener("change",event=>{if(event.target.files?.length)importGameFolder(event.target.files);});
try{const prompt=sessionStorage.getItem("nyaninja.import-prompt");if(prompt){sessionStorage.removeItem("nyaninja.import-prompt");const input=$("#commandInput");input.value=prompt;fitComposer();toast("Spelet är importerat. Skicka när du vill att NyaNinja bygger det.");if(!window.matchMedia("(hover: none)").matches)input.focus();}}catch{}
try{const autoplay=Number(sessionStorage.getItem("nyaninja.autoplay")),autoplayUrl=sessionStorage.getItem("nyaninja.autoplay-url"),autoplayProject=sessionStorage.getItem("nyaninja.autoplay-project");sessionStorage.removeItem("nyaninja.autoplay");sessionStorage.removeItem("nyaninja.autoplay-url");sessionStorage.removeItem("nyaninja.autoplay-project");if(autoplayProject===projectId&&Number.isSafeInteger(autoplay)&&autoplay>0)setTimeout(()=>{if(projectId===autoplayProject)showProjectPreview(autoplay,autoplayUrl);},300);}catch{}
// The home stage shows the latest saved games as soon as the page opens.
setTimeout(()=>{if(!gameLibraryItems.length)loadGameLibrary();},400);
function isRecoverableStreamFailure(error){
 const reason=String(error?.message||error||""),failureCode=String(error?.code||"");
 return error instanceof TypeError||/STREAM_UNAVAILABLE|STREAM_STALLED|XAI_STREAM_INCOMPLETE|XAI_STREAM_FAILED|XAI_STREAM_SEQUENCE_GAP|Failed to fetch|NetworkError|network|WORKER_REQUEST_FAILED|UPSTREAM_TIMEOUT/i.test(reason)||["AGENT_RUN_FAILED","XAI_UPSTREAM_FAILED","XAI_RATE_LIMITED","MODEL_TIMEOUT"].includes(failureCode);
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
 let userIndex=-1,answer=null;
 for(let i=messages.length-1;i>=0;i--)if(messages[i]?.role==="user"&&messages[i].content===message){userIndex=i;break;}
 if(userIndex<0)return {userIndex,answer:null};
 for(let i=userIndex+1;i<messages.length;i++){
  const item=messages[i];if(item?.role==="user")break;
  if(item?.role==="assistant"&&typeof item.content==="string")answer=item;
 }
 return {userIndex,answer};
}
/**
 * A dropped connection is not a finished turn. The composer stays locked, the answer is fetched
 * from the project journal into this same bubble, and the run is only re-attached once the server
 * no longer holds it, so no tool step ever runs twice and nothing lands under a later message.
 */
async function recoverDroppedTurn({assistant,body,message,clientMessageId,image,history,webSearch,signal,ownerContinuation=null}){
 const RECOVERY_WINDOW_MS=4*60_000,POLL_MS=2000,started=Date.now();
 let polls=0;
 const turn=assistant._turn;
 const live=text=>setTurnLive(turn,text);
 const fail=(state,text,explanation)=>{finishTurn(assistant,{state,text});setPlainBody(body,explanation);};
 live("Kontrollerar uppdragets journal …");
 // Recovery is read-only journal and live GETs. It never starts a new model call.
 void clientMessageId;void image;void history;void webSearch;
 try{
  while(Date.now()-started<RECOVERY_WINDOW_MS){
   await waitUnlessAborted(polls++===0?200:POLL_MS,signal);
   let loaded=null,missing=false;
   try{
    loaded=await loadAllMissionChat(activeMissionId,signal);
    if(loaded.status===404)missing=true;
   }catch(fetchError){if(signal.aborted)throw fetchError;}
   const state=loaded?.payload;
   const neverArrived=missing||(state?.ok===true&&Array.isArray(state.messages)&&findTurnAnswer(state.messages,message).userIndex<0);
   if(neverArrived){
    fail("warning","Meddelandet nådde inte servern","Ingen körning startades. Skicka meddelandet igen om du vill att NyaNinja gör arbetet.");
    return;
   }
   if(state?.ok!==true||!Array.isArray(state.messages)){live("Anslutningen bröts · når inte servern");continue;}
   applyJournalActivity(assistant,state.activity);
   const classified=journalProgress()?.classifyJournalProgress({
    activity:state.activity,pendingRun:state.pendingRun,mission:state.mission,messages:state.messages,liveSignalLost:true,pollingLive:true,serverReachable:true
   });
   if(classified)renderJournalProgress(assistant,state,classified);
   const {answer}=findTurnAnswer(state.messages,message);
   if(answer&&!(ownerContinuation&&["awaiting_approval","awaiting_input"].includes(answer.status))){
    stopJournalFallback();
    finishChatResponse(assistant,body,{status:answer.status||"completed_with_caveat",answer:answer.content,ownerApprovals:answer.ownerApprovals,ownerDecisions:answer.ownerDecisions},{recovered:true});
    return;
   }
   if(state.pendingRun?.status==="blocked"){
    fail("error","Kunde inte återuppta säkert","Det finns mer än en avbruten körning att stämma av. Ingenting startades, så inget kan ha körts två gånger.");return;
   }
   if(classified?.state==="paused"&&state.pendingRun?.live!==true&&state.pendingRun?.liveStatus==="paused"){
    const reason=classified.reason||"LIVE_RUN_PAUSED";
    const failure=Object.assign(new Error(reason),{code:reason});
    showPausedRun(assistant,state.pendingRun,failure);
    return;
   }
   if(state.pendingRun?.status==="resume"&&state.pendingRun.message===message){
    let liveState=null;
    try{
     const liveResponse=await fetch(liveRunPath(activeMissionId)+"?after=0&epoch=",{headers:{accept:"text/event-stream","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store",signal});
     const liveType=liveResponse.headers.get("content-type")||"";
     if(liveResponse.ok&&/^text\/event-stream/i.test(liveType)){liveState={live:true};liveResponse.body?.cancel?.();}
     else{
      let detail={};try{detail=await liveResponse.json()}catch{}
      liveState={live:false,error:detail.error||"LIVE_RUN_NOT_FOUND",status:detail.status||null,message:detail.message||null};
     }
    }catch(liveError){if(signal.aborted)throw liveError;}
    if(liveState?.live===true){
     liveCursor={missionId:activeMissionId,epoch:"",seq:0};
     try{if(await followLiveRun({assistant,body,signal,onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})})){stopJournalFallback();return;}}
     catch(followError){if(signal.aborted||followError?.name==="AbortError")throw followError;}
    }else if(["LIVE_RUN_PAUSED","LIVE_RUN_FAILED","LIVE_RUN_ENDED"].includes(liveState?.error||state.pendingRun.reason)){
     const error=new Error(liveState?.message||state.pendingRun.reason||liveState?.error||"LIVE_RUN_PAUSED");
     error.code=liveState?.error||state.pendingRun.reason||"LIVE_RUN_PAUSED";
     showPausedRun(assistant,state.pendingRun,error);return;
    }
   }
   live([classified?.connectionLabel,classified?.label].filter(Boolean).join(" · ")||classified?.label||"Live via journal · servern arbetar");
  }
  showPausedRun(assistant,{status:"resume",message,runId:null,reason:"LIVE_RUN_NOT_FOUND"},Object.assign(new Error("LIVE_RUN_NOT_FOUND"),{code:"LIVE_RUN_NOT_FOUND"}));
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){fail("warning","Avbrutet","Du slutade vänta på svaret. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");return;}
  fail("error","Svaret gick inte att hämta","Anslutningen bröts och svaret kunde inte hämtas. Sparade projektfiler finns kvar, men inget markeras som klart. ("+String(error?.message||error).slice(0,160)+")");
 }
}
$("#commandForm").addEventListener("submit",async e=>{
 e.preventDefault();const form=e.currentTarget,input=$("#commandInput");let message=input.value.trim();
 const resumedDraft=resumingFreshProjectDraft;const resumedFreshProjectDraft=resumedDraft||landingDraft;resumingFreshProjectDraft=false;
 // The same button stops a running turn.
 if(form.dataset.mode==="stop"){stopActiveRun();return;}
 if(resolvingGame)return;
 if(message.length>4000){toast("Meddelandet är "+message.length+" tecken. Högst 4000 tecken kan skickas. Texten finns kvar.");return;}
 const namedGame=!pendingHandoff&&namedGameContinuation(message);
 if(namedGame&&!await verifyNamedGame(namedGame,message,resumedDraft))return;
 if(!submitNewProjectPrompt(message,resumedFreshProjectDraft))return;
 ensureActiveMissionId();
 showChatSurface();
 if(pendingHandoff){
  const text=message||"Klar";
  const listening=Boolean(activeChatController);
  if(!await releaseHandoff(text,{silent:!listening}))return;
  input.value="";fitComposer();
  if(listening)return;
  endHandoffWaiting("sent");
  message=text;
 }
 if((!message&&!pendingScreenshot)||form.classList.contains("busy"))return;
 setComposerBusy(true);
 let image=pendingScreenshot;
 // Ordinary chat does not spend image tokens. Explicit attachments always win.
 const captureContext={projectId,missionId:activeMissionId,generation:previewGeneration};
 if(!image&&previewSessionActive()&&(continuesCurrentProject(message)||refersToCurrentGame(message))){
  image=await captureOpenPreviewShot();
  if(projectId!==captureContext.projectId||activeMissionId!==captureContext.missionId||previewGeneration!==captureContext.generation){
   setComposerBusy(false);return;
  }
  // An explicit attachment selected during capture takes precedence.
  if(pendingScreenshot)image=pendingScreenshot;
 }
 clearAttachment();input.value="";fitComposer();
 // Suggestions belong to the newest answer only.
 for(const row of document.querySelectorAll(".turn-suggestions"))row.remove();
 // A new message replaces any open approval: the old card is closed and its permit declined, never left clickable.
 supersedeOwnerApprovals("new_message",{deny:true});input.placeholder=defaultCommandPlaceholder;
 nameCurrentProject(message);const firstMessage=!$("#chatLog").classList.contains("active");if(firstMessage)setChatTitle(message||"Skärmbild");
 addChatMessage("user",message||"Analysera den bifogade skärmbilden.",{image});
 if(firstMessage)renderMissionLibrary();
 chatHistory.push({role:"user",content:image?[{type:"input_text",text:clipHistoryContent(message||"Please inspect this screenshot.")},{type:"input_image",image_url:image}]:clipHistoryContent(message||"Please inspect this screenshot.")});while(chatHistory.length>8)chatHistory.shift();
 activeChatController=new AbortController();const controller=activeChatController,signal=controller.signal;setComposerBusy(true);
 lastTurnReadyForContinuation=false;
 const clientMessageId=crypto.randomUUID();
 const assistant=addChatMessage("assistant","",{streaming:true}),body=assistant.querySelector(".message-body");
 const effectiveMessage=message||"Analysera den bifogade skärmbilden och förklara vad du ser.";
 const requestHistory=structuredClone(chatHistory.slice(-3,-1)).map(item=>({...item,content:clipHistoryContent(item.content)})),requestWebSearch=WEB_SEARCH;
 try{
  await streamChat({
   clientMessageId,signal,message:effectiveMessage,
   history:requestHistory,image,webSearch:requestWebSearch,
   authorizeMissionCostUsd:firstMessage?selectedAuthorizeMissionCostUsd():null,
   ...turnStreamHandlers(assistant,body,meta=>finishChatResponse(assistant,body,meta))
  });
 }catch(error){
  if(signal.aborted||error?.name==="AbortError"){
   finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt körningen. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");
   return;
  }
  if(!error?.fromServer&&liveCursor&&isRecoverableStreamFailure(error)){
   try{if(await followLiveRun({assistant,body,signal,onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})}))return;}
   catch(followError){
    if(signal.aborted||followError?.name==="AbortError"){finishTurn(assistant,{state:"warning",text:"Avbrutet"});setPlainBody(body,"Du avbröt körningen. Det som redan sparats finns kvar, men resultatet är inte kontrollerat.");return;}
    error=followError;
   }
  }
  if(error?.code==="MISSION_RUN_ALREADY_ACTIVE"||error?.code==="LIVE_RUN_PAUSED"||error?.code==="LIVE_RUN_FAILED"||error?.code==="LIVE_RUN_ENDED"){
   await restoreChatSession();
   toast(chatHttpFailureCopy(error.code));
  }else if(isRecoverableStreamFailure(error)||error?.code==="LIVE_RUN_NOT_FOUND"){
   await recoverDroppedTurn({assistant,body,message:effectiveMessage,clientMessageId,image,history:requestHistory,webSearch:requestWebSearch,signal});
  }else{
   finishTurn(assistant,{state:"error",text:"Kunde inte slutföras"});body.classList.remove("is-draft");
   setPlainBody(body,String(error?.message||error||"Okänt fel"));
  }
 }
 finally{if(!ownerStillHoldsBrowser(signal))endHandoffWaiting("ended");if(activeChatController===controller)activeChatController=null;setComposerBusy(false);if(!window.matchMedia("(hover: none)").matches)input.focus();}
 if(!signal.aborted)await maybeContinueAuthorizedMission();
});
$("#jumpToLatest").addEventListener("click",()=>{$("#chatLog")._pinned=true;followChat(true);});
// A starter fills in the message; nothing is sent (or paid for) until you press Skicka.
document.querySelectorAll(".starter").forEach(button=>button.addEventListener("click",()=>{
 const input=$("#commandInput");input.value=button.dataset.prompt||"";fitComposer();input.focus();input.setSelectionRange(input.value.length,input.value.length);
}));
/* ── Studio panel ──────────────────────────────────────────────────────────────
 * The chat is the main surface. Studio (the running game, the live build, Förlopp) is a panel beside it
 * on wide screens and a full screen on phones. It opens by itself when there is something to show —
 * a game you start, a build that begins, a plan — and stays closed for the rest of the chat once you
 * close it, until you open it again. */
const mobileChatQuery=window.matchMedia("(max-width: 700px)");
mobileChatQuery.addEventListener("change",()=>{
 if(!previewSessionActive())return;
 const studio=$("#studio");
 if(playChatViewportIsPhone()){
  if(!studio.classList.contains("play-chat-open"))setPlayChatOpen(false);
  else syncPlayChatChrome();
 }else if(studio.classList.contains("preview-expanded"))setPlayChatOpen(true);
 else{studio.classList.remove("play-chat-open","play-chat-hidden");syncPlayChatChrome();}
});
let studioDismissed=false;
function studioHasContent(){
 return $("#projectPreview").classList.contains("active")||$("#gameRoom").classList.contains("building")||!$("#progressPanel").hidden||!$("#workspacePanel")?.hidden;
}
function setStudioOpen(open,{auto=false}={}){
 if(auto&&open&&(studioDismissed||mobileChatQuery.matches))return;
 if(!open)liveKeyboard.clear();
 const toggle=$("#studioToggle");
 const studio=$("#studio");
 studio.classList.toggle("studio-open",open);
 studio.scrollLeft=0;
 studio.scrollTop=0;
 toggle.setAttribute("aria-expanded",open?"true":"false");
 const label=open?"Dölj arbetsyta":"Visa arbetsyta";
 toggle.setAttribute("aria-label",label);
 toggle.querySelector(".studio-toggle-label").textContent=label;
 $("#studioEmpty").hidden=studioHasContent();
 if(open)delete toggle.dataset.attention;
 else if(!auto)studioDismissed=true;
}
/** Something new is on the stage: open it on wide screens, mark the button on phones. */
function studioHasNews(){
 $("#studioEmpty").hidden=studioHasContent();
 if(mobileChatQuery.matches){if(!studioOpen())$("#studioToggle").dataset.attention="true";return;}
 setStudioOpen(true,{auto:true});
}
function studioHasQuietNews(){$("#studioEmpty").hidden=studioHasContent();if(!studioOpen())$("#studioToggle").dataset.attention="true";}
function studioOpen(){return $("#studio").classList.contains("studio-open");}
/** On a phone, going back to the conversation closes the full-screen Studio.
 * An open game preview stays loaded: the chat opens as a panel over it. */
function showChatSurface(){
 if(previewSessionActive()){setPlayChatOpen(true);return;}
 if(mobileChatQuery.matches&&studioOpen())setStudioOpen(false,{auto:true});
}
function toggleWorkspace(){
 if(!$("#studioRail").hidden)setStudioMenu(false,{focus:false});
 if(studioOpen()){setStudioOpen(false);$("#studioToggle").focus();return;}
 studioDismissed=false;
 setStudioOpen(true);
 workspacePanel.openOverview();
 if(mobileChatQuery.matches){$("#studioClose").focus({preventScroll:true});$("#studio").scrollLeft=0;}
}
$("#studioToggle").addEventListener("click",toggleWorkspace);
$("#studioClose").addEventListener("click",()=>{setStudioOpen(false);$("#studioToggle").focus();});
import("./mobile-viewport.js").then(({installMobileViewport})=>installMobileViewport()).catch(()=>{});
const railDockQuery=matchMedia("(min-width: 1100px)");
function syncRailPresentation(){
 const open=!$("#studioRail").hidden;
 const docked=open&&railDockQuery.matches;
 $("#studio").classList.toggle("rail-docked",docked);
 $("#studioMenuBackdrop").hidden=!open||docked;
}
railDockQuery.addEventListener("change",syncRailPresentation);
function setStudioMenu(open,{remember=true,focus=true}={}){
 const menu=$("#studioRail"),toggle=$("#studioMenuToggle");
 menu.hidden=!open;
 syncRailPresentation();
 toggle.setAttribute("aria-expanded",open?"true":"false");
 toggle.setAttribute("aria-label",open?"Dölj chattar och projekt":"Visa chattar och projekt");
 if(remember&&railDockQuery.matches){try{localStorage.setItem(RAIL_PREF_KEY,open?"open":"closed");}catch{}
  const putSettings=(revision,retried=false)=>fetch("/v1/workspace/settings",{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json",accept:"application/json"},body:JSON.stringify({railOpen:open,...(Number.isSafeInteger(revision)?{expectedRevision:revision}:{})})}).then(async response=>{
   if(response.status!==409||retried)return;
   const latest=window.nyaNinjaWorkspaceSnapshot?.()?.revision;
   if(Number.isSafeInteger(latest)&&latest!==revision)return putSettings(latest,true);
  }).catch(()=>{});
  putSettings(window.nyaNinjaWorkspaceSnapshot?.()?.revision);
 }
 if(open){fillHistory();if(!missionLibraryMissions.length&&!missionLibraryLoading)loadMissionLibrary();}
 if(!focus)return;
 if(open){
  $("#newMissionButton").disabled=landingDraft;
  menu.querySelector("button:not([disabled]),a:not([hidden])")?.focus();
 }
 else toggle.focus();
}
function railPreferredOpen(){try{return localStorage.getItem(RAIL_PREF_KEY)==="open";}catch{return false;}}
setStudioMenu(railDockQuery.matches&&railPreferredOpen(),{remember:false,focus:false});
$("#studioMenuToggle").addEventListener("click",()=>setStudioMenu($("#studioRail").hidden));
$("#studioMenuBackdrop").addEventListener("click",()=>setStudioMenu(false));
$("#studioRail").addEventListener("click",e=>{
 // A tool that opened a dialog has already placed focus inside it.
 if(e.target.closest("button[aria-controls][aria-expanded=true]")&&document.querySelector('[aria-modal="true"]:not([hidden])')){
  setStudioMenu(false,{focus:false});return;
 }
 const action=e.target.closest("#gameLibraryToggle,#newMissionButton,#newProjectButton");
 if(!action)return;
 if(!railDockQuery.matches||action.id==="gameLibraryToggle")setStudioMenu(false,{focus:false});
 if(action.id==="gameLibraryToggle")$("#gameLibraryClose").focus();
 else{showChatSurface();$("#commandInput").focus();}
});
// Panel scripts own opening and closing. Only the frontmost surface should
// receive Tab or react to an Escape/shortcut intended for that surface.
function cyclePanelFocus(panel,event){
 const controls=[...panel.querySelectorAll("button, a[href], input, textarea, select, summary, [tabindex]")]
  .filter(node=>node.tabIndex>=0&&!node.disabled&&node.getClientRects().length);
 const first=controls[0],last=controls.at(-1);
 if(!first)return;
 if(!controls.includes(document.activeElement)||document.activeElement===(event.shiftKey?first:last)){
  event.preventDefault();(event.shiftKey?last:first).focus();
 }
}
document.addEventListener("keydown",e=>{
 if(e.defaultPrevented||e.isComposing)return;
 const dialog=document.querySelector('[aria-modal="true"]:not([hidden])');
 if(e.key==="Tab"){
  const panel=dialog||(!$("#studioRail").hidden&&!railDockQuery.matches?$("#studioRail"):null);
  if(panel)cyclePanelFocus(panel,e);
  return;
 }
 if(dialog||document.querySelector(".ledger-lightbox"))return;
 if(e.key==="Escape"&&$("#creditsPanel")?.hidden===false)return;
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"&&!$("#studioRail").hidden)setStudioMenu(false,{focus:false});
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();showChatSurface();$("#commandInput").focus();return;}
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="b"){e.preventDefault();toggleWorkspace();return;}
 if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="p"){
  e.preventDefault();
  if(!$("#studioRail").hidden)setStudioMenu(false,{focus:false});
  studioDismissed=false;setStudioOpen(true);workspacePanel.focusSearch();return;
 }
 // "/" searches the chats, as in most desktop tools, unless you are typing somewhere.
 if(e.key==="/"&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.target.closest?.("input,textarea,select,[contenteditable]")){
  e.preventDefault();if($("#studioRail").hidden)setStudioMenu(true,{focus:false});$("#missionLibrarySearch").focus();return;}
 if(e.key!=="Escape")return;
 if(!$("#studioRail").hidden){setStudioMenu(false);return;}
 if(previewSessionActive()&&$("#studio").classList.contains("play-chat-open")&&(playChatViewportIsPhone()||$("#studio").classList.contains("preview-expanded"))){setPlayChatOpen(false);$("#playChatToggle")?.focus();return;}
 if($("#projectPreview").classList.contains("active")){closeProjectPreview();$("#studioToggle").focus();return;}
 if(!$("#gameLibrary").hidden){setGameLibraryOpen(false);$("#studioMenuToggle").focus();return;}
 if(!$("#memoryPanel").hidden){setMemoryOpen(false);$("#commandInput").focus();return;}
 if(studioOpen()){setStudioOpen(false);$("#studioToggle").focus();return;}
});

function openRequestedStartupProject(){
 // The first paint can run before the workspace session stores this project's key.
 // An explicit ?projectId= link must open that project once the key is available.
 // Background sync still must not replace a local selection.
 if(!requestedStartupProjectId||requestedStartupProjectId===projectId||!projectKeyFor(requestedStartupProjectId))return false;
 return switchProject(requestedStartupProjectId,{missionId:requestedStartupMissionId});
}
// Start the explicit deep link read early. Only restore after workspace setup,
// with the same project, selected mission and generation.
let openingJournal=null;
if(activeMissionId&&requestedStartupProjectId===projectId&&activeMissionId===requestedStartupMissionId){
 $("#chatLoading").hidden=false;
 openingJournal=loadAllMissionChat(activeMissionId).catch(()=>null);
}
void Promise.resolve(window.nyaNinjaWorkspaceReady).catch(()=>null).then(()=>openRequestedStartupProject()?null:restoreChatSession()).then(async()=>{renderProjectTitle();await resumeFreshProjectDraft();await loadMissionLibrary();workspacePanel.refresh();window.nyaNinjaRememberWorkspaceActive?.();});
let sharedFollowBusy=false,sharedChatFingerprint="",sharedBudgetFingerprint="";
function studioIdleForSharedFollow(){
 if(pendingHandoff||$("#commandForm")?.classList.contains("busy"))return false;
 const input=$("#commandInput");
 if(input&&String(input.value||"").trim())return false;
 return true;
}
function sharedChatMark(payload){
 const messages=Array.isArray(payload?.messages)?payload.messages:[];
 const last=messages.at(-1)||{};
 return JSON.stringify([projectId,activeMissionId,messages.length,last.id,last.content,last.status,last.reason,last.deliveryStatus,last.outcomeVerification,last.receiptCount,payload?.pendingRun?.status,payload?.pendingRun?.runId,payload?.mission?.updatedAt,payload?.mission?.state]);
}
async function followSharedWorkspace(){
 if(sharedFollowBusy||!activeMissionId||!studioIdleForSharedFollow())return;
 const snap=window.nyaNinjaWorkspaceSnapshot?.();
 if(!snap?.paired&&!snap?.account)return;
 const nextProject=snap.active?.projectId;
 const nextMission=typeof snap.active?.missionId==="string"?snap.active.missionId:null;
 if(!/^[a-f0-9]{32}$/.test(nextProject||""))return;
 sharedFollowBusy=true;
 try{
  // Sync data, not navigation: another device cannot change this local selection.
  if(nextProject!==projectId||nextMission!==activeMissionId)return;
  const path="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/chat";
  const response=await fetch(path,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
  if(!response.ok)return;
  const payload=await response.json();
  if(payload?.ok!==true||!Array.isArray(payload.messages))return;
  if(projectId!==nextProject||activeMissionId!==nextMission)return;
  if((payload.mission?.missionId&&payload.mission.missionId!==nextMission)||
     (payload.mission?.projectId&&payload.mission.projectId!==nextProject))return;
  if(!studioIdleForSharedFollow())return;
  const mark=sharedChatMark(payload);
  const budgetMark=JSON.stringify([nextProject,nextMission,payload.budget]);
  if(mark===sharedChatFingerprint){
   if(payload.budget&&budgetMark!==sharedBudgetFingerprint){
    applyMissionBudget(payload.budget);
    sharedBudgetFingerprint=budgetMark;
   }
   return;
  }
  if(await restoreChatSession({sharedRefresh:true})&&projectId===nextProject&&activeMissionId===nextMission){
   sharedChatFingerprint=mark;
   sharedBudgetFingerprint=budgetMark;
  }
 }catch{}
 finally{sharedFollowBusy=false;}
}
window.addEventListener("nyaninja:workspace",event=>{
 if(event?.detail?.revoked){historyRevoked=true;cancelChatSelection();otherProjectChats.clear();missionLibraryMissions=[];$("#missionLibraryList").replaceChildren();$("#railProjectList").replaceChildren();return;}
 if(!event?.detail?.unchanged){renderProjectTitle();loadMissionLibrary();loadGameLibrary();}
 followSharedWorkspace();
});
{const connectionsLink=$("#connectionsLink");if(connectionsLink&&/^[a-f0-9]{32}$/.test(projectId||"")){const next=new URL("./connections.html",location.href);next.searchParams.set("projectId",projectId);if(activeMissionId)next.searchParams.set("mission",activeMissionId);connectionsLink.href=next.pathname+next.search;}}
const connectionDraft=new URLSearchParams(location.search).get("draft");
if(connectionDraft&&connectionDraft.length<=1200){const field=$("#commandInput");if(field&&!field.value){field.value=connectionDraft;field.dispatchEvent(new Event("input",{bubbles:true}));}}

// Transfer data only. Project sources come from this deployment, never from a URL or pasted script.
if(location.hash==="#robot-import"){
 window.addEventListener("load",async()=>{
  history.replaceState(null,"",location.pathname+location.search);
  try{
   const key="nyaninja.robot.transfer.v1";
   const raw=sessionStorage.getItem(key);
   sessionStorage.removeItem(key);
   if(!raw||raw.length>4096)return;
   if(!confirm("Skapa ett nytt Studio-projekt med robotbanan, grafiken och programmet? Du väljer själv när du vill skicka uppdraget."))return;
   const {packageLab}=await import("./robot/lab/transfer.js");
   const {files,draft}=await packageLab(JSON.parse(raw));
   await importGameFolder(files.map(({name,text})=>new File([text],name,{type:"text/plain"})),draft);
  }catch{toast("Kunde inte hämta robotprojektet. Gå tillbaka till labbet och försök igen.");}
 },{once:true});
}
