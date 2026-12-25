import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyEngineeringCheck,
  composeObservationWorkingSet,
  formatObservationWorkingSet
} from '../src/core/investigation-target.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { createMissionMemory, missionBrief } from '../src/core/mission-memory.mjs';

const sha = 'a'.repeat(64);

test('workspace reads stay retained until the file hash, revision or mutation changes', () => {
  const first = {
    id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/route-segment.mjs' },
    output: { path: 'src/route-segment.mjs', sha256: sha, version: 1, offset: 0, workspaceRevision: 3, content: 'export function normalizeRouteSegment' }
  };
  const retained = composeObservationWorkingSet({ receipts: [first], workspaceRevision: 3 });
  assert.equal(retained.schema, 'nyaninja/observation-working-set/v1');
  assert.equal(retained.retained.length, 1);
  assert.equal(retained.retained[0].path, 'src/route-segment.mjs');
  assert.equal(retained.authority.claimsSuccess, false);

  const staleRevision = composeObservationWorkingSet({ receipts: [first], workspaceRevision: 4 });
  assert.equal(staleRevision.retained.length, 0);
  assert.equal(staleRevision.invalidated[0].staleReason, 'workspace_revision_changed');
  assert.ok(staleRevision.knowledgeGaps.includes('stale_observations_need_reread'));

  const mutated = composeObservationWorkingSet({
    receipts: [first, {
      id: 'r2', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/route-segment.mjs' },
      output: { path: 'src/route-segment.mjs', sha256: 'b'.repeat(64) }
    }],
    workspaceRevision: 4
  });
  assert.equal(mutated.retained.length, 0);
  assert.equal(mutated.invalidated[0].staleReason, 'file_mutated');
  assert.ok(mutated.knowledgeGaps.includes('check_missing_after_write'));
});

test('an unrelated named write keeps the earlier file observation reusable', () => {
  const first = {
    id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/keep.mjs' },
    output: { path: 'src/keep.mjs', sha256: sha, version: 1, offset: 0, workspaceRevision: 3, content: 'export const keep = true;' }
  };
  const working = composeObservationWorkingSet({
    receipts: [first, {
      id: 'r2', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/other.mjs', content: 'export const other = 1;' },
      output: { path: 'src/other.mjs', sha256: 'b'.repeat(64) }
    }],
    workspaceRevision: 4
  });
  assert.equal(working.retained.length, 1);
  assert.equal(working.retained[0].path, 'src/keep.mjs');
  assert.equal(working.invalidated.length, 0);
  assert.ok(working.knowledgeGaps.includes('check_missing_after_write'));
  assert.equal(working.knowledgeGaps.includes('stale_observations_need_reread'), false);
});

test('an unnamed later write still invalidates earlier file observations', () => {
  const first = {
    id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/keep.mjs' },
    output: { path: 'src/keep.mjs', sha256: sha, offset: 0, workspaceRevision: 3, content: 'keep' }
  };
  const working = composeObservationWorkingSet({
    receipts: [first, {
      id: 'r2', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: {},
      output: { sha256: 'b'.repeat(64) }
    }],
    workspaceRevision: 4
  });
  assert.equal(working.retained.length, 0);
  assert.equal(working.invalidated[0].staleReason, 'workspace_revision_changed');
});

