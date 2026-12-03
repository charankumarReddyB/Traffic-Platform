/**
 * Pure TypeScript Monte Carlo Experiment Engine: "Partial and stale information"
 *
 * Over paired Monte Carlo trials (default 150 trials, fixed seed shown on screen):
 * - Draws random origin-destination pairs and random SIMULATED traffic incidents.
 * - Measures extra travel time (regret, in seconds) when a router only observes K roads
 *   (K = 5, 15, 40, all) and sensor readings are up to N minutes old (N = 1, 5, 10, 30).
 * - Compares two sensor-placement strategies with the exact same K:
 *     1) Busiest roads (top K roads by SIMULATED baseline load / centrality)
 *     2) Random roads (K uniformly random roads)
 * - Reports regret in seconds with 95% bootstrap confidence intervals and the paired
 *   difference (Random - Busiest) with its 95% bootstrap CI.
 * - Strictly claims one strategy is better ONLY if the 95% CI for the paired difference
 *   excludes zero.
 *
 * Contains NO UI or framework imports. All data is SIMULATED.
 */

import { bprTravelTimeMinutes, clampLoad, DEFAULT_BPR_COST_CONFIG } from './cost';
import {
  createPredictedCostFn,
  type TrainedPredictionModel,
} from './predict';
import {
  createDistanceCostFn,
  scorePathTravelTimeMinutes,
} from './routeComparison';
import {
  runAStar,
  straightLineHeuristicKm,
  straightLineHeuristicMinutes,
} from './router';
import { escapeCsvCell } from './scenarios';
import {
  computeRoadImportances,
  createTrafficCostFn,
  dailyTrafficPattern,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  isWeekendDay,
  seededRoadNoise,
} from './trafficModel';
import type {
  BprCostConfig,
  DayOfWeek,
  DirectedEdge,
  EdgeCostFn,
  RoadNetwork,
  TrafficModelConfig,
} from './types';

export type ObservedKSetting = 5 | 15 | 40 | 'all';
export type StalenessMinutes = 1 | 5 | 10 | 30;
export type MonitoringStrategy = 'busiest' | 'random';

export const EXPERIMENT_K_VALUES: readonly ObservedKSetting[] = [5, 15, 40, 'all'];
export const EXPERIMENT_N_VALUES: readonly StalenessMinutes[] = [1, 5, 10, 30];

export interface ExperimentConfig {
  /** Fixed seed for repeatable Monte Carlo trials and bootstrap resampling. */
  seed: number;
  /** Number of paired Monte Carlo trials (default 150). */
  trials: number;
  /** Fraction of roads receiving a random SIMULATED congestion incident per trial (e.g. 0.12 = 12%). */
  incidentFraction: number;
  /** Minimum incident load (volume/capacity, default 1.5). */
  incidentLoadMin: number;
  /** Maximum incident load (volume/capacity, default 2.0). */
  incidentLoadMax: number;
  /** Maximum incident onset age in minutes (incidents begin Uniform(0, maxIncidentAgeMin) before departure). */
  maxIncidentAgeMin: number;
  /** Number of bootstrap resamples for 95% confidence intervals (default 1000). */
  bootstrapResamples: number;
}

export const DEFAULT_EXPERIMENT_CONFIG: ExperimentConfig = {
  seed: 2026,
  trials: 150,
  incidentFraction: 0.12,
  incidentLoadMin: 1.5,
  incidentLoadMax: 2.0,
  maxIncidentAgeMin: 30,
  bootstrapResamples: 1000,
};

export type RoutingMethodId = 'distance-only' | 'sim-traffic-aware' | 'ai-predicted';

export interface RoutingEvalConfig {
  /** Fixed seed shown on screen for reproducible 150-trip paired sampling. */
  seed: number;
  /** Number of paired random trips (default 150). */
  trials: number;
  /** Bootstrap resamples for 95% confidence intervals (default 1000). */
  bootstrapResamples: number;
}

export const DEFAULT_ROUTING_EVAL_CONFIG: RoutingEvalConfig = {
  seed: 2026,
  trials: 150,
  bootstrapResamples: 1000,
};

export interface BootstrapCiStat {
  mean: number;
  ciLow: number;
  ciHigh: number;
  median: number;
  sampleCount: number;
}

export interface RoutingMethodSummary {
  id: RoutingMethodId;
  label: string;
  meanMinutes: BootstrapCiStat;
}

export interface RoutingPairedDifference {
  id: string;
  label: string;
  methodALabel: string;
  methodBLabel: string;
  /** Paired difference (methodA - methodB) in minutes. Positive => methodB faster than methodA. */
  diffMinutes: BootstrapCiStat;
  /** Strict verdict: only claims a method is better when the 95% CI excludes zero. */
  betterMethod: 'methodA' | 'methodB' | 'inconclusive';
  ciExcludesZero: boolean;
  verdictText: string;
}

export interface PairedRoutingEvaluationResult {
  config: RoutingEvalConfig;
  completedTrials: number;
  durationMs: number;
  methods: [RoutingMethodSummary, RoutingMethodSummary, RoutingMethodSummary];
  pairedDifferences: [
    RoutingPairedDifference,
    RoutingPairedDifference,
    RoutingPairedDifference,
  ];
  /** Count of trials where AI-predicted route differed from Distance-only. */
  aiDiffersFromDistanceCount: number;
  /** Count of trials where Simulated-traffic-aware differed from Distance-only. */
  simDiffersFromDistanceCount: number;
}

export type PairedVerdict = 'busiest-better' | 'random-better' | 'inconclusive';

export interface ExperimentCellResult {
  k: ObservedKSetting;
  effectiveK: number;
  stalenessMin: StalenessMinutes;
  busiestRegretSec: BootstrapCiStat;
  randomRegretSec: BootstrapCiStat;
  /**
   * Paired difference = (Random regret - Busiest regret) in seconds.
   * Positive values mean Busiest had lower regret than Random.
   */
  pairedDiffRandomMinusBusiestSec: BootstrapCiStat;
  verdict: PairedVerdict;
  verdictText: string;
}

