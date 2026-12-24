import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { createMissionEvolutionCycle, evaluateMissionEvolutionCycle, verifyMissionEvolutionCycle } from './mission-evolution-cycle.mjs';
import { createMissionEvolutionTaskPlan } from './mission-evolution-task-plan.mjs';
import { createResearchExperimentAdapterResolver } from './research-experiment-adapter-registry.mjs';
import { consolidateMissionExperience } from '../reality/experience-consolidation.mjs';
import { hydrateResearchMemoryFromJournal, verifyResearchJournalHydration } from '../reality/research-journal-hydration.mjs';
import { rankResearchFrontier, verifyResearchFrontier, calibrateResearchFrontier } from '../reality/research-frontier.mjs';
import { extractExternalResearchMechanisms, verifyExternalResearchExtract } from '../reality/external-research-extract.mjs';
import { planAutonomousResearch, verifyAutonomousResearchPlan } from '../reality/autonomous-research-loop.mjs';
import { independentlyVerifyResearchResult, verifyResearchVerificationReceipt } from '../reality/research-result-verifier.mjs';
import { validateAdaptiveExperiment } from './adaptive-experiment-contract.mjs';
import { productResearchMemoryGaps } from '../reality/product-intelligence-bridge.mjs';
import { selectLaboratoryObservation } from './laboratory-observation-selection.mjs';
import { runLaboratoryEvolution } from './laboratory-evolution.mjs';

export const MISSION_INTELLIGENCE_CYCLE_SCHEMA = 'nyaninja/mission-intelligence-cycle/v1';
export const INTELLIGENCE_CYCLE_STEPS = Object.freeze([
  'observe', 'consolidate', 'hydrate', 'frontier', 'research',
  'hypothesize', 'bind', 'evaluate', 'decide'
]);

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

function lastCheckpoint(journal) {
  return [...journal.entries].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'intelligence.cycle_checkpoint') ?? null;
}

function completedSteps(checkpoint) {
  return Array.isArray(checkpoint?.output?.completedSteps) ? checkpoint.output.completedSteps : [];
}

async function appendCheckpoint(journal, state) {
  const body = {
    schema: MISSION_INTELLIGENCE_CYCLE_SCHEMA,
    cycleId: state.cycleId,
    missionId: state.missionId,
    projectId: state.projectId,
    completedSteps: state.completedSteps,
    interrupted: state.interrupted === true,
    observation: state.observation ?? null,
    hydrationSha256: state.hydration?.hydrationSha256 ?? null,
    frontierSha256: state.frontier?.frontierSha256 ?? null,
    extractSha256: state.extract?.extractSha256 ?? null,
    planSha256: state.plan?.receiptSha256 ?? null,
    bindingDigest: state.binding?.bindingDigest ?? null,
    evolutionCycleDigest: state.evolution?.cycleDigest ?? null,
    decisionDigest: state.decision?.decisionDigest ?? null,
    nextQuestionId: state.nextQuestionId ?? null,
    modelCalls: state.modelCalls ?? 0
  };
  const receipt = await journal.append({
    kind: 'cognition',
    name: 'intelligence.cycle_checkpoint',
    status: state.interrupted ? 'unknown' : state.completedSteps.includes('decide') ? 'completed' : 'running',
    input: { cycleId: state.cycleId, completedSteps: state.completedSteps },
    output: { ...body, checkpointSha256: digest(body) }
  });
  return { ...body, checkpointSha256: digest(body), journalReceipt: { id: receipt.id, hash: receipt.hash } };
}

function recoveredOutcomesFromMemory(hydration) {
  return hydration?.memory?.history?.counts ?? { criteriaSatisfied: 0, falsified: 0, inconclusive: 0 };
}

/**
 * One bounded, journal-backed intelligence cycle. Deterministic steps run
 * without a model. Checkpoints are append-only so interruption, deploy and
 * duplicate delivery resume from the last durable step. This never promotes
 * code, grants authority or treats model prose as evidence.
 */
