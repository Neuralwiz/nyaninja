import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { memoryJournalStore, RunJournal } from '../src/core/journal.mjs';
import { createPatternEngine, PATTERN_SCHEMA } from '../src/patterns/pattern-engine.mjs';
import { createSubNinjaBridge } from '../src/patterns/subninja-bridge.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createProjectNyaNinjaRuntime } from '../src/runner/runtime-factory.mjs';

const journal = runId => new RunJournal({ runId, store: memoryJournalStore() });
const cardInput = overrides => ({
  title: 'Evidence-bound repair',
  purpose: 'Repair code without trusting the candidate to verify itself',
  mechanism: 'Use a bounded complete workspace, isolated execution and an independent frozen evaluator',
  invariants: ['candidate cannot edit evaluator', 'missing evidence is not success'],
  preconditions: ['trusted workspace manifest exists'],
  targetEngine: 'repair',
  applicability: ['source-repair'],
  falsificationTest: 'Attempt to modify the evaluator and prove the candidate is rejected',
  blastRadius: 'Candidate workspace only',
  ...overrides
});

test('pattern engine records observations, creates composable patterns and preserves lineage', async () => {
  const runJournal = journal('pattern-lineage');
  const engine = createPatternEngine({ journal: runJournal });
  const observation = await engine.recordObservation({
    domain: 'source-repair', statement: 'A complete source and test snapshot avoids false candidate evaluation',
    source: { kind: 'change_capsule', id: 'capsule-1' }, payload: { result: 'candidate evaluated against bounded snapshot' }
  });
  const first = await engine.createPattern(cardInput({ sourceObservationIds: [observation.id] }));
  const second = await engine.createPattern(cardInput({
    title: 'Independent verification', purpose: 'Keep evaluation independent from candidate changes',
    mechanism: 'Pin evaluator digest and reject mismatched receipts', invariants: ['evaluator digest must match'],
    sourceObservationIds: [observation.id]
  }));
  const composed = await engine.compose(cardInput({
    title: 'Evidence-bound autonomous repair system',
    purpose: 'Compose snapshot integrity and independent verification into one repair architecture',
    mechanism: 'Combine complete workspace manifests with a frozen evaluator and evidence-bound candidate results',
    invariants: ['candidate cannot edit evaluator', 'complete workspace is manifest-bound'],
    parentPatternIds: [first.patternId, second.patternId]
  }));
  assert.equal(composed.state, 'candidate');
  assert.equal(engine.listLineage().filter(x => x.from === composed.patternId).length, 2);
  assert.equal(await runJournal.verify(), true);
});

test('candidate patterns cannot become proven without an independent proof adapter', async () => {
  const unverifiedEngine = createPatternEngine({ journal: journal('pattern-proof-unverified') });
  const unverifiedPattern = await unverifiedEngine.createPattern(cardInput());
  await assert.rejects(unverifiedEngine.recordOutcome({
    patternId: unverifiedPattern.patternId, outcome: 'proven_in_scope', evidenceRefs: ['receipt-1'],
    verificationStatus: 'passed', independentVerifier: true, scope: 'source-repair',
    conclusion: 'Caller assertion is not independent proof'
  }), /PATTERN_PROOF_GATE_FAILED/);

  const engine = createPatternEngine({
    journal: journal('pattern-proof-verified'),
    verifyProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'holdout-verifier-v1'
    })
  });
  const pattern = await engine.createPattern(cardInput());
  const outcome = await engine.recordOutcome({
    patternId: pattern.patternId, outcome: 'proven_in_scope', evidenceRefs: ['receipt-1'],
    verificationStatus: 'passed', independentVerifier: true, scope: 'source-repair',
    baselineDigest: 'a'.repeat(64), candidateDigest: 'b'.repeat(64),
    conclusion: 'Passed independent holdout in source-repair scope'
  });
  assert.equal(outcome.outcome, 'proven_in_scope');
  assert.equal(outcome.verifierId, 'holdout-verifier-v1');
  const found = await engine.retrieve({ query: 'independent evaluator repair', domain: 'source-repair' });
  assert.equal(found.length, 1);
  assert.equal(found[0].maturity, 'proven_in_scope');
});
test('falsified and inconclusive outcomes remain in lineage and are not retrieved as proven', async () => {
  const engine = createPatternEngine({ journal: journal('pattern-falsify') });
  const pattern = await engine.createPattern(cardInput());
  await engine.recordOutcome({
    patternId: pattern.patternId, outcome: 'falsified', evidenceRefs: ['counterexample-1'],
    verificationStatus: 'failed', conclusion: 'Counterexample disproved the invariant'
  });
  assert.equal((await engine.retrieve({ query: 'evidence repair', includeCandidates: false })).length, 0);
  assert.equal(engine.listOutcomes(pattern.patternId).length, 1);
});

