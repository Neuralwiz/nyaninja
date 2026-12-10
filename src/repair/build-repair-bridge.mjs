/**
 * Build-repair bridge for NyaNinja.
 *
 * Turns a failed or inconclusive `project_build` (or Browser Run observation)
 * into structured diagnostics that the live chat agent can act on through its existing workspace tools.
 *
 * Does not execute the model or the sandbox itself — it only packages evidence
 * and the exact workspace revision into the same chat turn that ran the build.
 *
 * Invariants preserved:
 * - unknown / not_run / failed stay distinct
 * - no silent promotion
 * - write-scope and baseline-hash checks remain in Repair Agent
 */

import { createHash } from 'node:crypto';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const MAX_DIAGNOSTIC_CHARS = 8000;

function boundedText(value, limit = MAX_DIAGNOSTIC_CHARS) {
  const text = String(value ?? '');
  return text.length > limit ? text.slice(-limit) : text;
}

/**
 * Package a project-build result + workspace files into a repair context.
 * Returns null if the build is not a candidate for repair (e.g. clean pass).
 */
export function createBuildRepairContext({
  buildResult,
  workspaceFiles,
  browserObservations = null,
  sandboxBoundary = null,
  goal = null,
  assetAudit = null,
  gameplayEvidence = null,
  explorationEvidence = null
} = {}) {
  if (!isRecord(buildResult) || !Array.isArray(workspaceFiles)) {
    throw new Error('BUILD_REPAIR_CONTEXT_INVALID');
  }

  const failedStages = (buildResult.stages ?? []).filter(
    stage => stage.status === 'failed' || stage.status === 'inconclusive'
  );
  const hasAssetIssues = assetAudit && assetAudit.status === 'failed';
  const hasGameplayIssues = gameplayEvidence && gameplayEvidence.status === 'failed';
  const gameplayChecks = Array.isArray(gameplayEvidence?.gameplayContract?.checks)
    ? gameplayEvidence.gameplayContract.checks : (Array.isArray(gameplayEvidence?.checks) ? gameplayEvidence.checks : []);
  const gameplayArtifactDigest = hasGameplayIssues && /^[a-f0-9]{64}$/.test(gameplayEvidence.artifactDigest ?? '')
    ? gameplayEvidence.artifactDigest : null;
  const observedArtifactDigest = /^[a-f0-9]{64}$/.test(browserObservations?.artifactDigest ?? '')
    ? browserObservations.artifactDigest : null;
  const buildArtifactDigest = /^[a-f0-9]{64}$/.test(buildResult.artifactDigest ?? '')
    ? buildResult.artifactDigest : observedArtifactDigest;
  const hasResponsiveIssues = browserObservations?.responsiveStatus === 'issues_found';
  const hasAccessibilityIssues = browserObservations?.accessibilityStatus === 'issues_found';
  const hasBrowserIssues = browserObservations && (
    browserObservations.status === 'failed' ||
    browserObservations.consoleErrors?.length ||
    browserObservations.pageErrors?.length ||
    browserObservations.resourceErrors?.length ||
    browserObservations.failedImages?.length ||
    hasResponsiveIssues || hasAccessibilityIssues
  );

  if (!failedStages.length && !hasBrowserIssues && !hasAssetIssues && !hasGameplayIssues && buildResult.status === 'commands_passed') {
    return null; // nothing to repair
  }

  const diagnostics = [];
  for (const stage of failedStages) {
    diagnostics.push({
      source: 'build',
      command: stage.id,
      status: stage.status,
      exitCode: stage.exitCode ?? null,
      category: stage.failure?.category ?? null,
      guidance: stage.failure?.guidance ?? null,
      stdout: boundedText(stage.stdout),
      stderr: boundedText(stage.stderr)
    });
  }

  if (hasBrowserIssues) {
    diagnostics.push({
      source: 'browser',
      status: browserObservations.status === 'failed' ? 'failed' : 'unknown',
      artifactDigest: observedArtifactDigest,
      workspaceRevision: Number.isSafeInteger(buildResult.workspaceRevision) ? buildResult.workspaceRevision : null,
      summary: 'Browser Run observations for the exact compiled project artifact.',
      consoleErrors: (browserObservations.consoleErrors ?? []).slice(0, 20),
      pageErrors: (browserObservations.pageErrors ?? []).slice(0, 10),
      resourceErrors: (browserObservations.resourceErrors ?? []).slice(0, 10),
      failedImages: (browserObservations.failedImages ?? []).slice(0, 10),
      browserStatus: browserObservations.status ?? 'unknown',
      screenshotDigest: browserObservations.screenshotDigest ?? null
    });
  }

  if (hasResponsiveIssues) {
    const audits = Array.isArray(browserObservations.viewportAudits) ? browserObservations.viewportAudits : [];
    diagnostics.push({
      source: 'responsive',
      status: 'failed',
      artifactDigest: observedArtifactDigest,
      workspaceRevision: Number.isSafeInteger(buildResult.workspaceRevision) ? buildResult.workspaceRevision : null,
      responsiveStatus: 'issues_found',
      coverage: browserObservations.responsiveCoverage && typeof browserObservations.responsiveCoverage === 'object'
        ? {
            status: ['observed', 'partial', 'unavailable'].includes(browserObservations.responsiveCoverage.status)
              ? browserObservations.responsiveCoverage.status : 'unavailable',
            discoveredBreakpointCount: Number.isSafeInteger(browserObservations.responsiveCoverage.discoveredBreakpointCount)
              ? browserObservations.responsiveCoverage.discoveredBreakpointCount : 0,
            testedWidthCount: Number.isSafeInteger(browserObservations.responsiveCoverage.testedWidthCount)
              ? browserObservations.responsiveCoverage.testedWidthCount : 0
          }
        : { status: 'unavailable', discoveredBreakpointCount: 0, testedWidthCount: 0 },
      overflowingViewports: audits.filter(item => item?.horizontalOverflow === true).slice(0, 9).map(item => ({
        profile: typeof item.profile === 'string' ? item.profile.slice(0, 48) : 'unknown',
        width: Number.isSafeInteger(item.width) ? item.width : null,
        height: Number.isSafeInteger(item.height) ? item.height : null,
        documentWidth: Number.isSafeInteger(item.documentWidth) ? item.documentWidth : null,
        breakpoint: Number.isSafeInteger(item.breakpoint) ? item.breakpoint : null,
        edge: item.edge === 'below' || item.edge === 'above' ? item.edge : null
      }))
    });
  }
  if (hasAccessibilityIssues) {
    const semantics = browserObservations.semantics && typeof browserObservations.semantics === 'object'
      ? browserObservations.semantics : {};
    diagnostics.push({
      source: 'accessibility',
      status: 'failed',
      artifactDigest: observedArtifactDigest,
      workspaceRevision: Number.isSafeInteger(buildResult.workspaceRevision) ? buildResult.workspaceRevision : null,
      accessibilityStatus: 'issues_found',
      signals: {
        unnamedControlCount: Number.isSafeInteger(semantics.unnamedControlCount) ? semantics.unnamedControlCount : 0,
        imagesMissingAlt: Number.isSafeInteger(semantics.imagesMissingAlt) ? semantics.imagesMissingAlt : 0,
        h1Count: Number.isSafeInteger(semantics.h1Count) ? semantics.h1Count : null,
        viewportMetaPresent: semantics.viewportMetaPresent === true
      }
    });
  }

  if (hasAssetIssues) diagnostics.push({
    source:'asset_audit', status:'failed',
    missingReferences:(assetAudit.missingReferences??[]).slice(0,20),
    items:(assetAudit.items??[]).filter(item=>item.status!=='verified').slice(0,30)
  });
  if (hasGameplayIssues) diagnostics.push({
    source:'gameplay', status:'failed',
    artifactDigest:gameplayArtifactDigest,
    checks:gameplayChecks.slice(0,8).map(check => ({ mechanic:check?.mechanic ?? 'unknown', status:check?.status ?? 'unknown' }))
  });

  // Exploration is advisory only: bind its summary to this exact artifact,
  // keep it out of repair eligibility, and never treat it as gameplay proof.
  const explorationSteps = Array.isArray(explorationEvidence?.steps) ? explorationEvidence.steps : [];
  const explorationBound = explorationEvidence?.schema === 'nyaninja/artifact-exploration/v1' &&
    explorationEvidence?.verdict === 'exploration_only' &&
    explorationEvidence?.verification === 'not_run' &&
    explorationEvidence?.artifactDigest === buildArtifactDigest &&
    observedArtifactDigest === buildArtifactDigest &&
    /^[a-f0-9]{64}$/.test(buildArtifactDigest ?? '') &&
    explorationSteps.length <= 8 &&
    explorationSteps.every(step => step && typeof step === 'object' &&
      typeof step.changed === 'boolean' &&
      Number.isSafeInteger(step.index) &&
      (step.action?.kind === 'key' && typeof step.action.key === 'string' ||
       step.action?.kind === 'control' && typeof step.action.id === 'string'));
  if (explorationBound) diagnostics.push({
    source: 'exploration_advisory',
    status: explorationEvidence.status === 'measured' ? 'measured' : 'not_run',
    artifactDigest: buildArtifactDigest,
    inputsExecuted: Number.isSafeInteger(explorationEvidence.inputsExecuted)
      ? Math.min(8, Math.max(0, explorationEvidence.inputsExecuted)) : 0,
    observedChanges: explorationSteps.filter(step => step.changed === true).length,
    reason: typeof explorationEvidence.reason === 'string' ? explorationEvidence.reason.slice(0, 120) : null,
    actions: explorationSteps.slice(0, 8).map(step => ({
      index: step.index,
      kind: step.action.kind,
      action: step.action.kind === 'key' ? step.action.key : step.action.id,
      changed: step.changed
    }))
  });

  const workspaceDigest = sha256(JSON.stringify(
    workspaceFiles
      .map(f => ({ path: f.path, sha256: f.sha256 }))
      .sort((a, b) => a.path.localeCompare(b.path))
  ));

  return Object.freeze({
    schema: 'nyaninja/build-repair-context/v1',
    createdAt: new Date().toISOString(),
    goal: typeof goal === 'string' ? goal.slice(0, 2000) : null,
    buildStatus: buildResult.status ?? 'unknown',
    workspaceIntegrityStatus: buildResult.workspaceIntegrityStatus ?? 'unknown',
    planDigest: buildResult.planDigest ?? null,
    workspaceRevision: buildResult.workspaceRevision ?? null,
    workspaceDigest,
    artifactDigest: buildArtifactDigest,
    failureEvidence: hasGameplayIssues ? {
      source: 'gameplay', artifactDigest: gameplayArtifactDigest,
      mechanics: gameplayChecks.slice(0, 8).map(check => ({ mechanic: check?.mechanic ?? 'unknown', status: check?.status ?? 'unknown' }))
    } : null,
    workspaceFileCount: workspaceFiles.length,
    diagnostics,
    sandboxBoundary: sandboxBoundary && typeof sandboxBoundary === 'object' ? {
      status: typeof sandboxBoundary.status === 'string' ? sandboxBoundary.status : 'unknown',
      errorCode: typeof sandboxBoundary.errorCode === 'string' ? sandboxBoundary.errorCode.slice(0, 160) : null,
      boundaryProbe: sandboxBoundary.boundaryProbe && typeof sandboxBoundary.boundaryProbe === 'object' ? {
        hostHidden: sandboxBoundary.boundaryProbe.hostHidden === true,
        workspaceReadOnly: sandboxBoundary.boundaryProbe.workspaceReadOnly === true,
        networkBlocked: sandboxBoundary.boundaryProbe.networkBlocked === true
      } : null
    } : { status: 'not_run', errorCode: null, boundaryProbe: null },
    // Hint for the Repair Agent: prefer the files that appeared in error messages
    suggestedInspectPaths: extractMentionedPaths(diagnostics, workspaceFiles.map(f => f.path))
  });
}

