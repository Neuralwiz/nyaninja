/**
 * Small deterministic sprite animator for generated project-local game assets.
 * State IDs are project-defined. Optional per-animation priority/terminal
 * metadata controls interruption; no genre-specific state ordering is imposed.
 */
const STATE_ID = /^[a-z][a-z0-9._-]{0,31}$/;

export function createGameSpriteAnimator({
  animations,
  initialState = 'idle',
  stateAliases = {},
  onFrame = null,
  onComplete = null
} = {}) {
  if (!animations || typeof animations !== 'object' || Array.isArray(animations)) {
    throw new Error('SPRITE_ANIMATIONS_REQUIRED');
  }
  if (!stateAliases || typeof stateAliases !== 'object' || Array.isArray(stateAliases) ||
      Object.keys(stateAliases).length > 32) {
    throw new Error('SPRITE_ANIMATION_ALIASES_INVALID');
  }

  const normalized = Object.create(null);
  for (const [name, sequence] of Object.entries(animations)) {
    if (!STATE_ID.test(name)) throw new Error('SPRITE_ANIMATION_STATE_INVALID:' + name);
    if (!sequence || typeof sequence !== 'object' || Array.isArray(sequence) ||
        !Array.isArray(sequence.frames) || sequence.frames.length < 1 ||
        sequence.frames.some(frame => !frame || typeof frame.src !== 'string' || !frame.src)) {
      throw new Error('SPRITE_ANIMATION_SEQUENCE_INVALID:' + name);
    }
    const fps = Number.isFinite(sequence.fps) ? sequence.fps : null;
    const frameDurationMs = Number.isFinite(sequence.frameDurationMs)
      ? sequence.frameDurationMs : fps ? 1000 / fps : 100;
    if (frameDurationMs <= 0 || frameDurationMs > 60000) {
      throw new Error('SPRITE_ANIMATION_TIMING_INVALID:' + name);
    }
    if (sequence.priority !== undefined &&
        (!Number.isFinite(sequence.priority) || sequence.priority < -1000 || sequence.priority > 1000)) {
      throw new Error('SPRITE_ANIMATION_PRIORITY_INVALID:' + name);
    }
    if (sequence.terminal !== undefined && typeof sequence.terminal !== 'boolean') {
      throw new Error('SPRITE_ANIMATION_TERMINAL_INVALID:' + name);
    }
    const pivot = sequence.pivot;
    if (pivot !== undefined && (!pivot || typeof pivot !== 'object' || Array.isArray(pivot) ||
        !Number.isFinite(pivot.x) || !Number.isFinite(pivot.y) ||
        pivot.x < 0 || pivot.x > 1 || pivot.y < 0 || pivot.y > 1)) {
      throw new Error('SPRITE_ANIMATION_PIVOT_INVALID:' + name);
    }
    normalized[name] = {
      frames: sequence.frames,
      frameDurationMs,
      loop: sequence.loop !== false,
      priority: sequence.priority ?? null,
      terminal: sequence.terminal === true,
      pivot: pivot === undefined ? null : { x: pivot.x, y: pivot.y }
    };
  }
  if (!Object.keys(normalized).length) throw new Error('SPRITE_ANIMATIONS_REQUIRED');

  const aliases = Object.create(null);
  for (const [alias, target] of Object.entries(stateAliases)) {
    if (!STATE_ID.test(alias) || !STATE_ID.test(target) ||
        Object.hasOwn(normalized, alias) || !Object.hasOwn(normalized, target)) {
      throw new Error('SPRITE_ANIMATION_ALIASES_INVALID');
    }
    aliases[alias] = target;
  }
  const resolveState = value => typeof value === 'string' ? (aliases[value] || value) : value;
  let state = resolveState(initialState);
  if (!normalized[state]) state = normalized.idle ? 'idle' : Object.keys(normalized)[0];

  let elapsedMs = 0;
  let frameIndex = 0;
  let finished = false;
  let completionSent = false;
  const sequence = () => normalized[state];
  const snapshot = () => ({
    state,
    frameIndex,
    frame: sequence().frames[frameIndex],
    elapsedMs,
    finished,
    frameCount: sequence().frames.length,
    pivot: sequence().pivot,
    priority: sequence().priority,
    terminal: sequence().terminal
  });
  const notify = () => { if (typeof onFrame === 'function') onFrame(snapshot()); };

  function setState(nextState, options = {}) {
    nextState = resolveState(nextState);
    if (!normalized[nextState]) throw new Error('SPRITE_ANIMATION_STATE_UNKNOWN:' + nextState);
    if (nextState === state && options.restart !== true) return snapshot();
    const currentPolicy = sequence();
    const nextPolicy = normalized[nextState];
    if (currentPolicy.terminal && nextState !== state && options.force !== true) return snapshot();
    if (currentPolicy.priority !== null && nextPolicy.priority !== null &&
        nextPolicy.priority < currentPolicy.priority && !finished && options.force !== true) return snapshot();
    state = nextState;
    elapsedMs = 0;
    frameIndex = 0;
    finished = false;
    completionSent = false;
    notify();
    return snapshot();
  }

  function update(deltaMs) {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new Error('SPRITE_DELTA_INVALID');
    if (deltaMs === 0 || finished) return snapshot();
    elapsedMs += deltaMs;
    const current = sequence();
    const totalDuration = current.frames.length * current.frameDurationMs;
    if (current.loop) {
      elapsedMs %= totalDuration;
      frameIndex = Math.floor(elapsedMs / current.frameDurationMs);
    } else if (elapsedMs >= totalDuration) {
      elapsedMs = totalDuration;
      frameIndex = current.frames.length - 1;
      finished = true;
      if (!completionSent) {
        completionSent = true;
        if (typeof onComplete === 'function') onComplete(snapshot());
      }
    } else {
      frameIndex = Math.floor(elapsedMs / current.frameDurationMs);
    }
    notify();
    return snapshot();
  }

  return {
    setState,
    update,
    getSnapshot: snapshot,
    getFrame: () => sequence().frames[frameIndex],
    hasState: value => Boolean(normalized[resolveState(value)]),
    states: () => Object.keys(normalized)
  };
}
