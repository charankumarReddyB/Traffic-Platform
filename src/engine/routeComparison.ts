/**
 * Pure TypeScript Route Comparison engine:
 * Computes and compares three routes between an origin and destination:
 *   1) Shortest by distance (minimizes road km — never called "fastest")
 *   2) Fastest under current SIMULATED traffic (minimizes travel-time minutes)
 *   3) Fastest using predicted SIMULATED traffic for the chosen departure time (minimizes travel-time minutes)
 *
 * All three routes are scored under the SAME travel-time traffic function so their
 * estimated minutes are strictly apples-to-apples, and both A* and Dijkstra node
 * expansion counts are recorded.
 */

import { DEFAULT_BPR_COST_CONFIG } from './cost';
import { haversineKm } from './geo';
import { createPredictedCostFn, type TrainedPredictionModel } from './predict';
import { runAStar, runDijkstra, straightLineHeuristicKm, straightLineHeuristicMinutes } from './router';
import { createTrafficCostFn, DEFAULT_TRAFFIC_MODEL_CONFIG } from './trafficModel';
import type {
  BprCostConfig,
  DayOfWeek,
  DirectedEdge,
  EdgeCostFn,
  Hospital,
  RoadIncident,
  RoadNetwork,
  RoadNode,
  RouteResult,
  TrafficModelConfig,
} from './types';

export type ComparisonStrategyId = 'shortest-distance' | 'fastest-current' | 'fastest-predicted';

export type SharedScoringBasis = 'current' | 'predicted';

export interface PathValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ComparedRouteEntry {
  id: ComparisonStrategyId;
  /** Display label — never uses the word "fastest" for distance-only routing. */
  label: string;
  /** True only when the route's objective cost is a travel-time estimate. */
  isTimeBased: boolean;
  ok: boolean;
  error: string | null;
  distanceKm: number | null;
  /** Estimated minutes scored under the shared evaluation traffic (same for all 3 routes). */
  scoredMinutes: number | null;
  /** Route's own objective cost (km for shortest-distance; minutes for time-based routes). */
  objectiveCost: number | null;
  aStarNodesExpanded: number | null;
  dijkstraNodesExpanded: number | null;
  dijkstraAgreed: boolean;
  pathNodeIds: string[];
  pathEdges: DirectedEdge[];
  validation: PathValidationResult;
}

export interface RouteComparisonResult {
  originId: string;
  destinationId: string;
  departureTimeMinutes: number;
  dayOfWeek: DayOfWeek;
  scoringBasis: SharedScoringBasis;
  hasRoute: boolean;
  routes: [ComparedRouteEntry, ComparedRouteEntry, ComparedRouteEntry];
  /** ID of the route with the lowest estimated minutes under the shared traffic (null if no route). */
  bestTimeRouteId: ComparisonStrategyId | null;
  /** Plain-language sentence computed directly from the results explaining why the best route was chosen. */
  explanationSentence: string;
}

/**
 * Finds the nearest road network node to a clicked map coordinate (lat, lon).
 */
export function findNearestNode(
  network: RoadNetwork,
  lat: number,
  lon: number,
): { node: RoadNode; distanceKm: number } | null {
  let bestNode: RoadNode | null = null;
  let bestDist = Infinity;

  for (const node of network.nodes.values()) {
    const d = haversineKm(lat, lon, node.lat, node.lon);
    if (d < bestDist) {
      bestDist = d;
      bestNode = node;
    }
  }

  if (!bestNode) {
    return null;
  }
  return { node: bestNode, distanceKm: bestDist };
}

/**
 * Filters loaded hospitals by plain-text case-insensitive substring query on name or nodeId.
 */
export function searchHospitals(network: RoadNetwork, query: string): Hospital[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return network.hospitals;
  }
  return network.hospitals.filter(
    (h) => h.name.toLowerCase().includes(normalized) || h.nodeId.toLowerCase().includes(normalized),
  );
}

/**
 * Distance-only edge cost function (km), honoring any closed-road incidents.
 */
export function createDistanceCostFn(incidents?: ReadonlyMap<number, RoadIncident>): EdgeCostFn {
  return (edge: DirectedEdge): number => {
    const inc = incidents?.get(edge.undirectedIndex);
    if (inc && inc.mode === 'closed') {
      return Infinity;
    }
    return edge.km;
  };
}

