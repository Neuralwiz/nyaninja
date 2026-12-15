const letterEntries = Array.from({ length: 26 }, (_, index) => {
  const letter = String.fromCharCode(65 + index);
  const code = 'Key' + letter;
  return [code, Object.freeze({ key: letter.toLowerCase(), code, virtualKeyCode: 65 + index })];
});

const digitEntries = Array.from({ length: 10 }, (_, digit) => {
  const code = 'Digit' + digit;
  return [code, Object.freeze({ key: String(digit), code, virtualKeyCode: 48 + digit })];
});

const specialEntries = [
  ['ArrowLeft', { key: 'ArrowLeft', code: 'ArrowLeft', virtualKeyCode: 37 }],
  ['ArrowUp', { key: 'ArrowUp', code: 'ArrowUp', virtualKeyCode: 38 }],
  ['ArrowRight', { key: 'ArrowRight', code: 'ArrowRight', virtualKeyCode: 39 }],
  ['ArrowDown', { key: 'ArrowDown', code: 'ArrowDown', virtualKeyCode: 40 }],
  ['Space', { key: ' ', code: 'Space', virtualKeyCode: 32 }],
  ['Enter', { key: 'Enter', code: 'Enter', virtualKeyCode: 13 }],
  ['Escape', { key: 'Escape', code: 'Escape', virtualKeyCode: 27 }],
  ['ShiftLeft', { key: 'Shift', code: 'ShiftLeft', virtualKeyCode: 16 }],
  ['Tab', { key: 'Tab', code: 'Tab', virtualKeyCode: 9 }]
].map(([name, value]) => [name, Object.freeze(value)]);

/**
 * Safe, finite browser input catalog shared by gameplay probes and playtests.
 * Letters and digits are open to project-authored controls; OS/browser
 * shortcuts such as F12, Meta, Ctrl/Alt and navigation keys remain excluded.
 */
export const GAMEPLAY_KEYS = Object.freeze(Object.fromEntries([
  ...specialEntries,
  ...letterEntries,
  ...digitEntries
]));