test('computer knowledge gaps stay visible when source gaps already fill the working set', () => {
  const receipts = [
    { id: 's1', kind: 'tool', name: 'github_diagnose_source', status: 'ok', output: { repository: 'Neuralwiz/nyaninja', commitSha: 'a'.repeat(40) } },
    { id: 'w1', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' } },
    {
      id: 'b1', kind: 'tool', name: 'browser_snapshot', status: 'ok',
      output: { url: 'https://example.com/login', authState: { state: 'needs_sign_in', domain: 'example.com', requiresTakeover: true }, observation: { digest: 'b'.repeat(64) } }
    }
  ];
  const state = composeObservationWorkingSet({ receipts });
  assert.ok(state.knowledgeGaps.includes('browser_auth_blocked'));
});

test('a successful non-check terminal command is retained as an observation and is not verification', () => {
  const terminal = {
    id: 't1', seq: 1, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 -c "import sys; print(sys.version.split()[0])"' },
    output: { exitCode: 0, stdout: '3.12.4', stderr: '', workspaceRevision: 2 }
  };
  const working = composeObservationWorkingSet({ receipts: [terminal], workspaceRevision: 2 });
  assert.equal(working.retained.length, 1);
  assert.equal(working.retained[0].kind, 'terminal_command');
  assert.match(working.retained[0].excerpt, /3\.12\.4/);
  const snapshot = composeMissionIntelligence({ receipts: [terminal], workspaceRevision: 2 });
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.authority.claimsSuccess, false);

  const stale = composeObservationWorkingSet({ receipts: [terminal], workspaceRevision: 3 });
  assert.equal(stale.retained.length, 0);
  assert.equal(stale.invalidated[0].staleReason, 'workspace_revision_changed');
});

test('a failed non-check terminal command becomes a diagnosis gap', () => {
  const failed = {
    id: 't2', seq: 1, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 missing.py' },
    output: { exitCode: 1, stderr: 'FileNotFoundError: missing.py', workspaceRevision: 2 }
  };
  const working = composeObservationWorkingSet({ receipts: [failed], workspaceRevision: 2 });
  assert.ok(working.knowledgeGaps.includes('terminal_command_failed'));
  assert.equal(classifyEngineeringCheck(failed), null);
  const snapshot = composeMissionIntelligence({ receipts: [failed], workspaceRevision: 2 });
  assert.equal(snapshot.execute.nextAction, 'diagnose');
  assert.equal(snapshot.verify.status, 'not_run');
});

test('a terminal workspace sync invalidates the previous file observation and requires a check', () => {
  const read = {
    id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/route-segment.mjs' },
    output: { path: 'src/route-segment.mjs', sha256: sha, content: 'old', workspaceRevision: 3 }
  };
  const terminal = {
    id: 'r2', seq: 2, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 patch.py' },
    output: {
      exitCode: 0, workspaceRevision: 3,
      workspaceSync: { complete: true, saved: [{ path: 'src/route-segment.mjs', sha256: 'b'.repeat(64) }], deleted: [] }
    }
  };
  const working = composeObservationWorkingSet({ receipts: [read, terminal], workspaceRevision: 3 });
  assert.equal(working.retained.some(item => item.path === 'src/route-segment.mjs'), false);
  assert.equal(working.invalidated[0].staleReason, 'file_mutated');
  assert.ok(working.knowledgeGaps.includes('check_missing_after_write'));
  const snapshot = composeMissionIntelligence({ receipts: [read, terminal], workspaceRevision: 3 });
  assert.equal(snapshot.execute.nextAction, 'verify');
  assert.equal(snapshot.verify.status, 'not_run');
});

test('identical repeated reads are radar events and later reads replace the retained receipt', () => {
  const read = (id, seq) => ({
    id, seq, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/route-segment.mjs' },
    output: { path: 'src/route-segment.mjs', sha256: sha, offset: 0, workspaceRevision: 2, content: 'same source' }
  });
  const working = composeObservationWorkingSet({ receipts: [read('r1', 1), read('r2', 2)], workspaceRevision: 2 });
  assert.equal(working.radar.repeatedIdenticalReads, 1);
  assert.equal(working.retained.length, 1);
  assert.equal(working.retained[0].receiptId, 'r2');
  assert.match(formatObservationWorkingSet(working), /repeated identical read/);
});

