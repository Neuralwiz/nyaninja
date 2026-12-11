import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { resolveBotProfileLimits } from './bot-profiles.mjs';

const SCHEMA = 'nyaninja/system-self-model/v1';
const MAX_TOOLS = 96;
const MAX_SPECIALISTS = 16;
const MAX_RECEIPTS = 2000;
const safeText = (value, limit = 160) => typeof value === 'string' ? value.trim().slice(0, limit) : null;
const safeList = (value, max = 64) => Array.isArray(value)
  ? [...new Set(value.filter(item => typeof item === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(item)))].slice(0, max).sort()
  : [];

function toolSnapshot(registry, toolCapabilities) {
  const names = typeof registry?.names === 'function' ? registry.names() : [];
  const allowed = Array.isArray(toolCapabilities) ? new Set(safeList(toolCapabilities, 128)) : null;
  const available = [], unavailable = [];
  for (const name of names.slice(0, MAX_TOOLS)) {
    const tool = registry.get(name);
    if (!tool) continue;
    const missingCapabilities = allowed && (!tool.capabilities?.length ||
      tool.capabilities.some(capability => !allowed.has(capability)));
    const reasons = [];
    if (tool.availability !== true) reasons.push('registry_unavailable');
    if (missingCapabilities) reasons.push('capability_not_enabled_for_run');
    const row = {
      name: safeText(tool.name, 64) ?? name,
      version: safeText(tool.version, 64) ?? 'unknown',
      risk: ['read', 'write', 'external'].includes(tool.risk) ? tool.risk : 'unknown',
      capabilities: safeList(tool.capabilities, 24),
      effects: safeList(tool.effects, 24),
      approval: tool.approvalPolicy === 'always' || tool.risk === 'external'
        ? 'owner_approval_always'
        : tool.approvalPolicy === 'never' ? 'never_by_tool_metadata' : 'trusted_policy_decides',
      idempotency: ['required', 'per_call'].includes(tool.idempotency) ? tool.idempotency : 'unknown'
    };
    if (reasons.length) unavailable.push({ ...row, reasons });
    else available.push(row);
  }
  return {
    registryVisible: typeof registry?.names === 'function' && typeof registry?.get === 'function',
    registeredCount: names.length,
    listedCount: Math.min(names.length, MAX_TOOLS),
    truncated: names.length > MAX_TOOLS,
    capabilityFilter: allowed === null ? 'none_supplied' : 'explicit_allowlist',
    enabledCapabilities: allowed === null ? null : [...allowed].sort(),
    available,
    unavailable
  };
}

function missionSnapshot({ registry, missionMemory, missionIdentity, missionExecutionCatalog, toolCapabilities }) {
  const commit = registry?.get?.('mission_commit_plan');
  const execute = registry?.get?.('mission_execute_committed');
  const enabled = new Set(safeList(toolCapabilities, 128));
  const toolsReady = missionMemory === true &&
    commit?.availability === true && execute?.availability === true &&
    commit.capabilities?.includes('mission.plan.commit') &&
    execute.capabilities?.includes('mission.execute') &&
    enabled.has('mission.plan.commit') && enabled.has('mission.execute');
  const catalog = Array.isArray(missionExecutionCatalog) ? missionExecutionCatalog.filter(item =>
    item && typeof item.capabilityId === 'string' && typeof item.capabilityVersion === 'string' &&
    typeof item.toolName === 'string' && typeof item.verifierToolName === 'string' &&
    item.toolName !== item.verifierToolName && item.inputSchema && typeof item.inputSchema === 'object'
  ).slice(0, 32) : [];
  const identityReady = typeof missionIdentity?.projectId === 'string' &&
    typeof missionIdentity?.missionId === 'string';
  return {
    enabled: toolsReady && catalog.length > 0 && identityReady,
    reason: !missionMemory ? 'mission_memory_disabled'
      : !toolsReady ? 'commit_or_execute_capability_not_ready'
      : !catalog.length ? 'no_verified_executor_verifier_bindings'
      : !identityReady ? 'project_or_mission_identity_missing' : null,
    identity: identityReady ? {
      projectId: safeText(missionIdentity.projectId, 120),
      missionId: safeText(missionIdentity.missionId, 128)
    } : null,
    verifiedBindings: catalog.map(item => ({
      capability: { id: safeText(item.capabilityId, 96), version: safeText(item.capabilityVersion, 64) },
      executor: { name: safeText(item.toolName, 64), version: safeText(item.toolVersion, 64), risk: safeText(item.risk, 24) },
      verifier: { name: safeText(item.verifierToolName, 64), version: safeText(item.verifierToolVersion, 64) }
    }))
  };
}

function workingMemorySnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const plan = Array.isArray(value.plan) ? value.plan.slice(0, 16).map((step, index) => ({
    id: Number.isSafeInteger(step?.id) ? step.id : index + 1,
    title: safeText(step?.title, 180) ?? 'untitled',
    status: ['pending', 'in_progress', 'done', 'blocked', 'skipped'].includes(step?.status) ? step.status : 'unknown',
    ...(step?.note ? { note: safeText(step.note, 240) } : {})
  })) : [];
  const findings = Array.isArray(value.findings) ? value.findings.slice(-12).map(finding => ({
    text: safeText(finding?.text, 360) ?? '',
    receipts: safeList(finding?.receipts, 8)
  })).filter(item => item.text) : [];
  return {
    goal: safeText(value.goal, 500),
    plan,
    findings,
    nextStep: safeText(value.nextStep, 300),
    updates: Number.isSafeInteger(value.updates) && value.updates >= 0 ? value.updates : 0,
    turn: {
      step: Number.isSafeInteger(value.step) && value.step >= 1 ? value.step : null,
      maxSteps: Number.isSafeInteger(value.maxSteps) && value.maxSteps >= 1 ? value.maxSteps : null,
      toolCalls: Number.isSafeInteger(value.toolCalls) && value.toolCalls >= 0 ? value.toolCalls : null,
      maxToolCalls: Number.isSafeInteger(value.maxToolCalls) && value.maxToolCalls >= 0 ? value.maxToolCalls : null,
      remainingRunMs: Number.isFinite(value.remainingRunMs) && value.remainingRunMs >= 0 ? Math.floor(value.remainingRunMs) : null
    }
  };
}

