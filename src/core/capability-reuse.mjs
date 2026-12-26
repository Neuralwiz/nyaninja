/**
 * Evidence-driven reuse over existing packages, skills and journal receipts.
 * Existence of a verified method is not enough: reuse requires applicability,
 * current validity and recorded benefit. This module writes no store and grants
 * no permission.
 */
import { assessAcquiredCapabilityValidity } from './capability-validity.mjs';
import { classifyCapabilityFailure } from './capability-experience.mjs';
import { classifyToolOutcome } from './tool-outcome-classification.mjs';

export const CAPABILITY_REUSE_SCHEMA = 'nyaninja/capability-reuse/v1';

const DISPROVING_FAILURES = new Set(['strategy', 'capability', 'unknown_side_effect']);

function identityOf(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  return candidate.identity ?? candidate.packageIdentity ?? candidate.skillSha256 ??
    candidate.skillId ?? candidate.experienceId ?? candidate.name ?? null;
}

function namesOf(candidate) {
  return [candidate?.name, candidate?.skillId, candidate?.experienceId, candidate?.identity, candidate?.packageIdentity]
    .filter(value => typeof value === 'string' && value);
}

function emptyLedger() {
  return { successes: 0, failures: 0, last: null, measuredBenefit: null, stale: false };
}

export function projectReuseOutcomes(receipts = []) {
  const byKey = new Map();
  const touch = key => {
    if (!byKey.has(key)) byKey.set(key, emptyLedger());
    return byKey.get(key);
  };
  for (const row of Array.isArray(receipts) ? receipts : []) {
    if (!row || typeof row !== 'object') continue;
    if (row.kind === 'cognition' && row.name === 'capability.reuse') {
      const keys = [row.input?.name, row.input?.identity, row.output?.name, row.output?.identity].filter(Boolean);
      for (const key of keys) {
        const ledger = touch(key);
        if (row.status === 'completed' && row.output?.decision === 'reuse') {
          ledger.successes += 1;
          ledger.last = 'success';
          if (row.output?.measuredBenefit === true) ledger.measuredBenefit = true;
        } else if (row.status === 'failed' || row.output?.decision === 'fallback') {
          ledger.failures += 1;
          ledger.last = 'failure';
          if (row.output?.measuredBenefit === false) ledger.measuredBenefit = false;
        }
      }
      continue;
    }
    if (row.kind === 'cognition' && row.name === 'cognition.skill_outcome') {
      const skillIds = Array.isArray(row.input?.skillIds) ? row.input.skillIds : [];
      const degraded = row.output?.degraded === true || row.status === 'failed';
      const improved = row.output?.measuredImprovement === true || row.output?.verifiedEffect === true;
      for (const skillId of skillIds) {
        const ledger = touch(skillId);
        if (degraded) {
          ledger.failures += 1;
          ledger.last = 'failure';
          ledger.measuredBenefit = false;
          ledger.stale = true;
        } else if (improved) {
          ledger.successes += 1;
          ledger.last = 'success';
          ledger.measuredBenefit = true;
        }
      }
      continue;
    }
    if (row.kind === 'cognition' && row.name === 'capability.acquisition' && row.output?.status === 'reused') {
      const key = row.output?.name;
      if (typeof key === 'string' && key) {
        const ledger = touch(key);
        ledger.successes += 1;
        ledger.last = 'success';
      }
      continue;
    }
    if (row.kind !== 'tool' || typeof row.name !== 'string') continue;
    const outcome = classifyToolOutcome(row);
    const failureClass = classifyCapabilityFailure(row);
    const ledger = touch(row.name);
    if (outcome === 'success') {
      ledger.successes += 1;
      ledger.last = 'success';
      continue;
    }
    if (DISPROVING_FAILURES.has(failureClass)) {
      ledger.failures += 1;
      ledger.last = 'failure';
    }
  }
  return byKey;
}

function ledgerFor(candidate, outcomes) {
  const merged = emptyLedger();
  for (const key of namesOf(candidate)) {
    const row = outcomes.get(key);
    if (!row) continue;
    merged.successes += row.successes;
    merged.failures += row.failures;
    if (row.last) merged.last = row.last;
    if (row.measuredBenefit === false) merged.measuredBenefit = false;
    else if (row.measuredBenefit === true && merged.measuredBenefit !== false) merged.measuredBenefit = true;
    if (row.stale) merged.stale = true;
  }
  return merged;
}

function skillApplicable(skill, problem) {
  if (!skill) return { applicable: false, reason: 'SKILL_MISSING' };
  if (skill.revoked === true || skill.status === 'retired' || skill.status === 'superseded') {
    return { applicable: false, reason: 'SKILL_INACTIVE' };
  }
  if (skill.status === 'needs_reverification') {
    return { applicable: false, reason: 'REVERIFICATION_REQUIRED' };
  }
  if (skill.authority && skill.authority !== 'reference_only') {
    return { applicable: false, reason: 'SKILL_AUTHORITY_REJECTED' };
  }
  if (skill.grantsPermission === true) {
    return { applicable: false, reason: 'SKILL_AUTHORITY_REJECTED' };
  }
  if (skill.schema === 'nyaninja/acquired-capability-experience/v1' ||
      skill.schema === 'nyaninja/laboratory-reuse-experience/v1') {
    if (skill.eligible !== true) return { applicable: false, reason: 'EXPERIENCE_INELIGIBLE' };
    return { applicable: true, reason: null };
  }
  if (skill.status && skill.status !== 'proven_in_scope') {
    return { applicable: false, reason: 'NOT_PROVEN' };
  }
  const domain = problem?.domain ?? null;
  if (domain && Array.isArray(skill.validityScope?.domains) &&
      !skill.validityScope.domains.includes(domain) &&
      !skill.validityScope.domains.includes('investigation') &&
      !skill.validityScope.domains.includes('tool_ordering')) {
    return { applicable: false, reason: 'DOMAIN_MISMATCH' };
  }
  return { applicable: true, reason: null };
}