/**
 * Evaluates a path's total travel time in minutes by stepping sequentially through
 * its edges under a single time-dependent traffic cost function.
 */
export function scorePathTravelTimeMinutes(
  pathEdges: readonly DirectedEdge[],
  trafficCostFn: EdgeCostFn,
  departureTimeMinutes: number,
): number {
  let currentTime = departureTimeMinutes;
  for (let i = 0; i < pathEdges.length; i++) {
    const edgeCost = trafficCostFn(pathEdges[i], currentTime);
    if (!Number.isFinite(edgeCost)) {
      return Infinity;
    }
    currentTime += edgeCost;
  }
  return currentTime - departureTimeMinutes;
}

/**
 * Verifies that a route is a structurally valid, simple, connected path on the road network
 * starting at originId, ending at destinationId, using existing open edges with matching distance.
 */
export function validateRoutePath(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  pathNodeIds: readonly string[],
  pathEdges: readonly DirectedEdge[],
  reportedDistanceKm: number,
  incidents?: ReadonlyMap<number, RoadIncident>,
): PathValidationResult {
  const errors: string[] = [];

  if (pathNodeIds.length === 0) {
    return { valid: false, errors: ['Path contains no nodes.'] };
  }
  if (pathNodeIds[0] !== originId) {
    errors.push(`Path starts at "${pathNodeIds[0]}" instead of origin "${originId}".`);
  }
  if (pathNodeIds[pathNodeIds.length - 1] !== destinationId) {
    errors.push(
      `Path ends at "${pathNodeIds[pathNodeIds.length - 1]}" instead of destination "${destinationId}".`,
    );
  }
  if (pathEdges.length !== pathNodeIds.length - 1) {
    errors.push(
      `Edge count (${pathEdges.length}) does not equal node count minus 1 (${pathNodeIds.length - 1}).`,
    );
  }

  const seenNodes = new Set<string>();
  for (const nodeId of pathNodeIds) {
    if (!network.nodes.has(nodeId)) {
      errors.push(`Path references unknown node "${nodeId}".`);
    }
    if (seenNodes.has(nodeId)) {
      errors.push(`Path contains a cycle at node "${nodeId}".`);
    }
    seenNodes.add(nodeId);
  }

  let summedKm = 0;
  for (let i = 0; i < pathEdges.length; i++) {
    const edge = pathEdges[i];
    const expectedFrom = pathNodeIds[i];
    const expectedTo = pathNodeIds[i + 1];

    if (edge.from !== expectedFrom || edge.to !== expectedTo) {
      errors.push(
        `Edge #${i} connects "${edge.from}" -> "${edge.to}", expected "${expectedFrom}" -> "${expectedTo}".`,
      );
      continue;
    }

    const outgoing = network.adjacency.get(expectedFrom) ?? [];
    const match = outgoing.find((e) => e.id === edge.id && e.to === expectedTo);
    if (!match) {
      errors.push(`Edge #${i} (${edge.id}: ${edge.from} -> ${edge.to}) does not exist in network adjacency.`);
    }

    const inc = incidents?.get(edge.undirectedIndex);
    if (inc && inc.mode === 'closed') {
      errors.push(`Edge #${i} (road #${edge.undirectedIndex}) traverses a closed incident road.`);
    }

    summedKm += edge.km;
  }

  if (Math.abs(summedKm - reportedDistanceKm) > 1e-5) {
    errors.push(
      `Reported distance (${reportedDistanceKm.toFixed(6)} km) does not match sum of edge lengths (${summedKm.toFixed(6)} km).`,
    );
  }

  return { valid: errors.length === 0, errors };
}

function sameNodeSequence(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((node, i) => node === b[i]);
}

