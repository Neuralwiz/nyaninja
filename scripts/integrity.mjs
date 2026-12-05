import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createTreeManifest,compareTreeManifests} from '../src/integrity/tree-manifest.mjs';
const [mode,...args]=process.argv.slice(2);
const value=(flag,fallback)=>{const i=args.indexOf(flag);return i>=0?args[i+1]:fallback;};
const root=path.resolve(value('--root','.'));
const output=path.resolve(root,value('--file','.nyaninja/tree-manifest.json'));
if(mode==='write') {
  const manifest=await createTreeManifest(root);
  await mkdir(path.dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify(manifest,null,2)+'\n','utf8');
  process.stdout.write('WROTE '+manifest.entries.length+' files; skipped '+manifest.skipped.length+' links/special files\n');
} else if(mode==='verify') {
  const expected=JSON.parse(await readFile(output,'utf8'));
  const result=compareTreeManifests(expected,await createTreeManifest(root));
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(!result.ok) process.exitCode=1;
} else {
  process.stderr.write('Usage: node scripts/integrity.mjs <write|verify> [--root DIR] [--file FILE]\n');
  process.exitCode=2;
}
