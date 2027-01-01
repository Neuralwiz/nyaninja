/**
 * Bounded Mission capability acquisition.
 * Search existing tools, verified packages and reference skills first.
 * Construct a candidate only when the required functionality is genuinely missing.
 * Independent verification, permission bounds, revocation and rollback stay on
 * the existing ToolRegistry and repair path.
 */
import { readFile } from 'node:fs/promises';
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
import {
  contentDigest, deriveEnvironmentDigest, deriveWorldIdentity, digestValue, fail
} from './capability-identity.mjs';
import { classifyCapabilityGap, createCapabilityRequirement } from './capability-requirement.mjs';
import { createExecutableCapabilityPackage } from './capability-package.mjs';
import { createMemoryCapabilityPackageStore } from './capability-package-store.mjs';
import {
  evaluateIsolatedCandidate, executeIsolatedPackage
} from './isolated-capability-runner.mjs';
import {
  frozenAcceptanceTestsFor, frozenHoldoutTestsFor, synthesizeCapabilityCandidate
} from './capability-synthesizer.mjs';
import { assessAcquiredCapabilityValidity } from './capability-validity.mjs';
import { selectEvidenceDrivenReuse } from './capability-reuse.mjs';
import { createCandidateVerificationContract, bindCandidateVerificationEvidence } from './candidate-verification-contract.mjs';

export const CAPABILITY_ACQUISITION_SCHEMA = 'nyaninja/capability-acquisition/v1';
const ALLOWED_PERMISSIONS = Object.freeze(['workspace.read', 'evidence.read']);
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const digest = value => digestValue(value);
const admissionLocks = new Map();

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

export function identifyMissingCapability({
  requiredName, registry, skills = [], packages = [], requirement = null, reuseOutcomes = []
} = {}) {
  const req = requirement
    ? (requirement.schema ? requirement : createCapabilityRequirement({ ...requirement, requiredName: requirement.requiredName ?? requiredName }))
    : createCapabilityRequirement({ requiredName, desiredEffects: requiredName ? [requiredName] : [] });
  const gap = classifyCapabilityGap({ requirement: req, registry, skills, packages, reuseOutcomes });
  if (gap.class === 'reusable') {
    return Object.freeze({
      missing: false,
      reason: gap.reuse === 'skill_reference' ? 'SKILL_REFERENCE_AVAILABLE' : 'TOOL_ALREADY_REGISTERED',
      name: gap.name,
      version: gap.version,
      reuse: gap.reuse,
      class: gap.class
    });
  }
  if (typeof requiredName === 'string' && !NAME.test(requiredName) && !requirement) fail('CAPABILITY_ACQUISITION_NAME_INVALID');
  const catalog = requiredName ? CATALOG[requiredName] ?? null : null;
  return Object.freeze({
    missing: gap.missing === true,
    reason: gap.reason ?? (catalog ? 'CATALOG_CANDIDATE_AVAILABLE' : 'NO_COMPATIBLE_CAPABILITY'),
    name: requiredName ?? gap.name ?? null,
    contract: catalog?.contract ?? null,
    reuse: null,
    class: gap.class,
    skillReferences: gap.skillReferences ?? []
  });
}

export function searchCompatibleCapabilities({
  requiredName, registry, skills = [], packages = [], requirement = null, reuseOutcomes = []
} = {}) {
  const identified = identifyMissingCapability({ requiredName, registry, skills, packages, requirement, reuseOutcomes });
  const combinations = [];
  if (requiredName === 'capability_connection_audit') {
    const readers = ['workspace_read_file', 'workspace_search', 'github_inspect_source']
      .filter(name => registry?.get?.(name));
    if (readers.length) combinations.push({ tools: readers, sufficient: false, reason: 'READERS_LACK_FROZEN_AUDIT_CONTRACT' });
  }
  return Object.freeze({ identified, combinations, preferred: identified.reuse });
}

async function defaultIndependentEvaluate(input) {
  return evaluateIsolatedCandidate(input);
}

function compactVerification(verification) {
  if (!verification || typeof verification !== 'object') return verification;
  return {
    status: verification.status,
    independent: verification.independent === true,
    evaluatorId: verification.evaluatorId ?? null,
    constructorId: verification.constructorId ?? null,
    logsDigest: verification.logsDigest ?? null,
    contractDigest: verification.contractDigest ?? null,
    isolation: verification.isolation ? {
      status: verification.isolation.status ?? null,
      enforced: verification.isolation.isolation?.enforced === true || verification.isolation.enforced === true
    } : null,
    holdoutCount: verification.holdoutCount ?? 0,
    reason: verification.reason ?? null
  };
}

