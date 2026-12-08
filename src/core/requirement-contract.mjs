import { createHash } from 'node:crypto';

const ID = /^[a-z][a-z0-9._-]{1,63}$/;

/** Build a project-agnostic, owner-grounded contract; registration is not proof of implementation. */
export function validateRequirementContract(input = {}, ownerGoal = '') {
  if (typeof ownerGoal !== 'string' || !ownerGoal.trim()) throw new Error('REQUIREMENT_OWNER_GOAL_REQUIRED');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.objectives) || input.objectives.length < 1 || input.objectives.length > 24) {
    throw new Error('REQUIREMENT_OBJECTIVES_INVALID');
  }
  const intent = ownerGoal.slice(0, 12000);
  const ids = new Set(), sources = new Set();
  const objectives = input.objectives.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !ID.test(row.id ?? '') ||
        typeof row.sourceText !== 'string' || row.sourceText.length < 4 || row.sourceText.length > 500 ||
        !intent.includes(row.sourceText) || typeof row.outcome !== 'string' ||
        !row.outcome.trim() || row.outcome.length > 600 ||
        typeof row.importance !== 'number' || !Number.isFinite(row.importance) ||
        row.importance < 0 || row.importance > 1) throw new Error('REQUIREMENT_OBJECTIVE_INVALID');
    if (ids.has(row.id)) throw new Error('REQUIREMENT_OBJECTIVE_DUPLICATE');
    if (sources.has(row.sourceText)) throw new Error('REQUIREMENT_SOURCE_DUPLICATE');
    ids.add(row.id); sources.add(row.sourceText);
    return { id: row.id, sourceText: row.sourceText, outcome: row.outcome.trim(), importance: row.importance };
  });
  const contract = {
    schema: 'nyaninja/requirement-contract/v1', intent, objectives,
    sourceDigest: createHash('sha256').update(intent).digest('hex')
  };
  contract.digest = createHash('sha256').update(JSON.stringify(contract)).digest('hex');
  return contract;
}
