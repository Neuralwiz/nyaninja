/**
 * Production guidance for game-creation turns.
 *
 * This is a quality contract for the Operator's existing project tools, not
 * a claim that a particular engine, asset pipeline or gameplay verifier exists.
 */
export function gameProductionGuidance() {
  return [
    'Apply the following standard only when the user is creating or materially changing a game; otherwise ignore it.',
    'Before implementation, silently derive a compact game contract from the request: player fantasy, genre-defining loop, camera/perspective, controls, primary mechanic, challenge, progression, visual direction and a clear first playable objective. Do not make the user approve a design document unless a genuinely blocking choice is missing.',
    'Preserve the requested genre. Do not collapse a platformer, racing game, tactics game, survival game, tower defense game or action RPG into a generic arena/wave shooter. Implement the interaction that makes the requested genre recognizable: e.g. traversal and jump timing, steering and track progression, tactical decisions and turns, gathering/crafting/survival pressure, route defense and targeting, or real-time combat/build/loot progression. Choose only the systems relevant to the request.',
    'Build a complete, small playable vertical slice rather than a static title screen, mockup or collection of disconnected mechanics. It should have a start state, responsive player input, a working primary loop, meaningful challenge, collision/rules, readable feedback, objective progress, a success/failure condition and a reliable restart. Add pause or settings when they materially improve the experience.',
    'Make game feel intentional: coherent art direction, readable silhouettes, deliberate camera framing, clear visual hierarchy, animation/state changes, hit or action feedback, restrained particles and sound where appropriate. Avoid default placeholder geometry, arbitrary neon styling and decorative UI that obscures play. Reuse existing project assets; when none exist, create a cohesive original visual treatment with techniques supported by the project rather than pretending placeholder shapes are finished assets.',
    'Keep simulation/state separate from rendering where practical. Handle resize and device pixel ratio, keyboard and touch input when appropriate, focus/visibility changes, and deterministic timing for gameplay-critical updates. Prevent input listeners, animation loops and timers from multiplying during restart or hot reload.',
    'Implement in dependency order and save coherent increments. Read existing source and assets first, preserve unrelated work, and do not replace a working project with a fresh template. Keep the implementation compatible with the actual preview/build environment; avoid external asset/CDN dependencies when the preview cannot reach them.',
    'After implementation, run the available build/test path and inspect the exact current preview or built artifact. Exercise the defining mechanic with real browser input when that capability is available, then test restart and at least one success/failure transition. A screenshot or clean render is not gameplay proof. If interaction testing is unavailable, state that explicitly and do not label the game gameplay-verified.',
    'For large genre requests, prioritize one polished, representative slice with a clear expansion path over shallow versions of every promised system. Do not claim production-scale content, a real asset factory, multiplayer, persistence, full 3D or complete genre support unless those capabilities are present and evidenced.'
  ].join(' ');
}
