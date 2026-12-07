import { createHash } from 'node:crypto';

const ID = /^[a-z][a-z0-9._-]{1,63}$/;

/**
 * Validate the model's decomposition against the owner's exact request.
 * This is a completeness aid, not proof that the requirements were implemented.
 */
export function validateGameRequirementContract(input = {}, ownerGoal = '') {
  if (typeof ownerGoal !== 'string' || !ownerGoal.trim()) throw new Error('GAME_REQUIREMENT_OWNER_GOAL_REQUIRED');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Array.isArray(input.objectives) || input.objectives.length < 1 || input.objectives.length > 24) {
    throw new Error('GAME_REQUIREMENT_OBJECTIVES_INVALID');
  }
  const normalizedGoal = ownerGoal.slice(0, 12000);
  const seenIds = new Set();
  const seenSources = new Set();
  const objectives = input.objectives.map(row => {
    if (!row || typeof row !== 'object' || !ID.test(row.id ?? '') ||
        typeof row.sourceText !== 'string' || row.sourceText.length < 4 || row.sourceText.length > 500 ||
        !normalizedGoal.includes(row.sourceText) ||
        typeof row.outcome !== 'string' || !row.outcome.trim() || row.outcome.length > 600 ||
        typeof row.importance !== 'number' || !Number.isFinite(row.importance) || row.importance < 0 || row.importance > 1) {
      throw new Error('GAME_REQUIREMENT_OBJECTIVE_INVALID');
    }
    if (seenIds.has(row.id)) throw new Error('GAME_REQUIREMENT_OBJECTIVE_DUPLICATE');
    if (seenSources.has(row.sourceText)) throw new Error('GAME_REQUIREMENT_SOURCE_DUPLICATE');
    seenIds.add(row.id);
    seenSources.add(row.sourceText);
    return { id: row.id, sourceText: row.sourceText, outcome: row.outcome.trim(), importance: row.importance };
  });
  const contract = {
    schema: 'nyaninja/game-requirement-contract/v1',
    intent: normalizedGoal,
    objectives,
    sourceDigest: createHash('sha256').update(normalizedGoal).digest('hex')
  };
  contract.digest = createHash('sha256').update(JSON.stringify(contract)).digest('hex');
  return contract;
}
