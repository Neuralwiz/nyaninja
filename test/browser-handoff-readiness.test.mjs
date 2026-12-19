import test from 'node:test';
import assert from 'node:assert/strict';
import { browserHandoffRuntimeGuidance, resolveBrowserHandoffReadiness } from '../src/runner/browser-handoff-readiness.mjs';

const executionAgent = { executeBrowserScoped() {}, getBrowserLiveView() {} };
const projectCoordinator = { listMissionEvents() {}, getMission() {}, appendMissionEvent() {} };

test('browser handoff requires an execution agent and durable mission event stream', () => {
  assert.deepEqual(resolveBrowserHandoffReadiness({}), {
    available: false, reason: 'BROWSER_EXECUTION_NOT_CONFIGURED'
  });
  assert.equal(resolveBrowserHandoffReadiness({ executionAgent: {}, projectCoordinator, missionId: 'm1' }).reason, 'BROWSER_EXECUTION_NOT_CONFIGURED');
  assert.equal(resolveBrowserHandoffReadiness({ executionAgent }).reason, 'DURABLE_MISSION_STORE_NOT_CONFIGURED');
  assert.equal(resolveBrowserHandoffReadiness({ executionAgent, projectCoordinator }).reason, 'MISSION_CONTEXT_UNAVAILABLE');
  assert.equal(resolveBrowserHandoffReadiness({ executionAgent, projectCoordinator: {}, missionId: 'm1' }).reason, 'MISSION_EVENT_STORE_UNAVAILABLE');
  assert.equal(resolveBrowserHandoffReadiness({ executionAgent, projectCoordinator: { listMissionEvents() {}, getMission() {} }, missionId: 'm1' }).reason, 'MISSION_EVENT_STORE_UNAVAILABLE');
  assert.deepEqual(resolveBrowserHandoffReadiness({ executionAgent, projectCoordinator, missionId: 'm1' }), {
    available: true, reason: null
  });
});

test('unavailable handoff guidance forbids false promises and manual task offloading', () => {
  const guidance = browserHandoffRuntimeGuidance({ available: false, reason: 'DURABLE_MISSION_STORE_NOT_CONFIGURED' });
  assert.match(guidance, /UNAVAILABLE/);
  assert.match(guidance, /Do not offer, promise, simulate or claim a Live View handoff/);
  assert.match(guidance, /Do not provide manual dashboard click-by-click instructions/);
  assert.match(guidance, /DURABLE_MISSION_STORE_NOT_CONFIGURED/);
  assert.match(guidance, /Never invent a Live View URL/);
});

test('available handoff guidance requires an emitted event and actual tool result', () => {
  const guidance = browserHandoffRuntimeGuidance({ available: true });
  assert.match(guidance, /browser\.handoff event/);
  assert.match(guidance, /actual result/);
  assert.match(guidance, /same Mission/);
});
