// Fixed board, integer costs. Only data crosses the editor / project boundary.
export const size=8;
export const tiles={'.':'Golv','#':'Block','~':'Grus','S':'Start','G':'Mål','*':'Cell'};
export const commands={F:'Fram',L:'Vänster',R:'Höger'};
export const limit=512;
export function validate(data) {
  const {board,program}=data||{};
  if(data?.version!==1 || typeof board!=='string' || board.length!==64 ||
    !/^[.#~SG*]+$/.test(board) || [...'SG'].some(k=>board.split(k).length!==2) ||
    board.split('*').length>4 || typeof program!=='string' || program.length>limit ||
    /[^FLR]/.test(program)) throw Error('Ogiltig värld eller program.');
  return {version:1,board,program};
}
export function generate(seed) {
  const grid=Array(64).fill('.');
  let state=seed>>>0;
  const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
  for(let i=0;i<64;i++) grid[i]=rand()<.23?'#':rand()<.24?'~':'.';
  // Carve a continuous corridor via both pickups, leaving shortcuts intact.
  let p=56;
  for(const end of [41,22,7]){
    while(p!==end){
      const dx=end%8-p%8,dy=(end>>3)-(p>>3);
      p+=dx && (!dy||rand()<.5)?Math.sign(dx):Math.sign(dy)*8;
      if(grid[p]==='#') grid[p]='.';
    }
  }
  grid[56]='S';grid[41]=grid[22]='*';grid[7]='G';
  return grid.join('');
}
export function edit(board,at,tile) {
  if(!Number.isInteger(at)||at<0||at>=64||!Object.hasOwn(tiles,tile)) throw Error('Okänd byggdel.');
  if(board[at]===tile) return board;
  if('SG'.includes(board[at])) throw Error('Flytta start eller mål genom att placera det på en ledig ruta.');
  const cells=[...board];
  if('SG'.includes(tile)) cells[board.indexOf(tile)]='.';
  if(tile==='*'&&board.split('*').length>3) throw Error('Högst tre energiceller.');
  cells[at]=tile;
  return cells.join('');
}
export function reset(board) {
  return {pos:board.indexOf('S'),dir:0,left:[...board].flatMap((t,i)=>t==='*'?[i]:[]),
    energy:0,steps:0,status:'ready'};
}
export function step(board,s,cmd) {
  if(!Object.hasOwn(commands,cmd)) throw Error('Okänt kommando.');
  if(s.status==='won'||s.status==='crash') return s;
  const next={...s,steps:s.steps+1,status:'running',energy:s.energy+1};
  if(cmd!=='F') next.dir=(s.dir+(cmd==='R'?1:3))%4;
  else {
    const pos=s.pos+[1,8,-1,-8][s.dir];
    if(pos<0||pos>=64||Math.abs(pos%8-s.pos%8)>1||board[pos]==='#') return {...next,status:'crash'};
    next.pos=pos;
    next.energy+=board[pos]==='~'?7:1;
    next.left=s.left.filter(i=>i!==pos);
    if(board[pos]==='G'&&!next.left.length) next.status='won';
  }
  return next;
}
export function replay(board,program){
  let s=reset(board);
  for(const cmd of program){
    s=step(board,s,cmd);
    if(['won','crash'].includes(s.status)) break;
  }
  return s;
}

// Dijkstra over position, heading and remaining cells. Positive integer costs
// let us use a bucket queue with at most 64*4*8 distinct states.
export function plan(board,objective='energy'){
  validate({version:1,board,program:''});
  const queue=[[{s:reset(board),code:''}]],seen=new Set();
  for(let cost=0;cost<queue.length;cost++){
    for(const {s,code} of queue[cost]||[]){
      const key=[s.pos,s.dir,...s.left].join(',');
      if(seen.has(key)) continue;
      seen.add(key);
      if(s.status==='won') return code;
      for(const cmd of 'FLR'){
        const t=step(board,s,cmd);
        if(t.status==='crash') continue;
        const price=objective==='steps'?t.steps:t.energy;
        (queue[price]??=[]).push({s:t,code:code+cmd});
      }
    }
  }
  return null;
}

export function route(board,code){
  let s=reset(board);
  const path=[s.pos];
  for(const cmd of code){
    s=step(board,s,cmd);
    if(s.pos!==path.at(-1)) path.push(s.pos);
    if(s.status==='won'||s.status==='crash') break;
  }
  return path;
}
