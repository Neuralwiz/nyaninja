import { createHash } from 'node:crypto';
import { runAgent, runPolicy } from './agent-loop.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const MILESTONE_ID = /^[a-z][a-z0-9._-]{1,95}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw new Error(code); };

/**
 * Fast Cursor-like authoring loop with mandatory candidate-bound milestone gates.
 *
 * The supplied registry owns the actual workspace capabilities (read/write/run/play).
 * This wrapper adds one trusted verification capability and prevents a model final
 * answer from escaping until every required, plan-derived milestone has passed for
 * the exact current candidate digest.
 *
 * A source change invalidates every earlier milestone pass automatically.
 */
export function gameAuthoringPolicy(overrides = {}) {
  return runPolicy({
    maxSteps: 48,
    maxToolCalls: 128,
    maxCallsPerStep: 8,
    maxRunMs: 15 * 60_000,
    modelTimeoutMs: 120_000,
    toolTimeoutMs: 45_000,
    maxToolInputChars: 32_000,
    ...overrides
  });
}

function validateMilestones(milestones) {
  if (!Array.isArray(milestones) || milestones.length < 1 || milestones.length > 32) {
    fail('GAME_AUTHORING_MILESTONES_INVALID');
  }
  const ids = new Set();
  return Object.freeze(milestones.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        typeof item.id !== 'string' || !MILESTONE_ID.test(item.id) || ids.has(item.id)) {
      fail('GAME_AUTHORING_MILESTONE_INVALID');
    }
    ids.add(item.id);
    // Keep only Director-owned fields. The model cannot redefine a gate or evaluator.
    return Object.freeze({
      id: item.id,
      ...(typeof item.label === 'string' ? { label: item.label.slice(0, 160) } : {}),
      ...(typeof item.kind === 'string' ? { kind: item.kind.slice(0, 80) } : {})
    });
  }));
}

function validateVerification(result, expectedDigest) {
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      !['passed', 'failed', 'not_run'].includes(result.status)) {
    fail('GAME_AUTHORING_VERIFIER_RESULT_INVALID');
  }
  if (result.candidateDigest !== expectedDigest) fail('GAME_AUTHORING_VERIFIER_CANDIDATE_MISMATCH');
  if (result.status === 'passed' && !DIGEST.test(result.evidenceDigest ?? '')) {
    fail('GAME_AUTHORING_VERIFIER_EVIDENCE_INVALID');
  }
  return Object.freeze({
    status: result.status,
    candidateDigest: expectedDigest,
    evidenceDigest: result.evidenceDigest ?? null,
    reason: typeof result.reason === 'string' ? result.reason.slice(0, 240) : null,
    findings: Array.isArray(result.findings) ? result.findings.slice(0, 24).map(value =>
      String(value).slice(0, 500)) : []
  });
}

