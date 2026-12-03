const canvas = document.querySelector('#arena');
const context = canvas.getContext('2d');
const status = document.querySelector('#status');

let state;

function reset(seed = 1) {
  state = {
    seed: Number.isSafeInteger(seed) ? seed : 1,
    clockMs: 0,
    attacks: 0,
    cooldownUntil: 0,
    inputEvents: 0,
    lastAttackAt: null
  };
  render();
  return getState();
}

function step(input = {}) {
  if (Number.isFinite(input.advanceMs) && input.advanceMs >= 0) {
    state.clockMs += input.advanceMs;
  }
  if (input.attack === true) {
    // BUG (intentional): the cooldown deadline is written but never enforced.
    state.attacks += 1;
    state.lastAttackAt = state.clockMs;
    state.cooldownUntil = state.clockMs + 500;
  }
  render();
  return getState();
}

function getState() {
  return structuredClone(state);
}

function render() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#283444';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#f97316';
  context.beginPath();
  context.arc(320, 180, 34, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#f4f4f5';
  context.font = '20px system-ui';
  context.fillText('Attacks: ' + state.attacks, 24, 38);
  context.fillText('Cooldown: ' + Math.max(0, state.cooldownUntil - state.clockMs) + 'ms', 24, 68);
  status.textContent = 'Attacks: ' + state.attacks;
}

window.__NINJA_GAME__ = Object.freeze({ reset, step, getState });

window.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.repeat) return;
  event.preventDefault();
  state.inputEvents += 1;
  step({ attack: true, advanceMs: 100 });
  window.dispatchEvent(new CustomEvent('ninja:game-state', { detail: getState() }));
});

reset(17);