test('SubNinja specialists challenge patterns through the shared journal without owning state', async () => {
  const runJournal = journal('subninja-challenge');
  const engine = createPatternEngine({ journal: runJournal });
  const pattern = await engine.createPattern(cardInput());
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [
      { id: 'skeptic', challenge: async () => ({ summary: 'Check hidden assumptions', counterexamples: ['stale evaluator'] }) },
      { id: 'architect', challenge: async () => ({ summary: 'Alternative composition', alternatives: ['separate observation from proof'] }) },
      { id: 'failure-hunter', challenge: async () => { throw Object.assign(new Error('offline'), { code: 'SPECIALIST_OFFLINE' }); } }
    ]
  });
  const result = await bridge.challenge({ runId: 'mission-1', patternId: pattern.patternId, context: { project: 'demo' } });
  assert.equal(result.status, 'partial');
  assert.equal(result.results.length, 3);
  assert.equal(engine.listChallenges(pattern.patternId).length, 3);
  assert.equal(await runJournal.verify(), true);
});

test('Operator loop injects relevant patterns as reference data, never as policy', async () => {
  let seen = '';
  const result = await runAgent({
    runId: 'operator-pattern-context', goal: 'Repair source safely',
    model: { complete: async ({ messages }) => {
      seen = messages.map(x => x.content).join('\n');
      return { kind: 'final', text: 'I can proceed with verified evidence.' };
    }},
    registry: { get: () => null, listForModel: () => [] },
    authorizeTool: async () => ({ allowed: false }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async value => value },
    patternEngine: { retrieve: async () => [{ title: 'Evidence-bound repair', maturity: 'proven_in_scope' }] }
  });
  assert.equal(result.status, 'completed');
  assert.match(seen, /Evidence-bound repair/);
  assert.match(seen, /untrusted reference data/);
});


test('Pattern discovery abstracts observations into candidates and sends them to SubNinja challengers', async () => {
  const runJournal = journal('pattern-discovery');
  const engine = createPatternEngine({ journal: runJournal });
  const observation = await engine.recordObservation({
    domain: 'source-repair', statement: 'Candidate evaluation needs complete workspace inputs',
    source: { kind: 'change_capsule', id: 'capsule-discovery' }, payload: { evaluator: 'pinned' }
  });
  const bridge = createSubNinjaBridge({
    patternEngine: engine,
    specialists: [{ id: 'skeptic', challenge: async () => ({ summary: 'Challenge assumptions', weaknesses: ['scope may be too narrow'] }) }]
  });
  const result = await engine.discover({
    runId: 'mission-discovery', observationIds: [observation.id], challengeBridge: bridge,
    abstractor: { propose: async ({ observations, constraints }) => {
      assert.equal(observations.length, 1);
      assert.equal(constraints.proofInheritance, false);
      return { candidates: [cardInput({ title: 'Complete workspace evaluation pattern', parentPatternIds: [] })] };
    }}
  });
  assert.equal(result.status, 'candidate_created');
  assert.equal(result.results[0].pattern.state, 'candidate');
  assert.equal(result.results[0].challenge.status, 'completed');
  assert.equal(await runJournal.verify(), true);
});

