/**
 * Preserve the seven P0 baseline prompts for observation-efficiency comparison.
 * Live rounds, cost, latency and answer quality stay not_run until a real run
 * supplies them. Synthetic tests are not live measurements.
 */
import { composeObservationEfficiency } from './adaptive-observation.mjs';

export const P0_BASELINE_PROMPTS = Object.freeze([
  'Vad är NyaNinja?',
  'Hur fungerar NyaNinjas chat?',
  'Läs src/core/agent-loop.mjs',
  'Gör en djup analys av NyaNinjas arkitektur',
  'Kartlägg verktygsregistreringen i NyaNinja',
  'Jämför agent-loop.mjs och chat-policy.mjs',
  'Reparera felet i src/core/agent-loop.mjs'
]);

export function projectObservationEfficiencySuite({ receiptsByMessage = {}, liveByMessage = {} } = {}) {
  return Object.freeze(P0_BASELINE_PROMPTS.map(message => Object.freeze({
    message,
    efficiency: composeObservationEfficiency({
      receipts: receiptsByMessage[message] ?? [],
      live: liveByMessage[message] ?? null
    }),
    liveMeasurement: liveByMessage[message] ? 'supplied' : 'not_run'
  })));
}
