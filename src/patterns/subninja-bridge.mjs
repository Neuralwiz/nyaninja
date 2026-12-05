const clone = value => structuredClone(value);
const clean = value => {
  const text = JSON.stringify(value ?? null);
  if (text.length > 8000) throw new Error('SUBNINJA_CONTEXT_TOO_LARGE');
  return JSON.parse(text);
};

export function createSubNinjaBridge({ patternEngine, specialists = [], maxSpecialists = 4 } = {}) {
  if (!patternEngine || typeof patternEngine.getPattern !== 'function' ||
      typeof patternEngine.recordChallenge !== 'function') throw new Error('SUBNINJA_PATTERN_ENGINE_REQUIRED');
  if (!Array.isArray(specialists) || !Number.isInteger(maxSpecialists) || maxSpecialists < 1 || maxSpecialists > 8) {
    throw new Error('SUBNINJA_SPECIALISTS_INVALID');
  }
  const ids = new Set();
  for (const specialist of specialists) {
    if (!specialist || typeof specialist.id !== 'string' || !specialist.id.trim() ||
        typeof specialist.challenge !== 'function' || ids.has(specialist.id)) throw new Error('SUBNINJA_SPECIALIST_INVALID');
    ids.add(specialist.id);
  }

  return Object.freeze({
    async challenge({ runId, patternId, context = {}, signal } = {}) {
      if (typeof runId !== 'string' || !runId.trim()) throw new Error('SUBNINJA_RUN_ID_REQUIRED');
      const pattern = patternEngine.getPattern(patternId);
      if (!pattern) throw new Error('SUBNINJA_PATTERN_NOT_FOUND');
      const boundedContext = clean(context);
      const selected = specialists.slice(0, maxSpecialists);
      const results = await Promise.all(selected.map(async specialist => {
        if (signal?.aborted) throw new Error('SUBNINJA_CHALLENGE_ABORTED');
        try {
          const result = await specialist.challenge({ runId, pattern: clone(pattern), context: boundedContext, signal, mode: 'read_only_challenge' });
          const findings = {
            counterexamples: Array.isArray(result?.counterexamples) ? result.counterexamples.slice(0, 8).map(String) : [],
            weaknesses: Array.isArray(result?.weaknesses) ? result.weaknesses.slice(0, 8).map(String) : [],
            alternatives: Array.isArray(result?.alternatives) ? result.alternatives.slice(0, 8).map(String) : [],
            summary: typeof result?.summary === 'string' ? result.summary.slice(0, 1200) : ''
          };
          const receipt = await patternEngine.recordChallenge({ patternId, specialist: specialist.id, status: 'completed', findings });
          return { specialist: specialist.id, status: 'completed', findings, receiptId: receipt.id };
        } catch (error) {
          const receipt = await patternEngine.recordChallenge({ patternId, specialist: specialist.id,
            status: signal?.aborted ? 'unknown' : 'failed',
            findings: { errorCode: String(error?.code ?? error?.name ?? 'SPECIALIST_FAILED').slice(0, 120) } });
          return { specialist: specialist.id, status: signal?.aborted ? 'unknown' : 'failed', receiptId: receipt.id };
        }
      }));
      return { runId, patternId, mode: 'read_only_challenge',
        status: results.every(x => x.status === 'completed') ? 'completed' : 'partial', results };
    }
  });
}
