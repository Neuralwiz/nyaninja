/**
 * Bounded Mission capability acquisition.
 * Search existing tools and skills first. Construct a candidate only when reuse
 * is unavailable. Independent verification, permission bounds, revocation and
 * rollback stay on the existing ToolRegistry and repair path.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJson } from './journal.mjs';
import {
  createAcquiredCapability,
  inspectCandidateTree,
  revokeAcquiredCapability
} from './acquired-capability.mjs';
import { createIsolatedCandidateWorld } from './isolated-candidate-world.mjs';
import { inspectEnvironmentReuse } from './environment-genome.mjs';
import {
  auditCapabilityConnections,
  CAPABILITY_CONNECTION_AUDIT_ACCEPTANCE,
  CAPABILITY_CONNECTION_AUDIT_CANDIDATE
} from './capability-connection-audit.mjs';

export const CAPABILITY_ACQUISITION_SCHEMA = 'nyaninja/capability-acquisition/v1';
const ALLOWED_PERMISSIONS = Object.freeze(['workspace.read', 'evidence.read']);
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const CATALOG = Object.freeze({
  capability_connection_audit: Object.freeze({
    name: 'capability_connection_audit',
    version: '1.0.0',
    permissions: Object.freeze(['workspace.read']),
    contract: Object.freeze({
      input: 'claimed capability connections and revision-bound source files',
      output: 'nyaninja/capability-connection-audit/v1',
      acceptance: 'source evidence required; stale revisions fail closed'
    }),
    files: Object.freeze([
      Object.freeze({ path: 'capability-connection-audit.mjs', content: null, module: 'audit' }),
      Object.freeze({ path: 'run-capability-connection-audit.mjs', content: CAPABILITY_CONNECTION_AUDIT_CANDIDATE })
    ]),
    acceptanceTests: Object.freeze([
      Object.freeze({ path: 'capability-connection-audit.test.mjs', content: CAPABILITY_CONNECTION_AUDIT_ACCEPTANCE })
    ])
  })
});

function candidateFilesFor(entry, auditSource) {
  return entry.files.map(file => ({
    path: file.path,
    content: file.module === 'audit' ? auditSource : file.content
  }));
}

export function identifyMissingCapability({ requiredName, registry, skills = [] } = {}) {
  if (typeof requiredName !== 'string' || !NAME.test(requiredName)) fail('CAPABILITY_ACQUISITION_NAME_INVALID');
  const registered = registry?.get?.(requiredName) ?? null;
  if (registered && registered.availability !== false) {
    return Object.freeze({
      missing: false,
      reason: 'TOOL_ALREADY_REGISTERED',
      name: requiredName,
      version: registered.version,
      reuse: 'verified_tool'
    });
  }
  const skill = (Array.isArray(skills) ? skills : []).find(item =>
    item?.name === requiredName || item?.skillId === requiredName);
  if (skill && skill.revoked !== true) {
    return Object.freeze({
      missing: false,
      reason: 'SKILL_REFERENCE_AVAILABLE',
      name: requiredName,
      reuse: 'skill_reference'
    });
  }
  const catalog = CATALOG[requiredName] ?? null;
  return Object.freeze({
    missing: true,
    reason: catalog ? 'CATALOG_CANDIDATE_AVAILABLE' : 'NO_COMPATIBLE_CAPABILITY',
    name: requiredName,
    contract: catalog?.contract ?? null,
    reuse: null
  });
}

export function searchCompatibleCapabilities({ requiredName, registry, skills = [] } = {}) {
  const identified = identifyMissingCapability({ requiredName, registry, skills });
  const combinations = [];
  if (requiredName === 'capability_connection_audit') {
    const readers = ['workspace_read_file', 'workspace_search', 'github_inspect_source']
      .filter(name => registry?.get?.(name));
    if (readers.length) combinations.push({ tools: readers, sufficient: false, reason: 'READERS_LACK_FROZEN_AUDIT_CONTRACT' });
  }
  return Object.freeze({ identified, combinations, preferred: identified.reuse });
}

async function defaultIndependentEvaluate({ candidateFiles, acceptanceTests, constructorId, evaluatorId }) {
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  const tree = inspectCandidateTree({ files: candidateFiles });
  if (tree.status !== 'passed') {
    return { status: 'failed', independent: true, reason: tree.reason, evaluatorId };
  }
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-capability-eval-'));
  for (const file of [...candidateFiles, ...acceptanceTests]) {
    const target = join(root, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const ran = spawnSync(process.execPath, ['--test', '--test-force-exit', join(root, acceptanceTests[0].path)], {
    cwd: root, encoding: 'utf8', env, timeout: 20_000
  });
  return {
    status: ran.status === 0 ? 'passed' : 'failed',
    independent: true,
    evaluatorId,
    constructorId,
    exitCode: ran.status,
    stdout: String(ran.stdout ?? '').slice(0, 2000),
    stderr: String(ran.stderr ?? '').slice(0, 2000),
    treeDigest: tree.treeDigest
  };
}

export async function acquireMissionCapability({
  requiredName,
  registry,
  journal = null,
  skills = [],
  permissions = ['workspace.read'],
  sourceRevision,
  expectedRevision = null,
  environmentGenome = null,
  previousGenome = null,
  budget = { maxCostUnits: 8, remainingCostUnits: 8 },
  authorize = async () => ({ allowed: false, reason: 'AUTHORIZATION_REQUIRED' }),
  evaluateCandidate = defaultIndependentEvaluate,
  readSourceFile = null,
  auditSource = null,
  inject = {},
  projectId = 'project',
  parentWorldId = 'a'.repeat(64),
  environmentGenomeDigest = 'b'.repeat(64)
} = {}) {
  if (!registry || typeof registry.get !== 'function' || typeof registry.register !== 'function') {
    fail('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  }
  const started = Date.now();
  const record = async (status, output) => {
    if (journal?.append) {
      await journal.append({
        kind: 'cognition', name: 'capability.acquisition', status,
        input: { requiredName, sourceRevision },
        output
      });
    }
    return output;
  };

  if (inject.deniedPermissions === true || (await authorize({ requiredName, permissions }))?.allowed !== true) {
    return record('blocked', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'PERMISSION_DENIED',
      grantsPermission: false
    });
  }
  if (!Array.isArray(permissions) || permissions.some(item => !ALLOWED_PERMISSIONS.includes(item))) {
    return record('blocked', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'PERMISSION_EXPANSION_DENIED',
      grantsPermission: false
    });
  }
  if (!Number.isSafeInteger(budget?.remainingCostUnits) || budget.remainingCostUnits < 1 ||
      inject.exhaustedBudget === true) {
    return record('blocked', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'BUDGET_EXHAUSTED',
      grantsPermission: false
    });
  }
  if (expectedRevision && sourceRevision !== expectedRevision || inject.staleRevision === true) {
    return record('failed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'STALE_SOURCE_REVISION',
      grantsPermission: false
    });
  }
  if (environmentGenome && previousGenome) {
    const compatible = inspectEnvironmentReuse(previousGenome, environmentGenome);
    if (compatible.reuse !== true || inject.incompatibleEnvironment === true) {
      return record('failed', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'ENVIRONMENT_INCOMPATIBLE',
        grantsPermission: false
      });
    }
  } else if (inject.incompatibleEnvironment === true) {
    return record('failed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'ENVIRONMENT_INCOMPATIBLE',
      grantsPermission: false
    });
  }

  const search = searchCompatibleCapabilities({ requiredName, registry, skills });
  if (search.identified.missing !== true) {
    return record('completed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA,
      status: 'reused',
      name: requiredName,
      reuse: search.identified.reuse,
      search,
      modelCalls: 0,
      latencyMs: Date.now() - started,
      grantsPermission: false
    });
  }

  const catalog = CATALOG[requiredName];
  if (!catalog) {
    return record('blocked', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'NO_COMPATIBLE_CAPABILITY',
      search, grantsPermission: false
    });
  }

  const source = auditSource ?? await readFile(
    new URL('./capability-connection-audit.mjs', import.meta.url), 'utf8'
  );
  let files = candidateFilesFor(catalog, source);
  if (inject.corruptedArtifact === true) {
    files = files.map((file, index) => index === 0 ? { ...file, content: file.content + '\n// corrupted\n' } : file);
  }
  const world = createIsolatedCandidateWorld({
    projectId,
    name: 'capability-candidate',
    parentWorldId,
    sourceRevision: sourceRevision ?? 'local',
    environmentGenomeDigest,
    files
  });
  const tree = inspectCandidateTree({
    files,
    claimedDigest: inject.corruptedArtifact === true ? '0'.repeat(64) : world.treeDigest
  });
  if (tree.status !== 'passed') {
    return record('failed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: tree.reason,
      worldId: world.worldId, grantsPermission: false
    });
  }

  const contractDigest = digest(catalog.contract);
  const verification = inject.failedVerification === true
    ? { status: 'failed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox', reason: 'INJECTED_VERIFICATION_FAILURE' }
    : await evaluateCandidate({
      candidateFiles: files,
      acceptanceTests: catalog.acceptanceTests,
      constructorId: 'NyaNinjaExecutionAgent',
      evaluatorId: 'NyaNinjaRepairSandbox',
      world
    });
  if (verification?.status !== 'passed' || verification?.independent !== true ||
      verification?.evaluatorId === 'NyaNinjaExecutionAgent') {
    return record('failed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'INDEPENDENT_VERIFICATION_FAILED',
      verification, grantsPermission: false
    });
  }

  const verificationDigest = digest({
    treeDigest: tree.treeDigest,
    contractDigest,
    evaluatorId: verification.evaluatorId,
    status: verification.status
  });
  const acquired = createAcquiredCapability({
    name: catalog.name,
    version: catalog.version,
    permissions: catalog.permissions,
    resourceLimits: { maxFiles: 8, timeoutMs: 5000 },
    provenance: { source: 'laboratory_candidate', sourceDigest: tree.treeDigest },
    contractDigest,
    verificationDigest
  });

  if (!registry.get(catalog.name)) {
    registry.register({
      name: catalog.name,
      version: catalog.version,
      description: 'Audit claimed capability-graph connections against revision-bound source files. Descriptive evidence is not a runtime connection.',
      risk: 'read',
      timeoutMs: 5000,
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          connections: { type: 'array' },
          sourceFiles: { type: 'array' },
          sourcePaths: { type: 'array' },
          sourceRevision: { type: 'string' },
          expectedRevision: { type: 'string' }
        },
        required: ['connections'],
        additionalProperties: false
      },
      execute: async input => {
        let sourceFiles = input.sourceFiles;
        if (!Array.isArray(sourceFiles) || sourceFiles.length < 1) {
          const paths = Array.isArray(input.sourcePaths) && input.sourcePaths.length
            ? input.sourcePaths
            : [];
          if (paths.length < 1) throw new Error('CAPABILITY_AUDIT_SOURCE_REQUIRED');
          sourceFiles = [];
          for (const path of paths) {
            const content = typeof readSourceFile === 'function'
              ? await readSourceFile(path)
              : await readFile(path, 'utf8');
            sourceFiles.push({ path, content: typeof content === 'string' ? content : content?.content });
          }
        }
        return auditCapabilityConnections({ ...input, sourceFiles });
      }
    });
  }

  return record('completed', {
    schema: CAPABILITY_ACQUISITION_SCHEMA,
    status: 'acquired',
    name: catalog.name,
    version: catalog.version,
    acquired,
    worldId: world.worldId,
    treeDigest: tree.treeDigest,
    contractDigest,
    verificationDigest,
    verification,
    search,
    modelCalls: 0,
    costUnits: 3,
    latencyMs: Date.now() - started,
    baselineWorkspaceMutated: false,
    grantsPermission: false
  });
}

export function revokeMissionCapability({ registry, acquired, reason = 'revoked' } = {}) {
  if (!registry || typeof registry.setAvailability !== 'function') fail('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  const revoked = revokeAcquiredCapability(acquired, reason);
  if (registry.get(acquired.name)) {
    registry.setAvailability(acquired.name, false, 'ACQUIRED_CAPABILITY_REVOKED');
  }
  return revoked;
}

export function rollbackMissionCapability({ registry, name } = {}) {
  if (!registry?.get?.(name)) return Object.freeze({ status: 'not_registered', name });
  registry.setAvailability(name, false, 'ACQUIRED_CAPABILITY_ROLLED_BACK');
  return Object.freeze({ status: 'rolled_back', name, availability: false });
}
