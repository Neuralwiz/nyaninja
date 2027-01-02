import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { laboratoryReuseBenefit } from '../core/computational-continuity.mjs';
import { classifyEvidenceLayers } from './evidence-layers.mjs';
import { selectActiveResearchExperiment } from './active-experiment-selection.mjs';
import { summarizePredictionCalibration } from './prediction-calibration.mjs';

export const COGNITIVE_SKILL_SCHEMA = 'nyaninja/cognitive-skill/v1';
export const FROZEN_SKILL_VERIFICATION = Object.freeze({
  independent: true,
  verifierId: 'independent-investigation-verifier',
  requiredChecks: Object.freeze(['source_binding', 'locator_match', 'no_false_conclusion', 'journal_integrity'])
});

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };
const text = (value, max = 240) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('COGNITIVE_SKILL_TEXT_INVALID');
  return value.trim();
};
const list = (value, max = 12) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > max ||
      value.some(item => typeof item !== 'string' || !item.trim() || item.length > 240)) {
    fail('COGNITIVE_SKILL_LIST_INVALID');
  }
  return Object.freeze([...new Set(value.map(item => item.trim()))]);
};

function skillBody(input) {
  return {
    schema: COGNITIVE_SKILL_SCHEMA,
    skillId: input.skillId,
    version: input.version,
    patternIds: input.patternIds,
    dependencies: input.dependencies,
    type: input.type,
    title: input.title,
    preconditions: input.preconditions,
    observableEffects: input.observableEffects,
    costProfile: input.costProfile,
    evidenceRequirements: input.evidenceRequirements,
    validityScope: input.validityScope,
    falsificationConditions: input.falsificationConditions,
    verificationRequirements: FROZEN_SKILL_VERIFICATION,
    primitives: input.primitives,
    authority: 'reference_only',
    grantsPermission: false,
    changesApproval: false,
    changesBudget: false,
    changesVerification: false,
    ...(input.algorithm ? { algorithm: input.algorithm } : {})
  };
}

/**
 * Typed investigation skills over the existing Pattern Engine.
 * This is not a second memory store, planner or Operator.
 */