export interface ExperimentKStrategySummary {
  k: ObservedKSetting;
  effectiveK: number;
  busiestMeanRegretSec: BootstrapCiStat;
  randomMeanRegretSec: BootstrapCiStat;
  pairedDiffRandomMinusBusiestSec: BootstrapCiStat;
  verdict: PairedVerdict;
  verdictText: string;
}

export interface FreshAllRoadsCheckResult {
  completedTrials: number;
  maxRegretSec: number;
  meanRegretSec: number;
  allZero: boolean;
}

export interface PartialStaleExperimentResult {
  config: ExperimentConfig;
  totalRoads: number;
  completedTrials: number;
  incidentsPerTrial: number;
  durationMs: number;
  cells: ExperimentCellResult[];
  summaryByK: ExperimentKStrategySummary[];
  /** Aggregate paired comparison averaged over all partial-K cells (K < totalRoads) and all N. */
  overallPartialKComparison: {
    partialCellCount: number;
    busiestMeanRegretSec: BootstrapCiStat;
    randomMeanRegretSec: BootstrapCiStat;
    pairedDiffRandomMinusBusiestSec: BootstrapCiStat;
    verdict: PairedVerdict;
    verdictText: string;
  };
  /** Baseline invariant verification: observing all roads with 0-min staleness yields zero regret. */
  freshAllRoadsCheck: FreshAllRoadsCheckResult;
  /** Minimum individual trial regret observed across all cells and strategies (invariant: >= 0). */
  minObservedTrialRegretSec: number;
}

/** Deterministic seeded PRNG (Mulberry32). */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Computes mean, median, and deterministic 95% percentile bootstrap confidence interval.
 */
export function computeBootstrapCi(
  samples: readonly number[],
  resamples = 1000,
  seed = 1337,
): BootstrapCiStat {
  const n = samples.length;
  if (n === 0) {
    return { mean: 0, ciLow: 0, ciHigh: 0, median: 0, sampleCount: 0 };
  }

  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += samples[i];
  }
  const mean = sum / n;

  const sortedSamples = [...samples].sort((a, b) => a - b);
  const median =
    n % 2 === 1
      ? sortedSamples[(n - 1) / 2]
      : (sortedSamples[n / 2 - 1] + sortedSamples[n / 2]) / 2;

  // Fast path if all samples are identical (e.g., K = all paired difference = 0)
  if (sortedSamples[0] === sortedSamples[n - 1]) {
    return { mean, ciLow: mean, ciHigh: mean, median, sampleCount: n };
  }

  const B = Math.max(100, Math.round(resamples));
  const rng = createMulberry32(seed);
  const bootMeans = new Float64Array(B);

  for (let b = 0; b < B; b++) {
    let bSum = 0;
    for (let i = 0; i < n; i++) {
      bSum += samples[Math.floor(rng() * n)];
    }
    bootMeans[b] = bSum / n;
  }

  bootMeans.sort();
  const lowIdx = Math.max(0, Math.floor(0.025 * (B - 1)));
  const highIdx = Math.min(B - 1, Math.ceil(0.975 * (B - 1)));

  return {
    mean,
    ciLow: bootMeans[lowIdx],
    ciHigh: bootMeans[highIdx],
    median,
    sampleCount: n,
  };
}

/**
 * Strict evidence verdict: only claims one strategy is better when the 95% CI
 * for (Random - Busiest) excludes zero.
 */
export function evaluatePairedVerdict(diffCi: BootstrapCiStat): {
  verdict: PairedVerdict;
  verdictText: string;
} {
  const EPS = 1e-9;
  if (diffCi.ciLow > EPS) {
    return {
      verdict: 'busiest-better',
      verdictText: `Busiest roads better by ${diffCi.mean.toFixed(1)} s (95% CI [${diffCi.ciLow.toFixed(1)}, ${diffCi.ciHigh.toFixed(1)}] s excludes 0)`,
    };
  }
  if (diffCi.ciHigh < -EPS) {
    return {
      verdict: 'random-better',
      verdictText: `Random roads better by ${Math.abs(diffCi.mean).toFixed(1)} s (95% CI [${diffCi.ciLow.toFixed(1)}, ${diffCi.ciHigh.toFixed(1)}] s excludes 0)`,
    };
  }
  return {
    verdict: 'inconclusive',
    verdictText: `No statistically clear winner (95% CI [${diffCi.ciLow.toFixed(1)}, ${diffCi.ciHigh.toFixed(1)}] s includes 0)`,
  };
}

function evaluateRoutingPairVerdict(
  methodALabel: string,
  methodBLabel: string,
  diffCi: BootstrapCiStat,
): {
  betterMethod: 'methodA' | 'methodB' | 'inconclusive';
  ciExcludesZero: boolean;
  verdictText: string;
} {
  // diff = methodA - methodB; lower travel minutes is better.
  const EPS = 1e-9;
  if (diffCi.ciLow > EPS) {
    return {
      betterMethod: 'methodB',
      ciExcludesZero: true,
      verdictText: `${methodBLabel} is faster by ${diffCi.mean.toFixed(3)} min (95% CI [${diffCi.ciLow.toFixed(3)}, ${diffCi.ciHigh.toFixed(3)}] min excludes 0)`,
    };
  }
  if (diffCi.ciHigh < -EPS) {
    return {
      betterMethod: 'methodA',
      ciExcludesZero: true,
      verdictText: `${methodALabel} is faster by ${Math.abs(diffCi.mean).toFixed(3)} min (95% CI [${diffCi.ciLow.toFixed(3)}, ${diffCi.ciHigh.toFixed(3)}] min excludes 0)`,
    };
  }
  return {
    betterMethod: 'inconclusive',
    ciExcludesZero: false,
    verdictText: `Neither method is better: 95% CI [${diffCi.ciLow.toFixed(3)}, ${diffCi.ciHigh.toFixed(3)}] min includes 0`,
  };
}

function sameNodeIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, idx) => id === b[idx]);
}

interface RunnerProgressState {
  completedTrials: number;
  done: boolean;
}

function createPairedRoutingEvaluationRunner(
  network: RoadNetwork,
  trainedModel: TrainedPredictionModel,
  config: RoutingEvalConfig = DEFAULT_ROUTING_EVAL_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): {
  targetTrials: number;
  stepBatch: (maxBatchSize: number) => RunnerProgressState;
  finalize: () => PairedRoutingEvaluationResult;
} {
  const startMs = nowMs();
  const totalNodes = network.nodeIds.length;
  const totalRoads = network.undirectedEdges.length;
  const targetTrials = Math.max(5, Math.round(config.trials));

  const distSamples: number[] = [];
  const simSamples: number[] = [];
  const aiSamples: number[] = [];

  const diffDistMinusSim: number[] = [];
  const diffDistMinusAi: number[] = [];
  const diffSimMinusAi: number[] = [];

  let aiDiffersFromDistanceCount = 0;
  let simDiffersFromDistanceCount = 0;

  const distCostFn = createDistanceCostFn();
  const simCostByDay = ([0, 1, 2, 3, 4, 5, 6] as DayOfWeek[]).map((day) =>
    createTrafficCostFn(network, trafficConfig, bprConfig, day),
  );
  const aiCostByDay = ([0, 1, 2, 3, 4, 5, 6] as DayOfWeek[]).map((day) =>
    createPredictedCostFn(trainedModel, bprConfig, day),
  );

  const rng = createMulberry32(config.seed);
  let completedTrials = 0;
  let attempts = 0;
  const maxAttempts = targetTrials * 8;

  const isDone = (): boolean =>
    completedTrials >= targetTrials ||
    attempts >= maxAttempts ||
    totalNodes < 2 ||
    totalRoads <= 0;

  const stepBatch = (maxBatchSize: number): RunnerProgressState => {
    let batchCount = 0;
    while (!isDone() && batchCount < maxBatchSize) {
      attempts++;

      const originIdx = Math.floor(rng() * totalNodes);
      let destIdx = Math.floor(rng() * (totalNodes - 1));
      if (destIdx >= originIdx) destIdx++;
      const originId = network.nodeIds[originIdx];
      const destId = network.nodeIds[destIdx];

      const departureTimeMin = 360 + Math.floor(rng() * 900); // 06:00–21:00
      const dayOfWeek = Math.floor(rng() * 7) as DayOfWeek;

      const simCostFn = simCostByDay[dayOfWeek];
      const aiCostFn = aiCostByDay[dayOfWeek];

      const rDist = runAStar(
        network,
        originId,
        destId,
        distCostFn,
        0,
        straightLineHeuristicKm,
      );
      if (!rDist.ok) {
        continue;
      }

      const rSim = runAStar(
        network,
        originId,
        destId,
        simCostFn,
        departureTimeMin,
        straightLineHeuristicMinutes,
      );
      const rAi = runAStar(
        network,
        originId,
        destId,
        aiCostFn,
        departureTimeMin,
        straightLineHeuristicMinutes,
      );

      if (!rSim.ok || !rAi.ok) {
        continue;
      }

      // Score all 3 paths under the same SIMULATED traffic model
      const distMinutes = scorePathTravelTimeMinutes(rDist.pathEdges, simCostFn, departureTimeMin);
      const simMinutes = scorePathTravelTimeMinutes(rSim.pathEdges, simCostFn, departureTimeMin);
      const aiMinutes = scorePathTravelTimeMinutes(rAi.pathEdges, simCostFn, departureTimeMin);

      if (!Number.isFinite(distMinutes) || !Number.isFinite(simMinutes) || !Number.isFinite(aiMinutes)) {
        continue;
      }

      distSamples.push(distMinutes);
      simSamples.push(simMinutes);
      aiSamples.push(aiMinutes);

      diffDistMinusSim.push(distMinutes - simMinutes);
      diffDistMinusAi.push(distMinutes - aiMinutes);
      diffSimMinusAi.push(simMinutes - aiMinutes);

      if (!sameNodeIds(rAi.pathNodeIds, rDist.pathNodeIds)) {
        aiDiffersFromDistanceCount++;
      }
      if (!sameNodeIds(rSim.pathNodeIds, rDist.pathNodeIds)) {
        simDiffersFromDistanceCount++;
      }

      completedTrials++;
      batchCount++;
    }

    return { completedTrials, done: isDone() };
  };

  const finalize = (): PairedRoutingEvaluationResult => {
    const distCi = computeBootstrapCi(distSamples, config.bootstrapResamples, config.seed + 101);
    const simCi = computeBootstrapCi(simSamples, config.bootstrapResamples, config.seed + 202);
    const aiCi = computeBootstrapCi(aiSamples, config.bootstrapResamples, config.seed + 303);

    const labelDist = 'Distance-Only';
    const labelSim = 'Simulated-Traffic-Aware';
    const labelAi = 'AI-Predicted';

    const d1Ci = computeBootstrapCi(diffDistMinusSim, config.bootstrapResamples, config.seed + 404);
    const v1 = evaluateRoutingPairVerdict(labelDist, labelSim, d1Ci);

    const d2Ci = computeBootstrapCi(diffDistMinusAi, config.bootstrapResamples, config.seed + 505);
    const v2 = evaluateRoutingPairVerdict(labelDist, labelAi, d2Ci);

    const d3Ci = computeBootstrapCi(diffSimMinusAi, config.bootstrapResamples, config.seed + 606);
    const v3 = evaluateRoutingPairVerdict(labelSim, labelAi, d3Ci);

    return {
      config,
      completedTrials,
      durationMs: nowMs() - startMs,
      methods: [
        { id: 'distance-only', label: labelDist, meanMinutes: distCi },
        { id: 'sim-traffic-aware', label: labelSim, meanMinutes: simCi },
        { id: 'ai-predicted', label: labelAi, meanMinutes: aiCi },
      ],
      pairedDifferences: [
        {
          id: 'dist-minus-sim',
          label: `${labelDist} − ${labelSim}`,
          methodALabel: labelDist,
          methodBLabel: labelSim,
          diffMinutes: d1Ci,
          ...v1,
        },
        {
          id: 'dist-minus-ai',
          label: `${labelDist} − ${labelAi}`,
          methodALabel: labelDist,
          methodBLabel: labelAi,
          diffMinutes: d2Ci,
          ...v2,
        },
        {
          id: 'sim-minus-ai',
          label: `${labelSim} − ${labelAi}`,
          methodALabel: labelSim,
          methodBLabel: labelAi,
          diffMinutes: d3Ci,
          ...v3,
        },
      ],
      aiDiffersFromDistanceCount,
      simDiffersFromDistanceCount,
    };
  };

  return { targetTrials, stepBatch, finalize };
}