function extractMentionedPaths(diagnostics, knownPaths) {
  const mentioned = new Set();
  const pathPattern = /(?:^|[\s"'`(])([A-Za-z0-9_./-]+\.(?:js|mjs|ts|tsx|jsx|html|css|json))(?:[\s"'`),]|$)/g;
  for (const diag of diagnostics) {
    const text = (diag.stdout ?? '') + '\n' + (diag.stderr ?? '') + '\n' +
      (diag.consoleErrors ?? []).join('\n') + '\n' +
      (diag.pageErrors ?? []).join('\n');
    let match;
    while ((match = pathPattern.exec(text)) !== null) {
      const candidate = match[1];
      if (knownPaths.includes(candidate)) mentioned.add(candidate);
    }
  }
  return [...mentioned].slice(0, 12);
}

/**
 * Decide whether the live chat agent has concrete evidence for a bounded repair iteration.
 * Returns a small decision object the agent loop can act on.
 */
export function decideRepairAction(context) {
  if (!context) return { action: 'none', reason: 'BUILD_CLEAN' };
  if (context.workspaceIntegrityStatus !== 'verified') {
    return { action: 'none', reason: 'WORKSPACE_INTEGRITY_NOT_VERIFIED' };
  }
  if (context.sandboxBoundary?.status !== 'verified' ||
      context.sandboxBoundary?.boundaryProbe?.hostHidden !== true ||
      context.sandboxBoundary?.boundaryProbe?.workspaceReadOnly !== true ||
      context.sandboxBoundary?.boundaryProbe?.networkBlocked !== true) {
    return { action: 'none', reason: 'REPAIR_SANDBOX_BOUNDARY_NOT_VERIFIED' };
  }
  const hasHardFailure = context.diagnostics.some(
    d => d.source === 'build' && d.status === 'failed'
  );
  const hasGameplayIssue = context.diagnostics.some(d => d.source === 'gameplay');
  if (hasGameplayIssue && (!context.failureEvidence || !/^[a-f0-9]{64}$/.test(context.failureEvidence.artifactDigest ?? '') ||
      context.failureEvidence.artifactDigest !== context.artifactDigest)) {
    return { action: 'none', reason: 'GAMEPLAY_ARTIFACT_IDENTITY_UNVERIFIED' };
  }
  const artifactBoundBrowserDiagnostics = context.diagnostics.filter(d =>
    ['browser', 'responsive', 'accessibility'].includes(d.source)
  );
  if (artifactBoundBrowserDiagnostics.length && (
    !/^[a-f0-9]{64}$/.test(context.artifactDigest ?? '') ||
    artifactBoundBrowserDiagnostics.some(d => d.artifactDigest !== context.artifactDigest)
  )) {
    return { action: 'none', reason: 'BROWSER_ARTIFACT_IDENTITY_UNVERIFIED' };
  }
  const hasBrowserIssue = context.diagnostics.some(d =>
    ['browser', 'responsive', 'accessibility', 'asset_audit', 'gameplay'].includes(d.source)
  );

  if (hasHardFailure) {
    return {
      action: 'chat_agent_repair',
      reason: 'BUILD_FAILED',
      inspectPaths: context.suggestedInspectPaths,
      note: 'Return this context to the live chat agent for a bounded fix-and-verify iteration. The repair sandbox boundary is verified, but this remains a chat-agent repair iteration; it does not yet execute candidate code in the sandbox or authorize promotion.'
    };
  }
  if (hasBrowserIssue) {
    return {
      action: 'chat_agent_repair',
      reason: 'BROWSER_ISSUES',
      note: 'Return the browser diagnostics to the live chat agent for a bounded fix-and-verify iteration. The repair sandbox boundary is verified, but candidate execution remains a separate integration step and this does not authorize promotion.'
    };
  }
  return { action: 'none', reason: 'INCONCLUSIVE_OR_CLEAN' };
}
