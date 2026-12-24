/**
 * Bounded Worker status questions are answered from CF_VERSION_METADATA.
 * Model intelligence is not required, so no cost reservation is opened.
 */

const HEALTH_ASK = /\b(?:vilken|what|which|läs|read|rapporterar|säger|report|live|tag)\b/i;
const HEALTH_TARGET = /\/health\b|\bversion\.tag\b/i;
const HEALTH_VERSION = /\b(?:version\.tag|deployed version(?: tag)?|health tag|version tag|live version)\b/i;
const MUTATION = /\b(?:fix|repair|implement|build|debug|patch|deploy)\b|\b(?:skriv om|ändra fil)/i

export function isDeterministicHealthObservation(message) {
  const text = String(message ?? '').trim();
  if (!text || text.length > 500) return false;
  if (!HEALTH_TARGET.test(text) || !HEALTH_ASK.test(text) || !HEALTH_VERSION.test(text)) return false;
  if (MUTATION.test(text) && !/\b(?:ändra inga filer|do not modify files|don't modify files)\b/i.test(text)) {
    return false;
  }
  if (/\b(?:github_inspect|github_diagnose|Neuralwiz\/|repositor(?:y|ies)|källkod|source code)\b/i.test(text)) {
    return false;
  }
  return true;
}

export function observeWorkerHealth(env) {
  const version = env?.CF_VERSION_METADATA;
  if (!version || typeof version.id !== 'string' || !version.id) {
    return {
      ok: false,
      service: 'nyaninja-repair-control',
      version: null,
      reason: 'CF_VERSION_METADATA_UNAVAILABLE'
    };
  }
  return {
    ok: true,
    service: 'nyaninja-repair-control',
    version: {
      id: version.id,
      tag: typeof version.tag === 'string' ? version.tag : '',
      timestamp: typeof version.timestamp === 'string' ? version.timestamp : ''
    }
  };
}

export async function answerDeterministicHealthObservation({ journal, env } = {}) {
  const observation = observeWorkerHealth(env);
  const tag = observation.version?.tag && /^[a-f0-9]{40}$/i.test(observation.version.tag)
    ? observation.version.tag : null;
  const answer = tag
    ? 'Den live version.tag är ' + tag + '.\n\nKälla: Worker CF_VERSION_METADATA för GET /health. Inget modellanrop gjordes.'
    : 'GET /health kunde inte läsa en bunden version.tag från Worker-metadata. Inget modellanrop gjordes.';
  let receipt = null;
  if (journal && typeof journal.append === 'function') {
    receipt = await journal.append({
      kind: 'tool',
      name: 'observe_worker_health',
      status: tag ? 'ok' : 'not_run',
      input: { path: '/health' },
      output: {
        schema: 'nyaninja/worker-health-observation/v1',
        ...observation,
        modelCalls: 0,
        costUsd: 0
      }
    });
  }
  return {
    status: tag ? 'completed' : 'completed_with_caveat',
    reason: tag ? null : observation.reason,
    answer,
    receipts: receipt ? [receipt] : [],
    progress: { modelCalls: 0, costUsd: 0, openPlanSteps: 0, successfulTools: tag ? 1 : 0 }
  };
}
