
/* A dependency-free, DOM-safe highlighter. Unknown languages remain readable plain text. */
const LANGUAGE_KEYWORDS = {
 javascript: new Set("async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield true false null undefined NaN Infinity".split(" ")),
 typescript: new Set("abstract any as asserts bigint boolean break case catch class const constructor continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new number object of package private protected public readonly require return set static string super switch symbol this throw try type typeof undefined unique unknown var void while with yield".split(" ")),
 python: new Set("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield".split(" ")),
 json: new Set("true false null".split(" ")),
 bash: new Set("if then else elif fi for while do done case esac function in export local readonly return exit set unset".split(" "))
};
function highlightCode(code, source, language) {
 const lang=String(language||"").toLowerCase();
 const family=/^(js|jsx|mjs|cjs)$/.test(lang)?"javascript":/^(ts|tsx)$/.test(lang)? "typescript":/^(py|python)$/.test(lang)?"python":/^(sh|bash|shell|zsh)$/.test(lang)?"bash":lang;
 const keywords=LANGUAGE_KEYWORDS[family];
 if(!keywords && !["html","htm","xml","css","scss","json","yaml","yml"].includes(family))return;
 const tokenPattern=/(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\b(?:\d+(?:\.\d+)?|0x[\da-f]+)\b|\b[a-z_$][\w$]*\b|<\/?[a-z][\w:-]*|\/?\s*>|\b[a-z_:][-\w:.]*(?=\s*=))/gi;
 const fragment=document.createDocumentFragment();let last=0;
 for(const match of source.matchAll(tokenPattern)){
  if(match.index>last)fragment.append(document.createTextNode(source.slice(last,match.index)));
  const value=match[0];let kind="";
  if(/^\/\*|^\/\/|^#/.test(value))kind="comment";
  else if(/^(["'\x60])/.test(value))kind="string";
  else if(/^\d/.test(value))kind="number";
  else if(/^<\/?|^\/?\s*>$/.test(value))kind="tag";
  else if(/^[a-z_:][-\w:.]*$/i.test(value)&&source.slice(match.index+value.length).trimStart().startsWith("="))kind="attr";
  else if(keywords?.has(value))kind="keyword";
  if(kind){const span=document.createElement("span");span.className="tok-"+kind;span.textContent=value;fragment.append(span);}
  else fragment.append(document.createTextNode(value));
  last=match.index+value.length;
 }
 if(last<source.length)fragment.append(document.createTextNode(source.slice(last)));
 code.replaceChildren(fragment);
}
\n/** Safe, DOM-only Markdown renderer for Studio chat messages and inline HTML previews. */
export function createChatMarkdown({ projectId, copyText }) {
function safeChatHref(raw){
 const text=String(raw||"").trim();
 // The one relative link allowed: this project's own asset-pack downloads.
 if(text.startsWith("/v1/projects/"+projectId+"/asset-packs/")&&!text.includes(".."))return new URL(text,location.origin).href;
 try{const url=new URL(text);return ["http:","https:"].includes(url.protocol)?url.href:null;}catch{return null;}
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
   flush();const body=[];i++;let closed=false;
   while(i<lines.length&&!new RegExp("^\\s*"+fence[1]+"\\s*$").test(lines[i])){body.push(lines[i]);i++;}
   if(i<lines.length){closed=true;i++;}
   const source=body.join("\n"),language=String(fence[2]||"").toLowerCase();
   if(closed&&["html","htm","html-preview"].includes(language)&&source.length<=48000){createHtmlPreview(container,source,{draft:container.classList.contains("is-draft")});continue;}
   const pre=document.createElement("pre"),code=document.createElement("code");
   if(fence[2])code.dataset.language=fence[2];code.textContent=source;highlightCode(code,source,language);pre.append(code);
   const copy=document.createElement("button");copy.type="button";copy.className="code-copy";copy.textContent="Kopiera";
   copy.addEventListener("click",()=>copyText(code.textContent,copy));pre.append(copy);
   container.append(pre);continue;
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
  const policy="default-src 'none'; script-src 'unsafe-inline'; img-src data: blob: https:; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; media-src 'none'";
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
 return { renderChatMarkdown, chatBodyText };
}
