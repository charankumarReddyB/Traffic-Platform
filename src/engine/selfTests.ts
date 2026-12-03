/**
 * Built-in verification suite for the SIMULATED routing engine.
 * All numbers and pass/fail verdicts are computed directly by running the engine.
 */

import {
  bprTravelTimeMinutes,
  createBprTimeCostFn,
  DEFAULT_BPR_COST_CONFIG,
  MINUTES_PER_DAY,
} from './cost';
import { buildRoadNetwork } from './networkLoader';
import {
  DEFAULT_PREDICTION_MODEL_CONFIG,
  findDivergentRouteExample,
  HISTORICAL_DATASET_NAME,
  HISTORY_HOURS_PER_ROAD,
  HISTORY_TRAIN_DAYS,
  HOURS_PER_DAY,
  TEST_HOURS_PER_ROAD,
  TRAIN_HOURS_PER_ROAD,
  trainPredictionModel,
  type PredictionModelConfig,
  type TrainedPredictionModel,
} from './predict';
import { compareRoutes } from './routeComparison';
import { runAStar, runDijkstra } from './router';
import {
  classifyCongestionLevel,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  evaluateTrafficSnapshot,
} from './trafficModel';
import {
  computeFleetCheck,
  countSharedUndirectedEdges,
  DEFAULT_TRANSIT_ASSUMPTIONS,
  evaluateBusRoute,
  generateSampleBusRoutes,
  getUndirectedEdgeSetForPath,
  mergeOfficialAndSampleBusRoutes,
  suggestOptimizedBusRoute,
  toCanonicalRouteSnapshot,
  validateTransitJunctionSequence,
  type BusRouteDefinition,
  type TransitAssumptions,
} from './transit';
import {
  DEFAULT_EXPERIMENT_CONFIG,
  DEFAULT_ROUTING_EVAL_CONFIG,
  evaluateFreshAllRoadsRegret,
  runPairedRoutingEvaluationSync,
  runPartialStaleExperimentSync,
} from './experiment';
import {
  buildStableRoadOverrides,
  computeNetworkIdentifier,
  evaluateScenario,
  exportScenarioResultsToCsv,
  makeStableRoadKey,
  resolveScenarioIncidentsForNetwork,
  type ScenarioDefinition,
} from './scenarios';
import {
  AMBULANCE_STATUSES,
  createAmbulanceCostFn,
  DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  getBypassShareForSeverity,
  planAmbulanceRoute,
  transitionTripStatus,
  type AmbulanceBypassAssumptions,
} from './ambulance';
import {
  buildRegistrationProfilePayload,
  canAccessAdminPages,
  canAccessAmbulancePages,
  canAccessBusOperatorDashboard,
  canAccessTab,
  canApproveOrRejectTransitProposal,
  canLoginWithProfile,
  canManageOfficialTransitRoutes,
  canManageSharedScenarios,
  canModifyAdminRoleOrStatus,
  canRecordAmbulanceTrip,
  canReviewTransitProposals,
  canSubmitProposalForRoute,
  canSubmitTransitProposals,
  isSuspendedProfile,
  isValidAmbulanceCodeFormat,
  isValidAssignedRouteIds,
  isValidEmailFormat,
  parseTabFromAddress,
  type UserProfileRecord,
} from './rbac';
import type {
  BprCostConfig,
  CongestionThresholds,
  DirectedEdge,
  EdgeCostFn,
  RawNetworkJson,
  RoadNetwork,
  SelfTestResult,
  SelfTestSuiteResult,
  TrafficModelConfig,
} from './types';

const COST_TOLERANCE_MIN = 1e-6;
const FIFO_TOLERANCE_MIN = 1e-9;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** Deterministic seeded PRNG (Mulberry32) for reproducible OD sampling. */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Brute-force enumeration over ALL simple paths between originId and destinationId
 * on a small graph, evaluating exact time-dependent cumulative travel time.
 */
function bruteForceShortestSimplePath(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  costFn: EdgeCostFn,
  departureTimeMinutes: number,
): { bestCostMinutes: number; bestPath: string[]; simplePathsEvaluated: number } {
  let bestCost = Infinity;
  let bestPath: string[] = [];
  let simplePathsEvaluated = 0;

  const visited = new Set<string>([originId]);
  const currentPath: string[] = [originId];

  function dfs(currentNode: string, currentTime: number): void {
    if (currentNode === destinationId) {
      simplePathsEvaluated++;
      const elapsed = currentTime - departureTimeMinutes;
      if (elapsed < bestCost) {
        bestCost = elapsed;
        bestPath = [...currentPath];
      }
      return;
    }

    const outgoing = network.adjacency.get(currentNode) ?? [];
    for (let i = 0; i < outgoing.length; i++) {
      const edge = outgoing[i];
      if (visited.has(edge.to)) {
        continue;
      }
      const edgeCost = costFn(edge, currentTime);
      visited.add(edge.to);
      currentPath.push(edge.to);
      dfs(edge.to, currentTime + edgeCost);
      currentPath.pop();
      visited.delete(edge.to);
    }
  }

  dfs(originId, departureTimeMinutes);
  return { bestCostMinutes: bestCost, bestPath, simplePathsEvaluated };
}

/**
 * Hand-made 5-node network with geometrically valid coordinates (km > Haversine distance)
 * and multiple competing corridors between A and E.
 */
function buildFiveNodeTestNetwork(): RoadNetwork {
  const raw: RawNetworkJson = {
    nodes: {
      A: [0.0, 0.0],
      B: [0.01, 0.015],
      C: [-0.01, 0.015],
      D: [0.0, 0.025],
      E: [0.0, 0.04],
    },
    edges: [
      ['A', 'B', 2.4, 50],
      ['A', 'C', 2.5, 45],
      ['A', 'D', 3.6, 40],
      ['A', 'E', 6.4, 35],
      ['B', 'C', 2.6, 40],
      ['B', 'D', 1.9, 50],
      ['B', 'E', 3.5, 60],
      ['C', 'D', 2.0, 45],
      ['C', 'E', 3.4, 55],
      ['D', 'E', 2.1, 50],
    ],
    hospitals: [['Test Hospital', 'E']],
  };

  const loaded = buildRoadNetwork(raw);
  if (!loaded.ok) {
    throw new Error(`Internal 5-node test graph failed to build: ${loaded.error}`);
  }
  return loaded.network;
}

/**
 * Test 1: A* and Dijkstra give the exact same cost on 200 random origin-destination pairs
 * on the loaded network under the active SIMULATED BPR time-dependent cost function.
 */