test('github observations bind to repository identity and become stale after a commit change', () => {
  const first = {
    id: 'g1', seq: 1, kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' },
    output: {
      repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40), path: 'src/core/agent-loop.mjs',
      content: 'export async function runAgent', sourceRead: true, startLine: 1
    }
  };
  const later = {
    ...first, id: 'g2', seq: 2,
    output: { ...first.output, commitSha: 'd'.repeat(40), content: 'changed' }
  };
  const working = composeObservationWorkingSet({ receipts: [first, later] });
  assert.equal(working.identity.repository, 'Neuralwiz/nyaninja');
  assert.equal(working.identity.commitSha, 'd'.repeat(40));
  assert.equal(working.retained.length, 1);
  assert.equal(working.retained[0].receiptId, 'g2');
  assert.equal(working.invalidated[0].staleReason, 'commit_changed');
});

test('github observations become stale when the same commit path later reports a different content hash', () => {
  const first = {
    id: 'g1', seq: 1, kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' },
    output: {
      repository: 'Neuralwiz/nyaninja', commitSha: 'c'.repeat(40), path: 'src/core/agent-loop.mjs',
      content: 'export async function runAgent', sourceRead: true, startLine: 1, contentSha256: 'a'.repeat(64)
    }
  };
  const later = {
    ...first, id: 'g2', seq: 2,
    output: { ...first.output, content: 'changed', contentSha256: 'b'.repeat(64) }
  };
  const working = composeObservationWorkingSet({ receipts: [first, later] });
  assert.equal(working.retained.length, 0);
  assert.equal(working.invalidated.every(item => item.staleReason === 'source_hash_conflict'), true);
  assert.ok(working.knowledgeGaps.includes('source_hash_conflict'));
});

