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
function showProjectPreview(revision){
 if(!Number.isSafeInteger(revision)||revision<1)return;
 if(previewRevision===revision&&$("#projectPreview").classList.contains("active"))return;
 previewRevision=revision;$("#projectPreview").classList.add("active");setPreviewState("STARTAR FÖRHANDSVISNING · REVISION "+revision);
 const frame=$("#projectPreviewFrame");frame.src="/v1/projects/"+encodeURIComponent(projectId)+"/preview?revision="+revision;
}
window.addEventListener("message",event=>{
 const frame=$("#projectPreviewFrame");
 if(event.source!==frame.contentWindow||!event.data||typeof event.data.type!=="string")return;
 if(event.data.type==="nyaninja.preview.ready"){
  setPreviewState(event.data.hasCanvas?"HÄMTAR LIVEBILD":"FÖRHANDSVISNING ÖPPEN · INGEN SPELPLAN",event.data.hasCanvas?"working":"warning");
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
  setPreviewState("KUNDE INTE HÄMTA SKÄRMBILD","error");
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
let activeChatController=null,runProgressStartedAt=null,runProgressTimer=null;
function normalizeChatSpacing(value){
 return String(value??"").replace(/([.!?])(?=[A-ZÅÄÖ])/g,"$1 ").replace(/([,;:])(?=[A-ZÅÄÖ])/g,"$1 ");
}
function appendChatDelta(body,value){
 let next=String(value??"");
 const prior=body.textContent||"";
 if(prior&&/[.!?]$/.test(prior)&&/^[A-ZÅÄÖ]/.test(next))next=" "+next;
 body.textContent+=next;
}
function renderRunElapsed(){
 if(!runProgressStartedAt)return;
 const elapsed=Math.max(0,Math.floor((Date.now()-runProgressStartedAt)/1000));
 const minutes=Math.floor(elapsed/60),seconds=String(elapsed%60).padStart(2,"0");
 $("#runElapsed").textContent=minutes+":"+seconds;
}
function setRunProgressStep(step,state){
 const order=["understand","build","verify","repair","finish"];
 const target=order.indexOf(step);
 for(const item of $("#runProgress").querySelectorAll("[data-run-step]")){
  const index=order.indexOf(item.dataset.runStep);
  item.dataset.state=index<target?"done":index===target?state:"";
  item.removeAttribute("aria-current");
  if(index===target)item.setAttribute("aria-current","step");
  item.setAttribute("aria-label",item.textContent.trim()+(index<target?", klart":index===target?", pågår":", väntar"));
 }
}
function startRunProgress(){
 const panel=$("#runProgress");panel.hidden=false;runProgressStartedAt=Date.now();
 panel.querySelector("#runProgressTitle").textContent="NyaNinja arbetar med uppdraget";$("#runEstimate").textContent="Återstående · beräknas";
 setRunProgressStep("understand","active");renderRunElapsed();
 clearInterval(runProgressTimer);runProgressTimer=setInterval(renderRunElapsed,1000);
}
function updateRunProgress(state,label){
 if(!runProgressStartedAt||!state)return;
 const phase=String(state.phase||"").toLowerCase();
 let step="understand";
 if(/build|workspace_write|workspace_saved|terminal|tool/.test(phase))step="build";
 if(/browser|gameplay|asset_audit|verif/.test(phase))step="verify";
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
 const outcome=meta?.projectOutcome?.status;
 const state=outcome==="failed"||meta?.status==="failed"?"failed"
  :outcome==="incomplete"||outcome==="not_run"||meta?.status==="cancelled"||meta?.status==="completed_with_caveat"?"warning":"done";
 const last=state==="failed"||state==="warning"?"verify":"finish";
 setRunProgressStep(last,state);
 $("#runEstimate").textContent=state==="done"?"Avslutat":state==="failed"?"Avslutat · fel":"Avslutat · ej verifierat";
 $("#runProgressTitle").textContent=outcome==="failed"?"Spelet misslyckades"
  :outcome==="passed"?"Spelet är byggt och speltestat"
  :outcome==="incomplete"||outcome==="not_run"?"Arbetet avslutades · verifiering saknas"
  :meta?.status==="cancelled"?"Körningen avbröts":"Uppdraget är klart";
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
 summary.textContent=restored||state==="restored"?"SPARAT ARBETSFLÖDE · VISA DETALJER":state==="success"?"KLART · VISA ARBETSFLÖDET":state==="warning"?"KLART MED FÖRBEHÅLL · VISA DETALJER":state==="error"?"STOPPAT · VISA ORSAK":"ARBETAR · "+(latest||"NyaNinja arbetar med uppdraget");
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
async function streamChat({message,history,image,webSearch,clientMessageId,signal,onDelta,onStatus,onActivity,onPlan,onApprovalRequired,onReset,onDone,onHandoff,onScreenshot,onTerminalOutput}){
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
  else if(event==="error"){const failure=new Error(payload.message||payload.error||"XAI_STREAM_FAILED");failure.code=payload.error||"XAI_STREAM_FAILED";throw failure;}
 };
 while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});const frames=buffer.split(/\r?\n\r?\n/);buffer=frames.pop()||"";for(const frame of frames)handle(frame);}
 buffer+=decoder.decode();if(buffer.trim())handle(buffer);
 if(!finished)throw new Error("XAI_STREAM_INCOMPLETE");
}

