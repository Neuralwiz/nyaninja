import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { createMirrorPacket, forwardMirrorPacket } from '../src/reality/friction-observation.mjs';

test('nested reviews retain the exact journal head and cannot relabel a Mission', async () => {
  const missionId = 'repair-review';
  const journal = new RunJournal({ runId: 'repair-review-1', missionId, projectId: 'review-project' });
  await journal.append({ kind: 'tool', name: 'browser_act', status: 'failed',
    input: { type: 'click' }, output: { reason: 'EXPECTED_TEXT_NOT_FOUND' } });
  assert.equal(await journal.verify(), true);
  const original = createMirrorPacket({ missionId, journal });
  const first = forwardMirrorPacket(original, 'development-agent');
  const second = forwardMirrorPacket(first, 'owner-review');
  assert.equal(second.journalHeadHash, journal.entries.at(-1).hash);
  assert.equal(second.failures[0].verified, false);
  assert.equal(second.grantsPermission, false);
  assert.equal(forwardMirrorPacket(second, 'external-review'), null);
  assert.equal(forwardMirrorPacket({ ...first, missionId: 'other' }, 'owner-review'), null);
  assert.throws(() => createMirrorPacket({ missionId: 'other', journal }), /MIRROR_JOURNAL_SCOPE_MISMATCH/);
  const entries = journal.entries;
  assert.throws(() => createMirrorPacket({ missionId, journal: { entries, projectId: 'other' } }),
    /MIRROR_JOURNAL_SCOPE_MISMATCH/);
});
