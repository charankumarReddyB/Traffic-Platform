/**
 * Pure TypeScript in-browser Random Forest load predictor & prediction-driven routing cost function.
 *
 * - Generates 4 weeks (28 days x 24 hours = 672 hours/road) of SIMULATED hourly load history
 *   from the traffic model.
 * - Strict chronological split: Weeks 1–3 (days 0..20) train, Week 4 (days 21..27) test.
 *   Zero shuffling and zero future leakage.
 * - Features: [roadId, roadImportance, hour, isWeekend, sin(2π·hour/24), cos(2π·hour/24)].
 * - Baselines evaluated on Week 4:
 *   1) Historical Mean per (road, hour) computed strictly on Weeks 1–3.
 *   2) Last Observed Value (t - 1h persistence, using Week 3 final hour for Week 4 hour 0).
 * - Exposes createPredictedCostFn(...) so Dijkstra and A* from router.ts route directly
 *   using predicted loads at the time a vehicle reaches each road.
 */

import { bprTravelTimeMinutes, clampLoad, DEFAULT_BPR_COST_CONFIG, MINUTES_PER_DAY } from './cost';
import { runAStar, runDijkstra } from './router';
import {
  classifyCongestionLevel,
  computeRoadImportances,
  dailyTrafficPattern,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  isWeekendDay,
} from './trafficModel';
import type {
  BprCostConfig,
  CongestionLevel,
  CongestionThresholds,
  DayOfWeek,
  DirectedEdge,
  EdgeCostFn,
  RoadIncident,
  RoadNetwork,
  RouteResult,
  TrafficModelConfig,
} from './types';

export const HISTORICAL_DATASET_NAME = 'Historical dataset (SIMULATED)';

export const HISTORY_TOTAL_DAYS = 28; // 4 weeks
export const HISTORY_TRAIN_DAYS = 21; // Weeks 1–3
export const HISTORY_TEST_DAYS = 7; // Week 4
export const HOURS_PER_DAY = 24;
export const HISTORY_HOURS_PER_ROAD = HISTORY_TOTAL_DAYS * HOURS_PER_DAY; // 672
export const TRAIN_HOURS_PER_ROAD = HISTORY_TRAIN_DAYS * HOURS_PER_DAY; // 504
export const TEST_HOURS_PER_ROAD = HISTORY_TEST_DAYS * HOURS_PER_DAY; // 168

export interface TimeSplitMetadata {
  datasetName: string;
  trainDayStart: number;
  trainDayEnd: number;
  testDayStart: number;
  testDayEnd: number;
  trainHourStart: number;
  trainHourEnd: number;
  testHourStart: number;
  testHourEnd: number;
  totalHoursPerRoad: number;
  shuffled: false;
}

export function getTimeSplitMetadata(): TimeSplitMetadata {
  return {
    datasetName: HISTORICAL_DATASET_NAME,
    trainDayStart: 0,
    trainDayEnd: HISTORY_TRAIN_DAYS - 1, // 20 (Weeks 1–3)
    testDayStart: HISTORY_TRAIN_DAYS, // 21 (Week 4)
    testDayEnd: HISTORY_TOTAL_DAYS - 1, // 27
    trainHourStart: 0,
    trainHourEnd: TRAIN_HOURS_PER_ROAD - 1, // 503
    testHourStart: TRAIN_HOURS_PER_ROAD, // 504
    testHourEnd: HISTORY_HOURS_PER_ROAD - 1, // 671
    totalHoursPerRoad: HISTORY_HOURS_PER_ROAD, // 672
    shuffled: false,
  };
}

export const PREDICTION_FEATURE_NAMES = [
  'roadId',
  'roadImportance',
  'hour',
  'isWeekend',
  'sinHour',
  'cosHour',
] as const;

export interface PredictionModelConfig {
  /** Number of decision trees in the Random Forest ensemble. */
  nTrees: number;
  /** Maximum depth of each decision tree. */
  maxDepth: number;
  /** Minimum training samples required in each leaf node. */
  minSamplesLeaf: number;
  /** Number of random features evaluated at each split (1 to 6). */
  maxFeatures: number;
  /** Maximum bootstrap samples drawn per tree (from Weeks 1–3 only). */
  maxSamplesPerTree: number;
  /** Deterministic PRNG seed for Random Forest training. */
  seed: number;
}

