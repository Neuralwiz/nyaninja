import { workspaceEditsChangedPaths } from '../tools/workspace-apply-edits.mjs';
import { latestProjectBuild, projectMutation, summarizeProjectOutcome } from './project-outcome.mjs';
import { isExplorationOnlyEvidence } from '../adapters/game/artifact-exploration.mjs';
import { isTestCommand, engineeringFeedback, independentLaboratoryVerification } from './engineering-proof-integration.mjs';
import { claimsLiveHandoff, claimsLoginSuccess, claimsScreenshot, hasDeliveredScreenshot, hasLiveHandoff, hasPostHandoffObservation } from '../adapters/browser/index.mjs';
import { checkAnswerSources, sourceViolations, withoutUnbacked } from '../core/source-check.mjs';
import { composeSourceKnowledgeState, unsubstantiatedSourceClaim } from '../core/investigation-target.mjs';
import { mentionsPublicUrlOrHost } from './chat-policy.mjs';

const SOURCE_VIOLATION = /^(?:UNBACKED_FACT|QUOTE_NOT_ON_READ_PAGE|LINK_NOT_READ):/;
export function chatAnswerPolicy({ sourceEvidence = null } = {}) {
  const rawSourceEvidence = () => { try { return sourceEvidence?.() ?? null; } catch { return null; } };
  const researchEvidence = () => { const evidence = rawSourceEvidence(); return evidence?.applies ? evidence : null; };
  const mutationVerbs = new Set([
    'edited', 'changed', 'created', 'written', 'saved',
    'ändrat', 'skapat', 'skrivit', 'sparat'
  ]);
  const deleteVerbs = new Set(['deleted', 'raderat']);
  const unsupportedExecution = /\b(?:I|we|I've|we've|jag|vi)\s+(?:(?:have|has|just|successfully)\s+|har\s+)?(?:ran|executed|tested|deployed|committed|repaired|built|fixed|captured|inspected|fångat|inspekterat|kört|testat|driftsatt|reparerat|byggt|fixat)\b|\b(?:and|then|also|och|sedan|därefter)\s+(?:ran|executed|tested|deployed|committed|repaired|built|fixed|captured|inspected|fångat|inspekterat|kört|testat|driftsatt|reparerat|byggt|fixat)\b/i;
  const claimPattern = /\b(?:I|we|I've|we've|jag|vi)\s+(?:(?:have|has|just|successfully)\s+|har\s+)?(edited|changed|created|deleted|written|saved|ran|executed|tested|deployed|committed|repaired|built|fixed|captured|inspected|fångat|inspekterat|ändrat|skapat|raderat|skrivit|sparat|kört|testat|driftsatt|reparerat|byggt|fixat)\b((?:\.(?!\s+[A-ZÅÄÖ])|[^.!?\n]){0,180})/gi;
  const fileReference = /\b(?:files?|fil(?:en|er|erna)?|source|koden?|code)\b/i;
  const workspaceWrites = receipts => (Array.isArray(receipts) ? receipts : []).flatMap(receipt => {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok') return [];
    if (receipt.name === 'workspace_apply_edits') return workspaceEditsChangedPaths(receipt);
    if (['workspace_write_file', 'workspace_append_file', 'workspace_restore_file', 'workspace_delete_file'].includes(receipt.name) &&
        typeof receipt.output?.path === 'string') {
      return [{ path: receipt.output.path, operation: receipt.name === 'workspace_delete_file' ? 'delete' : 'write' }];
    }
    if (receipt.name === 'terminal_exec' && receipt.output?.workspaceSync) {
      const sync = receipt.output.workspaceSync;
      return [
        ...(Array.isArray(sync.saved) ? sync.saved.filter(item => typeof item?.path === 'string').map(item => ({ path: item.path, operation: 'write' })) : []),
        ...(Array.isArray(sync.deleted) ? sync.deleted.filter(path => typeof path === 'string').map(path => ({ path, operation: 'delete' })) : [])
      ];
    }
    return [];
  });
  const terminalRuns = receipts => (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' && receipt.name === 'terminal_exec' &&
    Number.isInteger(receipt.output?.exitCode) && receipt.output.exitCode === 0 &&
    receipt.output.success !== false && receipt.output.workspaceSync?.complete !== false &&
    typeof receipt.input?.command === 'string'
  );
  const projectBuildRuns = receipts => (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' && receipt.name === 'project_build' &&
    receipt.output?.schema === 'nyaninja/project-build-result/v1'
  );
  // A passed gameplay contract on the signed artifact is real play-testing evidence.
  const gameplayPassed = receipts => {
    const rows = Array.isArray(receipts) ? receipts : [];
    if (latestProjectBuild(rows) >= 0) return summarizeProjectOutcome(rows, 'game').gameplayStatus === 'passed';
    const last = rows.findLast(row => row?.kind === 'tool' && row.name === 'gameplay_probe_artifact' &&
      !isExplorationOnlyEvidence(row.output));
    return last?.status === 'ok' && last.output?.verification === 'passed' &&
      (last.output.status == null || last.output.status === 'passed') && /^[a-f0-9]{64}$/.test(last.output.artifactDigest ?? '');
  };
  const observedHttpError = receipt => {
    const output = receipt?.output ?? {};
    const status = Number.isInteger(output.httpStatus) ? output.httpStatus : null;
    return (output.status === 'http_error' || output.reason === 'HTTP_ERROR_OBSERVED') && status >= 400;
  };
  const browserRuns = receipts => (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' && (
      (['browser_snapshot', 'browser_site_audit', 'browser_act', 'browser_act_sequence', 'browser_tabs', 'browser_read', 'slot_playtest'].includes(receipt.name) &&
        (receipt.output?.status === 'ok' || observedHttpError(receipt))) ||
      (receipt.name === 'project_build' &&
        ['inspected', 'failed'].includes(receipt.output?.browserEvidence?.status) &&
        /^[a-f0-9]{64}$/.test(receipt.output?.browserEvidence?.artifactDigest ?? ''))
    )
  );
  const pagesRead = receipts => (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' && receipt.name === 'web_read' &&
    (receipt.output?.status === 'ok' || observedHttpError(receipt)) && receipt.output?.url
  );
  const mentionsAskedUrlWithoutRead = (text, receipts) => {
    const evidence = rawSourceEvidence();
    const asked = Array.isArray(evidence?.userTexts) ? evidence.userTexts.join('\n') : '';
    if (!asked || !mentionsPublicUrlOrHost(asked)) return false;
    if (pagesRead(receipts).length || browserRuns(receipts).length || (evidence?.pages?.length ?? 0) > 0) return false;
    if (/\b(?:kunde inte|lästes inte|not read|unread|unverified|overifierad|kan inte bekräfta|cannot confirm)\b/i.test(String(text ?? ''))) return false;
    return true;
  };
  const testedCurrentSource = receipts => {
    const current = receipts.slice(receipts.findLastIndex(projectMutation) + 1);
    const attempt = current.findLast(row => row?.kind === 'tool' && row.status !== 'duplicate' &&
      (row.name === 'terminal_exec' && isTestCommand(row.input) ||
       row.name === 'project_build' && row.output?.stages?.some(stage => stage.id === 'test')));
    if (attempt?.status !== 'ok') return false;
    if (attempt.name === 'project_build') return attempt.output.stages.some(stage => stage.id === 'test' && stage.status === 'passed');
    if (!terminalRuns([attempt]).length) return false;
    // Standalone terminal receipts predate the durable workspace. They can
    // support a command claim only when there is no project mutation.
    if (!attempt.output.workspaceSync && attempt.output.workspaceRevision == null) return !receipts.some(projectMutation);
    const feedback = engineeringFeedback(receipts, attempt.output.workspaceRevision);
    return feedback?.next === 'review_diff';
  };
  const publishedWriteback = receipts => (Array.isArray(receipts) ? receipts : []).findLast(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' && receipt.name === 'github_writeback_publish' &&
    receipt.output?.status === 'published' && /^[a-f0-9]{40}$/.test(receipt.output.commitSha ?? '') &&
    typeof receipt.output.pullRequestUrl === 'string');
  const laboratoryVerified = receipts => {
    const rows = Array.isArray(receipts) ? receipts : [];
    const unchangedSince = index => index >= 0 && !rows.slice(index + 1).some(row =>
      (row?.kind === 'tool' && row.name === 'mission_laboratory_construct' && ['ok', 'unknown'].includes(row.status)) ||
      projectMutation(row));
    const publishReceipt = publishedWriteback(rows);
    const published = publishReceipt?.output;
    const bound = published?.laboratoryVerification;
    if (bound?.status === 'passed' && bound.patchSha256 === published.patchSha256 && bound.commitSha === published.baseSha) {
      return unchangedSince(rows.indexOf(publishReceipt));
    }
    const feedback = engineeringFeedback(rows, rows.findLast(row => Number.isSafeInteger(row?.output?.workspaceRevision))?.output.workspaceRevision ?? null);
    if (!feedback?.patchSha256 || independentLaboratoryVerification(rows, feedback.patchSha256).status !== 'passed') return false;
    return unchangedSince(rows.findLastIndex(row => row?.kind === 'tool' && ['laboratory_verify', 'mission_laboratory_verify'].includes(row.name)));
  };
  const terminalEvidence = (verb, receipts) => {
    const builds = projectBuildRuns(receipts);
    if (['captured', 'fångat'].includes(verb)) return builds.some(receipt =>
      receipt.output.artifactStatus === 'captured' &&
      /^[a-f0-9]{64}$/.test(receipt.output.artifactManifest?.artifactDigest ?? '')
    );
    if (['inspected', 'inspekterat'].includes(verb)) return browserRuns(receipts).length > 0;

    const commands = terminalRuns(receipts).map(receipt => receipt.input.command);
    if (['ran', 'executed', 'kört'].includes(verb)) return commands.length > 0 ||
      builds.some(receipt => Array.isArray(receipt.output.stages) && receipt.output.stages.some(stage => stage.status === 'passed'));
    if (['tested', 'testat'].includes(verb) && gameplayPassed(receipts)) return true;
    if (['tested', 'testat'].includes(verb)) return testedCurrentSource(receipts);
    if (['built', 'byggt'].includes(verb)) return commands.some(command =>
      /\b(build|compile|bundle|tsc|vite\s+build|webpack)\b/i.test(command)) ||
      builds.some(receipt => receipt.output.buildCommandStatus === 'passed');
    if (['deployed', 'driftsatt'].includes(verb)) return commands.some(command =>
      /\bwrangler\s+deploy\b/i.test(command) && !/--dry-run/i.test(command));
    if (verb === 'committed') return Boolean(publishedWriteback(receipts)) || commands.some(command => /\bgit\s+commit\b/i.test(command));
    return false;
  };
  const validate = async (text, receipts = []) => {
    if (typeof text !== 'string') return { ok: false, violations: ['ANSWER_TEXT_INVALID'] };
    const writes = workspaceWrites(receipts);
    const violations = [];
    if (claimsScreenshot(text) && !hasDeliveredScreenshot(receipts)) {
      violations.push('UNVERIFIED_SCREENSHOT_CLAIM');
    }
    if (claimsLoginSuccess(text) && !hasPostHandoffObservation(receipts)) {
      violations.push('UNVERIFIED_LOGIN_CLAIM');
    }
    if (claimsLiveHandoff(text) && !hasLiveHandoff(receipts)) {
      violations.push('UNVERIFIED_HANDOFF_CLAIM');
    }
    for (const match of text.matchAll(claimPattern)) {
      const verb = match[1].toLowerCase();
      const tail = match[2] ?? '';
      if (['ran', 'executed', 'tested', 'deployed', 'committed', 'repaired', 'built', 'fixed', 'captured', 'inspected', 'fångat', 'inspekterat', 'kört', 'testat', 'driftsatt', 'reparerat', 'byggt', 'fixat'].includes(verb)) {
        const explicitlyClaimsTests = ['ran', 'executed', 'kört'].includes(verb) &&
          /\b(?:tests?|testerna|tester(?:na)?)\b/i.test(tail);
        const testEvidence = testedCurrentSource(receipts);
        if (explicitlyClaimsTests ? !testEvidence : !terminalEvidence(verb, receipts)) {
          violations.push('UNVERIFIED_EXECUTION_CLAIM:' + verb);
        }
        continue;
      }
      const referencedWrite = writes.find(receipt => {
        const path = receipt.path;
        const mentionsPath = tail.toLowerCase().includes(path.toLowerCase());
        const mentionsFile = fileReference.test(tail) && writes.length === 1 &&
          text.toLowerCase().includes(path.toLowerCase());
        if (!mentionsPath && !mentionsFile) return false;
        return deleteVerbs.has(verb)
          ? receipt.operation === 'delete'
          : mutationVerbs.has(verb) && receipt.operation === 'write';
      });
      if (!referencedWrite) violations.push('UNVERIFIED_ACTION_CLAIM:' + verb);
    }
    for (const match of text.matchAll(new RegExp(unsupportedExecution.source, 'gi'))) {
      const verbMatch = match[0].match(/\b(ran|executed|tested|deployed|committed|repaired|built|fixed|captured|inspected|fångat|inspekterat|kört|testat|driftsatt|reparerat|byggt|fixat)\b/i);
      const verb = verbMatch?.[1]?.toLowerCase();
      if (verb && !terminalEvidence(verb, receipts)) violations.push('UNVERIFIED_EXECUTION_CLAIM:' + verb);
    }
    // Research answers: every number, date, quote and link must have been seen in this run.
    const evidence = researchEvidence();
    if (evidence) violations.push(...sourceViolations(checkAnswerSources(text, evidence)));
    const sourceClaim = unsubstantiatedSourceClaim(text, receipts);
    if (sourceClaim) violations.push(sourceClaim);
    if (mentionsAskedUrlWithoutRead(text, receipts)) {
      violations.push('URL_SOURCE_NOT_READ');
    }
    if (/\b(?:verifierad|verifierat|verified)\b/i.test(text)) {
      const built = projectBuildRuns(receipts).some(receipt =>
        receipt.output?.status === 'commands_passed' && receipt.output?.workspaceIntegrityStatus === 'verified' &&
        receipt.output?.browserEvidence?.status === 'inspected');
      if (!built && browserRuns(receipts).length === 0 && !laboratoryVerified(receipts)) violations.push('UNVERIFIED_VERIFICATION_CLAIM');
    }
    if (/(?:öppnade|besökte|navigerade|klickade|\b(?:opened|visited|navigated|clicked)\b)/i.test(text) &&
        /(?:sajten|webbplatsen|hemsidan|startsidan|website|apple\.com|https?:\/\/|\b(?:site|page)\b)/i.test(text) &&
        browserRuns(receipts).length === 0) {
      violations.push('UNVERIFIED_BROWSER_VISIT_CLAIM');
    }
    return { ok: violations.length === 0, violations };
  };
  return {
    validate,
    strip: async (_text, receipts = [], violations = []) => {
      const evidence = researchEvidence();
      if (evidence && Array.isArray(violations) && violations.length && violations.every(item => SOURCE_VIOLATION.test(String(item)))) {
        return withoutUnbacked(_text, checkAnswerSources(_text, evidence));
      }
      const visits = browserRuns(receipts).filter(receipt => ['browser_act', 'browser_act_sequence', 'browser_tabs', 'browser_snapshot', 'browser_site_audit', 'browser_read'].includes(receipt.name))
        .map(receipt => receipt.output?.url ?? receipt.output?.snapshot?.url).filter(Boolean);
      const readPages = pagesRead(receipts).map(receipt => {
        const status = Number.isInteger(receipt.output?.httpStatus) ? ' (HTTP ' + receipt.output.httpStatus + ')' : '';
        return receipt.output.url + status;
      });
      const httpErrors = (Array.isArray(receipts) ? receipts : []).filter(observedHttpError)
        .map(receipt => (receipt.output?.action?.url || receipt.output?.url || receipt.output?.requestedUrl) +
          (Number.isInteger(receipt.output?.httpStatus) ? ' HTTP ' + receipt.output.httpStatus : ''));
      if (httpErrors.length) {
        return 'Observerade HTTP-svar: ' + [...new Set(httpErrors)].slice(0, 6).join(', ') +
          '. Det är det verifierade resultatet för de adresserna.';
      }
      if (visits.length) {
        return 'Webbläsaren arbetade på: ' + [...new Set(visits)].slice(0, 4).join(', ') +
          (hasDeliveredScreenshot(receipts) ? '. Skärmdumparna i chatten är bevisen.' : '. Ingen skärmdump nådde chatten, så jag kan inte visa bildbevis.') +
          ' Jag kan inte styrka mer än det de verifierade webbstegen visar.';
      }
      if (readPages.length) {
        return 'Lästa källor: ' + [...new Set(readPages)].slice(0, 6).join(', ') +
          '. Jag kan inte styrka andra åtgärder än att dessa sidor hämtades och lästes.';
      }
      const published = publishedWriteback(receipts)?.output;
      if (published) {
        return 'Pull request ' + published.pullRequestUrl + ' öppnades från grenen ' + published.headBranch +
          ' med commit ' + published.commitSha.slice(0, 12) + '. Ändringen är inte mergad eller driftsatt.';
      }
      const writes = workspaceWrites(receipts);
      const runs = terminalRuns(receipts);
      const summary = runs.map(receipt => receipt.input.command.slice(0, 100) + ' (exit ' + receipt.output.exitCode + ')').slice(0, 4);
      if (writes.length) {
        const paths = [...new Set(writes.map(receipt => receipt.path))].slice(0, 6);
        return 'Projektfiler ändrades: ' + paths.join(', ') + (summary.length ? '. Linux-kommandon kördes: ' + summary.join('; ') : '') +
          '. Jag kan däremot inte styrka att bygget eller testerna kördes eller att appen driftsattes utan separata verifieringskvitton.';
      }
      if (summary.length) return 'Verifierade Linux-kommandon: ' + summary.join('; ') + '. Jag kan däremot inte styrka andra åtgärder än dessa.';
      const knowledge = composeSourceKnowledgeState(receipts);
      const failedRuns = (Array.isArray(receipts) ? receipts : []).filter(receipt =>
        receipt?.kind === 'tool' && receipt.name === 'terminal_exec' &&
        Number.isInteger(receipt.output?.exitCode) && receipt.output.exitCode !== 0 &&
        typeof receipt.input?.command === 'string')
        .map(receipt => receipt.input.command.slice(0, 100) + ' (exit ' + receipt.output.exitCode + ')')
        .slice(0, 4);
      if (knowledge.applies && !knowledge.sourceRead) {
        const caveat = 'Källan lästes inte. Ett misslyckat eller ofullständigt källanrop är inte evidens för filinnehåll. Resultatet är ofullständigt' +
          (knowledge.lastFailureCode ? ' (' + knowledge.lastFailureCode + ')' : '') + '.';
        const observed = failedRuns.length ? ' Misslyckade kommandon: ' + failedRuns.join('; ') + '.' : '';
        const preserved = typeof _text === 'string' ? _text.trim() : '';
        return (preserved ? preserved + '\n\n' : '') + caveat + observed;
      }
      if (failedRuns.length) {
        return 'Misslyckade Linux-kommandon: ' + failedRuns.join('; ') + '. De är inte evidens för att innehållet lästes.';
      }
      return 'Jag kan inte styrka att projektfiler ändrades eller att några Linux-kommandon kördes i den här körningen.';
    }
  };
}
