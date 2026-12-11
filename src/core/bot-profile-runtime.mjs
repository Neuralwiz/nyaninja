import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { createMissionTaskDispatcher } from './mission-task-dispatcher.mjs';

const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const ID = /^[a-z][a-z0-9._-]{1,63}$/;
const TOOL = /^[a-z][a-z0-9_]{1,63}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};
const list = (value, code, max = 24) => {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) fail(code);
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string' || !/^[a-z][a-z0-9._:-]{1,95}$/.test(item) || seen.has(item)) fail(code);
    seen.add(item);
  }
  return [...seen].sort();
};
const keyOf = item => item.id + '@' + item.version;

/**
 * Resolve a saved Bot Profile against trusted, live runtime bindings.
 * The profile may narrow authority; it can never create a capability or tool binding.
 */
export function resolveBotProfile({ profile, capabilityProfiles, toolBindings, verifierBindings, registry } = {}) {
  if (!isRecord(profile) || profile.schema !== 'nyaninja/bot-profile/v1' ||
      !ID.test(profile.id || '') || typeof profile.version !== 'string' ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(profile.version) ||
      !Array.isArray(profile.taskTypes) || profile.taskTypes.length < 1 || profile.taskTypes.length > 24 ||
      typeof registry?.get !== 'function') fail('BOT_PROFILE_INVALID');

  const taskTypes = list(profile.taskTypes, 'BOT_PROFILE_TASK_TYPES_INVALID');
  const limits = profile.limits;
  if (!isRecord(limits) ||
      !Number.isSafeInteger(limits.maxRunMs) || limits.maxRunMs < 1000 || limits.maxRunMs > 3600000 ||
      !Number.isSafeInteger(limits.maxTaskTimeoutMs) || limits.maxTaskTimeoutMs < 100 || limits.maxTaskTimeoutMs > 900000 ||
      !Number.isSafeInteger(limits.maxParallelism) || limits.maxParallelism < 1 || limits.maxParallelism > 4) {
    fail('BOT_PROFILE_LIMITS_INVALID');
  }
  if (!Array.isArray(profile.capabilities) || profile.capabilities.length < 1 || profile.capabilities.length > 24) {
    fail('BOT_PROFILE_CAPABILITIES_INVALID');
  }
  if (!Array.isArray(capabilityProfiles) || !Array.isArray(toolBindings) || !Array.isArray(verifierBindings)) {
    fail('BOT_TRUSTED_BINDINGS_REQUIRED');
  }

  const trustedProfiles = new Map(capabilityProfiles.map(item => [keyOf(item), item]));
  const resolvedCapabilities = [];
  const resolvedTools = [];
  const resolvedVerifiers = [];
  const seen = new Set();

  for (const selected of profile.capabilities) {
    if (!isRecord(selected) || !ID.test(selected.id || '') ||
        typeof selected.version !== 'string' || !selected.version.trim() || selected.version.length > 64 ||
        !['read', 'write', 'external'].includes(selected.maxRisk) ||
        !isRecord(selected.tool) || !TOOL.test(selected.tool.name || '') ||
        typeof selected.tool.version !== 'string' || !selected.tool.version.trim() ||
        !isRecord(selected.verifier) || !TOOL.test(selected.verifier.name || '') ||
        typeof selected.verifier.version !== 'string' || !selected.verifier.version.trim()) {
      fail('BOT_PROFILE_CAPABILITY_INVALID');
    }
    const capabilityKey = keyOf(selected);
    if (seen.has(capabilityKey)) fail('BOT_PROFILE_CAPABILITY_DUPLICATE');
    seen.add(capabilityKey);

    const trusted = trustedProfiles.get(capabilityKey);
    if (!trusted || !Array.isArray(trusted.permissions) || !Object.hasOwn(RISK, trusted.maxRisk)) {
      fail('BOT_CAPABILITY_VERSION_NOT_TRUSTED');
    }
    const permissions = list(selected.permissions, 'BOT_PROFILE_PERMISSIONS_INVALID', 32);
    const trustedPermissions = new Set(trusted.permissions);
    if (permissions.some(permission => !trustedPermissions.has(permission)) ||
        RISK[selected.maxRisk] > RISK[trusted.maxRisk]) fail('BOT_PROFILE_PERMISSION_ESCALATION');

    const binding = toolBindings.find(item => item.capabilityId === selected.id && item.capabilityVersion === selected.version);
    if (!binding || binding.toolName !== selected.tool.name || binding.toolVersion !== selected.tool.version) {
      fail('BOT_PROFILE_TOOL_BINDING_MISMATCH');
    }
    const tool = registry.get(binding.toolName);
    if (!tool || tool.availability !== true) fail('BOT_PROFILE_TOOL_UNAVAILABLE');
    if (tool.version !== binding.toolVersion) fail('BOT_PROFILE_TOOL_VERSION_MISMATCH');
    if (RISK[tool.risk] === undefined || RISK[tool.risk] > RISK[selected.maxRisk] ||
        RISK[tool.risk] > RISK[trusted.maxRisk]) fail('BOT_PROFILE_TOOL_RISK_EXCEEDS_PROFILE');
    if (!Array.isArray(binding.permissions) || permissions.some(permission => !binding.permissions.includes(permission))) {
      fail('BOT_PROFILE_TOOL_PERMISSION_MISMATCH');
    }
    if (!Array.isArray(binding.toolCapabilities) || tool.capabilities.length !== binding.toolCapabilities.length ||
        tool.capabilities.some(capability => !binding.toolCapabilities.includes(capability))) {
      fail('BOT_PROFILE_TOOL_CAPABILITY_MISMATCH');
    }

    const verifierBinding = verifierBindings.find(item =>
      item.capabilityId === selected.id && item.capabilityVersion === selected.version &&
      item.toolName === selected.verifier.name && item.toolVersion === selected.verifier.version);
    if (!verifierBinding) fail('BOT_PROFILE_VERIFIER_BINDING_MISMATCH');
    const verifier = registry.get(verifierBinding.toolName);
    if (!verifier || verifier.availability !== true) fail('BOT_PROFILE_VERIFIER_UNAVAILABLE');
    if (verifier.version !== verifierBinding.toolVersion) fail('BOT_PROFILE_VERIFIER_VERSION_MISMATCH');
    if (verifier.risk !== 'read' || verifier.approvalPolicy === 'always' ||
        verifier.name === tool.name) fail('BOT_PROFILE_VERIFIER_NOT_INDEPENDENT');
    if (!Array.isArray(verifierBinding.toolCapabilities) ||
        verifier.capabilities.length !== verifierBinding.toolCapabilities.length ||
        verifier.capabilities.some(capability => !verifierBinding.toolCapabilities.includes(capability))) {
      fail('BOT_PROFILE_VERIFIER_CAPABILITY_MISMATCH');
    }

    resolvedCapabilities.push({
      id: selected.id, version: selected.version, permissions,
      maxRisk: selected.maxRisk,
      approvalRequired: trusted.approvalRequired === true
    });
    resolvedTools.push(structuredClone(binding));
    resolvedVerifiers.push(structuredClone(verifierBinding));
  }

  const normalized = {
    schema: profile.schema, id: profile.id, version: profile.version,
    taskTypes, limits: structuredClone(limits),
    capabilities: profile.capabilities.map(item => ({
      id: item.id, version: item.version, permissions: list(item.permissions, 'BOT_PROFILE_PERMISSIONS_INVALID', 32),
      maxRisk: item.maxRisk, tool: structuredClone(item.tool), verifier: structuredClone(item.verifier)
    }))
  };
  const profileDigest = digest(normalized);
  return deepFreeze({
    ...normalized,
    profileDigest,
    capabilityProfiles: resolvedCapabilities,
    toolBindings: resolvedTools,
    verifierBindings: resolvedVerifiers
  });
}