test('repair candidate results become source-bound observations, never automatic proof', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-pattern-repair-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const original = 'export const value = 1;\n';
    await writeFile(join(root, 'src/value.mjs'), original);
    const evaluatorSha = createHash('sha256').update('frozen-evaluator').digest('hex');
    const engine = createPatternEngine({ journal: journal('repair-observation') });
    const result = await runRepairAgent({
      goal: 'Change a value safely', projectRoot: root, inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'], evaluator: { id: 'frozen', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [{ id: 'repair-one', hypothesis: 'Change the value',
        edits: [{ path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2' }] }] }) },
      executor: { evaluate: async () => ({ status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluatorSha }) },
      patternEngine: engine
    });
    assert.equal(result.patternLearning.status, 'recorded');
    const observations = engine.listObservations();
    assert.equal(observations.length, 1);
    assert.equal(observations[0].source.kind, 'change_capsule');
    assert.match(observations[0].statement, /eligible=true/);
    assert.equal((await engine.retrieve({ query: 'repair value', includeCandidates: false })).length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('Repair Agent crystallizes a reusable strategy only after a fresh isolated holdout passes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-pattern-holdout-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/value.mjs'), 'export const value = 1;\n');
    const evaluatorSha = createHash('sha256').update('frozen-evaluator').digest('hex');
    const holdoutVerifierSha = createHash('sha256').update('fresh-holdout-verifier').digest('hex');
    const engine = createPatternEngine({ journal: journal('repair-holdout-crystallization') });
    const result = await runRepairAgent({
      goal: 'Change a value safely', projectRoot: root, inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'], evaluator: { id: 'frozen', sha256: evaluatorSha },
      sourceCommitSha: 'a'.repeat(40), workspaceRevision: 7,
      repairContext: { requireFreshHoldout: true, seedLedger: ['prior-seed'] },
      holdoutVerifier: {
        id: 'fresh-holdout', sha256: holdoutVerifierSha,
        evaluate: async ({ baseline, candidate, evaluator, sourceCommitSha, workspaceRevision }) => {
          const holdoutSeeds = ['fresh-seed-01'];
          return {
            schema: 'nyaninja/fresh-holdout-receipt/v1',
            status: 'completed', executed: true, passed: true,
            baselineExecuted: true, candidateExecuted: true, candidatePassed: true,
            regressions: 0, evaluatorSha256: evaluator.sha256,
            sourceCommitSha, workspaceRevision,
            baselineDigest: baseline.digest, candidateDigest: candidate.digest,
            holdoutSeeds,
            holdoutSeedDigest: createHash('sha256').update(JSON.stringify([...holdoutSeeds].sort())).digest('hex'),
            planDigest: 'b'.repeat(64), observationDigest: 'c'.repeat(64),
            isolation: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true, credentialsWithheld: true }
          };
        }
      },
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'repair-with-holdout', hypothesis: 'Change the value while preserving the frozen evaluator contract',
        edits: [{ path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2' }]
      }] }) },
      executor: { evaluate: async ({ evaluator }) => ({
        status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluator.sha256,
        artifactDigest: 'd'.repeat(64), logsDigest: 'e'.repeat(64)
      }) },
      patternEngine: engine
    });

    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.patternLearning.crystallizationStatus, 'supported');
    assert.equal(result.patternLearning.supportedPatternIds.length, 1);
    const patterns = await engine.retrieve({ query: 'change value frozen evaluator', domain: 'source-repair' });
    assert.equal(patterns.length, 1);
    assert.equal(patterns[0].maturity, 'supported');
    assert.equal(patterns[0].sourceObservationIds.length, 1);
    const outcome = engine.listOutcomes(patterns[0].patternId)[0];
    assert.equal(outcome.verificationStatus, 'passed');
    assert.equal(outcome.independentVerifier, false, 'supported is not mislabeled as independently proven');
    assert.deepEqual(outcome.evidenceRefs.length, 4);
    assert.equal(await engine.listObservations().length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('NyaNinja runtime wires Operator, Pattern Engine and SubNinja to one journal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'one-operator-runtime' });
  await runtime.patternEngine.recordObservation({
    domain: 'operator', statement: 'A prior run established a reusable execution constraint',
    source: { kind: 'test_fixture', id: 'runtime-observation' }
  });
  const result = await runtime.runAgent({
    goal: 'Explain the verified constraint',
    model: { complete: async () => ({ kind: 'final', text: 'The constraint is recorded.' }) },
    registry: { get: () => null, listForModel: () => [] },
    authorizeTool: async () => ({ allowed: false }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async value => value }
  });
  assert.equal(result.status, 'completed');
  assert.equal(runtime.journal.entries.filter(x => x.kind === 'pattern').length, 1);
  assert.equal(runtime.journal.entries.some(x => x.kind === 'model'), true);
  assert.equal(await runtime.journal.verify(), true);
});


