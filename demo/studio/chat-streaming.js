/** Chat draft lifecycle. Keeps stream text state on the message body and renders once per frame. */
export function createChatStreaming({ renderChatMarkdown, followChat }) {
function appendDraft(body,value){
 let next=String(value??"");const prior=body._raw||"";
 if(prior&&/[.!?]$/.test(prior)&&/^[A-ZÅÄÖ]/.test(next))next=" "+next;
 body._raw=prior+next;body.classList.add("is-draft");
 if(!Number.isFinite(body._shown))body._shown=0;
 if(body._frame)return;
 // Text is revealed at a reading pace that speeds up when the model runs ahead, so it flows instead of jumping.
 const tick=()=>{
  body._frame=0;if(!body.classList.contains("is-draft"))return;
  const raw=body._raw||"";
  if(body._shown>=raw.length)return;
  // Render the newest received text once per animation frame. Do not add a second,
  // artificial typewriter delay on top of the model's real stream.
  body._shown=raw.length;
  renderChatMarkdown(body,raw.replace(/\n?[ \t]*\[\[[^\]\n]*\]?\]?[ \t]*$/u,""));followChat();
  if(body._shown<(body._raw||"").length)body._frame=requestAnimationFrame(tick);
 };
 body._frame=requestAnimationFrame(tick);
}
/** Plain text for the body (notices, failures): never a stale draft or Markdown. */
function setPlainBody(body,text){body._raw="";body._shown=0;body._markdown=undefined;body.classList.remove("is-draft","markdown");body.textContent=text;}

 return { appendDraft, setPlainBody };
}