export function testAStarMatchesDijkstra200Pairs(
  network: RoadNetwork,
  costFn: EdgeCostFn,
  pairCount = 200,
  seed = 42,
): SelfTestResult {
  const start = nowMs();

  if (network.nodeIds.length < 2) {
    return {
      id: 'astar-vs-dijkstra-200',
      name: '1. A* vs Dijkstra Equivalence (200 Random OD Pairs)',
      passed: false,
      summary: 'Network requires at least 2 nodes to sample origin-destination pairs.',
      details: [`Loaded node count: ${network.nodeIds.length}`],
      durationMs: nowMs() - start,
    };
  }

  const rng = createSeededRandom(seed);
  const n = network.nodeIds.length;
  let reachablePairs = 0;
  let unreachablePairs = 0;
  let maxAbsDiff = 0;
  let totalDijkstraVisited = 0;
  let totalAStarVisited = 0;
  const mismatches: string[] = [];

  for (let i = 0; i < pairCount; i++) {
    const originIdx = Math.floor(rng() * n);
    let destIdx = Math.floor(rng() * n);
    if (destIdx === originIdx) {
      destIdx = (originIdx + 1) % n;
    }

    const originId = network.nodeIds[originIdx];
    const destId = network.nodeIds[destIdx];
    const departureMin = Math.floor(rng() * MINUTES_PER_DAY);

    const dRes = runDijkstra(network, originId, destId, costFn, departureMin);
    const aRes = runAStar(network, originId, destId, costFn, departureMin);

    if (dRes.ok !== aRes.ok) {
      mismatches.push(
        `Pair #${i + 1} (${originId} -> ${destId} at t=${departureMin}): reachability mismatch (Dijkstra ok=${dRes.ok}, A* ok=${aRes.ok}).`,
      );
      continue;
    }

    if (dRes.ok && aRes.ok) {
      reachablePairs++;
      totalDijkstraVisited += dRes.visitedNodes;
      totalAStarVisited += aRes.visitedNodes;
      const diff = Math.abs(dRes.totalCostMinutes - aRes.totalCostMinutes);
      if (diff > maxAbsDiff) {
        maxAbsDiff = diff;
      }
      if (diff > COST_TOLERANCE_MIN) {
        mismatches.push(
          `Pair #${i + 1} (${originId} -> ${destId} at t=${departureMin}): Dijkstra=${dRes.totalCostMinutes.toFixed(6)} min vs A*=${aRes.totalCostMinutes.toFixed(6)} min (diff=${diff.toExponential(2)}).`,
        );
      }
    } else {
      unreachablePairs++;
    }
  }

  const passed = mismatches.length === 0;
  const avgDijkstraVisited = reachablePairs > 0 ? totalDijkstraVisited / reachablePairs : 0;
  const avgAStarVisited = reachablePairs > 0 ? totalAStarVisited / reachablePairs : 0;

  const details: string[] = [
    `Sampled ${pairCount} random OD pairs (seed=${seed}) across SIMULATED departure times [0, 1439] min.`,
    `Reachable pairs: ${reachablePairs} · Unreachable pairs: ${unreachablePairs}.`,
    `Max |Dijkstra - A*| cost difference: ${maxAbsDiff.toExponential(3)} min (tolerance ${COST_TOLERANCE_MIN.toExponential(0)} min).`,
    `Average nodes settled per reachable query: Dijkstra ${avgDijkstraVisited.toFixed(1)} vs A* ${avgAStarVisited.toFixed(1)}.`,
  ];

  if (!passed) {
    details.push(`Mismatches (${mismatches.length}):`, ...mismatches.slice(0, 5));
  }

  return {
    id: 'astar-vs-dijkstra-200',
    name: '1. A* vs Dijkstra Equivalence (200 Random OD Pairs)',
    passed,
    summary: passed
      ? `All ${pairCount} random OD pairs matched within ${maxAbsDiff.toExponential(2)} min.`
      : `${mismatches.length} of ${pairCount} pairs disagreed between A* and Dijkstra.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 2: On a hand-made 5-node graph, A* matches brute force over all simple paths
 * at several departure times (testing both the active uniform BPR profile and a
 * corridor-differentiated time-varying BPR profile where the optimal path shifts by time of day).
 */
export function testFiveNodeBruteForce(costConfig: BprCostConfig): SelfTestResult {
  const start = nowMs();
  const graph = buildFiveNodeTestNetwork();
  const activeCostFn = createBprTimeCostFn(costConfig);

  // Corridor-differentiated FIFO-safe BPR cost function so morning & evening favor different routes.
  const corridorTimeCostFn: EdgeCostFn = (edge: DirectedEdge, t: number): number => {
    const tod = ((t % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const dMorning = Math.min(Math.abs(tod - 510), MINUTES_PER_DAY - Math.abs(tod - 510));
    const dEvening = Math.min(Math.abs(tod - 1050), MINUTES_PER_DAY - Math.abs(tod - 1050));

    let load = 0.25;
    if (edge.from === 'B' || edge.to === 'B') {
      // Upper corridor congested around 08:30
      load += 1.45 * Math.exp(-0.5 * Math.pow(dMorning / 120, 2));
    } else if (edge.from === 'C' || edge.to === 'C') {
      // Lower corridor congested around 17:30
      load += 1.45 * Math.exp(-0.5 * Math.pow(dEvening / 120, 2));
    } else {
      load += 0.4 * Math.exp(-0.5 * Math.pow(dMorning / 150, 2));
    }
    return bprTravelTimeMinutes(
      edge.freeFlowMin,
      load,
      costConfig.bprAlpha,
      costConfig.bprBeta,
      costConfig.minLoad,
      costConfig.maxLoad,
    );
  };

  const departureTimes = [0, 300, 510, 720, 1050, 1320];
  let totalChecks = 0;
  let totalSimplePaths = 0;
  let maxAbsDiff = 0;
  const failures: string[] = [];

  // Part A: All 20 ordered pairs on the 5-node graph across 6 departure times using active BPR costFn.
  for (const originId of graph.nodeIds) {
    for (const destId of graph.nodeIds) {
      if (originId === destId) {
        continue;
      }
      for (const depMin of departureTimes) {
        totalChecks++;
        const brute = bruteForceShortestSimplePath(graph, originId, destId, activeCostFn, depMin);
        totalSimplePaths += brute.simplePathsEvaluated;
        const aStar = runAStar(graph, originId, destId, activeCostFn, depMin);

        if (!aStar.ok) {
          failures.push(`Active profile ${originId}->${destId} at t=${depMin}: A* failed (${aStar.error}).`);
          continue;
        }
        const diff = Math.abs(aStar.totalCostMinutes - brute.bestCostMinutes);
        if (diff > maxAbsDiff) {
          maxAbsDiff = diff;
        }
        if (diff > COST_TOLERANCE_MIN) {
          failures.push(
            `Active profile ${originId}->${destId} at t=${depMin}: A*=${aStar.totalCostMinutes.toFixed(6)} vs BruteForce=${brute.bestCostMinutes.toFixed(6)}.`,
          );
        }
      }
    }
  }

  // Part B: Corridor-differentiated profile for A -> E at morning (08:30) and evening (17:30)
  let morningPath = '';
  let eveningPath = '';
  for (const depMin of [510, 1050]) {
    totalChecks++;
    const brute = bruteForceShortestSimplePath(graph, 'A', 'E', corridorTimeCostFn, depMin);
    totalSimplePaths += brute.simplePathsEvaluated;
    const aStar = runAStar(graph, 'A', 'E', corridorTimeCostFn, depMin);

    if (!aStar.ok) {
      failures.push(`Corridor profile A->E at t=${depMin}: A* failed (${aStar.error}).`);
      continue;
    }
    if (depMin === 510) {
      morningPath = aStar.pathNodeIds.join(' -> ');
    } else {
      eveningPath = aStar.pathNodeIds.join(' -> ');
    }
    const diff = Math.abs(aStar.totalCostMinutes - brute.bestCostMinutes);
    if (diff > maxAbsDiff) {
      maxAbsDiff = diff;
    }
    if (diff > COST_TOLERANCE_MIN) {
      failures.push(
        `Corridor profile A->E at t=${depMin}: A*=${aStar.totalCostMinutes.toFixed(6)} vs BruteForce=${brute.bestCostMinutes.toFixed(6)}.`,
      );
    }
  }

  const passed = failures.length === 0;
  const details: string[] = [
    `Graph: 5 nodes (A–E), 10 two-way roads (20 directed edges).`,
    `Verified ${totalChecks} queries across ${departureTimes.length} departure times (${departureTimes.join(', ')} min) against ${totalSimplePaths} enumerated simple paths.`,
    `Max |A* - BruteForce| difference: ${maxAbsDiff.toExponential(3)} min.`,
    `Corridor-shift check (SIMULATED): 08:30 optimal A->E = ${morningPath}; 17:30 optimal A->E = ${eveningPath}.`,
  ];

  if (!passed) {
    details.push(`Failures (${failures.length}):`, ...failures.slice(0, 5));
  }

  return {
    id: 'five-node-brute-force',
    name: '2. Hand-Made 5-Node Graph: A* vs Brute Force Over All Simple Paths',
    passed,
    summary: passed
      ? `A* matched exhaustive brute force across all ${totalChecks} queries (${totalSimplePaths} simple paths).`
      : `${failures.length} of ${totalChecks} brute-force comparisons failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 3: FIFO property — departing later on any tested edge never yields an earlier arrival time:
 * t2 > t1 => t2 + cost(e, t2) >= t1 + cost(e, t1).
 */
export function testFifoMonotonicity(
  network: RoadNetwork,
  costFn: EdgeCostFn,
): SelfTestResult {
  const start = nowMs();

  // Select edges to test: always include the longest free-flow-time edges (strictest for FIFO),
  // plus a uniform stride sample up to 200 directed edges total.
  const allEdges = network.directedEdges;
  const testedEdges: DirectedEdge[] = [];

  if (allEdges.length === 0) {
    // Fallback synthetic 10-minute reference edge if an uploaded network has 0 edges.
    testedEdges.push({
      id: 'ref_10min',
      undirectedIndex: 0,
      from: 'ref_a',
      to: 'ref_b',
      km: 10,
      speedKmh: 60,
      freeFlowMin: 10,
    });
  } else if (allEdges.length <= 200) {
    testedEdges.push(...allEdges);
  } else {
    const byLongest = [...allEdges].sort((a, b) => b.freeFlowMin - a.freeFlowMin);
    const seen = new Set<string>();
    for (let i = 0; i < 60 && i < byLongest.length; i++) {
      testedEdges.push(byLongest[i]);
      seen.add(byLongest[i].id);
    }
    const step = Math.max(1, Math.floor(allEdges.length / 140));
    for (let i = 0; i < allEdges.length && testedEdges.length < 200; i += step) {
      if (!seen.has(allEdges[i].id)) {
        testedEdges.push(allEdges[i]);
        seen.add(allEdges[i].id);
      }
    }
  }

  let maxFreeFlowMin = 0;
  let longestEdge = testedEdges[0];
  for (const edge of testedEdges) {
    if (edge.freeFlowMin > maxFreeFlowMin) {
      maxFreeFlowMin = edge.freeFlowMin;
      longestEdge = edge;
    }
  }

  let minSlope = Infinity;
  let intervalsChecked = 0;
  const violations: string[] = [];

  // Check 1-minute increments over a full 24-hour cycle (0..1440) for every tested edge.
  for (let i = 0; i < testedEdges.length; i++) {
    const edge = testedEdges[i];
    let prevT = 0;
    let prevArrival = prevT + costFn(edge, prevT);

    for (let t = 1; t <= MINUTES_PER_DAY; t++) {
      const arrival = t + costFn(edge, t);
      const slope = (arrival - prevArrival) / (t - prevT);
      if (slope < minSlope) {
        minSlope = slope;
      }
      intervalsChecked++;
      if (arrival < prevArrival - FIFO_TOLERANCE_MIN && violations.length < 5) {
        violations.push(
          `Edge ${edge.from}->${edge.to} (t0=${edge.freeFlowMin.toFixed(2)} min): depart ${prevT} -> arrive ${prevArrival.toFixed(4)} > depart ${t} -> arrive ${arrival.toFixed(4)}.`,
        );
      }
      prevT = t;
      prevArrival = arrival;
    }
  }

  // Fine-grained 0.25-minute sweep on the longest-free-flow edge.
  if (longestEdge) {
    const fineStep = 0.25;
    let prevT = 0;
    let prevArrival = prevT + costFn(longestEdge, prevT);
    for (let stepIdx = 1; stepIdx <= MINUTES_PER_DAY * 4; stepIdx++) {
      const t = stepIdx * fineStep;
      const arrival = t + costFn(longestEdge, t);
      const slope = (arrival - prevArrival) / fineStep;
      if (slope < minSlope) {
        minSlope = slope;
      }
      intervalsChecked++;
      if (arrival < prevArrival - FIFO_TOLERANCE_MIN && violations.length < 5) {
        violations.push(
          `Fine sweep on longest edge ${longestEdge.from}->${longestEdge.to}: depart ${prevT} -> arrive ${prevArrival.toFixed(4)} > depart ${t} -> arrive ${arrival.toFixed(4)}.`,
        );
      }
      prevT = t;
      prevArrival = arrival;
    }
  }

  const passed = violations.length === 0;
  const details: string[] = [
    `Checked ${testedEdges.length} directed edge(s) across ${intervalsChecked.toLocaleString()} departure intervals (0–1440 min, plus 0.25-min fine sweep on longest edge).`,
    `Longest tested edge free-flow time t0: ${maxFreeFlowMin.toFixed(3)} min.`,
    `Minimum observed arrival-time slope d(arrival)/dt: ${minSlope.toFixed(5)} (must be >= 0 for FIFO).`,
  ];

  if (!passed) {
    details.push(`FIFO violations detected:`, ...violations);
  }

  return {
    id: 'fifo-monotonicity',
    name: '3. FIFO Property (Arrival Time Never Decreases for Later Departure)',
    passed,
    summary: passed
      ? `FIFO satisfied across ${intervalsChecked.toLocaleString()} intervals (min slope ${minSlope.toFixed(4)}).`
      : `FIFO violated under current assumptions (min slope ${minSlope.toFixed(4)}).`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 4: Invalid inputs (unknown origin, unknown destination, disconnected graph,
 * invalid departure time) return clear, structured errors for both Dijkstra and A*.
 */
export function testInvalidInputsReturnErrors(
  network: RoadNetwork,
  costFn: EdgeCostFn,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const details: string[] = [];

  const validNode = network.nodeIds[0];
  const missingOrigin = '__UNKNOWN_ORIGIN_NODE__';
  const missingDest = '__UNKNOWN_DESTINATION_NODE__';

  // Build a minimal disconnected 4-node graph: {X1-X2} and {Y1-Y2}
  const disconnectedBuild = buildRoadNetwork({
    nodes: {
      X1: [0.0, 0.0],
      X2: [0.0, 0.01],
      Y1: [0.05, 0.05],
      Y2: [0.05, 0.06],
    },
    edges: [
      ['X1', 'X2', 1.5, 40],
      ['Y1', 'Y2', 1.5, 40],
    ],
    hospitals: [],
  });

  if (!disconnectedBuild.ok) {
    return {
      id: 'invalid-inputs',
      name: '4. Invalid Inputs Return Clear Errors',
      passed: false,
      summary: 'Failed to construct disconnected test fixture.',
      details: [disconnectedBuild.error],
      durationMs: nowMs() - start,
    };
  }

  const disconnectedGraph = disconnectedBuild.network;

  const cases: {
    label: string;
    graph: RoadNetwork;
    origin: string;
    dest: string;
    depTime: number;
    expectedCode: string;
  }[] = [
    {
      label: 'Unknown origin node',
      graph: network,
      origin: missingOrigin,
      dest: validNode,
      depTime: 480,
      expectedCode: 'UNKNOWN_ORIGIN',
    },
    {
      label: 'Unknown destination node',
      graph: network,
      origin: validNode,
      dest: missingDest,
      depTime: 480,
      expectedCode: 'UNKNOWN_DESTINATION',
    },
    {
      label: 'Disconnected graph (X1 -> Y2)',
      graph: disconnectedGraph,
      origin: 'X1',
      dest: 'Y2',
      depTime: 480,
      expectedCode: 'UNREACHABLE',
    },
    {
      label: 'Non-finite departure time (NaN)',
      graph: network,
      origin: validNode,
      dest: validNode,
      depTime: Number.NaN,
      expectedCode: 'INVALID_DEPARTURE_TIME',
    },
  ];

  for (const testCase of cases) {
    const dRes = runDijkstra(testCase.graph, testCase.origin, testCase.dest, costFn, testCase.depTime);
    const aRes = runAStar(testCase.graph, testCase.origin, testCase.dest, costFn, testCase.depTime);

    const dOk = !dRes.ok && dRes.errorCode === testCase.expectedCode && dRes.error.trim().length > 0;
    const aOk = !aRes.ok && aRes.errorCode === testCase.expectedCode && aRes.error.trim().length > 0;

    if (!dOk) {
      failures.push(
        `Dijkstra failed "${testCase.label}": expected ${testCase.expectedCode}, got ${dRes.ok ? 'ok=true' : dRes.errorCode}.`,
      );
    }
    if (!aOk) {
      failures.push(
        `A* failed "${testCase.label}": expected ${testCase.expectedCode}, got ${aRes.ok ? 'ok=true' : aRes.errorCode}.`,
      );
    }
    if (dOk && aOk) {
      details.push(`${testCase.label}: both algorithms returned [${dRes.errorCode}] "${dRes.error}"`);
    }
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'invalid-inputs',
    name: '4. Invalid Inputs (Unknown Node, Disconnected Graph, Invalid Time)',
    passed,
    summary: passed
      ? `All ${cases.length * 2} error checks (Dijkstra + A*) returned clear structured errors.`
      : `${failures.length} of ${cases.length * 2} invalid-input checks failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 5: Congestion level boundaries under active editable thresholds
 * (green < yellowMin, yellow in [yellowMin, redMin], red > redMin, closed -> closed).
 */
export function testCongestionLevelBoundaries(
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
): SelfTestResult {
  const start = nowMs();
  const { yellowMin, redMin } = thresholds;

  if (!Number.isFinite(yellowMin) || !Number.isFinite(redMin) || yellowMin <= 0 || redMin <= yellowMin) {
    return {
      id: 'congestion-level-boundaries',
      name: '5. Congestion Level Boundaries',
      passed: false,
      summary: `Invalid congestion thresholds: yellowMin=${yellowMin}, redMin=${redMin} (require 0 < yellowMin < redMin).`,
      details: [`Active thresholds: yellowMin=${yellowMin}, redMin=${redMin}.`],
      durationMs: nowMs() - start,
    };
  }

  const eps = 1e-4;
  const midpoint = (yellowMin + redMin) / 2;
  const checks: { label: string; load: number; closed: boolean; expected: string }[] = [
    { label: 'zero load (0.0)', load: 0, closed: false, expected: 'green' },
    { label: `just below yellow (${(yellowMin - eps).toFixed(4)})`, load: yellowMin - eps, closed: false, expected: 'green' },
    { label: `exact yellow lower bound (${yellowMin.toFixed(4)})`, load: yellowMin, closed: false, expected: 'yellow' },
    { label: `yellow midpoint (${midpoint.toFixed(4)})`, load: midpoint, closed: false, expected: 'yellow' },
    { label: `exact yellow upper bound (${redMin.toFixed(4)})`, load: redMin, closed: false, expected: 'yellow' },
    { label: `just above red (${(redMin + eps).toFixed(4)})`, load: redMin + eps, closed: false, expected: 'red' },
    { label: 'max clamped load (2.0)', load: 2.0, closed: false, expected: 'red' },
    { label: 'closed incident road', load: 0.2, closed: true, expected: 'closed' },
  ];

  const failures: string[] = [];
  const details: string[] = [
    `Active thresholds: green < ${yellowMin.toFixed(2)}, yellow ${yellowMin.toFixed(2)}–${redMin.toFixed(2)}, red > ${redMin.toFixed(2)}.`,
  ];

  for (const check of checks) {
    const actual = classifyCongestionLevel(check.load, thresholds, check.closed);
    if (actual !== check.expected) {
      failures.push(`${check.label}: expected ${check.expected}, got ${actual}.`);
    } else {
      details.push(`${check.label} -> ${actual}`);
    }
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'congestion-level-boundaries',
    name: '5. Congestion Level Boundaries',
    passed,
    summary: passed
      ? `All ${checks.length} boundary cases classified accurately.`
      : `${failures.length} of ${checks.length} boundary checks failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 6: Seeded repeatability — identical seed produces bit-for-bit identical SIMULATED
 * road loads across repeated runs, and changing the seed alters noise when noiseAmplitude > 0.
 */
export function testSeededTrafficRepeatability(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
): SelfTestResult {
  const start = nowMs();

  if (network.undirectedEdges.length === 0) {
    return {
      id: 'seeded-traffic-repeatability',
      name: '6. Seeded Traffic Model Repeatability',
      passed: false,
      summary: 'Network has no road edges to test repeatability.',
      details: ['Loaded undirected road count: 0.'],
      durationMs: nowMs() - start,
    };
  }

  const testTimeMin = Math.round(trafficConfig.morningPeakHour * 60);
  const runA = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, testTimeMin, 0);
  const runB = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, testTimeMin, 0);
  const runDiffSeed = evaluateTrafficSnapshot(
    network,
    { ...trafficConfig, seed: trafficConfig.seed + 1 },
    bprConfig,
    thresholds,
    testTimeMin,
    0,
  );

  let maxSameSeedDiff = 0;
  let diffSeedChangedCount = 0;

  for (let i = 0; i < runA.roads.length; i++) {
    const diffSame = Math.abs(runA.roads[i].baseLoad - runB.roads[i].baseLoad);
    if (diffSame > maxSameSeedDiff) {
      maxSameSeedDiff = diffSame;
    }
    if (Math.abs(runA.roads[i].baseLoad - runDiffSeed.roads[i].baseLoad) > 1e-12) {
      diffSeedChangedCount++;
    }
  }

  const sameSeedOk = maxSameSeedDiff === 0;
  const diffSeedOk = trafficConfig.noiseAmplitude <= 0 || diffSeedChangedCount > 0;
  const passed = sameSeedOk && diffSeedOk;

  const details: string[] = [
    `Evaluated ${runA.roads.length} two-way roads twice with seed=${trafficConfig.seed} at Monday t=${testTimeMin} min.`,
    `Max |Run A - Run B| load difference with same seed: ${maxSameSeedDiff.toExponential(3)} (expected 0).`,
    `Roads with different SIMULATED load using seed=${trafficConfig.seed + 1}: ${diffSeedChangedCount}/${runA.roads.length} (noiseAmplitude=${trafficConfig.noiseAmplitude}).`,
  ];

  return {
    id: 'seeded-traffic-repeatability',
    name: '6. Seeded Traffic Model Repeatability',
    passed,
    summary: passed
      ? `Exact repeatability verified across ${runA.roads.length} roads (max diff 0; seed+1 altered ${diffSeedChangedCount} roads).`
      : !sameSeedOk
        ? `Repeatability failed: same seed differed by ${maxSameSeedDiff.toExponential(2)}.`
        : 'Changing seed produced no load change despite positive noise amplitude.',
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 7: Peak hours produce higher SIMULATED mean road load than off-peak hours.
 */
export function testPeaksHigherThanOffPeak(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
): SelfTestResult {
  const start = nowMs();

  if (network.undirectedEdges.length === 0) {
    return {
      id: 'peaks-higher-than-offpeak',
      name: '7. Peak Hours Higher Load Than Off-Peak Hours',
      passed: false,
      summary: 'Network has no road edges to evaluate peak vs off-peak loads.',
      details: ['Loaded undirected road count: 0.'],
      durationMs: nowMs() - start,
    };
  }

  const amPeakMin = Math.round(trafficConfig.morningPeakHour * 60);
  const pmPeakMin = Math.round(trafficConfig.eveningPeakHour * 60);
  const nightOffPeakMin = 3 * 60; // 03:00
  const middayOffPeakMin = 13 * 60; // 13:00

  const amPeak = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, amPeakMin, 0);
  const pmPeak = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, pmPeakMin, 0);
  const nightOffPeak = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, nightOffPeakMin, 0);
  const middayOffPeak = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, middayOffPeakMin, 0);
  const weekendAmPeak = evaluateTrafficSnapshot(network, trafficConfig, bprConfig, thresholds, amPeakMin, 5);

  const amBeatsNight = amPeak.avgBaseLoad > nightOffPeak.avgBaseLoad;
  const amBeatsMidday = amPeak.avgBaseLoad > middayOffPeak.avgBaseLoad;
  const pmBeatsNight = pmPeak.avgBaseLoad > nightOffPeak.avgBaseLoad;
  const pmBeatsMidday = pmPeak.avgBaseLoad > middayOffPeak.avgBaseLoad;

  const passed = amBeatsNight && amBeatsMidday && pmBeatsNight && pmBeatsMidday;

  const details: string[] = [
    `Weekday SIMULATED mean load — Morning peak (${trafficConfig.morningPeakHour.toFixed(2)}h): ${amPeak.avgBaseLoad.toFixed(4)} | Evening peak (${trafficConfig.eveningPeakHour.toFixed(2)}h): ${pmPeak.avgBaseLoad.toFixed(4)}.`,
    `Weekday SIMULATED mean load — Night off-peak (03:00): ${nightOffPeak.avgBaseLoad.toFixed(4)} | Midday off-peak (13:00): ${middayOffPeak.avgBaseLoad.toFixed(4)}.`,
    `Saturday SIMULATED mean load at morning peak (${trafficConfig.morningPeakHour.toFixed(2)}h, weekendFactor=${trafficConfig.weekendFactor}): ${weekendAmPeak.avgBaseLoad.toFixed(4)}.`,
    `Comparisons: AM > 03:00 (${amBeatsNight}), AM > 13:00 (${amBeatsMidday}), PM > 03:00 (${pmBeatsNight}), PM > 13:00 (${pmBeatsMidday}).`,
  ];

  return {
    id: 'peaks-higher-than-offpeak',
    name: '7. Peak Hours Higher Load Than Off-Peak Hours',
    passed,
    summary: passed
      ? `Morning (${amPeak.avgBaseLoad.toFixed(3)}) and evening (${pmPeak.avgBaseLoad.toFixed(3)}) peaks exceeded off-peak 03:00 (${nightOffPeak.avgBaseLoad.toFixed(3)}) and 13:00 (${middayOffPeak.avgBaseLoad.toFixed(3)}).`
      : 'At least one rush-hour peak did not exceed off-peak mean SIMULATED load under current settings.',
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Reference 6-node network with a shorter central arterial (W -> C1 -> C2 -> E) and
 * a longer peripheral bypass (W -> B1 -> B2 -> E) used only if the loaded graph has
 * no alternate corridors (e.g. a small tree).
 */
function buildPeakBypassReferenceNetwork(): RoadNetwork {
  const raw: RawNetworkJson = {
    nodes: {
      West: [0.0, -0.02],
      Center1: [0.0, -0.005],
      Center2: [0.0, 0.005],
      East: [0.0, 0.02],
      Bypass1: [0.035, -0.01],
      Bypass2: [0.035, 0.01],
    },
    edges: [
      ['West', 'Center1', 1.8, 50],
      ['Center1', 'Center2', 1.3, 50],
      ['Center2', 'East', 1.8, 50],
      ['West', 'Bypass1', 4.3, 55],
      ['Bypass1', 'Bypass2', 2.4, 55],
      ['Bypass2', 'East', 4.3, 55],
    ],
    hospitals: [['Reference Hospital', 'East']],
  };
  const built = buildRoadNetwork(raw);
  if (!built.ok) {
    throw new Error(`Reference bypass network failed to build: ${built.error}`);
  }
  return built.network;
}

/**
 * Test 8: With a Random Forest model trained on SIMULATED peak vs off-peak history
 * (Weeks 1–3 train, Week 4 test), the route chosen at 09:00 can differ from the route
 * chosen at 03:00 using the Dijkstra/A* engine from Prompt 1 (with an example pair).
 */
export function testPredictionChangesRoute09vs03(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
): SelfTestResult {
  const start = nowMs();

  const model =
    preTrainedModel ??
    trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);

  let example = findDivergentRouteExample(network, model, costConfig, 0);
  let sourceLabel = 'loaded network';
  let evalSummary = model.evaluation;

  if (!example) {
    const refNet = buildPeakBypassReferenceNetwork();
    const refModel = trainPredictionModel(refNet, trafficConfig, costConfig, predictionConfig);
    example = findDivergentRouteExample(refNet, refModel, costConfig, 0);
    sourceLabel = '6-node central-vs-bypass reference graph (loaded graph had no divergent pair)';
    evalSummary = refModel.evaluation;
  }

  if (!example) {
    return {
      id: 'prediction-changes-route-09-vs-03',
      name: '8. Prediction-Driven Routing: 09:00 Route Differs from 03:00 Route',
      passed: false,
      summary: 'No origin-destination pair produced a different route at 09:00 vs 03:00 under current traffic/prediction settings.',
      details: [
        `Trained Random Forest on Weeks 1–3 (Week 4 MAE=${evalSummary.randomForest.mae.toFixed(4)}, RMSE=${evalSummary.randomForest.rmse.toFixed(4)}).`,
        'Check that peak load height and central-vs-peripheral road importance differ enough for BPR congestion to favor an alternate corridor at 09:00.',
      ],
      durationMs: nowMs() - start,
    };
  }

  const dijkstraOk = example.dijkstraMatchesAt03 && example.dijkstraMatchesAt09;
  const path03Preview =
    example.routeAt03.pathNodeIds.length <= 8
      ? example.routeAt03.pathNodeIds.join(' -> ')
      : `${example.routeAt03.pathNodeIds.slice(0, 4).join(' -> ')} -> ... (${example.routeAt03.pathNodeIds.length} nodes) -> ${example.routeAt03.pathNodeIds[example.routeAt03.pathNodeIds.length - 1]}`;
  const path09Preview =
    example.routeAt09.pathNodeIds.length <= 8
      ? example.routeAt09.pathNodeIds.join(' -> ')
      : `${example.routeAt09.pathNodeIds.slice(0, 4).join(' -> ')} -> ... (${example.routeAt09.pathNodeIds.length} nodes) -> ${example.routeAt09.pathNodeIds[example.routeAt09.pathNodeIds.length - 1]}`;

  return {
    id: 'prediction-changes-route-09-vs-03',
    name: '8. Prediction-Driven Routing: 09:00 Route Differs from 03:00 Route',
    passed: dijkstraOk,
    summary: dijkstraOk
      ? `Example pair ${example.originId} → ${example.destinationId} (${sourceLabel}) switched routes between 03:00 and 09:00 (${example.pairsDiffered}/${example.pairsChecked} candidate pairs differed).`
      : `Route changed at 09:00 vs 03:00 for ${example.originId} → ${example.destinationId}, but Dijkstra and A* disagreed.`,
    details: [
      `Source: ${sourceLabel}. Week 4 RF test MAE=${evalSummary.randomForest.mae.toFixed(4)}, RMSE=${evalSummary.randomForest.rmse.toFixed(4)}.`,
      `Example OD pair: ${example.originId} -> ${example.destinationId} (Monday, SIMULATED RF predictions).`,
      `03:00 off-peak route (${example.routeAt03.totalCostMinutes.toFixed(2)} min, ${example.routeAt03.totalDistanceKm.toFixed(2)} km): ${path03Preview}`,
      `09:00 morning-peak route (${example.routeAt09.totalCostMinutes.toFixed(2)} min, ${example.routeAt09.totalDistanceKm.toFixed(2)} km): ${path09Preview}`,
      `Dijkstra vs A* agreement on predicted costs: 03:00=${example.dijkstraMatchesAt03}, 09:00=${example.dijkstraMatchesAt09}.`,
    ],
    durationMs: nowMs() - start,
  };
}

/**
 * Test 9: Route Comparison produces valid simple paths (start=origin, end=dest, connected
 * existing edges, matching distance, no cycles, Dijkstra/A* agreement) for all three
 * strategies: (1) shortest by distance, (2) fastest current traffic, (3) fastest predicted traffic,
 * and handles disconnected graphs cleanly with "no route".
 */
export function testRouteComparisonValidPaths(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
): SelfTestResult {
  const start = nowMs();

  if (network.nodeIds.length < 2) {
    return {
      id: 'route-comparison-valid-paths',
      name: '9. Route Comparison: All Three Routes Are Valid Paths',
      passed: false,
      summary: 'Network requires at least 2 nodes to test route comparison.',
      details: [`Loaded node count: ${network.nodeIds.length}.`],
      durationMs: nowMs() - start,
    };
  }

  const model =
    preTrainedModel ??
    trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);

  // Sample up to 10 deterministic OD pairs (including hospital destinations if present)
  const rng = createSeededRandom(314);
  const n = network.nodeIds.length;
  const pairs: [string, string][] = [];

  if (network.hospitals.length > 0) {
    const hNode = network.hospitals[0].nodeId;
    const altOrigin = network.nodeIds.find((id) => id !== hNode) ?? network.nodeIds[0];
    pairs.push([altOrigin, hNode]);
  }

  while (pairs.length < 10) {
    const i = Math.floor(rng() * n);
    let j = Math.floor(rng() * n);
    if (j === i) j = (i + 1) % n;
    pairs.push([network.nodeIds[i], network.nodeIds[j]]);
  }

  let reachablePairs = 0;
  let validPathsChecked = 0;
  const failures: string[] = [];

  for (const [originId, destId] of pairs) {
    const cmp = compareRoutes(
      network,
      originId,
      destId,
      540, // 09:00
      0, // Monday
      trafficConfig,
      costConfig,
      model,
    );

    if (!cmp.hasRoute) {
      // Every strategy should consistently report ok=false if disconnected
      for (const route of cmp.routes) {
        if (route.ok) {
          failures.push(`${originId}->${destId}: hasRoute=false yet ${route.label} returned ok=true.`);
        }
      }
      continue;
    }

    reachablePairs++;
    for (const route of cmp.routes) {
      if (!route.ok) {
        failures.push(`${originId}->${destId}: ${route.label} failed (${route.error ?? 'unknown error'}).`);
        continue;
      }
      if (!route.validation.valid) {
        failures.push(
          `${originId}->${destId}: ${route.label} invalid path — ${route.validation.errors.join('; ')}`,
        );
      } else {
        validPathsChecked++;
      }
      if (!route.dijkstraAgreed) {
        failures.push(`${originId}->${destId}: ${route.label} Dijkstra/A* cost mismatch.`);
      }
      if (route.scoredMinutes === null || !Number.isFinite(route.scoredMinutes) || route.scoredMinutes < 0) {
        failures.push(`${originId}->${destId}: ${route.label} invalid scoredMinutes (${route.scoredMinutes}).`);
      }
      // Guard: distance-only route must never be flagged time-based or labeled "fastest"
      if (route.id === 'shortest-distance' && (route.isTimeBased || route.label.toLowerCase().includes('fastest'))) {
        failures.push(`Distance route must never be called "fastest": got "${route.label}".`);
      }
    }
  }

  // Also verify clean "no route" on a disconnected fixture
  const disconnectedBuild = buildRoadNetwork({
    nodes: {
      P1: [0.0, 0.0],
      P2: [0.0, 0.01],
      Q1: [0.05, 0.05],
      Q2: [0.05, 0.06],
    },
    edges: [
      ['P1', 'P2', 1.5, 40],
      ['Q1', 'Q2', 1.5, 40],
    ],
    hospitals: [],
  });
  let noRouteCheckOk = false;
  if (disconnectedBuild.ok) {
    const discModel = trainPredictionModel(
      disconnectedBuild.network,
      trafficConfig,
      costConfig,
      predictionConfig,
    );
    const discCmp = compareRoutes(
      disconnectedBuild.network,
      'P1',
      'Q2',
      540,
      0,
      trafficConfig,
      costConfig,
      discModel,
    );
    noRouteCheckOk =
      !discCmp.hasRoute &&
      discCmp.routes.every((r) => !r.ok) &&
      discCmp.explanationSentence.toLowerCase().includes('no route');
    if (!noRouteCheckOk) {
      failures.push('Disconnected fixture did not cleanly report "no route" across all 3 strategies.');
    }
  }

  const passed = failures.length === 0 && validPathsChecked > 0 && noRouteCheckOk;
  const details: string[] = [
    `Tested ${pairs.length} OD pairs at 09:00 Monday: ${reachablePairs} reachable pairs (${validPathsChecked} individual route paths validated across shortest-distance, fastest-current, and fastest-predicted).`,
    `Verified path endpoints, existing adjacency edges, non-cyclicity, exact edge-sum distances, A* vs Dijkstra agreement, and non-"fastest" labeling for distance route.`,
    `Disconnected "no route" check: ${noRouteCheckOk ? 'cleanly returned hasRoute=false and "No route" explanation.' : 'FAILED.'}`,
  ];
  if (failures.length > 0) {
    details.push(`Failures (${failures.length}):`, ...failures.slice(0, 5));
  }

  return {
    id: 'route-comparison-valid-paths',
    name: '9. Route Comparison: All Three Routes Are Valid Paths',
    passed,
    summary: passed
      ? `Validated ${validPathsChecked} paths across ${reachablePairs} OD pairs (all 3 strategies) plus clean "no route" handling.`
      : `${failures.length} validation failure(s) detected in route comparison.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 10: Public transport fleet sizing formula:
 * cycle time = (1 + returnTripFactor) * tripTime + layoverMinutes (default 2 * trip + 5)
 * buses needed = ceil(cycle / headway), plus sufficiency check.
 */
export function testTransitFleetFormula(
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const details: string[] = [];

  const stdAssumptions: TransitAssumptions = {
    dwellSecondsPerStop: 30,
    layoverMinutes: 5,
    returnTripFactor: 1.0,
  };

  // Case 1: exact boundary (2 * 20 + 5 = 45; ceil(45 / 15) = 3)
  const c1 = computeFleetCheck(20, 15, 3, stdAssumptions);
  if (Math.abs(c1.cycleTimeMin - 45) > 1e-9 || c1.busesNeeded !== 3 || !c1.fleetEnough || c1.surplusOrShortfall !== 0) {
    failures.push(`Exact boundary failed: got cycle=${c1.cycleTimeMin}, buses=${c1.busesNeeded}, enough=${c1.fleetEnough}.`);
  } else {
    details.push(`Exact boundary: trip=20 min, layover=5 min, headway=15 min -> cycle=${c1.cycleTimeMin} min, busesNeeded=${c1.busesNeeded}, fleet=3 => enough.`);
  }

  // Case 2: fractional ceiling (2 * 20.1 + 5 = 45.2; ceil(45.2 / 15) = 4; fleet 3 => shortfall -1)
  const c2 = computeFleetCheck(20.1, 15, 3, stdAssumptions);
  if (Math.abs(c2.cycleTimeMin - 45.2) > 1e-9 || c2.busesNeeded !== 4 || c2.fleetEnough || c2.surplusOrShortfall !== -1) {
    failures.push(`Ceiling boundary failed: got cycle=${c2.cycleTimeMin}, buses=${c2.busesNeeded}, enough=${c2.fleetEnough}.`);
  } else {
    details.push(`Ceiling round-up: trip=20.1 min, layover=5 min, headway=15 min -> cycle=${c2.cycleTimeMin.toFixed(1)} min, busesNeeded=${c2.busesNeeded}, fleet=3 => shortfall (${c2.surplusOrShortfall}).`);
  }

  // Case 3: Active editable assumptions check
  const tripSample = 14.5;
  const headwaySample = 12;
  const expectedCycle = (1 + Math.max(0, assumptions.returnTripFactor)) * tripSample + Math.max(0, assumptions.layoverMinutes);
  const expectedBuses = Math.max(1, Math.ceil(expectedCycle / headwaySample));
  const c3 = computeFleetCheck(tripSample, headwaySample, expectedBuses + 1, assumptions);
  if (Math.abs(c3.cycleTimeMin - expectedCycle) > 1e-9 || c3.busesNeeded !== expectedBuses || !c3.fleetEnough) {
    failures.push(`Active assumptions check failed: expected cycle=${expectedCycle}, buses=${expectedBuses}, got cycle=${c3.cycleTimeMin}, buses=${c3.busesNeeded}.`);
  } else {
    details.push(`Active editable assumptions (layover=${assumptions.layoverMinutes} min, returnFactor=${assumptions.returnTripFactor}): trip=14.5 min, headway=12 min -> cycle=${c3.cycleTimeMin.toFixed(2)} min, busesNeeded=${c3.busesNeeded}.`);
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'transit-fleet-formula',
    name: '10. Public Transport Fleet Formula (Cycle Time & Buses Needed)',
    passed,
    summary: passed
      ? 'All 3 fleet sizing formula and ceiling/sufficiency boundary checks passed.'
      : `${failures.length} fleet formula check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 11: Public transport path validation accepts connected junction sequences
 * and rejects disconnected sequences, unknown junctions, and too-short sequences.
 */
export function testTransitPathValidation(network: RoadNetwork): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const details: string[] = [];

  // 1) Generated sample bus routes on loaded network must be valid connected paths
  const sampleRoutes = generateSampleBusRoutes(network);
  if (sampleRoutes.length === 0) {
    failures.push('No sample bus routes could be generated on the loaded network.');
  } else {
    for (const route of sampleRoutes) {
      const check = validateTransitJunctionSequence(network, route.junctionIds);
      if (!check.valid) {
        failures.push(`Sample route ${route.code} failed validation: ${check.errors.join('; ')}`);
      } else {
        details.push(`Sample route ${route.code} (${route.junctionIds.length} junctions, ${check.edges.length} road segments): valid connected path.`);
      }
    }
  }

  // 2) Unknown junction rejected
  const validNode = network.nodeIds[0];
  const unknownCheck = validateTransitJunctionSequence(network, [validNode, '__UNKNOWN_JUNCTION__']);
  if (unknownCheck.valid || unknownCheck.errors.length === 0) {
    failures.push('Unknown junction sequence was not rejected.');
  } else {
    details.push(`Unknown junction rejected cleanly: "${unknownCheck.errors[0]}"`);
  }

  // 3) Single-junction sequence rejected
  const shortCheck = validateTransitJunctionSequence(network, [validNode]);
  if (shortCheck.valid || shortCheck.errors.length === 0) {
    failures.push('Single-junction sequence was not rejected.');
  } else {
    details.push(`Single-junction sequence rejected cleanly: "${shortCheck.errors[0]}"`);
  }

  // 4) Disconnected junction pair rejected (tested on a 3-node A-B-C line where A -> C has no direct edge)
  const lineBuild = buildRoadNetwork({
    nodes: {
      J1: [0.0, 0.0],
      J2: [0.0, 0.01],
      J3: [0.0, 0.02],
    },
    edges: [
      ['J1', 'J2', 1.2, 40],
      ['J2', 'J3', 1.2, 40],
    ],
    hospitals: [],
  });
  if (lineBuild.ok) {
    const connectedLine = validateTransitJunctionSequence(lineBuild.network, ['J1', 'J2', 'J3']);
    const skippedEdge = validateTransitJunctionSequence(lineBuild.network, ['J1', 'J3']);
    if (!connectedLine.valid) {
      failures.push(`Connected sequence J1->J2->J3 unexpectedly failed: ${connectedLine.errors.join('; ')}`);
    }
    if (skippedEdge.valid || !skippedEdge.errors.some((e) => e.toLowerCase().includes('disconnected'))) {
      failures.push('Non-adjacent junction sequence J1->J3 was not rejected as disconnected.');
    } else {
      details.push(`Disconnected jump J1 -> J3 rejected cleanly: "${skippedEdge.errors[0]}"`);
    }
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'transit-path-validation',
    name: '11. Public Transport Proposed Path Validation (Connected Road Path)',
    passed,
    summary: passed
      ? `Validated ${sampleRoutes.length} sample routes and confirmed rejection of disconnected, unknown, and too-short sequences.`
      : `${failures.length} transit path validation check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 12: Higher ambulance severity (higher queue-bypass share) never produces a
 * longer estimated travel time on the exact same SIMULATED traffic, and A* agrees with
 * Dijkstra under ambulance queue-bypass costs.
 */
export function testAmbulanceSeverityMonotonicity(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  bypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();

  if (network.nodeIds.length < 2) {
    return {
      id: 'ambulance-severity-monotonicity',
      name: '12. Ambulance Severity Monotonicity (Higher Severity Never Longer ETA)',
      passed: false,
      summary: 'Network requires at least 2 nodes to test ambulance severity monotonicity.',
      details: [`Loaded node count: ${network.nodeIds.length}.`],
      durationMs: nowMs() - start,
    };
  }

  const cBypass = getBypassShareForSeverity('critical', bypassAssumptions);
  const uBypass = getBypassShareForSeverity('urgent', bypassAssumptions);
  const rBypass = getBypassShareForSeverity('routine', bypassAssumptions);

  const failures: string[] = [];
  const details: string[] = [
    `Active queue-bypass assumptions (ASSUMPTION, not measured): critical=${cBypass.toFixed(2)}, urgent=${uBypass.toFixed(2)}, routine=${rBypass.toFixed(2)}.`,
  ];

  if (cBypass + 1e-12 < uBypass || uBypass + 1e-12 < rBypass) {
    failures.push(
      `Queue-bypass assumptions violate severity ordering (expected critical >= urgent >= routine; got ${cBypass.toFixed(2)}, ${uBypass.toFixed(2)}, ${rBypass.toFixed(2)}).`,
    );
  }

  // Sample up to 12 deterministic OD pairs prioritizing hospitals as destinations
  const rng = createSeededRandom(911);
  const pairs: { originId: string; destId: string; label: string }[] = [];
  const n = network.nodeIds.length;

  for (let hIdx = 0; hIdx < Math.min(network.hospitals.length, 4); hIdx++) {
    const hosp = network.hospitals[hIdx];
    const originCandidate =
      network.nodeIds[(Math.floor(rng() * n) + hIdx * 7) % n];
    const originId =
      originCandidate === hosp.nodeId
        ? network.nodeIds.find((id) => id !== hosp.nodeId) ?? originCandidate
        : originCandidate;
    if (originId !== hosp.nodeId) {
      pairs.push({ originId, destId: hosp.nodeId, label: hosp.name });
    }
  }

  while (pairs.length < 12) {
    const i = Math.floor(rng() * n);
    let j = Math.floor(rng() * n);
    if (j === i) j = (i + 1) % n;
    pairs.push({
      originId: network.nodeIds[i],
      destId: network.nodeIds[j],
      label: `Node ${network.nodeIds[j]}`,
    });
  }

  const testTimes = [510, 1050]; // 08:30 AM peak, 17:30 PM peak
  let checkedReachable = 0;
  let maxSavedMin = 0;
  let exampleLine = '';

  for (const depMin of testTimes) {
    const critCost = createAmbulanceCostFn(
      network,
      'critical',
      bypassAssumptions,
      trafficConfig,
      costConfig,
      0,
    );

    for (const pair of pairs) {
      const crit = planAmbulanceRoute(
        network,
        pair.originId,
        pair.destId,
        pair.label,
        'critical',
        bypassAssumptions,
        depMin,
        0,
        trafficConfig,
        costConfig,
        thresholds,
      );
      const urg = planAmbulanceRoute(
        network,
        pair.originId,
        pair.destId,
        pair.label,
        'urgent',
        bypassAssumptions,
        depMin,
        0,
        trafficConfig,
        costConfig,
        thresholds,
      );
      const rout = planAmbulanceRoute(
        network,
        pair.originId,
        pair.destId,
        pair.label,
        'routine',
        bypassAssumptions,
        depMin,
        0,
        trafficConfig,
        costConfig,
        thresholds,
      );

      if (!crit.ok && !urg.ok && !rout.ok) {
        continue;
      }

      if (!crit.ok || !urg.ok || !rout.ok) {
        failures.push(
          `${pair.originId}->${pair.destId} @ t=${depMin}: reachability disagreed across severities.`,
        );
        continue;
      }

      checkedReachable++;

      if (crit.etaMinutes > urg.etaMinutes + COST_TOLERANCE_MIN) {
        failures.push(
          `${pair.originId}->${pair.destId} @ t=${depMin}: critical (${crit.etaMinutes.toFixed(4)} min) > urgent (${urg.etaMinutes.toFixed(4)} min).`,
        );
      }
      if (urg.etaMinutes > rout.etaMinutes + COST_TOLERANCE_MIN) {
        failures.push(
          `${pair.originId}->${pair.destId} @ t=${depMin}: urgent (${urg.etaMinutes.toFixed(4)} min) > routine (${rout.etaMinutes.toFixed(4)} min).`,
        );
      }

      const saved = rout.etaMinutes - crit.etaMinutes;
      if (saved >= maxSavedMin) {
        maxSavedMin = saved;
        exampleLine = `Example (${pair.originId} → ${pair.label} @ ${depMin === 510 ? '08:30' : '17:30'}): critical=${crit.etaMinutes.toFixed(2)} min ≤ urgent=${urg.etaMinutes.toFixed(2)} min ≤ routine=${rout.etaMinutes.toFixed(2)} min.`;
      }

      // Cross-check A* vs Dijkstra on the first reachable query per time slot
      if (checkedReachable <= 2) {
        const dijk = runDijkstra(network, pair.originId, pair.destId, critCost, depMin);
        if (!dijk.ok || Math.abs(dijk.totalCostMinutes - crit.etaMinutes) > COST_TOLERANCE_MIN) {
          failures.push(
            `${pair.originId}->${pair.destId} @ t=${depMin}: A* (${crit.etaMinutes.toFixed(4)}) disagreed with Dijkstra (${dijk.ok ? dijk.totalCostMinutes.toFixed(4) : dijk.error}).`,
          );
        }
      }
    }
  }

  if (checkedReachable === 0) {
    failures.push('No reachable origin-destination pairs were found in the loaded network.');
  } else {
    details.push(
      `Checked ${checkedReachable} reachable (OD, peak-time) queries: critical ≤ urgent ≤ routine held on ${checkedReachable - failures.length}/${checkedReachable} checks.`,
    );
    if (exampleLine) {
      details.push(exampleLine);
    }
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures.slice(0, 6));
  }

  return {
    id: 'ambulance-severity-monotonicity',
    name: '12. Ambulance Severity Monotonicity (Higher Severity Never Longer ETA)',
    passed,
    summary: passed
      ? `Verified critical ≤ urgent ≤ routine ETA across ${checkedReachable} SIMULATED traffic queries (max critical-vs-routine difference ${maxSavedMin.toFixed(2)} min).`
      : `${failures.length} ambulance severity monotonicity check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 13: Exhaustively verifies ambulance trip status transitions across all 16
 * (from, to) pairs among Ready, Active, Completed, Cancelled:
 * ONLY Ready -> Active, Active -> Completed, and Active -> Cancelled are permitted.
 */
export function testAmbulanceStatusTransitions(): SelfTestResult {
  const start = nowMs();

  const allowedSet = new Set<string>([
    'Ready->Active',
    'Active->Completed',
    'Active->Cancelled',
  ]);

  const failures: string[] = [];
  let allowedPassed = 0;
  let blockedPassed = 0;

  for (const from of AMBULANCE_STATUSES) {
    for (const to of AMBULANCE_STATUSES) {
      const key = `${from}->${to}`;
      const expectedAllowed = allowedSet.has(key);
      const res = transitionTripStatus(from, to);

      if (res.ok !== expectedAllowed) {
        failures.push(
          `Transition ${key}: expected ok=${expectedAllowed}, got ok=${res.ok}.`,
        );
      } else if (expectedAllowed) {
        allowedPassed++;
      } else {
        if (res.ok === false && res.error.length > 0) {
          blockedPassed++;
        } else {
          failures.push(`Rejected transition ${key} did not return a clear error message.`);
        }
      }
    }
  }

  const passed = failures.length === 0 && allowedPassed === 3 && blockedPassed === 13;
  const details: string[] = [
    'Allowed transitions verified (3/3): Ready → Active, Active → Completed, Active → Cancelled.',
    `Disallowed transitions rejected with error messages (${blockedPassed}/13): including Ready → Completed, Ready → Cancelled, Completed → Active, Cancelled → Active, and all self-transitions.`,
  ];

  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'ambulance-status-transitions',
    name: '13. Ambulance Trip Status Transitions (Ready → Active → Completed / Cancelled)',
    passed,
    summary: passed
      ? `All 16 status transition pairs verified: 3 allowed, 13 rejected with clear errors.`
      : `${failures.length} status transition rule violation(s) detected.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 14: Role-based access control (RBAC) predicates enforce strict separation
 * between user, bus_operator, ambulance (requiring valid code), admin, and suspended accounts.
 */
export function testRbacAccessControlPredicates(): SelfTestResult {
  const start = nowMs();

  const base: Omit<UserProfileRecord, 'role' | 'status' | 'ambulanceCode'> = {
    uid: 'test_uid_1',
    email: 'test@example.com',
    displayName: 'Test Account',
    assignedBusRouteIds: [],
    createdAtMs: 0,
    updatedAtMs: 0,
  };

  const checks: { label: string; ok: boolean }[] = [
    { label: 'Signed-out cannot open Admin', ok: !canAccessAdminPages(null) },
    { label: 'Signed-out cannot open Ambulance', ok: !canAccessAmbulancePages(null) },
    {
      label: 'Regular user cannot open Admin',
      ok: !canAccessAdminPages({ ...base, role: 'user', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Regular user cannot open Ambulance',
      ok: !canAccessAmbulancePages({ ...base, role: 'user', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Bus operator cannot open Admin or Ambulance',
      ok:
        !canAccessAdminPages({ ...base, role: 'bus_operator', status: 'active', ambulanceCode: '' }) &&
        !canAccessAmbulancePages({ ...base, role: 'bus_operator', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Bus operator can submit transit proposals but cannot approve/reject',
      ok:
        canSubmitTransitProposals({ ...base, role: 'bus_operator', status: 'active', ambulanceCode: '' }) &&
        !canReviewTransitProposals({ ...base, role: 'bus_operator', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Ambulance with valid code can open Ambulance but not Admin',
      ok:
        canAccessAmbulancePages({ ...base, role: 'ambulance', status: 'active', ambulanceCode: 'AMB-101' }) &&
        !canAccessAdminPages({ ...base, role: 'ambulance', status: 'active', ambulanceCode: 'AMB-101' }),
    },
    {
      label: 'Ambulance without code is denied Ambulance access',
      ok: !canAccessAmbulancePages({ ...base, role: 'ambulance', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Active admin can open Admin, Ambulance, and review proposals',
      ok:
        canAccessAdminPages({ ...base, role: 'admin', status: 'active', ambulanceCode: '' }) &&
        canAccessAmbulancePages({ ...base, role: 'admin', status: 'active', ambulanceCode: '' }) &&
        canReviewTransitProposals({ ...base, role: 'admin', status: 'active', ambulanceCode: '' }),
    },
    {
      label: 'Suspended admin loses all privileged access',
      ok:
        !canAccessAdminPages({ ...base, role: 'admin', status: 'suspended', ambulanceCode: '' }) &&
        !canAccessAmbulancePages({ ...base, role: 'admin', status: 'suspended', ambulanceCode: '' }) &&
        !canReviewTransitProposals({ ...base, role: 'admin', status: 'suspended', ambulanceCode: '' }),
    },
    {
      label: 'Ambulance code format validator accepts AMB-101 and rejects malformed codes',
      ok: isValidAmbulanceCodeFormat('AMB-101') && !isValidAmbulanceCodeFormat('bad code!'),
    },
    {
      label: 'Suspended profile detector identifies suspended accounts accurately',
      ok:
        isSuspendedProfile({ ...base, role: 'user', status: 'suspended', ambulanceCode: '' }) &&
        !isSuspendedProfile({ ...base, role: 'user', status: 'active', ambulanceCode: '' }) &&
        !isSuspendedProfile(null),
    },
    {
      label: 'Email format validator rejects malformed addresses and accepts valid emails',
      ok:
        isValidEmailFormat('operator@city.gov') &&
        !isValidEmailFormat('not-an-email') &&
        !isValidEmailFormat('a@b'),
    },
    {
      label: 'Assigned bus route validator checks every element (not just index 0) and enforces max 20',
      ok:
        isValidAssignedRouteIds(['route-b1', 'route_b2']) &&
        !isValidAssignedRouteIds(['route-b1', 'bad route!']) &&
        !isValidAssignedRouteIds(Array.from({ length: 21 }, (_, idx) => `route-${idx}`)),
    },
    {
      label: 'Admin guard blocks self-demotion and self-suspension',
      ok: (() => {
        const actorAdmin: UserProfileRecord = {
          ...base,
          uid: 'admin_1',
          role: 'admin',
          status: 'active',
          ambulanceCode: '',
        };
        return (
          !canModifyAdminRoleOrStatus(actorAdmin, actorAdmin, 'user', 'active', 2).allowed &&
          !canModifyAdminRoleOrStatus(actorAdmin, actorAdmin, 'admin', 'suspended', 2).allowed
        );
      })(),
    },
    {
      label: 'Admin guard protects last active administrator from demotion or suspension',
      ok: (() => {
        const actorAdmin: UserProfileRecord = {
          ...base,
          uid: 'admin_1',
          role: 'admin',
          status: 'active',
          ambulanceCode: '',
        };
        const otherAdmin: UserProfileRecord = {
          ...base,
          uid: 'admin_2',
          role: 'admin',
          status: 'active',
          ambulanceCode: '',
        };
        return (
          !canModifyAdminRoleOrStatus(actorAdmin, otherAdmin, 'user', 'active', 1).allowed &&
          !canModifyAdminRoleOrStatus(actorAdmin, otherAdmin, 'admin', 'suspended', 1).allowed &&
          canModifyAdminRoleOrStatus(actorAdmin, otherAdmin, 'user', 'active', 2).allowed
        );
      })(),
    },
  ];

  const failed = checks.filter((c) => !c.ok);
  const passed = failed.length === 0;
  const details: string[] = [
    `Verified ${checks.length - failed.length}/${checks.length} RBAC access-control invariants across signed-out, user, bus_operator, ambulance, admin, and suspended states.`,
    'UI predicates mirror server-enforced Firestore Security Rules against /users/{uid}.',
    ...failed.map((f) => `Failed check: ${f.label}`),
  ];

  return {
    id: 'rbac-access-control-predicates',
    name: '14. Role-Based Access Control (RBAC) Predicates & Ambulance Code Format',
    passed,
    summary: passed
      ? `All ${checks.length} role gating and suspension checks passed.`
      : `${failed.length}/${checks.length} RBAC predicate check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 15: Phase 2 operational workflow invariants — strict bus-operator route assignment,
 * self-approval prevention, official/sample route deduplication, canonical route snapshot
 * fields, and graph-stable road identifiers across re-indexed and mismatched OSM networks.
 */
export function testPhase2WorkflowAndStableIds(network: RoadNetwork): SelfTestResult {
  const start = nowMs();

  const base: Omit<UserProfileRecord, 'uid' | 'role' | 'status' | 'ambulanceCode' | 'assignedBusRouteIds'> = {
    email: 'ops@city.gov',
    displayName: 'Operator Account',
    createdAtMs: 0,
    updatedAtMs: 0,
  };

  const assignedBusOp: UserProfileRecord = {
    ...base,
    uid: 'bus_op_1',
    role: 'bus_operator',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: ['sample-b1'],
  };
  const suspendedBusOp: UserProfileRecord = {
    ...assignedBusOp,
    status: 'suspended',
  };
  const regularUser: UserProfileRecord = {
    ...base,
    uid: 'user_1',
    role: 'user',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: ['sample-b1'],
  };
  const adminA: UserProfileRecord = {
    ...base,
    uid: 'admin_a',
    role: 'admin',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: [],
  };
  const adminB: UserProfileRecord = {
    ...base,
    uid: 'admin_b',
    role: 'admin',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: [],
  };

  const samples = generateSampleBusRoutes(network);
  const netId = computeNetworkIdentifier(network);
  const firstSample = samples[0];

  const officialOverride: BusRouteDefinition | null = firstSample
    ? {
        ...firstSample,
        name: `${firstSample.name} (Official Approved)`,
        headwayMin: Math.max(5, firstSample.headwayMin - 2),
        isSample: false,
        isOfficial: true,
        published: true,
        networkId: netId,
      }
    : null;

  const incompatibleOfficial: BusRouteDefinition = {
    id: 'official-other-area',
    code: 'B99',
    name: 'Foreign Area Route',
    junctionIds: ['__missing_node_a__', '__missing_node_b__'],
    stops: [
      { junctionIndex: 0, nodeId: '__missing_node_a__', name: 'Start' },
      { junctionIndex: 1, nodeId: '__missing_node_b__', name: 'End' },
    ],
    firstDepartureMin: 360,
    lastDepartureMin: 1200,
    headwayMin: 15,
    assignedFleetBuses: 4,
    isSample: false,
    isOfficial: true,
    published: true,
    networkId: 'osm_foreign_area',
  };

  const merged = mergeOfficialAndSampleBusRoutes(
    samples,
    officialOverride ? [officialOverride, incompatibleOfficial] : [incompatibleOfficial],
    network,
    netId,
  );
  const uniqueMergedIds = new Set(merged.routes.map((r) => r.id));

  const snapshotKeys = firstSample
    ? Object.keys(toCanonicalRouteSnapshot(officialOverride ?? firstSample)).sort()
    : [];
  const expectedSnapshotKeys = [
    'assignedFleetBuses',
    'code',
    'firstDepartureMin',
    'headwayMin',
    'id',
    'isSample',
    'junctionIds',
    'lastDepartureMin',
    'name',
    'stops',
  ];

  // Stable road ID checks across re-indexed and mismatched graphs
  const firstEdge = network.undirectedEdges[0];
  const stableOrderIndependent =
    firstEdge !== undefined &&
    makeStableRoadKey(firstEdge.a, firstEdge.b) === makeStableRoadKey(firstEdge.b, firstEdge.a);

  let stableResolutionOk = false;
  let mismatchRefusalOk = false;
  if (firstEdge) {
    const built = buildStableRoadOverrides(network, [
      {
        edgeIndex: firstEdge.index,
        mode: 'closed',
        overrideLoad: 1.8,
        note: 'Water main repair',
      },
    ]);
    const savedScenario: ScenarioDefinition = {
      id: 'scn-test-stable',
      name: 'Stable Key Verification',
      description: 'Verifies nodeA::nodeB resolution',
      createdAtIso: new Date().toISOString(),
      networkId: netId,
      departureTimeMinutes: 540,
      dayOfWeek: 0,
      routeOriginId: firstEdge.a,
      routeDestinationId: firstEdge.b,
      ambulanceOriginId: firstEdge.a,
      ambulanceHospitalName: 'Test Hospital',
      ambulanceDestinationId: firstEdge.b,
      ambulanceSeverity: 'critical',
      incidents: [],
      stableIncidents: built.stableIncidents,
      stableRoadIds: built.stableRoadIds,
      trafficOverrides: built.trafficOverrides,
      source: 'firestore',
    };

    // Re-indexed graph: reverse edge array indices while preserving node pairs
    const reversedEdges = [...network.undirectedEdges]
      .reverse()
      .map((e, idx) => ({ ...e, index: idx }));
    const reindexedNetwork: RoadNetwork = {
      ...network,
      undirectedEdges: reversedEdges,
    };
    const resolvedReindexed = resolveScenarioIncidentsForNetwork(reindexedNetwork, savedScenario);
    const expectedNewIndex = reversedEdges.find(
      (e) => makeStableRoadKey(e.a, e.b) === built.stableRoadIds[0],
    )?.index;
    stableResolutionOk =
      resolvedReindexed.matchedCount === 1 &&
      resolvedReindexed.unmatchedRoadIds.length === 0 &&
      resolvedReindexed.incidents[0]?.edgeIndex === expectedNewIndex;

    // Completely different graph with different node IDs: must refuse blind edgeIndex fallback
    const foreignBuild = buildRoadNetwork({
      nodes: {
        FOREIGN_1: [13.0, 80.0],
        FOREIGN_2: [13.01, 80.01],
      },
      edges: [['FOREIGN_1', 'FOREIGN_2', 1.6, 40]],
      hospitals: [],
    });
    if (foreignBuild.ok) {
      const resolvedForeign = resolveScenarioIncidentsForNetwork(foreignBuild.network, savedScenario);
      mismatchRefusalOk =
        resolvedForeign.networkMismatch &&
        resolvedForeign.matchedCount === 0 &&
        resolvedForeign.incidents.length === 0 &&
        resolvedForeign.unmatchedRoadIds.length === 1;
    }
  }

  const checks: { label: string; ok: boolean }[] = [
    {
      label: 'Assigned bus operator can submit for sample-b1 but is rejected for unassigned sample-b2',
      ok:
        canSubmitProposalForRoute(assignedBusOp, 'sample-b1') &&
        !canSubmitProposalForRoute(assignedBusOp, 'sample-b2'),
    },
    {
      label: 'Suspended bus operator and regular user cannot submit transit proposals even with route IDs',
      ok:
        !canSubmitProposalForRoute(suspendedBusOp, 'sample-b1') &&
        !canSubmitProposalForRoute(regularUser, 'sample-b1'),
    },
    {
      label: 'Admin approval blocks self-approval (adminUid === operatorUid) and allows another active admin',
      ok:
        !canApproveOrRejectTransitProposal(adminA, adminA.uid) &&
        canApproveOrRejectTransitProposal(adminB, adminA.uid) &&
        !canApproveOrRejectTransitProposal(assignedBusOp, 'bus_op_2'),
    },
    {
      label: 'Only active admins can manage official transit routes and shared Firestore scenarios',
      ok:
        canManageOfficialTransitRoutes(adminA) &&
        canManageSharedScenarios(adminA) &&
        !canManageOfficialTransitRoutes(assignedBusOp) &&
        !canManageSharedScenarios(assignedBusOp) &&
        !canManageOfficialTransitRoutes(regularUser) &&
        !canManageSharedScenarios(regularUser),
    },
    {
      label: 'Official/sample bus route merge overrides matching IDs without duplicates and skips incompatible area routes',
      ok:
        merged.routes.length === uniqueMergedIds.size &&
        merged.skippedIncompatibleOfficialIds.includes('official-other-area') &&
        (firstSample
          ? merged.routes.some((r) => r.id === firstSample.id && r.isOfficial === true)
          : true),
    },
    {
      label: 'Canonical route snapshot matches exact 10 fields validated by firestore.rules',
      ok:
        firstSample !== undefined &&
        snapshotKeys.length === expectedSnapshotKeys.length &&
        snapshotKeys.every((k, i) => k === expectedSnapshotKeys[i]),
    },
    {
      label: 'Stable road keys are order-independent (A::B === B::A) and resolve cleanly after edge re-indexing',
      ok: stableOrderIndependent && stableResolutionOk,
    },
    {
      label: 'Mismatched road graph refuses blind edgeIndex fallback and flags networkMismatch + unmatchedRoadIds',
      ok: mismatchRefusalOk,
    },
  ];

  const failed = checks.filter((c) => !c.ok);
  const passed = failed.length === 0;
  const details: string[] = [
    `Verified ${checks.length - failed.length}/${checks.length} Phase 2 workflow, authorization, deduplication, and stable road-ID invariants.`,
    ...failed.map((f) => `Failed check: ${f.label}`),
  ];

  return {
    id: 'phase2-workflow-and-stable-ids',
    name: '15. Phase 2 Operational Workflow, Route Assignment & Stable Road IDs',
    passed,
    summary: passed
      ? `All ${checks.length} Phase 2 authorization, route merge, and stable road-ID checks passed.`
      : `${failed.length}/${checks.length} Phase 2 workflow check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 16: Prediction time-ordered split has zero overlap between Weeks 1–3 train
 * and Week 4 test (no shuffling, strict temporal ordering, zero Week 4 leakage).
 */
export function testPredictionTimeSplitNoOverlap(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
): SelfTestResult {
  const start = nowMs();

  if (network.undirectedEdges.length === 0) {
    return {
      id: 'prediction-time-split-no-overlap',
      name: '16. Prediction Time Split: Zero Overlap Between Train & Test',
      passed: false,
      summary: 'Network has no roads to verify the chronological train/test split.',
      details: ['Loaded undirected road count: 0.'],
      durationMs: nowMs() - start,
    };
  }

  const model =
    preTrainedModel ??
    trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);
  const split = model.split;

  // 1. Check day sets are strictly disjoint and ordered
  const trainDaySet = new Set<number>();
  for (let d = split.trainDayStart; d <= split.trainDayEnd; d++) {
    trainDaySet.add(d);
  }
  const testDaySet = new Set<number>();
  for (let d = split.testDayStart; d <= split.testDayEnd; d++) {
    testDaySet.add(d);
  }
  let overlappingDays = 0;
  for (const d of testDaySet) {
    if (trainDaySet.has(d)) overlappingDays++;
  }

  // 2. Check hour-offset sets per road are strictly disjoint and ordered
  const trainHourSet = new Set<number>();
  for (let h = split.trainHourStart; h <= split.trainHourEnd; h++) {
    trainHourSet.add(h);
  }
  const testHourSet = new Set<number>();
  for (let h = split.testHourStart; h <= split.testHourEnd; h++) {
    testHourSet.add(h);
  }
  let overlappingHours = 0;
  for (const h of testHourSet) {
    if (trainHourSet.has(h)) overlappingHours++;
  }

  const strictChronological =
    split.trainDayEnd < split.testDayStart &&
    split.trainHourEnd < split.testHourStart &&
    split.shuffled === false;

  const expectedTrainTotal = model.numRoads * TRAIN_HOURS_PER_ROAD;
  const expectedTestTotal = model.numRoads * TEST_HOURS_PER_ROAD;
  const expectedHistoryLength = model.numRoads * HISTORY_HOURS_PER_ROAD;
  const partitionCountsOk =
    model.evaluation.trainSamplesTotal === expectedTrainTotal &&
    model.evaluation.testSamplesTotal === expectedTestTotal &&
    model.evaluation.trainSamplesTotal + model.evaluation.testSamplesTotal ===
      expectedHistoryLength &&
    model.historyLoads.length === expectedHistoryLength;

  // 3. Verify Baseline 1 historical means match Weeks 1–3 strictly (zero Week 4 leakage)
  let maxMeanLeakDiff = 0;
  for (let r = 0; r < model.numRoads; r++) {
    const roadOffset = r * HISTORY_HOURS_PER_ROAD;
    for (let h = 0; h < HOURS_PER_DAY; h++) {
      let sum = 0;
      for (let day = 0; day < HISTORY_TRAIN_DAYS; day++) {
        sum += model.historyLoads[roadOffset + day * HOURS_PER_DAY + h];
      }
      const exactTrainMean = sum / HISTORY_TRAIN_DAYS;
      const diff = Math.abs(model.historicalMeans[r * HOURS_PER_DAY + h] - exactTrainMean);
      if (diff > maxMeanLeakDiff) {
        maxMeanLeakDiff = diff;
      }
    }
  }
  const zeroLeakageOk = maxMeanLeakDiff < 1e-5;
  const datasetNameOk = model.datasetName === HISTORICAL_DATASET_NAME;

  const passed =
    overlappingDays === 0 &&
    overlappingHours === 0 &&
    strictChronological &&
    partitionCountsOk &&
    zeroLeakageOk &&
    datasetNameOk;

  const details: string[] = [
    `Dataset: "${model.datasetName}" (${model.numRoads} roads × ${HISTORY_HOURS_PER_ROAD} hrs = ${expectedHistoryLength.toLocaleString()} hourly rows).`,
    `Train days: [${split.trainDayStart}..${split.trainDayEnd}] (${trainDaySet.size} days, hours ${split.trainHourStart}..${split.trainHourEnd}) | Test days: [${split.testDayStart}..${split.testDayEnd}] (${testDaySet.size} days, hours ${split.testHourStart}..${split.testHourEnd}).`,
    `Day overlap: ${overlappingDays} | Hour-index overlap: ${overlappingHours} | Shuffled across split: ${split.shuffled}.`,
    `Row partition: train=${model.evaluation.trainSamplesTotal.toLocaleString()} + test=${model.evaluation.testSamplesTotal.toLocaleString()} = ${(model.evaluation.trainSamplesTotal + model.evaluation.testSamplesTotal).toLocaleString()} (exact match: ${partitionCountsOk}).`,
    `Baseline 1 Weeks 1–3 exactness (zero Week 4 leakage): max |stored - Weeks 1–3 mean| = ${maxMeanLeakDiff.toExponential(3)} (tolerance 1e-5).`,
  ];

  return {
    id: 'prediction-time-split-no-overlap',
    name: '16. Prediction Time Split: Zero Overlap Between Train & Test',
    passed,
    summary: passed
      ? `Verified zero overlap between Weeks 1–3 train (days 0–20, ${expectedTrainTotal.toLocaleString()} rows) and Week 4 test (days 21–27, ${expectedTestTotal.toLocaleString()} rows) with zero leakage.`
      : 'Chronological train/test split check detected overlap, count mismatch, or Week 4 leakage.',
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 17: Public transport delay is never negative across all stops, segments, and hours,
 * and delay detection flags stops strictly above the configured delay threshold.
 */
export function testTransitDelayNeverNegative(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();
  const sampleRoutes = generateSampleBusRoutes(network);

  if (sampleRoutes.length === 0) {
    return {
      id: 'transit-delay-never-negative',
      name: '17. Public Transport Delay Never Negative & Delay Detection',
      passed: false,
      summary: 'No sample bus routes generated to verify non-negative delays.',
      details: ['Loaded network produced 0 sample bus routes.'],
      durationMs: nowMs() - start,
    };
  }

  const testQueries: { label: string; min: number; day: 0 | 5 }[] = [
    { label: 'Mon 03:00', min: 180, day: 0 },
    { label: 'Mon 08:30', min: 510, day: 0 },
    { label: 'Mon 13:00', min: 780, day: 0 },
    { label: 'Mon 17:30', min: 1050, day: 0 },
    { label: 'Sat 08:30', min: 510, day: 5 },
  ];

  const failures: string[] = [];
  let minStopDelay = Infinity;
  let maxStopDelay = -Infinity;
  let totalStopsChecked = 0;
  let totalFlaggedStops = 0;

  for (const route of sampleRoutes) {
    for (const q of testQueries) {
      const ev = evaluateBusRoute(
        network,
        route,
        trafficConfig,
        costConfig,
        thresholds,
        assumptions,
        q.min,
        q.day,
      );
      if (!ev.valid) {
        failures.push(`${route.code} at ${q.label} failed validation: ${ev.validationErrors.join('; ')}`);
        continue;
      }
      if (ev.totalDelayMin < -1e-12 || ev.expectedTripTimeMin + 1e-12 < ev.freeFlowTripTimeMin) {
        failures.push(
          `${route.code} at ${q.label} produced negative total delay (${ev.totalDelayMin.toFixed(6)} min).`,
        );
      }
      for (const stop of ev.stopArrivals) {
        totalStopsChecked++;
        if (stop.delayMin < minStopDelay) minStopDelay = stop.delayMin;
        if (stop.delayMin > maxStopDelay) maxStopDelay = stop.delayMin;
        if (stop.delayMin < -1e-12 || stop.expectedElapsedMin + 1e-12 < stop.freeFlowElapsedMin) {
          failures.push(
            `${route.code} stop "${stop.stopName}" at ${q.label} had negative delay (${stop.delayMin.toFixed(6)} min).`,
          );
        }
        const expectedFlag = stop.delayMin > ev.delayAlertThresholdMin;
        if (stop.isDelayed !== expectedFlag) {
          failures.push(
            `${route.code} stop "${stop.stopName}" at ${q.label} delay flag mismatch (got ${stop.isDelayed}, expected ${expectedFlag}).`,
          );
        }
        if (stop.isDelayed) totalFlaggedStops++;
      }
      for (const seg of ev.congestedSegments) {
        if (seg.delayMin < -1e-12) {
          failures.push(
            `${route.code} segment ${seg.from}->${seg.to} at ${q.label} had negative delay (${seg.delayMin.toFixed(6)} min).`,
          );
        }
      }
    }
  }

  const passed = failures.length === 0 && totalStopsChecked > 0;
  const details = [
    `Checked ${totalStopsChecked} stop arrivals across ${sampleRoutes.length} corridors × ${testQueries.length} time/day combinations.`,
    `Observed stop delay range: min=${Number.isFinite(minStopDelay) ? minStopDelay.toFixed(4) : 'n/a'} min, max=${Number.isFinite(maxStopDelay) ? maxStopDelay.toFixed(4) : 'n/a'} min (never negative).`,
    `Delay alert detection (> ${(assumptions.delayAlertThresholdMin ?? 1.0).toFixed(2)} min): flagged ${totalFlaggedStops}/${totalStopsChecked} stop arrivals accurately.`,
    ...failures,
  ];

  return {
    id: 'transit-delay-never-negative',
    name: '17. Public Transport Delay Never Negative & Delay Detection',
    passed,
    summary: passed
      ? `Verified non-negative delay across all ${totalStopsChecked} stop arrivals (min ${minStopDelay.toFixed(4)} min, max ${maxStopDelay.toFixed(2)} min) and accurate delay flagging.`
      : `${failures.length} negative-delay or delay-flag mismatch(es) found.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 18: Sample Corridor B connects the same far-apart termini as Corridor A while
 * avoiding Corridor A's roads wherever an edge-disjoint path exists, and the route
 * optimizer suggests a valid connected alternative.
 */
export function testTransitCorridorBAvoidsA(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const details: string[] = [];

  const routes = generateSampleBusRoutes(network);
  if (routes.length < 2) {
    return {
      id: 'transit-corridor-b-avoids-a',
      name: "18. Public Transport Corridors: Corridor B Avoids Corridor A's Roads",
      passed: false,
      summary: 'Could not generate two sample bus corridors on the loaded network.',
      details: [`Generated route count: ${routes.length}.`],
      durationMs: nowMs() - start,
    };
  }

  const [corridorA, corridorB] = routes;
  const originA = corridorA.junctionIds[0];
  const destA = corridorA.junctionIds[corridorA.junctionIds.length - 1];
  const originB = corridorB.junctionIds[0];
  const destB = corridorB.junctionIds[corridorB.junctionIds.length - 1];

  if (originA !== originB || destA !== destB) {
    failures.push(
      `Corridors do not share termini: A=${originA}->${destA}, B=${originB}->${destB}.`,
    );
  }
  if (corridorA.stops.length < 2 || corridorB.stops.length < 2) {
    failures.push(
      `Ordered named stops missing: A has ${corridorA.stops.length} stops, B has ${corridorB.stops.length} stops.`,
    );
  }

  const overlap = countSharedUndirectedEdges(network, corridorA.junctionIds, corridorB.junctionIds);
  const edgesA = getUndirectedEdgeSetForPath(network, corridorA.junctionIds);

  // Independently verify whether an edge-disjoint path exists on the loaded graph
  const disjointProbe = runAStar(
    network,
    originA,
    destA,
    (edge) => (edgesA.has(edge.undirectedIndex) ? Infinity : edge.km),
    0,
    () => 0,
  );
  if (disjointProbe.ok && overlap.sharedCount > 0) {
    failures.push(
      `An edge-disjoint alternative exists between ${originA} and ${destA}, but Corridor B shared ${overlap.sharedCount} road(s) with Corridor A.`,
    );
  } else {
    details.push(
      `Loaded network (${originA} → ${destA}): Corridor A uses ${overlap.pathAEdgeCount} roads (${corridorA.stops.length} named stops); Corridor B uses ${overlap.pathBEdgeCount} roads (${corridorB.stops.length} named stops) with ${overlap.sharedCount} shared road(s) (edge-disjoint possible=${disjointProbe.ok}).`,
    );
  }

  // Verify routing-engine optimization suggestion produces a valid connected alternative
  const opt = suggestOptimizedBusRoute(
    network,
    corridorA,
    trafficConfig,
    costConfig,
    thresholds,
    assumptions,
    510,
    0,
  );
  if (opt.found) {
    const optCheck = validateTransitJunctionSequence(network, opt.suggestedJunctionIds);
    if (!optCheck.valid) {
      failures.push(`Route optimizer suggested an invalid path: ${optCheck.errors.join('; ')}`);
    } else {
      details.push(`Route optimizer on Corridor A (08:30): ${opt.summary}`);
    }
  } else {
    details.push(`Route optimizer on Corridor A (08:30): ${opt.summary}`);
  }

  // Also test on a deterministic 2-corridor parallel diamond graph where 0 overlap is guaranteed
  const diamondBuild = buildRoadNetwork({
    nodes: {
      W: [0.0, 0.0],
      N1: [0.01, 0.01],
      S1: [-0.01, 0.01],
      E: [0.0, 0.02],
    },
    edges: [
      ['W', 'N1', 1.2, 50],
      ['N1', 'E', 1.2, 50],
      ['W', 'S1', 1.6, 50],
      ['S1', 'E', 1.6, 50],
    ],
    hospitals: [],
  });
  if (diamondBuild.ok) {
    const dRoutes = generateSampleBusRoutes(diamondBuild.network);
    const dOverlap = countSharedUndirectedEdges(
      diamondBuild.network,
      dRoutes[0].junctionIds,
      dRoutes[1].junctionIds,
    );
    if (dOverlap.sharedCount !== 0) {
      failures.push(`2-corridor reference graph expected 0 shared roads, got ${dOverlap.sharedCount}.`);
    } else {
      details.push(
        `2-corridor reference graph: Corridor A (${dRoutes[0].junctionIds.join('->')}) vs Corridor B (${dRoutes[1].junctionIds.join('->')}) share 0 roads.`,
      );
    }
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'transit-corridor-b-avoids-a',
    name: "18. Public Transport Corridors: Corridor B Avoids Corridor A's Roads",
    passed,
    summary: passed
      ? `Corridor A (${overlap.pathAEdgeCount} roads) and Corridor B (${overlap.pathBEdgeCount} roads) connect ${originA} → ${destA} with ${overlap.sharedCount} shared road(s) (0 overlap verified where edge-disjoint paths exist).`
      : `${failures.length} corridor avoidance check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 19: When congestion (yellow/red) appears on the first ambulance route,
 * planAmbulanceRoute computes a valid distinct alternative route when a detour exists.
 */
export function testAmbulanceAlternativeWhenCongested(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  bypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const details: string[] = [];

  // 1) Controlled diamond graph: primary path Start -> M1 -> Hosp is faster even with
  //    yellow/red congestion (load 1.35) vs a longer uncongested path Start -> M2 -> Hosp,
  //    forcing primary to trigger congestion and produce an alternative congestion-avoiding route.
  const diamondBuild = buildRoadNetwork({
    nodes: {
      Start: [0.0, 0.0],
      M1: [0.004, 0.005],
      M2: [-0.01, 0.005],
      Hosp: [0.0, 0.01],
    },
    edges: [
      ['Start', 'M1', 0.8, 50],
      ['M1', 'Hosp', 0.8, 50],
      ['Start', 'M2', 1.5, 50],
      ['M2', 'Hosp', 1.5, 50],
    ],
    hospitals: [['Reference Hospital', 'Hosp']],
  });

  if (!diamondBuild.ok) {
    failures.push(`Failed to construct reference diamond graph for alternative route check: ${diamondBuild.error}`);
  } else {
    const dNet = diamondBuild.network;
    const incidents = new Map<
      number,
      { edgeIndex: number; mode: 'load'; overrideLoad: number; note: string }
    >();
    for (const edge of dNet.undirectedEdges) {
      if ((edge.a === 'Start' && edge.b === 'M1') || (edge.a === 'M1' && edge.b === 'Start')) {
        incidents.set(edge.index, {
          edgeIndex: edge.index,
          mode: 'load',
          overrideLoad: 1.35,
          note: 'Simulated peak incident',
        });
      } else {
        incidents.set(edge.index, {
          edgeIndex: edge.index,
          mode: 'load',
          overrideLoad: 0.25,
          note: 'Free-flow bypass',
        });
      }
    }

    const rec = planAmbulanceRoute(
      dNet,
      'Start',
      'Hosp',
      'Reference Hospital',
      'critical',
      bypassAssumptions,
      510,
      0,
      trafficConfig,
      costConfig,
      thresholds,
      incidents,
    );

    if (!rec.ok) {
      failures.push(`Reference diamond planning failed: ${rec.error ?? 'unknown'}`);
    } else if (rec.congestedSegmentCount === 0) {
      failures.push('Expected primary route on reference diamond to include congested segment Start->M1.');
    } else if (!rec.alternativeRoute) {
      failures.push('Expected alternativeRoute when primary route had congestion, got null.');
    } else {
      const altCheck = validateTransitJunctionSequence(dNet, rec.alternativeRoute.pathNodeIds);
      if (!altCheck.valid) {
        failures.push(`Reference alternative route invalid: ${altCheck.errors.join('; ')}`);
      }
      if (!rec.alternativeRoute.avoidedAllCongestedSegments) {
        failures.push('Reference alternative route did not avoid all congested segments.');
      }
      details.push(
        `Reference graph: primary=${rec.pathNodeIds.join('->')} (${rec.etaMinutes.toFixed(2)} min, ${rec.congestedSegmentCount} congested) | alternative=${rec.alternativeRoute.pathNodeIds.join('->')} (${rec.alternativeRoute.etaMinutes.toFixed(2)} min, ${rec.alternativeRoute.congestedSegmentCount} congested).`,
      );
    }
  }

  // 2) Also verify alternative route validity across congested peak queries on the loaded network
  let loadedCongestedQueries = 0;
  let loadedAlternativesFound = 0;
  if (network.nodeIds.length >= 2) {
    const targetDest =
      network.hospitals.length > 0
        ? network.hospitals[0].nodeId
        : network.nodeIds[network.nodeIds.length - 1];
    const targetName =
      network.hospitals.length > 0 ? network.hospitals[0].name : `Junction ${targetDest}`;
    const sampleOrigins = network.nodeIds.filter((id) => id !== targetDest).slice(0, 6);

    for (const orig of sampleOrigins) {
      const rec = planAmbulanceRoute(
        network,
        orig,
        targetDest,
        targetName,
        'critical',
        bypassAssumptions,
        510, // 08:30 AM peak
        0,
        trafficConfig,
        costConfig,
        thresholds,
      );
      if (!rec.ok || rec.congestedSegmentCount === 0) continue;
      loadedCongestedQueries++;
      if (rec.alternativeRoute) {
        loadedAlternativesFound++;
        const altValid = validateTransitJunctionSequence(
          network,
          rec.alternativeRoute.pathNodeIds,
        );
        if (!altValid.valid) {
          failures.push(`Loaded network alternative for ${orig}->${targetDest} invalid: ${altValid.errors.join('; ')}`);
        }
        if (
          rec.alternativeRoute.pathNodeIds[0] !== orig ||
          rec.alternativeRoute.pathNodeIds[rec.alternativeRoute.pathNodeIds.length - 1] !== targetDest
        ) {
          failures.push(`Loaded network alternative endpoints mismatch for ${orig}->${targetDest}.`);
        }
      }
    }
    details.push(
      `Loaded network 08:30 peak sample: ${loadedCongestedQueries} primary routes had congestion, ${loadedAlternativesFound} valid alternative detours found.`,
    );
  }

  const passed = failures.length === 0;
  if (!passed) {
    details.push(...failures);
  }

  return {
    id: 'ambulance-alternative-when-congested',
    name: '19. Ambulance Alternative Route When Congestion Appears',
    passed,
    summary: passed
      ? `Verified valid alternative congestion-avoiding route generation (${loadedAlternativesFound}/${loadedCongestedQueries} congested peak routes on loaded graph + reference check).`
      : `${failures.length} alternative ambulance route check(s) failed.`,
    details,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 20: Same fixed seed produces identical Evaluation results (Part 2 paired routing
 * evaluation and Part 3 partial-information study), while different seeds sample distinct trips.
 */
export function testEvaluationSameSeedRepeatability(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];
  const model =
    preTrainedModel ?? trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);

  const routingCfgA = {
    seed: DEFAULT_ROUTING_EVAL_CONFIG.seed,
    trials: 25,
    bootstrapResamples: 200,
  };
  const routingCfgDiff = {
    seed: DEFAULT_ROUTING_EVAL_CONFIG.seed + 111,
    trials: 25,
    bootstrapResamples: 200,
  };

  const r1 = runPairedRoutingEvaluationSync(network, model, routingCfgA, trafficConfig, costConfig);
  const r2 = runPairedRoutingEvaluationSync(network, model, routingCfgA, trafficConfig, costConfig);
  const rDiff = runPairedRoutingEvaluationSync(
    network,
    model,
    routingCfgDiff,
    trafficConfig,
    costConfig,
  );

  if (r1.completedTrials !== r2.completedTrials || r1.completedTrials === 0) {
    failures.push(
      `Routing evaluation completedTrials mismatch or zero (${r1.completedTrials} vs ${r2.completedTrials}).`,
    );
  }
  for (let i = 0; i < r1.methods.length; i++) {
    const m1 = r1.methods[i];
    const m2 = r2.methods[i];
    if (
      m1.meanMinutes.mean !== m2.meanMinutes.mean ||
      m1.meanMinutes.ciLow !== m2.meanMinutes.ciLow ||
      m1.meanMinutes.ciHigh !== m2.meanMinutes.ciHigh
    ) {
      failures.push(`Routing method "${m1.label}" differed under identical seed.`);
    }
  }
  for (let i = 0; i < r1.pairedDifferences.length; i++) {
    const d1 = r1.pairedDifferences[i];
    const d2 = r2.pairedDifferences[i];
    if (
      d1.diffMinutes.mean !== d2.diffMinutes.mean ||
      d1.diffMinutes.ciLow !== d2.diffMinutes.ciLow ||
      d1.diffMinutes.ciHigh !== d2.diffMinutes.ciHigh ||
      d1.verdictText !== d2.verdictText
    ) {
      failures.push(`Routing paired difference "${d1.label}" differed under identical seed.`);
    }
  }

  const diffSeedMoved =
    r1.methods.some((m, idx) => m.meanMinutes.mean !== rDiff.methods[idx].meanMinutes.mean);
  if (network.nodeIds.length >= 5 && !diffSeedMoved) {
    failures.push('Routing evaluation did not change when switching to a different seed.');
  }

  const expCfg = {
    ...DEFAULT_EXPERIMENT_CONFIG,
    trials: 20,
    bootstrapResamples: 200,
  };
  const e1 = runPartialStaleExperimentSync(network, expCfg, trafficConfig, costConfig);
  const e2 = runPartialStaleExperimentSync(network, expCfg, trafficConfig, costConfig);

  if (e1.cells.length !== e2.cells.length || e1.completedTrials !== e2.completedTrials) {
    failures.push('Partial-information cell/trial count differed under identical seed.');
  } else {
    for (let i = 0; i < e1.cells.length; i++) {
      const c1 = e1.cells[i];
      const c2 = e2.cells[i];
      if (
        c1.busiestRegretSec.mean !== c2.busiestRegretSec.mean ||
        c1.randomRegretSec.mean !== c2.randomRegretSec.mean ||
        c1.pairedDiffRandomMinusBusiestSec.ciLow !== c2.pairedDiffRandomMinusBusiestSec.ciLow ||
        c1.pairedDiffRandomMinusBusiestSec.ciHigh !== c2.pairedDiffRandomMinusBusiestSec.ciHigh ||
        c1.verdict !== c2.verdict
      ) {
        failures.push(
          `Partial-information cell (K=${String(c1.k)}, N=${c1.stalenessMin}) differed under identical seed.`,
        );
        break;
      }
    }
  }

  const passed = failures.length === 0;
  return {
    id: 'evaluation-same-seed-repeatability',
    name: '20. Evaluation: Same Fixed Seed Gives Identical Results',
    passed,
    summary: passed
      ? `Verified bit-for-bit identical outputs across repeated runs with seed ${routingCfgA.seed} (${r1.completedTrials} routing trials & ${e1.completedTrials} partial-info trials across ${e1.cells.length} cells).`
      : `${failures.length} seeded repeatability check(s) failed.`,
    details: passed
      ? [
          `Routing Eval (seed ${routingCfgA.seed}, ${r1.completedTrials} trips): Distance=${r1.methods[0].meanMinutes.mean.toFixed(4)} min, Sim=${r1.methods[1].meanMinutes.mean.toFixed(4)} min, AI=${r1.methods[2].meanMinutes.mean.toFixed(4)} min.`,
          `Different seed (${routingCfgDiff.seed}): Distance=${rDiff.methods[0].meanMinutes.mean.toFixed(4)} min (distinct sample verified: ${diffSeedMoved}).`,
          `Partial-info study (seed ${expCfg.seed}, ${e1.completedTrials} trials × ${e1.cells.length} cells): exact cell-by-cell CI match.`,
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 21: Partial-information regret is never negative for any trial, cell, or confidence bound.
 */
export function testPartialInfoRegretNeverNegative(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const exp = runPartialStaleExperimentSync(
    network,
    {
      ...DEFAULT_EXPERIMENT_CONFIG,
      trials: 25,
      bootstrapResamples: 200,
    },
    trafficConfig,
    costConfig,
  );

  if (exp.completedTrials === 0) {
    failures.push('Partial-information study completed 0 trials.');
  }
  if (exp.minObservedTrialRegretSec < 0) {
    failures.push(`Minimum observed per-trial regret was negative (${exp.minObservedTrialRegretSec} s).`);
  }

  for (const c of exp.cells) {
    const vals = [
      c.busiestRegretSec.mean,
      c.busiestRegretSec.ciLow,
      c.busiestRegretSec.ciHigh,
      c.busiestRegretSec.median,
      c.randomRegretSec.mean,
      c.randomRegretSec.ciLow,
      c.randomRegretSec.ciHigh,
      c.randomRegretSec.median,
    ];
    if (vals.some((v) => !Number.isFinite(v) || v < 0)) {
      failures.push(
        `Cell (K=${String(c.k)}, N=${c.stalenessMin}) had negative or non-finite regret statistics.`,
      );
    }
  }

  const passed = failures.length === 0;
  return {
    id: 'partial-info-regret-never-negative',
    name: '21. Partial Info Study: Regret Is Never Negative',
    passed,
    summary: passed
      ? `Verified non-negative regret across all ${exp.completedTrials} trials and ${exp.cells.length} (K, N) cells (minimum observed trial regret = ${exp.minObservedTrialRegretSec.toFixed(6)} s).`
      : `${failures.length} negative regret violation(s) detected.`,
    details: passed
      ? [
          `Trials: ${exp.completedTrials} | Cells checked: ${exp.cells.length} (K ∈ {5, 15, 40, all} × N ∈ {1, 5, 10, 30} min).`,
          `Minimum observed trial regret across all strategies & cells: ${exp.minObservedTrialRegretSec.toFixed(6)} s (>= 0).`,
          `Overall partial-K mean regret: Busiest=${exp.overallPartialKComparison.busiestMeanRegretSec.mean.toFixed(2)} s, Random=${exp.overallPartialKComparison.randomMeanRegretSec.mean.toFixed(2)} s.`,
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 22: With K = all roads and staleness N = 0 (fresh data), regret is identically zero.
 */
export function testPartialInfoAllRoadsFreshZeroRegret(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const freshDirect = evaluateFreshAllRoadsRegret(
    network,
    40,
    DEFAULT_EXPERIMENT_CONFIG.seed,
    trafficConfig,
    costConfig,
  );

  const expResult = runPartialStaleExperimentSync(
    network,
    {
      ...DEFAULT_EXPERIMENT_CONFIG,
      trials: 20,
      bootstrapResamples: 200,
    },
    trafficConfig,
    costConfig,
  );

  if (freshDirect.completedTrials === 0) {
    failures.push('Fresh all-roads verifier completed 0 trials.');
  } else if (!freshDirect.allZero || freshDirect.maxRegretSec !== 0 || freshDirect.meanRegretSec !== 0) {
    failures.push(
      `Direct K=all, N=0 check produced non-zero regret (max=${freshDirect.maxRegretSec} s, mean=${freshDirect.meanRegretSec} s).`,
    );
  }

  if (expResult.freshAllRoadsCheck.completedTrials === 0) {
    failures.push('Embedded freshAllRoadsCheck completed 0 trials.');
  } else if (!expResult.freshAllRoadsCheck.allZero) {
    failures.push(
      `Embedded K=all, N=0 baseline produced non-zero regret (max=${expResult.freshAllRoadsCheck.maxRegretSec} s).`,
    );
  }

  const passed = failures.length === 0;
  return {
    id: 'partial-info-all-roads-fresh-zero-regret',
    name: '22. Partial Info Study: All Roads & Fresh Data Gives Zero Regret',
    passed,
    summary: passed
      ? `Verified 0.000 s max & mean regret across ${freshDirect.completedTrials} trials (plus ${expResult.freshAllRoadsCheck.completedTrials} embedded trials) when K = all roads and N = 0 min.`
      : `${failures.length} zero-regret check(s) failed.`,
    details: passed
      ? [
          `Standalone check (K=${network.undirectedEdges.length}, N=0, ${freshDirect.completedTrials} random OD + incident trials): max regret = ${freshDirect.maxRegretSec.toFixed(6)} s, mean = ${freshDirect.meanRegretSec.toFixed(6)} s.`,
          `Experiment check (${expResult.freshAllRoadsCheck.completedTrials} paired trials): max regret = ${expResult.freshAllRoadsCheck.maxRegretSec.toFixed(6)} s, allZero = ${expResult.freshAllRoadsCheck.allZero}.`,
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 23: Scenario evaluation produces consistent Case A/B/C/D before-and-after metrics
 * and exports a valid SIMULATED CSV.
 */
export function testScenariosBeforeAfterConsistency(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
  transitAssumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  if (network.nodeIds.length < 2 || network.undirectedEdges.length === 0) {
    return {
      id: 'scenarios-before-after-consistency',
      name: '23. Scenarios: Before-and-After A/B/C/D & CSV Consistency',
      passed: false,
      summary: 'Network too small to run Scenario evaluation self-test.',
      details: ['Requires at least 2 nodes and 1 road edge.'],
      durationMs: nowMs() - start,
    };
  }

  const model =
    preTrainedModel ?? trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);
  const sampleBus = generateSampleBusRoutes(network);

  const originId = network.nodeIds[0];
  const destId = network.nodeIds[network.nodeIds.length - 1];
  const ambDest =
    network.hospitals.length > 0 ? network.hospitals[0].nodeId : destId;
  const ambHospName =
    network.hospitals.length > 0 ? network.hospitals[0].name : `Junction ${ambDest}`;
  const ambOrigin =
    originId !== ambDest
      ? originId
      : network.nodeIds.find((id) => id !== ambDest) ?? originId;

  const baseCompare = compareRoutes(
    network,
    originId,
    destId,
    510,
    0,
    trafficConfig,
    costConfig,
    model,
  );
  const fastCurrent = baseCompare.routes.find((r) => r.id === 'fastest-current');
  const incidentEdgeIdx =
    fastCurrent && fastCurrent.ok && fastCurrent.pathEdges.length > 0
      ? fastCurrent.pathEdges[0].undirectedIndex
      : 0;

  const scenario: ScenarioDefinition = {
    id: 'selftest-scenario',
    name: 'Self-Test Peak Corridor Congestion',
    createdAtIso: '2026-01-01T00:00:00.000Z',
    departureTimeMinutes: 510,
    dayOfWeek: 0,
    routeOriginId: originId,
    routeDestinationId: destId,
    ambulanceOriginId: ambOrigin,
    ambulanceHospitalName: ambHospName,
    ambulanceDestinationId: ambDest,
    ambulanceSeverity: 'critical',
    incidents: [
      {
        edgeIndex: incidentEdgeIdx,
        mode: 'load',
        overrideLoad: 1.9,
        note: 'Self-test simulated corridor bottleneck',
      },
    ],
  };

  const ev = evaluateScenario(
    network,
    scenario,
    model,
    sampleBus,
    trafficConfig,
    costConfig,
    thresholds,
    transitAssumptions,
    ambulanceBypassAssumptions,
  );

  const baseFast = ev.caseA.baseline.routes.find((r) => r.id === 'fastest-current');
  if (!baseFast?.ok || baseFast.scoredMinutes === null) {
    failures.push('Case A baseline fastest-current route failed.');
  } else if (
    ev.caseA.fastestCurrentNoRerouteMin === null ||
    ev.caseA.fastestCurrentNoRerouteMin + 1e-6 < baseFast.scoredMinutes
  ) {
    failures.push('Case A changed without-rerouting minutes was unexpectedly lower than baseline.');
  }
  if (
    ev.caseA.fastestCurrentRecoveredMin !== null &&
    ev.caseA.fastestCurrentRecoveredMin < -1e-9
  ) {
    failures.push('Case A minutes recovered by rerouting was negative.');
  }

  if (!ev.caseB.baseline.ok || !ev.caseB.changed.ok) {
    failures.push('Case B ambulance evaluation failed.');
  } else if (
    ev.caseB.minutesRecoveredByRerouting !== null &&
    ev.caseB.minutesRecoveredByRerouting < -1e-9
  ) {
    failures.push('Case B ambulance minutes recovered was negative.');
  }

  if (sampleBus.length >= 2 && ev.caseC.routes.length !== 2) {
    failures.push(`Case C expected 2 bus routes, got ${ev.caseC.routes.length}.`);
  }
  if (ev.caseD.length < 2) {
    failures.push(`Case D table expected >= 2 summary rows, got ${ev.caseD.length}.`);
  }

  const csv = exportScenarioResultsToCsv(ev);
  if (
    !csv.includes('SIMULATED') ||
    !csv.includes(scenario.name) ||
    !csv.includes('Case A Route Strategy')
  ) {
    failures.push('Scenario CSV export is missing required SIMULATED or Case A/D sections.');
  }

  const passed = failures.length === 0;
  return {
    id: 'scenarios-before-after-consistency',
    name: '23. Scenarios: Before-and-After A/B/C/D & CSV Consistency',
    passed,
    summary: passed
      ? `Verified Cases A–D (${ev.caseD.length} unified rows, ${ev.caseC.routes.length} bus routes) and SIMULATED CSV export on "${scenario.name}".`
      : `${failures.length} Scenario consistency check(s) failed.`,
    details: passed
      ? [
          `Case A (fastest current): baseline=${baseFast?.scoredMinutes?.toFixed(2)} min, w/o reroute=${ev.caseA.fastestCurrentNoRerouteMin?.toFixed(2)} min, recovered=${ev.caseA.fastestCurrentRecoveredMin?.toFixed(2) ?? '0.00'} min.`,
          `Case B (Ambulance): baseline=${ev.caseB.baseline.etaMinutes.toFixed(2)} min, after=${ev.caseB.changed.etaMinutes.toFixed(2)} min, recovered=${ev.caseB.minutesRecoveredByRerouting?.toFixed(2) ?? '0.00'} min.`,
          `Case C (${ev.caseC.routes.length} bus corridors) & Case D (${ev.caseD.length} rows) exported cleanly (${csv.split('\n').length} CSV lines).`,
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 24: Self-registration payload ALWAYS sets role = 'user' (General Public),
 * status = 'active', empty ambulanceCode, and empty assignedBusRouteIds.
 */
export function testRegistrationCreatesGeneralPublicOnly(): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const samples = [
    buildRegistrationProfilePayload('uid_public_1', 'citizen@example.org', 'Citizen One'),
    buildRegistrationProfilePayload('uid_ambitious', 'admin@city.gov', 'admin'),
    buildRegistrationProfilePayload('uid_amb_try', 'ems@hospital.org', ''),
  ];

  for (const payload of samples) {
    if (payload.role !== 'user') {
      failures.push(`Expected role="user" on registration for ${payload.email}, got "${payload.role}".`);
    }
    if (payload.status !== 'active') {
      failures.push(`Expected status="active" on registration for ${payload.email}, got "${payload.status}".`);
    }
    if (payload.ambulanceCode !== '') {
      failures.push(`Expected empty ambulanceCode on registration for ${payload.email}.`);
    }
    if (!Array.isArray(payload.assignedBusRouteIds) || payload.assignedBusRouteIds.length !== 0) {
      failures.push(`Expected empty assignedBusRouteIds on registration for ${payload.email}.`);
    }
  }

  const passed = failures.length === 0;
  return {
    id: 'registration-general-public-only',
    name: '24. Registration Always Creates General Public (Cannot Create Admin)',
    passed,
    summary: passed
      ? `Verified all ${samples.length} registration payloads force role="user" (General Public) with zero elevated privileges.`
      : `${failures.length} registration safety check(s) failed.`,
    details: passed
      ? [
          'buildRegistrationProfilePayload(...) hardcodes role="user", status="active", ambulanceCode="", assignedBusRouteIds=[].',
          'Firestore /users/{userId} create rule independently rejects non-admin registrations claiming role != "user".',
          'First admin is created manually in the Firebase Console, never by sign-up.',
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 25: Normal General Public users and signed-out visitors are refused Admin,
 * Ambulance, Trip History, and Operator pages even when navigating directly via URL.
 */
export function testUrlAndRolePageBlocking(): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const addressCases: { path: string; hash: string; search: string; expected: string }[] = [
    { path: '/admin', hash: '', search: '', expected: 'admin' },
    { path: '/', hash: '#/admin', search: '', expected: 'admin' },
    { path: '/', hash: '', search: '?tab=admin', expected: 'admin' },
    { path: '/ambulance', hash: '', search: '', expected: 'ambulance' },
    { path: '/', hash: '#/emergency', search: '', expected: 'ambulance' },
    { path: '/history', hash: '', search: '', expected: 'history' },
    { path: '/operator', hash: '', search: '', expected: 'operator' },
    { path: '/', hash: '#/bus-operator', search: '', expected: 'operator' },
  ];

  for (const c of addressCases) {
    const resolved = parseTabFromAddress(c.path, c.hash, c.search);
    if (resolved !== c.expected) {
      failures.push(`Address (${c.path}, ${c.hash}, ${c.search}) resolved to "${resolved}", expected "${c.expected}".`);
    }
  }

  const base = {
    email: 'user@city.gov',
    displayName: 'User',
    createdAtMs: 0,
    updatedAtMs: 0,
  };
  const publicUser: UserProfileRecord = {
    ...base,
    uid: 'u_pub',
    role: 'user',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: [],
  };
  const busOp: UserProfileRecord = {
    ...base,
    uid: 'u_bus',
    role: 'bus_operator',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: ['sample-b1'],
  };
  const ambOp: UserProfileRecord = {
    ...base,
    uid: 'u_amb',
    role: 'ambulance',
    status: 'active',
    ambulanceCode: 'AMB-101',
    assignedBusRouteIds: [],
  };
  const adminUser: UserProfileRecord = {
    ...base,
    uid: 'u_adm',
    role: 'admin',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: [],
  };

  const restrictedTabs = ['admin', 'ambulance', 'history', 'operator'] as const;

  for (const tab of restrictedTabs) {
    if (canAccessTab(tab, null).allowed) {
      failures.push(`Signed-out user was allowed onto restricted tab "${tab}".`);
    }
    if (canAccessTab(tab, publicUser).allowed) {
      failures.push(`General Public ("user") was allowed onto restricted tab "${tab}".`);
    }
  }

  // Public views stay open for General Public
  for (const pubTab of ['map', 'prediction', 'compare', 'transit', 'account'] as const) {
    if (!canAccessTab(pubTab, publicUser).allowed || !canAccessTab(pubTab, null).allowed) {
      failures.push(`Public tab "${pubTab}" was unexpectedly blocked.`);
    }
  }

  // Cross-role isolation
  if (canAccessTab('admin', busOp).allowed || canAccessTab('ambulance', busOp).allowed) {
    failures.push('Bus Operator was allowed onto Admin or Ambulance tab.');
  }
  if (!canAccessTab('operator', busOp).allowed) {
    failures.push('Active Bus Operator was blocked from Operator Dashboard.');
  }
  if (canAccessTab('admin', ambOp).allowed || canAccessTab('operator', ambOp).allowed) {
    failures.push('Ambulance Operator was allowed onto Admin or Bus Operator tab.');
  }
  if (!canAccessTab('ambulance', ambOp).allowed || !canAccessTab('history', ambOp).allowed) {
    failures.push('Active Ambulance Operator with code was blocked from Emergency/History.');
  }
  if (!canAccessTab('admin', adminUser).allowed || !canAccessTab('operator', adminUser).allowed) {
    failures.push('Active Admin was blocked from Admin or Operator oversight tabs.');
  }

  const passed = failures.length === 0;
  return {
    id: 'url-and-role-page-blocking',
    name: '25. Address-Bar & Role Page Blocking (General Public Refused Protected Tabs)',
    passed,
    summary: passed
      ? `Verified ${addressCases.length} direct URL/hash/query routes and cross-role isolation across signed-out, General Public, Bus Operator, Ambulance, and Admin.`
      : `${failures.length} URL/role page blocking check(s) failed.`,
    details: passed
      ? [
          'Direct URLs (/admin, #/admin, ?tab=admin, /ambulance, #/emergency, /history, /operator, #/bus-operator) parse accurately.',
          'Signed-out visitors and General Public accounts are blocked with Access Restricted alerts on all 4 protected tabs.',
          'Cross-role boundaries enforced: Bus Operators cannot open Ambulance/Admin; Ambulance Operators cannot open Bus Operator/Admin.',
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 26: Recording ambulance trips is permitted ONLY for active ambulance accounts
 * holding an admin-assigned ambulance code (never user, bus_operator, admin, or suspended).
 */
export function testAmbulanceTripOnlyAmbulanceAccounts(): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const base = {
    email: 'acct@city.gov',
    displayName: 'Account',
    createdAtMs: 0,
    updatedAtMs: 0,
  };

  const cases: { label: string; profile: UserProfileRecord | null; expected: boolean }[] = [
    { label: 'Signed out (null)', profile: null, expected: false },
    {
      label: 'General Public (user)',
      profile: { ...base, uid: 'u1', role: 'user', status: 'active', ambulanceCode: '', assignedBusRouteIds: [] },
      expected: false,
    },
    {
      label: 'Bus Operator',
      profile: { ...base, uid: 'u2', role: 'bus_operator', status: 'active', ambulanceCode: '', assignedBusRouteIds: ['sample-b1'] },
      expected: false,
    },
    {
      label: 'Admin without ambulance role',
      profile: { ...base, uid: 'u3', role: 'admin', status: 'active', ambulanceCode: '', assignedBusRouteIds: [] },
      expected: false,
    },
    {
      label: 'Active ambulance missing code',
      profile: { ...base, uid: 'u4', role: 'ambulance', status: 'active', ambulanceCode: '', assignedBusRouteIds: [] },
      expected: false,
    },
    {
      label: 'Suspended ambulance with code AMB-101',
      profile: { ...base, uid: 'u5', role: 'ambulance', status: 'suspended', ambulanceCode: 'AMB-101', assignedBusRouteIds: [] },
      expected: false,
    },
    {
      label: 'Active ambulance with valid code AMB-101',
      profile: { ...base, uid: 'u6', role: 'ambulance', status: 'active', ambulanceCode: 'AMB-101', assignedBusRouteIds: [] },
      expected: true,
    },
  ];

  for (const c of cases) {
    const actual = canRecordAmbulanceTrip(c.profile);
    if (actual !== c.expected) {
      failures.push(`${c.label}: canRecordAmbulanceTrip returned ${actual}, expected ${c.expected}.`);
    }
  }

  const passed = failures.length === 0;
  return {
    id: 'ambulance-trip-only-ambulance-accounts',
    name: '26. Ambulance Trip Recording Allowed Only for Active Ambulance Accounts',
    passed,
    summary: passed
      ? `Verified all ${cases.length} account/code combinations for emergency trip creation (matching firestore.rules /ambulanceTrips create).`
      : `${failures.length}/${cases.length} ambulance trip authorization checks failed.`,
    details: passed
      ? [
          'Only active accounts with role="ambulance" and valid ambulanceCode (e.g. AMB-101) can create trips.',
          'Matches firestore.rules: allow create requires isAmbulance() && incoming().ambulanceCode == caller.ambulanceCode.',
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Test 27: Suspended accounts across every role are refused login and denied all elevated access.
 */
export function testSuspendedAccountsRefusedLogin(): SelfTestResult {
  const start = nowMs();
  const failures: string[] = [];

  const roles = ['user', 'bus_operator', 'ambulance', 'admin'] as const;
  for (const role of roles) {
    const suspended: UserProfileRecord = {
      uid: `susp_${role}`,
      email: `${role}@city.gov`,
      displayName: `Suspended ${role}`,
      role,
      status: 'suspended',
      ambulanceCode: role === 'ambulance' ? 'AMB-101' : '',
      assignedBusRouteIds: role === 'bus_operator' ? ['sample-b1'] : [],
      createdAtMs: 0,
      updatedAtMs: 0,
    };

    const loginCheck = canLoginWithProfile(suspended);
    if (loginCheck.allowed || !loginCheck.reason?.toLowerCase().includes('suspended')) {
      failures.push(`Suspended ${role} was allowed to log in or lacked suspension message.`);
    }
    if (
      canAccessAdminPages(suspended) ||
      canAccessAmbulancePages(suspended) ||
      canAccessBusOperatorDashboard(suspended) ||
      canSubmitTransitProposals(suspended) ||
      canRecordAmbulanceTrip(suspended) ||
      canAccessTab('admin', suspended).allowed ||
      canAccessTab('ambulance', suspended).allowed ||
      canAccessTab('history', suspended).allowed ||
      canAccessTab('operator', suspended).allowed
    ) {
      failures.push(`Suspended ${role} retained privileged page or action capability.`);
    }
  }

  const passed = failures.length === 0;
  return {
    id: 'suspended-accounts-refused-login',
    name: '27. Suspended Accounts Refused Login & Revoked Across All Roles',
    passed,
    summary: passed
      ? `Verified login refusal and complete permission revocation for suspended accounts across all ${roles.length} roles.`
      : `${failures.length} suspended-account check(s) failed.`,
    details: passed
      ? [
          'canLoginWithProfile(...) rejects every suspended role ("Login refused: this account has been suspended by an administrator.").',
          'App signs suspended users out immediately via ensureUserProfileOnSignIn & subscribeToOwnUserProfile; Firestore rules require callerHasActiveProfile().',
        ]
      : failures,
    durationMs: nowMs() - start,
  };
}

/**
 * Runs every self-test in the app on the loaded network using the active settings
 * and records the exact execution timestamp.
 */
export function runAllSelfTests(
  network: RoadNetwork,
  costConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  predictionConfig: PredictionModelConfig = DEFAULT_PREDICTION_MODEL_CONFIG,
  preTrainedModel?: TrainedPredictionModel | null,
  transitAssumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): SelfTestSuiteResult {
  const suiteStart = nowMs();
  const costFn = createBprTimeCostFn(costConfig);
  const resolvedModel =
    preTrainedModel ?? trainPredictionModel(network, trafficConfig, costConfig, predictionConfig);

  const results: SelfTestResult[] = [
    testAStarMatchesDijkstra200Pairs(network, costFn, 200, 42),
    testFiveNodeBruteForce(costConfig),
    testFifoMonotonicity(network, costFn),
    testInvalidInputsReturnErrors(network, costFn),
    testCongestionLevelBoundaries(thresholds),
    testSeededTrafficRepeatability(network, trafficConfig, costConfig, thresholds),
    testPeaksHigherThanOffPeak(network, trafficConfig, costConfig, thresholds),
    testPredictionChangesRoute09vs03(
      network,
      costConfig,
      trafficConfig,
      predictionConfig,
      resolvedModel,
    ),
    testRouteComparisonValidPaths(
      network,
      costConfig,
      trafficConfig,
      predictionConfig,
      resolvedModel,
    ),
    testTransitFleetFormula(transitAssumptions),
    testTransitPathValidation(network),
    testAmbulanceSeverityMonotonicity(
      network,
      costConfig,
      trafficConfig,
      thresholds,
      ambulanceBypassAssumptions,
    ),
    testAmbulanceStatusTransitions(),
    testRbacAccessControlPredicates(),
    testPhase2WorkflowAndStableIds(network),
    testPredictionTimeSplitNoOverlap(
      network,
      costConfig,
      trafficConfig,
      predictionConfig,
      resolvedModel,
    ),
    testTransitDelayNeverNegative(
      network,
      costConfig,
      trafficConfig,
      thresholds,
      transitAssumptions,
    ),
    testTransitCorridorBAvoidsA(
      network,
      costConfig,
      trafficConfig,
      thresholds,
      transitAssumptions,
    ),
    testAmbulanceAlternativeWhenCongested(
      network,
      costConfig,
      trafficConfig,
      thresholds,
      ambulanceBypassAssumptions,
    ),
    testEvaluationSameSeedRepeatability(
      network,
      costConfig,
      trafficConfig,
      predictionConfig,
      resolvedModel,
    ),
    testPartialInfoRegretNeverNegative(network, costConfig, trafficConfig),
    testPartialInfoAllRoadsFreshZeroRegret(network, costConfig, trafficConfig),
    testScenariosBeforeAfterConsistency(
      network,
      costConfig,
      trafficConfig,
      thresholds,
      predictionConfig,
      resolvedModel,
      transitAssumptions,
      ambulanceBypassAssumptions,
    ),
    testRegistrationCreatesGeneralPublicOnly(),
    testUrlAndRolePageBlocking(),
    testAmbulanceTripOnlyAmbulanceAccounts(),
    testSuspendedAccountsRefusedLogin(),
  ];

  const passedCount = results.filter((r) => r.passed).length;
  return {
    allPassed: passedCount === results.length,
    passedCount,
    totalCount: results.length,
    totalDurationMs: nowMs() - suiteStart,
    ranAtIso: new Date().toISOString(),
    results,
  };
}
