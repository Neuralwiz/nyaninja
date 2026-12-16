import { createHash } from 'node:crypto';
import { verifyWorldModel } from './world-model.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/;
const slug = value => String(value).toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';

/**
 * Convert one game-facing control into the existing, declarative WorldForge
 * scenario format. This creates a replayable experiment; it never mutates a model.
 */
export function createWorldPlayerActionScenario({
  model, controlId, value, tick = 0, actionId
} = {}) {
  if (!verifyWorldModel(model)) throw new Error('WORLDFORGE_PLAYER_ACTION_MODEL_INVALID');
  if (typeof controlId !== 'string' || controlId.length > 100 ||
      !Number.isInteger(tick) || tick < 0 || tick >= model.horizon) {
    throw new Error('WORLDFORGE_PLAYER_ACTION_INPUT_INVALID');
  }

  const controls = [
    ...model.nodes.filter(node => Object.keys(node.production).length).map(node => ({
      id: 'production-' + slug(node.id), eventKind: 'production_multiplier',
      targetId: node.id, min: 0, max: 2
    })),
    ...model.nodes.filter(node => Object.keys(node.demand).length).map(node => ({
      id: 'demand-' + slug(node.id), eventKind: 'demand_multiplier',
      targetId: node.id, min: 0, max: 2
    })),
    ...model.flows.map(flow => ({
      id: 'flow-' + slug(flow.id), eventKind: 'flow_disabled',
      targetId: flow.id, values: [false, true]
    }))
  ];
  const matches = controls.filter(control => control.id === controlId);
  if (matches.length !== 1) throw new Error('WORLDFORGE_PLAYER_ACTION_CONTROL_UNKNOWN_OR_AMBIGUOUS');
  const control = matches[0];
  if (control.eventKind === 'flow_disabled'
    ? typeof value !== 'boolean'
    : !Number.isFinite(value) || value < control.min || value > control.max) {
    throw new Error('WORLDFORGE_PLAYER_ACTION_VALUE_OUT_OF_RANGE');
  }

  const payload = {
    schema: 'nyaninja/worldforge-player-action/v1',
    modelDigest: model.digest,
    actionId: actionId ?? 'player-action-' + sha({ modelDigest: model.digest, controlId, value, tick }).slice(0, 24),
    controlId,
    event: {
      id: 'event-' + sha({ modelDigest: model.digest, controlId, value, tick }).slice(0, 24),
      tick, kind: control.eventKind, targetId: control.targetId, value
    },
    scenario: {
      id: 'player-action-scenario-' + sha({ modelDigest: model.digest, controlId, value, tick }).slice(0, 20),
      events: [{
        id: 'event-' + sha({ modelDigest: model.digest, controlId, value, tick }).slice(0, 24),
        tick, kind: control.eventKind, targetId: control.targetId, value
      }]
    },
    evidenceBoundary: {
      playerChoice: true, deterministicScenarioInput: true,
      realWorldValidated: false, independentVerification: false
    },
    authority: {
      worldModelMutation: false, externalEffects: false, executionAuthority: 'none'
    }
  };
  if (!ID.test(payload.actionId)) throw new Error('WORLDFORGE_PLAYER_ACTION_ID_INVALID');
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldPlayerActionScenario(action, model) {
  if (!verifyWorldModel(model) || !action || action.schema !== 'nyaninja/worldforge-player-action/v1' ||
      action.modelDigest !== model.digest || !ID.test(action.actionId ?? '') ||
      !action.scenario || action.scenario.events?.length !== 1 ||
      action.scenario.events[0]?.id !== action.event?.id ||
      action.scenario.events[0]?.tick !== action.event?.tick ||
      action.scenario.events[0]?.kind !== action.event?.kind ||
      action.scenario.events[0]?.targetId !== action.event?.targetId ||
      action.scenario.events[0]?.value !== action.event?.value ||
      action.authority?.worldModelMutation !== false || action.authority?.externalEffects !== false ||
      action.authority?.executionAuthority !== 'none') return false;
  const { digest, journalReceipt: _journalReceipt, ...payload } = action;
  return digest === sha(payload);
}
