/**
 * SIMULATED edge travel-time calculations:
 * - Free-flow time: t0 = (km / speedKmh) * 60 minutes
 * - Congested BPR time: t = t0 * (1 + alpha * x^beta), with x clamped to [minLoad, maxLoad]
 *   (default alpha = 0.15, beta = 4, clamp [0, 2]).
 */

import type { BprCostConfig, DirectedEdge, EdgeCostFn } from './types';

export const MINUTES_PER_DAY = 1440;

export const DEFAULT_BPR_COST_CONFIG: BprCostConfig = {
  bprAlpha: 0.15,
  bprBeta: 4,
  minLoad: 0,
  maxLoad: 2,
  baseLoad: 0.35,
  peakAddedLoad: 0.85,
  morningPeakMin: 510, // 08:30
  eveningPeakMin: 1050, // 17:30
  peakSpreadMin: 120,
};

/**
 * Computes free-flow edge travel time in minutes: km / speedKmh * 60.
 */
export function freeFlowTimeMinutes(km: number, speedKmh: number): number {
  if (!Number.isFinite(km) || km < 0) {
    throw new Error(`Invalid edge distance (km): ${km}`);
  }
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new Error(`Invalid edge speed (km/h): ${speedKmh}`);
  }
  return (km / speedKmh) * 60;
}

/**
 * Clamps load x (volume / capacity) to [minLoad, maxLoad].
 */
export function clampLoad(load: number, minLoad = 0, maxLoad = 2): number {
  if (!Number.isFinite(load)) {
    return minLoad;
  }
  return Math.min(maxLoad, Math.max(minLoad, load));
}

/**
 * Computes SIMULATED congested travel time in minutes via the BPR formula:
 * t = t0 * (1 + alpha * x^beta) where x is clamped to [minLoad, maxLoad].
 */
export function bprTravelTimeMinutes(
  freeFlowMin: number,
  load: number,
  bprAlpha = 0.15,
  bprBeta = 4,
  minLoad = 0,
  maxLoad = 2,
): number {
  const x = clampLoad(load, minLoad, maxLoad);
  return freeFlowMin * (1 + bprAlpha * Math.pow(x, bprBeta));
}

/**
 * Shortest wrap-around distance in minutes between two times of day on a 1440-minute clock.
 */
function circularTimeDiffMinutes(timeOfDayMin: number, targetMin: number): number {
  const diff = Math.abs(timeOfDayMin - targetMin) % MINUTES_PER_DAY;
  return Math.min(diff, MINUTES_PER_DAY - diff);
}

/**
 * Computes SIMULATED volume/capacity load ratio x(t) for a given departure time in minutes.
 * Uses smooth circular Gaussian peaks for morning and evening rush hours, clamped to [minLoad, maxLoad].
 */
export function simulatedLoadAtTime(departureTimeMinutes: number, config: BprCostConfig): number {
  const tod = ((departureTimeMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const spread = Math.max(1, config.peakSpreadMin);

  const dMorning = circularTimeDiffMinutes(tod, config.morningPeakMin);
  const dEvening = circularTimeDiffMinutes(tod, config.eveningPeakMin);

  const morningWave = Math.exp(-0.5 * Math.pow(dMorning / spread, 2));
  const eveningWave = Math.exp(-0.5 * Math.pow(dEvening / spread, 2));

  const rawLoad = config.baseLoad + config.peakAddedLoad * (morningWave + eveningWave);
  return clampLoad(rawLoad, config.minLoad, config.maxLoad);
}

/**
 * Builds the time-dependent SIMULATED BPR cost function cost(edge, departureTimeMinutes).
 */
export function createBprTimeCostFn(config: BprCostConfig = DEFAULT_BPR_COST_CONFIG): EdgeCostFn {
  return (edge: DirectedEdge, departureTimeMinutes: number): number => {
    const load = simulatedLoadAtTime(departureTimeMinutes, config);
    return bprTravelTimeMinutes(
      edge.freeFlowMin,
      load,
      config.bprAlpha,
      config.bprBeta,
      config.minLoad,
      config.maxLoad,
    );
  };
}
