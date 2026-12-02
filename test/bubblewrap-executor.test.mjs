import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBubblewrapArgs, createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';

test('bubblewrap command requests network, PID and mount namespace isolation with a read-only workspace', () => {
  const args = buildBubblewrapArgs({
    workspacePath: '/tmp/nyaninja-candidate',
    code: 'process.stdout.write("ok")',
    args: ['/workspace/src/example.mjs']
  });
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--unshare-net'));
  assert.ok(args.includes('--unshare-ipc'));
  assert.ok(args.includes('--unshare-uts'));
  assert.ok(args.includes('--disable-userns'));
  assert.ok(args.includes('--cap-drop'));
  assert.ok(args.includes('ALL'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(args.includes('--uid'));
  assert.ok(args.includes('65534'));
  assert.ok(args.includes('--size'));
  assert.ok(args.includes('67108864'));
  assert.ok(args.includes('/usr/bin/prlimit'));
  assert.ok(args.includes('--as=6442450944'));
  assert.ok(args.includes('--frozen-intrinsics'));
  assert.ok(args.includes('NODE_OPTIONS'));
  assert.ok(args.includes('--max-old-space-size=1024'));
  assert.ok(args.includes('--die-with-parent'));
  assert.ok(args.includes('--new-session'));
  assert.ok(args.includes('--ro-bind'));
  assert.ok(args.includes('/tmp/nyaninja-candidate'));
  assert.ok(args.includes('/workspace'));
  assert.ok(args.includes('--tmpfs'));
  assert.ok(args.includes('/tmp'));
  assert.ok(!args.includes('--bind'));
  assert.ok(args.includes('--setenv'));
  assert.ok(args.includes('HOME'));
});

test('bubblewrap executor describes its real trust boundary and has no host fallback', () => {
  const executor = createBubblewrapRepairExecutor({ evaluatorPath: '/trusted/evaluator.mjs' });
  assert.equal(executor.id, 'bubblewrap-linux-userns-v1');
  assert.match(executor.environment.network, /unshared network namespace/);
  assert.match(executor.environment.filesystem, /read-only candidate workspace/);
  assert.match(executor.environment.credentials, /no model, GitHub, or Cloudflare secrets/);
  assert.equal(typeof executor.evaluate, 'function');
});
