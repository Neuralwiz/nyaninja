import test from 'node:test';
import assert from 'node:assert/strict';
import { GAMEPLAY_KEYS } from '../src/adapters/game/game-input-catalog.mjs';

test('safe game input catalog covers every letter and digit for project-defined controls', () => {
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const key = GAMEPLAY_KEYS['Key' + letter];
    assert.deepEqual(key, { key: letter.toLowerCase(), code: 'Key' + letter, virtualKeyCode: code });
  }
  for (let digit = 0; digit <= 9; digit++) {
    const key = GAMEPLAY_KEYS['Digit' + digit];
    assert.deepEqual(key, { key: String(digit), code: 'Digit' + digit, virtualKeyCode: 48 + digit });
  }
});

test('safe game input catalog keeps browser and operating-system shortcuts excluded', () => {
  for (const key of ['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Space','Enter','Escape','ShiftLeft','Tab']) {
    assert.ok(Object.hasOwn(GAMEPLAY_KEYS, key));
  }
  for (const key of ['F12','MetaLeft','ControlLeft','AltLeft','Backspace','BrowserBack']) {
    assert.equal(Object.hasOwn(GAMEPLAY_KEYS, key), false);
  }
  assert.equal(Object.isFrozen(GAMEPLAY_KEYS), true);
  assert.equal(Object.isFrozen(GAMEPLAY_KEYS.KeyJ), true);
});