function journalSnapshot(journal) {
  const entries = Array.isArray(journal?.entries) ? journal.entries.slice(-MAX_RECEIPTS) : [];
  const counts = {};
  for (const entry of entries) {
    const status = safeText(entry?.status, 40) ?? 'unknown';
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return {
    receiptCount: entries.length,
    statusCounts: counts,
    recentOutcomes: entries.slice(-8).map(entry => ({
      kind: safeText(entry?.kind, 40) ?? 'unknown',
      name: safeText(entry?.name, 120) ?? 'unknown',
      status: safeText(entry?.status, 40) ?? 'unknown'
    }))
  };
}

/**
 * Derive a bounded operational self-model from trusted runtime objects.
 * It describes configuration and receipts; it never grants permissions or
 * infers access to machines, accounts, networks or files outside those adapters.
 */
export function buildSystemSelfModel({
  runId, model = null, registry, toolCapabilities = null, missionMemory = false,
  missionIdentity = null, missionExecutionCatalog = [], journal = null,
  policy = {}, specialists = [], workerProfiles = [], repository = null, sourceCommitSha = null,
  workspaceRevision = null, workingMemory = null
} = {}) {
  const toolCatalog = toolSnapshot(registry, toolCapabilities);
  const missionExecutionState = missionSnapshot({ registry, missionMemory, missionIdentity, missionExecutionCatalog, toolCapabilities });
  const verifiedBindingByCapability = new Map(missionExecutionState.verifiedBindings.map(binding =>
    [binding.capability.id + '@' + binding.capability.version, binding]));
  const botProfileEntries = (Array.isArray(workerProfiles) ? workerProfiles : []).slice(0, 32).map(profile => {
    const capabilities = Array.isArray(profile?.capabilities) ? profile.capabilities.slice(0, 32)
      .filter(item => typeof item?.id === 'string' && typeof item?.version === 'string') : [];
    const toolBindings = capabilities.map(capability =>
      verifiedBindingByCapability.get(capability.id + '@' + capability.version) ?? null);
    const missingCapabilities = capabilities.filter((capability, index) => !toolBindings[index])
      .map(capability => ({ id: safeText(capability.id, 96), version: safeText(capability.version, 64) }));
    const blockers = [];
    if (!missionExecutionState.enabled) blockers.push(missionExecutionState.reason ?? 'mission_execution_not_ready');
    if (!capabilities.length) blockers.push('no_capabilities_configured');
    if (missingCapabilities.length) blockers.push('capability_executor_verifier_binding_missing');
    if (profile?.maxRisk === 'write' && profile?.workspaceScope !== 'task_snapshot') blockers.push('write_scope_not_isolated');
    if (profile?.independentReviewRequired !== true) blockers.push('independent_review_required');
    return {
      id: safeText(profile?.id, 64),
      version: safeText(profile?.version, 64),
      role: safeText(profile?.role, 80),
      description: safeText(profile?.description, 400),
      mode: profile?.mode === 'mission_worker' ? 'mission_worker' : 'unknown',
      maxRisk: ['read', 'write', 'external'].includes(profile?.maxRisk) ? profile.maxRisk : 'unknown',
      capabilityCount: capabilities.length,
      capabilities: capabilities.slice(0, 8).map(item => ({ id: safeText(item.id, 96), version: safeText(item.version, 64) })),
      capabilitiesTruncated: capabilities.length > 8,
      permissions: safeList(profile?.permissions, 16),
      workspaceScope: ['none', 'task_snapshot'].includes(profile?.workspaceScope) ? profile.workspaceScope : 'unknown',
      limits: profile ? resolveBotProfileLimits(profile) : null,
      assignmentPolicy: 'automatic_exact_capability_least_privilege',
      independentReviewRequired: profile?.independentReviewRequired === true,
      executionStatus: blockers.length ? 'blocked' : 'ready',
      blockers,
      missingCapabilityCount: missingCapabilities.length,
      missingCapabilities: missingCapabilities.slice(0, 8),
      toolBindingCount: toolBindings.filter(Boolean).length,
      toolBindingsTruncated: toolBindings.filter(Boolean).length > 8,
      toolBindings: toolBindings.filter(Boolean).slice(0, 8).map(binding => ({
        capability: binding.capability,
        executor: binding.executor,
        verifier: binding.verifier
      }))
    };
  });
  const snapshot = {
    schema: SCHEMA,
    identity: {
      name: 'NyaNinja',
      role: 'one Operator coordinating policy-governed tools, missions and specialist reviews',
      activeModel: {
        provider: safeText(model?.provider, 64) ?? 'unknown',
        name: safeText(model?.name, 96) ?? 'unknown'
      },
      awarenessType: 'runtime_derived_operational_model_not_a_claim_of_consciousness'
    },
    run: {
      id: safeText(runId, 160),
      projectId: safeText(missionIdentity?.projectId, 120) ?? safeText(journal?.projectId, 120),
      missionId: safeText(missionIdentity?.missionId, 128) ?? safeText(journal?.missionId, 128),
      attemptId: safeText(journal?.attemptId, 160),
      repository: safeText(repository, 240),
      sourceCommitSha: /^[a-f0-9]{7,64}$/i.test(sourceCommitSha ?? '') ? sourceCommitSha : null,
      workspaceRevision: Number.isSafeInteger(workspaceRevision) && workspaceRevision >= 0 ? workspaceRevision : null
    },
    tools: toolCatalog,
    missionExecution: missionExecutionState,
    specialists: {
      count: Math.min(Array.isArray(specialists) ? specialists.length : 0, MAX_SPECIALISTS),
      entries: (Array.isArray(specialists) ? specialists : []).slice(0, MAX_SPECIALISTS)
        .filter(item => typeof item?.id === 'string' && item.id.trim())
        .map(item => ({
          id: safeText(item.id, 64),
          role: safeText(item.role, 64),
          focus: safeText(item.focus, 400),
          mode: item.mode === 'read_only_challenge' ? item.mode : 'read_only_challenge',
          writeAuthority: false
        }))
    },
    bots: {
      configuredCount: botProfileEntries.length,
      profiles: botProfileEntries
    },
    budgets: {
      maxSteps: Number.isSafeInteger(policy.maxSteps) ? policy.maxSteps : null,
      maxToolCalls: Number.isSafeInteger(policy.maxToolCalls) ? policy.maxToolCalls : null,
      maxRunMs: Number.isSafeInteger(policy.maxRunMs) ? policy.maxRunMs : null,
      toolTimeoutMs: Number.isSafeInteger(policy.toolTimeoutMs) ? policy.toolTimeoutMs : null
    },
    journal: journalSnapshot(journal),
    workingMemory: workingMemorySnapshot(workingMemory),
    operatingRules: [
      'This snapshot describes runtime configuration at the start of this run; it is not an authorization token.',
      'A listed tool is only registered and capability-eligible. The trusted authorizer rechecks every call and may still deny it.',
      'A specialist listed here can only perform its declared read-only challenge; it is not an independent write-capable bot.',
      'A bot profile is a trusted task-worker contract, not a free-standing tool or permission grant; the dispatcher rechecks its exact version, capability, risk and permission scope.',
      'When a task omits a worker, the trusted compiler may select the least-privileged active profile with the exact capability version; the selected identity and effective limits are pinned into the plan digest.',
      'Per-bot parallelism, execution time, output size and model-spend reservations are bounded by the compiled worker limits; every model-using task tool must use modelCostBudget, which is bot-scoped when assigned and Mission-scoped otherwise.',
      'Explicit bot assignments must reference an exact configured profile ID/version. When a task omits worker, the Operator selects an eligible active profile; never invent or upgrade a profile.',
      'A plan is intent, a tool receipt records execution, and independent verification is a separate state.',
      'Never describe unavailable, unconfigured, blocked, unknown or not_run capabilities as working.',
      'Never infer access to the host computer, private accounts, secrets, arbitrary network destinations or files outside connected adapters.',
      'When the current evidence does not establish a fact, say that it is unknown and identify the observation needed.'
    ]
  };
  const digest = createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
  return Object.freeze({ ...snapshot, digest });
}

export function formatSystemSelfModel(model) {
  if (!model || model.schema !== SCHEMA || !/^[a-f0-9]{64}$/.test(model.digest ?? '')) {
    throw new Error('SYSTEM_SELF_MODEL_INVALID');
  }
  const { digest, ...snapshot } = model;
  return 'NYANINJA OPERATIONAL SELF-MODEL (runtime-derived; not permission): ' +
    JSON.stringify({ ...snapshot, digest }) +
    '\nUse this as the current map of your actual runtime. Do not invent tools, permissions, project access, computer access or completed work. If the owner asks what you can do, distinguish available tools from actions that still require trusted authorization. The server-side policy and executor always outrank this description.';
}