export const DEFAULT_PREDICTION_MODEL_CONFIG: PredictionModelConfig = {
  nTrees: 24,
  maxDepth: 8,
  minSamplesLeaf: 5,
  maxFeatures: 4,
  maxSamplesPerTree: 3000,
  seed: 101,
};

type TreeNode =
  | { leaf: true; value: number }
  | { leaf: false; featureIndex: number; threshold: number; left: TreeNode; right: TreeNode };

export interface ModelErrorMetrics {
  modelKey: 'randomForest' | 'historicalMean' | 'lastObserved';
  label: string;
  mae: number;
  rmse: number;
}

export interface PredictionEvaluation {
  datasetName: string;
  split: TimeSplitMetadata;
  trainSamplesTotal: number;
  testSamplesTotal: number;
  trainDaysLabel: string;
  testDaysLabel: string;
  randomForest: ModelErrorMetrics;
  historicalMean: ModelErrorMetrics;
  lastObserved: ModelErrorMetrics;
  beatsHistoricalMeanMae: boolean;
  beatsHistoricalMeanRmse: boolean;
  beatsLastObservedMae: boolean;
  beatsLastObservedRmse: boolean;
  plainVerdict: string;
}

export interface HourlyCurvePoint {
  hour: number;
  label: string;
  rfLoad: number;
  historicalMeanLoad: number;
  lastObservedLoad: number;
  actualWeek4Load: number;
}

export interface PredictedHotspot {
  edgeIndex: number;
  a: string;
  b: string;
  km: number;
  speedKmh: number;
  importance: number;
  predictedLoad: number;
  level: Exclude<CongestionLevel, 'closed'>;
  predictedTravelTimeMin: number;
}

export interface DivergentRouteExample {
  originId: string;
  destinationId: string;
  dayOfWeek: DayOfWeek;
  routeAt03: Extract<RouteResult, { ok: true }>;
  routeAt09: Extract<RouteResult, { ok: true }>;
  dijkstraMatchesAt03: boolean;
  dijkstraMatchesAt09: boolean;
  pairsChecked: number;
  pairsDiffered: number;
}

