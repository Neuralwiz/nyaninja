import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ALGORITHM_PYTHON_RUNNER, evaluateDeclaredAlgorithm } from '../src/core/algorithm-evaluate.mjs';
import { bubblewrapAvailable } from '../src/core/isolated-capability-runner.mjs';

const numpyAvailable = spawnSync('python3', ['-c', 'import numpy'], { encoding: 'utf8', timeout: 5000 }).status === 0;

const fixtures = {
  fixtures: [
    { id: 'high', input: { values: [3, 1, 2] }, expected: { total: 6 } },
    { id: 'pair', input: { values: [10, -4] }, expected: { total: 6 } }
  ],
  holdout: [{ id: 'empty', input: { values: [] }, expected: { total: 0 } }],
  negatives: [{ id: 'text', input: { values: 'nope' } }]
};

function runForcedFallback(candidate, input) {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-python-fallback-'));
  writeFileSync(path.join(root, 'candidate.py'), candidate);
  writeFileSync(path.join(root, 'algorithm-python-runner.py'), ALGORITHM_PYTHON_RUNNER);
  writeFileSync(path.join(root, 'secret.txt'), 'holdout-answer');
  writeFileSync(path.join(root, 'input.json'), JSON.stringify(input));
  const driver = `
import ctypes, os, sys
real_cdll = ctypes.CDLL
class Filtered:
    def __init__(self, *args, **kwargs):
        self._real = real_cdll(*args, **kwargs)
        owner = self
        class Syscall:
            restype = ctypes.c_long
            def __call__(self, number, *call_args):
                return owner._syscall(number, *call_args)
        self.syscall = Syscall()
    def _syscall(self, number, *args):
        if number in (444, 445, 446):
            ctypes.set_errno(38)
            return -1
        return self._real.syscall(number, *args)
    def __getattr__(self, name):
        return getattr(self._real, name)
ctypes.CDLL = lambda *args, **kwargs: Filtered(*args, **kwargs)
fd = os.open(${JSON.stringify(path.join(root, 'result.json'))}, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.dup2(fd, 3)
sys.stdin = open(${JSON.stringify(path.join(root, 'input.json'))}, 'r', encoding='utf-8')
source = open(${JSON.stringify(path.join(root, 'algorithm-python-runner.py'))}, encoding='utf-8').read()
source = source.replace('/workspace/candidate.py', ${JSON.stringify(path.join(root, 'candidate.py'))})
exec(compile(source, 'algorithm-python-runner.py', 'exec'), {'__name__': '__main__'})
`;
  const ran = spawnSync('python3', ['-I', '-c', driver], { encoding: 'utf8', timeout: 15000 });
  let payload = null;
  try { payload = JSON.parse(readFileSync(path.join(root, 'result.json'), 'utf8').trim().split(/\n/).filter(Boolean).at(-1)); } catch {}
  rmSync(root, { recursive: true, force: true });
  return { ran, payload };
}

test('Landlock remains the preferred Python confinement when the kernel provides it', { skip: !bubblewrapAvailable() }, async () => {
  const passed = await evaluateDeclaredAlgorithm({
    algorithmId: 'stdlib_sum', language: 'python',
    source: 'def solve(data):\n    values = data.get("values")\n    if not isinstance(values, list):\n        raise ValueError("values")\n    return {"total": sum(values)}\n',
    ...fixtures
  });
  assert.equal(passed.status, 'passed', JSON.stringify(passed));
});

test('seccomp fallback still computes and can import JSON', () => {
  const { ran, payload } = runForcedFallback(
    'import json\n\ndef solve(data):\n    values = data.get("values")\n    if not isinstance(values, list):\n        raise ValueError("values")\n    return {"total": sum(values), "encoded": json.dumps(values)}\n',
    { values: [1, 2, 3] }
  );
  assert.equal(ran.status, 0, ran.stderr + ran.stdout);
  assert.equal(payload?.kind, 'output', JSON.stringify({ payload, stderr: ran.stderr }));
  assert.deepEqual(JSON.parse(payload.output), { encoded: '[1, 2, 3]', total: 6 });
});

test('seccomp fallback can still use NumPy when it is installed', { skip: !numpyAvailable }, () => {
  const { ran, payload } = runForcedFallback(
    'import numpy\n\ndef solve(data):\n    values = data.get("values")\n    if not isinstance(values, list):\n        raise ValueError("values")\n    return {"total": int(numpy.sum(numpy.asarray(values, dtype=int))) if values else 0}\n',
    { values: [1, 2, 3] }
  );
  assert.equal(ran.status, 0, ran.stderr + ran.stdout);
  assert.equal(payload?.kind, 'output', JSON.stringify({ payload, stderr: ran.stderr }));
  assert.deepEqual(JSON.parse(payload.output), { total: 6 });
});

test('seccomp fallback blocks a candidate that tries to read a sibling secret', () => {
  const { ran, payload } = runForcedFallback(
    'import io\n\ndef solve(data):\n    return {"secret": getattr(io, "open")("secret.txt").read()}\n',
    { values: [1] }
  );
  assert.equal(payload?.kind, 'thrown', JSON.stringify({ status: ran.status, payload, stderr: ran.stderr }));
});
