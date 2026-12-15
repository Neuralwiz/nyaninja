import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArtifactGameplayProbeCode } from '../src/adapters/game/artifact-gameplay-probe.mjs';
import {
  EXPLORATION_KEYS, buildExplorationStepCode, chooseExplorationAction, deriveExplorationIntent, explorationActions,
  explorationStatusLabel, isExplorationOnlyEvidence, planExplorationProbeSteps, runArtifactExploration,
  sealExplorationObservation, validExplorationAction
} from '../src/adapters/game/artifact-exploration.mjs';

const SECRET = 'UNIQUE_OWNER_SENTENCE_9f3a';
const digest = 'ab'.repeat(32);

test('exploration intent keeps a fixed profile and drops the raw owner goal', () => {
  const platformer = deriveExplorationIntent(`gör ett platformer där man hoppar. ${SECRET}`);
  const shooter = deriveExplorationIntent('ett shooter där man skjuter fiender');
  const puzzle = deriveExplorationIntent('ett pussel med en nyckel');
  assert.equal(platformer.profile, 'project-defined');
  assert.equal(platformer.objective, 'observe');
  assert.deepEqual(shooter, platformer);
  assert.deepEqual(puzzle, platformer);
  assert.equal(JSON.stringify(platformer).includes(SECRET), false);
});

test('an unchanged page rotates away from the last allowlisted key', () => {
  const intent = deriveExplorationIntent('platformer hoppa');
  const observation = { text: 'still', canvas: true, controls: [] };
  const offered = explorationActions(observation);
  const first = chooseExplorationAction(observation, [], offered, intent);
  assert.equal(first.key, 'ArrowLeft');
  const fingerprint = JSON.stringify({ text: 'still', canvas: true, controls: [] });
  const second = chooseExplorationAction(observation, [{
    action: first, beforeFingerprint: fingerprint, afterFingerprint: fingerprint, changed: false
  }], offered, intent);
  assert.notEqual(second.key, 'ArrowLeft');
  assert.equal(validExplorationAction(second, offered), true);
  assert.equal(validExplorationAction({ kind: 'key', key: 'Tab' }, offered), false);
  assert.equal(validExplorationAction({ kind: 'key', key: 'ArrowRight', code: 'eval' }, offered), false);
  assert.equal(validExplorationAction({ kind: 'navigate', url: 'https://evil.example' }, offered), false);
});

test('a visible start control is chosen once, then movement keys take over', () => {
  const observation = { text: '', canvas: true, controls: [{ id: 'c0', label: 'Start game', action: 'start', visible: true, disabled: false }] };
  const offered = explorationActions(observation);
  const intent = deriveExplorationIntent('ett spel');
  const action = chooseExplorationAction(observation, [], offered, intent);
  assert.deepEqual(action, { kind: 'control', id: 'c0' });
  const next = chooseExplorationAction(observation, [{ action, changed: true, beforeFingerprint: 'a', afterFingerprint: 'b' }], offered, intent);
  assert.equal(next.kind, 'key');
});

test('the executable plan is a short allowlisted press sequence and never a pass', () => {
  const plan = planExplorationProbeSteps({ goal: `bygg ett shooter. ${SECRET}`, maxActions: 6 });
  assert.equal(plan.verdict, 'exploration_only');
  assert.equal(plan.intent.profile, 'project-defined');
  assert.equal(plan.steps.length, 6);
  assert.equal(plan.steps[0].key, 'ArrowLeft');
  assert.equal(new Set(plan.steps.map(step => step.key)).size > 1, true);
  assert.equal(JSON.stringify(plan).includes(SECRET), false);
  assert.doesNotThrow(() => buildArtifactGameplayProbeCode('https://preview.example/game/index.html', plan.steps));
});

