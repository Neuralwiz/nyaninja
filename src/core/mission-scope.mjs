/**
 * Resolve the Mission owning a journal event.
 * Evidence identity is more specific than the enclosing run/task Mission scope.
 */
export function resolveJournalEntryMissionId(entry) {
  if (typeof entry?.input?.evidence?.missionId === 'string' && entry.input.evidence.missionId) {
    return entry.input.evidence.missionId;
  }
  if (typeof entry?.input?.missionId === 'string' && entry.input.missionId) return entry.input.missionId;
  if (typeof entry?.missionId === 'string' && entry.missionId) return entry.missionId;
  return null;
}
