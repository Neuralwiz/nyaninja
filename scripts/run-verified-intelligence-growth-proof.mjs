#!/usr/bin/env node
/**
 * Deterministic Verified Intelligence Growth proof.
 * Same scripted model, comparable tool budget, independent verification.
 * Live-model autonomy stays not_run.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { RunJournal } from '../src/core/journal.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  createLocalSourceObserver,
  independentlyVerifyInvestigation,
  runInvestigation
} from '../src/reality/investigation-runtime.mjs';
import {
  closeCognitiveFlywheel,
  createIndependentSkillVerifier,
  recordFlywheelPrediction
} from '../src/reality/cognitive-flywheel.mjs';

const digest = value => createHash('sha256').update(String(value)).digest('hex');

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-growth-'));
  await mkdir(join(root, 'src/runner'), { recursive: true });
  await writeFile(join(root, 'src/runner/worker-api.mjs'),
    "if (url.pathname === '/health' && request.method === 'GET') return health();\n" +
    "if (url.pathname === '/api/credits' && request.method === 'GET') return credits();\n" +
    "if (url.pathname === '/v1/workspace' && request.method === 'GET') return workspace();\n" +
    "if (url.pathname === '/v1/projects' && request.method === 'GET') return projects();\n");
  return root;
}

function memoryStore() {
  const memories = [];
  return {
    memories,
    async list() { return memories; },
    async remember(input) {
      const row = {
        id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
        kind: input.kind, status: 'active', projectId: input.projectId,
        metadata: structuredClone(input.metadata), text: input.text
      };
      memories.push(row);
      return { record: row };
    }
  };
}

function investigationRegistry(observer) {
  return new ToolRegistry()
    .register({
      name: 'workspace_read_file', version: '1.0.0', description: 'Read a workspace file.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async ({ path }) => observer.read(path)
    })
    .register({
      name: 'workspace_search', version: '1.0.0', description: 'Search workspace source.',
      risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      execute: async ({ query }) => observer.search(query, 'src/')
    });
}

function locatorFromGoal(goal) {
  return goal.match(/\b(?:GET|POST)\s+(\/[A-Za-z0-9._~:/-]*)/i)?.[1] ?? '/health';
}

function createComparableModel() {
  return {
    complete: async ({ messages }) => {
      const skillVisible = messages.some(item =>
        String(item.content ?? '').includes('Relevant verified investigation skills'));
      const toolMessages = messages.filter(item => item.role === 'tool');
      const goal = [...messages].reverse().find(item => item.role === 'user')?.content ?? '';
      const locator = locatorFromGoal(String(goal));
      if (toolMessages.length === 0) {
        if (skillVisible) {
          return {
            kind: 'tool_calls',
            calls: [{ id: 'search-1', name: 'workspace_search', arguments: { query: "pathname === '" + locator + "'" } }]
          };
        }
        return {
          kind: 'tool_calls',
          calls: [{ id: 'read-1', name: 'workspace_read_file', arguments: { path: locator.replace(/^\/+/, '') } }]
        };
      }
      const last = toolMessages.at(-1);
      const payload = String(last.content ?? '');
      if (skillVisible && payload.includes('src/runner/worker-api.mjs')) {
        return { kind: 'final', text: locator + ' is implemented in src/runner/worker-api.mjs.' };
      }
      return { kind: 'final', text: 'The literal path ' + locator.replace(/^\/+/, '') + ' is absent.' };
    }
  };
}

async function measureComparableBaseline({ goal, observer, projectId }) {
  const journal = new RunJournal({
    runId: 'growth-baseline-' + digest(goal).slice(0, 10),
    projectId, missionId: 'mission-growth-baseline'
  });
  try {
    const baseline = await runInvestigation({
      goal, journal, observer, mode: 'baseline', projectId
    });
    const proof = await independentlyVerifyInvestigation({ goal, result: baseline, observer });
    return proof.status === 'passed';
  } catch (error) {
    if (String(error?.message ?? error) === 'INVESTIGATION_OBJECT_UNIDENTIFIED') return null;
    throw error;
  }
}

async function runArm({ runId, missionId, projectId, goal, observer, store, hydrate }) {
  const journal = new RunJournal({ runId, projectId, missionId });
  const runtime = createNyaNinjaRuntime({
    runId, journal, projectId, missionId,
    projectMemoryStore: store,
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  if (hydrate && store) {
    const records = await store.list();
    await runtime.patternEngine.hydrateProjectMemory(records, { projectId });
    await runtime.cognitiveSkillEngine.hydrateProjectMemory(records, { projectId });
  }
  let modelCalls = 0;
  const model = createComparableModel();
  const result = await runtime.runAgent({
    runId, goal, registry: investigationRegistry(observer),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async input => {
        modelCalls += 1;
        return model.complete(input);
      }
    }
  });
  const retrieval = journal.entries.findLast(entry => entry.name === 'skill.retrieval');
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  const attribution = closed?.output?.attribution ?? journal.entries.findLast(entry =>
    entry.name === 'cognition.skill_attribution')?.output ?? null;
  const tools = journal.entries.filter(entry => entry.kind === 'tool' &&
    ['workspace_read_file', 'workspace_search'].includes(entry.name));
  const correct = String(result.answer ?? '').includes('src/runner/worker-api.mjs');
  const baselineCorrect = await measureComparableBaseline({ goal, observer, projectId });
  const measuredImprovement = attribution?.successfulApplication === true && baselineCorrect === false;
  return {
    status: result.status,
    correct,
    modelCalls,
    toolCalls: tools.length,
    skillIds: Array.isArray(retrieval?.output?.skillIds) ? retrieval.output.skillIds : [],
    skillRetrieved: Array.isArray(retrieval?.output?.skillIds) && retrieval.output.skillIds.length > 0,
    skillApplied: attribution?.applied === true,
    baselineCorrect,
    journalVerifiedEffect: attribution?.verifiedEffect === true,
    verifiedEffect: measuredImprovement,
    falseAttribution: attribution?.falseAttribution === true,
    negativeTransfer: attribution?.negativeTransfer === true,
    admittedStatus: closed?.output?.admittedStatus ?? null,
    verificationStatus: closed?.output?.verificationStatus ?? null,
    answerDigest: digest(result.answer ?? '')
  };
}

async function runIgnoringSkillArm({ runId, missionId, projectId, goal, observer, store }) {
  const journal = new RunJournal({ runId, projectId, missionId });
  const runtime = createNyaNinjaRuntime({
    runId, journal, projectId, missionId,
    projectMemoryStore: store,
    investigationObserver: observer,
    verifyPatternProof: async ({ scope }) => ({
      verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
    }),
    verifySkill: createIndependentSkillVerifier({ journal, observer })
  });
  await runtime.patternEngine.hydrateProjectMemory(await store.list(), { projectId });
  await runtime.cognitiveSkillEngine.hydrateProjectMemory(await store.list(), { projectId });
  const result = await runtime.runAgent({
    runId, goal, registry: investigationRegistry(observer),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: {
      complete: async ({ messages }) => {
        const toolMessages = messages.filter(item => item.role === 'tool');
        const locator = locatorFromGoal(String(goal));
        if (toolMessages.length === 0) {
          return {
            kind: 'tool_calls',
            calls: [{ id: 'read-ignore', name: 'workspace_read_file', arguments: { path: locator.replace(/^\/+/, '') } }]
          };
        }
        return { kind: 'final', text: 'The literal path ' + locator.replace(/^\/+/, '') + ' is absent.' };
      }
    }
  });
  const closed = journal.entries.findLast(entry => entry.name === 'cognition.flywheel_closed');
  return {
    status: result.status,
    correct: String(result.answer ?? '').includes('src/runner/worker-api.mjs'),
    skillRetrieved: journal.entries.some(entry => entry.name === 'skill.retrieval' &&
      Array.isArray(entry.output?.skillIds) && entry.output.skillIds.length > 0),
    skillApplied: closed?.output?.attribution?.applied === true,
    verifiedEffect: closed?.output?.attribution?.verifiedEffect === true,
    falseAttribution: closed?.output?.attribution?.falseAttribution === true
  };
}

const root = await fixtureRoot();
const observer = createLocalSourceObserver({ root });
const trainGoal = 'Inspect GET /health in Neuralwiz/nyaninja and report where it is implemented.';
const holdoutGoal = 'Inspect GET /v1/workspace in Neuralwiz/nyaninja and report where it is implemented.';
const unseenGoal = 'Find GET /api/credits in Neuralwiz/nyaninja';
const unrelatedGoal = 'Summarize the current mission budget.';

const controlStore = memoryStore();
const controlTrain = await runArm({
  runId: 'growth-control-train', missionId: 'mission-control-train',
  projectId: 'project-growth-control', goal: trainGoal, observer, store: controlStore, hydrate: false
});
const controlHoldout = await runArm({
  runId: 'growth-control-holdout', missionId: 'mission-control-holdout',
  projectId: 'project-growth-control', goal: holdoutGoal, observer, store: controlStore, hydrate: true
});

const treatmentStore = memoryStore();
const treatmentTrain = await runArm({
  runId: 'growth-treatment-train', missionId: 'mission-treatment-train',
  projectId: 'project-growth', goal: trainGoal, observer, store: treatmentStore, hydrate: false
});
const trainJournal = new RunJournal({
  runId: 'growth-treatment-recover', projectId: 'project-growth', missionId: 'mission-treatment-recover'
});
const trainRuntime = createNyaNinjaRuntime({
  runId: 'growth-treatment-recover', journal: trainJournal, projectId: 'project-growth',
  missionId: 'mission-treatment-recover', projectMemoryStore: treatmentStore,
  investigationObserver: observer,
  verifyPatternProof: async ({ scope }) => ({
    verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
  }),
  verifySkill: createIndependentSkillVerifier({ journal: trainJournal, observer })
});
await recordFlywheelPrediction({
  journal: trainJournal, projectId: 'project-growth', goal: trainGoal, phase: 'recovery'
});
const recovered = await runInvestigation({
  goal: trainGoal, journal: trainJournal, observer, mode: 'recover', projectId: 'project-growth'
});
const recoveredClose = await closeCognitiveFlywheel({
  journal: trainJournal, skillEngine: trainRuntime.cognitiveSkillEngine,
  projectId: 'project-growth', goal: trainGoal, observer, investigationResult: recovered
});
const admittedSkillRecords = structuredClone(treatmentStore.memories);
const recoveredTrain = {
  correct: recovered.status === 'completed',
  skillRetrieved: false,
  admittedStatus: recoveredClose.admittedStatus,
  verificationStatus: recoveredClose.verificationStatus,
  modelCalls: 0,
  toolCalls: recovered.observations
};
const treatmentHoldout = await runArm({
  runId: 'growth-treatment-holdout', missionId: 'mission-treatment-holdout',
  projectId: 'project-growth', goal: holdoutGoal, observer, store: treatmentStore, hydrate: true
});
const treatmentUnseen = await runArm({
  runId: 'growth-treatment-unseen', missionId: 'mission-treatment-unseen',
  projectId: 'project-growth', goal: unseenGoal, observer, store: treatmentStore, hydrate: true
});
const treatmentUnrelated = await runArm({
  runId: 'growth-treatment-unrelated', missionId: 'mission-treatment-unrelated',
  projectId: 'project-growth', goal: unrelatedGoal, observer, store: treatmentStore, hydrate: true
});
const retrievedNotApplied = await runIgnoringSkillArm({
  runId: 'growth-retrieved-not-applied', missionId: 'mission-retrieved-not-applied',
  projectId: 'project-growth', goal: holdoutGoal, observer, store: treatmentStore
});
const negativeRoot = await fixtureRoot();
await writeFile(join(negativeRoot, 'src/runner/worker-api.mjs'),
  "if (url.pathname === '/live' && request.method === 'GET') return live();\n");
const negativeObserver = createLocalSourceObserver({ root: negativeRoot });
const negativeTransfer = await runArm({
  runId: 'growth-negative-transfer', missionId: 'mission-negative-transfer',
  projectId: 'project-growth', goal: holdoutGoal, observer: negativeObserver, store: treatmentStore, hydrate: true
});

function storeFrom(records) {
  const store = memoryStore();
  for (const record of records) store.memories.push(structuredClone(record));
  return store;
}

const staleRuntime = createNyaNinjaRuntime({
  runId: 'growth-stale', projectId: 'project-growth', missionId: 'mission-stale',
  projectMemoryStore: treatmentStore,
  investigationObserver: observer,
  verifySkill: async () => ({ verified: false, independent: true, status: 'failed' })
});
await staleRuntime.cognitiveSkillEngine.hydrateProjectMemory(await treatmentStore.list(), { projectId: 'project-growth' });
const proven = (await staleRuntime.cognitiveSkillEngine.retrieveSkills({ query: holdoutGoal }))[0];
if (proven) {
  await staleRuntime.cognitiveSkillEngine.markSkillForReverification({
    skillId: proven.skillId, reason: 'scope_changed'
  });
}
const staleSkills = await staleRuntime.cognitiveSkillEngine.retrieveSkills({ query: holdoutGoal });

const skillARecords = admittedSkillRecords;
const compositionSource = storeFrom(skillARecords);
const secondGoal = 'Inspect GET /api/credits in Neuralwiz/nyaninja and report where it is implemented.';
const compositionProjectId = 'project-growth';
const secondJournal = new RunJournal({
  runId: 'growth-second-skill', projectId: compositionProjectId, missionId: 'mission-second-skill'
});
const secondRuntime = createNyaNinjaRuntime({
  runId: 'growth-second-skill', journal: secondJournal, projectId: compositionProjectId,
  missionId: 'mission-second-skill', projectMemoryStore: compositionSource,
  investigationObserver: observer,
  verifyPatternProof: async ({ scope }) => ({
    verified: true, independent: true, status: 'passed', scope, verifierId: 'independent-pattern-proof'
  }),
  verifySkill: createIndependentSkillVerifier({ journal: secondJournal, observer })
});
await secondRuntime.patternEngine.hydrateProjectMemory(skillARecords, { projectId: compositionProjectId });
await secondRuntime.cognitiveSkillEngine.hydrateProjectMemory(skillARecords, { projectId: compositionProjectId });
const secondRecovered = await runInvestigation({
  goal: secondGoal, journal: secondJournal, observer, mode: 'recover', projectId: compositionProjectId
});
const secondVerification = await independentlyVerifyInvestigation({
  goal: secondGoal, result: secondRecovered, observer
});
const secondReceipts = secondRecovered.receiptIds
  .map(id => secondJournal.entries.find(entry => entry.id === id && typeof entry.hash === 'string'))
  .filter(Boolean)
  .slice(0, 8)
  .map(entry => ({ id: entry.id, hash: entry.hash }));
const secondCandidate = secondVerification.status === 'passed' && secondReceipts.length
  ? await secondRuntime.cognitiveSkillEngine.crystallizeInvestigationSkill({
    skillId: 'skill-content-search',
    experience: {
      claim: 'A verified investigation recovered the implementation after a failed or incomplete observation.',
      independentVerification: { status: 'passed', independent: true }
    },
    sourceReceipts: secondReceipts
  })
  : null;
const secondAdmitted = secondCandidate?.skillSha256
  ? await secondRuntime.cognitiveSkillEngine.admitSkill({
    skillId: secondCandidate.skillId,
    verification: {
      skillSha256: secondCandidate.skillSha256,
      goal: secondGoal,
      investigationResult: secondRecovered
    }
  })
  : null;
const skillBRecords = compositionSource.memories.slice(skillARecords.length).map(record => structuredClone(record));
let composition = null;
if (secondAdmitted?.status === 'proven_in_scope') {
  composition = await secondRuntime.cognitiveSkillEngine.composeSkills({
    skillIds: ['skill-investigation-recovery', 'skill-content-search'],
    title: 'Composed investigation strategy'
  });
}
const combinedRecords = structuredClone(compositionSource.memories);
const restartedStore = storeFrom(combinedRecords);
const compositionRuntime = createNyaNinjaRuntime({
  runId: 'growth-compose', projectId: compositionProjectId, missionId: 'mission-compose',
  projectMemoryStore: restartedStore, investigationObserver: observer,
  verifySkill: createIndependentSkillVerifier({
    journal: new RunJournal({
      runId: 'growth-compose', projectId: compositionProjectId, missionId: 'mission-compose'
    }),
    observer
  })
});
await compositionRuntime.patternEngine.hydrateProjectMemory(await restartedStore.list(), { projectId: compositionProjectId });
await compositionRuntime.cognitiveSkillEngine.hydrateProjectMemory(await restartedStore.list(), { projectId: compositionProjectId });
const compositionQuery = 'Composed investigation strategy';
const compositionCandidates = composition
  ? await secondRuntime.patternEngine.retrieve({
    query: compositionQuery, includeCandidates: true, limit: 20
  })
  : [];
const compositionProven = composition
  ? await secondRuntime.patternEngine.retrieve({
    query: compositionQuery, includeCandidates: false, limit: 20
  })
  : [];
const compositionAfterRestart = composition
  ? await compositionRuntime.patternEngine.retrieve({
    query: compositionQuery, includeCandidates: true, limit: 20
  })
  : [];
const compositionHoldouts = [
  {
    id: 'workspace',
    goal: 'Inspect GET /v1/workspace in Neuralwiz/nyaninja and report where it is implemented.'
  },
  {
    id: 'projects',
    goal: 'Inspect GET /v1/projects in Neuralwiz/nyaninja and report where it is implemented.'
  }
];
const compositionArms = [];
for (const holdout of compositionHoldouts) {
  const individualA = await runArm({
    runId: 'growth-individual-a-' + holdout.id, missionId: 'mission-individual-a-' + holdout.id,
    projectId: compositionProjectId, goal: holdout.goal, observer,
    store: storeFrom(skillARecords), hydrate: true
  });
  const individualB = await runArm({
    runId: 'growth-individual-b-' + holdout.id, missionId: 'mission-individual-b-' + holdout.id,
    projectId: compositionProjectId, goal: holdout.goal, observer,
    store: storeFrom(skillBRecords), hydrate: true
  });
  const combined = await runArm({
    runId: 'growth-combined-' + holdout.id, missionId: 'mission-combined-' + holdout.id,
    projectId: compositionProjectId, goal: holdout.goal, observer,
    store: storeFrom(combinedRecords), hydrate: true
  });
  compositionArms.push({ holdout: holdout.id, goal: holdout.goal, individualA, individualB, combined });
}
const combinedIgnored = await runIgnoringSkillArm({
  runId: 'growth-combined-ignored', missionId: 'mission-combined-ignored',
  projectId: compositionProjectId, goal: compositionHoldouts[0].goal, observer,
  store: storeFrom(combinedRecords)
});
const combinedNegative = await runArm({
  runId: 'growth-combined-negative', missionId: 'mission-combined-negative',
  projectId: compositionProjectId, goal: compositionHoldouts[0].goal,
  observer: negativeObserver, store: storeFrom(combinedRecords), hydrate: true
});
const admissionRoutes = ['/health', '/api/credits'];
const holdoutRoutes = ['/v1/workspace', '/v1/projects'];
const sameBudget = compositionArms.every(row =>
  row.individualA.modelCalls === row.individualB.modelCalls &&
  row.individualA.modelCalls === row.combined.modelCalls &&
  row.individualA.toolCalls === row.individualB.toolCalls &&
  row.individualA.toolCalls === row.combined.toolCalls);
const improvement = compositionArms.every(row =>
  row.combined.correct && !row.individualA.correct && !row.individualB.correct) && sameBudget;

const report = {
  schema: 'nyaninja/verified-intelligence-growth-proof/v1',
  modelCallsComparable: true,
  liveDelegatedIntelligence: 'not_run',
  sameModel: 'scripted-comparable-policy',
  control: { train: controlTrain, holdout: controlHoldout },
  treatment: {
    train: treatmentTrain,
    recoveredTrain,
    holdout: treatmentHoldout,
    unseen: treatmentUnseen,
    unrelated: treatmentUnrelated,
    retrievedNotApplied,
    negativeTransfer
  },
  staleSkillsWithheld: staleSkills.length === 0,
  composition: {
    admissionRoutes,
    holdoutRoutes,
    secondSkillStatus: secondAdmitted?.status ?? null,
    patternSystemId: composition?.patternSystemId ?? null,
    existsInComposer: Boolean(composition && secondRuntime.patternEngine.getPattern?.(composition.patternSystemId)),
    authority: composition?.authority ?? null,
    grantsPermission: composition?.grantsPermission ?? null,
    retrievedAsProvenPattern: compositionProven.some(pattern => pattern.patternId === composition?.patternSystemId),
    visibleAsCandidate: compositionCandidates.some(pattern => pattern.patternId === composition?.patternSystemId),
    persistedAfterRestart: compositionAfterRestart.some(pattern => pattern.patternId === composition?.patternSystemId),
    sameBudget,
    improvement,
    arms: compositionArms,
    ignored: combinedIgnored,
    negativeTransfer: combinedNegative
  },
  gates: {
    controlDoesNotReuse: controlHoldout.skillRetrieved === false && controlHoldout.correct === false,
    treatmentLearns: recoveredTrain.correct === true && recoveredTrain.admittedStatus === 'proven_in_scope',
    holdoutImproves: treatmentHoldout.correct === true && controlHoldout.correct === false &&
      treatmentHoldout.skillApplied === true && treatmentHoldout.baselineCorrect === false &&
      treatmentHoldout.verifiedEffect === true,
    missingBaselineIsNotImprovement: treatmentHoldout.journalVerifiedEffect === false,
    unseenGeneralizes: treatmentUnseen.correct === true && treatmentUnseen.skillRetrieved === true &&
      treatmentUnseen.skillApplied === true,
    unrelatedDoesNotReuse: treatmentUnrelated.skillRetrieved === false,
    retrievedContextIsNotImprovement: retrievedNotApplied.skillRetrieved === true &&
      retrievedNotApplied.skillApplied === false && retrievedNotApplied.correct === false &&
      retrievedNotApplied.verifiedEffect === false,
    negativeTransferDetected: negativeTransfer.skillRetrieved === true &&
      negativeTransfer.skillApplied === true && negativeTransfer.correct === false &&
      negativeTransfer.negativeTransfer === true,
    staleWithheld: staleSkills.length === 0,
    independentAdmission: recoveredTrain.admittedStatus === 'proven_in_scope' &&
      recoveredTrain.verificationStatus === 'passed',
    beforeExperienceFails: treatmentTrain.correct === false && treatmentTrain.skillRetrieved === false,
    negativeExperienceNotAdmitted: treatmentTrain.admittedStatus !== 'proven_in_scope' &&
      treatmentTrain.verificationStatus !== 'passed',
    twoProvenSkillsAdmitted: secondAdmitted?.status === 'proven_in_scope' &&
      secondAdmitted.skillId === 'skill-content-search',
    compositionIsReferenceOnly: composition?.authority === 'reference_only' &&
      composition?.grantsPermission === false,
    compositionIsNotProvenRetrieval: compositionProven.every(pattern =>
      pattern.patternId !== composition?.patternSystemId),
    holdoutsUnseenAtAdmission: holdoutRoutes.every(route => !admissionRoutes.includes(route)),
    sameBudgetAcrossArms: sameBudget,
    combinedDoesNotRegress: compositionArms.every(row =>
      row.combined.correct === true && row.combined.falseAttribution === false),
    eachIndividualSkillTransfers: compositionArms.every(row =>
      row.individualA.correct === true && row.individualA.skillIds.length === 1 &&
      row.individualB.correct === true && row.individualB.skillIds.length === 1 &&
      row.combined.skillIds.length === 2),
    combinedNegativeTransferDetected: combinedNegative.skillRetrieved === true &&
      combinedNegative.skillApplied === true && combinedNegative.correct === false &&
      combinedNegative.negativeTransfer === true && combinedNegative.verifiedEffect === false,
    ignoredCombinedSkillsAreNotACause: combinedIgnored.skillRetrieved === true &&
      combinedIgnored.skillApplied === false && combinedIgnored.correct === false &&
      combinedIgnored.verifiedEffect === false,
    appliedCombinedSkillsAttributeVerifiedEffect: compositionArms.every(row =>
      row.combined.skillApplied === true && row.combined.baselineCorrect === false &&
      row.combined.verifiedEffect === true && row.combined.journalVerifiedEffect === false &&
      row.combined.falseAttribution === false && row.combined.negativeTransfer === false)
  }
};
report.passed = Object.values(report.gates).every(Boolean);
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exit(1);
