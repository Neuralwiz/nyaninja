import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TERMINAL_SESSION_WRAPPER } from '../src/runner/terminal-session.mjs';

async function runSession(command, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-lc', TERMINAL_SESSION_WRAPPER, 'nyaninja', command, ''], {
      cwd, env: { ...process.env, NYANINJA_STATE: join(cwd, '.nyaninja') }
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ code, stdout, stderr }));
    child.on('error', reject);
  });
}

test('Real terminal session executes commands and persists cwd', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-term-'));
  try {
    const first = await runSession('mkdir -p assets && echo hello > assets/note.txt', dir);
    assert.equal(first.code, 0, first.stderr);
    const second = await runSession('cat assets/note.txt', dir);
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout.trim(), 'hello');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Real command path generates a Blender-style asset without inference', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nyaninja-blend-'));
  try {
    const script = join(dir, 'generate.py');
    await writeFile(script, `import json, pathlib
p = pathlib.Path('assets/generated')
p.mkdir(parents=True, exist_ok=True)
mesh = {'name': 'Cube', 'vertices': 8, 'faces': 6, 'format': 'glb-stub'}
(p / 'cube.json').write_text(json.dumps(mesh))
(p / 'cube.obj').write_text('o Cube\\nv 0 0 0\\nv 1 0 0\\nv 1 1 0\\nf 1 2 3\\n')
print('BLENDER_ASSET_WRITTEN', p)
`);
    const result = await runSession('python3 generate.py', dir);
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /BLENDER_ASSET_WRITTEN/);
    const obj = await readFile(join(dir, 'assets/generated/cube.obj'), 'utf8');
    assert.match(obj, /o Cube/);
    const meta = JSON.parse(await readFile(join(dir, 'assets/generated/cube.json'), 'utf8'));
    assert.equal(meta.faces, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
