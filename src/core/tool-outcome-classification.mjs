// Transport success never overrides an explicit semantic failure or incomplete result.
export function classifyToolOutcome(entry) {
  const outer = entry?.status;
  const inner = entry?.output?.status;
  if (['failed','blocked','error'].includes(outer) || ['failed','blocked','error'].includes(inner)) return 'failure';
  if (['unknown','not_run','timed_out','cancelled'].includes(outer) ||
      ['unknown','not_run','timed_out','cancelled'].includes(inner)) return 'unknown';
  if (['ok','passed','completed','succeeded'].includes(outer)) {
    if (entry?.output?.continueMission === true && !['ok','passed','completed','succeeded'].includes(inner)) return 'unknown';
    return 'success';
  }
  return 'other';
}