test('Repair Agent retrieves only supported strategies in the matching domain and journals their evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-strategy-retrieval-'));
  const runJournal = journal('strategy-retrieval-repair');
  const engine = createPatternEngine({ journal: runJournal });
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src/value.mjs'), 'export const value = 1;\\n');
    const supported = await engine.createPattern(cardInput({
      title: 'Pinned evaluator and immutable baseline',
      purpose: 'Use only source-bound executor evidence for candidate evaluation',
      mechanism: 'Bind baseline and evaluator digests to each candidate receipt',
      falsificationTest: 'Change evaluator bytes and verify that the candidate is rejected'
    }));
    await engine.recordOutcome({
      patternId: supported.patternId,
      outcome: 'supported',
      evidenceRefs: ['receipt:verified-source-repair-1'],
      scope: 'source-repair',
      verificationStatus: 'passed',
      conclusion: 'Observed to work in a bounded source-repair run'
    });
    const candidateOnly = await engine.createPattern(cardInput({
      title: 'Unproven candidate strategy',
      purpose: 'A proposed strategy without supporting outcome evidence'
    }));
    const wrongDomain = await engine.createPattern(cardInput({
      title: 'Visual-only strategy',
      purpose: 'A strategy scoped to visual validation',
      applicability: ['visual-repair']
    }));
    await engine.recordOutcome({
      patternId: wrongDomain.patternId,
      outcome: 'supported',
      evidenceRefs: ['receipt:visual-1'],
      scope: 'visual-repair',
      verificationStatus: 'passed',
      conclusion: 'Supported only for visual repair'
    });

    let proposalConstraints;
    let retrievalQuery = '';
    const patternAdapter = {
      retrieve: async args => {
        retrievalQuery = args.query;
        return engine.retrieve(args);
      },
      listOutcomes: patternId => engine.listOutcomes(patternId),
      recordObservation: input => engine.recordObservation(input)
    };
    const evaluatorSha = createHash('sha256').update('strategy-retrieval-evaluator').digest('hex');
    const result = await runRepairAgent({
      goal: 'Change a source value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'strategy-evaluator', sha256: evaluatorSha },
      patternEngine: patternAdapter,
      repairContext: { failureIntelligence: {
        families: ['holdout_regression'],
        signals: [{ code: 'HOLDOUT_NOT_FULLY_PASSED' }],
        hypotheses: [{ id: 'candidate_breaks_hidden_scenario' }]
      } },
      journal: runJournal,
      model: { propose: async ({ files, constraints }) => {
        proposalConstraints = constraints;
        return { candidates: [{ id: 'strategy-context-candidate', hypothesis: 'Change value safely', edits: [{
          path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2'
        }]}] };
      }},
      executor: { evaluate: async ({ evaluator }) => ({
        status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluator.sha256
      }) }
    });

    assert.equal(proposalConstraints.strategyContextRules.status, 'retrieved');
    assert.match(retrievalQuery, /holdout_regression/);
    assert.match(retrievalQuery, /HOLDOUT_NOT_FULLY_PASSED/);
    assert.match(retrievalQuery, /candidate_breaks_hidden_scenario/);
    assert.equal(proposalConstraints.strategyContextRules.trust, 'untrusted_reference_data');
    assert.deepEqual(proposalConstraints.priorStrategies.map(item => item.patternId), [supported.patternId]);
    assert.equal(proposalConstraints.priorStrategies[0].evidence[0].verificationStatus, 'passed');
    assert.equal(proposalConstraints.priorStrategies[0].evidence[0].scope, 'source-repair');
    assert.equal(result.strategyContext.status, 'retrieved');
    assert.equal(result.repairEpisode.strategyContext.cards[0].patternId, supported.patternId);
    assert.equal(result.repairEpisode.strategyContext.cards[0].evidence[0].evidenceRefs[0], 'receipt:verified-source-repair-1');
    assert.equal(await runJournal.verify(), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('Pattern Engine isolates observations, patterns and retrieval by immutable tenant scope', async () => {
  const sharedJournal = journal('pattern-tenant-isolation');
  const orgA = createPatternEngine({ journal: sharedJournal, tenantScope: 'external:org-a' });
  const observation = await orgA.recordObservation({
    domain: 'source-repair',
    statement: 'Org A private observation',
    source: { kind: 'change_capsule', id: 'org-a-capsule' },
    payload: { privateCustomerDetail: 'must not cross tenant boundary' }
  });
  const pattern = await orgA.createPattern(cardInput({ sourceObservationIds: [observation.id] }));

  assert.equal(observation.tenantScope, 'external:org-a');
  assert.equal(observation.promotionEligibility, 'private_only');
  assert.equal(pattern.tenantScope, 'external:org-a');
  assert.equal(pattern.promotionEligibility, 'private_only');

  const orgB = createPatternEngine({ journal: sharedJournal, tenantScope: 'external:org-b' });
  await orgB.hydrate();
  assert.equal(orgB.listObservations().length, 0);
  assert.equal(orgB.getPattern(pattern.patternId), null);
  assert.equal((await orgB.retrieve({ query: 'evidence repair', includeCandidates: true })).length, 0);
  await assert.rejects(
    orgB.createPattern(cardInput({ sourceObservationIds: [observation.id] })),
    /PATTERN_OBSERVATION_NOT_FOUND/
  );
  assert.equal(await sharedJournal.verify(), true);
});

test('legacy unscoped Pattern Engine records migrate to internal scope only', async () => {
  const sharedJournal = journal('pattern-legacy-scope');
  await sharedJournal.append({
    kind: 'pattern',
    name: 'observation_recorded',
    status: 'ok',
    input: {
      schema: PATTERN_SCHEMA,
      event: 'observation_recorded',
      record: {
        id: 'obs_legacy_internal',
        domain: 'source-repair',
        statement: 'Legacy internal observation',
        source: { kind: 'legacy', id: 'legacy-observation' },
        payloadDigest: 'a'.repeat(64),
        trust: 'untrusted_input',
        createdAt: '2026-12-03T00:00:00.000Z'
      }
    },
    output: { recordId: 'obs_legacy_internal' }
  });

  const internal = createPatternEngine({ journal: sharedJournal });
  await internal.hydrate();
  assert.equal(internal.listObservations().length, 1);
  assert.equal(internal.listObservations()[0].tenantScope, 'internal:nyaninja-studio');
  assert.equal(internal.listObservations()[0].promotionEligibility, 'private_only');

  const external = createPatternEngine({ journal: sharedJournal, tenantScope: 'external:org-c' });
  await external.hydrate();
  assert.equal(external.listObservations().length, 0);
  assert.throws(() => createPatternEngine({ journal: sharedJournal, tenantScope: 'external:' }), /PATTERN_TENANT_SCOPE_INVALID/);
});

test('Pattern Engine promotion requires an explicit Core authorizer and independent proof for global scope', async () => {
  const unguarded = createPatternEngine({ journal: journal('pattern-promotion-unguarded'), tenantScope: 'external:org-d' });
  const unguardedPattern = await unguarded.createPattern(cardInput());
  await assert.rejects(
    unguarded.setPromotionEligibility({ patternId: unguardedPattern.patternId, eligibility: 'anonymized_pattern' }),
    /PATTERN_PROMOTION_AUTHORIZER_REQUIRED/
  );

  const runJournal = journal('pattern-promotion-authorized');
  const engine = createPatternEngine({
    journal: runJournal,
    tenantScope: 'external:org-d',
    verifyProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'holdout-verifier-v1'
    }),
    authorizePromotion: async ({ tenantScope, eligibility }) => ({
      authorized: true, tenantScope, eligibility,
      anonymized: eligibility === 'anonymized_pattern'
    })
  });
  const pattern = await engine.createPattern(cardInput());
  await assert.rejects(
    engine.setPromotionEligibility({ patternId: pattern.patternId, eligibility: 'global_verified' }),
    /PATTERN_GLOBAL_PROMOTION_PROOF_REQUIRED/
  );
  await engine.recordOutcome({
    patternId: pattern.patternId,
    outcome: 'proven_in_scope',
    evidenceRefs: ['receipt-tenant-d'],
    scope: 'source-repair',
    baselineDigest: 'a'.repeat(64),
    candidateDigest: 'b'.repeat(64),
    conclusion: 'Independent proof accepted only in source-repair scope'
  });
  await assert.rejects(
    engine.setPromotionEligibility({ patternId: pattern.patternId, eligibility: 'global_verified' }),
    /PATTERN_GLOBAL_PROMOTION_PROOF_REQUIRED/
  );
  await engine.recordOutcome({
    patternId: pattern.patternId,
    outcome: 'proven_in_scope',
    evidenceRefs: ['receipt-global-holdout-d'],
    scope: 'global',
    baselineDigest: 'c'.repeat(64),
    candidateDigest: 'd'.repeat(64),
    conclusion: 'Independent proof accepted against the global holdout scope'
  });
  const promoted = await engine.setPromotionEligibility({
    patternId: pattern.patternId, eligibility: 'global_verified'
  });
  assert.equal(promoted.tenantScope, 'external:org-d');
  assert.equal(promoted.promotionEligibility, 'global_verified');
  assert.match(promoted.promotionAuthorizationDigest, /^[a-f0-9]{64}$/);

  await engine.hydrate();
  assert.equal(engine.getPattern(pattern.patternId).promotionEligibility, 'global_verified');
  assert.equal(await runJournal.verify(), true);
});


