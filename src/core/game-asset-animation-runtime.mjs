/**
 * Small deterministic sprite animator for generated project-local game assets.
 * This function is intentionally self-contained so the Operator can hand its
 * source to a project without introducing a runtime package dependency.
 */
/**
 * Project-defined animation states. Optional priority/terminal metadata controls
 * interruption; no genre-specific state ordering is imposed by the runtime.
 */
export function createGameSpriteAnimator({
  animations,
  initialState = 'idle',
  onFrame = null,
  onComplete = null
} = {}) {
  if (!animations || typeof animations !== 'object' || Array.isArray(animations)) {
    throw new Error('SPRITE_ANIMATIONS_REQUIRED');
  }
  const aliases = { run: 'walk', hurt: 'hit' };
  const priorities = { idle: 0, walk: 1, attack: 2, hit: 3, death: 4 };
  const normalized = Object.create(null);
  for (const [rawName, sequence] of Object.entries(animations)) {
    const name = aliases[rawName] || rawName;
    if (!sequence || !Array.isArray(sequence.frames) || sequence.frames.length < 1 ||
        sequence.frames.some(frame => !frame || typeof frame.src !== 'string' || !frame.src)) {
      throw new Error('SPRITE_ANIMATION_SEQUENCE_INVALID:' + rawName);
    }
    const fps = Number.isFinite(sequence.fps) ? sequence.fps : null;
    const frameDurationMs = Number.isFinite(sequence.frameDurationMs)
      ? sequence.frameDurationMs : fps ? 1000 / fps : 100;
    if (frameDurationMs <= 0 || frameDurationMs > 60000) {
      throw new Error('SPRITE_ANIMATION_TIMING_INVALID:' + rawName);
    }
    const pivot = sequence.pivot;
    if (pivot !== undefined && (!pivot || typeof pivot !== 'object' || Array.isArray(pivot) ||
        !Number.isFinite(pivot.x) || !Number.isFinite(pivot.y) ||
        pivot.x < 0 || pivot.x > 1 || pivot.y < 0 || pivot.y > 1)) {
      throw new Error('SPRITE_ANIMATION_PIVOT_INVALID:' + rawName);
    }
    normalized[name] = {
      frames: sequence.frames,
      frameDurationMs,
      loop: sequence.loop !== false,
      pivot: pivot === undefined ? null : { x: pivot.x, y: pivot.y }
    };
  }
  if (!Object.keys(normalized).length) throw new Error('SPRITE_ANIMATIONS_REQUIRED');
  const resolveState = value => aliases[value] || value;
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
    pivot: sequence().pivot
  });
  const notify = () => { if (typeof onFrame === 'function') onFrame(snapshot()); };
  function setState(nextState, options = {}) {
    nextState = resolveState(nextState);
    if (!normalized[nextState]) throw new Error('SPRITE_ANIMATION_STATE_UNKNOWN:' + nextState);
    if (nextState === state && options.restart !== true) return snapshot();
    if (state === 'death' && nextState !== 'death' && options.force !== true) return snapshot();
    if (priorities[nextState] !== undefined && priorities[state] !== undefined &&
        priorities[nextState] < priorities[state] && !finished && options.force !== true) return snapshot();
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
