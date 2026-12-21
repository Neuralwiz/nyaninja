import { classifyFinanceSource, reviewFinanceSources } from '../core/finance-review.mjs';

async function readComplete(project, path) {
  let offset = 0, content = '', sha256 = null, size = 0;
  while (true) {
    const part = await project.readWorkspaceFile({ path, offset, maxChars: 24_000 });
    if (!part || typeof part.content !== 'string') throw new Error('FINANCE_SOURCE_MISSING');
    if (sha256 && part.sha256 !== sha256) throw new Error('FINANCE_SOURCE_CHANGED');
    sha256 = part.sha256;
    size = part.size ?? size;
    content += part.content;
    if (content.length > 240_000) throw new Error('FINANCE_SOURCE_TOO_LARGE');
    if (part.nextOffset == null) return { path, sha256, content, size };
    offset = part.nextOffset;
  }
}

export async function collectFinanceSources(project, paths = null) {
  const listed = await project.listWorkspaceFiles();
  const selected = (Array.isArray(paths) && paths.length ? paths : listed.map(file => file.path))
    .filter(path => typeof path === 'string' && (path.startsWith('data/finance/') || classifyFinanceSource(path)));
  const sources = [];
  for (const path of selected.slice(0, 24)) {
    const file = listed.find(item => item.path === path);
    if (!file) throw new Error('FINANCE_SOURCE_MISSING');
    const complete = await readComplete(project, path);
    if (complete.sha256 !== file.sha256) throw new Error('FINANCE_SOURCE_STALE');
    sources.push({ ...complete, kind: classifyFinanceSource(path, complete.content) });
  }
  return sources;
}

export async function runProjectFinanceReview(project, { paths = null, workspaceRevision = null } = {}) {
  const sources = await collectFinanceSources(project, paths);
  const revision = workspaceRevision ?? (typeof project.getWorkspaceRevision === 'function' ? await project.getWorkspaceRevision() : null);
  return reviewFinanceSources({ sources, workspaceRevision: revision });
}

export function createFinanceReviewTool(project) {
  return {
    name: 'finance_review',
    version: '1.0.0',
    risk: 'read',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    concurrency: 'parallel',
    description: 'Read-only Swedish bookkeeping review (bokföring, moms, bankavstämning, lön, månadsbokslut). Reads digest-bound SIE and CSV files from the project workspace, finds unbalanced vouchers, duplicates, bank differences and missing support, and returns observations only. Never posts, pays, files tax or sends mail. Use current files under data/finance when present.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        paths: { type: 'array', maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 240 } }
      }
    },
    async execute({ paths } = {}) {
      return runProjectFinanceReview(project, { paths: paths ?? null });
    }
  };
}