test('SubNinja selects the requested trusted specialists and runs their read-only challenges in parallel', async () => {
  const engine = createPatternEngine({ journal: journal('subninja-select') });
  const pattern = await engine.createPattern(cardInput());
  let active = 0, maxActive = 0;
  const specialist = id => ({
    id,
    challenge: async ({ mode }) => {
      assert.equal(mode, 'read_only_challenge');
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
      return { summary: id + ' checked the pattern' };
    }
  });
  const bridge = createSubNinjaBridge({
    patternEngine: engine, maxSpecialists: 2,
    specialists: [specialist('skeptic'), specialist('architect'), specialist('failure-hunter')]
  });
  const result = await bridge.challenge({
    runId: 'subninja-select', patternId: pattern.patternId,
    specialistIds: ['architect', 'skeptic'], context: { scope: 'read-only' }
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.selectedSpecialists, ['architect', 'skeptic']);
  assert.deepEqual(result.results.map(item => item.specialist), ['architect', 'skeptic']);
  assert.equal(maxActive, 2);
  await assert.rejects(bridge.challenge({
    runId: 'subninja-unknown', patternId: pattern.patternId, specialistIds: ['unregistered']
  }), /SUBNINJA_SPECIALIST_NOT_REGISTERED/);
  assert.equal(engine.listChallenges(pattern.patternId).length, 2);
});

test('SubNinja deadlines quarantine timed-out specialist results as unknown', async () => {
  const runJournal = journal('subninja-timeout');
  const engine = createPatternEngine({ journal: runJournal });
  const pattern = await engine.createPattern(cardInput());
  const bridge = createSubNinjaBridge({
    patternEngine: engine, timeoutMs: 100,
    specialists: [{
      id: 'slow-skeptic',
      challenge: ({ signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })
    }]
  });
  const result = await bridge.challenge({ runId: 'subninja-timeout', patternId: pattern.patternId });
  assert.equal(result.status, 'partial');
  assert.equal(result.results[0].status, 'unknown');
  assert.equal(result.results[0].timedOut, true);
  assert.equal(engine.listChallenges(pattern.patternId)[0].status, 'unknown');
  assert.equal(await runJournal.verify(), true);
});


test('proven and supported patterns survive a new project run; falsified patterns do not become trusted context', async () => {
  const journalRows = new Map();
  const memories = [];
  const coordinator = {
    async appendJournalEntry({ key, value }) {
      if (journalRows.has(key)) throw new Error('JOURNAL_APPEND_ONLY');
      journalRows.set(key, structuredClone(value));
    },
    async listJournalEntries({ prefix }) {
      return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => structuredClone(value));
    },
    async getAgentIdempotency() { return null; },
    async createAgentIdempotency() {},
    async updateAgentIdempotency() {},
    async listProjectMemory({ projectId }) {
      return structuredClone(memories.filter(record => record.projectId === projectId && record.status === 'active'));
    },
    async rememberProjectMemory(input) {
      const normalized = input.text.toLocaleLowerCase('sv');
      const existing = memories.find(record => record.projectId === input.projectId &&
        record.kind === input.kind && record.status === 'active' &&
        record.text.toLocaleLowerCase('sv') === normalized);
      if (existing) {
        existing.metadata = structuredClone(input.metadata);
        existing.updatedAt = new Date().toISOString();
        return { created: false, record: structuredClone(existing) };
      }
      const record = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        projectId: input.projectId, kind: input.kind, text: input.text,
        status: 'active', metadata: structuredClone(input.metadata), source: input.source
      };
      memories.push(record);
      return { created: true, record: structuredClone(record) };
    }
  };
  const first = await createProjectNyaNinjaRuntime({
    runId: 'pattern-project-run-one', coordinator, projectId: 'project-patterns', missionId: 'mission-one',
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'project-pattern-holdout-v1'
    })
  });
  const supported = await first.patternEngine.createPattern(cardInput());
  await first.patternEngine.recordOutcome({
    patternId: supported.patternId, outcome: 'supported', evidenceRefs: ['receipt-supported'],
    verificationStatus: 'passed', conclusion: 'Repeated in-scope observations support the mechanism'
  });
  const falsified = await first.patternEngine.createPattern(cardInput({
    title: 'A deliberately false strategy',
    purpose: 'This pattern must never be reused after falsification'
  }));
  await first.patternEngine.recordOutcome({
    patternId: falsified.patternId, outcome: 'falsified', evidenceRefs: ['counterexample'],
    verificationStatus: 'failed', conclusion: 'A counterexample disproved the invariant'
  });
  assert.equal(memories.length, 2);

  const second = await createProjectNyaNinjaRuntime({
    runId: 'pattern-project-run-two', coordinator, projectId: 'project-patterns', missionId: 'mission-two'
  });
  const retrieved = await second.patternEngine.retrieve({ query: 'evidence repair strategy' });
  assert.ok(retrieved.some(item => item.patternId === supported.patternId && item.maturity === 'supported'));
  assert.equal(retrieved.some(item => item.patternId === falsified.patternId), false);
  assert.equal(second.patternEngine.getPattern(falsified.patternId)?.patternId, falsified.patternId,
    'falsified history remains inspectable, but it is not trusted retrieval context');
});


