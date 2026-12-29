import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalBlenderRunner, formatBlenderFailureDiagnostic } from '../src/adapters/blender/local-blender-runner.mjs';

test('failure diagnostic keeps the stdout traceback and redacts secrets', () => {
  const diagnostic = formatBlenderFailureDiagnostic({
    stderr: 'BLENDER_FAILED_OPERATION 0 run_isolated_script\n',
    stdout: [
      'Blender 3.4.1',
      'Read blend: /tmp/scene.blend',
      'Error: Python: Traceback (most recent call last):',
      '  File "blender-bridge.py", line 4005, in <module>',
      '    main()',
      'ValueError: BLENDER_SCRIPT_SIDE_EFFECT',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
      'api_key=super-secret-value'
    ].join('\n')
  });
  assert.match(diagnostic, /Traceback \(most recent call last\)/);
  assert.match(diagnostic, /ValueError: BLENDER_SCRIPT_SIDE_EFFECT/);
  assert.match(diagnostic, /BLENDER_FAILED_OPERATION 0 run_isolated_script/);
  assert.doesNotMatch(diagnostic, /abcdefghijklmnopqrstuvwxyz/);
  assert.doesNotMatch(diagnostic, /super-secret-value/);
  assert.ok(diagnostic.length <= 6000);
});

test('runner diagnostic includes the Blender stdout traceback', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-runner-diag-'));
  const blenderBin = path.join(workspace, 'fake-blender');
  try {
    await writeFile(blenderBin, [
      '#!/bin/sh',
      'echo "Blender 3.4.1"',
      'echo "Error: Python: Traceback (most recent call last):"',
      'echo "ValueError: BLENDER_SCRIPT_SIDE_EFFECT"',
      'echo "BLENDER_FAILED_OPERATION 0 run_isolated_script" >&2',
      'exit 1'
    ].join('\n'));
    await chmod(blenderBin, 0o755);
    const runner = createLocalBlenderRunner({
      workspace,
      blenderBin,
      scriptPath: path.join(workspace, 'blender-bridge.py')
    });
    const ran = await runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      operations: [{ op: 'inspect', args: {} }]
    });
    assert.equal(ran.status, 'failed');
    assert.match(String(ran.diagnostic), /Traceback \(most recent call last\)/);
    assert.match(String(ran.diagnostic), /ValueError: BLENDER_SCRIPT_SIDE_EFFECT/);
    assert.match(String(ran.diagnostic), /BLENDER_FAILED_OPERATION 0 run_isolated_script/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
