/* xAI credits and run control, in the header.
 *
 *  - Remaining prepaid credits and today's spend come from GET /api/credits, which asks the xAI
 *    Management API on the server. The management key never reaches this page. Reading the balance
 *    spends nothing and starts nothing.
 *  - What a mission cost is added up here from the cost each model call and image reports
 *    (studio.js dispatches "nyaninja:cost"); a figure marked "~" is estimated from tokens.
 *  - "Stoppa" is visible for as long as something is running ("nyaninja:run"); it asks studio.js to stop.
 */
(()=>{
const KEY_PREFIX="nyaninja.cost.v1:";
const header=document.getElementById("studioHeader");
if(!header)return;
function persistedBilling(){
 try{
  const ctx=window.nyaNinjaProjectContext;
  if(ctx&&!ctx.draft&&/^[a-f0-9]{32}$/.test(ctx.projectId||"")&&/^[a-f0-9]{64}$/.test(ctx.projectAccessKey||""))return {id:ctx.projectId,key:ctx.projectAccessKey};
  const id=localStorage.getItem("nyaninja.project.v1");
  const key=id&&localStorage.getItem("nyaninja.project-key.v1:"+id);
  if(/^[a-f0-9]{32}$/.test(id||"")&&/^[a-f0-9]{64}$/.test(key||""))return {id,key};
 }catch{}
 return null;
}
const billing=persistedBilling();
const projectId=billing?.id||null;
const projectKey=billing?.key||null;
const currentMissionId=()=>{try{const id=window.nyaNinjaProjectContext?.draft?null:(window.nyaNinjaProjectContext?.projectId||projectId);return id&&localStorage.getItem("nyaninja.mission.v1:"+id)||null;}catch{return null;}};

const usd=value=>{
 if(!Number.isFinite(value))return "–";
 const digits=value>0&&value<0.1?3:2;
 return "$"+value.toLocaleString("sv-SE",{minimumFractionDigits:digits,maximumFractionDigits:digits});
};
const shownBalance=snapshot=>{
 const available=snapshot?.source==="xai-management-api"&&snapshot?.availability==="estimated"&&
  Number.isFinite(snapshot?.pendingUsd)&&Number.isFinite(snapshot?.remainingUsd)&&
  Date.now()-Date.parse(snapshot?.asOf)<180_000?snapshot.availableUsd:null;
 return Number.isFinite(available)?available:null;
};

/* ── What the current mission has cost ─────────────────────────────────────── */
function readLedger(missionId){
 try{const raw=JSON.parse(localStorage.getItem(KEY_PREFIX+missionId)||"null");if(raw&&typeof raw==="object")return {model:0,image:0,estimated:false,seen:{},...raw};}catch{}
 return {model:0,image:0,estimated:false,seen:{}};
}
function addCost({missionId,epoch,seq,costUsd,kind,estimated}){
 if(!missionId||!Number.isFinite(costUsd)||costUsd<0||!Number.isSafeInteger(seq))return;
 const ledger=readLedger(missionId),seenKey=String(epoch||"direct");
 // Replays of a stream (reload, re-attach) carry the same sequence numbers: each event counts once.
 if((ledger.seen[seenKey]??0)>=seq)return;
 ledger.seen[seenKey]=seq;
 const keys=Object.keys(ledger.seen);if(keys.length>12)delete ledger.seen[keys[0]];
 ledger[kind==="image"?"image":"model"]+=costUsd;
 if(estimated)ledger.estimated=true;
 try{localStorage.setItem(KEY_PREFIX+missionId,JSON.stringify(ledger));}catch{}
}

/* ── Markup ────────────────────────────────────────────────────────────────── */
const root=document.createElement("div");root.className="credits";root.id="credits";
root.innerHTML=
 '<button type="button" class="credits-chip" id="creditsChip" aria-expanded="false" aria-controls="creditsPanel" aria-label="Visa saldo"><span class="credits-label">xAI-saldo</span><b class="credits-value" id="creditsValue">…</b><em class="credits-today" id="creditsChipToday" hidden></em><em class="credits-run" id="creditsRun" hidden></em></button>'+
 '<section class="credits-panel" id="creditsPanel" hidden aria-label="xAI-saldo och intern kostnad">'+
  '<dl>'+
   '<div><dt>xAI tillgängligt</dt><dd id="creditsRemaining">…</dd></div>'+
   '<div><dt>xAI förbrukat idag</dt><dd id="creditsToday">…</dd></div>'+
   '<div><dt>Intern uppdragskostnad</dt><dd id="creditsMission">–</dd></div>'+
  '</dl>'+
  '<p class="credits-note" id="creditsNote"></p>'+
  '<a class="credits-source-link" href="https://console.x.ai/" target="_blank" rel="noopener noreferrer">Öppna xAI-konsolen</a>'+
 '</section>';
const railFoot=document.querySelector("#studioRail .rail-foot");
if(railFoot)railFoot.prepend(root);
const stop=document.createElement("button");stop.type="button";stop.className="credits-stop";stop.id="creditsStop";stop.hidden=true;stop.setAttribute("aria-label","Stoppa körningen");stop.innerHTML='<i aria-hidden="true"></i><span>Stoppa</span>';
header.insertBefore(stop,document.getElementById("headerOperatorState")||null);
const $=id=>document.getElementById(id);
const chip=$("creditsChip"),panel=$("creditsPanel");

let snapshot=null,running=false,mode="idle";

function missionTotal(){
 const id=currentMissionId();if(!id)return null;
 const ledger=readLedger(id);
 return {total:ledger.model+ledger.image,model:ledger.model,image:ledger.image,estimated:ledger.estimated};
}
function render(){
 const mission=missionTotal();
 const value=$("creditsValue"),run=$("creditsRun");
 if(!snapshot)value.textContent="…";
 else if(snapshot.connected&&Number.isFinite(shownBalance(snapshot)))value.textContent="~"+usd(shownBalance(snapshot));
 else if(snapshot.connected)value.textContent="Okänt";
 else value.textContent=snapshot.reason==="MANAGEMENT_KEY_MISSING"?"Ej kopplat":"Ej tillgängligt";
 chip.dataset.state=!snapshot?"loading":snapshot.connected&&Number.isFinite(shownBalance(snapshot))?(shownBalance(snapshot)<=1?"low":"ok"):"off";
 // While something runs, what it has cost so far is right next to the balance.
 const showRun=running&&mission&&mission.total>0;
 run.hidden=!showRun;if(showRun)run.textContent=(mission.estimated?"~":"")+usd(mission.total);
 stop.hidden=!(running&&mode==="stop");
 root.dataset.running=running?"true":"false";
 const today=$("creditsChipToday");
 const showToday=snapshot?.connected&&Number.isFinite(snapshot.spentTodayUsd);
 today.hidden=!showToday;if(showToday)today.textContent="· Idag "+(snapshot.spentTodayIncomplete?"≥":"")+usd(snapshot.spentTodayUsd);
 $("creditsRemaining").textContent=snapshot?.connected&&Number.isFinite(shownBalance(snapshot))
  ?"~"+usd(shownBalance(snapshot))+(snapshot.overdrawn?" (förbrukat över förbetalt)":"")+(Number.isFinite(snapshot.pendingUsd)&&snapshot.pendingUsd>0?" · väntande "+usd(snapshot.pendingUsd):"")
  :snapshot?"Okänt":"…";
 $("creditsToday").textContent=snapshot?.connected&&Number.isFinite(snapshot.spentTodayUsd)?usd(snapshot.spentTodayUsd)+(snapshot.spentTodayIncomplete?" (ofullständig)":""):snapshot?"Okänt":"…";
 $("creditsMission").textContent=mission&&mission.total>0
  ?(mission.estimated?"~":"")+usd(mission.total)+" · modell "+usd(mission.model)+(mission.image>0?" · bilder "+usd(mission.image):"")
  :"Ingen registrerad kostnad";
 const note=$("creditsNote");
 if(!snapshot)note.textContent="Hämtar xAI-saldot …";
 else if(snapshot.connected)note.textContent="xAI-saldot kommer från anslutet xAI-team"+(snapshot.asOf?" · "+new Date(snapshot.asOf).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"}):"")+
  (Number.isFinite(snapshot.remainingUsd)?" · bokfört kvar "+usd(snapshot.remainingUsd):" · bokfört kvar Okänt")+
  ". Tillgängligt belopp är en uppskattning efter väntande förbrukning och är inte NyaNinjas interna uppdrags- eller assetbudget. Om underlag saknas visas Okänt. Intern uppdragskostnad bygger på registrerade anrop.";
 else if(snapshot.reason==="MANAGEMENT_KEY_MISSING")note.textContent="Saldot är inte kopplat. Skapa en Management Key på console.x.ai → Settings → Management Keys och lägg den som hemligheten XAI_MANAGEMENT_KEY i Cloudflare-workern. Kostnaden per uppdrag visas ändå.";
 else if(snapshot.reason==="MANAGEMENT_KEY_REJECTED")note.textContent="xAI avvisade management-nyckeln. Skapa en ny på console.x.ai med behörighet för fakturering och uppdatera XAI_MANAGEMENT_KEY.";
 else if(snapshot.reason==="TEAM_ID_MISSING")note.textContent="Nyckeln pekar inte ut ett team. Lägg team-ID:t (console.x.ai/team/default/settings/team) som XAI_TEAM_ID.";
 else note.textContent="xAI-saldot kunde inte hämtas just nu. Kostnaden per uppdrag visas ändå.";
}

/* ── Fetching ──────────────────────────────────────────────────────────────── */
let fetching=null;
async function refresh(){
 const current=persistedBilling();
 const billingId=current?.id,billingKey=current?.key;
 if(!billingId||!billingKey){snapshot={connected:false,reason:"UNAVAILABLE"};render();return;}
 fetching??=(async()=>{
  try{
   const response=await fetch("/api/credits?projectId="+billingId,{headers:{accept:"application/json","x-nyaninja-project-key":billingKey},credentials:"same-origin",cache:"no-store"});
   const body=response.ok?await response.json():null;
   snapshot=body&&body.ok===true?body:{connected:false,reason:"UNAVAILABLE"};
  }catch{snapshot={connected:false,reason:"UNAVAILABLE"};}
  fetching=null;render();
 })();
 return fetching;
}

/* ── Wiring ────────────────────────────────────────────────────────────────── */
chip.addEventListener("click",()=>{
 const open=panel.hidden;panel.hidden=!open;chip.setAttribute("aria-expanded",open?"true":"false");
 if(open){render();refresh();}
});
document.addEventListener("click",event=>{if(!panel.hidden&&!root.contains(event.target)){panel.hidden=true;chip.setAttribute("aria-expanded","false");}});
document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!panel.hidden){panel.hidden=true;chip.setAttribute("aria-expanded","false");chip.focus();}});
stop.addEventListener("click",()=>window.dispatchEvent(new CustomEvent("nyaninja:stop")));
window.addEventListener("nyaninja:run",event=>{
 const was=running;running=event.detail?.busy===true;mode=String(event.detail?.mode||"idle");
 render();
 // A finished run changed the balance: look again once.
 if(was&&!running)setTimeout(refresh,1500);
});
window.addEventListener("nyaninja:cost",event=>{addCost(event.detail||{});render();});
window.addEventListener("nyaninja:cost",()=>{if(document.visibilityState==="visible")refresh();});
// The visible header balance must remain current even when the detail panel is closed.
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refresh();});
setInterval(()=>{if(document.visibilityState==="visible")refresh();},120_000);
// Pick up a run that was already going when this script loaded.
{const form=document.getElementById("commandForm");if(form){running=form.classList.contains("busy");mode=form.dataset.mode||"idle";}}
render();refresh();
})();
