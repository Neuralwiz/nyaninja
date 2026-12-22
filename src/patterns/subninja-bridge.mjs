const clone = value => structuredClone(value);
const clean = value => {
  const text = JSON.stringify(value ?? null);
  if (text.length > 8000) throw new Error('SUBNINJA_CONTEXT_TOO_LARGE');
  return JSON.parse(text);
};

function selectSpecialists(specialists, specialistIds, maxSpecialists) {
  if (specialistIds === undefined) return specialists.slice(0, maxSpecialists);
  if (!Array.isArray(specialistIds) || specialistIds.length < 1 ||
      specialistIds.length > maxSpecialists ||
      specialistIds.some(id => typeof id !== 'string' || !id.trim()) ||
      new Set(specialistIds).size !== specialistIds.length) {
    throw new Error('SUBNINJA_SPECIALIST_SELECTION_INVALID');
  }
  const byId = new Map(specialists.map(specialist => [specialist.id, specialist]));
  const selected = specialistIds.map(id => byId.get(id));
  if (selected.some(specialist => !specialist)) throw new Error('SUBNINJA_SPECIALIST_NOT_REGISTERED');
  return selected;
}

async function challengeWithDeadline(specialist, input, parentSignal, timeoutMs) {
  if (parentSignal?.aborted) throw new Error('SUBNINJA_CHALLENGE_ABORTED');
  const controller = new AbortController();
  let timer;
  let abortListener;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const abort = code => {
    controller.abort();
    rejectAbort(new Error(code));
  };
  if (parentSignal) {
    abortListener = () => abort('SUBNINJA_CHALLENGE_ABORTED');
    parentSignal.addEventListener('abort', abortListener, { once: true });
    if (parentSignal.aborted) abortListener();
  }
  timer = setTimeout(() => abort('SUBNINJA_CHALLENGE_TIMEOUT'), timeoutMs);
  try {
    return await Promise.race([
      Promise.resolve().then(() => specialist.challenge({
        ...input, signal: controller.signal, mode: 'read_only_challenge'
      })),
      aborted
    ]);
  } finally {
    clearTimeout(timer);
    if (abortListener) parentSignal.removeEventListener('abort', abortListener);
  }
}

export function createSubNinjaBridge({
  patternEngine, specialists = [], maxSpecialists = 4, timeoutMs = 15_000
} = {}) {
  if (!patternEngine || typeof patternEngine.getPattern !== 'function' ||
      typeof patternEngine.recordChallenge !== 'function') throw new Error('SUBNINJA_PATTERN_ENGINE_REQUIRED');
  if (!Array.isArray(specialists) || specialists.length > 32 ||
      !Number.isInteger(maxSpecialists) || maxSpecialists < 1 || maxSpecialists > 8 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error('SUBNINJA_SPECIALISTS_INVALID');
  }
  const ids = new Set();
  for (const specialist of specialists) {
    if (!specialist || typeof specialist.id !== 'string' || !specialist.id.trim() ||
        specialist.id.length > 64 || typeof specialist.challenge !== 'function' || ids.has(specialist.id)) {
      throw new Error('SUBNINJA_SPECIALIST_INVALID');
    }
    ids.add(specialist.id);
  }

  return Object.freeze({
    async challenge({ runId, patternId, context = {}, signal, specialistIds } = {}) {
      if (typeof runId !== 'string' || !runId.trim()) throw new Error('SUBNINJA_RUN_ID_REQUIRED');
      const pattern = patternEngine.getPattern(patternId);
      if (!pattern) throw new Error('SUBNINJA_PATTERN_NOT_FOUND');
      const boundedContext = clean(context);
      const selected = selectSpecialists(specialists, specialistIds, maxSpecialists);
      const results = await Promise.all(selected.map(async specialist => {
        try {
          const result = await challengeWithDeadline(specialist, {
            runId, pattern: clone(pattern), context: clone(boundedContext)
          }, signal, timeoutMs);
          const findings = {
            counterexamples: Array.isArray(result?.counterexamples) ? result.counterexamples.slice(0, 8).map(String) : [],
            weaknesses: Array.isArray(result?.weaknesses) ? result.weaknesses.slice(0, 8).map(String) : [],
            alternatives: Array.isArray(result?.alternatives) ? result.alternatives.slice(0, 8).map(String) : [],
            summary: typeof result?.summary === 'string' ? result.summary.slice(0, 1200) : ''
          };
          const receipt = await patternEngine.recordChallenge({ patternId, specialist: specialist.id, status: 'completed', findings });
          return { specialist: specialist.id, status: 'completed', findings, receiptId: receipt.id };
        } catch (error) {
          const code = String(error?.message ?? error?.code ?? 'SPECIALIST_FAILED');
          const unknown = code === 'SUBNINJA_CHALLENGE_ABORTED' || code === 'SUBNINJA_CHALLENGE_TIMEOUT';
          const receipt = await patternEngine.recordChallenge({
            patternId, specialist: specialist.id, status: unknown ? 'unknown' : 'failed',
            findings: { errorCode: code.slice(0, 120) }
          });
          return {
            specialist: specialist.id, status: unknown ? 'unknown' : 'failed',
            ...(code === 'SUBNINJA_CHALLENGE_TIMEOUT' ? { timedOut: true } : {}),
            receiptId: receipt.id
          };
        }
      }));
      return {
        runId, patternId, mode: 'read_only_challenge',
        selectedSpecialists: selected.map(specialist => specialist.id),
        status: results.every(x => x.status === 'completed') ? 'completed' : 'partial',
        results
      };
    }
  });
}