function scoreCandidate(candidate, ledger) {
  const proven = candidate?.status === 'proven_in_scope' || candidate?.lifecycle === 'admitted' ? 8 : 0;
  const benefit = ledger.measuredBenefit === true ? 6 : 0;
  return (ledger.successes * 4) - (ledger.failures * 6) + proven + benefit;
}

function reject(candidate, reason) {
  return Object.freeze({
    identity: identityOf(candidate),
    name: candidate?.name ?? candidate?.skillId ?? null,
    reason
  });
}

export function assessReuseWorth({ candidate, ledger, validity = null } = {}) {
  if (validity && validity.applicable !== true) {
    return Object.freeze({ worthwhile: false, reason: validity.reason ?? 'CAPABILITY_NOT_APPLICABLE' });
  }
  if (!ledger) return Object.freeze({ worthwhile: true, reason: null });
  if (ledger.stale) return Object.freeze({ worthwhile: false, reason: 'REUSE_OUTCOME_STALE' });
  if (ledger.measuredBenefit === false) {
    return Object.freeze({ worthwhile: false, reason: 'REUSE_BENEFIT_DISPROVEN' });
  }
  if (ledger.last === 'failure' && ledger.failures > 0) {
    return Object.freeze({ worthwhile: false, reason: 'REUSE_PREVIOUSLY_FAILED' });
  }
  if (ledger.failures > ledger.successes && ledger.failures > 0) {
    return Object.freeze({ worthwhile: false, reason: 'REUSE_FAILURES_DOMINATE' });
  }
  return Object.freeze({ worthwhile: true, reason: null });
}

export function selectEvidenceDrivenReuse({
  problem = {},
  packages = [],
  skills = [],
  receipts = [],
  environmentGenome = null,
  previousGenome = null,
  cognitiveDelta = null,
  negativeKnowledge = [],
  currentRevocationGeneration = null
} = {}) {
  const outcomes = receipts instanceof Map ? receipts : projectReuseOutcomes(receipts);
  const rejected = [];
  const eligiblePackages = [];
  for (const pkg of Array.isArray(packages) ? packages : []) {
    const validity = assessAcquiredCapabilityValidity({
      pkg,
      environmentGenome,
      previousGenome,
      cognitiveDelta,
      negativeKnowledge,
      currentRevocationGeneration
    });
    if (pkg?.environmentDigest && problem?.resourceConstraints?.environmentDigest &&
        pkg.environmentDigest !== problem.resourceConstraints.environmentDigest) {
      rejected.push(reject(pkg, 'ENVIRONMENT_INCOMPATIBLE'));
      continue;
    }
    const worth = assessReuseWorth({ candidate: pkg, ledger: ledgerFor(pkg, outcomes), validity });
    if (worth.worthwhile !== true) {
      rejected.push(reject(pkg, worth.reason));
      continue;
    }
    eligiblePackages.push({ candidate: pkg, ledger: ledgerFor(pkg, outcomes), score: scoreCandidate(pkg, ledgerFor(pkg, outcomes)) });
  }
  eligiblePackages.sort((left, right) =>
    right.score - left.score || String(left.candidate.name).localeCompare(String(right.candidate.name)));

  const eligibleSkills = [];
  for (const skill of Array.isArray(skills) ? skills : []) {
    const applicability = skillApplicable(skill, problem);
    if (applicability.applicable !== true) {
      rejected.push(reject(skill, applicability.reason));
      continue;
    }
    const ledger = ledgerFor(skill, outcomes);
    const worth = assessReuseWorth({ candidate: skill, ledger });
    if (worth.worthwhile !== true) {
      rejected.push(reject(skill, worth.reason));
      continue;
    }
    eligibleSkills.push({
      candidate: skill,
      ledger,
      score: scoreCandidate(skill, ledger)
    });
  }
  eligibleSkills.sort((left, right) =>
    right.score - left.score || String(identityOf(left.candidate)).localeCompare(String(identityOf(right.candidate))));

  const selectedPackage = eligiblePackages[0]?.candidate ?? null;
  const selectedSkills = eligibleSkills.map(item => item.candidate);
  const decision = selectedPackage || selectedSkills.length ? 'reuse' : 'fallback';
  return Object.freeze({
    schema: CAPABILITY_REUSE_SCHEMA,
    decision,
    reason: decision === 'reuse' ? null : (rejected[0]?.reason ?? 'NO_WORTHWHILE_REUSE'),
    package: selectedPackage,
    skills: Object.freeze(selectedSkills),
    rejected: Object.freeze(rejected.slice(0, 12)),
    grantsPermission: false,
    authority: 'evidence_only'
  });
}

export function bindEvidenceDrivenSkillRetrieval(engine, { getReceipts } = {}) {
  if (!engine || typeof engine.retrieveSkills !== 'function') return engine;
  const retrieve = engine.retrieveSkills.bind(engine);
  return Object.freeze({
    ...engine,
    async retrieveSkills(args = {}) {
      const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? args.limit : 4;
      const retrieved = await retrieve({ ...args, limit: Math.min(20, Math.max(limit, 8)) });
      const receipts = typeof getReceipts === 'function' ? getReceipts() : [];
      const selection = selectEvidenceDrivenReuse({
        problem: { goal: args.query ?? '', domain: args.domain ?? null },
        skills: Array.isArray(retrieved) ? retrieved : [],
        receipts
      });
      return selection.skills.slice(0, limit).map(skill => structuredClone(skill));
    }
  });
}