async function withAdmissionLock(key, fn) {
  const prior = admissionLocks.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  admissionLocks.set(key, prior.then(() => current));
  await prior;
  try {
    return await fn();
  } finally {
    release();
    if (admissionLocks.get(key) === current) admissionLocks.delete(key);
  }
}

function registerCatalogAuditTool({
  registry, catalog, readSourceFile, packageIdentity, executableDigest, store, projectId, authorize
}) {
  if (registry.get(catalog.name)) return;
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
      const decision = await authorize({ requiredName: catalog.name, permissions: ['workspace.read'], invocation: true });
      if (decision?.allowed !== true) throw new Error(decision?.reason ?? 'PERMISSION_DENIED');
      const admitted = await store.getAdmitted({ projectId, name: catalog.name });
      if (admitted?.lifecycle === 'revoked') throw new Error('ACQUIRED_CAPABILITY_REVOKED');
      if (registry.get(catalog.name)?.availability === false) throw new Error('ACQUIRED_CAPABILITY_REVOKED');
      let sourceFiles = input.sourceFiles;
      if (!Array.isArray(sourceFiles) || sourceFiles.length < 1) {
        const paths = Array.isArray(input.sourcePaths) && input.sourcePaths.length ? input.sourcePaths : [];
        if (paths.length < 1) throw new Error('CAPABILITY_AUDIT_SOURCE_REQUIRED');
        sourceFiles = [];
        for (const path of paths) {
          const content = typeof readSourceFile === 'function'
            ? await readSourceFile(path)
            : await readFile(path, 'utf8');
          sourceFiles.push({ path, content: typeof content === 'string' ? content : content?.content });
        }
      }
      const hostSource = await readFile(new URL('./capability-connection-audit.mjs', import.meta.url), 'utf8');
      if (executableDigest && contentDigest([
        { path: 'capability-connection-audit.mjs', content: hostSource },
        { path: 'run-capability-connection-audit.mjs', content: CAPABILITY_CONNECTION_AUDIT_CANDIDATE }
      ]) !== executableDigest && packageIdentity) {
        throw new Error('CAPABILITY_EXECUTABLE_DIGEST_MISMATCH');
      }
      return auditCapabilityConnections({ ...input, sourceFiles });
    }
  });
}

async function recordReuseOutcome(journal, { name, identity, status, decision, reason, measuredBenefit = null }) {
  if (!journal?.append) return;
  await journal.append({
    kind: 'cognition',
    name: 'capability.reuse',
    status,
    input: { name: name ?? null, identity: identity ?? null },
    output: {
      schema: 'nyaninja/capability-reuse/v1',
      name: name ?? null,
      identity: identity ?? null,
      decision,
      reason: reason ?? null,
      measuredBenefit,
      grantsPermission: false,
      authority: 'evidence_only'
    }
  });
}