test('a contract-green probe is sealed as measured exploration and cannot authorize a pass', () => {
  const plan = planExplorationProbeSteps({ goal: 'ett äventyr att utforska', maxActions: 4 });
  const sealed = sealExplorationObservation({
    schema: 'nyaninja/artifact-gameplay-observation/v1',
    status: 'passed',
    verification: 'passed',
    artifactDigest: digest,
    inputsExecuted: 4,
    visualFrameChanged: true,
    gameplayContract: { status: 'passed', passed: 4 }
  }, { artifactDigest: digest, intent: plan.intent, steps: plan.steps });
  assert.equal(sealed.status, 'measured');
  assert.equal(sealed.verification, 'not_run');
  assert.equal(sealed.verdict, 'exploration_only');
  assert.equal(sealed.scope, 'bounded-exploration-not-gameplay-proof');
  assert.equal(Object.hasOwn(sealed, 'gameplayContract'), false);
  assert.equal(isExplorationOnlyEvidence(sealed), true);
  assert.equal(JSON.stringify(sealed).includes('passed'), false);
});

test('the signed artifact is opened, a start control is clicked, and a still page rotates keys', async () => {
  const url = 'https://preview.example/game/index.html';
  let text = 'Start game';
  let controls = [{ id: 'c0', label: 'Start game', action: 'start', x: 40, y: 50, visible: true, disabled: false }];
  const calls = [];
  const executeBrowser = async code => {
    const browser = { cdp: async ({ method, params = {} }) => {
      calls.push({ method, type: params.type ?? null, url: params.url ?? null, x: params.x, key: params.key });
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') { text = 'Playing'; controls = []; }
      if (method === 'Runtime.evaluate') {
        return { result: { value: JSON.stringify({ ready: true, canvas: true, text, controls, origin: 'https://preview.example', pathname: '/game/index.html' }) } };
      }
      return {};
    } };
    return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() };
  };
  const events = [];
  const receipt = await runArtifactExploration({
    executeBrowser, artifactUrl: url, artifactDigest: digest, goal: 'ett spel ' + SECRET, maxActions: 3, emit: event => events.push(event.type)
  });
  assert.deepEqual(events, ['gameplay.exploration_started', 'gameplay.exploration_completed']);
  assert.equal(receipt.status, 'measured');
  assert.equal(receipt.verification, 'not_run');
  assert.equal(receipt.verdict, 'exploration_only');
  assert.deepEqual(receipt.steps[0].action, { kind: 'control', id: 'c0' });
  assert.equal(receipt.steps[0].changed, true);
  const keys = receipt.steps.filter(step => step.action.kind === 'key').map(step => step.action.key);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(JSON.stringify(receipt).includes(SECRET), false);
  assert.equal(calls.some(call => call.method === 'Page.navigate' && call.url === url), true);
  assert.equal(calls.some(call => call.method === 'Input.dispatchMouseEvent' && call.type === 'mousePressed' && call.x === 40), true);
  assert.match(explorationStatusLabel({ type: 'gameplay.exploration_completed', status: 'measured', observedChanges: 1, inputsExecuted: 3 }), /inte ett godkänt speltest/);
});

test('a start control that stays on screen is clicked once and a still page rotates keys', async () => {
  const url = 'https://preview.example/game/index.html';
  const controls = [{ id: 'c0', label: 'Start game', action: 'start', x: 40, y: 50, visible: true, disabled: false }];
  const programs = [];
  const executeBrowser = async code => {
    programs.push(code);
    const browser = { cdp: async ({ method }) => {
      if (method === 'Runtime.evaluate') {
        return { result: { value: JSON.stringify({ ready: true, canvas: true, text: 'Start game', controls, origin: 'https://preview.example', pathname: '/game/index.html' }) } };
      }
      return {};
    } };
    return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() };
  };
  const receipt = await runArtifactExploration({
    executeBrowser, artifactUrl: url, artifactDigest: digest, goal: 'ett spel ' + SECRET, maxActions: 3
  });
  assert.equal(receipt.status, 'measured');
  assert.equal(receipt.verification, 'not_run');
  assert.deepEqual(receipt.steps[0].action, { kind: 'control', id: 'c0' });
  assert.equal(receipt.steps.filter(step => step.action.kind === 'control').length, 1);
  const keys = receipt.steps.filter(step => step.action.kind === 'key').map(step => step.action.key);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(programs.join('\n').includes(SECRET), false);
  assert.equal(JSON.stringify(receipt).includes(SECRET), false);
});

