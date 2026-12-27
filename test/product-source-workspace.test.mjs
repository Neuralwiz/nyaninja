import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PRODUCT_SOURCE_IDENTITY_SCRIPT,
  PRODUCT_SOURCE_ROOT,
  normalizeProductSourceTarget,
  parseProductSourceCheckoutOutput,
  parseProductSourcePatchOutput,
  productSourceCheckoutCommand,
  productSourceCheckoutModelResult,
  productSourcePatchCommand
} from '../src/runner/product-source-workspace.mjs';

test('product source checkout uses a fixed isolated root and rejects unsafe targets', () => {
  assert.deepEqual(normalizeProductSourceTarget({}), { repository: 'Neuralwiz/nyaninja', ref: 'main' });
  assert.throws(() => normalizeProductSourceTarget({ repository: '../etc/passwd' }), /PRODUCT_SOURCE_REPOSITORY_INVALID/);
  assert.throws(() => normalizeProductSourceTarget({ ref: 'main; rm -rf /' }), /PRODUCT_SOURCE_REF_INVALID/);
  const command = productSourceCheckoutCommand({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40),
    missionId: 'mission-a', projectId: 'project-a'
  });
  assert.match(command, /\/opt\/nyaninja-source/);
  assert.match(command, /\/opt\/nyaninja-missions/);
  assert.match(command, /"git", "clone", "--depth", "50"/);
  assert.match(command, /ISOLATED_NEW_CHECKOUT/);
  assert.match(command, /RESUMABLE/);
  assert.match(command, /BLOCKED/);
  assert.equal(command.includes('"reset"') || command.includes('"clean"'), false);
  assert.doesNotMatch(command, /\/tmp\/|\/workspace\/nyaninja/);
  assert.doesNotMatch(command, /rm -rf \//);
  assert.throws(() => productSourceCheckoutCommand({
    repository: 'Neuralwiz/nyaninja', ref: 'a'.repeat(40)
  }), /PRODUCT_SOURCE_MISSION_ID_REQUIRED/);
  const receipt = productSourceCheckoutModelResult({
    repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40), shallow: true, dirtyFiles: 0, reused: true
  });
  assert.equal(receipt.workingDirectory, PRODUCT_SOURCE_ROOT);
  assert.match(receipt.next, /mission_commit_plan/);
});

test('checkout and patch receipts require an exact commit and bounded patch path', () => {
  const checkout = parseProductSourceCheckoutOutput('commit=' + 'b'.repeat(40) + '\nshallow=true\ndirty=2\nreused=false\nroot=/opt/nyaninja-source\n');
  assert.equal(checkout.commitSha, 'b'.repeat(40));
  assert.equal(checkout.shallow, true);
  assert.equal(checkout.dirtyFiles, 2);
  assert.equal(checkout.reused, false);
  assert.equal(checkout.preflight, 'READY');
  assert.throws(() => parseProductSourceCheckoutOutput('status=dirty_checkout\ncommit=' + 'b'.repeat(40) + '\ndirty=1\n'), /PRODUCT_SOURCE_CHECKOUT_DIRTY/);
  assert.throws(() => parseProductSourceCheckoutOutput('preflight=BLOCKED\nreason=PRODUCT_SOURCE_IDENTITY_UNKNOWN\n'), /PRODUCT_SOURCE_IDENTITY_UNKNOWN/);
  assert.throws(() => parseProductSourceCheckoutOutput('ok'), /PRODUCT_SOURCE_CHECKOUT_UNVERIFIED/);

  const patch = productSourcePatchCommand();
  assert.match(patch, /\/workspace\/\$PATH_OUT/);
  assert.match(patch, /262144/);
  assert.match(patch, /ls-files --others --exclude-standard/);
  assert.throws(() => parseProductSourcePatchOutput('status=untracked\nuntracked=1\n'), /PRODUCT_SOURCE_UNTRACKED_FILES/);
  const saved = parseProductSourcePatchOutput('status=dirty\ncommit=' + 'c'.repeat(40) + '\npath=self-repair/nyaninja-' + 'c'.repeat(12) + '.patch\nbytes=128\n');
  assert.equal(saved.status, 'dirty');
  assert.equal(saved.bytes, 128);
  assert.throws(() => parseProductSourcePatchOutput('status=dirty\ncommit=nope'), /PRODUCT_SOURCE_PATCH_UNVERIFIED/);
});

test('checkout identity changes when an untracked file is rewritten', () => {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-identity-'));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/expiry.mjs'), 'baseline\n');
    spawnSync('git', ['init'], { cwd: root });
    spawnSync('git', ['add', '.'], { cwd: root });
    spawnSync('git', ['-c', 'user.email=fixture@test', '-c', 'user.name=fixture', 'commit', '-m', 'baseline'], { cwd: root });
    writeFileSync(join(root, 'src/new.mjs'), 'one\n');
    const script = PRODUCT_SOURCE_IDENTITY_SCRIPT.replaceAll('/opt/nyaninja-source', root);
    const first = JSON.parse(spawnSync('python3', ['-c', script], { encoding: 'utf8' }).stdout);
    writeFileSync(join(root, 'src/new.mjs'), 'two\n');
    const second = JSON.parse(spawnSync('python3', ['-c', script], { encoding: 'utf8' }).stdout);
    assert.equal(first.status, 'ok');
    assert.equal(second.status, 'ok');
    assert.equal(first.patchSha256, second.patchSha256);
    assert.notEqual(first.identitySha256, second.identitySha256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