/** Add an immutable, digest-bound bot identity to one ordinary Mission task. */
export function bindBotMissionTask({ bot, task, taskType } = {}) {
  if (!isRecord(bot) || typeof bot.profileDigest !== 'string' || !/^[a-f0-9]{64}$/.test(bot.profileDigest) ||
      !isRecord(task) || !bot.taskTypes.includes(taskType)) fail('BOT_TASK_BINDING_INVALID');
  const capability = bot.capabilities.find(item => item.id === task.capability?.id && item.version === task.capability?.version);
  if (!capability) fail('BOT_TASK_CAPABILITY_NOT_ALLOWED');
  if (!Object.hasOwn(RISK, task.risk) || RISK[task.risk] > RISK[capability.maxRisk]) fail('BOT_TASK_RISK_EXCEEDS_PROFILE');
  if (!Array.isArray(task.permissions) || task.permissions.some(permission => !capability.permissions.includes(permission))) {
    fail('BOT_TASK_PERMISSION_EXCEEDS_PROFILE');
  }
  const context = isRecord(task.context) ? structuredClone(task.context) : {};
  if (context.botBinding) fail('BOT_TASK_BINDING_ALREADY_PRESENT');
  context.botBinding = {
    botId: bot.id, botVersion: bot.version, profileDigest: bot.profileDigest, taskType
  };
  return { ...structuredClone(task), context };
}