async function registerPackageTool({
  registry, pkg, store, authorize, environmentDigest, projectId, journal = null, getReceipts = null
}) {
  const currentEnvironmentDigest = environmentDigest && /^[a-f0-9]{64}$/.test(environmentDigest)
    ? environmentDigest
    : deriveEnvironmentDigest({ isolation: 'bubblewrap' });
  if (registry.get(pkg.name)?.availability === true) return;
  if (registry.get(pkg.name)) {
    registry.setAvailability(pkg.name, true, null);
    return;
  }
  registry.register({
    name: pkg.name,
    version: pkg.version,
    description: ('Verified acquired capability ' + pkg.name + ' (' + pkg.executableDigest.slice(0, 12) + '). Executes the exact admitted package.').slice(0, 240),
    risk: 'read',
    timeoutMs: pkg.allowedResources?.timeoutMs ?? 10_000,
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: pkg.inputSchema ?? { type: 'object', additionalProperties: true },
    execute: async (input = {}) => {
      const decision = await authorize({ requiredName: pkg.name, permissions: ['workspace.read'], invocation: true });
      if (decision?.allowed !== true) throw new Error(decision?.reason ?? 'PERMISSION_DENIED');
      const current = await store.getAdmitted({ projectId, name: pkg.name });
      if (!current || current.lifecycle !== 'admitted') throw new Error('ACQUIRED_CAPABILITY_REVOKED');
      if (current.identity !== pkg.identity || current.executableDigest !== pkg.executableDigest) {
        throw new Error('CAPABILITY_EXECUTABLE_DIGEST_MISMATCH');
      }
      const validity = assessAcquiredCapabilityValidity({
        pkg: { ...pkg, lifecycle: current.lifecycle, revocationGeneration: current.revocationGeneration },
        currentRevocationGeneration: current.revocationGeneration,
        currentEnvironmentDigest
      });
      if (validity.applicable !== true) throw new Error(validity.reason);
      const receipts = typeof getReceipts === 'function' ? getReceipts() : (journal?.entries ?? []);
      const selection = selectEvidenceDrivenReuse({
        problem: {
          requiredName: pkg.name,
          desiredEffects: pkg.observableEffects ?? [pkg.name],
          resourceConstraints: { environmentDigest: currentEnvironmentDigest }
        },
        packages: [{ ...pkg, lifecycle: current.lifecycle, revocationGeneration: current.revocationGeneration }],
        receipts
      });
      if (selection.decision !== 'reuse') {
        await recordReuseOutcome(journal, {
          name: pkg.name, identity: pkg.identity, status: 'failed',
          decision: 'fallback', reason: selection.reason, measuredBenefit: false
        });
        throw new Error(selection.reason ?? 'NO_WORTHWHILE_REUSE');
      }
      if (pkg.environmentDigest && pkg.environmentDigest !== currentEnvironmentDigest) {
        throw new Error('ENVIRONMENT_INCOMPATIBLE');
      }
      try {
        if (pkg.runtimeType === 'composition') {
          const outputs = [];
          for (const step of pkg.composition?.steps ?? []) {
            const tool = registry.get(step.tool);
            if (!tool || tool.availability === false) throw new Error('COMPOSITION_TOOL_UNAVAILABLE');
            outputs.push(await tool.execute(input));
          }
          await recordReuseOutcome(journal, {
            name: pkg.name, identity: pkg.identity, status: 'completed',
            decision: 'reuse', reason: null, measuredBenefit: null
          });
          return { status: 'completed', outputs, executableDigest: pkg.executableDigest, identity: pkg.identity };
        }
        const files = pkg.content ?? await store.getContent(pkg.executableDigest);
        if (!files) throw new Error('CAPABILITY_PACKAGE_CONTENT_MISSING');
        if (contentDigest(files) !== pkg.executableDigest) throw new Error('CAPABILITY_EXECUTABLE_DIGEST_MISMATCH');
        const executed = await executeIsolatedPackage({
          files, entrypoint: pkg.entrypoint, input, timeoutMs: pkg.allowedResources?.timeoutMs ?? 10_000
        });
        if (executed.status !== 'completed') throw new Error(executed.reason ?? 'CAPABILITY_PACKAGE_EXECUTION_FAILED');
        await recordReuseOutcome(journal, {
          name: pkg.name, identity: pkg.identity, status: 'completed',
          decision: 'reuse', reason: null, measuredBenefit: null
        });
        return {
          ...executed.output,
          executableDigest: pkg.executableDigest,
          identity: pkg.identity,
          isolation: executed.isolation
        };
      } catch (error) {
        const reason = String(error?.message ?? error).slice(0, 120);
        const disproved = !/PERMISSION|ENVIRONMENT_INCOMPATIBLE|DIGEST_MISMATCH|REVOKED|TIMEOUT|UNAVAILABLE|NO_WORTHWHILE_REUSE|REUSE_/i.test(reason);
        if (disproved) {
          await recordReuseOutcome(journal, {
            name: pkg.name, identity: pkg.identity, status: 'failed',
            decision: 'fallback', reason, measuredBenefit: false
          });
        }
        throw error;
      }
    }
  });
}