export interface TrainedPredictionModel {
  datasetName: string;
  split: TimeSplitMetadata;
  config: PredictionModelConfig;
  trafficSeed: number;
  numRoads: number;
  importances: Float64Array;
  /** Chronological 4-week SIMULATED load matrix: [roadIdx * 672 + day * 24 + hour]. */
  historyLoads: Float32Array;
  /** Baseline 1 table from Weeks 1–3: [roadIdx * 24 + hour]. */
  historicalMeans: Float32Array;
  /** Cached Random Forest predictions: [roadIdx * 48 + isWeekend * 24 + hour]. */
  rfLookup: Float32Array;
  /** Trained decision trees for direct feature prediction. */
  trees: TreeNode[];
  evaluation: PredictionEvaluation;
  trainingDurationMs: number;
  /** Predicts SIMULATED load for a specific road, hour (0–23), and day of week. */
  predictRoadHour: (edgeIndex: number, hour: number, dayOfWeek: DayOfWeek) => number;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** Seeded Mulberry32 PRNG for reproducible bootstrap & feature sampling. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic per-(seed, day, hour, edge) noise for 4-week SIMULATED history. */
function seededHistoryNoise(
  seed: number,
  dayIndex: number,
  hour: number,
  edgeIndex: number,
  noiseAmplitude: number,
): number {
  if (noiseAmplitude <= 0) {
    return 0;
  }
  let h = Math.imul(Math.trunc(seed) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ Math.imul(dayIndex + 1, 0xc2b2ae35), 0x27d4eb2d);
  h = Math.imul(h ^ Math.imul(hour + 1, 0x165667b1), 0x85ebca6b);
  h = Math.imul(h ^ Math.imul(edgeIndex + 1, 0x27d4eb2d), 0xc2b2ae35);
  h = (h ^ (h >>> 15)) >>> 0;
  h = (h + 0x6d2b79f5) >>> 0;
  let t = Math.imul(h ^ (h >>> 15), 1 | h);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return (u * 2 - 1) * noiseAmplitude;
}

/** Precomputed trig lookup for hours 0..23. */
const SIN_HOUR = new Float64Array(HOURS_PER_DAY);
const COS_HOUR = new Float64Array(HOURS_PER_DAY);
for (let h = 0; h < HOURS_PER_DAY; h++) {
  const angle = (2 * Math.PI * h) / HOURS_PER_DAY;
  SIN_HOUR[h] = Math.sin(angle);
  COS_HOUR[h] = Math.cos(angle);
}

/**
 * Generates 4 weeks (28 days x 24 hours) of SIMULATED hourly load per road
 * directly from the traffic model.
 */
export function generateSimulatedHistory(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
): { importances: Float64Array; loads: Float32Array } {
  const numRoads = network.undirectedEdges.length;
  const importances = computeRoadImportances(network, trafficConfig);
  const loads = new Float32Array(numRoads * HISTORY_HOURS_PER_ROAD);

  const dailyFactors = new Float64Array(HOURS_PER_DAY);
  for (let h = 0; h < HOURS_PER_DAY; h++) {
    dailyFactors[h] = dailyTrafficPattern(h * 60, trafficConfig);
  }

  for (let day = 0; day < HISTORY_TOTAL_DAYS; day++) {
    const dow = (day % 7) as DayOfWeek;
    const weekendMult = isWeekendDay(dow) ? trafficConfig.weekendFactor : 1.0;

    for (let hour = 0; hour < HOURS_PER_DAY; hour++) {
      const timeMult = dailyFactors[hour] * weekendMult;
      const offsetInRoad = day * HOURS_PER_DAY + hour;

      for (let r = 0; r < numRoads; r++) {
        const noise = seededHistoryNoise(
          trafficConfig.seed,
          day,
          hour,
          r,
          trafficConfig.noiseAmplitude,
        );
        const raw = importances[r] * timeMult + noise;
        loads[r * HISTORY_HOURS_PER_ROAD + offsetInRoad] = clampLoad(
          raw,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
      }
    }
  }

  return { importances, loads };
}

/** Evaluates a single regression tree on a 6-feature vector. */
function predictTree(node: TreeNode, features: readonly number[]): number {
  let current = node;
  while (!current.leaf) {
    current = features[current.featureIndex] <= current.threshold ? current.left : current.right;
  }
  return current.value;
}

const HISTOGRAM_BINS = 24;

/**
 * Trains a single CART regression tree using fast histogram-binned MSE splitting.
 */
function trainCartTree(
  featureCols: readonly Float64Array[],
  targets: Float64Array,
  sampleCount: number,
  maxDepth: number,
  minSamplesLeaf: number,
  maxFeatures: number,
  rng: () => number,
): TreeNode {
  const numFeatures = featureCols.length;
  const indices = new Int32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    indices[i] = i;
  }

  const binCount = new Int32Array(HISTOGRAM_BINS);
  const binSum = new Float64Array(HISTOGRAM_BINS);
  const featureOrder = new Int32Array(numFeatures);
  for (let f = 0; f < numFeatures; f++) {
    featureOrder[f] = f;
  }

  function build(start: number, end: number, depth: number): TreeNode {
    const n = end - start;
    let sumY = 0;
    let sumY2 = 0;
    for (let i = start; i < end; i++) {
      const y = targets[indices[i]];
      sumY += y;
      sumY2 += y * y;
    }

    const mean = n > 0 ? sumY / n : 0;
    const parentScore = n > 0 ? (sumY * sumY) / n : 0;
    const sse = sumY2 - parentScore;

    if (depth >= maxDepth || n < 2 * minSamplesLeaf || sse <= 1e-10) {
      return { leaf: true, value: mean };
    }

    // Partial Fisher-Yates shuffle to choose `maxFeatures` random candidate features
    const mtry = Math.min(numFeatures, Math.max(1, maxFeatures));
    for (let i = 0; i < mtry; i++) {
      const swapIdx = i + Math.floor(rng() * (numFeatures - i));
      const tmp = featureOrder[i];
      featureOrder[i] = featureOrder[swapIdx];
      featureOrder[swapIdx] = tmp;
    }

    let bestScore = parentScore + 1e-10;
    let bestFeature = -1;
    let bestThreshold = 0;

    for (let fi = 0; fi < mtry; fi++) {
      const f = featureOrder[fi];
      const col = featureCols[f];

      let minVal = Infinity;
      let maxVal = -Infinity;
      for (let i = start; i < end; i++) {
        const v = col[indices[i]];
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }

      const span = maxVal - minVal;
      if (span <= 1e-12) {
        continue;
      }

      binCount.fill(0);
      binSum.fill(0);

      const scale = HISTOGRAM_BINS / span;
      for (let i = start; i < end; i++) {
        const idx = indices[i];
        let b = Math.floor((col[idx] - minVal) * scale);
        if (b >= HISTOGRAM_BINS) b = HISTOGRAM_BINS - 1;
        else if (b < 0) b = 0;
        binCount[b]++;
        binSum[b] += targets[idx];
      }

      let leftCount = 0;
      let leftSum = 0;
      for (let b = 0; b < HISTOGRAM_BINS - 1; b++) {
        leftCount += binCount[b];
        leftSum += binSum[b];
        const rightCount = n - leftCount;
        if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) {
          continue;
        }
        const rightSum = sumY - leftSum;
        const score = (leftSum * leftSum) / leftCount + (rightSum * rightSum) / rightCount;
        if (score > bestScore) {
          bestScore = score;
          bestFeature = f;
          bestThreshold = minVal + ((b + 1) / HISTOGRAM_BINS) * span;
        }
      }
    }

    if (bestFeature === -1) {
      return { leaf: true, value: mean };
    }

    // Partition indices[start..end] in place around bestThreshold
    const splitCol = featureCols[bestFeature];
    let leftPtr = start;
    let rightPtr = end - 1;
    while (leftPtr <= rightPtr) {
      if (splitCol[indices[leftPtr]] <= bestThreshold) {
        leftPtr++;
      } else {
        const tmp = indices[leftPtr];
        indices[leftPtr] = indices[rightPtr];
        indices[rightPtr] = tmp;
        rightPtr--;
      }
    }

    const mid = leftPtr;
    if (mid - start < minSamplesLeaf || end - mid < minSamplesLeaf) {
      return { leaf: true, value: mean };
    }

    return {
      leaf: false,
      featureIndex: bestFeature,
      threshold: bestThreshold,
      left: build(start, mid, depth + 1),
      right: build(mid, end, depth + 1),
    };
  }

