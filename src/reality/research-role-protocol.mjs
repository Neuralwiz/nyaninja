import { createHash } from 'node:crypto';

export const RESEARCH_ROLE_PROTOCOL_SCHEMA = 'nyaninja/research/role-protocol/v1';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const sha256 = value => createHash('sha256').update(canonical(value)).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value, max = 1200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/**
 * Defines isolated role briefs and their information boundaries.
 * This is an orchestration contract; it does not invoke language models.
 */
export function compileResearchRoleProtocol({ question, evidence = [], constraints = [] } = {}) {
  if (!validText(question) || !Array.isArray(evidence) || evidence.length > 128 ||
      evidence.some(item => !isObject(item) || !validText(item.id, 64) || !validText(item.description, 800)) ||
      !Array.isArray(constraints) || constraints.length > 32 || constraints.some(item => !validText(item, 500))) {
    throw new Error('RESEARCH_ROLE_PROTOCOL_INPUT_INVALID');
  }
  const shared = { question, evidence: evidence.map(item => ({ id: item.id, description: item.description,
    provenance: item.provenance ?? 'unspecified' })), constraints: [...constraints] };
  const roles = [
    { id: 'hypothesis_scout_a', stage: 'independent_hypothesis', dependsOn: [],
      visibleInputs: ['question','evidence','constraints'], hiddenInputs: ['other_hypothesis_outputs','adversarial_review','experiment_results'],
      task: 'Independently propose the strongest plausible explanatory hypotheses. State predictions, falsifiers, assumptions and evidence references. Do not infer consensus.',
      outputContract: ['hypotheses','predictions','falsifiers','assumptions','evidenceRefs'] },
    { id: 'hypothesis_scout_b', stage: 'independent_hypothesis', dependsOn: [],
      visibleInputs: ['question','evidence','constraints'], hiddenInputs: ['other_hypothesis_outputs','adversarial_review','experiment_results'],
      task: 'Independently explore alternative mechanisms and explanations for the same question. Do not inspect or imitate another scout output. State predictions, falsifiers, assumptions and evidence references.',
      outputContract: ['hypotheses','predictions','falsifiers','assumptions','evidenceRefs'] },
    { id: 'adversarial_reviewer', stage: 'adversarial_review', dependsOn: ['hypothesis_scout_a','hypothesis_scout_b'],
      visibleInputs: ['question','evidence','constraints','all_hypothesis_outputs'],
      hiddenInputs: ['experiment_results','verifier_verdicts'],
      task: 'Attempt to falsify every proposed hypothesis. Find counterexamples, confounders, missing controls and observations that would distinguish alternatives. Treat challenges as proposals, not facts.',
      outputContract: ['targetHypothesisId','counterexample','confounder','discriminatingTest','evidenceRef'] },
    { id: 'experiment_designer', stage: 'experiment_design', dependsOn: ['hypothesis_scout_a','hypothesis_scout_b','adversarial_reviewer'],
      visibleInputs: ['question','evidence','constraints','all_hypothesis_outputs','adversarial_review','knowledge_gaps','budget'],
      hiddenInputs: ['unverified_model_conclusions'],
      task: 'Design bounded tests that directly target unresolved knowledge gaps and discriminate competing hypotheses. Declare numeric acceptance criteria, units, cost, required evidence, falsification conditions and execution class. Explain why each test is preferable for the stated gap.',
      outputContract: ['experiment','targetsGapIds','discriminates','acceptanceCriteria','costUnits','executionClass','selectionRationale'] },
    { id: 'independent_verifier', stage: 'verification', dependsOn: ['experiment_execution'],
      visibleInputs: ['approved_plan','source_linked_observations','predeclared_criteria'],
      hiddenInputs: ['role_preferences','desired_conclusion'],
      task: 'Recompute the predeclared numeric criteria from the supplied source-linked observations. Return unknown when measurements are missing or units mismatch. Do not reinterpret criteria after seeing results.',
      outputContract: ['checks','verdict','limitations','verificationReceipt'] },
    { id: 'memory_curator', stage: 'memory_update', dependsOn: ['independent_verifier'],
      visibleInputs: ['verified_receipts','prior_memory','unresolved_gaps','candidate_followup_experiments'],
      hiddenInputs: ['unverified_role_claims','unverified_experiment_summaries'],
      task: 'Retain verified successes, counterexamples and inconclusive outcomes. Turn missing or incompatible observations into explicit gaps and preserve the evidence lineage. Never promote a claim beyond its receipt.',
      outputContract: ['verifiedHistory','knowledgeGaps','nextIteration','memoryReceipt'] }
  ];
  const body = { schema: RESEARCH_ROLE_PROTOCOL_SCHEMA, question, sharedContext: shared,
    independence: { hypothesisScoutsShareOnly: ['question','evidence','constraints'],
      hypothesisScoutOutputsAreHiddenFromEachOther: true, adversarialReviewStartsAfterBothScouts: true,
      verificationIsSeparatedFromHypothesisGeneration: true, memoryAcceptsOnlyVerifiedReceipts: true },
    roles };
  return { ...body, protocolSha256: sha256(body) };
}

export function verifyResearchRoleProtocol(protocol) {
  try {
    if (!isObject(protocol) || protocol.schema !== RESEARCH_ROLE_PROTOCOL_SCHEMA ||
        typeof protocol.protocolSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(protocol.protocolSha256)) return false;
    const { protocolSha256, ...body } = protocol;
    return sha256(body) === protocolSha256;
  } catch { return false; }
}