function assertTaskBound(task, bots) {
  const binding = task?.context?.botBinding;
  if (!isRecord(binding)) fail('BOT_TASK_PROFILE_BINDING_MISSING');
  const bot = bots.get(binding.botId);
  if (!bot || bot.version !== binding.botVersion || bot.profileDigest !== binding.profileDigest ||
      !bot.taskTypes.includes(binding.taskType)) fail('BOT_TASK_PROFILE_BINDING_STALE');
  const capability = bot.capabilities.find(item =>
    item.id === task.capability?.id && item.version === task.capability?.version);
  if (!capability || !Object.hasOwn(RISK, task.risk) || RISK[task.risk] > RISK[capability.maxRisk] ||
      !Array.isArray(task.permissions) || task.permissions.some(permission => !capability.permissions.includes(permission))) {
    fail('BOT_TASK_AUTHORITY_EXCEEDS_PROFILE');
  }
  return bot;
}

/**
 * Route a mixed-bot Mission DAG through the existing Mission dispatcher.
 * Each task is rechecked at authorization, execution and verification boundaries.
 */
export function createBotMissionDispatcher({
  bots, registry, authorizeTask, verifyTask, consumeApproval = null, now,
  ownerId = 'commander', executeWorkspaceTask = null, createTaskWorkspace = null,
  integrateTaskWorkspaceResult = null
} = {}) {
  if (!Array.isArray(bots) || bots.length < 1 || bots.length > 16) fail('BOT_PROFILES_REQUIRED');
  const byId = new Map();
  const toolBindings = new Map();
  const verifierBindings = new Map();
  for (const bot of bots) {
    if (!isRecord(bot) || typeof bot.profileDigest !== 'string' || byId.has(bot.id)) fail('BOT_PROFILE_SET_INVALID');
    byId.set(bot.id, bot);
    for (const binding of bot.toolBindings) {
      const key = binding.capabilityId + '@' + binding.capabilityVersion;
      const previous = toolBindings.get(key);
      if (previous && canonicalJson(previous) !== canonicalJson(binding)) fail('BOT_CAPABILITY_BINDING_CONFLICT');
      toolBindings.set(key, binding);
    }
    for (const binding of bot.verifierBindings) {
      const key = binding.capabilityId + '@' + binding.capabilityVersion;
      const previous = verifierBindings.get(key);
      if (previous && canonicalJson(previous) !== canonicalJson(binding)) fail('BOT_VERIFIER_BINDING_CONFLICT');
      verifierBindings.set(key, binding);
    }
  }

  const assertBound = task => assertTaskBound(task, byId);
  const authorize = async input => {
    try { assertBound(input.task); }
    catch (error) { return { allowed: false, reason: error.message }; }
    return authorizeTask(input);
  };
  const verify = async input => {
    try { assertBound(input.task); }
    catch (error) { return { status: 'not_run', reason: error.message, resultDigest: input.resultDigest }; }
    return verifyTask(input);
  };
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: [...toolBindings.values()],
    authorizeTask: authorize,
    verifyTask: verify,
    consumeApproval, now, ownerId,
    executeWorkspaceTask, createTaskWorkspace, integrateTaskWorkspaceResult
  });

  return Object.freeze({
    run(input = {}) {
      const tasks = input.compiledPlan?.tasks;
      if (!Array.isArray(tasks) || tasks.some(task => {
        try { assertBound(task); return false; } catch { return true; }
      })) fail('BOT_MISSION_CONTAINS_UNBOUND_TASK');
      const runMs = Math.min(...tasks.map(task => byId.get(task.context.botBinding.botId).limits.maxRunMs));
      const taskTimeoutMs = Math.min(...tasks.map(task => byId.get(task.context.botBinding.botId).limits.maxTaskTimeoutMs));
      if (input.compiledPlan.maxParallelism > Math.min(...tasks.map(task =>
        byId.get(task.context.botBinding.botId).limits.maxParallelism))) fail('BOT_MISSION_PARALLELISM_EXCEEDS_PROFILE');
      return dispatcher.run({
        ...input,
        maxRunMs: Math.min(input.maxRunMs ?? runMs, runMs),
        taskTimeoutMs: Math.min(input.taskTimeoutMs ?? taskTimeoutMs, taskTimeoutMs)
      });
    }
  });
}