function buildEntry(
  id: ComparisonStrategyId,
  label: string,
  isTimeBased: boolean,
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  aStarRes: RouteResult,
  dijkstraRes: RouteResult,
  sharedScoringCostFn: EdgeCostFn,
  departureTimeMinutes: number,
  incidents?: ReadonlyMap<number, RoadIncident>,
): ComparedRouteEntry {
  if (!aStarRes.ok) {
    return {
      id,
      label,
      isTimeBased,
      ok: false,
      error: aStarRes.error,
      distanceKm: null,
      scoredMinutes: null,
      objectiveCost: null,
      aStarNodesExpanded: null,
      dijkstraNodesExpanded: null,
      dijkstraAgreed: !dijkstraRes.ok,
      pathNodeIds: [],
      pathEdges: [],
      validation: { valid: false, errors: [aStarRes.error] },
    };
  }

  const scoredMinutes = scorePathTravelTimeMinutes(
    aStarRes.pathEdges,
    sharedScoringCostFn,
    departureTimeMinutes,
  );
  const validation = validateRoutePath(
    network,
    originId,
    destinationId,
    aStarRes.pathNodeIds,
    aStarRes.pathEdges,
    aStarRes.totalDistanceKm,
    incidents,
  );

  const dijkstraAgreed =
    dijkstraRes.ok && Math.abs(dijkstraRes.totalCostMinutes - aStarRes.totalCostMinutes) <= 1e-6;

  return {
    id,
    label,
    isTimeBased,
    ok: true,
    error: null,
    distanceKm: aStarRes.totalDistanceKm,
    scoredMinutes,
    objectiveCost: aStarRes.totalCostMinutes,
    aStarNodesExpanded: aStarRes.visitedNodes,
    dijkstraNodesExpanded: dijkstraRes.ok ? dijkstraRes.visitedNodes : null,
    dijkstraAgreed,
    pathNodeIds: aStarRes.pathNodeIds,
    pathEdges: aStarRes.pathEdges,
    validation,
  };
}

/**
 * Computes all three comparison routes and scores all of them under the SAME traffic model.
 */