export async function rehydrateAdmittedCapabilities({
  registry, store, projectId, authorize = async () => ({ allowed: true }), environmentDigest = null,
  journal = null, getReceipts = null
} = {}) {
  if (!registry || !store) fail('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  if (typeof store.hydrate === 'function') await store.hydrate();
  const admitted = await store.listAdmitted({ projectId });
  const restored = [];
  for (const record of admitted) {
    if (record.lifecycle !== 'admitted') continue;
    const pkg = await store.loadPackage({ projectId, name: record.descriptor.name });
    if (!pkg) continue;
    await registerPackageTool({ registry, pkg, store, authorize, environmentDigest, projectId, journal, getReceipts });
    restored.push(pkg.name);
  }
  return Object.freeze({ restored, count: restored.length });
}

export const CAPABILITY_ACQUISITION_COST_UNITS = 3;
export const CAPABILITY_ACQUISITION_BUDGET_UNITS = 8;

function receiptCostUnits(entry, { allowToolReceipt = false } = {}) {
  const output = entry?.output;
  if (!output || typeof output !== 'object') return 0;
  if (entry.name === 'capability.acquisition' && entry.status === 'completed' &&
      Number.isSafeInteger(output.costUnits) && output.costUnits > 0) {
    return output.costUnits;
  }
  if (allowToolReceipt && entry.kind === 'tool' && entry.name === 'capability_acquire' &&
      (entry.status === 'ok' || entry.status === 'completed') &&
      Number.isSafeInteger(output.costUnits) && output.costUnits > 0) {
    return output.costUnits;
  }
  return 0;
}

export function remainingCapabilityCostUnits({
  journal = null, priorReceipts = [], maxCostUnits = CAPABILITY_ACQUISITION_BUDGET_UNITS, missionId = null
} = {}) {
  const seen = new Set();
  let spent = 0;
  const currentMission = typeof missionId === 'string' && missionId ? missionId : null;
  for (const entry of Array.isArray(priorReceipts) ? priorReceipts : []) {
    if (currentMission && typeof entry?.missionId === 'string' && entry.missionId !== currentMission) continue;
    const units = receiptCostUnits(entry, { allowToolReceipt: true });
    if (units < 1) continue;
    const key = typeof entry?.hash === 'string' ? entry.hash : `prior:${entry?.kind ?? ''}:${entry?.name ?? ''}:${entry?.seq ?? ''}:${units}`;
    if (seen.has(key)) continue;
    seen.add(key);
    spent += units;
  }
  for (const entry of Array.isArray(journal?.entries) ? journal.entries : []) {
    if (currentMission && typeof entry?.missionId === 'string' && entry.missionId !== currentMission) continue;
    const units = receiptCostUnits(entry);
    if (units < 1) continue;
    const key = typeof entry?.hash === 'string' ? entry.hash : `${entry?.kind ?? ''}:${entry?.name ?? ''}:${entry?.seq ?? ''}:${units}`;
    if (seen.has(key)) continue;
    seen.add(key);
    spent += units;
  }
  const ceiling = Number.isSafeInteger(maxCostUnits) && maxCostUnits > 0 ? maxCostUnits : CAPABILITY_ACQUISITION_BUDGET_UNITS;
  return Math.max(0, ceiling - spent);
}

export async function acquireMissionCapability({
  requiredName = null,
  requirement = null,
  registry,
  journal = null,
  skills = [],
  permissions = ['workspace.read'],
  sourceRevision,
  expectedRevision = null,
  authoritativeRevision = null,
  environmentGenome = null,
  previousGenome = null,
  budget = { maxCostUnits: CAPABILITY_ACQUISITION_BUDGET_UNITS, remainingCostUnits: CAPABILITY_ACQUISITION_BUDGET_UNITS },
  reserveBudget = null,
  settleBudget = null,
  authorize = async () => ({ allowed: false, reason: 'AUTHORIZATION_REQUIRED' }),
  evaluateCandidate = defaultIndependentEvaluate,
  readSourceFile = null,
  auditSource = null,
  inject = {},
  projectId = null,
  missionId = null,
  taskId = null,
  claimId = null,
  parentWorldId = null,
  environmentGenomeDigest = null,
  packageStore = null,
  observations = [],
  holdouts = [],
  suppliedCandidate = null,
  persistExperience = null,
  priorReceipts = []
} = {}) {
  if (!registry || typeof registry.get !== 'function' || typeof registry.register !== 'function') {
    fail('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  }
  const started = Date.now();
  const store = packageStore ?? createMemoryCapabilityPackageStore();
  const resolvedProjectId = typeof projectId === 'string' && projectId.trim()
    ? projectId.trim()
    : (typeof journal?.projectId === 'string' && journal.projectId.trim() ? journal.projectId.trim() : null);
  if (!resolvedProjectId) fail('CAPABILITY_PROJECT_INVALID');
  const resolvedRevision = authoritativeRevision ?? sourceRevision;
  if (typeof resolvedRevision !== 'string' || !resolvedRevision) fail('CAPABILITY_SOURCE_REVISION_INVALID');
  const req = createCapabilityRequirement({
    ...(requirement ?? {}),
    requiredName: requirement?.requiredName ?? requiredName,
    desiredEffects: requirement?.desiredEffects ?? (requiredName ? [requiredName] : requirement?.desiredEffects)
  });
  const record = async (status, output) => {
    if (journal?.append) {
      await journal.append({
        kind: 'cognition', name: 'capability.acquisition', status,
        input: { requiredName: req.requiredName, requirementId: req.requirementId, sourceRevision: resolvedRevision },
        output
      });
    }
    return output;
  };

  const auth = inject.deniedPermissions === true
    ? { allowed: false, reason: 'PERMISSION_DENIED' }
    : await authorize({ requiredName: req.requiredName, permissions, requirement: req });
  if (auth?.allowed !== true) {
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

  if ((expectedRevision && resolvedRevision !== expectedRevision) ||
      (authoritativeRevision && sourceRevision && sourceRevision !== authoritativeRevision) ||
      inject.staleRevision === true) {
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

  const packages = typeof store.listAdmitted === 'function'
    ? (await store.listAdmitted({ projectId: resolvedProjectId }))
      .filter(item => item.lifecycle === 'admitted')
      .map(item => ({ ...item.descriptor, lifecycle: item.lifecycle, environmentDigest: item.descriptor?.environmentDigest }))
    : [];
  const reuseReceipts = [
    ...(Array.isArray(priorReceipts) ? priorReceipts : []),
    ...(Array.isArray(journal?.entries) ? journal.entries : [])
  ];
  const currentEnvironmentDigest = environmentGenomeDigest && /^[a-f0-9]{64}$/.test(environmentGenomeDigest)
    ? environmentGenomeDigest
    : deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: environmentGenome?.digest ?? null });
  const reuseRequirement = currentEnvironmentDigest
    ? { ...req, resourceConstraints: { ...(req.resourceConstraints ?? {}), environmentDigest: currentEnvironmentDigest } }
    : req;
  const search = searchCompatibleCapabilities({
    requiredName: req.requiredName, registry, skills, packages, requirement: reuseRequirement, reuseOutcomes: reuseReceipts
  });
  if (search.identified.missing !== true && search.identified.class === 'reusable') {
    if (search.identified.reuse === 'verified_package') {
      const loaded = await store.loadPackage({ projectId: resolvedProjectId, name: search.identified.name });
      if (loaded) {
        if (CATALOG[loaded.name]) {
          registerCatalogAuditTool({
            registry, catalog: CATALOG[loaded.name], readSourceFile,
            packageIdentity: loaded.identity, executableDigest: loaded.executableDigest,
            store, projectId: resolvedProjectId, authorize
          });
        } else {
          await registerPackageTool({
            registry, pkg: loaded, store, authorize, environmentDigest: currentEnvironmentDigest,
            projectId: resolvedProjectId, journal,
            getReceipts: () => [...reuseReceipts, ...(journal?.entries ?? [])]
          });
        }
      }
    }
    return record('completed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA,
      status: 'reused',
      name: search.identified.name,
      reuse: search.identified.reuse,
      search,
      modelCalls: 0,
      latencyMs: Date.now() - started,
      grantsPermission: false
    });
  }
  if (['unavailable', 'unauthorized', 'incompatible'].includes(search.identified.class) &&
      search.identified.class !== 'missing' && CATALOG[req.requiredName] == null && !suppliedCandidate && observations.length < 1) {
    return record('blocked', {
      schema: CAPABILITY_ACQUISITION_SCHEMA,
      status: 'blocked',
      reason: search.identified.reason,
      class: search.identified.class,
      search,
      grantsPermission: false
    });
  }

  const environmentDigest = environmentGenomeDigest && /^[a-f0-9]{64}$/.test(environmentGenomeDigest)
    ? environmentGenomeDigest
    : deriveEnvironmentDigest({ isolation: 'bubblewrap', genomeDigest: environmentGenome?.digest ?? null });
  const worldParent = parentWorldId && /^[a-f0-9]{64}$/.test(parentWorldId)
    ? parentWorldId
    : deriveWorldIdentity({ projectId: resolvedProjectId, sourceRevision: resolvedRevision });

  const lockKey = resolvedProjectId + ':' + (req.requiredName ?? req.requirementId);
  return withAdmissionLock(lockKey, async () => {
    let reservation = null;
    let reservedSettled = false;
    const settleReserved = async outcome => {
      if (!reservation || reservedSettled || typeof settleBudget !== 'function') return;
      reservedSettled = true;
      await settleBudget({ reservation, units: CAPABILITY_ACQUISITION_COST_UNITS, outcome });
    };
    if (typeof reserveBudget === 'function') {
      reservation = await reserveBudget({ units: CAPABILITY_ACQUISITION_COST_UNITS, requirementId: req.requirementId });
      if (reservation?.reserved !== true) {
        return record('blocked', {
          schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'BUDGET_EXHAUSTED',
          costAuthority: 'durable_reservation', grantsPermission: false
        });
      }
    } else if (!Number.isSafeInteger(budget?.remainingCostUnits) ||
        budget.remainingCostUnits < CAPABILITY_ACQUISITION_COST_UNITS ||
        inject.exhaustedBudget === true) {
      return record('blocked', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'blocked', reason: 'BUDGET_EXHAUSTED',
        costAuthority: 'caller_units', grantsPermission: false
      });
    }
    try {
    const catalog = req.requiredName ? CATALOG[req.requiredName] : null;
    let files;
    let acceptanceTests;
    let holdoutTests = [];
    let candidate;
    let runtimeType = 'trusted_host';
    let entrypoint = null;
    let synthesis = 'catalog';

    if (catalog) {
      const source = auditSource ?? await readFile(new URL('./capability-connection-audit.mjs', import.meta.url), 'utf8');
      files = candidateFilesFor(catalog, source);
      if (inject.corruptedArtifact === true) {
        files = files.map((file, index) => index === 0 ? { ...file, content: file.content + '\n// corrupted\n' } : file);
      }
      acceptanceTests = catalog.acceptanceTests;
      candidate = { name: catalog.name, version: catalog.version, files, entrypoint: 'run-capability-connection-audit.mjs' };
      entrypoint = 'run-capability-connection-audit.mjs';
    } else {
      const tools = (registry.listDescriptors?.() ?? []).map(item => registry.get(item.name)).filter(Boolean);
      candidate = synthesizeCapabilityCandidate({
        requirement: req, observations, tools, suppliedCandidate
      });
      files = candidate.files;
      runtimeType = candidate.runtimeType;
      entrypoint = candidate.entrypoint;
      synthesis = candidate.synthesis;
      const training = observations.map(item => item.geometry ?? item).filter(item => item?.vertices);
      acceptanceTests = frozenAcceptanceTestsFor(candidate, training);
      holdoutTests = frozenHoldoutTestsFor(candidate, holdouts);
      if (runtimeType !== 'composition' && holdoutTests.length < 1) {
        return record('failed', {
          schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'HOLDOUT_REQUIRED',
          grantsPermission: false
        });
      }
    }

    const world = createIsolatedCandidateWorld({
      projectId: resolvedProjectId,
      name: 'capability-candidate',
      parentWorldId: worldParent,
      sourceRevision: resolvedRevision,
      environmentGenomeDigest: environmentDigest,
      files: files.length ? files : [{ path: 'composition.json', content: canonicalJson(candidate.composition ?? {}) }]
    });
    const tree = inspectCandidateTree({
      files: files.length ? files : [{ path: 'composition.json', content: canonicalJson(candidate.composition ?? {}) }],
      claimedDigest: inject.corruptedArtifact === true ? '0'.repeat(64) : world.treeDigest
    });
    if (tree.status !== 'passed') {
      return record('failed', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: tree.reason,
        worldId: world.worldId, grantsPermission: false
      });
    }

    const artifactDigest = contentDigest(files.length ? files : [{ path: 'composition.json', content: canonicalJson(candidate.composition ?? {}) }]);
    const contract = createCandidateVerificationContract({
      candidateId: (candidate.name ?? 'candidate').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'candidate',
      candidateFiles: files.length ? files : [{ path: 'composition.json', content: canonicalJson(candidate.composition ?? {}) }],
      baselineFiles: files.length ? files : [{ path: 'composition.json', content: '{"baseline":true}' }],
      acceptanceTests: [...acceptanceTests, ...holdoutTests],
      environmentDigest,
      artifactDigest,
      missionId
    });

    const verification = inject.failedVerification === true
      ? { status: 'failed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox', reason: 'INJECTED_VERIFICATION_FAILURE' }
      : await evaluateCandidate({
        candidateFiles: files,
        acceptanceTests,
        holdoutTests,
        constructorId: 'NyaNinjaExecutionAgent',
        evaluatorId: 'NyaNinjaRepairSandbox',
        world,
        contract
      });

    if (verification?.status === 'not_run') {
      return record('unknown', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'unknown', reason: verification.reason ?? 'VERIFICATION_NOT_RUN',
        verification: compactVerification(verification), grantsPermission: false
      });
    }
    if (verification?.status !== 'passed' || verification?.independent !== true ||
        verification?.evaluatorId === 'NyaNinjaExecutionAgent') {
      return record('failed', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'INDEPENDENT_VERIFICATION_FAILED',
        verification: compactVerification(verification), grantsPermission: false
      });
    }
    if (verification.contractDigest && verification.contractDigest !== contract.digest && evaluateCandidate !== defaultIndependentEvaluate) {
      // External evaluators must bind the frozen contract when they return one.
      if (verification.contractDigest !== contract.digest) {
        return record('failed', {
          schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'VERIFICATION_CONTRACT_MISMATCH',
          grantsPermission: false
        });
      }
    }

    const bound = verification.logsDigest
      ? bindCandidateVerificationEvidence(contract, {
        evaluatorId: 'NyaNinjaRepairSandbox',
        contractDigest: contract.digest,
        candidateDigest: contract.candidateDigest,
        missionId: contract.missionId,
        acceptanceTestDigest: contract.acceptanceTestDigest,
        environmentDigest: contract.environmentDigest,
        artifactDigest: contract.artifactDigest,
        status: 'passed',
        testPassed: true,
        logsDigest: verification.logsDigest,
        stale: false
      })
      : { status: evaluateCandidate === defaultIndependentEvaluate ? 'rejected' : 'accepted' };
    if (evaluateCandidate === defaultIndependentEvaluate && bound.status !== 'accepted') {
      return record('failed', {
        schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'VERIFICATION_EVIDENCE_UNBOUND',
        verification: compactVerification(verification), grantsPermission: false
      });
    }

    const contractDigest = digest(catalog?.contract ?? req);
    const verificationDigest = digest({
      treeDigest: tree.treeDigest,
      contractDigest: contract.digest,
      evaluatorId: verification.evaluatorId,
      status: verification.status,
      artifactDigest,
      logsDigest: verification.logsDigest ?? null
    });

    if (catalog) {
      const hostSource = await readFile(new URL('./capability-connection-audit.mjs', import.meta.url), 'utf8');
      const hostDigest = contentDigest([
        { path: 'capability-connection-audit.mjs', content: hostSource },
        { path: 'run-capability-connection-audit.mjs', content: CAPABILITY_CONNECTION_AUDIT_CANDIDATE }
      ]);
      if (hostDigest !== artifactDigest) {
        return record('failed', {
          schema: CAPABILITY_ACQUISITION_SCHEMA, status: 'failed', reason: 'CAPABILITY_EXECUTABLE_DIGEST_MISMATCH',
          grantsPermission: false
        });
      }
    }

    const acquired = createAcquiredCapability({
      name: candidate.name,
      version: candidate.version ?? '1.0.0',
      permissions: catalog?.permissions ?? ['workspace.read'],
      resourceLimits: { maxFiles: 8, timeoutMs: 5000 },
      provenance: { source: 'laboratory_candidate', sourceDigest: tree.treeDigest },
      contractDigest,
      verificationDigest
    });
    const pkg = createExecutableCapabilityPackage({
      name: candidate.name,
      version: candidate.version ?? '1.0.0',
      files: files.length ? files : [{ path: 'composition.json', content: canonicalJson(candidate.composition ?? {}) }],
      entrypoint: entrypoint ?? 'composition.json',
      runtimeType: catalog ? 'trusted_host' : runtimeType,
      inputSchema: catalog ? { type: 'object' } : { type: 'object', additionalProperties: true },
      outputSchema: { type: 'object' },
      environmentDigest,
      observableEffects: req.desiredEffects,
      projectId: resolvedProjectId,
      applicability: { domain: req.domain, preconditions: req.preconditions },
      sourceMissionId: missionId,
      sourceTaskId: taskId,
      sourceClaimId: claimId,
      verificationContractDigest: contract.digest,
      evidenceDigest: verificationDigest,
      lifecycle: 'verified',
      composition: candidate.composition ?? null,
      falsificationConditions: ['holdout failure', 'digest mismatch', 'environment change'],
      reverificationConditions: ['source revision change', 'policy change', 'dependency change']
    });

    let verificationReceipt = null;
    if (journal?.append) {
      verificationReceipt = await journal.append({
        kind: 'cognition',
        name: 'capability.package_verified',
        status: 'completed',
        input: { name: pkg.name, requirementId: req.requirementId },
        output: {
          identity: pkg.identity,
          executableDigest: pkg.executableDigest,
          verificationDigest,
          contractDigest: contract.digest
        }
      });
    }
    const admitted = await store.admit({
      projectId: resolvedProjectId,
      pkg,
      receipt: verificationReceipt
        ? {
          runId: journal.runId,
          receiptId: verificationReceipt.id,
          receiptHash: verificationReceipt.hash,
          id: verificationReceipt.id,
          hash: verificationReceipt.hash
        }
        : null
    });

    if (catalog) {
      registerCatalogAuditTool({
        registry, catalog, readSourceFile, packageIdentity: pkg.identity,
        executableDigest: pkg.executableDigest, store, projectId: resolvedProjectId, authorize
      });
    } else {
      await registerPackageTool({
        registry, pkg, store, authorize, environmentDigest, projectId: resolvedProjectId,
        journal, getReceipts: () => [...reuseReceipts, ...(journal?.entries ?? [])]
      });
    }

    if (typeof persistExperience === 'function' && journal?.entries?.length) {
      const receipt = journal.entries.at(-1);
      await persistExperience({
        experience: {
          name: pkg.name,
          version: pkg.version,
          verificationDigest,
          packageIdentity: pkg.identity,
          executableDigest: pkg.executableDigest,
          independentVerification: { status: 'passed', independent: true }
        },
        sourceReceipts: [{ id: receipt.id, hash: receipt.hash }]
      }).catch(() => undefined);
    }
    await settleReserved('completed');

    return record('completed', {
      schema: CAPABILITY_ACQUISITION_SCHEMA,
      status: admitted.status === 'reused' ? 'reused' : 'acquired',
      name: pkg.name,
      version: pkg.version,
      acquired,
      package: {
        identity: pkg.identity,
        executableDigest: pkg.executableDigest,
        runtimeType: pkg.runtimeType,
        capabilityId: pkg.capabilityId
      },
      worldId: world.worldId,
      treeDigest: tree.treeDigest,
      artifactDigest,
      environmentDigest,
      contractDigest: contract.digest,
      verificationDigest,
      verification: compactVerification({ ...verification, contractDigest: contract.digest }),
      search,
      synthesis,
      modelCalls: 0,
      costUnits: CAPABILITY_ACQUISITION_COST_UNITS,
      costAuthority: reservation ? 'durable_reservation' : 'caller_units',
      latencyMs: Date.now() - started,
      baselineWorkspaceMutated: false,
      grantsPermission: false
    });
    } finally {
      await settleReserved('failed');
    }
  });
}

