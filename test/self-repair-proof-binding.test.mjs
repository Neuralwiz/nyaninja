import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("independent self-repair verifier binds progress ledger and every attempt transition", async () => {
  const verifier = await readFile(new URL("../scripts/verify-self-repair-proof.mjs", import.meta.url), "utf8");
  assert.match(verifier, /progressLedger:\s*proof\.repairLoop\.progressLedger/);
  assert.match(verifier, /progressTransition:\s*attempt\.progressTransition\s*\?\?\s*null/);
  assert.match(verifier, /canonicalJson\(expectedLoopEvidence\) !== canonicalJson\(proof\.capsule\.environment\.repairLoop\)/);
  assert.match(verifier, /hypothesis: candidate\.hypothesis \?\? null/);
  assert.match(verifier, /counterHypothesis: candidate\.counterHypothesis \?\? null/);
  assert.match(verifier, /falsificationPlan: candidate\.falsificationPlan \?\? null/);
  assert.match(verifier, /sourceEvidence: candidate\.sourceEvidence \?\? \[\]/);
  const loopEvidenceStart = verifier.indexOf('const expectedLoopEvidence =');
  const candidateOutcomesStart = verifier.indexOf('candidateOutcomes:', loopEvidenceStart);
  const candidateOutcomesEnd = verifier.indexOf('      }))', candidateOutcomesStart);
  const candidateOutcomeBinding = verifier.slice(candidateOutcomesStart, candidateOutcomesEnd);
  assert.match(candidateOutcomeBinding, /hypothesis: candidate\.hypothesis \?\? ''/);
  assert.match(candidateOutcomeBinding, /counterHypothesis: candidate\.counterHypothesis \?\? null/);
  assert.match(candidateOutcomeBinding, /falsificationPlan: candidate\.falsificationPlan \?\? null/);
  assert.match(candidateOutcomeBinding, /sourceEvidence: candidate\.sourceEvidence \?\? \[\]/);
});