test('the observer is JSON text and a returnByValue object is still read', async () => {
  const opened = buildExplorationStepCode('https://preview.example/game/index.html', null, { navigate: true });
  assert.match(opened, /JSON\.stringify\(\(\(\) =>/);
  const receipt = await runArtifactExploration({
    executeBrowser: async code => {
      assert.equal(code.includes(SECRET), false);
      const browser = { cdp: async ({ method }) => method === 'Runtime.evaluate'
        ? { result: { result: { value: { ready: true, canvas: true, text: 'play', controls: [], origin: 'https://preview.example', pathname: '/game/index.html' } } } }
        : {} };
      return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() };
    },
    artifactUrl: 'https://preview.example/game/index.html', artifactDigest: digest, goal: 'ett spel ' + SECRET, maxActions: 1
  });
  assert.equal(receipt.status, 'measured');
  assert.equal(receipt.steps.length, 1);
  assert.equal(receipt.steps[0].action.kind, 'key');
  assert.equal(receipt.verification, 'not_run');
  assert.equal(receipt.verdict, 'exploration_only');
  assert.equal(JSON.stringify(receipt).includes(SECRET), false);
});

test('an artifact that leaves its own address stops the exploration', async () => {
  let calls = 0;
  const executeBrowser = async code => {
    calls += 1;
    const browser = { cdp: async ({ method }) => {
      if (method === 'Runtime.evaluate') {
        const origin = calls > 1 ? 'https://elsewhere.example' : 'https://preview.example';
        return { result: { value: JSON.stringify({ ready: true, canvas: true, text: 'play', controls: [], origin, pathname: '/game/index.html' }) } };
      }
      return {};
    } };
    try { return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() }; }
    catch (error) { return { status: 'error', error: error.message }; }
  };
  const receipt = await runArtifactExploration({
    executeBrowser, artifactUrl: 'https://preview.example/game/index.html', artifactDigest: digest, goal: 'ett spel', maxActions: 3
  });
  assert.equal(receipt.status, 'not_run');
  assert.equal(receipt.reason, 'EXPLORATION_ORIGIN_CHANGED');
  assert.equal(receipt.verdict, 'exploration_only');
});

test('a page without a game surface is not measured and a foreign address is refused', async () => {
  let used = false;
  const receipt = await runArtifactExploration({
    executeBrowser: async code => {
      used = true;
      const browser = { cdp: async ({ method }) => method === 'Runtime.evaluate'
        ? { result: { value: JSON.stringify({ ready: true, canvas: false, text: '', controls: [], origin: 'https://preview.example', pathname: '/game/index.html' }) } }
        : {} };
      return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() };
    },
    artifactUrl: 'https://preview.example/game/index.html', artifactDigest: digest, goal: 'ett spel', maxActions: 4
  });
  assert.equal(used, true);
  assert.equal(receipt.status, 'not_run');
  assert.equal(receipt.reason, 'NO_OBSERVABLE_GAME_SURFACE');
  assert.throws(() => buildExplorationStepCode('javascript:alert(1)', null, { navigate: true }), /EXPLORATION_URL_INVALID/);
  assert.throws(() => buildExplorationStepCode('https://preview.example/game/index.html', { kind: 'key', key: 'Tab' }), /EXPLORATION_ACTION_NOT_ALLOWLISTED/);
});

test('exploration evidence bound to another artifact or a foreign key fails closed', () => {
  const plan = planExplorationProbeSteps({ goal: 'ett spel', maxActions: 2 });
  const mismatched = sealExplorationObservation({
    status: 'passed', verification: 'passed', artifactDigest: 'c'.repeat(64), inputsExecuted: 2
  }, { artifactDigest: digest, intent: plan.intent, steps: plan.steps });
  assert.equal(mismatched.status, 'not_run');
  assert.equal(mismatched.reason, 'EXPLORATION_ARTIFACT_MISMATCH');
  assert.equal(mismatched.verdict, 'exploration_only');
  const foreign = sealExplorationObservation({
    status: 'observed', artifactDigest: digest, inputsExecuted: 1
  }, { artifactDigest: digest, intent: plan.intent, steps: [{ type: 'press', key: 'KeyP', durationMs: 180 }] });
  assert.equal(foreign.status, 'not_run');
  assert.equal(foreign.reason, 'EXPLORATION_STEPS_INVALID');
});


