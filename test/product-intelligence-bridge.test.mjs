import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import { runMissionIntelligenceCycle } from '../src/core/mission-intelligence-cycle.mjs';
import { rememberProductStrategy } from '../src/reality/adaptive-product-intelligence.mjs';
import { planProductExperiments } from '../src/reality/adaptive-product-intelligence.mjs';
import { journalProductKnowledgeGaps } from '../src/reality/product-intelligence-bridge.mjs';

const failedReality = {
  status: 'failed',
  reasons: ['INVARIANT_FAILED:user_isolation'],
  proven: ['create'],
  unproven: ['user_isolation'],
  requested: ['create', 'user_isolation'],
  artifactDigest: 'a'.repeat(64),
  observations: { flowsObserved: true },
  knowledgeGaps: [{
    id: 'gap_user_isolation',
    invariant: 'user_isolation',
    question: 'Which mechanism makes invariant user_isolation fail on this product?',
    reason: 'A source-linked observation contradicted the invariant.',
    requiredEvidence: ['second-user observation'],
    priority: 4
  }]
};

test('a product competence gap wakes the existing pulse and hydrates research memory', async () => {
  const journal = new RunJournal({
    runId: 'product-gap-1', missionId: 'mission-product', projectId: 'project-product'
  });
  const journaled = await journalProductKnowledgeGaps({
    journal, productReality: failedReality, question: 'Can user isolation be verified?'
  });
  assert.equal(journaled.status, 'failed');
  assert.equal(journaled.gapCount, 1);
  await consolidateMissionExperience({ journal });
  const pulse = await runMissionIntelligencePulse({
    journal, missionId: 'mission-product', projectId: 'project-product'
  });
  assert.equal(pulse.status, 'completed');
  assert.equal(pulse.modelCalls, 0);
  assert.equal(pulse.promotionPerformed, false);
  assert.equal(pulse.nextQuestionId, 'product-user_isolation');
  const cycle = await runMissionIntelligenceCycle({
    journal,
    missionId: 'mission-product',
    projectId: 'project-product',
    cycleId: 'cycle-product-gap',
    question: 'Which mechanism makes invariant user_isolation fail on this product?',
    budget: { maxCostUnits: 1, maxExperiments: 1 },
    maxModelCalls: 0
  });
  assert.equal(cycle.status, 'completed');
  assert.ok(journal.entries.some(entry =>
    entry.name === 'mission_research_independent_verify' && entry.status === 'ok'));
  const checkpoint = journal.entries.filter(entry => entry.name === 'intelligence.cycle_checkpoint').at(-1);
  assert.ok(checkpoint?.output?.hydrationSha256);
});

test('a verified product strategy is restored for a later mission in the same scope', async () => {
  const store = memoryJournalStore();
  const memory = [];
  const journal = new RunJournal({ runId: 'product-learn-1', store });
  const engine = createPatternEngine({
    journal,
    persistPattern: async record => { memory.push({
      kind: 'lesson', status: 'active',
      metadata: {
        schema: 'nyaninja/pattern-memory/v1',
        projectId: 'a'.repeat(32),
        pattern: record.pattern,
        outcome: record.outcome,
        sourceReceipt: { runId: 'product-learn-1', receiptId: record.receipt.id, receiptHash: record.receipt.hash }
      }
    }); }
  });
  const remembered = await rememberProductStrategy({
    engine,
    strategy: { id: 'second-user-isolation' },
    scope: 'auth-server-persist',
    outcome: 'proven_in_scope',
    evidenceRefs: ['browser:isolation'],
    observation: 'Second isolated user could not read the first user record'
  });
  assert.equal(remembered.status, 'recorded');
  assert.equal(memory.length, 1);

  const laterJournal = new RunJournal({ runId: 'product-learn-2', store: memoryJournalStore() });
  const later = createPatternEngine({ journal: laterJournal });
  const restored = await later.hydrateProjectMemory(memory, { projectId: 'a'.repeat(32) });
  assert.equal(restored.restored, 1);
  const found = await later.retrieve({
    query: 'auth-server-persist product test strategy',
    domain: 'auth-server-persist',
    includeCandidates: true,
    limit: 8
  });
  assert.equal(found[0]?.title, 'second-user-isolation');
  const plan = planProductExperiments({
    invariants: [{ id: 'user_isolation' }],
    understanding: { auth: true, serverPersistence: true },
    priorStrategies: found.map(pattern => ({
      id: pattern.title,
      scope: pattern.applicability[0],
      outcome: 'proven_in_scope'
    }))
  });
  assert.equal(plan.selected[0].reused, true);
});


test('failed product observation cannot become a positive research receipt when gaps are absent', async () => {
  const journal = new RunJournal({runId:'product-empty-failure'});
  const result = await journalProductKnowledgeGaps({journal,productReality:{status:'failed',knowledgeGaps:[],reason:'BROWSER_OBSERVATION_FAILED'}});
  assert.equal(result.status,'failed');
  assert.equal(result.gapCount,1);
  assert.equal(result.receipts[0].status,'failed');
});
test('unknown product observation cannot become positive evidence', async () => {
  const journal = new RunJournal({runId:'product-unknown'});
  const result = await journalProductKnowledgeGaps({journal,productReality:{knowledgeGaps:[]}});
  assert.equal(result.status,'not_run');
});