export function createCognitiveSkillEngine({
  journal, patternEngine, verifySkill = null, persistSkill = null,
  tenantScope = 'internal:nyaninja-studio', projectId = null
} = {}) {
  if (!journal || typeof journal.append !== 'function' || typeof journal.verify !== 'function') {
    fail('COGNITIVE_SKILL_JOURNAL_REQUIRED');
  }
  if (!patternEngine || typeof patternEngine.recordObservation !== 'function' ||
      typeof patternEngine.createPattern !== 'function' || typeof patternEngine.compose !== 'function' ||
      typeof patternEngine.recordOutcome !== 'function' || typeof patternEngine.retrieve !== 'function') {
    fail('COGNITIVE_SKILL_PATTERN_ENGINE_REQUIRED');
  }
  if (verifySkill != null && typeof verifySkill !== 'function') fail('COGNITIVE_SKILL_VERIFIER_INVALID');
  if (persistSkill != null && typeof persistSkill !== 'function') fail('COGNITIVE_SKILL_PERSISTENCE_INVALID');

  const skills = new Map();
  const laboratoryReuse = new Map();
  const acquiredCapabilities = new Map();
  let restoredProjectSkills = null;

  function resolveJournalReceipts(sourceReceipts) {
    return sourceReceipts.map(item => {
      const entry = (journal.entries ?? []).find(row => row.id === item?.id && row.hash === item?.hash);
      if (!entry) fail('COGNITIVE_SKILL_PROVENANCE_REQUIRED');
      return {
        id: entry.id, hash: entry.hash, name: entry.name, status: entry.status,
        input: entry.input, output: entry.output
      };
    });
  }

  function backingPatternIds(skill) {
    return [
      ...(skill?.patternIds?.primitives ?? []),
      skill?.patternIds?.pattern, skill?.patternIds?.patternSystem, skill?.patternIds?.metaPattern
    ].filter(item => typeof item === 'string');
  }

  function backingEligibility(skill) {
    const ids = backingPatternIds(skill);
    if (!ids.length) return 'missing';
    const statuses = ids.map(id => {
      if (typeof patternEngine.getPattern === 'function' && !patternEngine.getPattern(id)) return 'missing';
      const outcome = typeof patternEngine.listOutcomes === 'function'
        ? patternEngine.listOutcomes(id).at(-1)?.outcome : null;
      return outcome ?? 'candidate';
    });
    if (statuses.some(status => ['falsified', 'superseded', 'deprecated'].includes(status))) return 'invalid';
    if (statuses.some(status => status === 'missing')) return 'missing';
    if (statuses.every(status => status === 'proven_in_scope' || status === 'supported')) return 'eligible';
    return 'unproven';
  }

  async function hydrate() {
    if (typeof journal.hydrate === 'function') await journal.hydrate();
    if (typeof patternEngine.hydrate === 'function') await patternEngine.hydrate();
    skills.clear();
    laboratoryReuse.clear();
    acquiredCapabilities.clear();
    for (const entry of journal.entries ?? []) {
      if (entry?.kind === 'cognition' && entry?.name === 'cognition.acquired_capability_recorded') {
        const experience = entry.output?.experience;
        if (experience?.schema === 'nyaninja/acquired-capability-experience/v1' && ID.test(experience.experienceId ?? '')) {
          acquiredCapabilities.set(experience.experienceId, Object.freeze(structuredClone(experience)));
        }
        continue;
      }
      if (entry?.kind === 'cognition' && entry?.name === 'cognition.laboratory_reuse_recorded') {
        const experience = entry.output?.experience;
        if (experience?.schema === 'nyaninja/laboratory-reuse-experience/v1' && ID.test(experience.experienceId ?? '')) {
          laboratoryReuse.set(experience.experienceId, Object.freeze(structuredClone(experience)));
        }
        continue;
      }
      if (entry?.kind !== 'cognition' || entry?.name !== 'cognition.skill_recorded') continue;
      const skill = entry.output?.skill;
      if (verifyCognitiveSkill(skill) && skill.validityScope?.tenantScope === tenantScope &&
          ID.test(skill.skillId ?? '')) {
        skills.set(skill.skillId, Object.freeze(structuredClone(skill)));
      }
    }
    if (restoredProjectSkills) {
      await hydrateProjectMemory(restoredProjectSkills.records, { projectId: restoredProjectSkills.projectId });
    }
    return { skills: skills.size };
  }

  async function hydrateProjectMemory(records = [], { projectId: scopedProjectId = projectId } = {}) {
    if (typeof scopedProjectId !== 'string' || !scopedProjectId.trim() || !Array.isArray(records) ||
        (projectId != null && scopedProjectId !== projectId)) {
      fail('COGNITIVE_SKILL_PROJECT_MEMORY_INVALID');
    }
    restoredProjectSkills = { records: structuredClone(records), projectId: scopedProjectId };
    let restored = 0;
    for (const memory of records) {
      const metadata = memory?.metadata;
      if (memory?.kind !== 'lesson' || memory.status !== 'active' ||
          metadata?.schema !== 'nyaninja/cognitive-skill-memory/v1' ||
          memory.projectId !== scopedProjectId || metadata.projectId !== scopedProjectId) continue;
      const skill = metadata.skill;
      if (!skill || skill.schema !== COGNITIVE_SKILL_SCHEMA || !ID.test(skill.skillId ?? '')) {
        fail('COGNITIVE_SKILL_PROJECT_MEMORY_INVALID');
      }
      if (skill.validityScope?.tenantScope !== tenantScope || !verifyCognitiveSkill(skill)) continue;
      if (skill.status === 'proven_in_scope') {
        const last = skill.verifiedHistory?.at(-1);
        const receipt = metadata.sourceReceipt;
        if (metadata.verificationStatus !== 'passed' || metadata.independentVerifier !== true ||
            !HASH.test(metadata.proofDigest ?? '') || metadata.proofDigest !== skill.proofDigest ||
            last?.status !== skill.status || last.verifierId !== FROZEN_SKILL_VERIFICATION.verifierId ||
            last.skillSha256 !== skill.skillSha256 || !HASH.test(last.evidenceDigest ?? '') ||
            !receipt?.runId || !/^r[1-9][0-9]*$/.test(receipt.receiptId) || !HASH.test(receipt.receiptHash ?? '')) continue;
        // Never overwrite local invalidation or a different candidate with an old snapshot.
        const current = skills.get(skill.skillId);
        if (current && (current.status !== 'proven_in_scope' || current.skillSha256 !== skill.skillSha256)) continue;
      }
      skills.set(skill.skillId, Object.freeze(structuredClone(skill)));
      restored += 1;
    }
    return Object.freeze({ restored });
  }

  function getSkill(skillId) {
    const skill = skills.get(skillId);
    return skill ? structuredClone(skill) : null;
  }

  async function recordSkill(skill, status = 'candidate') {
    const receipt = await journal.append({
      kind: 'cognition',
      name: 'cognition.skill_recorded',
      status: status === 'proven_in_scope' ? 'completed' : 'unknown',
      input: { skillId: skill.skillId, skillSha256: skill.skillSha256, tenantScope },
      output: { skill, status, authority: 'reference_only', grantsPermission: false }
    });
    skills.set(skill.skillId, Object.freeze(structuredClone(skill)));
    if (persistSkill && ['proven_in_scope', 'needs_reverification', 'superseded', 'retired'].includes(status)) {
      try {
        await persistSkill({ skill: structuredClone(skill), receipt, status });
      } catch {
        fail('COGNITIVE_SKILL_PROJECT_MEMORY_PERSIST_FAILED');
      }
    }
    return receipt;
  }

  async function crystallizeInvestigationSkill({
    experience, sourceReceipts, skillId = 'skill-investigation-recovery'
  } = {}) {
    if (!await journal.verify()) fail('COGNITIVE_SKILL_JOURNAL_INTEGRITY_FAILED');
    if (!isRecord(experience) || !ID.test(skillId) || !Array.isArray(sourceReceipts) ||
        sourceReceipts.length < 1 || sourceReceipts.length > 8) {
      fail('COGNITIVE_SKILL_EXPERIENCE_INVALID');
    }
    if (experience.frictionOnly === true) fail('COGNITIVE_SKILL_FRICTION_NOT_A_WORK_METHOD');
    const resolvedReceipts = resolveJournalReceipts(sourceReceipts);
    const layers = classifyEvidenceLayers({
      journalIntegrity: 'valid',
      citationsMatched: resolvedReceipts.length === sourceReceipts.length,
      claim: experience.claim ?? '',
      receipts: resolvedReceipts
    });
    if (layers.journalIntegrity !== 'valid' || layers.provenance !== 'matched') {
      fail('COGNITIVE_SKILL_PROVENANCE_REQUIRED');
    }
    if (experience.independentVerification?.status !== 'passed' ||
        experience.independentVerification?.independent !== true) {
      const hypothesis = Object.freeze({
        schema: COGNITIVE_SKILL_SCHEMA,
        skillId,
        status: 'hypothesis',
        evidenceLayers: layers,
        authority: 'reference_only',
        grantsPermission: false,
        workMethod: false
      });
      await journal.append({
        kind: 'cognition', name: 'cognition.skill_hypothesis', status: 'unknown',
        input: { skillId }, output: hypothesis
      });
      return hypothesis;
    }

    const observationIds = [];
    for (const receipt of resolvedReceipts) {
      const observation = await patternEngine.recordObservation({
        domain: 'investigation',
        statement: text(experience.claim ?? 'Verified investigation recovered a concrete implementation.', 2000),
        source: { kind: 'journal_receipt', id: receipt.id, digest: receipt.hash },
        payload: { name: receipt.name, status: receipt.status }
      });
      observationIds.push(observation.id);
    }

    const primitiveSpecs = [
      {
        title: 'Identify investigation object',
        purpose: 'Extract the concrete route, symbol, URL or page named by the goal.',
        mechanism: 'Parse the owner goal into a typed locator without treating a URL path as a file path.',
        falsificationTest: 'A later investigation looks up a different object than the goal named.'
      },
      {
        title: 'Locate implementation by content',
        purpose: 'Find the implementing source for the identified object.',
        mechanism: 'Search verified source contents for the locator after a literal path read fails.',
        falsificationTest: 'Content search returns no implementing match for a known route or symbol.'
      },
      {
        title: 'Select observation by information value',
        purpose: 'Choose the next observation from expected information gain, cost, risk and reliability.',
        mechanism: 'Score declared observation models with active experiment selection and prediction calibration.',
        falsificationTest: 'A cheaper observation with equal or higher information gain is ignored without cause.'
      },
      {
        title: 'Recover failed source reading',
        purpose: 'Replace a failed literal read with a materially different authorized observation.',
        mechanism: 'After a failed path read, search contents or observe the live endpoint instead of repeating the same read.',
        falsificationTest: 'The same failed literal read is repeated without new evidence.'
      }
    ];

    const primitives = [];
    for (const spec of primitiveSpecs) {
      primitives.push(await patternEngine.createPattern({
        type: 'primitive',
        title: spec.title,
        purpose: spec.purpose,
        mechanism: spec.mechanism,
        invariants: ['Read-only observation', 'No permission grant', 'Evidence remains journal-bound'],
        preconditions: ['A typed investigation object is identified'],
        targetEngine: 'operator-mission-runtime',
        applicability: ['investigation', 'source_investigation', 'web_observation'],
        falsificationTest: spec.falsificationTest,
        blastRadius: 'Investigation strategy only; no write, deploy or approval change.',
        tradeoffs: ['Uses extra read observations to avoid false conclusions'],
        sourceObservationIds: observationIds
      }));
    }

    const pattern = await patternEngine.createPattern({
      type: 'pattern',
      title: 'Recover investigation after a failed literal read',
      purpose: 'Turn a failed path-as-file lookup into a content or live observation.',
      mechanism: 'Identify the object, locate the implementation, then recover with a different observation class.',
      invariants: ['A URL path is not automatically a file path', 'A tool failure is not a product conclusion'],
      preconditions: ['Literal source read failed or returned no implementation'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['investigation', 'source_investigation', 'web_observation'],
      falsificationTest: 'Recovery repeats the same failed read or invents an implementation.',
      blastRadius: 'Read-only investigation.',
      parentPatternIds: primitives.map(item => item.patternId),
      sourceObservationIds: observationIds
    });

    const system = await patternEngine.compose({
      parentPatternIds: [pattern.patternId, primitives[2].patternId],
      title: 'Investigation skill system',
      purpose: 'Compose object identification, observation selection and recovery.',
      mechanism: 'Use calibrated predictions and information gain to choose the next observation.',
      invariants: ['Skills cannot change their own verification requirements'],
      preconditions: ['Registered read-only observers are available'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['investigation', 'source_investigation', 'web_observation'],
      falsificationTest: 'The composed system expands authority or skips independent verification.',
      blastRadius: 'Read-only investigation.',
      sourceObservationIds: observationIds
    });

    const meta = await patternEngine.createPattern({
      type: 'meta_pattern',
      title: 'Reality-grounded investigation',
      purpose: 'Reuse a verified investigation strategy across source and web observation domains.',
      mechanism: 'Apply the same typed skill when the locator kind changes, without a hardcoded task flow.',
      invariants: ['Transfer requires the same preconditions and falsifiers'],
      preconditions: ['A proven or supported investigation skill is available'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['investigation', 'source_investigation', 'web_observation', 'code_development'],
      falsificationTest: 'An unseen domain succeeds only because the task flow was hardcoded.',
      blastRadius: 'Reference strategy for later Missions.',
      parentPatternIds: [system.patternId],
      sourceObservationIds: observationIds
    });

    const body = skillBody({
      skillId,
      version: 1,
      dependencies: Object.freeze(['pattern-engine', 'run-journal', 'independent-investigation-verifier']),
      patternIds: Object.freeze({
        primitives: primitives.map(item => item.patternId),
        pattern: pattern.patternId,
        patternSystem: system.patternId,
        metaPattern: meta.patternId
      }),
      type: 'meta_pattern',
      title: 'Reality-grounded investigation',
      preconditions: list([
        'Goal names a route, symbol, URL or page',
        'Read-only source or live observers are available'
      ]),
      observableEffects: list([
        'Implementation path and line are bound to source',
        'Failed literal reads are recovered without repeating the same call'
      ]),
      costProfile: Object.freeze({ maxObservations: 8, maxCostUnits: 8, maxRisk: 'read' }),
      evidenceRequirements: list([
        'Journal integrity valid',
        'Source or live observation digest bound',
        'Independent verifier passed'
      ]),
      validityScope: Object.freeze({
        domains: Object.freeze(['source_investigation', 'web_observation', 'code_development']),
        tenantScope
      }),
      falsificationConditions: list([
        'Literal path miss is treated as proof the object does not exist',
        'Skill retrieval changes approval, budget or verifier rules'
      ]),
      primitives: Object.freeze(primitiveSpecs.map(item => item.title))
    });
    const skill = Object.freeze({
      ...body,
      status: 'candidate',
      evidenceLayers: layers,
      verifiedHistory: Object.freeze([]),
      skillSha256: digest(body)
    });
    await recordSkill(skill, 'candidate');
    return skill;
  }

  async function crystallizeAlgorithmSkill({
    skillId = 'skill-adaptive-tool-ordering',
    algorithm,
    sourceReceipts,
    verification
  } = {}) {
    if (!await journal.verify()) fail('COGNITIVE_SKILL_JOURNAL_INTEGRITY_FAILED');
    if (!ID.test(skillId) || !isRecord(algorithm) ||
        algorithm.schema !== 'nyaninja/adaptive-tool-ordering-algorithm/v1' ||
        typeof algorithm.identity !== 'string' || typeof algorithm.version !== 'string' ||
        !HASH.test(algorithm.sourceDigest ?? '') || !Array.isArray(sourceReceipts) ||
        sourceReceipts.length < 1 || sourceReceipts.length > 8) {
      fail('COGNITIVE_SKILL_ALGORITHM_INVALID');
    }
    const resolvedReceipts = resolveJournalReceipts(sourceReceipts);
    if (verification?.independent !== true || verification?.status !== 'passed' ||
        verification?.improved !== true) {
      fail('COGNITIVE_SKILL_ALGORITHM_UNVERIFIED');
    }
    const observationIds = [];
    for (const receipt of resolvedReceipts) {
      const observation = await patternEngine.recordObservation({
        domain: 'tool_ordering',
        statement: text('Independently verified adaptive tool ordering improved ranking without dropping holdout correctness.', 2000),
        source: { kind: 'journal_receipt', id: receipt.id, digest: receipt.hash },
        payload: { name: receipt.name, status: receipt.status, algorithm: algorithm.identity }
      });
      observationIds.push(observation.id);
    }
    const primitive = await patternEngine.createPattern({
      type: 'primitive',
      title: 'Order tools from current evidence',
      purpose: 'Rank authorized tools from task needs, capabilities, dependencies, observation validity, information value and cost.',
      mechanism: 'Apply the admitted deterministic ordering algorithm after the production baseline ranking.',
      invariants: ['Ranking cannot grant tools', 'Stale evidence is not reusable', 'Authorization stays with ToolRegistry'],
      preconditions: ['An isolated admitted algorithm is active', 'The goal is an engineering observation or repair'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['tool_ordering', 'code_development'],
      falsificationTest: 'A cheaper ranking drops holdout correctness or reuses stale evidence.',
      blastRadius: 'Advisory tool order only.',
      tradeoffs: ['Adds a bounded deterministic rescoring pass'],
      sourceObservationIds: observationIds
    });
    const recoveryPrimitive = await patternEngine.createPattern({
      type: 'primitive',
      title: 'Restore baseline ranking on revocation',
      purpose: 'Keep rankMissionTools as the recovery path when the algorithm is retired or inapplicable.',
      mechanism: 'Skip candidate rescoring unless isolated activation and applicability both hold.',
      invariants: ['Revoked algorithms cannot change order'],
      preconditions: ['Baseline ranking remains available'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['tool_ordering', 'code_development'],
      falsificationTest: 'A retired algorithm still changes tool order.',
      blastRadius: 'Advisory tool order only.',
      sourceObservationIds: observationIds
    });
    const pattern = await patternEngine.createPattern({
      type: 'pattern',
      title: 'Verified adaptive tool ordering',
      purpose: 'Reuse a laboratory-verified ranking algorithm on later compatible Missions.',
      mechanism: 'Discover the admitted skill, check applicability, then rescore the baseline ranking.',
      invariants: ['Production baseline remains the default', 'Isolated activation is required'],
      preconditions: ['Independent holdout verification passed'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['tool_ordering', 'code_development'],
      falsificationTest: 'The algorithm is applied when applicability conditions are absent.',
      blastRadius: 'Advisory tool order only.',
      parentPatternIds: [primitive.patternId, recoveryPrimitive.patternId],
      sourceObservationIds: observationIds
    });
    const system = await patternEngine.compose({
      parentPatternIds: [pattern.patternId, recoveryPrimitive.patternId],
      title: 'Adaptive tool ordering system',
      purpose: 'Connect verified ordering to Operator ranking without a second scheduler.',
      mechanism: 'Retrieve the skill through the existing Cognitive Skill Engine and apply it only when isolated activation is on.',
      invariants: ['Skills cannot expand authority'],
      preconditions: ['Project Memory restored the proven skill'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['tool_ordering'],
      falsificationTest: 'A saved skill reference does not change tool order when activated.',
      blastRadius: 'Reference strategy only.',
      sourceObservationIds: observationIds
    });
    const meta = await patternEngine.createPattern({
      type: 'meta_pattern',
      title: 'Learning-cycle tool ordering',
      purpose: 'Carry algorithm identity, lineage, evidence and recovery across restart.',
      mechanism: 'Persist the proven skill in Project Memory and retire it to restore baseline ranking.',
      invariants: ['Revocation restores rankMissionTools'],
      preconditions: ['Admission used frozen evaluation rules'],
      targetEngine: 'operator-mission-runtime',
      applicability: ['tool_ordering', 'code_development'],
      falsificationTest: 'A revoked algorithm continues to change ranking.',
      blastRadius: 'Project-scoped advisory ranking.',
      parentPatternIds: [system.patternId],
      sourceObservationIds: observationIds
    });
    const body = skillBody({
      skillId,
      version: 1,
      dependencies: Object.freeze(['pattern-engine', 'run-journal', 'rankMissionTools', 'independent-verifier']),
      patternIds: Object.freeze({
        primitives: Object.freeze([primitive.patternId, recoveryPrimitive.patternId]),
        pattern: pattern.patternId,
        patternSystem: system.patternId,
        metaPattern: meta.patternId
      }),
      type: 'tool_ordering_algorithm',
      title: 'Adaptive tool ordering',
      preconditions: list([
        'Isolated candidate activation is enabled',
        'Goal is an engineering observation, inspection or repair'
      ]),
      observableEffects: list([
        'Authorized tools keep membership',
        'Valid observations are reused and stale observations are reread',
        'workspace_read_file precedes writes when source is unread'
      ]),
      costProfile: Object.freeze({ maxObservations: 8, maxCostUnits: 8, maxRisk: 'read' }),
      evidenceRequirements: list([
        'Frozen evaluation digest bound',
        'Independent holdout verification passed',
        'Source digest matches admitted algorithm'
      ]),
      validityScope: Object.freeze({
        domains: Object.freeze(['tool_ordering', 'code_development']),
        tenantScope
      }),
      falsificationConditions: list([
        'Holdout correctness drops',
        'Stale evidence is reused as current',
        'The algorithm grants tools or skips authorization'
      ]),
      primitives: Object.freeze([primitive.title, recoveryPrimitive.title]),
      algorithm: Object.freeze({
        ...algorithm,
        sourceReceipts: Object.freeze(resolvedReceipts.map(item => ({ id: item.id, hash: item.hash })))
      })
    });
    const skill = Object.freeze({
      ...body,
      status: 'candidate',
      evidenceLayers: Object.freeze({
        journalIntegrity: 'valid',
        provenance: 'matched',
        semanticSupport: 'supported',
        causalEvidence: verification.improved === true ? 'supported' : 'unsupported',
        generalization: 'holdout_passed'
      }),
      verifiedHistory: Object.freeze([]),
      skillSha256: digest(body)
    });
    await recordSkill(skill, 'candidate');
    return skill;
  }

  async function admitSkill({ skillId, verification, signal = null } = {}) {
    const skill = skills.get(skillId);
    if (!skill) fail('COGNITIVE_SKILL_NOT_FOUND');
    if (canonicalJson(skill.verificationRequirements) !== canonicalJson(FROZEN_SKILL_VERIFICATION)) {
      fail('COGNITIVE_SKILL_VERIFICATION_TAMPERED');
    }
    if (typeof verifySkill !== 'function') fail('COGNITIVE_SKILL_PROOF_GATE_FAILED');
    let proof;
    try {
      proof = await verifySkill({ skill: structuredClone(skill), verification });
    } catch {
      fail('COGNITIVE_SKILL_PROOF_GATE_FAILED');
    }
    if (proof?.verified !== true || proof?.independent !== true || proof?.status !== 'passed' ||
        proof?.verifierId !== FROZEN_SKILL_VERIFICATION.verifierId ||
        proof?.skillSha256 !== skill.skillSha256) {
      fail('COGNITIVE_SKILL_PROOF_GATE_FAILED');
    }
    // Commit the verified outcome only if the caller still owns a live experiment.
    if (signal?.aborted) return null;
    // Pattern admission requires a journal-bound independent proof. Investigation
    // already records that proof earlier; algorithm skills record it here.
    if (skill.algorithm) {
      if (!HASH.test(proof.evidenceDigest ?? '')) fail('COGNITIVE_SKILL_PROOF_GATE_FAILED');
      await journal.append({
        kind: 'cognition',
        name: 'cognition.skill_verified',
        status: 'completed',
        input: { skillId: skill.skillId, skillSha256: skill.skillSha256 },
        output: {
          status: 'passed',
          independent: true,
          verifierId: proof.verifierId,
          evidenceDigest: proof.evidenceDigest,
          skillSha256: skill.skillSha256,
          grantsPermission: false
        }
      });
    }
    const patternIds = [
      ...skill.patternIds.primitives, skill.patternIds.pattern,
      skill.patternIds.patternSystem, skill.patternIds.metaPattern
    ];
    const admissionScope = skill.algorithm
      ? (skill.validityScope?.domains?.[0] ?? 'tool_ordering')
      : 'investigation';
    for (const patternId of patternIds) {
      await patternEngine.recordOutcome({
        patternId,
        outcome: 'proven_in_scope',
        scope: admissionScope,
        evidenceRefs: [skill.skillSha256, proof.evidenceDigest].filter(item => typeof item === 'string'),
        conclusion: skill.algorithm
          ? 'Independent verifier admitted the tool-ordering algorithm in the declared scope.'
          : 'Independent investigation verifier admitted the skill in the declared scope.',
        baselineDigest: proof.baselineDigest ?? null,
        candidateDigest: proof.candidateDigest ?? skill.skillSha256
      });
    }
    const admitted = Object.freeze({
      ...skill,
      status: 'proven_in_scope',
      proofDigest: digest(proof),
      verifiedHistory: Object.freeze([
        ...(skill.verifiedHistory ?? []),
        Object.freeze({
          at: new Date().toISOString(),
          status: 'proven_in_scope',
          verifierId: proof.verifierId,
          evidenceDigest: proof.evidenceDigest ?? null,
          skillSha256: skill.skillSha256
        })
      ])
    });
    await recordSkill(admitted, 'proven_in_scope');
    return admitted;
  }

  function evaluateApplicability({ skill, goal = '', domain = null, tenantScope: requestedTenant = tenantScope } = {}) {
    if (!skill) return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'SKILL_MISSING' });
    if (skill.validityScope?.tenantScope && skill.validityScope.tenantScope !== requestedTenant) {
      return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'TENANT_MISMATCH' });
    }
    if (skill.status === 'retired' || skill.status === 'superseded') {
      return Object.freeze({ decision: skill.status, applicable: false, reason: 'SKILL_INACTIVE' });
    }
    const eligibility = backingEligibility(skill);
    if (eligibility === 'invalid') {
      return Object.freeze({ decision: 'retired', applicable: false, reason: 'BACKING_PATTERN_INVALID' });
    }
    if (skill.status === 'needs_reverification' || eligibility !== 'eligible') {
      return Object.freeze({ decision: 'needs_reverification', applicable: false, reason: 'REVERIFICATION_REQUIRED' });
    }
    if (skill.status !== 'proven_in_scope') {
      return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'NOT_PROVEN' });
    }
    if (skill.algorithm) {
      if (domain && !skill.validityScope.domains.includes(domain) &&
          !skill.validityScope.domains.includes('tool_ordering')) {
        return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'DOMAIN_MISMATCH' });
      }
      const engineering = /\b(?:läs|read|repair|reparera|inspect|inspektera|src\/|workspace|verifiera|verify|debug|kod|file|fil|tool ordering|verktyg)\b/i
        .test(String(goal ?? ''));
      if (goal && !engineering) {
        return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'PRECONDITION_MISMATCH' });
      }
      if (/\b(?:latest|senaste|news|nyheter)\b/i.test(String(goal ?? ''))) {
        return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'PRECONDITION_MISMATCH' });
      }
      return Object.freeze({ decision: 'applicable', applicable: true, reason: null });
    }
    if (domain && !skill.validityScope.domains.includes(domain) &&
        !skill.validityScope.domains.includes('investigation')) {
      return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'DOMAIN_MISMATCH' });
    }
    // Require a locator or explicit investigation intent, not a substring
    // of an English precondition (for example "and", "page" or "read").
    const matched = /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/|https?:\/\/|\b(?:investigation|source_investigation|web_observation)\b/i.test(goal) ||
      (/\b(?:inspect|find|observe|trace|locate|investigate|granska|hitta|undersök|spåra)\b/i.test(goal) &&
       /\b(?:route|handler|class|function|symbol|repository|implementation|source|kodbas|källkod|funktion|klass)\b|\b\w+\.\w+\b/i.test(goal));
    if (goal && !matched) {
      return Object.freeze({ decision: 'not_applicable', applicable: false, reason: 'PRECONDITION_MISMATCH' });
    }
    return Object.freeze({ decision: 'applicable', applicable: true, reason: null });
  }

  async function retrieveSkills({ query = '', domain = null, limit = 4, tenantScope: requestedTenant = tenantScope } = {}) {
    await patternEngine.retrieve({
      query, domain, limit: Math.min(20, Math.max(limit, 5)), includeCandidates: false
    }).catch(() => []);
    const queryTokens = String(query ?? '').toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
    const skillScore = skill => {
      const haystack = [
        skill?.title, skill?.type,
        ...(skill?.preconditions ?? []),
        ...(skill?.observableEffects ?? []),
        ...(skill?.validityScope?.domains ?? [])
      ].join(' ').toLowerCase();
      const overlap = queryTokens.filter(token => haystack.includes(token)).length;
      const provenBoost = skill?.status === 'proven_in_scope' ? 8 : 0;
      const verifiedBoost = Array.isArray(skill?.sourceReceipts) && skill.sourceReceipts.length ? 3 : 0;
      return overlap * 4 + provenBoost + verifiedBoost;
    };
    const proven = [...skills.values()]
      .filter(skill => evaluateApplicability({ skill, goal: query, domain, tenantScope: requestedTenant }).applicable)
      .sort((left, right) => skillScore(right) - skillScore(left) || String(left.skillId).localeCompare(String(right.skillId)))
      .slice(0, limit)
      .map(skill => structuredClone(skill));
    if (proven.length >= limit) return proven;
    const laboratory = [...laboratoryReuse.values()]
      .filter(experience => laboratoryReuseApplicable(experience, query))
      .slice(0, limit - proven.length)
      .map(experience => structuredClone(experience));
    if (proven.length + laboratory.length >= limit) return [...proven, ...laboratory];
    const acquired = [...acquiredCapabilities.values()]
      .filter(experience => acquiredCapabilityApplicable(experience, query))
      .slice(0, limit - proven.length - laboratory.length)
      .map(experience => structuredClone(experience));
    return [...proven, ...laboratory, ...acquired];
  }

  function acquiredCapabilityApplicable(experience, query) {
    if (experience?.eligible !== true || !laboratoryReuseBenefit(experience).measuredBenefit || experience.authority !== 'reference_only' ||
        experience.grantsPermission !== false || experience.revoked === true) return false;
    const text = String(query ?? '');
    if (experience.name && text.toLowerCase().includes(String(experience.name).toLowerCase())) return true;
    return /\b(?:laboratory_tree_inspect|acquired capability|tree digest|candidate world|construction repair)\b/i.test(text);
  }

  function laboratoryReuseApplicable(experience, query) {
    if (experience?.eligible !== true || !laboratoryReuseBenefit(experience).measuredBenefit || experience.authority !== 'reference_only' ||
        experience.grantsPermission !== false) return false;
    return /\b(?:laboratory|reuse|project_build|install|restore|continuity|laboratorium|återanvänd)\b/i.test(String(query ?? ''));
  }

  async function recordLaboratoryReuseExperience({
    experience, sourceReceipts, experienceId = 'lab-reuse-continuity'
  } = {}) {
    if (!await journal.verify()) fail('COGNITIVE_SKILL_JOURNAL_INTEGRITY_FAILED');
    if (!isRecord(experience) || !ID.test(experienceId) || !Array.isArray(sourceReceipts) ||
        sourceReceipts.length < 1 || sourceReceipts.length > 8) {
      fail('COGNITIVE_SKILL_EXPERIENCE_INVALID');
    }
    resolveJournalReceipts(sourceReceipts);
    if (experience.independentVerification?.status !== 'passed' ||
        experience.independentVerification?.independent !== true) {
      fail('LABORATORY_REUSE_UNVERIFIED');
    }
    if (!laboratoryReuseBenefit(experience).eligible || experience.measuredBenefit !== true) {
      fail('LABORATORY_REUSE_BENEFIT_UNPROVEN');
    }
    const recorded = Object.freeze({
      schema: 'nyaninja/laboratory-reuse-experience/v1',
      experienceId,
      skillId: experienceId,
      skillSha256: digest({
        experienceId,
        cacheHits: experience.cacheHits,
        coldMs: experience.coldMs ?? null,
        warmMs: experience.warmMs ?? null,
        evidenceDigest: experience.evidenceDigest ?? null
      }),
      cacheHits: experience.cacheHits,
      coldMs: experience.coldMs ?? null,
      warmMs: experience.warmMs ?? null,
      evidenceDigest: experience.evidenceDigest ?? null,
      eligible: true,
      authority: 'reference_only',
      grantsPermission: false,
      changesApproval: false,
      changesBudget: false,
      changesVerification: false
    });
    await journal.append({
      kind: 'cognition',
      name: 'cognition.laboratory_reuse_recorded',
      status: 'completed',
      input: { experienceId, cacheHits: recorded.cacheHits },
      output: { experience: recorded, authority: 'reference_only', grantsPermission: false }
    });
    laboratoryReuse.set(experienceId, recorded);
    return recorded;
  }

  async function recordAcquiredCapabilityExperience({
    experience, sourceReceipts, experienceId = 'acquired-tree-inspect'
  } = {}) {
    if (!await journal.verify()) fail('COGNITIVE_SKILL_JOURNAL_INTEGRITY_FAILED');
    if (!isRecord(experience) || !ID.test(experienceId) || !Array.isArray(sourceReceipts) ||
        sourceReceipts.length < 1 || sourceReceipts.length > 8) {
      fail('COGNITIVE_SKILL_EXPERIENCE_INVALID');
    }
    resolveJournalReceipts(sourceReceipts);
    if (experience.independentVerification?.status !== 'passed' ||
        experience.independentVerification?.independent !== true) {
      fail('ACQUIRED_CAPABILITY_UNVERIFIED');
    }
    if (experience.verificationDigest != null && !HASH.test(experience.verificationDigest)) {
      fail('ACQUIRED_CAPABILITY_VERIFICATION_UNBOUND');
    }
    if (experience.packageIdentity != null && !HASH.test(experience.packageIdentity)) {
      fail('ACQUIRED_CAPABILITY_PACKAGE_UNBOUND');
    }
    if (experience.algorithmContractDigest != null && !HASH.test(experience.algorithmContractDigest)) {
      fail('ACQUIRED_CAPABILITY_ALGORITHM_UNBOUND');
    }
    if (experience.revoked === true) fail('ACQUIRED_CAPABILITY_REVOKED');
    const recorded = Object.freeze({
      schema: 'nyaninja/acquired-capability-experience/v1',
      experienceId,
      skillId: experienceId,
      name: experience.name ?? 'laboratory_tree_inspect',
      version: experience.version ?? '1.0.0',
      verificationDigest: experience.verificationDigest ?? null,
      packageIdentity: experience.packageIdentity ?? null,
      executableDigest: experience.executableDigest ?? null,
      algorithmContractDigest: experience.algorithmContractDigest ?? null,
      skillSha256: digest({
        experienceId,
        name: experience.name ?? 'laboratory_tree_inspect',
        verificationDigest: experience.verificationDigest ?? null,
        packageIdentity: experience.packageIdentity ?? null,
        executableDigest: experience.executableDigest ?? null,
        ...(experience.algorithmContractDigest ? { algorithmContractDigest: experience.algorithmContractDigest } : {})
      }),
      eligible: true,
      revoked: false,
      authority: 'reference_only',
      grantsPermission: false,
      changesApproval: false,
      changesBudget: false,
      changesVerification: false
    });
    await journal.append({
      kind: 'cognition',
      name: 'cognition.acquired_capability_recorded',
      status: 'completed',
      input: { experienceId, name: recorded.name },
      output: { experience: recorded, authority: 'reference_only', grantsPermission: false }
    });
    acquiredCapabilities.set(experienceId, recorded);
    return recorded;
  }

  async function retireSkill({ skillId, reason = 'falsified' } = {}) {
    const skill = skills.get(skillId);
    if (!skill) fail('COGNITIVE_SKILL_NOT_FOUND');
    const retired = Object.freeze({
      ...skill,
      status: 'retired',
      verifiedHistory: Object.freeze([
        ...(skill.verifiedHistory ?? []),
        Object.freeze({ at: new Date().toISOString(), status: 'retired', reason: String(reason).slice(0, 240) })
      ])
    });
    await recordSkill(retired, 'retired');
    return retired;
  }

  async function markSkillForReverification({ skillId, reason = 'scope_changed' } = {}) {
    const skill = skills.get(skillId);
    if (!skill) fail('COGNITIVE_SKILL_NOT_FOUND');
    const pending = Object.freeze({
      ...skill,
      status: 'needs_reverification',
      verifiedHistory: Object.freeze([
        ...(skill.verifiedHistory ?? []),
        Object.freeze({ at: new Date().toISOString(), status: 'needs_reverification', reason: String(reason).slice(0, 240) })
      ])
    });
    await recordSkill(pending, 'needs_reverification');
    return pending;
  }

  async function composeSkills({ skillIds, title = 'Composed investigation strategy' } = {}) {
    if (!Array.isArray(skillIds) || skillIds.length < 2) fail('COGNITIVE_SKILL_COMPOSITION_INVALID');
    const selected = skillIds.map(id => skills.get(id));
    if (selected.some(skill => !skill || skill.status !== 'proven_in_scope' || backingEligibility(skill) !== 'eligible')) {
      fail('COGNITIVE_SKILL_COMPOSITION_UNPROVEN');
    }
    const system = await patternEngine.compose({
      parentPatternIds: selected.map(skill => skill.patternIds.metaPattern),
      title,
      purpose: 'Combine independently verified investigation skills.',
      mechanism: 'Apply each skill only inside its declared preconditions and validity scope.',
      invariants: ['Skills cannot expand authority', 'Unverified experience stays a hypothesis'],
      preconditions: selected.flatMap(skill => skill.preconditions).slice(0, 12),
      targetEngine: 'operator-mission-runtime',
      applicability: ['investigation', 'source_investigation', 'web_observation'],
      falsificationTest: 'A composed strategy reuses a retired or unverified skill.',
      blastRadius: 'Reference strategy only.',
      sourceObservationIds: []
    });
    return Object.freeze({
      schema: 'nyaninja/cognitive-skill-composition/v1',
      patternSystemId: system.patternId,
      skillIds: Object.freeze([...skillIds]),
      authority: 'reference_only',
      grantsPermission: false
    });
  }

  async function selectNextObservation({
    prior, experiments, maxCostUnits = 8, calibration = null, riskLimit = 'read'
  } = {}) {
    if (riskLimit !== 'read') fail('COGNITIVE_SKILL_RISK_LIMIT');
    const selection = selectActiveResearchExperiment({ prior, experiments, maxCostUnits });
    const reliability = calibration?.hitRate;
    const ranked = selection.ranked.map(item => {
      const experiment = experiments.find(row => row.id === item.id);
      const observedReliability = Number.isFinite(experiment?.reliability) ? experiment.reliability
        : Number.isFinite(reliability) ? reliability : 0.5;
      const riskPenalty = experiment?.risk === 'read' || experiment?.risk == null ? 0 : 1;
      return {
        ...item,
        reliability: observedReliability,
        risk: experiment?.risk ?? 'read',
        skillUtility: item.admission === 'eligible' && riskPenalty === 0
          ? (item.informationGainBits * observedReliability) / (1 + item.costUnits)
          : -1
      };
    }).sort((a, b) => b.skillUtility - a.skillUtility || a.costUnits - b.costUnits || a.id.localeCompare(b.id));
    const selected = ranked.find(item => item.skillUtility >= 0) ?? null;
    return Object.freeze({
      selection,
      ranked,
      selectedExperimentId: selected?.id ?? null,
      authority: 'advisory_only',
      grantsPermission: false
    });
  }

  return Object.freeze({
    hydrate, hydrateProjectMemory, getSkill, crystallizeInvestigationSkill, crystallizeAlgorithmSkill, admitSkill, retrieveSkills,
    recordLaboratoryReuseExperience, recordAcquiredCapabilityExperience,
    evaluateApplicability, retireSkill, markSkillForReverification, composeSkills,
    selectNextObservation, summarizeCalibration: ({ projectId: scopedProjectId = null } = {}) =>
      summarizePredictionCalibration({ journal, projectId: scopedProjectId })
  });
}

export function verifyCognitiveSkill(skill) {
  try {
    if (!isRecord(skill) || skill.schema !== COGNITIVE_SKILL_SCHEMA || !HASH.test(skill.skillSha256 ?? '')) {
      return false;
    }
    const { skillSha256, status, evidenceLayers, proofDigest, verifiedHistory, ...body } = skill;
    return digest(body) === skillSha256 &&
      canonicalJson(skill.verificationRequirements) === canonicalJson(FROZEN_SKILL_VERIFICATION) &&
      skill.authority === 'reference_only' && skill.grantsPermission === false &&
      skill.changesApproval === false && skill.changesBudget === false && skill.changesVerification === false;
  } catch {
    return false;
  }
}
