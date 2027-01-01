import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { classifyCapabilityGap, createCapabilityRequirement } from '../src/core/capability-requirement.mjs';
import { rehydrateAdmittedCapabilities } from '../src/core/capability-acquisition.mjs';
import { createExecutableCapabilityPackage } from '../src/core/capability-package.mjs';
import { createMemoryCapabilityPackageStore } from '../src/core/capability-package-store.mjs';
import { deriveEnvironmentDigest } from '../src/core/capability-identity.mjs';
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
    problem: {
      requiredName: null, desiredEffects: ['construction repair'], domain: 'construction',
      resourceConstraints: { environmentDigest: digest }
    },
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
    problem: { requiredName: 'construction_repair', resourceConstraints: { environmentDigest: digest } },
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

test('missing environment identity cannot reuse an environment-bound package', () => {
  const pkg = admittedPackage('construction_repair');
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: 'construction_repair' },
    packages: [pkg]
  });
  assert.equal(selection.decision, 'fallback');
  assert.equal(selection.reason, 'ENVIRONMENT_IDENTITY_MISSING');
  const gap = classifyCapabilityGap({
    requirement: createCapabilityRequirement({
      requiredName: 'construction_repair',
      desiredEffects: ['construction repair']
    }),
    registry: new ToolRegistry(),
    packages: [pkg]
  });
  assert.notEqual(gap.class, 'reusable');
  assert.equal(gap.reason, 'ENVIRONMENT_IDENTITY_MISSING');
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
    desiredEffects: ['construction repair'],
    resourceConstraints: { environmentDigest: digest }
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
    problem: {
      requiredName: null, desiredEffects: ['construction repair'], domain: 'construction',
      resourceConstraints: { environmentDigest: digest }
    },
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

test('successful execution without measured improvement leaves benefit unset', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'echo_step',
    version: '1.0.0',
    description: 'Echo input for composition reuse.',
    risk: 'read',
    timeoutMs: 1_000,
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: { type: 'object' },
    execute: async input => ({ echoed: input?.value ?? null })
  });
  const pkg = createExecutableCapabilityPackage({
    name: 'composed_echo',
    files: [],
    entrypoint: null,
    runtimeType: 'composition',
    environmentDigest: deriveEnvironmentDigest({ isolation: 'composition' }),
    projectId: 'project-reuse',
    verificationContractDigest: digest,
    evidenceDigest: digest,
    composition: { steps: [{ tool: 'echo_step', argumentsFrom: 'input' }] },
    observableEffects: ['echo']
  });
  const store = createMemoryCapabilityPackageStore();
  await store.admit({ projectId: 'project-reuse', pkg, receipt: { id: 'admit-echo' } });
  const journal = new RunJournal({
    runId: 'reuse-exec', projectId: 'project-reuse', missionId: 'mission-reuse'
  });
  await rehydrateAdmittedCapabilities({
    registry, store, projectId: 'project-reuse', authorize: async () => ({ allowed: true }), journal,
    environmentDigest: pkg.environmentDigest
  });
  const executed = await registry.get('composed_echo').execute({ value: 7 });
  assert.equal(executed.status, 'completed');
  const receipt = journal.entries.find(entry => entry.name === 'capability.reuse');
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.output.decision, 'reuse');
  assert.equal(receipt.output.measuredBenefit, null);
  const outcomes = projectReuseOutcomes(journal.entries);
  assert.equal(outcomes.get('composed_echo')?.measuredBenefit ?? null, null);
  const selection = selectEvidenceDrivenReuse({
    problem: { requiredName: 'composed_echo', resourceConstraints: { environmentDigest: pkg.environmentDigest } },
    packages: [{ ...pkg, lifecycle: 'admitted' }],
    receipts: journal.entries
  });
  assert.equal(selection.decision, 'reuse');
  assert.equal(outcomes.get('composed_echo')?.measuredBenefit ?? null, null);
});

test('a reuse receipt with repeated name and identity aliases is projected only once per key', () => {
  const outcomes = projectReuseOutcomes([{
    kind: 'cognition', name: 'capability.reuse', status: 'completed',
    input: { name: 'repair_a', identity: digest },
    output: { name: 'repair_a', identity: digest, decision: 'reuse' }
  }]);
  assert.equal(outcomes.get('repair_a').successes, 1);
  assert.equal(outcomes.get(digest).successes, 1);
});

test('aliases do not amplify reuse scores over independently observed successful runs', () => {
  const receipts = [{
    kind: 'cognition', name: 'capability.reuse', status: 'completed',
    input: { name: 'repair_a', identity: digest },
    output: { name: 'repair_a', identity: digest, decision: 'reuse' }
  }, ...[1, 2].map(id => ({
    id, kind: 'cognition', name: 'capability.reuse', status: 'completed',
    input: { name: 'repair_b' }, output: { decision: 'reuse' }
  }))];
  const selection = selectEvidenceDrivenReuse({
    problem: { domain: 'construction', resourceConstraints: { environmentDigest: digest } },
    packages: [
      admittedPackage('repair_a', digest),
      { ...admittedPackage('repair_b', otherDigest), environmentDigest: digest }
    ],
    receipts
  });
  assert.equal(selection.package.name, 'repair_b');
});
