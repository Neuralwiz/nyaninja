import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { projectAccessCookieHeader } from '../src/runner/project-access.mjs';

const projectId = 'a1'.repeat(16);
const projectKey = 'b2'.repeat(32);
const missionId = 'studio-activity-cursor';

function cookie() {
  return projectAccessCookieHeader(projectId, projectKey).split(';')[0];
}

async function parsed(response) {
  return { status: response.status, body: await response.json() };
}

function activityEvents(count) {
  const events = [
    { eventId: 'evt-goal', type: 'mission.accepted', seq: 1, occurredAt: '2026-12-27T13:00:00.000Z', payload: { goal: 'Spara patchen och kör testerna.' } },
    { eventId: 'evt-start', type: 'mission.agent_run_started', seq: 2, occurredAt: '2026-12-27T13:00:01.000Z', payload: { runId: 'run-cursor', attemptId: 'attempt-cursor' } }
  ];
  for (let index = 1; index <= count; index++) {
    events.push({
      eventId: 'evt-act-' + index,
      type: 'mission.agent_activity',
      seq: index + 2,
      occurredAt: new Date(Date.UTC(2026, 11, 27, 13, 1, index % 60)).toISOString(),
      payload: {
        runId: 'run-cursor',
        attemptId: 'attempt-cursor',
        firstActivityIndex: index,
        lastActivityIndex: index,
        items: [{
          index,
          activityType: index === count ? 'agent.tool_completed' : 'agent.tool_started',
          label: index === count ? 'Tester klara' : 'Steg ' + index,
          tone: index === count ? 'success' : 'working',
          details: { toolName: index === count ? 'project_build' : 'workspace_write_file', step: index }
        }]
      }
    });
  }
  return events;
}

test('chat history activity cursor pages past 256 entries without gaps or duplicates', async () => {
  const events = activityEvents(280);
  const env = {
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    REPAIR_COORDINATOR: {
      getByName() {
        return {
          async authorizeProjectAccess({ projectId: id, projectKey: key }) {
            return { authorized: id === projectId && key === projectKey };
          },
          async getMission(query) {
            return { missionId: query.missionId, projectId: query.projectId, state: 'executing', updatedAt: events.at(-1).occurredAt };
          },
          async listMissionEvents() { return structuredClone(events); }
        };
      }
    }
  };
  const headers = { cookie: cookie() };
  const first = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/chat?afterSeq=0&afterIndex=0&limit=120',
    { method: 'GET', headers }
  ), env));
  assert.equal(first.status, 200);
  assert.equal(first.body.activity.length, 120);
  assert.equal(first.body.activityCursor.hasMore, true);
  assert.equal(first.body.activityCursor.total, 280);
  assert.equal(first.body.activity[0].index, 1);

  const second = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId +
      '/chat?afterSeq=' + first.body.activityCursor.nextAfterSeq +
      '&afterIndex=' + first.body.activityCursor.nextAfterIndex +
      '&afterId=' + encodeURIComponent(first.body.activityCursor.nextAfterId) +
      '&limit=120',
    { method: 'GET', headers }
  ), env));
  assert.equal(second.status, 200);
  assert.equal(second.body.activity[0].index, 121);

  const third = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId +
      '/chat?afterSeq=' + second.body.activityCursor.nextAfterSeq +
      '&afterIndex=' + second.body.activityCursor.nextAfterIndex +
      '&afterId=' + encodeURIComponent(second.body.activityCursor.nextAfterId) +
      '&limit=120',
    { method: 'GET', headers }
  ), env));
  const all = [...first.body.activity, ...second.body.activity, ...third.body.activity];
  assert.equal(all.length, 280);
  assert.deepEqual(all.map(item => item.index), Array.from({ length: 280 }, (_, i) => i + 1));
  assert.equal(new Set(all.map(item => item.id)).size, 280);
  assert.equal(all[255].index, 256);
  assert.equal(all[279].label, 'Tester klara');
  assert.equal(third.body.activityCursor.hasMore, false);

  const denied = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/chat?afterSeq=0',
    { method: 'GET' }
  ), env);
  assert.equal(denied.status, 401);

  const invalid = await parsed(await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + projectId + '/missions/' + missionId + '/chat?afterSeq=-1',
    { method: 'GET', headers }
  ), env));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'CHAT_ACTIVITY_CURSOR_INVALID');
});
