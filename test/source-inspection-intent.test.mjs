import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChatExecutionIntent,
  isEngineeringRepairRequest,
  isSourceInspectionRequest,
  isWorkspaceMissionWorkRequest
} from '../src/core/source-inspection-intent.mjs';
import {
  composeAdaptiveResourcePlan,
  isBoundedSourceInspectRequest,
  isPublicResearchRequest,
  isSimpleConversation
} from '../src/runner/chat-policy.mjs';
import { resolveOperatingMode } from '../src/core/work-understanding.mjs';

test('source inspection is distinct from repair in Swedish and English', () => {
  assert.equal(isSourceInspectionRequest('Läs agent-loop.mjs'), true);
  assert.equal(isSourceInspectionRequest('Read src/core/agent-loop.mjs'), true);
  assert.equal(isSourceInspectionRequest('Hur fungerar NyaNinjas chat?'), true);
  assert.equal(isSourceInspectionRequest('How does NyaNinja chat work?'), true);
  assert.equal(isSourceInspectionRequest('Kartlägg verktygsregistreringen'), true);
  assert.equal(isSourceInspectionRequest('Map tool registration in NyaNinja'), true);
  assert.equal(isSourceInspectionRequest('Jämför två implementationer'), true);
  assert.equal(isSourceInspectionRequest('Compare agent-loop.mjs and chat-policy.mjs'), true);
  assert.equal(isSourceInspectionRequest('Find references to composeAdaptiveResourcePlan in NyaNinja'), true);
  assert.equal(isSourceInspectionRequest('Diagnose the source-level problem in src/core/agent-loop.mjs'), true);
  assert.equal(isEngineeringRepairRequest('Reparera felet'), true);
  assert.equal(isEngineeringRepairRequest('Repair the bug in src/core/agent-loop.mjs'), true);
  assert.equal(classifyChatExecutionIntent('Reparera felet'), 'repair');
  assert.equal(isBoundedSourceInspectRequest('Reparera felet i src/core/agent-loop.mjs'), false);
  assert.equal(composeAdaptiveResourcePlan({ message: 'Reparera felet i src/core/agent-loop.mjs' }).toolScope, 'full');
});

test('generic optimize does not become repair and external research is not repository inspection', () => {
  assert.equal(isEngineeringRepairRequest('optimera nyaninja'), false);
  assert.equal(isSourceInspectionRequest('optimera nyaninja'), false);
  assert.equal(isSourceInspectionRequest('Undersök apple.com och sammanfatta startsidan'), false);
  assert.equal(isPublicResearchRequest('jämför två ramverk för webbappar'), true);
  assert.equal(isSourceInspectionRequest('Läs index.html på nytt efter uppdateringen.'), false);
  assert.equal(isSimpleConversation('Vad är NyaNinja?'), false);
  assert.equal(isSimpleConversation('Hur fungerar NyaNinjas chat?'), false);
  assert.equal(resolveOperatingMode('Hur fungerar NyaNinjas chat?'), 'coworker');
  assert.equal(resolveOperatingMode('Explain DNS'), 'conversation');
});

test('mixed inspection and repair stays on the repair path', () => {
  const mixed = 'Läs src/core/agent-loop.mjs och reparera felet';
  assert.equal(isEngineeringRepairRequest(mixed), true);
  assert.equal(isSourceInspectionRequest(mixed), false);
  assert.equal(composeAdaptiveResourcePlan({ message: mixed }).toolScope, 'full');
});

test('workspace Mission verification and writes stay off the inspect-only catalog', () => {
  const verifiedRead = 'Read src/value.mjs and confirm the current file digest with independent verification.';
  const dagRead = 'Read src/a.mjs, then read src/b.mjs after the first result is independently verified.';
  const replace = 'Replace src/value.mjs twice if needed and report the failure.';
  const mapping = 'Read src/a.mjs and src/b.mjs after registering both owner requirements.';
  const workspace = 'Inspect the current project workspace and report what is already there.';
  for (const message of [verifiedRead, dagRead, replace, mapping, workspace]) {
    assert.equal(isWorkspaceMissionWorkRequest(message), true);
    assert.equal(isSourceInspectionRequest(message), false);
    assert.equal(isBoundedSourceInspectRequest(message), false);
    assert.equal(composeAdaptiveResourcePlan({ message }).toolScope, 'full');
  }
  assert.equal(composeAdaptiveResourcePlan({ message: 'Läs src/core/agent-loop.mjs' }).toolScope, 'full');
  assert.equal(composeAdaptiveResourcePlan({ message: 'Läs src/core/agent-loop.mjs. Do not modify files.' }).toolScope, 'source_inspect');
});

test('3D construction that asks to show the model in chat is not inspect-only', () => {
  const prompt = 'Skapa en liten original 3D-modell av en enkel papperslykta med en kort gunganimation. Lagra GLB-filen och visa den här i chatten.';
  assert.equal(isBoundedSourceInspectRequest(prompt), false);
  assert.equal(composeAdaptiveResourcePlan({ message: prompt }).toolScope, 'full');
});
