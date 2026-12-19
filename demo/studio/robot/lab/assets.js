// Original top-down vector sprites in a 64-unit tile. No remote dependencies.
const defs=`<defs>
<linearGradient id="steel" x2="0" y2="1"><stop stop-color="#63707e"/><stop offset="1" stop-color="#303741"/></linearGradient>
<linearGradient id="body" x2="0" y2="1"><stop stop-color="#fff5da"/><stop offset="1" stop-color="#b6ae9f"/></linearGradient>
<radialGradient id="glow"><stop stop-color="#ff8a28" stop-opacity=".5"/><stop offset="1" stop-color="#ff8a28" stop-opacity="0"/></radialGradient>
<pattern id="tread" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#121416"/><path d="M1 0v6" stroke="#525961" stroke-width="2"/></pattern>
</defs>`;
const sprites={
  '.':'',
  '#':`<rect x="4" y="7" width="56" height="55" rx="8" fill="#060809"/>
    <rect x="4" y="2" width="56" height="54" rx="7" fill="url(#steel)" stroke="#81909c"/>
    <path d="M10 10h44v38H10zM11 11l42 36M11 47l42-36" fill="none" stroke="#262f39" stroke-width="4"/>
    <path d="M12 5h40" stroke="#dae2eb" opacity=".6"/><rect x="25" y="21" width="14" height="15" rx="3" fill="#56616d" stroke="#222830"/>`,
  '~':`<rect x="1" y="1" width="62" height="62" rx="4" fill="#382d23"/>
    <path d="M8 16l8-8m3 14L33 8M9 49l37-37M19 54l35-35M35 54l19-19m-6 22 9-9" stroke="#755338" stroke-width="3"/>`,
  '*':`<circle cx="32" cy="32" r="32" fill="url(#glow)"/>
    <path d="M32 10 51 21v22L32 54 13 43V21Z" fill="#482a16" stroke="#ff9e4f" stroke-width="2"/>
    <path d="M35 16 21 35h9l-2 13 15-20h-10z" fill="#ffb356"/>`,
  S:'<circle cx="32" cy="32" r="23" stroke="#afb7bd" stroke-width="2" stroke-dasharray="4 5" fill="none"/>',
  G:`<rect x="5" y="5" width="54" height="54" rx="13" fill="#153e37" stroke="#6de6bc" stroke-width="2"/>
    <circle cx="32" cy="32" r="17" stroke="#6de6bc" stroke-dasharray="6 3" fill="none" stroke-width="3"/>
    <circle cx="32" cy="32" r="7" fill="#82f3cf"/>`
};
const rover=`<ellipse cx="32" cy="37" rx="30" ry="25" fill="#0009"/>
<rect x="8" y="6" width="48" height="13" rx="4" fill="url(#tread)" stroke="#020303"/>
<rect x="8" y="45" width="48" height="13" rx="4" fill="url(#tread)" stroke="#020303"/>
<rect x="9" y="14" width="44" height="36" rx="8" fill="url(#body)" stroke="#14181b" stroke-width="2"/>
<path d="M14 19v26M19 19v26" stroke="#595753" stroke-width="2"/>
<rect x="24" y="18" width="24" height="28" rx="6" fill="#202327"/>
<path d="M30 23l11 9-11 9" stroke="#ff914b" stroke-width="5" fill="none"/>
<path d="M54 19v8m0 10v8" stroke="#9affed" stroke-width="4"/>`;
export function sprite(tile) {
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${sprites[tile]}</svg>`;
}
export function draw(board,state,path,ghosts=[]){
  const at=i=>[(i%8)*64,(i>>3)*64];
  const tiles=[...board].map((t,i)=>{
    const [x,y]=at(i);
    const art=t==='*'&&!state.left.includes(i)?'':sprites[t];
    return `<g transform="translate(${x} ${y})"><rect x="1" y="1" width="62" height="62" rx="4" fill="#1b2025"/>${art}</g>`;
  }).join('');
  const points=path.map(i=>at(i).map(x=>x+32).join(',')).join(' ');
  const guides=ghosts.map((list,i)=>{
    const offset=i?36:28;
    const line=list.map(p=>at(p).map(v=>v+offset).join(',')).join(' ');
    return `<polyline points="${line}" stroke="${i?'#70edcd':'#88b6ff'}" stroke-linecap="round" stroke-linejoin="round" stroke-width="4" fill="none" opacity=".85"/>`;
  }).join('');
  const [x,y]=at(state.pos);
  return `${defs}${tiles}${guides}<polyline points="${points}" fill="none" stroke="#ffaa68" stroke-dasharray="5 7" stroke-width="4" stroke-linecap="round"/>
  <g transform="translate(${x} ${y}) rotate(${90*state.dir} 32 32)">${rover}</g>`;
}
