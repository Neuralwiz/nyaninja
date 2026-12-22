export function parseSseFrame(frame){
 let event="message";const data=[];
 for(const line of frame.split(/\r\n|\r|\n/)){
  if(!line||line.startsWith(":"))continue;
  const colon=line.indexOf(":");
  const field=colon<0?line:line.slice(0,colon);
  let value=colon<0?"":line.slice(colon+1);
  if(value.startsWith(" "))value=value.slice(1);
  if(field==="event")event=value;
  else if(field==="data")data.push(value);
 }
 return {event,data:data.join("\n")};
}
