import {lstat,readdir} from 'node:fs/promises';
import path from 'node:path';
const root=path.resolve(process.argv[2]||'.');
const ignored=new Set(['.git','node_modules','.wrangler','.nyaninja','dist','build','coverage','.next']);
const rows=[],extensions=new Map(),tests=[];
async function walk(dir,relative='') {
  for(const name of (await readdir(dir)).sort()) {
    if(ignored.has(name)) continue;
    const absolute=path.join(dir,name),rel=relative?relative+'/'+name:name,stat=await lstat(absolute);
    if(stat.isSymbolicLink()) continue;
    if(stat.isDirectory()) await walk(absolute,rel);
    else if(stat.isFile()) {
      const ext=path.extname(name).toLowerCase()||'[no-extension]';
      extensions.set(ext,(extensions.get(ext)||0)+1); rows.push({path:rel,bytes:stat.size,extension:ext});
      if(/(^|\/)(?:tests?|__tests__|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(rel)) tests.push(rel);
    }
  }
}
await walk(root); rows.sort((a,b)=>a.path.localeCompare(b.path));
const report={
  schema:'nyaninja/genome-scan/v1',root,generatedAt:new Date().toISOString(),
  summary:{files:rows.length,totalBytes:rows.reduce((s,x)=>s+x.bytes,0),testLikeFiles:tests.length},
  extensions:Object.fromEntries([...extensions.entries()].sort(([a],[b])=>a.localeCompare(b))),
  largestFiles:[...rows].sort((a,b)=>b.bytes-a.bytes||a.path.localeCompare(b.path)).slice(0,40),
  testLikeFiles:tests.sort(),files:rows
};
process.stdout.write(JSON.stringify(report,null,2)+'\n');
