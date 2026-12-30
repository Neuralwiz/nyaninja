#!/usr/bin/env node
/**
 * A/B harness over existing run telemetry. It does not add a second engine.
 * Deterministic runs must report modelCalls as the observed count, including 0.
 * Missing measurements stay not_run.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function receiptsComplete(run) {
  return run?.telemetryCapture === 'complete' && Array.isArray(run.receipts);
}

function numberOrNotRun(value) {
  return Number.isFinite(value) ? value : 'not_run';
}

function measuredDelta(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) ? right - left : 'not_run';
}

/** Extract the acceptance measurements already present on a run receipt. */
export function extractAcceptanceTelemetry(run = {}) {
  const complete = receiptsComplete(run);
  const receipts = complete ? run.receipts : [];
  const progress = run.progress && typeof run.progress === 'object' ? run.progress : {};
  const modelCalls = !complete ? 'not_run'
    : Number.isSafeInteger(progress.modelCalls)
      ? progress.modelCalls
      : receipts.filter(row => row?.kind === 'model').length;
  const failedAttempts = complete
    ? receipts.filter(row => row?.kind === 'tool' && row.status && row.status !== 'ok' && row.status !== 'duplicate').length
    : 'not_run';
  const toolCount = complete ? receipts.filter(row => row?.kind === 'tool').length : 'not_run';
  return Object.freeze({
    modelCalls,
    productionTimeMs: numberOrNotRun(run.durationMs ?? run.productionTimeMs),
    costUsd: numberOrNotRun(run.runCostUsd ?? run.costUsd ?? progress.costUsd),
    failedAttempts,
    geometricQuality: run.geometricQuality ?? run.doctor?.status ?? 'not_run',
    toolCount,
    cpuTimeMs: numberOrNotRun(run.cpuTimeMs),
    memoryBytes: numberOrNotRun(run.memoryBytes),
    computeCostUsd: numberOrNotRun(run.computeCostUsd),
    computeWork: numberOrNotRun(run.computeWork),
    requirementsMet: run.requirementsMet ?? run.claimVerdict ?? 'not_run',
    methodReuse: run.methodReuse === true,
    creativeIdentityTransferred: run.creativeIdentityTransferred === true,
    telemetryCapture: complete ? 'complete' : 'not_run'
  });
}

export function compareAcceptanceArms({ withoutReuse, withReuse } = {}) {
  const control = extractAcceptanceTelemetry(withoutReuse);
  const treatment = extractAcceptanceTelemetry(withReuse);
  return Object.freeze({
    schema: 'nyaninja/method-reuse-ab/v1',
    modelCallsReportedAsZero: control.modelCalls === 0 && treatment.modelCalls === 0,
    withoutReuse: control,
    withReuse: treatment,
    measuredBenefit: {
      modelCalls: measuredDelta(control.modelCalls, treatment.modelCalls),
      productionTimeMs: measuredDelta(control.productionTimeMs, treatment.productionTimeMs),
      costUsd: measuredDelta(control.costUsd, treatment.costUsd),
      failedAttempts: measuredDelta(control.failedAttempts, treatment.failedAttempts),
      toolCount: measuredDelta(control.toolCount, treatment.toolCount),
      cpuTimeMs: measuredDelta(control.cpuTimeMs, treatment.cpuTimeMs),
      memoryBytes: measuredDelta(control.memoryBytes, treatment.memoryBytes),
      computeCostUsd: measuredDelta(control.computeCostUsd, treatment.computeCostUsd),
      computeWork: measuredDelta(control.computeWork, treatment.computeWork)
    }
  });
}

function arg(name) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 ? process.argv[index + 1] : '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const withoutPath = arg('without');
  const withPath = arg('with');
  if (!withoutPath || !withPath) {
    console.error('Usage: node scripts/run-method-reuse-ab-harness.mjs --without <run.json> --with <run.json>');
    process.exit(2);
  }
  const withoutReuse = JSON.parse(await readFile(resolve(withoutPath), 'utf8'));
  const withReuse = JSON.parse(await readFile(resolve(withPath), 'utf8'));
  const report = compareAcceptanceArms({ withoutReuse, withReuse });
  const out = resolve(ROOT, arg('out') || 'artifacts/method-reuse-ab.json');
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
