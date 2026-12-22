#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SourceTextModule } from 'node:vm';

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ['src', 'scripts', 'test', 'demo/studio/asset3d'];

async function collectModules(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...await collectModules(path));
    else if (entry.isFile() && (path.endsWith('.mjs') || (path.replaceAll('\\', '/').startsWith('demo/studio/asset3d/') && path.endsWith('.js')))) files.push(path);
  }
  return files;
}

if (typeof SourceTextModule !== 'function') {
  throw new Error('SYNTAX_CHECK_VM_MODULES_UNAVAILABLE: run with --experimental-vm-modules');
}

const files = (await Promise.all(roots.map(collectModules))).flat().sort();
const failures = [];
for (const file of files) {
  try {
    new SourceTextModule(await readFile(file, 'utf8'), { identifier: file });
  } catch (error) {
    failures.push({ file, message: error?.message ?? String(error) });
  }
}
if (failures.length) {
  for (const failure of failures) process.stderr.write('[syntax] ' + failure.file + ': ' + failure.message + '\\n');
  process.exitCode = 1;
} else {
  process.stdout.write('[syntax] parsed ' + files.length + ' ESM modules in one Node process\\n');
}
