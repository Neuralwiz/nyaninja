import { buildSnapshotProgram, buildFindProgram } from './page-agent.mjs';

// Internal typed boundary. Authorization and Mission fence resolution belong to
// the caller; never accept executable browser programs from delegated clients.
export function buildDelegatedObservation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('BROWSER_OBSERVATION_INVALID');
  const invalid = () => { throw new Error('BROWSER_OBSERVATION_INVALID'); };
  const bounded = (value, fallback, max) => {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 1 || value > max) return invalid();
    return value;
  };
  if (input.kind === 'snapshot') {
    if (Object.keys(input).some(key => !['kind', 'maxNodes', 'maxText'].includes(key))) return invalid();
    return buildSnapshotProgram({ maxNodes: bounded(input.maxNodes, 100, 150), maxText: bounded(input.maxText, 2000, 4000), marks: false });
  }
  if (input.kind === 'find') {
    if (Object.keys(input).some(key => !['kind', 'text', 'limit'].includes(key))) return invalid();
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 200) return invalid();
    return buildFindProgram({ text: input.text, limit: bounded(input.limit, 10, 20) });
  }
  return invalid();
}
