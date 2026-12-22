import test from 'node:test';
import assert from 'node:assert/strict';
import { webProductionGuidance } from '../src/core/web-production-guidance.mjs';

test('web production guidance leaves stack and visual direction open', () => {
  const guidance = webProductionGuidance();
  assert.match(guidance, /optional accelerator/);
  assert.match(guidance, /Preserve the existing stack and design identity/);
  assert.doesNotMatch(guidance, /call web_scaffold_app first|sections py-20|sticky glass navigation|one accent and everything else/);
});

test('visual improvement requires rendered evidence and preserves functionality', () => {
  const guidance = webProductionGuidance();
  assert.match(guidance, /Compare before and after evidence/);
  assert.match(guidance, /preserve verified functionality/);
  assert.match(guidance, /aesthetic quality remains unverified/);
  assert.match(guidance, /productReality/);
  assert.match(guidance, /designAudit/);
});