export function revokeMissionCapability({ registry, acquired, reason = 'revoked', packageStore = null, projectId = null } = {}) {
  if (!registry || typeof registry.setAvailability !== 'function') fail('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  const revoked = acquired?.schema === 'nyaninja/acquired-capability/v1'
    ? revokeAcquiredCapability(acquired, reason)
    : acquired;
  if (registry.get(acquired.name)) {
    registry.setAvailability(acquired.name, false, 'ACQUIRED_CAPABILITY_REVOKED');
  }
  if (packageStore && projectId && acquired?.name) {
    Promise.resolve(packageStore.revoke({ projectId, name: acquired.name, reason })).catch(() => undefined);
  }
  return revoked;
}

export async function revokeAdmittedCapability({
  registry, name, acquired = null, reason = 'revoked', packageStore = null, projectId
} = {}) {
  const store = packageStore ?? createMemoryCapabilityPackageStore();
  if (registry?.get?.(name)) registry.setAvailability(name, false, 'ACQUIRED_CAPABILITY_REVOKED');
  const revoked = acquired ? revokeMissionCapability({ registry, acquired, reason, packageStore: store, projectId }) : { name, revoked: true };
  if (projectId) await store.revoke({ projectId, name, reason });
  return revoked;
}

export function rollbackMissionCapability({ registry, name } = {}) {
  if (!registry?.get?.(name)) return Object.freeze({ status: 'not_registered', name });
  registry.setAvailability(name, false, 'ACQUIRED_CAPABILITY_ROLLED_BACK');
  return Object.freeze({ status: 'rolled_back', name, availability: false });
}

export { identifyMissingCapability as identifyCapabilityGap };
