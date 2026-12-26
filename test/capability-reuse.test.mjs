import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { classifyCapabilityGap, createCapabilityRequirement } from '../src/core/capability-requirement.mjs';
import {
  bindEvidenceDrivenSkillRetrieval,
  projectReuseOutcomes,
  selectEvidenceDrivenReuse
} from '../src/core/capability-reuse.mjs';

const digest = 'a'.repeat(64);
const otherDigest = 'b'.repeat(64);

function admittedPackage(name, identity = digest) {
  return {
    name,
    version: '1.0.0',
    identity,
    executableDigest: identity,
    lifecycle: 'admitted',
    environmentDigest: digest,
    applicability: { domain: 'construction' },
    observableEffects: ['construction repair']
  };
}

test('reuse prefers the verified method with recorded benefit', () => {
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: null, desiredEffects: ['construction repair'], domain: 'construction' },
    packages: [
      admittedPackage('repair_slow', digest),
      admittedPackage('repair_fast', otherDigest)
    ],
    receipts: [
      {
        kind: 'cognition', name: 'capability.reuse', status: 'completed',
        input: { name: 'repair_fast', identity: otherDigest },
        output: { decision: 'reuse', measuredBenefit: true }
      }
    ]
  });
  assert.equal(selection.decision, 'reuse');
  assert.equal(selection.package.name, 'repair_fast');
  assert.equal(selection.grantsPermission, false);
});

test('failed reuse falls back instead of repeating a disproven method', () => {
  const pkg = admittedPackage('construction_repair');
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: 'construction_repair' },
    packages: [pkg],
    receipts: [
      {
        kind: 'cognition', name: 'capability.reuse', status: 'failed',
        input: { name: 'construction_repair', identity: digest },
        output: { decision: 'fallback', measuredBenefit: false, reason: 'CAPABILITY_PACKAGE_EXECUTION_FAILED' }
      }
    ]
  });
  assert.equal(selection.decision, 'fallback');
  assert.equal(selection.package, null);
  assert.equal(selection.reason, 'REUSE_BENEFIT_DISPROVEN');
});

test('stale environment knowledge is not reused', () => {
  const pkg = { ...admittedPackage('construction_repair'), environmentDigest: digest };
  const requirement = createCapabilityRequirement({
    requiredName: 'construction_repair',
    desiredEffects: ['construction repair'],
    resourceConstraints: { environmentDigest: otherDigest }
  });
  const gap = classifyCapabilityGap({
    requirement,
    registry: new ToolRegistry(),
    packages: [pkg]
  });
  assert.equal(gap.class, 'incompatible');
  assert.equal(gap.reason, 'ENVIRONMENT_INCOMPATIBLE');
});

test('gap classification falls back when the only matching package previously failed', () => {
  const requirement = createCapabilityRequirement({
    requiredName: 'construction_repair',
    desiredEffects: ['construction repair']
  });
  const gap = classifyCapabilityGap({
    requirement,
    registry: new ToolRegistry(),
    packages: [admittedPackage('construction_repair')],
    reuseOutcomes: [{
      kind: 'tool', name: 'construction_repair', status: 'failed',
      output: { status: 'failed', reason: 'CAPABILITY_PACKAGE_EXECUTION_FAILED' }
    }]
  });
  assert.equal(gap.class, 'missing');
  assert.equal(gap.missing, true);
  assert.equal(gap.reuse, null);
});

test('runtime skill retrieval drops a skill after a worsened reuse outcome', async () => {
  const skill = {
    skillId: 'skill-investigation-recovery',
    skillSha256: digest,
    status: 'proven_in_scope',
    authority: 'reference_only',
    grantsPermission: false,
    validityScope: { domains: ['investigation'] }
  };
  const receipts = [];
  const engine = bindEvidenceDrivenSkillRetrieval({
    retrieveSkills: async () => [skill]
  }, { getReceipts: () => receipts });
  assert.equal((await engine.retrieveSkills({ query: 'Inspect GET /health', limit: 3 })).length, 1);
  receipts.push({
    kind: 'cognition', name: 'cognition.skill_outcome', status: 'failed',
    input: { skillIds: ['skill-investigation-recovery'] },
    output: { degraded: true, verifiedEffect: false }
  });
  assert.equal((await engine.retrieveSkills({ query: 'Inspect GET /health', limit: 3 })).length, 0);
});

test('no matching saved method returns fallback', () => {
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: 'unknown_method' },
    packages: [],
    skills: []
  });
  assert.equal(selection.decision, 'fallback');
  assert.equal(selection.reason, 'NO_WORTHWHILE_REUSE');
});

test('successful reuse is not treated as measured improvement', () => {
  const outcomes = projectReuseOutcomes([
    {
      kind: 'cognition', name: 'capability.acquisition', status: 'completed',
      output: { status: 'reused', name: 'repair_fast' }
    },
    {
      kind: 'cognition', name: 'cognition.skill_outcome', status: 'completed',
      input: { skillIds: ['skill-a'] },
      output: { verifiedEffect: true, measuredImprovement: false }
    }
  ]);
  assert.equal(outcomes.get('repair_fast')?.measuredBenefit ?? null, null);
  assert.equal(outcomes.get('skill-a')?.measuredBenefit ?? null, null);
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: null, desiredEffects: ['construction repair'], domain: 'construction' },
    packages: [
      admittedPackage('repair_slow', digest),
      admittedPackage('repair_fast', otherDigest)
    ],
    receipts: [
      {
        kind: 'cognition', name: 'capability.reuse', status: 'completed',
        input: { name: 'repair_slow', identity: digest },
        output: { decision: 'reuse', measuredBenefit: true }
      },
      {
        kind: 'cognition', name: 'capability.acquisition', status: 'completed',
        output: { status: 'reused', name: 'repair_fast' }
      }
    ]
  });
  assert.equal(selection.package.name, 'repair_slow');
});

test('negative reuse outcomes stay inside a compatible context', () => {
  const failed = {
    kind: 'cognition', name: 'capability.reuse', status: 'failed',
    input: { name: 'construction_repair', identity: digest, environmentDigest: digest },
    output: {
      decision: 'fallback', measuredBenefit: false,
      reason: 'CAPABILITY_PACKAGE_EXECUTION_FAILED', environmentDigest: digest
    }
  };
  const incompatible = selectEvidenceDrivenReuse({
    problem: {
      requiredName: 'construction_repair',
      domain: 'construction',
      resourceConstraints: { environmentDigest: otherDigest }
    },
    packages: [{ ...admittedPackage('construction_repair'), environmentDigest: otherDigest }],
    receipts: [failed]
  });
  assert.equal(incompatible.decision, 'reuse');
  assert.equal(incompatible.package.name, 'construction_repair');
  const same = selectEvidenceDrivenReuse({
    problem: {
      requiredName: 'construction_repair',
      domain: 'construction',
      resourceConstraints: { environmentDigest: digest }
    },
    packages: [admittedPackage('construction_repair')],
    receipts: [failed]
  });
  assert.equal(same.decision, 'fallback');
  assert.equal(same.reason, 'REUSE_BENEFIT_DISPROVEN');
});
