// iOS Safari keeps the layout behind the on-screen keyboard and pans the page to the focused field.
// Follow the visual viewport instead: the chat sits on the keyboard, the studio never scrolls.
export function installMobileViewport(){
 const vv=window.visualViewport;if(!vv)return;
 const root=document.documentElement;
 // iOS Safari can shrink innerHeight at the same time as visualViewport when the keyboard opens.
 // Measuring against the live innerHeight then reports a zero keyboard. Keep the pre-focus layout
 // height as the reference until the editor blurs; only editable focus can activate keyboard mode.
 let layoutHeight=Math.max(window.innerHeight,document.documentElement.clientHeight);
 let focusedEditable=false,raf=0,focusRelease=0,lastWidth=window.innerWidth;
 const update=()=>{
  raf=0;
  if(!focusedEditable&&Math.abs(window.innerWidth-lastWidth)>100){layoutHeight=Math.max(window.innerHeight,document.documentElement.clientHeight);lastWidth=window.innerWidth;}
  const visibleTop=Math.max(0,Math.round(vv.offsetTop));
  const visibleBottom=Math.round(vv.offsetTop+vv.height);
  const kb=Math.max(0,Math.round(layoutHeight-vv.height));
  // A delayed blur from the previous editor must not override the current native field.
  const activeEditable=document.activeElement?.matches?.("input,textarea,select,[contenteditable=true]");
  const open=(focusedEditable||activeEditable)&&kb>80;
  root.style.setProperty("--kb",(open?kb:0)+"px");
  root.style.setProperty("--vvh",Math.round(vv.height)+"px");
  root.style.setProperty("--vvbottom",visibleBottom+"px");
  // Position the chat in the visual viewport, not behind the keyboard or Safari's panned page.
  root.style.setProperty("--vvtop",(open?visibleTop:0)+"px");
  root.classList.toggle("keyboard-open",open);
 };
 const schedule=()=>{if(!raf)raf=requestAnimationFrame(update);};
 vv.addEventListener("resize",schedule);vv.addEventListener("scroll",schedule);window.addEventListener("resize",schedule);
 window.addEventListener("orientationchange",()=>{focusedEditable=false;clearTimeout(focusRelease);setTimeout(()=>{layoutHeight=Math.max(window.innerHeight,document.documentElement.clientHeight);lastWidth=window.innerWidth;schedule();},250);});
 update();
 document.addEventListener("focusin",event=>{
  if(!event.target?.matches?.("input,textarea,select,[contenteditable=true]"))return;
  clearTimeout(focusRelease);
  // Capture the layout before iOS applies its keyboard resize.
  layoutHeight=Math.max(layoutHeight,window.innerHeight,document.documentElement.clientHeight);
  lastWidth=window.innerWidth;focusedEditable=true;schedule();
  setTimeout(()=>{if(window.scrollY||document.documentElement.scrollTop||document.body.scrollTop){window.scrollTo(0,0);document.body.scrollTop=0;}schedule();},60);
  setTimeout(schedule,350);
 });
 document.addEventListener("focusout",()=>{
  clearTimeout(focusRelease);
  focusRelease=setTimeout(()=>{
   if(document.activeElement?.matches?.("input,textarea,select,[contenteditable=true]"))return;
   focusedEditable=false;schedule();
   // Rebase only after the keyboard has had time to close.
   setTimeout(()=>{if(!focusedEditable){layoutHeight=Math.max(window.innerHeight,document.documentElement.clientHeight);lastWidth=window.innerWidth;schedule();}},220);
  },120);
 });
}
