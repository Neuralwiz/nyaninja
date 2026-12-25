import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeContainerSourceDigest,
  parseContainerImagePin,
  verifyContainerImagePin
} from '../scripts/container-image-pin.mjs';
import { isTransientDeployFailure } from '../scripts/wrangler-deploy.mjs';

const IMAGE = 'registry.cloudflare.com/60aa46c0b3fbb2c5db5894476ab018eb/nyaninja-repair-control-nyaninjaexecutionagent-base@sha256:c47cdbde07a0e336b02dc40ac7daeb887575b88ae48199cbe21a42180d1a242d';

test('committed container pin matches source identity and both Worker container bindings', async () => {
  const result = await verifyContainerImagePin();
  assert.equal(result.pin.image, IMAGE);
  assert.equal(result.images.length, 2);
  assert.ok(result.images.every(binding => binding.image === IMAGE && binding.dockerfile == null));
});

test('container source changes invalidate the committed pin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-image-pin-'));
  await mkdir(join(root, 'container'));
  await writeFile(join(root, 'container/Dockerfile'), 'FROM scratch\n');
  const sourceDigest = await computeContainerSourceDigest(root);
  await writeFile(join(root, 'container/image-pin.json'), JSON.stringify({
    schema: 'nyaninja/container-image-pin/v1',
    sourceDigest,
    image: IMAGE
  }));
  await writeFile(join(root, 'wrangler.jsonc'), JSON.stringify({
    containers: [
      { class_name: 'NyaNinjaExecutionAgent', images: { base: { image: IMAGE } } },
      { class_name: 'NyaNinjaRepairSandbox', images: { base: { image: IMAGE } } }
    ]
  }));
  await verifyContainerImagePin({ repoRoot: root });
  await writeFile(join(root, 'container/Dockerfile'), 'FROM scratch\n# changed\n');
  await assert.rejects(() => verifyContainerImagePin({ repoRoot: root }), /CONTAINER_IMAGE_PIN_STALE/);
});

test('mutable tags and Dockerfile bindings are rejected', async () => {
  assert.throws(() => parseContainerImagePin({
    schema: 'nyaninja/container-image-pin/v1',
    sourceDigest: 'a'.repeat(64),
    image: 'registry.cloudflare.com/60aa46c0b3fbb2c5db5894476ab018eb/nyaninja-repair-control-nyaninjaexecutionagent-base:latest'
  }), /CONTAINER_IMAGE_PIN_IMAGE_INVALID/);
  const wrangler = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  assert.doesNotMatch(wrangler, /"dockerfile"/);
});

test('registry header timeouts are treated as transient deploy failures', () => {
  assert.equal(isTransientDeployFailure('net/http: timeout awaiting response headers'), true);
  assert.equal(isTransientDeployFailure('exact-head CI gate failed'), false);
});
