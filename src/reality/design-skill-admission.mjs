/**
 * Admit a reusable design technique only from independently verified evidence.
 * Model claims, unverified screenshots and aesthetic scores cannot crystallize
 * a skill. Skills remain reference-only and reuse techniques, not finished designs.
 */
export const DESIGN_SKILL_SCHEMA = 'nyaninja/design-skill-admission/v1';
const SHA256 = /^[a-f0-9]{64}$/;

export function admitDesignRepairSkill({
  technique = null, context = null, evidence = null, prerequisites = [],
  falsification = [], verification = null
} = {}) {
  if (typeof technique !== 'string' || technique.trim().length < 8 || technique.length > 240) {
    return Object.freeze({ schema: DESIGN_SKILL_SCHEMA, status: 'rejected', reason: 'TECHNIQUE_INVALID' });
  }
  if (typeof context !== 'string' || context.trim().length < 4) {
    return Object.freeze({ schema: DESIGN_SKILL_SCHEMA, status: 'rejected', reason: 'CONTEXT_REQUIRED' });
  }
  if (!verification || verification.independent !== true || verification.status !== 'passed' ||
      !SHA256.test(verification.proofDigest ?? '') || typeof verification.verifierId !== 'string') {
    return Object.freeze({ schema: DESIGN_SKILL_SCHEMA, status: 'not_run', reason: 'INDEPENDENT_VERIFICATION_REQUIRED' });
  }
  if (!evidence || evidence.kind !== 'browser_measurement' || !SHA256.test(evidence.artifactDigest ?? '') ||
      !SHA256.test(evidence.screenshotDigest ?? '')) {
    return Object.freeze({ schema: DESIGN_SKILL_SCHEMA, status: 'rejected', reason: 'BROWSER_EVIDENCE_REQUIRED' });
  }
  if (!Array.isArray(falsification) || !falsification.length) {
    return Object.freeze({ schema: DESIGN_SKILL_SCHEMA, status: 'rejected', reason: 'FALSIFICATION_REQUIRED' });
  }
  return Object.freeze({
    schema: DESIGN_SKILL_SCHEMA,
    status: 'admitted',
    technique: technique.trim(),
    context: context.trim().slice(0, 160),
    prerequisites: Array.isArray(prerequisites) ? prerequisites.slice(0, 8) : [],
    falsification: falsification.slice(0, 8),
    evidence: {
      artifactDigest: evidence.artifactDigest,
      screenshotDigest: evidence.screenshotDigest,
      viewport: evidence.viewport ?? null
    },
    verification: {
      independent: true,
      verifierId: verification.verifierId,
      proofDigest: verification.proofDigest
    },
    authority: 'reference_only',
    grantsPermission: false,
    learnsFinishedDesign: false
  });
}
