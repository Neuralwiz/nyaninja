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

function receiptsOf(run) {
  return Array.isArray(run?.receipts) ? run.receipts : [];
}

function numberOrNotRun(value) {
  return Number.isFinite(value) ? value : 'not_run';
}

/** Extract the acceptance measurements already present on a run receipt. */
export function extractAcceptanceTelemetry(run = {}) {
  const receipts = receiptsOf(run);
  const progress = run.progress && typeof run.progress === 'object' ? run.progress : {};
  const modelCalls = Number.isSafeInteger(progress.modelCalls)
    ? progress.modelCalls
    : receipts.filter(row => row?.kind === 'model').length;
  const failedAttempts = receipts.filter(row =>
    row?.kind === 'tool' && row.status && row.status !== 'ok' && row.status !== 'duplicate'
  ).length;
  const computeWork = receipts.filter(row => row?.kind === 'tool').length;
  return Object.freeze({
    modelCalls,
    productionTimeMs: numberOrNotRun(run.durationMs ?? run.productionTimeMs),
    costUsd: numberOrNotRun(run.runCostUsd ?? run.costUsd ?? progress.costUsd),
    failedAttempts,
    geometricQuality: run.geometricQuality ?? run.doctor?.status ?? 'not_run',
    computeWork,
    requirementsMet: run.requirementsMet ?? run.claimVerdict ?? 'not_run',
    methodReuse: run.methodReuse === true,
    creativeIdentityTransferred: run.creativeIdentityTransferred === true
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
      modelCalls: treatment.modelCalls - control.modelCalls,
      productionTimeMs: Number.isFinite(control.productionTimeMs) && Number.isFinite(treatment.productionTimeMs)
        ? treatment.productionTimeMs - control.productionTimeMs : 'not_run',
      costUsd: Number.isFinite(control.costUsd) && Number.isFinite(treatment.costUsd)
        ? treatment.costUsd - control.costUsd : 'not_run',
      failedAttempts: treatment.failedAttempts - control.failedAttempts,
      computeWork: treatment.computeWork - control.computeWork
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