/**
 * Synchronous paired routing evaluation (exact same logic as async runner).
 */
export function runPairedRoutingEvaluationSync(
  network: RoadNetwork,
  trainedModel: TrainedPredictionModel,
  config: RoutingEvalConfig = DEFAULT_ROUTING_EVAL_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): PairedRoutingEvaluationResult {
  const runner = createPairedRoutingEvaluationRunner(
    network,
    trainedModel,
    config,
    trafficConfig,
    bprConfig,
  );
  while (!runner.stepBatch(runner.targetTrials).done) {
    // Runs synchronously to completion
  }
  return runner.finalize();
}

/**
 * Evaluates Distance-only, Simulated-traffic-aware, and AI-predicted routing across
 * 150 paired random trips (fixed seed) under one shared ground-truth SIMULATED traffic scorer.
 * Claims a method is better ONLY if the 95% bootstrap CI for the paired difference excludes 0.
 */
export async function runPairedRoutingEvaluationAsync(
  network: RoadNetwork,
  trainedModel: TrainedPredictionModel,
  config: RoutingEvalConfig = DEFAULT_ROUTING_EVAL_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  onProgress?: (completedTrials: number, totalTrials: number) => void,
  shouldCancel?: () => boolean,
): Promise<PairedRoutingEvaluationResult | null> {
  const runner = createPairedRoutingEvaluationRunner(
    network,
    trainedModel,
    config,
    trafficConfig,
    bprConfig,
  );
  const CHUNK_SIZE = 15;

  while (true) {
    if (shouldCancel && shouldCancel()) {
      return null;
    }
    const status = runner.stepBatch(CHUNK_SIZE);
    if (onProgress) {
      onProgress(status.completedTrials, runner.targetTrials);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (status.done) {
      break;
    }
  }

  return runner.finalize();
}

/**
 * Exports paired routing evaluation summary and paired differences to a SIMULATED CSV string.
 */
export function exportRoutingEvaluationToCsv(result: PairedRoutingEvaluationResult): string {
  const lines: string[] = [];
  lines.push(
    [
      'Data Label',
      'Section',
      'Item',
      'Seed',
      'Paired Trips',
      'Mean (min)',
      '95% CI Low (min)',
      '95% CI High (min)',
      'Median (min)',
      'CI Excludes Zero',
      'Verdict',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  for (const m of result.methods) {
    lines.push(
      [
        'SIMULATED',
        'Method Mean',
        m.label,
        result.config.seed,
        result.completedTrials,
        m.meanMinutes.mean.toFixed(4),
        m.meanMinutes.ciLow.toFixed(4),
        m.meanMinutes.ciHigh.toFixed(4),
        m.meanMinutes.median.toFixed(4),
        'N/A',
        'Method average travel time under shared SIMULATED traffic',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  for (const d of result.pairedDifferences) {
    lines.push(
      [
        'SIMULATED',
        'Paired Difference',
        d.label,
        result.config.seed,
        result.completedTrials,
        d.diffMinutes.mean.toFixed(4),
        d.diffMinutes.ciLow.toFixed(4),
        d.diffMinutes.ciHigh.toFixed(4),
        d.diffMinutes.median.toFixed(4),
        d.ciExcludesZero ? 'YES' : 'NO',
        d.verdictText,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}

function arrayLookupCostFn(edgeTimes: Float64Array): EdgeCostFn {
  return (edge: DirectedEdge): number => edgeTimes[edge.undirectedIndex];
}

function scoreEdgesWithArray(edges: readonly DirectedEdge[], edgeTimes: Float64Array): number {
  let total = 0;
  for (let i = 0; i < edges.length; i++) {
    total += edgeTimes[edges[i].undirectedIndex];
  }
  return total;
}

function createPartialStaleRunner(
  network: RoadNetwork,
  config: ExperimentConfig = DEFAULT_EXPERIMENT_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): {
  targetTrials: number;
  stepBatch: (maxBatchSize: number) => RunnerProgressState;
  finalize: () => PartialStaleExperimentResult;
} {
  const startMs = nowMs();
  const totalRoads = network.undirectedEdges.length;
  const totalNodes = network.nodeIds.length;
  const targetTrials = Math.max(10, Math.round(config.trials));

  const incidentsPerTrial =
    totalRoads === 0
      ? 0
      : Math.min(
          totalRoads,
          Math.max(3, Math.round(totalRoads * Math.max(0.01, Math.min(0.6, config.incidentFraction)))),
        );

  const importances = computeRoadImportances(network, trafficConfig);
  const freeFlowArr = new Float64Array(totalRoads);
  for (let e = 0; e < totalRoads; e++) {
    freeFlowArr[e] = network.undirectedEdges[e].freeFlowMin;
  }

  // Prepare per-cell regret storage: cellIndex = kIdx * 4 + nIdx
  const numCells = EXPERIMENT_K_VALUES.length * EXPERIMENT_N_VALUES.length;
  const busiestRegrets: number[][] = Array.from({ length: numCells }, () => []);
  const randomRegrets: number[][] = Array.from({ length: numCells }, () => []);
  const pairedDiffs: number[][] = Array.from({ length: numCells }, () => []);
  const freshAllRegrets: number[] = [];
  let minObservedTrialRegretSec = Infinity;

  // Reusable per-trial buffers to minimize GC pressure
  const baseLoadAtDep = new Float64Array(totalRoads);
  const baseTimeAtDep = new Float64Array(totalRoads);
  const trueTimeAtDep = new Float64Array(totalRoads);
  const incidentLoad = new Float64Array(totalRoads);
  const incidentOnsetAge = new Float64Array(totalRoads);
  const ageUniform = new Float64Array(totalRoads);
  const perceivedTime = new Float64Array(totalRoads);

  // Road index list for sorting busiest roads & shuffling random roads
  const roadIndices = new Int32Array(totalRoads);
  for (let e = 0; e < totalRoads; e++) {
    roadIndices[e] = e;
  }

  // Scratch array for sorting roads by baseline load
  const sortedByBusy = Array.from({ length: totalRoads }, (_, i) => i);
  const randomOrder = new Int32Array(totalRoads);
  const observedMask = new Uint8Array(totalRoads);

  const rng = createMulberry32(config.seed);

  let completedTrials = 0;
  let attempts = 0;
  const maxAttempts = targetTrials * 8;

  const isDone = (): boolean =>
    completedTrials >= targetTrials ||
    attempts >= maxAttempts ||
    totalNodes < 2 ||
    totalRoads <= 0;

  const stepBatch = (maxBatchSize: number): RunnerProgressState => {
    let batchCount = 0;
    while (!isDone() && batchCount < maxBatchSize) {
      attempts++;

      // 1. Sample random OD pair
      const originIdx = Math.floor(rng() * totalNodes);
      let destIdx = Math.floor(rng() * (totalNodes - 1));
      if (destIdx >= originIdx) destIdx++;
      const originId = network.nodeIds[originIdx];
      const destId = network.nodeIds[destIdx];

      // 2. Sample departure time (06:00–21:00 active urban hours) and day of week
      const departureTimeMin = 360 + Math.floor(rng() * 900); // 06:00 to 21:00
      const dayOfWeek = Math.floor(rng() * 7) as DayOfWeek;
      const weekendMult = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;
      const depDaily = dailyTrafficPattern(departureTimeMin, trafficConfig);

      // 3. Compute baseline loads & times, and reset incident arrays
      incidentLoad.fill(-1);
      incidentOnsetAge.fill(-1);

      for (let e = 0; e < totalRoads; e++) {
        const noise = seededRoadNoise(
          trafficConfig.seed,
          dayOfWeek,
          e,
          trafficConfig.noiseAmplitude,
        );
        const bLoad = clampLoad(
          importances[e] * depDaily * weekendMult + noise,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
        baseLoadAtDep[e] = bLoad;
        const bTime = bprTravelTimeMinutes(
          freeFlowArr[e],
          bLoad,
          bprConfig.bprAlpha,
          bprConfig.bprBeta,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
        baseTimeAtDep[e] = bTime;
        trueTimeAtDep[e] = bTime;
        ageUniform[e] = rng();
        randomOrder[e] = e;
      }

      // 4. Fisher-Yates shuffle for paired random incidents & paired random sensor order
      for (let i = totalRoads - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = randomOrder[i];
        randomOrder[i] = randomOrder[j];
        randomOrder[j] = tmp;
      }

      // Assign random SIMULATED incidents to the first `incidentsPerTrial` shuffled roads
      const incSpan = Math.max(0, config.incidentLoadMax - config.incidentLoadMin);
      for (let m = 0; m < incidentsPerTrial; m++) {
        const e = randomOrder[m];
        const incL = clampLoad(
          config.incidentLoadMin + rng() * incSpan,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
        incidentLoad[e] = incL;
        incidentOnsetAge[e] = rng() * Math.max(1, config.maxIncidentAgeMin);
        trueTimeAtDep[e] = bprTravelTimeMinutes(
          freeFlowArr[e],
          incL,
          bprConfig.bprAlpha,
          bprConfig.bprBeta,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
      }

      // 5. Solve oracle optimal route under true SIMULATED conditions
      const trueCostFn = arrayLookupCostFn(trueTimeAtDep);
      const oracleRoute = runAStar(
        network,
        originId,
        destId,
        trueCostFn,
        departureTimeMin,
        straightLineHeuristicMinutes,
      );

      if (!oracleRoute.ok) {
        // Disconnected pair — resample another OD pair
        continue;
      }
      const oracleMin = scoreEdgesWithArray(oracleRoute.pathEdges, trueTimeAtDep);

      // 5b. Verify fresh-data baseline check (K = all, staleness N = 0 -> perceived === trueTimeAtDep)
      for (let e = 0; e < totalRoads; e++) {
        perceivedTime[e] = trueTimeAtDep[e];
      }
      const freshChosen = runAStar(
        network,
        originId,
        destId,
        arrayLookupCostFn(perceivedTime),
        departureTimeMin,
        straightLineHeuristicMinutes,
      );
      const freshActualMin = freshChosen.ok
        ? scoreEdgesWithArray(freshChosen.pathEdges, trueTimeAtDep)
        : oracleMin;
      const freshRegret = Math.max(0, (freshActualMin - oracleMin) * 60);
      freshAllRegrets.push(freshRegret < 1e-9 ? 0 : freshRegret);

      // 6. Rank roads for "Busiest roads" strategy (descending baseline load)
      sortedByBusy.sort((a, b) => baseLoadAtDep[b] - baseLoadAtDep[a]);

      // Independent Fisher-Yates shuffle for "Random roads" sensor placement (uncorrelated with incidents!)
      for (let i = totalRoads - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = randomOrder[i];
        randomOrder[i] = randomOrder[j];
        randomOrder[j] = tmp;
      }

      // 7. Evaluate every (K, N) cell for both Busiest and Random strategies (strictly paired!)
      for (let kIdx = 0; kIdx < EXPERIMENT_K_VALUES.length; kIdx++) {
        const kSetting = EXPERIMENT_K_VALUES[kIdx];
        const effK = kSetting === 'all' ? totalRoads : Math.min(kSetting, totalRoads);
        const observesAll = effK >= totalRoads;

        for (let nIdx = 0; nIdx < EXPERIMENT_N_VALUES.length; nIdx++) {
          const stalenessN = EXPERIMENT_N_VALUES[nIdx];
          const cellIdx = kIdx * EXPERIMENT_N_VALUES.length + nIdx;

          // Evaluate a single strategy's regret in seconds
          const evaluateStrategy = (useBusiest: boolean): number => {
            observedMask.fill(0);
            if (observesAll) {
              observedMask.fill(1);
            } else if (useBusiest) {
              for (let j = 0; j < effK; j++) {
                observedMask[sortedByBusy[j]] = 1;
              }
            } else {
              for (let j = 0; j < effK; j++) {
                observedMask[randomOrder[j]] = 1;
              }
            }

            for (let e = 0; e < totalRoads; e++) {
              if (observedMask[e] === 0) {
                // Unobserved road: router only knows un-incidented baseline load
                perceivedTime[e] = baseTimeAtDep[e];
                continue;
              }

              // Observed road: reading is ageMin = ageUniform[e] * N minutes old
              const ageMin = ageUniform[e] * stalenessN;
              if (ageMin === 0) {
                perceivedTime[e] = trueTimeAtDep[e];
              } else if (incidentLoad[e] >= 0 && ageMin <= incidentOnsetAge[e]) {
                // Sensor reading occurred after incident onset -> router sees incident
                perceivedTime[e] = trueTimeAtDep[e];
              } else {
                // Either no incident, or reading is stale (older than incident onset)
                const obsTimeMin = departureTimeMin - ageMin;
                const obsDaily = dailyTrafficPattern(obsTimeMin, trafficConfig);
                const noise = seededRoadNoise(
                  trafficConfig.seed,
                  dayOfWeek,
                  e,
                  trafficConfig.noiseAmplitude,
                );
                const staleLoad = clampLoad(
                  importances[e] * obsDaily * weekendMult + noise,
                  bprConfig.minLoad,
                  bprConfig.maxLoad,
                );
                perceivedTime[e] = bprTravelTimeMinutes(
                  freeFlowArr[e],
                  staleLoad,
                  bprConfig.bprAlpha,
                  bprConfig.bprBeta,
                  bprConfig.minLoad,
                  bprConfig.maxLoad,
                );
              }
            }

            const perceivedCostFn = arrayLookupCostFn(perceivedTime);
            const chosen = runAStar(
              network,
              originId,
              destId,
              perceivedCostFn,
              departureTimeMin,
              straightLineHeuristicMinutes,
            );
            if (!chosen.ok) {
              return 0;
            }
            const actualMin = scoreEdgesWithArray(chosen.pathEdges, trueTimeAtDep);
            const regretSec = Math.max(0, (actualMin - oracleMin) * 60);
            return regretSec < 1e-12 ? 0 : regretSec;
          };

          const busiestSec = evaluateStrategy(true);
          const randomSec = observesAll ? busiestSec : evaluateStrategy(false);

          if (busiestSec < minObservedTrialRegretSec) minObservedTrialRegretSec = busiestSec;
          if (randomSec < minObservedTrialRegretSec) minObservedTrialRegretSec = randomSec;

          busiestRegrets[cellIdx].push(busiestSec);
          randomRegrets[cellIdx].push(randomSec);
          pairedDiffs[cellIdx].push(randomSec - busiestSec);
        }
      }

      completedTrials++;
      batchCount++;
    }

    return { completedTrials, done: isDone() };
  };

  const finalize = (): PartialStaleExperimentResult => {
    // Aggregate per-cell 95% bootstrap CIs & strict verdicts
    const cells: ExperimentCellResult[] = [];
    for (let kIdx = 0; kIdx < EXPERIMENT_K_VALUES.length; kIdx++) {
      const kSetting = EXPERIMENT_K_VALUES[kIdx];
      const effK = kSetting === 'all' ? totalRoads : Math.min(kSetting, totalRoads);

      for (let nIdx = 0; nIdx < EXPERIMENT_N_VALUES.length; nIdx++) {
        const stalenessN = EXPERIMENT_N_VALUES[nIdx];
        const cellIdx = kIdx * EXPERIMENT_N_VALUES.length + nIdx;
        const bootSeed = config.seed + cellIdx * 97 + 11;

        const busiestCi = computeBootstrapCi(
          busiestRegrets[cellIdx],
          config.bootstrapResamples,
          bootSeed,
        );
        const randomCi = computeBootstrapCi(
          randomRegrets[cellIdx],
          config.bootstrapResamples,
          bootSeed + 31,
        );
        const diffCi = computeBootstrapCi(
          pairedDiffs[cellIdx],
          config.bootstrapResamples,
          bootSeed + 67,
        );
        const { verdict, verdictText } = evaluatePairedVerdict(diffCi);

        cells.push({
          k: kSetting,
          effectiveK: effK,
          stalenessMin: stalenessN,
          busiestRegretSec: busiestCi,
          randomRegretSec: randomCi,
          pairedDiffRandomMinusBusiestSec: diffCi,
          verdict,
          verdictText,
        });
      }
    }

    // Per-K paired summary averaged across all N values per trial (preserves pairing!)
    const summaryByK: ExperimentKStrategySummary[] = EXPERIMENT_K_VALUES.map((kSetting, kIdx) => {
      const effK = kSetting === 'all' ? totalRoads : Math.min(kSetting, totalRoads);
      const trialBusiestAvg: number[] = [];
      const trialRandomAvg: number[] = [];
      const trialDiffAvg: number[] = [];

      for (let t = 0; t < completedTrials; t++) {
        let bSum = 0;
        let rSum = 0;
        for (let nIdx = 0; nIdx < EXPERIMENT_N_VALUES.length; nIdx++) {
          const cellIdx = kIdx * EXPERIMENT_N_VALUES.length + nIdx;
          bSum += busiestRegrets[cellIdx][t];
          rSum += randomRegrets[cellIdx][t];
        }
        const bAvg = bSum / EXPERIMENT_N_VALUES.length;
        const rAvg = rSum / EXPERIMENT_N_VALUES.length;
        trialBusiestAvg.push(bAvg);
        trialRandomAvg.push(rAvg);
        trialDiffAvg.push(rAvg - bAvg);
      }

      const bootSeed = config.seed + 5000 + kIdx * 101;
      const busiestCi = computeBootstrapCi(trialBusiestAvg, config.bootstrapResamples, bootSeed);
      const randomCi = computeBootstrapCi(trialRandomAvg, config.bootstrapResamples, bootSeed + 19);
      const diffCi = computeBootstrapCi(trialDiffAvg, config.bootstrapResamples, bootSeed + 43);
      const { verdict, verdictText } = evaluatePairedVerdict(diffCi);

      return {
        k: kSetting,
        effectiveK: effK,
        busiestMeanRegretSec: busiestCi,
        randomMeanRegretSec: randomCi,
        pairedDiffRandomMinusBusiestSec: diffCi,
        verdict,
        verdictText,
      };
    });

    // Overall paired comparison across all partial-K cells (where K < totalRoads)
    const partialCellIndices: number[] = [];
    for (let kIdx = 0; kIdx < EXPERIMENT_K_VALUES.length; kIdx++) {
      const kSetting = EXPERIMENT_K_VALUES[kIdx];
      const effK = kSetting === 'all' ? totalRoads : Math.min(kSetting, totalRoads);
      if (effK < totalRoads) {
        for (let nIdx = 0; nIdx < EXPERIMENT_N_VALUES.length; nIdx++) {
          partialCellIndices.push(kIdx * EXPERIMENT_N_VALUES.length + nIdx);
        }
      }
    }

    const overallBusiestPerTrial: number[] = [];
    const overallRandomPerTrial: number[] = [];
    const overallDiffPerTrial: number[] = [];

    if (partialCellIndices.length > 0) {
      for (let t = 0; t < completedTrials; t++) {
        let bSum = 0;
        let rSum = 0;
        for (const cellIdx of partialCellIndices) {
          bSum += busiestRegrets[cellIdx][t];
          rSum += randomRegrets[cellIdx][t];
        }
        const bAvg = bSum / partialCellIndices.length;
        const rAvg = rSum / partialCellIndices.length;
        overallBusiestPerTrial.push(bAvg);
        overallRandomPerTrial.push(rAvg);
        overallDiffPerTrial.push(rAvg - bAvg);
      }
    }

    const overallBusiestCi = computeBootstrapCi(
      overallBusiestPerTrial,
      config.bootstrapResamples,
      config.seed + 9001,
    );
    const overallRandomCi = computeBootstrapCi(
      overallRandomPerTrial,
      config.bootstrapResamples,
      config.seed + 9029,
    );
    const overallDiffCi = computeBootstrapCi(
      overallDiffPerTrial,
      config.bootstrapResamples,
      config.seed + 9059,
    );
    const overallVerdict = evaluatePairedVerdict(overallDiffCi);

    const freshMaxRegret =
      freshAllRegrets.length > 0 ? Math.max(...freshAllRegrets) : 0;
    const freshMeanRegret =
      freshAllRegrets.length > 0
        ? freshAllRegrets.reduce((acc, v) => acc + v, 0) / freshAllRegrets.length
        : 0;

    return {
      config,
      totalRoads,
      completedTrials,
      incidentsPerTrial,
      durationMs: nowMs() - startMs,
      cells,
      summaryByK,
      overallPartialKComparison: {
        partialCellCount: partialCellIndices.length,
        busiestMeanRegretSec: overallBusiestCi,
        randomMeanRegretSec: overallRandomCi,
        pairedDiffRandomMinusBusiestSec: overallDiffCi,
        verdict: overallVerdict.verdict,
        verdictText: overallVerdict.verdictText,
      },
      freshAllRoadsCheck: {
        completedTrials: freshAllRegrets.length,
        maxRegretSec: freshMaxRegret,
        meanRegretSec: freshMeanRegret,
        allZero: freshAllRegrets.length > 0 && freshMaxRegret === 0,
      },
      minObservedTrialRegretSec: Number.isFinite(minObservedTrialRegretSec)
        ? minObservedTrialRegretSec
        : 0,
    };
  };

  return { targetTrials, stepBatch, finalize };
}

/**
 * Synchronous partial & stale information experiment runner (exact same logic as async runner).
 */
export function runPartialStaleExperimentSync(
  network: RoadNetwork,
  config: ExperimentConfig = DEFAULT_EXPERIMENT_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): PartialStaleExperimentResult {
  const runner = createPartialStaleRunner(network, config, trafficConfig, bprConfig);
  while (!runner.stepBatch(runner.targetTrials).done) {
    // Runs synchronously to completion
  }
  return runner.finalize();
}

/**
 * Runs the "Partial and stale information" paired Monte Carlo experiment synchronously
 * or in yielding browser chunks via an optional progress callback.
 */
export async function runPartialStaleExperimentAsync(
  network: RoadNetwork,
  config: ExperimentConfig = DEFAULT_EXPERIMENT_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  onProgress?: (completedTrials: number, totalTrials: number) => void,
  shouldCancel?: () => boolean,
): Promise<PartialStaleExperimentResult | null> {
  const runner = createPartialStaleRunner(network, config, trafficConfig, bprConfig);
  const CHUNK_SIZE = 10;

  while (true) {
    if (shouldCancel && shouldCancel()) {
      return null;
    }
    const status = runner.stepBatch(CHUNK_SIZE);
    if (onProgress) {
      onProgress(status.completedTrials, runner.targetTrials);
      // Yield back to browser event loop so UI progress updates smoothly
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (status.done) {
      break;
    }
  }

  return runner.finalize();
}

/**
 * Synchronous fresh-data (K = 'all', staleness = 0) verifier for deterministic self-testing.
 */
export function evaluateFreshAllRoadsRegret(
  network: RoadNetwork,
  trials = 40,
  seed = DEFAULT_EXPERIMENT_CONFIG.seed,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): FreshAllRoadsCheckResult {
  const totalRoads = network.undirectedEdges.length;
  const totalNodes = network.nodeIds.length;
  if (totalNodes < 2 || totalRoads === 0) {
    return { completedTrials: 0, maxRegretSec: 0, meanRegretSec: 0, allZero: false };
  }

  const importances = computeRoadImportances(network, trafficConfig);
  const freeFlowArr = new Float64Array(totalRoads);
  for (let e = 0; e < totalRoads; e++) {
    freeFlowArr[e] = network.undirectedEdges[e].freeFlowMin;
  }
  const trueTimeAtDep = new Float64Array(totalRoads);
  const perceivedTime = new Float64Array(totalRoads);
  const rng = createMulberry32(seed);
  const incidentsPerTrial = Math.min(totalRoads, Math.max(3, Math.round(totalRoads * 0.12)));

  let completed = 0;
  let attempts = 0;
  let maxRegretSec = 0;
  let sumRegretSec = 0;

  while (completed < trials && attempts < trials * 6) {
    attempts++;
    const originIdx = Math.floor(rng() * totalNodes);
    let destIdx = Math.floor(rng() * (totalNodes - 1));
    if (destIdx >= originIdx) destIdx++;
    const originId = network.nodeIds[originIdx];
    const destId = network.nodeIds[destIdx];
    const departureTimeMin = 360 + Math.floor(rng() * 900);
    const dayOfWeek = Math.floor(rng() * 7) as DayOfWeek;
    const weekendMult = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;
    const depDaily = dailyTrafficPattern(departureTimeMin, trafficConfig);

    for (let e = 0; e < totalRoads; e++) {
      const noise = seededRoadNoise(
        trafficConfig.seed,
        dayOfWeek,
        e,
        trafficConfig.noiseAmplitude,
      );
      const bLoad = clampLoad(
        importances[e] * depDaily * weekendMult + noise,
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
      trueTimeAtDep[e] = bprTravelTimeMinutes(
        freeFlowArr[e],
        bLoad,
        bprConfig.bprAlpha,
        bprConfig.bprBeta,
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
    }

    for (let m = 0; m < incidentsPerTrial; m++) {
      const e = Math.floor(rng() * totalRoads);
      const incL = clampLoad(1.5 + rng() * 0.5, bprConfig.minLoad, bprConfig.maxLoad);
      trueTimeAtDep[e] = bprTravelTimeMinutes(
        freeFlowArr[e],
        incL,
        bprConfig.bprAlpha,
        bprConfig.bprBeta,
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
    }

    // All roads observed at staleness 0 -> perceived equals true
    perceivedTime.set(trueTimeAtDep);

    const oracle = runAStar(
      network,
      originId,
      destId,
      arrayLookupCostFn(trueTimeAtDep),
      departureTimeMin,
      straightLineHeuristicMinutes,
    );
    if (!oracle.ok) continue;

    const chosen = runAStar(
      network,
      originId,
      destId,
      arrayLookupCostFn(perceivedTime),
      departureTimeMin,
      straightLineHeuristicMinutes,
    );
    const oracleMin = scoreEdgesWithArray(oracle.pathEdges, trueTimeAtDep);
    const actualMin = chosen.ok
      ? scoreEdgesWithArray(chosen.pathEdges, trueTimeAtDep)
      : oracleMin;
    const regret = Math.max(0, (actualMin - oracleMin) * 60);
    const cleanRegret = regret < 1e-9 ? 0 : regret;

    if (cleanRegret > maxRegretSec) maxRegretSec = cleanRegret;
    sumRegretSec += cleanRegret;
    completed++;
  }

  return {
    completedTrials: completed,
    maxRegretSec,
    meanRegretSec: completed > 0 ? sumRegretSec / completed : 0,
    allZero: completed > 0 && maxRegretSec === 0,
  };
}

/**
 * Exports all 16 (K x N) Monte Carlo cells and 95% bootstrap CIs to a SIMULATED CSV string.
 */
export function exportExperimentResultsToCsv(result: PartialStaleExperimentResult): string {
  const lines: string[] = [];
  lines.push(
    [
      'Data Label',
      'Seed',
      'Trials',
      'Observed Roads K',
      'Effective K',
      'Max Staleness N (min)',
      'Busiest Mean Regret (s)',
      'Busiest 95% CI Low (s)',
      'Busiest 95% CI High (s)',
      'Random Mean Regret (s)',
      'Random 95% CI Low (s)',
      'Random 95% CI High (s)',
      'Paired Diff Random-Busiest (s)',
      'Paired Diff 95% CI Low (s)',
      'Paired Diff 95% CI High (s)',
      'Verdict',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  for (const c of result.cells) {
    lines.push(
      [
        'SIMULATED',
        result.config.seed,
        result.completedTrials,
        c.k === 'all' ? 'all' : c.k,
        c.effectiveK,
        c.stalenessMin,
        c.busiestRegretSec.mean.toFixed(3),
        c.busiestRegretSec.ciLow.toFixed(3),
        c.busiestRegretSec.ciHigh.toFixed(3),
        c.randomRegretSec.mean.toFixed(3),
        c.randomRegretSec.ciLow.toFixed(3),
        c.randomRegretSec.ciHigh.toFixed(3),
        c.pairedDiffRandomMinusBusiestSec.mean.toFixed(3),
        c.pairedDiffRandomMinusBusiestSec.ciLow.toFixed(3),
        c.pairedDiffRandomMinusBusiestSec.ciHigh.toFixed(3),
        c.verdictText,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}