export function compareRoutes(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  departureTimeMinutes: number,
  dayOfWeek: DayOfWeek,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  trainedModel: TrainedPredictionModel,
  incidents?: ReadonlyMap<number, RoadIncident>,
  scoringBasis: SharedScoringBasis = 'current',
): RouteComparisonResult {
  const distanceCostFn = createDistanceCostFn(incidents);
  const currentTrafficCostFn = createTrafficCostFn(
    network,
    trafficConfig,
    bprConfig,
    dayOfWeek,
    incidents,
  );
  const predictedTrafficCostFn = createPredictedCostFn(
    trainedModel,
    bprConfig,
    dayOfWeek,
    incidents,
  );

  const sharedScoringCostFn =
    scoringBasis === 'predicted' ? predictedTrafficCostFn : currentTrafficCostFn;
  const scoringLabel =
    scoringBasis === 'predicted'
      ? 'predicted SIMULATED traffic'
      : 'current SIMULATED traffic';

  // (1) Shortest by distance (cost in km, distance heuristic in km — never called "fastest")
  const distAStar = runAStar(
    network,
    originId,
    destinationId,
    distanceCostFn,
    0,
    straightLineHeuristicKm,
  );
  const distDijkstra = runDijkstra(network, originId, destinationId, distanceCostFn, 0);

  // (2) Fastest under current SIMULATED traffic
  const currAStar = runAStar(
    network,
    originId,
    destinationId,
    currentTrafficCostFn,
    departureTimeMinutes,
    straightLineHeuristicMinutes,
  );
  const currDijkstra = runDijkstra(
    network,
    originId,
    destinationId,
    currentTrafficCostFn,
    departureTimeMinutes,
  );

  // (3) Fastest under predicted SIMULATED traffic
  const predAStar = runAStar(
    network,
    originId,
    destinationId,
    predictedTrafficCostFn,
    departureTimeMinutes,
    straightLineHeuristicMinutes,
  );
  const predDijkstra = runDijkstra(
    network,
    originId,
    destinationId,
    predictedTrafficCostFn,
    departureTimeMinutes,
  );

  const entryDist = buildEntry(
    'shortest-distance',
    'Shortest by Distance',
    false,
    network,
    originId,
    destinationId,
    distAStar,
    distDijkstra,
    sharedScoringCostFn,
    departureTimeMinutes,
    incidents,
  );
  const entryCurr = buildEntry(
    'fastest-current',
    'Fastest (Current SIMULATED Traffic)',
    true,
    network,
    originId,
    destinationId,
    currAStar,
    currDijkstra,
    sharedScoringCostFn,
    departureTimeMinutes,
    incidents,
  );
  const entryPred = buildEntry(
    'fastest-predicted',
    'Fastest (Predicted SIMULATED Traffic)',
    true,
    network,
    originId,
    destinationId,
    predAStar,
    predDijkstra,
    sharedScoringCostFn,
    departureTimeMinutes,
    incidents,
  );

  const routes: [ComparedRouteEntry, ComparedRouteEntry, ComparedRouteEntry] = [
    entryDist,
    entryCurr,
    entryPred,
  ];

  const reachable = routes.filter((r) => r.ok && r.scoredMinutes !== null);
  if (reachable.length === 0) {
    return {
      originId,
      destinationId,
      departureTimeMinutes,
      dayOfWeek,
      scoringBasis,
      hasRoute: false,
      routes,
      bestTimeRouteId: null,
      explanationSentence: `No route exists from ${originId} to ${destinationId} (disconnected network or blocked by active road closures).`,
    };
  }

  // Pick the travel-time-based route with the lowest scored minutes under the shared traffic.
  // Never label a distance-only route "fastest"; only select among travel-time routes for "fastest",
  // while comparing fairly against shortest-distance.
  const timeBasedReachable = reachable.filter((r) => r.isTimeBased);
  const sortedByScoredTime = [...timeBasedReachable].sort(
    (a, b) => (a.scoredMinutes ?? Infinity) - (b.scoredMinutes ?? Infinity),
  );
  const best = sortedByScoredTime[0] ?? reachable[0];

  const allSamePath =
    entryDist.ok &&
    entryCurr.ok &&
    entryPred.ok &&
    sameNodeSequence(entryDist.pathNodeIds, entryCurr.pathNodeIds) &&
    sameNodeSequence(entryCurr.pathNodeIds, entryPred.pathNodeIds);

  let explanationSentence: string;
  if (originId === destinationId) {
    explanationSentence = `Origin and destination are the same node (${originId}), requiring 0.00 km and 0.00 estimated minutes.`;
  } else if (allSamePath) {
    explanationSentence = `All three routes selected the exact same path (${best.distanceKm!.toFixed(2)} km, ${best.scoredMinutes!.toFixed(2)} estimated minutes under ${scoringLabel}), so the shortest road path is also the lowest travel-time option.`;
  } else {
    const distMinutes = entryDist.scoredMinutes;
    const distKm = entryDist.distanceKm;
    const otherTimeRoute = timeBasedReachable.find((r) => r.id !== best.id);

    const vsDistPart =
      distMinutes !== null && distKm !== null && Math.abs(distMinutes - best.scoredMinutes!) > 0.005
        ? `saving ${(distMinutes - best.scoredMinutes!).toFixed(2)} min compared to Shortest by Distance (${distKm.toFixed(2)} km, ${distMinutes.toFixed(2)} min)`
        : distMinutes !== null && distKm !== null
          ? `matching Shortest by Distance's travel time (${distMinutes.toFixed(2)} min)`
          : '';

    const vsOtherTimePart =
      otherTimeRoute && otherTimeRoute.scoredMinutes !== null
        ? sameNodeSequence(best.pathNodeIds, otherTimeRoute.pathNodeIds)
          ? `and matching ${otherTimeRoute.label} on the exact same path`
          : `and outperforming ${otherTimeRoute.label} (${otherTimeRoute.scoredMinutes.toFixed(2)} min) by ${(otherTimeRoute.scoredMinutes - best.scoredMinutes!).toFixed(2)} min`
        : '';

    const clauses = [vsDistPart, vsOtherTimePart].filter(Boolean).join(' ');
    explanationSentence = `${best.label} achieved the lowest estimated travel time at ${best.scoredMinutes!.toFixed(2)} minutes (${best.distanceKm!.toFixed(2)} km) under ${scoringLabel}${clauses ? `, ${clauses}` : ''}.`;
  }

  return {
    originId,
    destinationId,
    departureTimeMinutes,
    dayOfWeek,
    scoringBasis,
    hasRoute: true,
    routes,
    bestTimeRouteId: best.id,
    explanationSentence,
  };
}
