/**
 * Connect Adaptive Product Intelligence gaps to the existing Mission journal,
 * Research Memory, Research Frontier and intelligence pulse.
 *
 * This is not a second research engine. It only journals compact, digest-bound
 * receipts that the existing pulse, hydration and Pattern Engine already read.
 */
import { compileProductResearchMemory } from './adaptive-product-intelligence.mjs';
import {
  compactResearchPlanReceipt, compactResearchVerificationReceipt
} from './research-journal-capsule.mjs';

export const PRODUCT_KNOWLEDGE_GAP_TOOL = 'product_knowledge_gap';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function researchId(value) {
  const cleaned = String(value || 'gap').toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^[^a-z]+/, '');
  return (cleaned.length >= 2 ? cleaned : 'gap_item').slice(0, 48);
}

function frontierId(value) {
  const cleaned = String(value || 'product-gap').toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z]+/, '');
  return (cleaned.length >= 2 ? cleaned : 'product-gap').slice(0, 48);
}

export function productKnowledgeGapsFromReality(productReality) {
  const gaps = Array.isArray(productReality?.knowledgeGaps) ? productReality.knowledgeGaps : [];
  return gaps.slice(0, 8).map(gap => ({
    id: researchId(gap?.id || ('gap_' + (gap?.invariant || 'unknown'))),
    invariant: text(gap?.invariant, 40) || 'unknown',
    question: text(gap?.question, 400) || 'Which product invariant remains unverified?',
    reason: text(gap?.reason, 240) || 'Independent observation did not prove the invariant.',
    requiredEvidence: Array.isArray(gap?.requiredEvidence)
      ? gap.requiredEvidence.map(item => text(item, 200)).filter(Boolean).slice(0, 8)
      : ['independent observation'],
    priority: Number.isInteger(gap?.priority) && gap.priority >= 1 && gap.priority <= 5 ? gap.priority : 4
  })).filter(gap => gap.requiredEvidence.length > 0);
}

export function latestProductKnowledgeGapReceipt(journal) {
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  return [...entries].reverse().find(entry =>
    entry?.kind === 'tool' && entry?.name === PRODUCT_KNOWLEDGE_GAP_TOOL) ?? null;
}

export function productGapFrontierQuestions(journal) {
  const receipt = latestProductKnowledgeGapReceipt(journal);
  const gaps = Array.isArray(receipt?.output?.gaps) ? receipt.output.gaps : [];
  return gaps.slice(0, 2).map(gap => ({
    id: frontierId('product-' + (gap.invariant || gap.id)),
    question: text(gap.question, 400),
    frequency: 0.8,
    consequence: 0.85,
    uncertainty: gap.priority >= 5 ? 0.8 : 0.65,
    potentialImprovement: 0.75,
    experimentCostUnits: 1
  })).filter(item => item.question);
}

export function productResearchMemoryGaps(journal) {
  const receipt = latestProductKnowledgeGapReceipt(journal);
  const gaps = Array.isArray(receipt?.output?.gaps) ? receipt.output.gaps : [];
  return gaps.slice(0, 8).map(gap => ({
    id: researchId(gap.id),
    question: text(gap.question, 400) || 'Which product invariant remains unverified?',
    reason: text(gap.reason, 240) || 'Independent observation did not prove the invariant.',
    requiredEvidence: Array.isArray(gap.requiredEvidence) && gap.requiredEvidence.length
      ? gap.requiredEvidence.slice(0, 8) : ['independent observation'],
    resolvesOnMetrics: ['proven_ratio'],
    priority: Number.isInteger(gap.priority) ? gap.priority : 4
  }));
}

/**
 * Journal a product competence gap so consolidation and the existing pulse can
 * wake a research question. Missing product reality stays not_run.
 */
export async function journalProductKnowledgeGaps({ journal, productReality, question } = {}) {
  if (!journal || typeof journal.append !== 'function') {
    return { status: 'not_run', reason: 'PRODUCT_GAP_JOURNAL_UNAVAILABLE' };
  }
  if (!isRecord(productReality) || productReality.reason === 'PRODUCT_REALITY_NOT_APPLICABLE') {
    return { status: 'not_run', reason: productReality?.reason || 'PRODUCT_REALITY_NOT_OBSERVED' };
  }
  const observedGaps = productKnowledgeGapsFromReality(productReality);
  const gaps = observedGaps.length ? observedGaps : ['not_run', 'failed'].includes(productReality.status) ? [{
    id: 'gap_product_observation',
    invariant: 'observation',
    question: 'What independent observation is required before this product can be verified?',
    reason: text(productReality.reason, 240) || 'The product probe did not produce an independent observation.',
    requiredEvidence: ['independent browser or runtime observation'],
    priority: 5
  }] : [];
  const failed = productReality.status === 'failed' || gaps.some(gap =>
    String(gap.reason).includes('contradicted') || productReality.reasons?.includes('INVARIANT_FAILED:' + gap.invariant));
  const status = failed ? 'failed' : gaps.length ? 'not_run' : ['passed', 'ok'].includes(productReality.status) ? 'ok' : 'not_run';
  let research = null;
  try {
    research = compileProductResearchMemory({
      question: text(question, 1200) || 'Which product invariants remain unverified?',
      judgement: {
        proven: productReality.proven ?? [],
        unproven: productReality.unproven ?? gaps.map(gap => gap.invariant),
        requested: productReality.requested ?? [],
        reasons: productReality.reasons ?? [],
        status: productReality.status
      },
      gaps,
      observations: productReality.observations ?? null
    });
  } catch (error) {
    research = { status: 'not_run', reason: String(error?.message || 'PRODUCT_RESEARCH_MEMORY_FAILED').slice(0, 120) };
  }

  const gapReceipt = await journal.append({
    kind: 'tool',
    name: PRODUCT_KNOWLEDGE_GAP_TOOL,
    status,
    input: { artifactDigest: productReality.artifactDigest ?? null },
    output: {
      schema: 'nyaninja/product-knowledge-gap/v1',
      status,
      gapCount: gaps.length,
      gaps,
      researchMemorySha256: research?.memory?.memorySha256 ?? null,
      planSha256: research?.planSha256 ?? null,
      verificationSha256: research?.verification?.verificationSha256 ?? null
    }
  });

  const receipts = [gapReceipt];
  if (research?.plan && research?.verification) {
    try {
      receipts.push(await journal.append({
        kind: 'tool',
        name: 'mission_autonomous_research_plan',
        status: 'ok',
        input: { source: PRODUCT_KNOWLEDGE_GAP_TOOL },
        output: compactResearchPlanReceipt(research.plan)
      }));
      receipts.push(await journal.append({
        kind: 'tool',
        name: 'mission_research_independent_verify',
        status: 'ok',
        input: { source: PRODUCT_KNOWLEDGE_GAP_TOOL, experimentId: 'observe_invariants' },
        output: compactResearchVerificationReceipt(research.verification)
      }));
    } catch (error) {
      receipts.push(await journal.append({
        kind: 'tool',
        name: 'mission_research_independent_verify',
        status: 'not_run',
        input: { source: PRODUCT_KNOWLEDGE_GAP_TOOL },
        output: { reason: String(error?.message || 'PRODUCT_RESEARCH_CAPSULE_FAILED').slice(0, 120) }
      }));
    }
  }
  return { status, gapCount: gaps.length, receipts, researchMemorySha256: research?.memory?.memorySha256 ?? null };
}
