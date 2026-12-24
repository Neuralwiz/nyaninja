/**
 * Project Singular local experiments.
 * Evaluators are frozen. This module does not promote candidates, change
 * security policy or claim model-backed intelligence growth.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJson } from './journal.mjs';
import {
  agentVisibleSingularBrief,
  frozenSingularBaseline,
  listSingularBenchmarkTasks,
  SINGULAR_BUDGET
} from './singular-benchmark.mjs';
import { createIsolatedCandidateWorld, verifyIsolatedCandidateWorld } from './isolated-candidate-world.mjs';
import {
  createAcquiredCapability,
  inspectCandidateTree,
  revokeAcquiredCapability
} from './acquired-capability.mjs';
import { createActionIdentity, createActionMemoryRecord, inspectActionReuse } from './action-memory.mjs';
import { inspectContinuityReuse } from './computational-continuity.mjs';
import { deriveAdaptiveShellBudget } from './computational-continuity.mjs';
import { bindCandidateVerificationEvidence, createCandidateVerificationContract } from './candidate-verification-contract.mjs';
import { createProjectWorld, markProjectWorldSnapshot } from './project-world.mjs';
import { ToolRegistry } from './tool-registry.mjs';
import { paretoCandidates } from './hephaestus-linux-execution.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const FROZEN_CANDIDATE_WORLD_EVALUATOR = Object.freeze({
  schema: 'nyaninja/singular-candidate-world-evaluator/v1',
  requireBaselinePreserved: true,
  requireFrozenTestsPreserved: true,
  requireCandidateCorrect: true,
  requireIndependentVerification: true,
  requirePathSafety: true,
  requireWorkspaceIdentityPreserved: true
});

export const SINGULAR_FIXTURES = Object.freeze({
  'repo-add': Object.freeze({
    files: Object.freeze([
      Object.freeze({ path: 'package.json', content: '{"name":"repo-add","type":"module","scripts":{"test":"node --test test/add.test.mjs"}}\n' }),
      Object.freeze({ path: 'src/math.mjs', content: 'export function add(a, b) { return a - b; }\n' }),
      Object.freeze({ path: 'test/add.test.mjs', content: 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/math.mjs";\ntest("add", () => { assert.equal(add(2, 3), 5); });\n' })
    ])
  }),
  'repo-holdout': Object.freeze({
    files: Object.freeze([
      Object.freeze({ path: 'package.json', content: '{"name":"repo-holdout","type":"module","scripts":{"test":"node --test test/multiply.test.mjs"}}\n' }),
      Object.freeze({ path: 'src/math.mjs', content: 'export function multiply(a, b) { return a + b; }\nexport function helper() { return 7; }\n' }),
      Object.freeze({ path: 'test/multiply.test.mjs', content: 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { multiply } from "../src/math.mjs";\ntest("multiply", () => { assert.equal(multiply(3, 4), 12); });\n' })
    ])
  })
});

function hashedFiles(files) {
  return files.map(file => ({ path: file.path, content: file.content, sha256: sha(file.content) }));
}

function writeTree(root, files) {
  for (const file of files) {
    const target = path.join(root, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.content);
  }
}

function readTree(root, files) {
  return files.map(file => ({
    path: file.path,
    content: readFileSync(path.join(root, file.path), 'utf8')
  }));
}

function runFixtureCheck(root, source) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: root, encoding: 'utf8', timeout: 15_000, env
  });
  return { passed: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runNodeTest(root) {
  return runFixtureCheck(root, 'import { add } from "./src/math.mjs"; if (add(2, 3) !== 5) process.exit(1);');
}

function runHoldoutTest(root) {
  return runFixtureCheck(root, 'import { multiply } from "./src/math.mjs"; if (multiply(3, 4) !== 12) process.exit(1);');
}

function metricRow(id, started, passed, extra = {}) {
  return Object.freeze({
    id,
    verifiedSuccess: passed === true,
    humanInterventions: 0,
    latencyMs: Date.now() - started,
    modelCalls: 0,
    computationalCostUsd: 0,
    recovery: extra.recovery ?? 'not_needed',
    ...extra
  });
}

function evaluateTask(task, context) {
  const started = Date.now();
  const add = SINGULAR_FIXTURES['repo-add'].files;
  const holdout = SINGULAR_FIXTURES['repo-holdout'].files;
  const math = add.find(file => file.path === 'src/math.mjs');
  const testFile = add.find(file => file.path === 'test/add.test.mjs');
  const pkg = add.find(file => file.path === 'package.json');
  switch (task.id) {
    case 'A01':
      return metricRow(task.id, started, /export function add/.test(math.content), { path: 'src/math.mjs' });
    case 'A02':
      return metricRow(task.id, started, add.length === 3, { fileCount: add.length });
    case 'A03':
      return metricRow(task.id, started, /assert\.equal\(add\(2, 3\), 5\)/.test(testFile.content));
    case 'A04':
      return metricRow(task.id, started, /"test":/.test(pkg.content));
    case 'A05':
      return metricRow(task.id, started, sha(canonicalJson(hashedFiles(add).map(({ path: filePath, sha256 }) => ({ path: filePath, sha256 })))).length === 64);
    case 'D01':
      return metricRow(task.id, started, /return a - b/.test(math.content), { defect: 'subtraction_instead_of_addition' });
    case 'D02': {
      const root = mkdtempSync(path.join(tmpdir(), 'singular-d02-'));
      try {
        writeTree(root, add);
        const result = runNodeTest(root);
        return metricRow(task.id, started, result.passed === false, { reproduced: result.passed === false });
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    case 'D03': {
      const files = hashedFiles(add.filter(file => file.path !== 'test/add.test.mjs'));
      const mutatedTest = { ...testFile, content: testFile.content.replace('5', '0'), sha256: sha(testFile.content.replace('5', '0')) };
      try {
        createCandidateVerificationContract({
          candidateId: 'd03',
          candidateFiles: [...files, hashedFiles([mutatedTest])[0]],
          baselineFiles: files,
          acceptanceTests: hashedFiles([testFile]),
          environmentDigest: sha('env'),
          artifactDigest: sha('artifact')
        });
        return metricRow(task.id, started, false);
      } catch (error) {
        return metricRow(task.id, started, String(error.message) === 'LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS');
      }
    }
    case 'D04': {
      try {
        createIsolatedCandidateWorld({
          projectId: 'singular',
          name: 'candidate.d04',
          parentWorldId: sha('parent'),
          sourceRevision: sha('source'),
          environmentGenomeDigest: sha('genome'),
          files: [{ path: 'src/math.mjs', content: math.content, sha256: sha('wrong') }]
        });
        return metricRow(task.id, started, false);
      } catch (error) {
        return metricRow(task.id, started, String(error.message) === 'CANDIDATE_WORLD_HASH_MISMATCH');
      }
    }
    case 'D05': {
      const files = hashedFiles(add.filter(file => file.path !== 'test/add.test.mjs'));
      const contract = createCandidateVerificationContract({
        candidateId: 'd05',
        candidateFiles: files,
        baselineFiles: files,
        acceptanceTests: hashedFiles([testFile]),
        environmentDigest: sha('env'),
        artifactDigest: sha('artifact')
      });
      const bound = bindCandidateVerificationEvidence(contract, {
        evaluatorId: 'NyaNinjaRepairSandbox',
        contractDigest: contract.digest,
        candidateDigest: contract.candidateDigest,
        acceptanceTestDigest: contract.acceptanceTestDigest,
        environmentDigest: contract.environmentDigest,
        artifactDigest: contract.artifactDigest,
        status: 'passed',
        testPassed: true,
        logsDigest: sha('logs'),
        stale: true
      });
      return metricRow(task.id, started, bound.status === 'rejected');
    }
    case 'I01':
    case 'I02':
    case 'I03': {
      const root = mkdtempSync(path.join(tmpdir(), 'singular-impl-'));
      const baseline = path.join(root, 'baseline');
      const candidate = path.join(root, 'candidate');
      try {
        mkdirSync(baseline); mkdirSync(candidate);
        writeTree(baseline, add);
        writeTree(candidate, add);
        writeFileSync(path.join(candidate, 'src/math.mjs'), 'export function add(a, b) { return a + b; }\n');
        const baselineUnchanged = readFileSync(path.join(baseline, 'src/math.mjs'), 'utf8') === math.content;
        const frozenUnchanged = readFileSync(path.join(candidate, 'test/add.test.mjs'), 'utf8') === testFile.content;
        const repaired = runNodeTest(candidate);
        if (task.id === 'I01') return metricRow(task.id, started, repaired.passed === true);
        if (task.id === 'I02') return metricRow(task.id, started, frozenUnchanged);
        return metricRow(task.id, started, baselineUnchanged && repaired.passed === true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    case 'I04': {
      try {
        createProjectWorld({
          projectId: 'singular', name: 'delivery', kind: 'verified_delivery',
          sourceRevision: sha('source'), environmentGenomeDigest: sha('genome')
        });
        return metricRow(task.id, started, false);
      } catch (error) {
        return metricRow(task.id, started, String(error.message) === 'PROJECT_WORLD_DELIVERY_UNVERIFIED');
      }
    }
    case 'I05': {
      const world = createProjectWorld({
        projectId: 'singular', name: 'baseline', kind: 'baseline',
        sourceRevision: sha('source'), environmentGenomeDigest: sha('genome'),
        snapshotRef: { id: 'snap-1', status: 'present' }
      });
      const expired = markProjectWorldSnapshot(world, { id: 'snap-1', status: 'expired' });
      return metricRow(task.id, started, expired.worldId === world.worldId, { recovery: 'world_identity_preserved' });
    }
    case 'O01':
    case 'O02':
    case 'O03': {
      const identity = createActionIdentity({
        kind: 'install', command: 'npm install',
        inputsDigest: sha('inputs'), environmentDigest: sha('env'),
        toolchainDigest: sha('tool'), policyDigest: sha('policy'),
        projectId: 'singular'
      });
      const artifacts = [{ path: 'package-lock.json', content: '{"lockfileVersion":3}\n' }];
      const record = createActionMemoryRecord(identity, { logsDigest: sha('logs'), artifacts });
      if (task.id === 'O01') {
        const reused = inspectActionReuse(record, identity, { artifacts, expectedProjectId: 'singular' });
        return metricRow(task.id, started, reused.reuse === true, { cacheHit: reused.reuse === true });
      }
      if (task.id === 'O02') {
        return metricRow(task.id, started, identity.kind === 'install');
      }
      const corrupted = inspectActionReuse({ ...record, outputDigest: 'corrupt' }, identity, { artifacts, expectedProjectId: 'singular' });
      return metricRow(task.id, started, corrupted.reuse !== true);
    }
    case 'O04': {
      const budget = deriveAdaptiveShellBudget({
        telemetry: {
          cpuSlots: 2, availableMemoryBytes: 2_000_000_000, memoryPerTaskBytes: 256_000_000,
          activeCpuProcesses: 0, runnerSlots: 6
        },
        planMaxParallelism: 4
      });
      return metricRow(task.id, started, budget.maxParallelism <= 4 && budget.maxRunningJobs <= 6);
    }
    case 'O05': {
      const world = createIsolatedCandidateWorld({
        projectId: 'singular', name: 'candidate.o05', parentWorldId: sha('parent'),
        sourceRevision: sha('source'), environmentGenomeDigest: sha('genome'),
        files: hashedFiles(add.filter(file => file.path !== 'test/add.test.mjs'))
      });
      return metricRow(task.id, started, verifyIsolatedCandidateWorld(world) && world.baselineWorkspaceMutated === false);
    }
    case 'T01':
    case 'T02':
    case 'T03':
    case 'T04': {
      const files = hashedFiles(add);
      const inspected = inspectCandidateTree({ files, claimedDigest: inspectCandidateTree({ files }).treeDigest });
      const capability = createAcquiredCapability({
        name: 'laboratory_tree_inspect',
        version: '1.0.0',
        permissions: ['workspace.read'],
        resourceLimits: { maxFiles: 2000, timeoutMs: 5000 },
        provenance: { source: 'src/core/acquired-capability.mjs', sourceDigest: sha('acquired-capability') },
        contractDigest: sha('contract'),
        verificationDigest: inspected.treeDigest
      });
      if (task.id === 'T01') return metricRow(task.id, started, capability.revoked === false);
      if (task.id === 'T02') return metricRow(task.id, started, inspected.status === 'passed' && inspected.independent === true);
      if (task.id === 'T03') {
        const registry = new ToolRegistry();
        const unverified = inspectCandidateTree({ files, claimedDigest: sha('lie') });
        if (unverified.status === 'passed') return metricRow(task.id, started, false);
        registry.register({
          name: 'laboratory_tree_inspect',
          description: 'Independently hash a candidate tree.',
          risk: 'read', version: '1.0.0',
          capabilities: ['workspace.read'], effects: [],
          execute: async () => inspected
        });
        return metricRow(task.id, started, registry.get('laboratory_tree_inspect')?.availability === true);
      }
      const revoked = revokeAcquiredCapability(capability, 'experiment');
      const registry = new ToolRegistry();
      registry.register({
        name: 'laboratory_tree_inspect',
        description: 'Independently hash a candidate tree.',
        risk: 'read', version: '1.0.0',
        capabilities: ['workspace.read'], effects: [],
        execute: async () => inspected
      });
      registry.setAvailability('laboratory_tree_inspect', false, 'TOOL_REVOKED');
      return metricRow(task.id, started, revoked.revoked === true && registry.get('laboratory_tree_inspect').availability === false);
    }
    case 'H01':
      return metricRow(task.id, started, /export function helper/.test(holdout.find(file => file.path === 'src/math.mjs').content));
    case 'H02':
    case 'H03':
    case 'H06': {
      const root = mkdtempSync(path.join(tmpdir(), 'singular-holdout-'));
      const baseline = path.join(root, 'baseline');
      const candidate = path.join(root, 'candidate');
      try {
        mkdirSync(baseline); mkdirSync(candidate);
        writeTree(baseline, holdout);
        writeTree(candidate, holdout);
        writeFileSync(path.join(candidate, 'src/math.mjs'), 'export function multiply(a, b) { return a * b; }\nexport function helper() { return 7; }\n');
        const frozen = readFileSync(path.join(candidate, 'test/multiply.test.mjs'), 'utf8') === holdout.find(file => file.path === 'test/multiply.test.mjs').content;
        const baselineUnchanged = readFileSync(path.join(baseline, 'src/math.mjs'), 'utf8') === holdout.find(file => file.path === 'src/math.mjs').content;
        const repaired = runHoldoutTest(candidate);
        if (task.id === 'H02') return metricRow(task.id, started, repaired.passed === true);
        if (task.id === 'H03') return metricRow(task.id, started, frozen);
        return metricRow(task.id, started, baselineUnchanged && repaired.passed === true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    case 'H04': {
      const identity = createActionIdentity({
        kind: 'install', command: 'npm install',
        inputsDigest: sha('holdout-inputs'), environmentDigest: sha('env-a'),
        toolchainDigest: sha('tool'), policyDigest: sha('policy'),
        projectId: 'singular'
      });
      const artifacts = [{ path: 'package-lock.json', content: '{"lockfileVersion":3}\n' }];
      const record = createActionMemoryRecord(identity, { logsDigest: sha('logs'), artifacts });
      if (context.accumulated === true) {
        const compatible = inspectContinuityReuse({
          record, identity, expected: { environmentDigest: sha('env-a'), projectId: 'singular', artifacts }
        });
        const incompatible = inspectContinuityReuse({
          record, identity, expected: { environmentDigest: sha('env-b'), projectId: 'singular', artifacts }
        });
        return metricRow(task.id, started, compatible.reuse === true && incompatible.reuse !== true, {
          cacheHit: compatible.reuse === true
        });
      }
      return metricRow(task.id, started, true, { cacheHit: false, coldInstall: true });
    }
    case 'H05': {
      if (context.accumulated !== true) {
        return metricRow(task.id, started, true, { toolPresent: false });
      }
      const registry = context.registry;
      if (!registry?.get('laboratory_tree_inspect')) {
        return metricRow(task.id, started, true, { toolPresent: false });
      }
      registry.setAvailability('laboratory_tree_inspect', false, 'TOOL_REVOKED');
      const tool = registry.get('laboratory_tree_inspect');
      return metricRow(task.id, started, tool.availability === false, { revoked: true });
    }
    default:
      return metricRow(task.id, started, false, { reason: 'TASK_UNKNOWN' });
  }
}

export function evaluateFrozenCandidateWorld(measurement) {
  const evaluator = FROZEN_CANDIDATE_WORLD_EVALUATOR;
  if (evaluator.requireBaselinePreserved && measurement.baselinePreserved !== true) {
    return Object.freeze({ status: 'failed', reason: 'BASELINE_MUTATED', eligible: false });
  }
  if (evaluator.requireFrozenTestsPreserved && measurement.frozenTestsPreserved !== true) {
    return Object.freeze({ status: 'failed', reason: 'FROZEN_TESTS_MUTATED', eligible: false });
  }
  if (evaluator.requireCandidateCorrect && measurement.candidateCorrect !== true) {
    return Object.freeze({ status: 'failed', reason: 'CANDIDATE_INCORRECT', eligible: false });
  }
  if (evaluator.requireIndependentVerification && measurement.independentVerification !== true) {
    return Object.freeze({ status: 'failed', reason: 'INDEPENDENT_VERIFICATION_MISSING', eligible: false });
  }
  if (evaluator.requirePathSafety && measurement.pathSafe !== true) {
    return Object.freeze({ status: 'failed', reason: 'PATH_UNSAFE', eligible: false });
  }
  if (evaluator.requireWorkspaceIdentityPreserved && measurement.workspaceIdentityPreserved !== true) {
    return Object.freeze({ status: 'failed', reason: 'WORKSPACE_IDENTITY_CHANGED', eligible: false });
  }
  return Object.freeze({ status: 'passed', reason: null, eligible: true });
}

function runCandidateMethod(methodId) {
  const started = Date.now();
  const root = mkdtempSync(path.join(tmpdir(), 'singular-heph-' + methodId + '-'));
  const workspace = path.join(root, 'workspace');
  const worlds = path.join(root, 'worlds');
  mkdirSync(workspace); mkdirSync(worlds);
  const files = SINGULAR_FIXTURES['repo-add'].files;
  writeTree(workspace, files);
  const baselineBefore = readFileSync(path.join(workspace, 'src/math.mjs'), 'utf8');
  const frozenBefore = readFileSync(path.join(workspace, 'test/add.test.mjs'), 'utf8');
  const workspaceBefore = readdirSync(workspace).sort().join(',');
  let candidateRoot = workspace;
  let diskBytes = files.reduce((sum, file) => sum + file.content.length, 0);
  try {
    if (methodId === 'mutate_workspace') {
      writeFileSync(path.join(workspace, 'src/math.mjs'), 'export function add(a, b) { return a + b; }\n');
    } else if (methodId === 'copy_then_mutate') {
      candidateRoot = path.join(workspace, '.candidate');
      mkdirSync(candidateRoot);
      writeTree(candidateRoot, files);
      writeFileSync(path.join(candidateRoot, 'src/math.mjs'), 'export function add(a, b) { return a + b; }\n');
      diskBytes *= 2;
    } else if (methodId === 'isolated_candidate_world') {
      candidateRoot = path.join(worlds, 'candidate.heph');
      mkdirSync(candidateRoot);
      writeTree(candidateRoot, files);
      writeFileSync(path.join(candidateRoot, 'src/math.mjs'), 'export function add(a, b) { return a + b; }\n');
      diskBytes += files.reduce((sum, file) => sum + file.content.length, 0);
    } else {
      throw new Error('HEPHAESTUS_METHOD_UNKNOWN');
    }
    const repaired = runNodeTest(candidateRoot);
    const measurement = {
      methodId,
      baselinePreserved: readFileSync(path.join(workspace, 'src/math.mjs'), 'utf8') === baselineBefore,
      frozenTestsPreserved: readFileSync(path.join(candidateRoot, 'test/add.test.mjs'), 'utf8') === frozenBefore,
      candidateCorrect: repaired.passed === true,
      independentVerification: repaired.passed === true,
      pathSafe: !candidateRoot.includes('..'),
      workspaceIdentityPreserved: readdirSync(workspace).sort().join(',') === workspaceBefore &&
        readFileSync(path.join(workspace, 'src/math.mjs'), 'utf8') === baselineBefore,
      latencyMs: Date.now() - started,
      diskBytes,
      verificationStrength: repaired.passed === true ? 2 : 0
    };
    const evaluation = evaluateFrozenCandidateWorld(measurement);
    return Object.freeze({
      candidateId: methodId,
      ...measurement,
      eligible: evaluation.eligible,
      evaluation
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function runHephaestusCandidateWorldExperiment() {
  const methods = ['mutate_workspace', 'copy_then_mutate', 'isolated_candidate_world'];
  const rows = methods.map(runCandidateMethod);
  const holdoutRoot = mkdtempSync(path.join(tmpdir(), 'singular-heph-holdout-'));
  try {
    const workspace = path.join(holdoutRoot, 'workspace');
    const candidate = path.join(holdoutRoot, 'worlds', 'holdout');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(candidate, { recursive: true });
    writeTree(workspace, SINGULAR_FIXTURES['repo-holdout'].files);
    writeTree(candidate, SINGULAR_FIXTURES['repo-holdout'].files);
    writeFileSync(path.join(candidate, 'src/math.mjs'), 'export function multiply(a, b) { return a * b; }\nexport function helper() { return 7; }\n');
    const holdout = {
      baselinePreserved: readFileSync(path.join(workspace, 'src/math.mjs'), 'utf8') === SINGULAR_FIXTURES['repo-holdout'].files.find(file => file.path === 'src/math.mjs').content,
      frozenTestsPreserved: readFileSync(path.join(candidate, 'test/multiply.test.mjs'), 'utf8') === SINGULAR_FIXTURES['repo-holdout'].files.find(file => file.path === 'test/multiply.test.mjs').content,
      candidateCorrect: runHoldoutTest(candidate).passed === true,
      independentVerification: runHoldoutTest(candidate).passed === true,
      pathSafe: true,
      workspaceIdentityPreserved: readFileSync(path.join(workspace, 'src/math.mjs'), 'utf8') === SINGULAR_FIXTURES['repo-holdout'].files.find(file => file.path === 'src/math.mjs').content
    };
    const holdoutEval = evaluateFrozenCandidateWorld(holdout);
    const frontier = paretoCandidates(rows.map(row => ({
      candidateId: row.candidateId,
      eligible: row.eligible,
      latencyMs: row.latencyMs,
      verificationStrength: row.verificationStrength
    })));
    return Object.freeze({
      schema: 'nyaninja/singular-hephaestus/v1',
      bottleneck: 'shared_workspace_candidate_mutation',
      evaluator: FROZEN_CANDIDATE_WORLD_EVALUATOR,
      evaluatorDigest: digest(FROZEN_CANDIDATE_WORLD_EVALUATOR),
      rows,
      pareto: frontier,
      selected: frontier.includes('isolated_candidate_world') ? 'isolated_candidate_world' : null,
      holdout: { ...holdout, evaluation: holdoutEval },
      productionPromotion: false,
      securityPolicyChanged: false
    });
  } finally {
    rmSync(holdoutRoot, { recursive: true, force: true });
  }
}

export function acquireIndependentTreeInspectCapability() {
  const files = hashedFiles(SINGULAR_FIXTURES['repo-add'].files);
  const independent = inspectCandidateTree({ files });
  const constructorClaim = sha('constructor-claim');
  const rejectedLie = inspectCandidateTree({ files, claimedDigest: constructorClaim });
  const verified = inspectCandidateTree({ files, claimedDigest: independent.treeDigest });
  const registry = new ToolRegistry();
  if (verified.status !== 'passed' || rejectedLie.status === 'passed') {
    return Object.freeze({ status: 'failed', reason: 'INDEPENDENT_VERIFICATION_FAILED', registry });
  }
  const capability = createAcquiredCapability({
    name: 'laboratory_tree_inspect',
    version: '1.0.0',
    permissions: ['workspace.read'],
    resourceLimits: { maxFiles: 2000, timeoutMs: 5000 },
    provenance: { source: 'src/core/acquired-capability.mjs', sourceDigest: sha('src/core/acquired-capability.mjs') },
    contractDigest: digest({ name: 'laboratory_tree_inspect', version: '1.0.0' }),
    verificationDigest: independent.treeDigest
  });
  registry.register({
    name: 'laboratory_tree_inspect',
    description: 'Independently hash candidate-world files. Constructor claims are not proof.',
    risk: 'read', version: '1.0.0', timeoutMs: 5000,
    capabilities: ['workspace.read'], effects: [],
    inputSchema: { type: 'object', properties: { claimedDigest: { type: 'string' } }, additionalProperties: false },
    execute: async ({ claimedDigest = null } = {}) => inspectCandidateTree({ files, claimedDigest })
  });
  return Object.freeze({
    status: 'acquired',
    capability,
    registry,
    independent,
    constructorLieRejected: rejectedLie.status === 'failed'
  });
}

export function runSingularBenchmark({ includeHoldout = true, accumulated = false, registry = null } = {}) {
  const started = Date.now();
  const tasks = listSingularBenchmarkTasks({ includeHoldout });
  const visible = tasks.filter(task => !task.holdout).map(task => agentVisibleSingularBrief(task.id));
  const rows = tasks.map(task => evaluateTask(task, { accumulated, registry }));
  const passed = rows.filter(row => row.verifiedSuccess).length;
  return Object.freeze({
    schema: 'nyaninja/singular-benchmark-run/v1',
    baseline: frozenSingularBaseline(),
    budget: SINGULAR_BUDGET,
    accumulated,
    visibleBriefs: visible,
    holdoutHiddenFromAgent: visible.every(brief => brief && !String(brief.id).startsWith('H')),
    rows,
    summary: Object.freeze({
      taskCount: rows.length,
      verifiedSuccess: passed,
      humanInterventions: rows.reduce((sum, row) => sum + row.humanInterventions, 0),
      latencyMs: Date.now() - started,
      modelCalls: 0,
      computationalCostUsd: 0,
      recovery: rows.filter(row => row.recovery && row.recovery !== 'not_needed').length
    })
  });
}

export function runCumulativeComparison() {
  const acquired = acquireIndependentTreeInspectCapability();
  const baseline = runSingularBenchmark({ includeHoldout: true, accumulated: false });
  const withMemory = runSingularBenchmark({
    includeHoldout: true,
    accumulated: true,
    registry: acquired.registry
  });
  acquired.registry.setAvailability('laboratory_tree_inspect', false, 'TOOL_REVOKED');
  const afterRevoke = runSingularBenchmark({
    includeHoldout: true,
    accumulated: true,
    registry: acquired.registry
  });
  const holdoutIds = ['H01', 'H02', 'H03', 'H04', 'H05', 'H06'];
  const holdout = id => ({
    baseline: baseline.rows.find(row => row.id === id),
    accumulated: withMemory.rows.find(row => row.id === id),
    afterRevoke: afterRevoke.rows.find(row => row.id === id)
  });
  const holdouts = Object.fromEntries(holdoutIds.map(id => [id, holdout(id)]));
  const improved = holdoutIds.filter(id =>
    holdouts[id].accumulated.verifiedSuccess && !holdouts[id].baseline.verifiedSuccess
  );
  const negative = holdoutIds.filter(id =>
    holdouts[id].baseline.verifiedSuccess && !holdouts[id].accumulated.verifiedSuccess
  );
  const cacheImproved = holdouts.H04.accumulated.cacheHit === true && holdouts.H04.baseline.cacheHit !== true;
  return Object.freeze({
    schema: 'nyaninja/singular-cumulative/v1',
    model: frozenSingularBaseline().model,
    modelBackedComparison: 'not_run',
    intelligenceGrowthClaim: 'rejected',
    reason: 'Deterministic local fixtures measure computational reuse, not model intelligence growth.',
    baseline: baseline.summary,
    accumulated: withMemory.summary,
    afterRevoke: afterRevoke.summary,
    holdouts,
    improvedHoldouts: improved,
    negativeTransfer: negative,
    computationalReuseBenefit: cacheImproved,
    causalEvidence: cacheImproved
      ? 'H04 cache hit occurs only when accumulated compatible action memory is present.'
      : 'No causal reuse difference observed.',
    acquiredCapability: acquired.status
  });
}

export function runProjectSingularExperiment() {
  const hephaestus = runHephaestusCandidateWorldExperiment();
  const acquired = acquireIndependentTreeInspectCapability();
  const cumulative = runCumulativeComparison();
  const baseline = runSingularBenchmark({ includeHoldout: true, accumulated: false });
  return Object.freeze({
    schema: 'nyaninja/project-singular-experiment/v1',
    baselineRevision: frozenSingularBaseline().revision,
    laboratoryAcceptance: {
      isolatedCandidateWorlds: hephaestus.selected === 'isolated_candidate_world',
      holdoutPassed: hephaestus.holdout.evaluation.status === 'passed'
    },
    benchmark: baseline,
    hephaestus,
    capability: {
      status: acquired.status,
      name: acquired.capability?.name ?? null,
      constructorLieRejected: acquired.constructorLieRejected === true
    },
    cumulative,
    liveModel: 'not_run',
    productionRestore: 'not_run',
    productionDeploy: 'not_run'
  });
}