test('checkout receipts bind repository identity and Beacon gaps without inventing proof', () => {
  const working = composeObservationWorkingSet({
    receipts: [
      { id: 'd1', seq: 1, kind: 'tool', name: 'github_diagnose_source', status: 'ok', output: { repository: 'Neuralwiz/nyaninja', commitSha: 'e'.repeat(40) } },
      { id: 'c1', seq: 2, kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { repository: 'Neuralwiz/nyaninja', commitSha: 'e'.repeat(40), shallow: true, dirtyFiles: 0 } }
    ]
  });
  assert.equal(working.identity.repository, 'Neuralwiz/nyaninja');
  assert.equal(working.identity.commitSha, 'e'.repeat(40));
  assert.ok(working.knowledgeGaps.includes('checkout_history_shallow'));
  const snapshot = composeMissionIntelligence({
    receipts: [
      { id: 'w1', seq: 1, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' } }
    ]
  });
  assert.equal(snapshot.execute.nextAction, 'verify');
  assert.equal(snapshot.authority.claimsSuccess, false);
});

test('empty working sets stay off simple turns', () => {
  const snapshot = composeMissionIntelligence({ receipts: [] });
  assert.equal(formatObservationWorkingSet(snapshot.observations), null);
  assert.doesNotMatch(formatMissionIntelligence(snapshot), /OBSERVATION WORKING SET/);
});

test('mission intelligence carries the working set without granting authority', () => {
  const receipts = [{
    id: 'r9', seq: 9, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/route-segment.mjs' },
    output: { path: 'src/route-segment.mjs', sha256: sha, content: 'normalizeRouteSegment', workspaceRevision: 1 }
  }, {
    id: 'r10', seq: 10, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/route-segment.mjs' },
    output: { path: 'src/route-segment.mjs', sha256: sha, content: 'normalizeRouteSegment', workspaceRevision: 1 }
  }];
  const snapshot = composeMissionIntelligence({ receipts, workspaceRevision: 1 });
  assert.equal(snapshot.execute.nextAction, 'reuse_observations');
  assert.equal(snapshot.authority.authorizesTools, false);
  assert.equal(snapshot.observations.radar.repeatedIdenticalReads, 1);
  assert.match(formatMissionIntelligence(snapshot), /OBSERVATION WORKING SET/);
  assert.match(formatMissionIntelligence(snapshot), /reuse_observations|still valid/);

  const brief = missionBrief(createMissionMemory({ goal: 'Repair route segment' }), receipts, {
    step: 4, maxSteps: 12, toolCalls: 3, maxToolCalls: 20, elapsedMs: 1000
  });
  assert.match(brief, /OBSERVATION WORKING SET/);
  assert.match(brief, /src\/route-segment.mjs/);
});

test('a compacted brief keeps revision-bound prior-run observations', () => {
  const priorReceipts = [{
    id: 'old:r1', priorRunId: 'old', historical: true, kind: 'tool', name: 'workspace_read_file', status: 'ok',
    input: { path: 'src/cause.mjs' },
    output: { path: 'src/cause.mjs', sha256: sha, content: 'broken', workspaceRevision: 2 }
  }];
  const current = missionBrief(createMissionMemory({ goal: 'Repair cause' }), [], {
    step: 1, maxSteps: 8, toolCalls: 0, maxToolCalls: 10, elapsedMs: 20,
    priorReceipts, workspaceRevision: 2
  });
  assert.match(current, /src\/cause.mjs/);
  assert.match(current, /historical/);

  const stale = missionBrief(createMissionMemory({ goal: 'Repair cause' }), [], {
    step: 1, maxSteps: 8, toolCalls: 0, maxToolCalls: 10, elapsedMs: 20,
    priorReceipts, workspaceRevision: 3
  });
  assert.match(stale, /workspace_revision_changed/);
  assert.match(stale, /\(none still valid\)/);
});

test('prior verified lessons stay historical evidence and do not claim current success', () => {
  const snapshot = composeMissionIntelligence({
    receipts: [],
    priorVerifiedLessons: [{
      kind: 'lesson',
      text: 'Verifierat uppdrag: oberoende kontroll godkänd.',
      metadata: {
        schema: 'nyaninja/verified-experience-memory/v1',
        verificationStatus: 'passed',
        independentVerifier: true,
        conclusion: 'Verifierat uppdrag: oberoende kontroll godkänd.',
        resultDigest: 'b'.repeat(64)
      }
    }]
  });
  assert.equal(snapshot.learn.status, 'prior_verified_lesson_available');
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.match(formatMissionIntelligence(snapshot), /Prior verified lessons/);
  assert.match(formatMissionIntelligence(snapshot), /historical evidence/);
});

 test('a fresh check after a historical write is ordered by receipt position, not local sequence', () => {
  const write = {id:'old:r90',seq:90,historical:true,priorRunId:'old',kind:'tool',name:'workspace_write_file',status:'ok',input:{path:'src/a.mjs'},output:{path:'src/a.mjs',sha256:sha}};
  const check = {id:'r1',seq:1,kind:'tool',name:'run_tests',status:'ok',output:{exitCode:0}};
  assert.ok(composeObservationWorkingSet({receipts:[write]}).knowledgeGaps.includes('check_missing_after_write'));
  assert.ok(!composeObservationWorkingSet({receipts:[write,check]}).knowledgeGaps.includes('check_missing_after_write'));
  assert.ok(composeObservationWorkingSet({receipts:[{...check,historical:true},{...write,historical:false}]}).knowledgeGaps.includes('check_missing_after_write'));
});

import { composeComputerKnowledge } from '../src/core/computer-working-set.mjs';

test('authentication retry budget counts actions within the current domain and resets after sign-in', () => {
  const obs = (name, domain, state = 'needs_sign_in') => ({kind:'tool',name,status:'ok',output:{authState:{domain,state,requiresTakeover:state !== 'signed_in'}}});
  const attempts = Array.from({length:3}, () => obs('browser_act','a.example'));
  assert.equal(composeComputerKnowledge({receipts:attempts}).escalation.step,'anti_loop_stop');
  assert.notEqual(composeComputerKnowledge({receipts:[...attempts,obs('browser_snapshot','b.example')]}).escalation.step,'anti_loop_stop');
  assert.notEqual(composeComputerKnowledge({receipts:[...attempts,obs('browser_snapshot','a.example','signed_in'),obs('browser_snapshot','a.example')]}).escalation.step,'anti_loop_stop');
  assert.notEqual(composeComputerKnowledge({receipts:Array.from({length:5},()=>obs('browser_snapshot','a.example'))}).escalation.step,'anti_loop_stop');
});
