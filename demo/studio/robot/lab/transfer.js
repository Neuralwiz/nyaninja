import {validate,replay,plan} from './world.js';

export async function packageLab(raw, request=fetch){
  const scenario=validate(raw);
  const {board,program}=scenario;
  const files=await Promise.all(['index.html','world.js','lab.css','assets.js','lab.js'].map(async name=>{
    const url=new URL(name==='index.html'?'./':name,import.meta.url);
    const response=await request(url,{redirect:'error',credentials:'same-origin'});
    if(!response.ok) throw Error('LAB_SOURCE_UNAVAILABLE');
    const text=await response.text();
    if(!text.trim() || text.length>128000 || (name==='index.html' ?
        !text.includes('id="scene"') : /^\s*</.test(text))) throw Error('LAB_SOURCE_INVALID');
    return {name,text};
  }));
  files.push({name:'scenario.js',text:'export default '+JSON.stringify(scenario)+';\n'});
  const describe=code=>{
    if(code===null) return 'ingen väg';
    const result=replay(board,code);
    return result.status+', '+result.steps+' steg, '+result.energy+' energi';
  };
  const draft='Öppna mitt importerade Robotlabb som ett spel i Studio. Inspektera scenario.js, world.js, lab.js och assets.js. '+
    'Behåll kartan och använd samma regler för en rättvis jämförelse. Simulera programmet och försök förbättra det. '+
    'Kontrollera resultatet med replay och testa även i spelvyn. Redovisa vad som faktiskt kördes. '+
    'Lokala beräkningar före importen – mitt program ('+describe(program)+'), minst steg ('+
    describe(plan(board,'steps'))+'), minst energi ('+describe(plan(board))+').';
  return {files,draft};
}
