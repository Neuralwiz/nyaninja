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
const BACKGROUND_PREFIX="nyaninja.background.v1:";
const header=document.getElementById("studioHeader");
if(!header)return;
const projectId=(()=>{try{const id=localStorage.getItem("nyaninja.project.v1");return /^[a-f0-9]{32}$/.test(id||"")?id:null;}catch{return null;}})();
const projectKey=(()=>{try{const key=projectId&&localStorage.getItem("nyaninja.project-key.v1:"+projectId);return /^[a-f0-9]{64}$/.test(key||"")?key:null;}catch{return null;}})();
const currentMissionId=()=>{try{return projectId&&localStorage.getItem("nyaninja.mission.v1:"+projectId)||null;}catch{return null;}};

const usd=value=>{
 if(!Number.isFinite(value))return "–";
 const digits=value>0&&value<0.1?3:2;
 return "$"+value.toLocaleString("sv-SE",{minimumFractionDigits:digits,maximumFractionDigits:digits});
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
 '<button type="button" class="credits-chip" id="creditsChip" aria-expanded="false" aria-controls="creditsPanel" aria-label="Visa förbrukning"><span class="credits-label">Förbrukning</span><b class="credits-value" id="creditsValue">…</b><em class="credits-run" id="creditsRun" hidden></em></button>'+
 '<section class="credits-panel" id="creditsPanel" hidden aria-label="xAI-krediter och kostnad">'+
  '<dl>'+
   '<div><dt>Kvar att använda</dt><dd id="creditsRemaining">…</dd></div>'+
   '<div><dt>Förbrukat idag</dt><dd id="creditsToday">…</dd></div>'+
   '<div><dt>Det här uppdraget</dt><dd id="creditsMission">$0,00</dd></div>'+
  '</dl>'+
  '<label class="credits-background"><input id="creditsBackground" type="checkbox"><span>Fortsätt efter att jag lämnat sidan</span></label>'+
  '<p class="credits-background-note">Av som standard. Aktivera bara för uppdrag som du uttryckligen vill ska fortsätta i bakgrunden.</p>'+
  '<p class="credits-note" id="creditsNote"></p>'+ 
 '</section>';
const railFoot=document.querySelector("#studioRail .rail-foot");
if(railFoot)railFoot.prepend(root);
const stop=document.createElement("button");stop.type="button";stop.className="credits-stop";stop.id="creditsStop";stop.hidden=true;stop.setAttribute("aria-label","Stoppa körningen");stop.innerHTML='<i aria-hidden="true"></i><span>Stoppa</span>';
header.insertBefore(stop,document.getElementById("headerOperatorState")||null);
const $=id=>document.getElementById(id);
const chip=$("creditsChip"),panel=$("creditsPanel"),background=$("creditsBackground");

let snapshot=null,running=false,mode="idle";

function backgroundAllowed(id=currentMissionId()){try{return Boolean(id)&&localStorage.getItem(BACKGROUND_PREFIX+id)==="true";}catch{return false;}}
function missionTotal(){
 const id=currentMissionId();if(!id)return null;
 const ledger=readLedger(id);
 return {total:ledger.model+ledger.image,model:ledger.model,image:ledger.image,estimated:ledger.estimated};
}
function render(){
 const mission=missionTotal(),missionId=currentMissionId();
 background.checked=backgroundAllowed(missionId);background.disabled=!missionId;
 const value=$("creditsValue"),run=$("creditsRun");
 if(!snapshot)value.textContent="…";
 else if(snapshot.connected&&Number.isFinite(snapshot.remainingUsd))value.textContent=usd(snapshot.remainingUsd);
 else if(snapshot.connected)value.textContent="– kvar";
 else value.textContent="ej kopplat";
 chip.dataset.state=!snapshot?"loading":snapshot.connected?(snapshot.remainingUsd<=1&&Number.isFinite(snapshot.remainingUsd)?"low":"ok"):"off";
 // While something runs, what it has cost so far is right next to the balance.
 const showRun=running&&mission&&mission.total>0;
 run.hidden=!showRun;if(showRun)run.textContent=(mission.estimated?"~":"")+usd(mission.total);
 stop.hidden=!(running&&mode==="stop");
 root.dataset.running=running?"true":"false";
 $("creditsRemaining").textContent=snapshot?.connected&&Number.isFinite(snapshot.remainingUsd)?usd(snapshot.remainingUsd)+(snapshot.overdrawn?" (förbrukat över förbetalt)":""):"–";
 $("creditsToday").textContent=snapshot?.connected&&Number.isFinite(snapshot.spentTodayUsd)?usd(snapshot.spentTodayUsd)+(snapshot.spentTodayIncomplete?" (ofullständig)":""):"–";
 $("creditsMission").textContent=mission&&mission.total>0
  ?(mission.estimated?"~":"")+usd(mission.total)+" · modell "+usd(mission.model)+(mission.image>0?" · bilder "+usd(mission.image):"")
  :"$0,00 hittills";
 const note=$("creditsNote");
 if(!snapshot)note.textContent="Hämtar saldot från xAI …";
 else if(snapshot.connected)note.textContent="Läses från xAI av servern"+(snapshot.asOf?" · "+new Date(snapshot.asOf).toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"}):"")+". Att läsa saldot kostar ingenting och startar inget. Uppdragets belopp är summan av varje anrops kostnad; ~ betyder uppskattat från tokens.";
 else if(snapshot.reason==="MANAGEMENT_KEY_MISSING")note.textContent="Saldot är inte kopplat. Skapa en Management Key på console.x.ai → Settings → Management Keys och lägg den som hemligheten XAI_MANAGEMENT_KEY i Cloudflare-workern. Kostnaden per uppdrag visas ändå.";
 else if(snapshot.reason==="MANAGEMENT_KEY_REJECTED")note.textContent="xAI avvisade management-nyckeln. Skapa en ny på console.x.ai med behörighet för fakturering och uppdatera XAI_MANAGEMENT_KEY.";
 else if(snapshot.reason==="TEAM_ID_MISSING")note.textContent="Nyckeln pekar inte ut ett team. Lägg team-ID:t (console.x.ai/team/default/settings/team) som XAI_TEAM_ID.";
 else note.textContent="xAI-saldot kunde inte hämtas just nu. Kostnaden per uppdrag visas ändå.";
}

/* ── Fetching ──────────────────────────────────────────────────────────────── */
let fetching=null;
async function refresh(){
 if(!projectId||!projectKey){snapshot={connected:false,reason:"UNAVAILABLE"};render();return;}
 fetching??=(async()=>{
  try{
   const response=await fetch("/api/credits?projectId="+projectId,{headers:{accept:"application/json","x-nyaninja-project-key":projectKey},credentials:"same-origin",cache:"no-store"});
   const body=response.ok?await response.json():null;
   snapshot=body&&body.ok===true?body:{connected:false,reason:"UNAVAILABLE"};
  }catch{snapshot={connected:false,reason:"UNAVAILABLE"};}
  fetching=null;render();
 })();
 return fetching;
}

/* ── Wiring ────────────────────────────────────────────────────────────────── */
background.addEventListener("change",()=>{const id=currentMissionId();if(!id){background.checked=false;return;}try{if(background.checked)localStorage.setItem(BACKGROUND_PREFIX+id,"true");else localStorage.removeItem(BACKGROUND_PREFIX+id);}catch{background.checked=false;}});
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
 if(was&&!running&&!panel.hidden)setTimeout(refresh,1500);
});
window.addEventListener("nyaninja:cost",event=>{addCost(event.detail||{});render();});
// Balance reads are free, but there is no reason to poll xAI while the cost panel is closed.
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&!panel.hidden)refresh();});
setInterval(()=>{if(document.visibilityState==="visible"&&!panel.hidden)refresh();},120_000);
// Pick up a run that was already going when this script loaded.
{const form=document.getElementById("commandForm");if(form){running=form.classList.contains("busy");mode=form.dataset.mode||"idle";}}
render();refresh();
})();