export async function runMissionIntelligenceCycle({
  journal, missionId, projectId, cycleId, question,
  frontierQuestions, priorEvidence = [], calibration = null,
  externalSources = null, researchPlanInput = null,
  adaptiveExperiment = null, adaptiveFence = null, allowedCapabilities = [],
  experimentBinding = null, registry = null,
  evolution = null, candidateReports = null,
  laboratoryObservations = null, laboratoryHypotheses = null, laboratoryEvolution = null,
  budget, interruptAfter = null, maxModelCalls = 0, model = null
} = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('INTELLIGENCE_CYCLE_JOURNAL_INVALID');
  }
  if (!ID.test(missionId ?? '') || !ID.test(projectId ?? '') || !ID.test(cycleId ?? '')) {
    fail('INTELLIGENCE_CYCLE_IDENTITY_INVALID');
  }
  if (typeof question !== 'string' || !question.trim()) fail('INTELLIGENCE_CYCLE_QUESTION_INVALID');
  if (!isRecord(budget) || !Number.isSafeInteger(budget.maxCostUnits) || !Number.isSafeInteger(budget.maxExperiments)) {
    fail('INTELLIGENCE_CYCLE_BUDGET_INVALID');
  }
  if (interruptAfter !== null && !INTELLIGENCE_CYCLE_STEPS.includes(interruptAfter)) {
    fail('INTELLIGENCE_CYCLE_INTERRUPT_INVALID');
  }
  if (!await journal.verify()) fail('INTELLIGENCE_CYCLE_JOURNAL_INTEGRITY_FAILED');

  const prior = lastCheckpoint(journal);
  if (prior?.output?.cycleId === cycleId && prior.output?.completedSteps?.includes('decide') &&
      prior.output?.interrupted !== true) {
    return Object.freeze({
      status: 'already_completed',
      cycleId,
      checkpoint: prior.output,
      duplicateDelivery: true
    });
  }

  const state = {
    cycleId, missionId, projectId, question,
    completedSteps: prior?.output?.cycleId === cycleId ? [...completedSteps(prior)] : [],
    interrupted: false,
    modelCalls: prior?.output?.cycleId === cycleId ? (prior.output.modelCalls ?? 0) : 0,
    observation: prior?.output?.cycleId === cycleId ? prior.output.observation : null
  };

  const shouldStop = step => interruptAfter === step;

  if (!state.completedSteps.includes('observe')) {
    const failures = journal.entries.filter(entry =>
      ['failed', 'blocked', 'unknown', 'not_run'].includes(entry.status)).length;
    const verifiedFriction = journal.entries.filter(entry =>
      entry?.kind === 'cognition' && entry?.name === 'friction.observation' &&
      entry.output?.status === 'verified_against_journal').length;
    state.observation = {
      entryCount: journal.entries.length,
      failureCount: failures,
      verifiedFrictionCount: verifiedFriction,
      lastEntryId: journal.entries.at(-1)?.id ?? null
    };
    state.completedSteps.push('observe');
    await appendCheckpoint(journal, state);
    if (shouldStop('observe')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('consolidate')) {
    const consolidation = await consolidateMissionExperience({ journal });
    state.consolidation = {
      status: consolidation.status,
      sourceDigest: consolidation.sourceDigest,
      recurring: consolidation.summary?.recurringSignatures?.length ?? 0
    };
    state.completedSteps.push('consolidate');
    await appendCheckpoint(journal, state);
    if (shouldStop('consolidate')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('hydrate')) {
    state.hydration = await hydrateResearchMemoryFromJournal({
      journal, question, budget, knowledgeGaps: productResearchMemoryGaps(journal)
    });
    if (!verifyResearchJournalHydration(state.hydration)) fail('INTELLIGENCE_CYCLE_HYDRATION_INVALID');
    state.completedSteps.push('hydrate');
    await appendCheckpoint(journal, state);
    if (shouldStop('hydrate')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  } else {
    state.hydration = await hydrateResearchMemoryFromJournal({
      journal, question, budget, knowledgeGaps: productResearchMemoryGaps(journal)
    });
  }

  const frontierInput = () => (Array.isArray(frontierQuestions) && frontierQuestions.length
    ? frontierQuestions
    : [{
      id: 'journal-recovery',
      question: question.slice(0, 400),
      frequency: Math.min(1, (state.observation?.failureCount ?? 0) / 8),
      consequence: 0.8,
      uncertainty: state.hydration.recoveredVerifiedOutcomes > 0 ? 0.35 : 0.85,
      potentialImprovement: 0.7,
      experimentCostUnits: 1
    }]);

  if (!state.completedSteps.includes('frontier')) {
    const questions = frontierInput();
    const evidence = [
      ...priorEvidence,
      ...state.hydration.memory.history.outcomes.map(outcome => ({
        questionId: questions[0].id,
        verdict: outcome.verdict,
        verificationSha256: outcome.verificationSha256
      }))
    ];
    state.frontier = rankResearchFrontier({ questions, priorEvidence: evidence, calibration });
    if (!verifyResearchFrontier(state.frontier)) fail('INTELLIGENCE_CYCLE_FRONTIER_INVALID');
    state.completedSteps.push('frontier');
    await appendCheckpoint(journal, state);
    if (shouldStop('frontier')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  } else {
    const questions = frontierInput();
    state.frontier = rankResearchFrontier({
      questions,
      priorEvidence: [
        ...priorEvidence,
        ...state.hydration.memory.history.outcomes.map(outcome => ({
          questionId: questions[0].id,
          verdict: outcome.verdict,
          verificationSha256: outcome.verificationSha256
        }))
      ],
      calibration
    });
  }

  if (!state.completedSteps.includes('research')) {
    if (externalSources) {
      state.extract = extractExternalResearchMechanisms({ question, sources: externalSources });
      if (!verifyExternalResearchExtract(state.extract)) fail('INTELLIGENCE_CYCLE_EXTRACT_INVALID');
    } else {
      state.extract = null;
    }
    state.completedSteps.push('research');
    await appendCheckpoint(journal, state);
    if (shouldStop('research')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('hypothesize')) {
    if (researchPlanInput) {
      state.plan = planAutonomousResearch(researchPlanInput);
      if (!verifyAutonomousResearchPlan(state.plan)) fail('INTELLIGENCE_CYCLE_PLAN_INVALID');
    } else if (maxModelCalls > 0 && typeof model?.complete === 'function') {
      if (state.modelCalls >= maxModelCalls) fail('INTELLIGENCE_CYCLE_MODEL_BUDGET_EXHAUSTED');
      state.modelCalls += 1;
      fail('INTELLIGENCE_CYCLE_MODEL_PLAN_REQUIRES_STRUCTURED_INPUT');
    } else {
      state.plan = null;
    }
    state.completedSteps.push('hypothesize');
    await appendCheckpoint(journal, state);
    if (shouldStop('hypothesize')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('bind')) {
    if (adaptiveExperiment) {
      state.adaptive = validateAdaptiveExperiment(adaptiveExperiment, {
        expectedFence: adaptiveFence, allowedCapabilities
      });
    }
    if (experimentBinding && registry) {
      const resolver = createResearchExperimentAdapterResolver({
        registry,
        estimateCost: experimentBinding.estimateCost,
        costEstimatorId: experimentBinding.costEstimatorId,
        costEstimatorVersion: experimentBinding.costEstimatorVersion,
        maxCostMicroUsd: experimentBinding.maxCostMicroUsd
      });
      state.binding = resolver.resolve(experimentBinding.proposal);
      if (resolver.verify(state.binding).ok !== true) fail('INTELLIGENCE_CYCLE_BINDING_INVALID');
    } else {
      state.binding = state.binding ?? null;
    }
    if (laboratoryObservations && laboratoryHypotheses) {
      state.observationSelection = selectLaboratoryObservation({
        hypotheses: laboratoryHypotheses,
        observations: laboratoryObservations,
        priorEvidence,
        calibration,
        maxCostUnits: budget.maxCostUnits
      });
    }
    state.completedSteps.push('bind');
    await appendCheckpoint(journal, state);
    if (shouldStop('bind')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('evaluate')) {
    if (laboratoryEvolution) {
      state.laboratoryEvolution = await runLaboratoryEvolution(laboratoryEvolution);
      state.evolution = state.laboratoryEvolution.cycle ?? null;
      state.decision = state.laboratoryEvolution.decision ?? null;
    } else if (evolution && candidateReports) {
      const cycle = verifyMissionEvolutionCycle(evolution) ? evolution : createMissionEvolutionCycle(evolution);
      const taskPlan = createMissionEvolutionTaskPlan({
        cycle,
        candidateCapability: evolution.candidateCapability ?? {
          id: 'evolution.candidate', version: '1.0.0', permissions: ['workspace.write'], maxRisk: 'write'
        },
        candidatePermissions: ['workspace.write'],
        evaluatorCapability: evolution.evaluatorCapability ?? {
          id: 'evolution.evaluate', version: '1.0.0', permissions: ['evidence.read'], maxRisk: 'read'
        },
        evaluatorPermissions: ['evidence.read']
      });
      const decision = evaluateMissionEvolutionCycle({ cycle, results: candidateReports });
      state.evolution = cycle;
      state.taskPlanDigest = digest({
        missionId: taskPlan.plan.missionId,
        taskIds: taskPlan.plan.tasks.map(task => task.id)
      });
      state.decision = decision;
    } else {
      state.decision = null;
    }
    state.completedSteps.push('evaluate');
    await appendCheckpoint(journal, state);
    if (shouldStop('evaluate')) {
      state.interrupted = true;
      return Object.freeze({ status: 'interrupted', checkpoint: await appendCheckpoint(journal, state), state });
    }
  }

  if (!state.completedSteps.includes('decide')) {
    const counts = recoveredOutcomesFromMemory(state.hydration);
    const nextCalibration = calibration && state.frontier?.ranked?.[0]
      ? calibrateResearchFrontier({
        calibration,
        predicted: state.frontier.ranked[0],
        observed: {
          frequency: state.frontier.ranked[0].frequency,
          consequence: state.frontier.ranked[0].consequence,
          uncertainty: counts.inconclusive > 0 ? 0.7 : 0.25,
          potentialImprovement: state.decision?.status === 'candidate_selected_for_review' ? 0.8 : 0.3,
          experimentCostUnits: state.frontier.ranked[0].experimentCostUnits
        }
      })
      : calibration;
    const nextFrontier = rankResearchFrontier({
      questions: (state.frontier?.ranked ?? []).map(item => ({
        id: item.id, question: item.question, frequency: item.frequency, consequence: item.consequence,
        uncertainty: item.id === state.frontier.selected[0]
          ? (counts.inconclusive > 0 ? 0.7 : 0.25) : item.uncertainty,
        potentialImprovement: item.potentialImprovement,
        experimentCostUnits: item.experimentCostUnits
      })),
      priorEvidence: [
        ...priorEvidence,
        ...(state.decision ? [{
          questionId: state.frontier.selected[0] ?? state.frontier.ranked[0].id,
          verdict: state.decision.status === 'candidate_selected_for_review' ? 'criteria_satisfied' : 'falsified',
          verificationSha256: state.decision.decisionDigest
        }] : [])
      ],
      calibration: nextCalibration
    });
    state.nextFrontier = nextFrontier;
    state.nextQuestionId = nextFrontier.selected[0] ?? null;
    state.calibration = nextCalibration;
    state.completedSteps.push('decide');
  }

  const checkpoint = await appendCheckpoint(journal, state);
  return Object.freeze({
    status: 'completed',
    cycleId,
    completedSteps: [...state.completedSteps],
    observation: state.observation,
    consolidation: state.consolidation ?? null,
    hydration: state.hydration,
    frontier: state.frontier,
    extract: state.extract ?? null,
    plan: state.plan ?? null,
    binding: state.binding ?? null,
    adaptive: state.adaptive ?? null,
    evolution: state.evolution ?? null,
    decision: state.decision ?? null,
    observationSelection: state.observationSelection ?? null,
    laboratoryEvolution: state.laboratoryEvolution ?? null,
    nextFrontier: state.nextFrontier ?? null,
    nextQuestionId: state.nextQuestionId ?? null,
    calibration: state.calibration ?? calibration,
    modelCalls: state.modelCalls,
    checkpoint
  });
}

export function verifyIntelligenceCheckpoint(checkpoint) {
  try {
    if (!isRecord(checkpoint) || checkpoint.schema !== MISSION_INTELLIGENCE_CYCLE_SCHEMA ||
        !HASH.test(checkpoint.checkpointSha256 ?? '')) return false;
    const { checkpointSha256, journalReceipt, ...body } = checkpoint;
    return digest(body) === checkpointSha256;
  } catch {
    return false;
  }
}

export { independentlyVerifyResearchResult, verifyResearchVerificationReceipt };
