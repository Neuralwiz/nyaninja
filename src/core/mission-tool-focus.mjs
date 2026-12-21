const terms = value => new Set(String(value ?? '').toLowerCase().slice(0, 3000).match(/[\p{L}\d]{3,}/gu) ?? []);

// Presentation order only. The caller already applied capability and suppression gates.
// Never use free-form tool output to create a recommendation or change permissions.
export function focusMissionTools(tools, { goal, mission, receipts = [] }) {
  if (tools.length < 2) return tools;
  const active = mission?.plan?.find(step => step.status === 'in_progress');
  const focus = terms([active?.title, mission?.nextStep].join(' '));
  const intent = terms(goal);
  const recent = receipts.slice(-24);
  const last = recent.findLast(row => row.kind === 'tool' || row.name === 'adaptive.strategy_decision');
  const alternative = last?.kind === 'strategy' && last.status === 'ok' ? last.output?.selected?.toolName : null;
  const failures = new Map();
  for (const row of recent) {
    if (row.kind !== 'tool') continue;
    if (row.status === 'ok') failures.delete(row.name);
    else if (['unknown', 'failed', 'blocked'].includes(row.status))
      failures.set(row.name, (failures.get(row.name) ?? 0) + 1);
  }
  const counts = new Map();
  const candidates = tools.map(tool => {
    const names = terms(tool.name);
    const matches = [...terms([tool.name, ...(tool.capabilities ?? []), tool.description].join(' '))]
      .filter(word => focus.has(word) || intent.has(word));
    for (const word of matches) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { tool, names, matches };
  });
  for (const item of candidates) {
    const { tool, names, matches } = item;
    const relevance = matches.reduce((sum, word) => sum +
      (focus.has(word) ? 3 : 1) * (names.has(word) ? 2 : 1) * Math.log(tools.length / counts.get(word)), 0);
    item.score = relevance / (1 + relevance) - Math.min(1, (failures.get(tool.name) ?? 0) * 0.6)
      + (tool.name === alternative ? 2 : 0);
  }
  return candidates.sort((a, b) => b.score - a.score).map(item => item.tool);
}
