const $=selector=>document.querySelector(selector);
const context=()=>window.nyaNinjaProjectContext||null;
const formatBytes=value=>{
  if(!Number.isFinite(value)||value<0)return "—";
  if(value<1024)return value+" B";
  const units=["KB","MB","GB"];let size=value/1024,index=0;
  while(size>=1024&&index<units.length-1){size/=1024;index++;}
  return size.toFixed(size>=10?0:1)+" "+units[index];
};
const formatMoney=value=>Number.isFinite(value)?"$"+value.toFixed(2):"—";
let opened=false,loading=false;
function close(){
  opened=false;$("#assetLibrary").hidden=true;$("#assetLibraryBackdrop").hidden=true;
  $("#assetLibraryToggle").setAttribute("aria-expanded","false");
  $("#studioMenuToggle").focus();
}
function open(){
  opened=true;$("#assetLibrary").hidden=false;$("#assetLibraryBackdrop").hidden=false;
  $("#assetLibraryToggle").setAttribute("aria-expanded","true");
  $("#assetLibraryClose").focus();
  load();
}
function textNode(tag,className,value){
  const node=document.createElement(tag);if(className)node.className=className;
  node.textContent=String(value??"");return node;
}
function askToEdit(asset){
  const input=$("#commandInput");
  if(!input)return;
  if(asset.sourceProjectId!==context()?.projectId){
    $("#assetLibraryStatus").textContent="Öppna modellens ursprungsprojekt innan du ber om en ändring.";
    return;
  }
  input.value=String(asset.role||"").startsWith("chat-asset:")
    ?"Ändra modellen "+asset.assetId+"."
    :"Hjälp mig att förbättra asseten "+asset.assetId+" ("+asset.path+"). Granska först hur den används i det aktuella projektet och föreslå en ändring innan du genererar eller skriver över något.";
  input.dispatchEvent(new Event("input",{bubbles:true}));
  close();showChatSurface();input.focus();input.setSelectionRange(input.value.length,input.value.length);
}
function render(payload){
  const grid=$("#assetLibraryGrid");grid.replaceChildren();
  const assets=Array.isArray(payload.assets)?payload.assets:[];
  $("#assetLibraryCount").textContent=assets.length+" "+(assets.length===1?"fil":"filer");
  const budget=payload.budget;
  const budgetNode=$("#assetLibraryBudget");
  if(budget&&Number.isFinite(budget.budgetUsd)){
    budgetNode.hidden=false;budgetNode.replaceChildren(
      textNode("span","asset-budget-label","Budget för aktuellt projekt"),
      textNode("strong","asset-budget-value",formatMoney(budget.remainingUsd)+" kvar"),
      textNode("span","asset-budget-detail",formatMoney(budget.spentUsd)+" använt av "+formatMoney(budget.budgetUsd))
    );
  }else budgetNode.hidden=true;
  if(!assets.length){
    $("#assetLibraryStatus").textContent="";
    grid.append(textNode("p","asset-library-empty","Inga sparade filer hittades."));
    return;
  }
  $("#assetLibraryStatus").textContent="";
  for(const asset of assets){
    const card=textNode("article","asset-card","");
    const media=textNode("div","asset-card-media","");
    if(typeof asset.previewUrl==="string"&&/^\/v1\/projects\/[a-f0-9]{32}\/preview-file\/[A-Za-z0-9_-]{43}\//.test(asset.previewUrl)){
      const img=document.createElement("img");img.loading="lazy";img.alt=asset.role||asset.assetId;
      img.src=asset.previewUrl;img.addEventListener("error",()=>{img.remove();media.append(textNode("span","asset-file-icon","Bildförhandsvisning utgången"));},{once:true});media.append(img);
    }else media.append(textNode("span","asset-file-icon",asset.contentType==="model/gltf-binary"?"3D-modell":String(asset.contentType||"Fil").replace(/^image\//,"Bild · ")));
    const details=textNode("div","asset-card-details","");
    const chatName=String(asset.role||"").startsWith("chat-asset:")?String(asset.role).split(":").slice(15).join(":"):"";
    const title=textNode("strong","asset-card-title",chatName||asset.role||asset.assetId);
    const meta=textNode("span","asset-card-meta",formatBytes(asset.size)+(asset.version!=null?" · version "+asset.version:"")+(asset.sourceProjectTitle?" · "+asset.sourceProjectTitle:""));
    const more=document.createElement("details");more.className="asset-card-more";
    const summary=document.createElement("summary");summary.textContent="Detaljer";
    const identity=textNode("span","asset-card-identity",asset.assetId);
    const path=textNode("code","asset-card-path",asset.path);
    const hash=textNode("span","asset-card-hash",typeof asset.sha256==="string"?asset.sha256.slice(0,16)+"…":"Hash saknas");
    more.append(summary,identity,path,hash);
    const actions=document.createElement("div");actions.className="asset-card-actions";
    const ask=document.createElement("button");ask.type="button";ask.textContent="Be om ändring";ask.addEventListener("click",()=>askToEdit(asset));
    actions.append(ask);details.append(title,meta,more,actions);card.append(media,details);grid.append(card);
  }
}
function knownAssetProjects(){
  const ctx=context();
  const projects=[];
  if(ctx?.projectId&&ctx?.projectAccessKey)projects.push({id:ctx.projectId,key:ctx.projectAccessKey,title:"Aktuellt projekt"});
  try{
    const list=JSON.parse(localStorage.getItem("nyaninja.projects.v1")||"[]");
    for(const item of Array.isArray(list)?list:[]){
      if(!item||!/^[a-f0-9]{32}$/.test(item.id)||projects.some(project=>project.id===item.id))continue;
      const key=localStorage.getItem("nyaninja.project-key.v1:"+item.id);
      if(/^[a-f0-9]{64}$/.test(key||""))projects.push({id:item.id,key,title:item.title||"Projekt"});
    }
  }catch{}
  return projects;
}
async function load(){
  if(loading)return;const ctx=context();
  const status=$("#assetLibraryStatus");
  $("#assetLibraryBudget").hidden=true;
  $("#assetLibraryCount").textContent="";
  if(!ctx){
    $("#assetLibraryCount").textContent="Kunde inte läsas";
    $("#assetLibraryGrid").replaceChildren(textNode("p","asset-library-empty","Biblioteket kunde inte läsas. Försök igen."));
    status.textContent="";
    return;
  }
  loading=true;status.textContent="Läser projektets filer…";
  $("#assetLibraryGrid").replaceChildren();
  try{
    await Promise.resolve(window.nyaNinjaWorkspaceReady).catch(()=>null);
    const projects=knownAssetProjects();
    const pages=await Promise.all(projects.map(async project=>{
      const response=await fetch("/v1/projects/"+encodeURIComponent(project.id)+"/assets",{
        method:"GET",credentials:"same-origin",cache:"no-store",
        headers:{accept:"application/json","x-nyaninja-project-key":project.key}
      });
      const payload=await response.json();
      if(!response.ok||payload.ok!==true){
        if(project.id===ctx.projectId)throw new Error(payload.error||"ASSET_INVENTORY_UNAVAILABLE");
        return {assets:[],budget:null};
      }
      return {...payload,assets:Array.isArray(payload.assets)?payload.assets.map(asset=>({...asset,sourceProjectId:project.id,sourceProjectTitle:project.title})):[]};
    }));
    const assets=pages.flatMap(page=>Array.isArray(page.assets)?page.assets:[]);
    const payload={assets,budget:pages[0]?.budget||null};
    if(context()?.projectId!==ctx.projectId){
      status.textContent="Projektet ändrades. Uppdatera biblioteket för att fortsätta.";
      return;
    }
    render(payload);
  }catch(error){
    const message=error.message==="PROJECT_ACCESS_DENIED"||error.message==="PROJECT_ACCESS_COOKIE_REQUIRED"
      ?"Projektet kunde inte autentiseras. Ladda om sidan och försök igen."
      :"Biblioteket kunde inte läsas. Försök igen.";
    $("#assetLibraryCount").textContent="Kunde inte läsas";
    $("#assetLibraryGrid").replaceChildren(textNode("p","asset-library-empty",message));
    status.textContent="";
  }
  finally{loading=false;}
}
$("#assetLibraryToggle").addEventListener("click",()=>opened?close():open());
$("#assetLibraryClose").addEventListener("click",close);
$("#assetLibraryBackdrop").addEventListener("click",close);
$("#assetLibraryRefresh").addEventListener("click",load);
document.addEventListener("keydown",event=>{if(event.key==="Escape"&&opened)close();});