test('generated browser steps carry one absolute deadline through every CDP call', () => {
  const code = buildExplorationStepCode('https://preview.example/game/index.html', null, { navigate: true, timeoutMs: 900 });
  assert.match(code, /const DEADLINE = Date\.now\(\) \+ 900;/);
  assert.match(code, /Math\.min\(10000, left - 50\)/);
  assert.match(code, /Math\.min\(DEADLINE, Date\.now\(\) \+ 8000\)/);
  assert.doesNotMatch(code, /30000/);
});

test('an exploration step that finishes after its wall-clock budget is explicitly marked exhausted', async () => {
  let clock = 0;
  let calls = 0;
  const executeBrowser = async code => {
    calls += 1;
    if (calls > 1) clock = 1200;
    const browser = { cdp: async ({ method }) => method === 'Runtime.evaluate'
      ? { result: { value: JSON.stringify({ ready: true, canvas: true, text: 'playing', controls: [], origin: 'https://preview.example', pathname: '/game/index.html' }) } }
      : {} };
    return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(browser)() };
  };
  const receipt = await runArtifactExploration({
    executeBrowser,
    artifactUrl: 'https://preview.example/game/index.html',
    artifactDigest: digest,
    goal: 'ett spel',
    maxActions: 1,
    maxMs: 1000,
    now: () => clock
  });
  assert.equal(receipt.status, 'measured');
  assert.equal(receipt.inputsExecuted, 1);
  assert.equal(receipt.reason, 'TIME_BUDGET_EXHAUSTED');
  assert.equal(receipt.verification, 'not_run');
  assert.equal(receipt.verdict, 'exploration_only');
});


test('exploration always releases held keys and mouse buttons even after its deadline', () => {
  const keyCode = buildExplorationStepCode('https://preview.example/game/index.html', { kind: 'key', key: 'ArrowRight' }, { timeoutMs: 300 });
  const clickCode = buildExplorationStepCode('https://preview.example/game/index.html', { kind: 'control', id: 'c0' }, { timeoutMs: 300 });
  assert.match(keyCode, /const release = async \(method, params\) => \{ try \{ await browser\.cdp\([\s\S]*timeoutMs: 500[\s\S]*catch \{\} \};/);
  assert.match(keyCode, /finally \{ await release\("Input\.dispatchKeyEvent", \{ type: "keyUp"/);
  assert.match(clickCode, /finally \{ await release\("Input\.dispatchMouseEvent", \{ type: "mouseReleased"/);
});

test('genre words never select a hardcoded exploration key profile or objective recipe', () => {
  const inputs = [
    'platformer jump run', 'shooter combat', 'Diablo action RPG',
    'puzzle key switch', 'fishing simulation', 'visual novel dialogue'
  ];
  const intents = inputs.map(deriveExplorationIntent);
  assert.ok(intents.every(intent => intent.profile === 'project-defined' && intent.objective === 'observe'));
  assert.ok(intents.every(intent => JSON.stringify(intent.preferredKeys) === JSON.stringify(EXPLORATION_KEYS)));
});

test('only explicit project start/continue hooks are clicked; localized labels are never guessed', () => {
  const observation = {
    text: '',
    canvas: true,
    controls: [
      { id: 'c0', label: 'Start game', action: null, visible: true, disabled: false },
      { id: 'c1', label: 'Iniciar aventura', action: 'start', visible: true, disabled: false }
    ]
  };
  const offered = explorationActions(observation);
  assert.deepEqual(offered.filter(action => action.kind === 'control'), [{ kind: 'control', id: 'c1' }]);
  assert.deepEqual(chooseExplorationAction(observation, [], offered), { kind: 'control', id: 'c1' });
});
