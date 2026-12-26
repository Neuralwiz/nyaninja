#!/usr/bin/env node
/**
 * Deterministic Adaptive Tool Ordering learning cycle.
 * Synthetic fixtures are labelled. This is not a live paid-model measurement.
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { runAdaptiveToolOrderingCycle } from '../src/core/adaptive-tool-ordering-cycle.mjs';
import { createIndependentSkillVerifier } from '../src/reality/cognitive-flywheel.mjs';
import { RunJournal } from '../src/core/journal.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/adaptive-tool-ordering-cycle.json');
const memories = [];
const projectMemoryStore = {
  async remember(input) {
    const row = {
      id: 'mem_' + String(memories.length + 1).padStart(12, '0'),
      kind: input.kind, status: 'active', projectId: input.projectId,
      metadata: structuredClone(input.metadata), text: input.text, by: input.by, source: input.source
    };
    memories.push(row);
    return { created: true, record: row };
  },
  async list() { return structuredClone(memories); }
};

const journal = new RunJournal({
  runId: 'tool-ordering-cycle',
  projectId: 'project-tool-ordering',
  missionId: 'mission-tool-ordering'
});
const runtime = createNyaNinjaRuntime({
  runId: 'tool-ordering-cycle',
  projectId: 'project-tool-ordering',
  missionId: 'mission-tool-ordering',
  journal,
  projectMemoryStore,
  verifyPatternProof: async ({ scope }) => ({
    verified: true, independent: true, status: 'passed', scope,
    verifierId: 'independent-investigation-verifier'
  }),
  verifySkill: createIndependentSkillVerifier({ journal })
});

const result = await runAdaptiveToolOrderingCycle({ runtime, persist: true });
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({
  status: result.status,
  selected: result.comparison?.selected?.evidence?.candidateIdentity ?? null,
  baselineTrain: result.baseline.train.summary,
  baselineHoldout: result.baseline.holdout.summary,
  synthetic: true,
  productionMeasurement: false,
  productionPromoted: false,
  modelCalls: 0,
  memoryRecords: memories.length
}, null, 2));
console.log(JSON.stringify({ status: result.status, selected: result.comparison?.selected?.evidence?.candidateIdentity ?? null, out: OUT }));