function renderOwnerApproval(assistant,payload){
 if(!assistant||!payload||typeof payload.permitId!=="string"||typeof payload.actionDigest!=="string")return;
 assistant._ownerApprovalIds??=new Set();if(assistant._ownerApprovalIds.has(payload.permitId))return;assistant._ownerApprovalIds.add(payload.permitId);
 const card=document.createElement("section");card.className="approval-card";card.setAttribute("aria-label","Ägargodkännande");
 const heading=document.createElement("strong");heading.textContent="ÄGARGODKÄNNANDE KRÄVS";
 const summary=document.createElement("p");summary.textContent=typeof payload.summary==="string"&&payload.summary?payload.summary:"Åtgärd: "+String(payload.toolName||"skyddat verktyg")+" · uppgift "+String(payload.taskId||"").slice(0,100);
 const digest=document.createElement("code");digest.textContent="SHA-256 · "+payload.actionDigest.slice(0,16)+"…";
 const detail=document.createElement("pre");detail.className="approval-detail";detail.textContent="Hämtar exakt åtgärdsunderlag…";
 const button=document.createElement("button");button.type="button";button.className="button-primary";button.textContent="Godkänn och fortsätt";button.disabled=true;
 const status=document.createElement("p");status.className="approval-status";status.setAttribute("role","status");status.textContent="Kontrollerar permit och åtgärdsfingeravtryck…";
 card.append(heading,summary,digest,detail,status,button);assistant.append(card);
 assistant._pendingApprovalButtons??=[];assistant._pendingApprovalButtons.push(button);
 const permitUrl="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/permits/"+encodeURIComponent(payload.permitId);
 const redact=value=>{
  if(Array.isArray(value))return value.map(redact);
  if(value&&typeof value==="object"){const out={};for(const [key,item] of Object.entries(value)){out[key]=/(secret|token|password|credential|authorization|api.?key)/i.test(key)?"[REDACTED]":redact(item);}return out;}
  if(typeof value==="string"&&value.length>240)return value.slice(0,240)+"…";
  return value;
 };
 let approved=false;
 let approvedContinuePrompt='Fortsätt samma uppdrag nu när den exakta åtgärden har godkänts.';
 void (async()=>{
  try{
   const response=await fetch(permitUrl,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
   const data=await response.json();if(!response.ok||data?.ok!==true||data.permit?.actionDigest!==payload.actionDigest)throw new Error("Permit eller åtgärdsfingeravtryck kunde inte verifieras.");
   detail.textContent=JSON.stringify(redact(data.permit.action),null,2);
   const repairAction=data.permit.action?.kind==="repair.candidate.apply";
   if(data.permit.status==="approved"||(data.permit.status==="consumed"&&data.application?.status==="applied")){
    approved=true;
    button.textContent=repairAction&&data.permit.status==="consumed"?"Fortsätt med bygge och verifiering":"Godkänt · fortsätt uppdraget";
    if(repairAction&&data.permit.status==="consumed"&&data.application?.status==="applied"){
     approvedContinuePrompt="Bygg om den applicerade reparationskandidaten. Kör Browser Run och, om projektet är ett spel, gameplay-verifiering mot exakt det nya artifact-digestet. Rapportera endast verifierade resultat och markera saknad evidens som not_run.";
    }
    status.textContent=repairAction&&data.permit.status==="consumed"
     ?"Reparationskandidaten är applicerad. Nytt bygge och Browser Run återstår."
     :"Godkännandet finns beständigt sparat. Fortsätt uppdraget när du vill.";
    button.disabled=false;
   }
   else if(data.permit.status==="consumed"){
    status.textContent="Godkännandet är förbrukat men appliceringskvittot saknas. Försök återuppta samma exakta applicering.";
    button.textContent="Återuppta godkänd applicering";button.disabled=false;
   }
   else if(data.permit.status==="pending"){status.textContent="Granska åtgärden ovan. Godkännandet gäller endast detta exakta innehåll och går inte att återanvända.";button.disabled=false;}
   else{status.textContent="Detta godkännande kan inte längre användas · "+String(data.permit.status);button.disabled=true;}
  }catch(error){status.textContent=String(error.message||"Godkännandet kunde inte läsas.");button.disabled=true;}
 })();
 button.addEventListener("click",async()=>{
  if(button.disabled)return;
  if(approved){
   if($("#commandForm").classList.contains("busy")){toast("Vänta tills den aktiva körningen har avslutats.");return;}
   $("#commandInput").value=approvedContinuePrompt;
   $("#commandForm").requestSubmit();return;
  }
  button.disabled=true;status.textContent="Registrerar ägarens godkännande…";
  try{
   const response=await fetch(permitUrl+"/approve",{method:"POST",headers:{"content-type":"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",body:JSON.stringify({actionDigest:payload.actionDigest})});
   const data=await response.json();if(!response.ok||data?.ok!==true||!["approved","consumed"].includes(data.permit?.status))throw new Error(data?.error||"OWNER_APPROVAL_FAILED");
   approved=true;
   if(data.application?.status==="applied"){
    approvedContinuePrompt="Bygg om den applicerade reparationskandidaten. Kör Browser Run och, om projektet är ett spel, gameplay-verifiering mot exakt det nya artifact-digestet. Rapportera endast verifierade resultat och markera saknad evidens som not_run.";
    status.textContent="Reparationskandidaten applicerades atomiskt. Nytt bygge och Browser Run återstår innan reparationen kan verifieras.";
    button.textContent="Fortsätt med bygge och verifiering";
   }else{
    status.textContent="Godkännandet är beständigt sparat. Fortsätt uppdraget när du vill.";
    button.textContent="Godkänt · fortsätt uppdraget";
   }
   button.disabled=false;
  }catch(error){status.textContent=String(error.message||"Godkännandet misslyckades.");button.disabled=false;}
 });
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
 const answer=String(body.textContent||"");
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
 if(typeof meta.answer==="string")body.textContent=normalizeChatSpacing(meta.answer);
 const outcome=meta.projectOutcome||null;
 const outcomeFailed=outcome?.status==="failed";
 const outcomeIncomplete=["incomplete","not_run"].includes(outcome?.status);
 const terminalTone=outcomeFailed||meta.status==="failed"||meta.status==="blocked"||meta.status==="cancelled"?"error"
  :outcomeIncomplete||meta.status==="completed_with_caveat"||meta.status==="awaiting_approval"?"warning"
  :meta.status==="completed"?"success":"error";
 const operatorLabel=outcomeFailed?"SPELET MISSLYCKADES":outcomeIncomplete?"INTE VERIFIERAT"
  :meta.status==="cancelled"?"AVBRUTET":meta.status==="awaiting_approval"?"VÄNTAR PÅ GODKÄNNANDE"
  :meta.status==="completed_with_caveat"?"KLART MED FÖRBEHÅLL":meta.status==="completed"?"KLAR":"MISSLYCKADES";
 setOperatorState(operatorLabel,terminalTone);
 assistant._status.dataset.tone=terminalTone;
 assistant._status.textContent=outcomeFailed?"SPELET MISSLYCKADES · BYGGET ELLER LEVERANSEN FELLERADE"
  :outcomeIncomplete?"SPELET ÄR INTE VERIFIERAT · FÖRHANDSVISNING ÄR INTE SPELBEVIS"
  :recovered&&meta.status==="completed"?"ÅTERSTÄLLT · KLART"
  :meta.status==="completed"?"KLART":meta.status==="completed_with_caveat"?"KLART MED FÖRBEHÅLL"
  :meta.status==="awaiting_approval"?"VÄNTAR PÅ GODKÄNNANDE":meta.status==="cancelled"?"AVBRUTET"
  :meta.status==="blocked"?"STOPPAT · POLICY":"MISSLYCKADES";
 completeRunProgress(meta);
 for(const button of assistant._pendingApprovalButtons||[])button.disabled=meta.status!=="awaiting_approval";
 assistant.querySelector(".speaker").textContent="NYANINJA";
 if(Array.isArray(meta.sources)&&meta.sources.length){
  const links=document.createElement("div");links.className="chat-sources";
  for(const source of meta.sources){let url;try{url=new URL(source.url);}catch{continue;}if(!["http:","https:"].includes(url.protocol))continue;const a=document.createElement("a");a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=source.title||url.hostname;links.append(a);}
  assistant.append(links);
 }
 renderSourcesRead(assistant,body,meta);
 renderSourceCheck(assistant,meta.sourceCheck);
 if(outcome?.status==="passed"&&Number.isSafeInteger(meta.workspaceRevision))showProjectPreview(meta.workspaceRevision);
 else if(!outcome&&meta.hasPreview&&Number.isSafeInteger(meta.workspaceRevision))showProjectPreview(meta.workspaceRevision);
 if(meta.persistence){const persistence=document.createElement("span");persistence.className="chat-receipt";persistence.textContent=meta.persistence==="durable"?"PROJEKTFILER + JOURNAL · BESTÄNDIG LAGRING":"SESSIONMINNE · INTE BESTÄNDIGT";assistant.append(persistence);}
 if(assistant._activityFeed){
  assistant._activityFeed.dataset.state=terminalTone;
  updateAgentActivitySummary(assistant);
 }
 if(meta.activityPersistenceStatus==="partial"||meta.activityPersistenceStatus==="truncated"){
  const activityWarning=document.createElement("span");activityWarning.className="chat-receipt";
  activityWarning.textContent=meta.activityPersistenceStatus==="partial"?"UPPDRAGSJOURNAL · DELVIS SPARAD":"UPPDRAGSJOURNAL · TIDSLINJE FÖRKORTAD";
  assistant.append(activityWarning);
 }
 if(Array.isArray(meta.receipts)&&meta.receipts.length){const receipt=document.createElement("span");receipt.className="chat-receipt";receipt.textContent=meta.receipts.length+" åtgärdskvitton sparade i uppdragsjournalen";assistant.append(receipt);}
 if(typeof body.textContent==="string"&&body.textContent.trim()){chatHistory.push({role:"assistant",content:body.textContent});while(chatHistory.length>8)chatHistory.shift();}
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
   if(message.role==="assistant"){lastAssistant=item;for(const approval of message.ownerApprovals||[])renderOwnerApproval(item,approval);}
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
$("#commandForm").addEventListener("submit",async e=>{
 e.preventDefault();if(window.matchMedia("(max-width: 700px)").matches)setMobileChatExpanded(true);const form=e.currentTarget,input=$("#commandInput"),send=form.querySelector(".send"),cancelButton=$("#cancelRun"),message=input.value.trim();
 if(pendingHandoff){if(await releaseHandoff(message||"Klar"))input.value="";return;}
 if((!message&&!pendingScreenshot)||form.classList.contains("busy"))return;
 const image=pendingScreenshot;clearAttachment();input.value="";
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
   body.textContent="Körningen avbröts. Redan sparade projektändringar finns kvar, men bygget och spelet är inte verifierade.";
   setOperatorState("AVBRUTET","warning");completeRunProgress({status:"cancelled",projectOutcome:{status:"incomplete"}});
   return;
  }
  const reason=String(error?.message||error||"UNKNOWN_STREAM_ERROR"),failureCode=String(error?.code||"");
  const recoverable=error instanceof TypeError||/STREAM_UNAVAILABLE|XAI_STREAM_INCOMPLETE|XAI_STREAM_FAILED|XAI_STREAM_SEQUENCE_GAP|Failed to fetch|NetworkError|WORKER_REQUEST_FAILED|UPSTREAM_TIMEOUT/i.test(reason)||["AGENT_RUN_FAILED","XAI_UPSTREAM_FAILED","XAI_RATE_LIMITED","MODEL_TIMEOUT"].includes(failureCode);
  if(recoverable){
   body.textContent="";assistant._status.textContent="ÅTERSTÄLLER · STÄMMER AV PROJEKTJOURNALEN";assistant._status.dataset.tone="warning";
   try{
    await new Promise(resolve=>setTimeout(resolve,250));
    const historyPath="/v1/projects/"+encodeURIComponent(projectId)+"/missions/"+encodeURIComponent(activeMissionId)+"/chat";
    let durableState=null,historyMissing=false;
    try{
     const historyResponse=await fetch(historyPath,{headers:{accept:"application/json","x-nyaninja-project-key":projectAccessKey},credentials:"same-origin",cache:"no-store"});
     if(historyResponse.status===404)historyMissing=true;
     else if(historyResponse.ok)durableState=await historyResponse.json();
    }catch{}
    if(!historyMissing&&!durableState){
     assistant._status.dataset.tone="error";assistant._status.textContent="ÅTERHÄMTNING STOPPAD · JOURNALEN KAN INTE LÄSAS";
     body.textContent="Ninja kunde inte kontrollera projektjournalen. Ingen automatisk kodkörning startades, eftersom det inte går att utesluta att den första körningen redan hann utföra åtgärder.";
     return;
    }
    if(durableState?.ok===true&&Array.isArray(durableState.messages)){
     const messages=durableState.messages;
     let latestUserIndex=-1;
     for(let i=messages.length-1;i>=0;i--)if(messages[i]?.role==="user"){latestUserIndex=i;break;}
     const savedAnswer=latestUserIndex>=0
      ? messages.slice(latestUserIndex+1).find(item=>item?.role==="assistant"&&typeof item.content==="string")
      : null;
     if(savedAnswer){
      body.textContent=savedAnswer.content;
      assistant._status.dataset.tone=savedAnswer.status==="completed"?"success":"warning";
      assistant._status.textContent="SVAR ÅTERSTÄLLT FRÅN PROJEKTJOURNALEN";
      chatHistory.push({role:"assistant",content:savedAnswer.content});while(chatHistory.length>8)chatHistory.shift();
      return;
     }
     if(durableState.pendingRun?.status==="blocked"){
      assistant._status.dataset.tone="error";assistant._status.textContent="ÅTERHÄMTNING BLOCKERAD · MANUELL AVSTÄMNING KRÄVS";
      body.textContent="Ninja hittade mer än en möjlig avbruten körning eller en annan aktiv tur. Ingen ny kodåtgärd startades för att undvika dubbelkörning.";
      return;
     }
     if(durableState.pendingRun?.status==="resume"&&durableState.pendingRun.message!==message){
      assistant._status.dataset.tone="error";assistant._status.textContent="ÅTERHÄMTNING BLOCKERAD · TUR-ID STÄMMER INTE";
      body.textContent="Den sparade körningen hör till ett annat meddelande. Ingen ny åtgärd startades.";
      return;
     }
     const latestUser=messages[latestUserIndex];
     if(latestUser&&latestUser.content===message&&!durableState.pendingRun){
      assistant._status.dataset.tone="warning";assistant._status.textContent="ÅTERHÄMTNING VÄNTAR · KÖRNING EJ JOURNALFÖRD";
      body.textContent="Meddelandet finns sparat, men journalen bekräftar ännu ingen körningsidentitet eller färdigt svar. Ninja startade ingen andra körning automatiskt. Uppdatera chatten och kontrollera den sparade statusen innan du försöker igen.";
      return;
     }
    }
    await streamChat({
     clientMessageId,
     message,
     history:chatHistory.slice(-4),image,webSearch:$("#webSearchToggle").checked,
     onDelta:text=>{appendChatDelta(body,text);$("#chatLog").scrollTop=$("#chatLog").scrollHeight;},
     onStatus:(label,state={})=>{assistant._status.textContent=label.toUpperCase();assistant._status.dataset.tone=state.tone||"working";setOperatorState(label,state.tone||"working");updateRunProgress(state,label);},
     onActivity:payload=>renderAgentActivity(assistant,payload),onPlan:payload=>renderMissionPlan(assistant,payload),
     onApprovalRequired:payload=>renderOwnerApproval(assistant,payload),
     onReset:()=>{body.textContent="";assistant._status.textContent="ÅTERSTÄLLER · ÅTERANSLUTER";assistant._status.dataset.tone="warning";setOperatorState("ÅTERANSLUTER","warning");},
     onHandoff:payload=>renderBrowserHandoff(assistant,payload),
     onScreenshot:payload=>renderAgentScreenshot(assistant,payload),
     onTerminalOutput:payload=>renderTerminalOutput(assistant,payload),
     onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})
    });
   }catch(recoveryError){
    assistant._status.dataset.tone="error";assistant._status.textContent="ÅTERSTÄLLNINGEN MISSLYCKADES";
    body.textContent="Anslutningen bröts och den automatiska avstämningen kunde inte slutföras. Sparade projektfiler ligger kvar i den beständiga arbetsytan, men körningen markeras inte som återställd. ("+String(recoveryError.message||recoveryError)+")";
   }
  }else{
   assistant._status.dataset.tone="error";assistant._status.textContent="FÖRFRÅGAN MISSLYCKADES";
   body.textContent="Förfrågan kunde inte slutföras: "+reason;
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