export async function runGameAuthoringLoop({
  runId,
  goal,
  model,
  registry,
  authorizeTool,
  answerPolicy,
  milestones,
  getCandidateDigest,
  verifyMilestone,
  journal,
  idempotency,
  patternEngine,
  policy = gameAuthoringPolicy(),
  now
} = {}) {
  if (typeof getCandidateDigest !== 'function' || typeof verifyMilestone !== 'function') {
    fail('GAME_AUTHORING_VERIFIER_ADAPTERS_REQUIRED');
  }
  if (typeof model?.complete !== 'function' || typeof authorizeTool !== 'function') {
    fail('GAME_AUTHORING_MODEL_OR_POLICY_ADAPTER_REQUIRED');
  }
  if (!registry || typeof registry.get !== 'function' || typeof registry.listForModel !== 'function') {
    fail('GAME_AUTHORING_TOOL_REGISTRY_REQUIRED');
  }
  if (registry.get('verify_milestone')) fail('GAME_AUTHORING_TOOL_NAME_RESERVED');

  const required = validateMilestones(milestones);
  let attempt = 0;
  let finalCandidateDigest = null;
  const passed = new Set();
  const results = new Map();

  const currentDigest = async () => {
    const value = await getCandidateDigest();
    if (typeof value !== 'string' || !DIGEST.test(value)) fail('GAME_AUTHORING_CANDIDATE_DIGEST_INVALID');
    return value;
  };

  const verificationTool = Object.freeze({
    name: 'verify_milestone',
    description: 'Run the independent, trusted verifier for one Director-defined milestone against the exact current candidate. Choose a milestoneId; the runtime supplies the attempt nonce and owns the verifier/evidence rules.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['milestoneId', 'attempt'],
      properties: {
        milestoneId: { type: 'string', enum: required.map(item => item.id) },
        attempt: { type: 'integer', minimum: 1 }
      }
    },
    execute: async ({ milestoneId, attempt: verificationAttempt }, context = {}) => {
      const milestone = required.find(item => item.id === milestoneId);
      if (!Number.isSafeInteger(verificationAttempt) || verificationAttempt < 1) fail('GAME_AUTHORING_VERIFICATION_ATTEMPT_INVALID');
      if (!milestone) fail('GAME_AUTHORING_MILESTONE_NOT_IN_PLAN');
      const before = await currentDigest();
      let raw;
      try {
        raw = await verifyMilestone({
          runId, milestone, candidateDigest: before,
          attempt: verificationAttempt, signal: context.signal
        });
      } catch (error) {
        raw = {
          status: 'failed',
          candidateDigest: before,
          reason: String(error?.message ?? error).slice(0, 240)
        };
      }
      const after = await currentDigest();
      if (after !== before) {
        const changed = Object.freeze({
          status: 'failed', candidateDigest: before, evidenceDigest: null,
          reason: 'CANDIDATE_CHANGED_DURING_VERIFICATION',
          findings: ['The workspace changed while this milestone was being verified; no pass was recorded.']
        });
        results.set(milestone.id + ':' + before, changed);
        return changed;
      }
      const normalized = validateVerification(raw, before);
      results.set(milestone.id + ':' + before, normalized);
      if (normalized.status === 'passed') passed.add(milestone.id + ':' + before);
      return normalized;
    }
  });

  const extendedRegistry = Object.freeze({
    get(name) {
      return name === verificationTool.name ? verificationTool : registry.get(name);
    },
    listForModel() {
      return [...registry.listForModel(), {
        name: verificationTool.name,
        description: verificationTool.description,
        inputSchema: verificationTool.inputSchema
      }];
    }
  });

  const gatedModel = Object.freeze({
    async complete(input) {
      const response = await model.complete({ ...input, tools: extendedRegistry.listForModel() });
      if (response?.kind === 'tool_calls' && Array.isArray(response.calls)) {
        return {
          ...response,
          calls: response.calls.map(call => call?.name === 'verify_milestone'
            ? { ...call, arguments: { milestoneId: call?.arguments?.milestoneId, attempt: ++attempt } }
            : call)
        };
      }
      if (response?.kind === 'final' && typeof response.text === 'string') {
        const digest = await currentDigest();
        const pending = required.find(item => !passed.has(item.id + ':' + digest));
        if (pending) {
          // A model final is a request to close the slice, not authority to skip gates.
          // Inject the next required check into the ordinary tool loop.
          return {
            kind: 'tool_calls',
            calls: [{ name: 'verify_milestone', arguments: { milestoneId: pending.id, attempt: ++attempt } }]
          };
        }
        finalCandidateDigest = digest;
      }
      return response;
    }
  });

  const wrappedAuthorization = async input => {
    if (input?.tool?.name === 'verify_milestone') return { allowed: true, reason: 'CORE_OWNED_READ_ONLY_VERIFIER' };
    return authorizeTool(input);
  };

  const result = await runAgent({
    runId, goal, model: gatedModel, registry: extendedRegistry,
    authorizeTool: wrappedAuthorization, answerPolicy,
    journal, idempotency, patternEngine, policy, now
  });

  const digest = await currentDigest();
  const milestoneResults = required.map(milestone => ({
    milestoneId: milestone.id,
    result: results.get(milestone.id + ':' + digest) ?? {
      status: 'not_run', candidateDigest: digest, reason: 'MILESTONE_NOT_VERIFIED'
    }
  }));
  const allPassed = finalCandidateDigest === digest &&
    milestoneResults.every(item => item.result.status === 'passed') &&
    passed.size >= required.length;
  return Object.freeze({
    ...result,
    gameVerification: Object.freeze({
      status: allPassed ? 'passed' : 'incomplete',
      candidateDigest: digest,
      requiredMilestones: required.map(item => item.id),
      milestones: milestoneResults
    })
  });
}