  return build(0, sampleCount, 0);
}

/**
 * Generates 4 weeks of SIMULATED hourly history, trains the in-browser Random Forest
 * strictly on Weeks 1–3 (days 0..20), and evaluates RF + both baselines on Week 4 (days 21..27).
 */
export function trainPredictionModel(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  modelConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
): TrainedPredictionModel {
  const start = nowMs();
  const numRoads = network.undirectedEdges.length;

  const safeConfig: PredictionModelConfig = {
    nTrees: Math.min(80, Math.max(1, Math.round(modelConfig.nTrees))),
    maxDepth: Math.min(16, Math.max(1, Math.round(modelConfig.maxDepth))),
    minSamplesLeaf: Math.min(50, Math.max(1, Math.round(modelConfig.minSamplesLeaf))),
    maxFeatures: Math.min(6, Math.max(1, Math.round(modelConfig.maxFeatures))),
    maxSamplesPerTree: Math.min(20000, Math.max(100, Math.round(modelConfig.maxSamplesPerTree))),
    seed: Math.trunc(modelConfig.seed),
  };

  const { importances, loads: historyLoads } = generateSimulatedHistory(
    network,
    trafficConfig,
    bprConfig,
  );

  // Baseline 1: Historical mean per (road, hour) strictly on training Weeks 1–3 (days 0..20)
  const historicalMeans = new Float32Array(numRoads * HOURS_PER_DAY);
  for (let r = 0; r < numRoads; r++) {
    const roadOffset = r * HISTORY_HOURS_PER_ROAD;
    for (let h = 0; h < HOURS_PER_DAY; h++) {
      let sum = 0;
      for (let d = 0; d < HISTORY_TRAIN_DAYS; d++) {
        sum += historyLoads[roadOffset + d * HOURS_PER_DAY + h];
      }
      historicalMeans[r * HOURS_PER_DAY + h] = sum / HISTORY_TRAIN_DAYS;
    }
  }

  // Train Random Forest strictly on Weeks 1–3 (days 0..20), zero shuffling into Week 4
  const totalTrainRows = numRoads * TRAIN_HOURS_PER_ROAD;
  const rng = createSeededRng(safeConfig.seed);
  const trees: TreeNode[] = [];

  if (totalTrainRows > 0) {
    const samplesPerTree = Math.min(totalTrainRows, safeConfig.maxSamplesPerTree);
    const f0 = new Float64Array(samplesPerTree);
    const f1 = new Float64Array(samplesPerTree);
    const f2 = new Float64Array(samplesPerTree);
    const f3 = new Float64Array(samplesPerTree);
    const f4 = new Float64Array(samplesPerTree);
    const f5 = new Float64Array(samplesPerTree);
    const y = new Float64Array(samplesPerTree);
    const featureCols = [f0, f1, f2, f3, f4, f5];

    for (let t = 0; t < safeConfig.nTrees; t++) {
      for (let s = 0; s < samplesPerTree; s++) {
        const flatIdx = Math.floor(rng() * totalTrainRows);
        const roadIdx = Math.floor(flatIdx / TRAIN_HOURS_PER_ROAD);
        const trainHourOffset = flatIdx - roadIdx * TRAIN_HOURS_PER_ROAD;
        const day = Math.floor(trainHourOffset / HOURS_PER_DAY); // 0..20 strictly in Weeks 1–3
        const hour = trainHourOffset - day * HOURS_PER_DAY;
        const isWknd = isWeekendDay((day % 7) as DayOfWeek) ? 1 : 0;

        f0[s] = roadIdx;
        f1[s] = importances[roadIdx];
        f2[s] = hour;
        f3[s] = isWknd;
        f4[s] = SIN_HOUR[hour];
        f5[s] = COS_HOUR[hour];
        y[s] = historyLoads[roadIdx * HISTORY_HOURS_PER_ROAD + day * HOURS_PER_DAY + hour];
      }

      trees.push(
        trainCartTree(
          featureCols,
          y,
          samplesPerTree,
          safeConfig.maxDepth,
          safeConfig.minSamplesLeaf,
          safeConfig.maxFeatures,
          rng,
        ),
      );
    }
  }

  // Precompute Random Forest lookup table for all (road, isWeekend, hour) combinations
  const rfLookup = new Float32Array(numRoads * 2 * HOURS_PER_DAY);
  const featScratch = [0, 0, 0, 0, 0, 0];
  for (let r = 0; r < numRoads; r++) {
    featScratch[0] = r;
    featScratch[1] = importances[r];
    for (let wk = 0; wk < 2; wk++) {
      featScratch[3] = wk;
      for (let h = 0; h < HOURS_PER_DAY; h++) {
        featScratch[2] = h;
        featScratch[4] = SIN_HOUR[h];
        featScratch[5] = COS_HOUR[h];

        let sumPred = 0;
        for (let t = 0; t < trees.length; t++) {
          sumPred += predictTree(trees[t], featScratch);
        }
        const avgPred = trees.length > 0 ? sumPred / trees.length : 0;
        rfLookup[r * 48 + wk * HOURS_PER_DAY + h] = clampLoad(
          avgPred,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
      }
    }
  }

  // Evaluate Random Forest & both baselines strictly on Week 4 (days 21..27)
  let rfAbsErr = 0;
  let rfSqErr = 0;
  let hmAbsErr = 0;
  let hmSqErr = 0;
  let loAbsErr = 0;
  let loSqErr = 0;
  let testSamplesTotal = 0;

  for (let r = 0; r < numRoads; r++) {
    const roadOffset = r * HISTORY_HOURS_PER_ROAD;
    for (let day = HISTORY_TRAIN_DAYS; day < HISTORY_TOTAL_DAYS; day++) {
      const wk = isWeekendDay((day % 7) as DayOfWeek) ? 1 : 0;
      for (let h = 0; h < HOURS_PER_DAY; h++) {
        const idx = roadOffset + day * HOURS_PER_DAY + h;
        const actual = historyLoads[idx];
        const predRf = rfLookup[r * 48 + wk * HOURS_PER_DAY + h];
        const predHm = historicalMeans[r * HOURS_PER_DAY + h];
        // Strictly causal last observed value (t - 1 hour; for day 21 hour 0, uses day 20 hour 23)
        const predLo = historyLoads[idx - 1];

        const eRf = predRf - actual;
        const eHm = predHm - actual;
        const eLo = predLo - actual;

        rfAbsErr += Math.abs(eRf);
        rfSqErr += eRf * eRf;
        hmAbsErr += Math.abs(eHm);
        hmSqErr += eHm * eHm;
        loAbsErr += Math.abs(eLo);
        loSqErr += eLo * eLo;
        testSamplesTotal++;
      }
    }
  }

  const denom = Math.max(1, testSamplesTotal);
  const randomForest: ModelErrorMetrics = {
    modelKey: 'randomForest',
    label: 'Random Forest Regressor (in-browser)',
    mae: rfAbsErr / denom,
    rmse: Math.sqrt(rfSqErr / denom),
  };
  const historicalMean: ModelErrorMetrics = {
    modelKey: 'historicalMean',
    label: 'Baseline 1: Historical Mean (road, hour)',
    mae: hmAbsErr / denom,
    rmse: Math.sqrt(hmSqErr / denom),
  };
  const lastObserved: ModelErrorMetrics = {
    modelKey: 'lastObserved',
    label: 'Baseline 2: Last Observed Value (t − 1h)',
    mae: loAbsErr / denom,
    rmse: Math.sqrt(loSqErr / denom),
  };

  const beatsHistoricalMeanMae = randomForest.mae < historicalMean.mae;
  const beatsHistoricalMeanRmse = randomForest.rmse < historicalMean.rmse;
  const beatsLastObservedMae = randomForest.mae < lastObserved.mae;
  const beatsLastObservedRmse = randomForest.rmse < lastObserved.rmse;

  // Honest plain-language verdict (Evidence Rule: say plainly if RF does not beat a baseline)
  const missed: string[] = [];
  if (!beatsHistoricalMeanMae) {
    missed.push(
      `Historical Mean on MAE (RF ${randomForest.mae.toFixed(4)} vs ${historicalMean.mae.toFixed(4)})`,
    );
  }
  if (!beatsHistoricalMeanRmse) {
    missed.push(
      `Historical Mean on RMSE (RF ${randomForest.rmse.toFixed(4)} vs ${historicalMean.rmse.toFixed(4)})`,
    );
  }
  if (!beatsLastObservedMae) {
    missed.push(
      `Last Observed Value on MAE (RF ${randomForest.mae.toFixed(4)} vs ${lastObserved.mae.toFixed(4)})`,
    );
  }
  if (!beatsLastObservedRmse) {
    missed.push(
      `Last Observed Value on RMSE (RF ${randomForest.rmse.toFixed(4)} vs ${lastObserved.rmse.toFixed(4)})`,
    );
  }

  const plainVerdict =
    missed.length === 0
      ? `Random Forest beat both baselines on Week 4 test MAE (${randomForest.mae.toFixed(4)}) and RMSE (${randomForest.rmse.toFixed(4)}).`
      : `Random Forest did NOT beat all baselines on Week 4: it failed to beat ${missed.join('; ')}.`;

  const predictRoadHour = (edgeIndex: number, hour: number, dayOfWeek: DayOfWeek): number => {
    if (edgeIndex < 0 || edgeIndex >= numRoads) {
      return 0;
    }
    const h = ((Math.floor(hour) % HOURS_PER_DAY) + HOURS_PER_DAY) % HOURS_PER_DAY;
    const wk = isWeekendDay(dayOfWeek) ? 1 : 0;
    return rfLookup[edgeIndex * 48 + wk * HOURS_PER_DAY + h];
  };

  const split = getTimeSplitMetadata();

  return {
    datasetName: HISTORICAL_DATASET_NAME,
    split,
    config: safeConfig,
    trafficSeed: trafficConfig.seed,
    numRoads,
    importances,
    historyLoads,
    historicalMeans,
    rfLookup,
    trees,
    evaluation: {
      datasetName: HISTORICAL_DATASET_NAME,
      split,
      trainSamplesTotal: totalTrainRows,
      testSamplesTotal,
      trainDaysLabel: 'Weeks 1–3 (Days 1–21, 504 hrs/road)',
      testDaysLabel: 'Week 4 (Days 22–28, 168 hrs/road)',
      randomForest,
      historicalMean,
      lastObserved,
      beatsHistoricalMeanMae,
      beatsHistoricalMeanRmse,
      beatsLastObservedMae,
      beatsLastObservedRmse,
      plainVerdict,
    },
    trainingDurationMs: nowMs() - start,
    predictRoadHour,
  };
}

/**
 * Builds a time-dependent EdgeCostFn that uses the trained Random Forest's predicted
 * load at the exact time a vehicle reaches each road (linearly interpolated between
 * adjacent hourly predictions), then applies the BPR travel-time formula.
 * Plugs directly into runDijkstra and runAStar from src/engine/router.ts.
 */
export function createPredictedCostFn(
  model: TrainedPredictionModel,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  dayOfWeek: DayOfWeek = 0,
  incidents?: ReadonlyMap<number, RoadIncident>,
): EdgeCostFn {
  return (edge: DirectedEdge, arrivalTimeMinutes: number): number => {
    const incident = incidents?.get(edge.undirectedIndex);
    if (incident) {
      if (incident.mode === 'closed') {
        return Infinity;
      }
      return bprTravelTimeMinutes(
        edge.freeFlowMin,
        incident.overrideLoad,
        bprConfig.bprAlpha,
        bprConfig.bprBeta,
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
    }

    const wrappedMin = ((arrivalTimeMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const hourFloat = wrappedMin / 60;
    const h0 = Math.floor(hourFloat) % HOURS_PER_DAY;
    const h1 = (h0 + 1) % HOURS_PER_DAY;
    const frac = hourFloat - Math.floor(hourFloat);

    const load0 = model.predictRoadHour(edge.undirectedIndex, h0, dayOfWeek);
    const load1 = model.predictRoadHour(edge.undirectedIndex, h1, dayOfWeek);
    const predictedLoad = load0 + (load1 - load0) * frac;

    return bprTravelTimeMinutes(
      edge.freeFlowMin,
      predictedLoad,
      bprConfig.bprAlpha,
      bprConfig.bprBeta,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );
  };
}

/**
 * Returns the 24-hour SIMULATED curve for a chosen Week 4 test day (0=Mon..6=Sun),
 * either for a single road (`roadEdgeIndex`) or averaged across the entire network (`null`).
 */
export function getPredictionDayCurve(
  model: TrainedPredictionModel,
  dayOfWeek: DayOfWeek,
  roadEdgeIndex: number | null = null,
): HourlyCurvePoint[] {
  const testDay = HISTORY_TRAIN_DAYS + dayOfWeek; // Day 21..27 (Week 4)
  const wk = isWeekendDay(dayOfWeek) ? 1 : 0;
  const points: HourlyCurvePoint[] = [];

  const startRoad =
    roadEdgeIndex !== null && roadEdgeIndex >= 0 && roadEdgeIndex < model.numRoads
      ? roadEdgeIndex
      : 0;
  const endRoad =
    roadEdgeIndex !== null && roadEdgeIndex >= 0 && roadEdgeIndex < model.numRoads
      ? roadEdgeIndex + 1
      : model.numRoads;
  const count = Math.max(1, endRoad - startRoad);

  for (let h = 0; h < HOURS_PER_DAY; h++) {
    let rfSum = 0;
    let hmSum = 0;
    let loSum = 0;
    let actSum = 0;

    for (let r = startRoad; r < endRoad; r++) {
      const idx = r * HISTORY_HOURS_PER_ROAD + testDay * HOURS_PER_DAY + h;
      rfSum += model.rfLookup[r * 48 + wk * HOURS_PER_DAY + h];
      hmSum += model.historicalMeans[r * HOURS_PER_DAY + h];
      loSum += model.historyLoads[idx - 1];
      actSum += model.historyLoads[idx];
    }

    points.push({
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      rfLoad: Number((rfSum / count).toFixed(4)),
      historicalMeanLoad: Number((hmSum / count).toFixed(4)),
      lastObservedLoad: Number((loSum / count).toFixed(4)),
      actualWeek4Load: Number((actSum / count).toFixed(4)),
    });
  }

  return points;
}

/**
 * Returns the top 5 predicted hotspots for a chosen day of week and hour (0..23).
 */
export function getPredictedHotspotsForHour(
  network: RoadNetwork,
  model: TrainedPredictionModel,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  dayOfWeek: DayOfWeek = 0,
  hour = 9,
): PredictedHotspot[] {
  const items: PredictedHotspot[] = [];
  for (let i = 0; i < network.undirectedEdges.length; i++) {
    const edge = network.undirectedEdges[i];
    const predictedLoad = model.predictRoadHour(i, hour, dayOfWeek);
    const level = classifyCongestionLevel(predictedLoad, thresholds, false) as Exclude<
      CongestionLevel,
      'closed'
    >;
    const predictedTravelTimeMin = bprTravelTimeMinutes(
      edge.freeFlowMin,
      predictedLoad,
      bprConfig.bprAlpha,
      bprConfig.bprBeta,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );

    items.push({
      edgeIndex: i,
      a: edge.a,
      b: edge.b,
      km: edge.km,
      speedKmh: edge.speedKmh,
      importance: model.importances[i] ?? 1,
      predictedLoad,
      level,
      predictedTravelTimeMin,
    });
  }

  return items
    .sort((x, y) => {
      if (y.predictedLoad !== x.predictedLoad) {
        return y.predictedLoad - x.predictedLoad;
      }
      return y.predictedTravelTimeMin - x.predictedTravelTimeMin;
    })
    .slice(0, 5);
}

/**
 * Searches candidate origin-destination pairs across the loaded network to find an example
 * where the Random-Forest-predicted route at 09:00 differs from the route at 03:00.
 */
export function findDivergentRouteExample(
  network: RoadNetwork,
  model: TrainedPredictionModel,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  dayOfWeek: DayOfWeek = 0,
  maxCandidatePairs = 60,
): DivergentRouteExample | null {
  const n = network.nodeIds.length;
  if (n < 3) {
    return null;
  }

  const costFn = createPredictedCostFn(model, bprConfig, dayOfWeek);

  // Order nodes by angle around geographic centroid so opposite-side pairs traverse the center
  let sumLat = 0;
  let sumLon = 0;
  for (const node of network.nodes.values()) {
    sumLat += node.lat;
    sumLon += node.lon;
  }
  const cLat = sumLat / n;
  const cLon = sumLon / n;

  const sortedByDist = [...network.nodeIds].sort((idA, idB) => {
    const na = network.nodes.get(idA)!;
    const nb = network.nodes.get(idB)!;
    const da = (na.lat - cLat) ** 2 + (na.lon - cLon) ** 2;
    const db = (nb.lat - cLat) ** 2 + (nb.lon - cLon) ** 2;
    return db - da; // outer nodes first
  });

  // Sort outer half by polar angle so pairs (i, i + half) cross the city center
  const outerSlice = sortedByDist.slice(0, Math.min(n, 40)).sort((idA, idB) => {
    const na = network.nodes.get(idA)!;
    const nb = network.nodes.get(idB)!;
    return Math.atan2(na.lat - cLat, na.lon - cLon) - Math.atan2(nb.lat - cLat, nb.lon - cLon);
  });

  const candidates: [string, string][] = [];
  const half = Math.max(1, Math.floor(outerSlice.length / 2));
  for (let i = 0; i < outerSlice.length && candidates.length < maxCandidatePairs; i++) {
    const o = outerSlice[i];
    const d = outerSlice[(i + half) % outerSlice.length];
    if (o !== d) {
      candidates.push([o, d]);
    }
  }

  // Add deterministic stride pairs across full node list if needed
  const rng = createSeededRng(777);
  while (candidates.length < maxCandidatePairs && n >= 3) {
    const i = Math.floor(rng() * n);
    let j = Math.floor(rng() * n);
    if (j === i) j = (i + 1) % n;
    candidates.push([network.nodeIds[i], network.nodeIds[j]]);
  }

  let pairsChecked = 0;
  let pairsDiffered = 0;
  let bestExample: DivergentRouteExample | null = null;

  for (const [originId, destId] of candidates) {
    pairsChecked++;
    const r03 = runAStar(network, originId, destId, costFn, 180); // 03:00
    const r09 = runAStar(network, originId, destId, costFn, 540); // 09:00

    if (!r03.ok || !r09.ok) {
      continue;
    }

    const samePath =
      r03.pathNodeIds.length === r09.pathNodeIds.length &&
      r03.pathNodeIds.every((id, idx) => id === r09.pathNodeIds[idx]);

    if (!samePath) {
      pairsDiffered++;
      if (!bestExample) {
        const d03 = runDijkstra(network, originId, destId, costFn, 180);
        const d09 = runDijkstra(network, originId, destId, costFn, 540);
        bestExample = {
          originId,
          destinationId: destId,
          dayOfWeek,
          routeAt03: r03,
          routeAt09: r09,
          dijkstraMatchesAt03:
            d03.ok && Math.abs(d03.totalCostMinutes - r03.totalCostMinutes) <= 1e-6,
          dijkstraMatchesAt09:
            d09.ok && Math.abs(d09.totalCostMinutes - r09.totalCostMinutes) <= 1e-6,
          pairsChecked,
          pairsDiffered,
        };
      }
    }
  }

  if (bestExample) {
    return { ...bestExample, pairsChecked, pairsDiffered };
  }
  return null;
}
