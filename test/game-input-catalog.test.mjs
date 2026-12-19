import test from 'node:test';
import assert from 'node:assert/strict';
import { GAMEPLAY_KEYS } from '../src/adapters/game/game-input-catalog.mjs';

test('safe gameplay input catalog covers every letter and digit', () => {
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    assert.deepEqual(GAMEPLAY_KEYS['Key' + letter], {
      key: letter.toLowerCase(), code: 'Key' + letter, virtualKeyCode: code
    });
  }
  for (let digit = 0; digit <= 9; digit++) {
    assert.deepEqual(GAMEPLAY_KEYS['Digit' + digit], {
      key: String(digit), code: 'Digit' + digit, virtualKeyCode: 48 + digit
    });
  }
});

test('gameplay input catalog excludes browser and operating-system shortcuts', () => {
  for (const key of ['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Space','Enter','Escape','ShiftLeft']) {
    assert.ok(Object.hasOwn(GAMEPLAY_KEYS, key));
  }
  for (const key of ['Tab','F12','MetaLeft','ControlLeft','AltLeft','Backspace','BrowserBack']) {
    assert.equal(Object.hasOwn(GAMEPLAY_KEYS, key), false);
  }
  assert.equal(Object.isFrozen(GAMEPLAY_KEYS), true);
  assert.equal(Object.isFrozen(GAMEPLAY_KEYS.KeyJ), true);
});