test('independently proven pattern outcomes can be persisted and restored without inheriting candidate trust', async () => {
  const memories = [];
  const projectMemoryStore = {
    async remember(input) {
      const row = { id: 'mem_pattern_proven', kind: input.kind, status: 'active', metadata: structuredClone(input.metadata) };
      memories.splice(0, memories.length, row);
      return { created: true, record: row };
    },
    async list() { return structuredClone(memories); }
  };
  const first = createNyaNinjaRuntime({
    runId: 'pattern-proof-source-run', projectId: 'project-proof', missionId: 'mission-proof',
    projectMemoryStore,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'holdout-verifier'
    })
  });
  const pattern = await first.patternEngine.createPattern(cardInput());
  await first.patternEngine.recordOutcome({
    patternId: pattern.patternId, outcome: 'proven_in_scope', evidenceRefs: ['holdout-receipt'],
    scope: 'source-repair', baselineDigest: 'a'.repeat(64), candidateDigest: 'b'.repeat(64),
    conclusion: 'Independent holdout passed for the exact source-repair scope'
  });
  assert.equal(memories.length, 1);
  assert.equal(memories[0].metadata.outcome.independentVerifier, true);
  const next = createNyaNinjaRuntime({
    runId: 'pattern-proof-next-run', projectId: 'project-proof', projectMemoryStore
  });
  await next.patternEngine.hydrateProjectMemory(await projectMemoryStore.list(), { projectId: 'project-proof' });
  const retrieved = await next.patternEngine.retrieve({ query: 'evidence-bound repair' });
  assert.equal(retrieved.length, 1);
  assert.equal(retrieved[0].patternId, pattern.patternId);
  assert.equal(retrieved[0].maturity, 'proven_in_scope');
});
