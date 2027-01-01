import { randomUUID } from 'node:crypto';

const validUsd = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1_000_000;

/**
 * Coordinates a Mission-wide spend ceiling with a durable project/category sub-limit.
 * The Mission ledger is the sole aggregate ceiling across paid capabilities. The
 * project ledger is a cumulative asset-only limit shared across Missions.
 */
export function createMissionAssetCostBudget({ missionBudget, projectBudget } = {}) {
  if (typeof missionBudget?.reserve !== 'function' || typeof missionBudget?.settle !== 'function' ||
      typeof projectBudget?.reserve !== 'function' || typeof projectBudget?.settle !== 'function') {
    throw new Error('MISSION_ASSET_COST_BUDGET_ADAPTER_INVALID');
  }

  const releaseMissionReservation = async reservationId => {
    const result = await missionBudget.settle({
      reservationId, actualMicroUsd: 0, costSource: 'estimate', outcome: 'failed'
    });
    if (result?.settled !== true && result?.duplicate !== true &&
        result?.reason !== 'MISSION_COST_RESERVATION_EXPIRED') {
      throw new Error('MISSION_COST_SETTLEMENT_UNAVAILABLE');
    }
    return result;
  };

  return Object.freeze({
    async reserve({ amountUsd } = {}) {
      if (!validUsd(amountUsd)) throw new Error('MISSION_ASSET_COST_RESERVATION_INVALID');
      const reservationId = randomUUID();
      const missionReservationId = randomUUID();
      const amountMicroUsd = Math.round(amountUsd * 1_000_000);
      const mission = await missionBudget.reserve({ reservationId: missionReservationId, amountMicroUsd });
      if (mission?.reserved !== true || mission?.duplicate === true) throw new Error('MISSION_COST_CEILING_EXCEEDED');

      let project;
      try {
        project = await projectBudget.reserve({ reservationId, amountUsd });
      } catch (error) {
        await releaseMissionReservation(missionReservationId);
        throw error;
      }
      if (project?.reserved !== true || project?.duplicate === true) {
        await releaseMissionReservation(missionReservationId);
        throw new Error(project?.reason || 'GAME_ASSET_BUDGET_EXHAUSTED');
      }
      return { reservationId, missionReservationId, amountUsd, amountMicroUsd, settled: false };
    },

    async settle({ reservation, usage = null, outcome = 'completed' } = {}) {
      if (!reservation || reservation.settled) return null;
      const reported = usage?.costUsd;
      const hasKnownCost = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0;
      const actualCostUsd = hasKnownCost ? reported : reservation.amountUsd;
      const actualMicroUsd = Math.max(0, Math.round(actualCostUsd * 1_000_000));
      const missionCostSource = hasKnownCost
        ? (usage?.costSource === 'provider' ? 'provider' : 'estimate')
        : 'conservative_estimate';
      const projectCostSource = hasKnownCost && usage?.costSource === 'provider'
        ? 'provider' : 'conservative_estimate';

      // Mission first: a retry after a partial settlement is safe because both stores
      // return duplicate=true for an already-settled reservation.
      const mission = await missionBudget.settle({
        reservationId: reservation.missionReservationId,
        actualMicroUsd, costSource: missionCostSource, outcome
      });
      if (mission?.settled !== true && mission?.duplicate !== true &&
          mission?.reason !== 'MISSION_COST_RESERVATION_EXPIRED') {
        throw new Error('MISSION_COST_SETTLEMENT_UNAVAILABLE');
      }
      const project = await projectBudget.settle({
        reservationId: reservation.reservationId,
        actualCostUsd, costSource: projectCostSource, outcome
      });
      if (project?.settled !== true && project?.duplicate !== true) {
        throw new Error('GAME_ASSET_BUDGET_SETTLEMENT_UNAVAILABLE');
      }
      reservation.settled = true;
      return { mission, project, actualCostUsd, actualMicroUsd, missionCostSource, projectCostSource };
    }
  });
}
