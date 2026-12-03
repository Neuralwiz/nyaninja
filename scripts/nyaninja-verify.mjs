#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { inspectProofBundle, PROOF_BUNDLE_EXIT, readTrustConfig } from '../src/proof/inspect-bundle.mjs';

function parseArgs(args) {
  const options = { bundle: null, trustConfig: null, json: false, phase: 'all' };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--inspect-only') options.phase = 'inspect';
    else if (arg === '--phase') {
      const value = args[++index];
      if (!['inspect', 'replay'].includes(value)) throw new Error('PROOF_CLI_PHASE_INVALID');
      options.phase = value;
    } else if (arg === '--trust-config') options.trustConfig = args[++index];
    else if (arg.startsWith('-')) throw new Error('PROOF_CLI_OPTION_UNKNOWN');
    else if (options.bundle == null) options.bundle = arg;
    else throw new Error('PROOF_CLI_ARGUMENT_EXTRA');
  }
  if (!options.bundle || !options.trustConfig) throw new Error('PROOF_CLI_USAGE');
  return options;
}

function output(result, json) {
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write('NyaNinja Proof Protocol v1: ' + result.verdict + '\n');
    for (const [key, value] of Object.entries(result)) {
      if (key !== 'verdict' && key !== 'message') process.stdout.write('  ' + key + ': ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n');
    }
    if (result.message) process.stdout.write('  message: ' + result.message + '\n');
  }
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); }
  catch (error) {
    output({ verdict: 'INCOMPLETE', message: error.message, exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE }, false);
    process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
    return;
  }
  try {
    const [archive, trust] = await Promise.all([readFile(options.bundle), readTrustConfig(options.trustConfig)]);
    const inspected = inspectProofBundle(archive, trust);
    if (options.phase === 'inspect') {
      const result = { verdict: 'INCOMPLETE', phase: 'inspect', ...inspected, replay: 'not_run', message: 'Offline inspection passed; replay has not been run.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
      output(result, options.json);
      process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
      return;
    }
    if (options.phase === 'replay') {
      const result = { verdict: 'INCOMPLETE', phase: 'replay', ...inspected, replay: 'not_run', message: 'Replay requires a successful inspect receipt for this exact root digest and the pinned local Bubblewrap replay adapter; this CLI build does not yet expose that adapter.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
      output(result, options.json);
      process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
      return;
    }
    const result = { verdict: 'INCOMPLETE', phase: 'all', ...inspected, replay: 'not_run', message: 'Offline inspection passed; the replay adapter is not yet available. VERIFIED is intentionally withheld.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
    output(result, options.json);
    process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
  } catch (error) {
    const verdict = error.verdict ?? (String(error.code ?? '').includes('EVALUATOR') ? 'UNTRUSTED_EVALUATOR' : 'INVALID');
    const exitCode = PROOF_BUNDLE_EXIT[verdict] ?? PROOF_BUNDLE_EXIT.INVALID;
    output({ verdict, code: error.code ?? error.message ?? 'PROOF_VERIFY_FAILED', message: error.message, exitCode }, options?.json ?? false);
    process.exitCode = exitCode;
  }
}

main();
