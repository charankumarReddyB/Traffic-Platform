/**
 * Pure TypeScript Public Transport simulation, fleet sizing, and operator proposal engine.
 *
 * All bus routes generated from the road network are SAMPLE ROUTES (not real timetables)
 * evaluated under SIMULATED traffic conditions.
 */

import { DEFAULT_BPR_COST_CONFIG } from './cost';
import { runAStar, straightLineHeuristicMinutes } from './router';
import {
  createTrafficCostFn,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  evaluateTrafficSnapshot,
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
  TrafficModelConfig,
} from './types';

export const SAMPLE_ROUTES_LABEL = 'SAMPLE ROUTES, not real timetables';

/**
 * Editable public transport modeling assumptions (Rule 5).
 */
export interface TransitAssumptions {
  /** Dwell time per intermediate stop in seconds (default 30 s, ASSUMPTION). */
  dwellSecondsPerStop: number;
  /** Layover recovery time per full cycle in minutes (default 5 min, ASSUMPTION). */
  layoverMinutes: number;
  /**
   * Return trip time multiplier relative to outbound trip time (default 1.0 = return equals outbound, ASSUMPTION).
   * Cycle time = (1 + returnTripFactor) * tripTime + layoverMinutes.
   */
  returnTripFactor: number;
  /** Delay detection threshold in minutes — stops with delay strictly above this value are flagged (default 1.0 min). */
  delayAlertThresholdMin?: number;
}

export const DEFAULT_DELAY_ALERT_THRESHOLD_MIN = 1.0;

export const DEFAULT_TRANSIT_ASSUMPTIONS: TransitAssumptions = {
  dwellSecondsPerStop: 30,
  layoverMinutes: 5,
  returnTripFactor: 1.0,
  delayAlertThresholdMin: DEFAULT_DELAY_ALERT_THRESHOLD_MIN,
};

export interface BusStop {
  /** Index inside the route's junctionIds array. */
  junctionIndex: number;
  nodeId: string;
  name: string;
}

export interface BusRouteDefinition {
  id: string;
  code: string;
  name: string;
  /** Ordered sequence of directly connected road network junction node IDs. */
  junctionIds: string[];
  stops: BusStop[];
  /** First daily departure in minutes after midnight (e.g., 360 = 06:00). */
  firstDepartureMin: number;
  /** Last daily departure in minutes after midnight (e.g., 1320 = 22:00). */
  lastDepartureMin: number;
  /** Scheduled headway between consecutive departures in minutes. */
  headwayMin: number;
  /** Number of buses currently assigned to this route. */
  assignedFleetBuses: number;
  /** Explicitly flags synthetic sample routes. */
  isSample: boolean;
  /** Network identifier this official route was saved against (optional for local sample routes). */
  networkId?: string;
  /** Whether an official Firestore route is published to general users and operators. */
  published?: boolean;
  /** True when synchronized from /transitRoutes in Cloud Firestore. */
  isOfficial?: boolean;
  updatedByUid?: string;
  updatedByName?: string;
  updatedAtMs?: number | null;
}

export interface CanonicalRouteSnapshot {
  id: string;
  code: string;
  name: string;
  junctionIds: string[];
  stops: BusStop[];
  firstDepartureMin: number;
  lastDepartureMin: number;
  headwayMin: number;
  assignedFleetBuses: number;
  isSample: boolean;
}

export interface StopArrivalMetric {
  stopOrder: number;
  stopName: string;
  nodeId: string;
  junctionIndex: number;
  freeFlowElapsedMin: number;
  expectedElapsedMin: number;
  freeFlowArrivalClockMin: number;
  expectedArrivalClockMin: number;
  delayMin: number;
  /** True when delayMin exceeds the active delayAlertThresholdMin setting (or route is blocked). */
  isDelayed: boolean;
}

export interface CongestedSegmentMetric {
  segmentIndex: number;
  edgeIndex: number;
  from: string;
  to: string;
  km: number;
  load: number | null;
  level: CongestionLevel;
  freeFlowMin: number;
  expectedMin: number;
  delayMin: number;
}

export interface TimetablePreviewEntry {
  tripNumber: number;
  departureMin: number;
  expectedArrivalMin: number;
}

export interface TimetablePreview {
  firstDepartureMin: number;
  lastDepartureMin: number;
  headwayMin: number;
  totalDailyTrips: number;
  sampleTrips: TimetablePreviewEntry[];
}

export interface FleetCheckResult {
  tripTimeMin: number;
  layoverMinutes: number;
  returnTripFactor: number;
  cycleTimeMin: number;
  headwayMin: number;
  busesNeeded: number;
  assignedFleetBuses: number;
  fleetEnough: boolean;
  /** Positive = spare buses, negative = shortfall. */
  surplusOrShortfall: number;
}

export interface TransitPathValidationResult {
  valid: boolean;
  errors: string[];
  edges: DirectedEdge[];
  blockedByClosureCount: number;
}

export interface BusRouteEvaluation {
  route: BusRouteDefinition;
  valid: boolean;
  validationErrors: string[];
  departureTimeMinutes: number;
  dayOfWeek: DayOfWeek;
  totalDistanceKm: number;
  freeFlowTripTimeMin: number;
  expectedTripTimeMin: number;
  totalDelayMin: number;
  delayAlertThresholdMin: number;
  delayedStopCount: number;
  blockedByClosure: boolean;
  stopArrivals: StopArrivalMetric[];
  congestedSegments: CongestedSegmentMetric[];
  timetable: TimetablePreview;
  fleetCheck: FleetCheckResult | null;
}

export interface TransitProposalDraft {
  targetRouteId: string;
  proposedJunctionIds: string[];
  /** Optional operator-edited named stops aligned with proposedJunctionIds. */
  proposedStops?: BusStop[];
  firstDepartureMin: number;
  lastDepartureMin: number;
  headwayMin: number;
  assignedFleetBuses: number;
  operatorNote: string;
}

export interface RouteOptimizationSuggestion {
  found: boolean;
  improved: boolean;
  strategyLabel: string;
  summary: string;
  suggestedJunctionIds: string[];
  suggestedStops: BusStop[];
  comparison: TransitProposalComparison | null;
}

export interface TransitProposalComparison {
  valid: boolean;
  validationErrors: string[];
  proposedRoute: BusRouteDefinition | null;
  before: BusRouteEvaluation | null;
  after: BusRouteEvaluation | null;
  tripTimeDeltaMin: number | null;
  delayDeltaMin: number | null;
  congestedSegmentsDelta: number | null;
  busesNeededDelta: number | null;
}

export type ProposalStatus = 'pending' | 'approved' | 'rejected';

export interface TransitProposalRecord {
  id: string;
  proposalId: string;
  routeId: string;
  networkId: string;
  operatorUid: string;
  operatorName: string;
  createdAtLabel: string;
  targetRouteId: string;
  targetRouteLabel: string;
  draft: TransitProposalDraft;
  originalRoute: BusRouteDefinition;
  proposedRoute: BusRouteDefinition;
  justification: string;
  status: ProposalStatus;
  adminUid: string;
  adminComment: string;
  createdAtMs: number | null;
  reviewedAtMs: number | null;
}

/**
 * Strips extra UI/persistence metadata so nested originalRoute/proposedRoute objects
 * match the strict 10-field schema validated by firestore.rules isValidRouteSnapshot().
 */
export function toCanonicalRouteSnapshot(route: BusRouteDefinition): CanonicalRouteSnapshot {
  return {
    id: route.id,
    code: route.code,
    name: route.name,
    junctionIds: [...route.junctionIds],
    stops: route.stops.map((s) => ({
      junctionIndex: Math.max(0, Math.round(s.junctionIndex)),
      nodeId: s.nodeId,
      name: s.name,
    })),
    firstDepartureMin: Math.round(route.firstDepartureMin),
    lastDepartureMin: Math.round(route.lastDepartureMin),
    headwayMin: Math.max(1, Math.round(route.headwayMin)),
    assignedFleetBuses: Math.max(1, Math.round(route.assignedFleetBuses)),
    isSample: Boolean(route.isSample),
  };
}

/**
 * Merges Firestore official routes with initial sample demonstration routes without
 * creating duplicate route IDs or blindly applying incompatible graph paths.
 *
 * Rules:
 * - Official routes whose junctionIds all exist in the loaded RoadNetwork override
 *   matching sample routes (by route.id) and append any new official routes.
 * - Sample routes remain available as initial demonstration data whenever no compatible
 *   official Firestore record supersedes them.
 */
export function mergeOfficialAndSampleBusRoutes(
  sampleRoutes: readonly BusRouteDefinition[],
  officialRoutes: readonly BusRouteDefinition[],
  network: RoadNetwork | null,
  networkId: string,
): { routes: BusRouteDefinition[]; skippedIncompatibleOfficialIds: string[] } {
  const byId = new Map<string, BusRouteDefinition>();
  const orderedIds: string[] = [];

  for (const sample of sampleRoutes) {
    byId.set(sample.id, { ...sample, isOfficial: false });
    orderedIds.push(sample.id);
  }

  const skippedIncompatibleOfficialIds: string[] = [];

  for (const official of officialRoutes) {
    const allNodesExist =
      network !== null &&
      official.junctionIds.length >= 2 &&
      official.junctionIds.every((id) => network.nodes.has(id));
    const matchesNetwork =
      network === null ||
      official.networkId === networkId ||
      allNodesExist;

    if (!matchesNetwork || (network !== null && !allNodesExist)) {
      skippedIncompatibleOfficialIds.push(official.id);
      continue;
    }

    if (!byId.has(official.id)) {
      orderedIds.push(official.id);
    }
    byId.set(official.id, {
      ...official,
      isOfficial: true,
    });
  }

  return {
    routes: orderedIds.map((id) => byId.get(id)!),
    skippedIncompatibleOfficialIds,
  };
}

/**
 * Pure fleet sizing formula:
 * - cycleTime = (1 + returnTripFactor) * tripTime + layoverMinutes
 *   (default returnTripFactor = 1.0, layoverMinutes = 5 => 2 * tripTime + 5)
 * - busesNeeded = ceil(cycleTime / headwayMin)
 */
export function computeFleetCheck(
  tripTimeMin: number,
  headwayMin: number,
  assignedFleetBuses: number,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
): FleetCheckResult {
  const safeHeadway = Math.max(1, headwayMin);
  const safeLayover = Math.max(0, assumptions.layoverMinutes);
  const safeReturnFactor = Math.max(0, assumptions.returnTripFactor);
  const cycleTimeMin = (1 + safeReturnFactor) * tripTimeMin + safeLayover;
  const busesNeeded = Math.max(1, Math.ceil(cycleTimeMin / safeHeadway));
  const safeAssigned = Math.max(0, Math.round(assignedFleetBuses));

  return {
    tripTimeMin,
    layoverMinutes: safeLayover,
    returnTripFactor: safeReturnFactor,
    cycleTimeMin,
    headwayMin: safeHeadway,
    busesNeeded,
    assignedFleetBuses: safeAssigned,
    fleetEnough: safeAssigned >= busesNeeded,
    surplusOrShortfall: safeAssigned - busesNeeded,
  };
}

/**
 * Validates that an ordered junction list is a connected road path on the loaded network.
 * Rejects unknown junctions, sequences shorter than 2 nodes, consecutive duplicates,
 * and any step where no direct road edge connects consecutive junctions.
 */
export function validateTransitJunctionSequence(
  network: RoadNetwork,
  junctionIds: readonly string[],
  incidents?: ReadonlyMap<number, RoadIncident>,
): TransitPathValidationResult {
  const errors: string[] = [];
  const edges: DirectedEdge[] = [];
  let blockedByClosureCount = 0;

  if (junctionIds.length < 2) {
    return {
      valid: false,
      errors: ['Proposed junction sequence must include at least 2 junctions.'],
      edges: [],
      blockedByClosureCount: 0,
    };
  }

  for (let i = 0; i < junctionIds.length; i++) {
    const id = junctionIds[i];
    if (!network.nodes.has(id)) {
      errors.push(`Unknown junction "${id}" at position ${i + 1} (does not exist in network.json).`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, edges: [], blockedByClosureCount: 0 };
  }

  for (let i = 0; i < junctionIds.length - 1; i++) {
    const from = junctionIds[i];
    const to = junctionIds[i + 1];
    if (from === to) {
      errors.push(`Consecutive duplicate junction "${from}" at positions ${i + 1}–${i + 2}.`);
      continue;
    }

    const outgoing = network.adjacency.get(from) ?? [];
    const matching = outgoing.filter((e) => e.to === to);
    if (matching.length === 0) {
      errors.push(
        `Disconnected road path: no direct road connects junction "${from}" to "${to}" (step ${i + 1} → ${i + 2}).`,
      );
      continue;
    }

    // Pick shortest free-flow edge if parallel edges exist
    matching.sort((a, b) => a.freeFlowMin - b.freeFlowMin);
    const chosen = matching[0];
    edges.push(chosen);

    const inc = incidents?.get(chosen.undirectedIndex);
    if (inc?.mode === 'closed') {
      blockedByClosureCount++;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    edges,
    blockedByClosureCount,
  };
}

/**
 * Builds named stops along a validated junction list, automatically naming hospital junctions
 * when present and spacing intermediate stops cleanly from start terminus to end terminus.
 */
export function buildNamedStopsForJunctions(
  network: RoadNetwork,
  junctionIds: readonly string[],
  routeCode: string,
): BusStop[] {
  if (junctionIds.length === 0) {
    return [];
  }

  const hospitalByNode = new Map<string, string>();
  for (const h of network.hospitals) {
    if (!hospitalByNode.has(h.nodeId)) {
      hospitalByNode.set(h.nodeId, h.name);
    }
  }

  const stopIndices = new Set<number>();
  stopIndices.add(0);
  stopIndices.add(junctionIds.length - 1);

  // Include any hospital junction on the route
  for (let i = 1; i < junctionIds.length - 1; i++) {
    if (hospitalByNode.has(junctionIds[i])) {
      stopIndices.add(i);
    }
  }

  // Ensure ~4–6 evenly spaced stops across longer routes
  const targetIntermediateCount = Math.min(4, Math.max(1, junctionIds.length - 2));
  if (junctionIds.length > 2) {
    for (let k = 1; k <= targetIntermediateCount; k++) {
      const idx = Math.round((k * (junctionIds.length - 1)) / (targetIntermediateCount + 1));
      if (idx > 0 && idx < junctionIds.length - 1) {
        stopIndices.add(idx);
      }
    }
  }

  const sortedIndices = Array.from(stopIndices).sort((a, b) => a - b);
  return sortedIndices.map((jIdx, order) => {
    const nodeId = junctionIds[jIdx];
    const hospitalName = hospitalByNode.get(nodeId);
    let name: string;
    if (hospitalName) {
      name = `${hospitalName} Stop`;
    } else if (order === 0) {
      name = `${routeCode} Start Terminus (${nodeId})`;
    } else if (order === sortedIndices.length - 1) {
      name = `${routeCode} End Terminus (${nodeId})`;
    } else {
      name = `${routeCode} Stop ${order} (${nodeId})`;
    }
    return {
      junctionIndex: jIdx,
      nodeId,
      name,
    };
  });
}

/**
 * Returns the set of undirected road edge indices traversed by a validated junction sequence.
 */
export function getUndirectedEdgeSetForPath(
  network: RoadNetwork,
  junctionIds: readonly string[],
): Set<number> {
  const check = validateTransitJunctionSequence(network, junctionIds);
  const edgeSet = new Set<number>();
  for (const e of check.edges) {
    edgeSet.add(e.undirectedIndex);
  }
  return edgeSet;
}

/**
 * Counts how many undirected road edges are shared between two junction sequences.
 */
export function countSharedUndirectedEdges(
  network: RoadNetwork,
  pathA: readonly string[],
  pathB: readonly string[],
): { sharedCount: number; pathAEdgeCount: number; pathBEdgeCount: number } {
  const setA = getUndirectedEdgeSetForPath(network, pathA);
  const setB = getUndirectedEdgeSetForPath(network, pathB);
  let sharedCount = 0;
  for (const edgeIdx of setB) {
    if (setA.has(edgeIdx)) {
      sharedCount++;
    }
  }
  return {
    sharedCount,
    pathAEdgeCount: setA.size,
    pathBEdgeCount: setB.size,
  };
}

/**
 * Picks a far-apart reachable pair of junctions on the loaded network by evaluating
 * extreme geographic candidates (West-East, South-North, SW-NE, NW-SE) and selecting
 * the connected pair with the largest shortest-path distance (preferring pairs that
 * also support an edge-disjoint alternative corridor).
 */
function pickFarApartJunctionPair(
  network: RoadNetwork,
): { originId: string; destinationId: string; shortestPath: string[] } | null {
  const n = network.nodeIds.length;
  if (n < 2) {
    return null;
  }

  const distanceCostFn: EdgeCostFn = (edge) => edge.km;
  const zeroHeuristic = () => 0;

  const byLon = [...network.nodeIds].sort(
    (a, b) => network.nodes.get(a)!.lon - network.nodes.get(b)!.lon,
  );
  const byLat = [...network.nodeIds].sort(
    (a, b) => network.nodes.get(a)!.lat - network.nodes.get(b)!.lat,
  );
  const bySum = [...network.nodeIds].sort((a, b) => {
    const na = network.nodes.get(a)!;
    const nb = network.nodes.get(b)!;
    return na.lat + na.lon - (nb.lat + nb.lon);
  });
  const byDiff = [...network.nodeIds].sort((a, b) => {
    const na = network.nodes.get(a)!;
    const nb = network.nodes.get(b)!;
    return na.lat - na.lon - (nb.lat - nb.lon);
  });

  const candidatePairs: [string, string][] = [
    [bySum[0], bySum[n - 1]], // SW -> NE diagonal
    [byDiff[0], byDiff[n - 1]], // SE -> NW diagonal
    [byLon[0], byLon[n - 1]], // W -> E
    [byLat[0], byLat[n - 1]], // S -> N
    [bySum[Math.min(1, n - 1)], bySum[Math.max(0, n - 2)]],
    [byLon[Math.floor(n * 0.1)], byLon[Math.floor(n * 0.9)]],
  ];

  let best: {
    originId: string;
    destinationId: string;
    shortestPath: string[];
    distanceKm: number;
    hasEdgeDisjointAlt: boolean;
  } | null = null;

  for (const [o, d] of candidatePairs) {
    if (o === d) continue;
    const res = runAStar(network, o, d, distanceCostFn, 0, zeroHeuristic);
    if (!res.ok || res.pathNodeIds.length < 2) continue;

    // Check if an edge-disjoint alternative exists between this pair
    const usedEdges = getUndirectedEdgeSetForPath(network, res.pathNodeIds);
    const disjointCostFn: EdgeCostFn = (edge) =>
      usedEdges.has(edge.undirectedIndex) ? Infinity : edge.km;
    const altRes = runAStar(network, o, d, disjointCostFn, 0, zeroHeuristic);
    const hasEdgeDisjointAlt = altRes.ok && altRes.pathNodeIds.length >= 2;

    const better =
      !best ||
      (hasEdgeDisjointAlt && !best.hasEdgeDisjointAlt) ||
      (hasEdgeDisjointAlt === best.hasEdgeDisjointAlt && res.totalDistanceKm > best.distanceKm);

    if (better) {
      best = {
        originId: o,
        destinationId: d,
        shortestPath: res.pathNodeIds,
        distanceKm: res.totalDistanceKm,
        hasEdgeDisjointAlt,
      };
    }
  }

  if (best) {
    return {
      originId: best.originId,
      destinationId: best.destinationId,
      shortestPath: best.shortestPath,
    };
  }

  const firstEdge = network.undirectedEdges[0];
  return firstEdge
    ? { originId: firstEdge.a, destinationId: firstEdge.b, shortestPath: [firstEdge.a, firstEdge.b] }
    : null;
}

/**
 * Generates two valid, connected SAMPLE bus corridors between far-apart junctions
 * of the loaded road network (labeled "SAMPLE ROUTES, not real timetables"):
 * - Corridor A (B1): shortest path between the far-apart junctions.
 * - Corridor B (B2): alternative corridor between the same far-apart junctions that
 *   avoids Corridor A's roads (strictly edge-disjoint whenever possible, otherwise
 *   minimizing overlap via heavy avoidance penalty).
 */
export function generateSampleBusRoutes(network: RoadNetwork): BusRouteDefinition[] {
  const n = network.nodeIds.length;
  if (n < 2 || network.undirectedEdges.length === 0) {
    return [];
  }

  const pair = pickFarApartJunctionPair(network);
  if (!pair) {
    return [];
  }

  const { originId, destinationId, shortestPath: pathA } = pair;
  const corridorAEdges = getUndirectedEdgeSetForPath(network, pathA);
  const zeroHeuristic = () => 0;

  // 1) Try strictly edge-disjoint alternative (0 shared roads with Corridor A)
  const strictAvoidCostFn: EdgeCostFn = (edge) =>
    corridorAEdges.has(edge.undirectedIndex) ? Infinity : edge.km;
  const strictAlt = runAStar(network, originId, destinationId, strictAvoidCostFn, 0, zeroHeuristic);

  let pathB: string[];
  if (strictAlt.ok && strictAlt.pathNodeIds.length >= 2) {
    pathB = strictAlt.pathNodeIds;
  } else {
    // 2) Fallback when the graph has cut-edges/bridges: heavily penalize Corridor A's roads
    const penalizedAvoidCostFn: EdgeCostFn = (edge) =>
      corridorAEdges.has(edge.undirectedIndex) ? edge.km + 10_000 : edge.km;
    const penalizedAlt = runAStar(
      network,
      originId,
      destinationId,
      penalizedAvoidCostFn,
      0,
      zeroHeuristic,
    );
    pathB =
      penalizedAlt.ok && penalizedAlt.pathNodeIds.length >= 2
        ? penalizedAlt.pathNodeIds
        : [...pathA];
  }

  const routeA: BusRouteDefinition = {
    id: 'sample-b1',
    code: 'B1',
    name: 'Corridor A (B1) — Shortest Path (SAMPLE)',
    junctionIds: pathA,
    stops: buildNamedStopsForJunctions(network, pathA, 'B1'),
    firstDepartureMin: 360, // 06:00
    lastDepartureMin: 1320, // 22:00
    headwayMin: 15,
    assignedFleetBuses: 3,
    isSample: true,
  };

  const routeB: BusRouteDefinition = {
    id: 'sample-b2',
    code: 'B2',
    name: 'Corridor B (B2) — Alternative Avoiding A (SAMPLE)',
    junctionIds: pathB,
    stops: buildNamedStopsForJunctions(network, pathB, 'B2'),
    firstDepartureMin: 390, // 06:30
    lastDepartureMin: 1290, // 21:30
    headwayMin: 20,
    assignedFleetBuses: 2,
    isSample: true,
  };

  return [routeA, routeB];
}

function buildTimetablePreview(
  firstDepartureMin: number,
  lastDepartureMin: number,
  headwayMin: number,
  expectedTripTimeMin: number,
): TimetablePreview {
  const safeHeadway = Math.max(1, headwayMin);
  const safeFirst = Math.max(0, Math.min(1439, firstDepartureMin));
  const safeLast = Math.max(safeFirst, Math.min(1439, lastDepartureMin));

  const allDepartures: number[] = [];
  for (let dep = safeFirst; dep <= safeLast; dep += safeHeadway) {
    allDepartures.push(dep);
    if (allDepartures.length > 500) break;
  }

  // Show first 5 departures + final departure in compact preview
  const previewIndices: number[] = [];
  for (let i = 0; i < Math.min(5, allDepartures.length); i++) {
    previewIndices.push(i);
  }
  if (allDepartures.length > 5) {
    previewIndices.push(allDepartures.length - 1);
  }

  const sampleTrips: TimetablePreviewEntry[] = previewIndices.map((idx) => ({
    tripNumber: idx + 1,
    departureMin: allDepartures[idx],
    expectedArrivalMin: Number.isFinite(expectedTripTimeMin)
      ? allDepartures[idx] + expectedTripTimeMin
      : Infinity,
  }));

  return {
    firstDepartureMin: safeFirst,
    lastDepartureMin: safeLast,
    headwayMin: safeHeadway,
    totalDailyTrips: allDepartures.length,
    sampleTrips,
  };
}

/**
 * Evaluates a bus route under the SIMULATED traffic model at the chosen departure time and day.
 */
export function evaluateBusRoute(
  network: RoadNetwork,
  route: BusRouteDefinition,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  departureTimeMinutes = 510,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): BusRouteEvaluation {
  const delayAlertThresholdMin = Math.max(
    0,
    assumptions.delayAlertThresholdMin ?? DEFAULT_DELAY_ALERT_THRESHOLD_MIN,
  );
  const pathCheck = validateTransitJunctionSequence(network, route.junctionIds, incidents);

  if (!pathCheck.valid) {
    return {
      route,
      valid: false,
      validationErrors: pathCheck.errors,
      departureTimeMinutes,
      dayOfWeek,
      totalDistanceKm: 0,
      freeFlowTripTimeMin: 0,
      expectedTripTimeMin: 0,
      totalDelayMin: 0,
      delayAlertThresholdMin,
      delayedStopCount: 0,
      blockedByClosure: false,
      stopArrivals: [],
      congestedSegments: [],
      timetable: buildTimetablePreview(route.firstDepartureMin, route.lastDepartureMin, route.headwayMin, 0),
      fleetCheck: null,
    };
  }

  const trafficCostFn = createTrafficCostFn(network, trafficConfig, bprConfig, dayOfWeek, incidents);
  const snapshot = evaluateTrafficSnapshot(
    network,
    trafficConfig,
    bprConfig,
    thresholds,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  );

  const dwellMin = Math.max(0, assumptions.dwellSecondsPerStop) / 60;
  const stopByJunctionIdx = new Map<number, BusStop>();
  for (const s of route.stops) {
    stopByJunctionIdx.set(s.junctionIndex, s);
  }

  const stopArrivals: StopArrivalMetric[] = [];
  const congestedSegments: CongestedSegmentMetric[] = [];

  let freeFlowElapsed = 0;
  let expectedElapsed = 0;
  let totalDistanceKm = 0;
  let blockedByClosure = false;

  // Record start stop (junction 0)
  const firstStop = stopByJunctionIdx.get(0) ?? {
    junctionIndex: 0,
    nodeId: route.junctionIds[0],
    name: `Stop 1 (${route.junctionIds[0]})`,
  };
  stopArrivals.push({
    stopOrder: 1,
    stopName: firstStop.name,
    nodeId: firstStop.nodeId,
    junctionIndex: 0,
    freeFlowElapsedMin: 0,
    expectedElapsedMin: 0,
    freeFlowArrivalClockMin: departureTimeMinutes,
    expectedArrivalClockMin: departureTimeMinutes,
    delayMin: 0,
    isDelayed: false,
  });

  const lastJunctionIdx = route.junctionIds.length - 1;

  for (let i = 0; i < pathCheck.edges.length; i++) {
    const edge = pathCheck.edges[i];
    totalDistanceKm += edge.km;

    const segFreeFlow = edge.freeFlowMin;
    const segExpected = blockedByClosure
      ? Infinity
      : trafficCostFn(edge, departureTimeMinutes + expectedElapsed);

    if (!Number.isFinite(segExpected)) {
      blockedByClosure = true;
    }

    freeFlowElapsed += segFreeFlow;
    expectedElapsed = blockedByClosure ? Infinity : expectedElapsed + segExpected;

    const segDelay = Number.isFinite(segExpected)
      ? Math.max(0, segExpected - segFreeFlow)
      : Infinity;

    const roadState = snapshot.roads[edge.undirectedIndex];
    if (roadState && roadState.effectiveLevel !== 'green') {
      congestedSegments.push({
        segmentIndex: i,
        edgeIndex: edge.undirectedIndex,
        from: edge.from,
        to: edge.to,
        km: edge.km,
        load: roadState.effectiveLoad,
        level: roadState.effectiveLevel,
        freeFlowMin: segFreeFlow,
        expectedMin: segExpected,
        delayMin: segDelay,
      });
    }

    const nextJunctionIdx = i + 1;
    const stop = stopByJunctionIdx.get(nextJunctionIdx);
    if (stop || nextJunctionIdx === lastJunctionIdx) {
      const resolvedStop = stop ?? {
        junctionIndex: nextJunctionIdx,
        nodeId: route.junctionIds[nextJunctionIdx],
        name: `Terminus (${route.junctionIds[nextJunctionIdx]})`,
      };
      const stopDelayMin = Number.isFinite(expectedElapsed)
        ? Math.max(0, expectedElapsed - freeFlowElapsed)
        : Infinity;
      const isDelayed = !Number.isFinite(stopDelayMin) || stopDelayMin > delayAlertThresholdMin;
      stopArrivals.push({
        stopOrder: stopArrivals.length + 1,
        stopName: resolvedStop.name,
        nodeId: resolvedStop.nodeId,
        junctionIndex: nextJunctionIdx,
        freeFlowElapsedMin: freeFlowElapsed,
        expectedElapsedMin: expectedElapsed,
        freeFlowArrivalClockMin: departureTimeMinutes + freeFlowElapsed,
        expectedArrivalClockMin: Number.isFinite(expectedElapsed)
          ? departureTimeMinutes + expectedElapsed
          : Infinity,
        delayMin: stopDelayMin,
        isDelayed,
      });

      // Add scheduled dwell time at intermediate stops (before departing to next segment)
      if (nextJunctionIdx < lastJunctionIdx) {
        freeFlowElapsed += dwellMin;
        if (!blockedByClosure) {
          expectedElapsed += dwellMin;
        }
      }
    }
  }

  const totalDelayMin = Number.isFinite(expectedElapsed)
    ? Math.max(0, expectedElapsed - freeFlowElapsed)
    : Infinity;
  const delayedStopCount = stopArrivals.filter((s) => s.isDelayed).length;

  const timetable = buildTimetablePreview(
    route.firstDepartureMin,
    route.lastDepartureMin,
    route.headwayMin,
    expectedElapsed,
  );

  const fleetCheck = Number.isFinite(expectedElapsed)
    ? computeFleetCheck(expectedElapsed, route.headwayMin, route.assignedFleetBuses, assumptions)
    : null;

  return {
    route,
    valid: true,
    validationErrors: [],
    departureTimeMinutes,
    dayOfWeek,
    totalDistanceKm,
    freeFlowTripTimeMin: freeFlowElapsed,
    expectedTripTimeMin: expectedElapsed,
    totalDelayMin,
    delayAlertThresholdMin,
    delayedStopCount,
    blockedByClosure,
    stopArrivals,
    congestedSegments,
    timetable,
    fleetCheck,
  };
}

/**
 * Validates and evaluates an operator's proposed junction sequence or schedule against
 * the current route, returning exact before-and-after minutes, congested segments, and fleet needs.
 */
export function evaluateTransitProposal(
  network: RoadNetwork,
  currentRoute: BusRouteDefinition,
  draft: TransitProposalDraft,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  departureTimeMinutes = 510,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): TransitProposalComparison {
  const errors: string[] = [];

  const pathValidation = validateTransitJunctionSequence(network, draft.proposedJunctionIds, incidents);
  if (!pathValidation.valid) {
    errors.push(...pathValidation.errors);
  }
  if (draft.proposedJunctionIds.length > 200) {
    errors.push('Proposed route cannot exceed 200 junctions.');
  }
  if (!Number.isFinite(draft.headwayMin) || draft.headwayMin < 1 || draft.headwayMin > 240) {
    errors.push('Proposed headway must be between 1 and 240 minutes.');
  }
  if (
    !Number.isFinite(draft.firstDepartureMin) ||
    !Number.isFinite(draft.lastDepartureMin) ||
    draft.firstDepartureMin < 0 ||
    draft.lastDepartureMin > 1439 ||
    draft.lastDepartureMin <= draft.firstDepartureMin
  ) {
    errors.push('Last departure must be after first departure within 00:00–23:59.');
  }
  if (
    !Number.isFinite(draft.assignedFleetBuses) ||
    draft.assignedFleetBuses < 1 ||
    draft.assignedFleetBuses > 500
  ) {
    errors.push('Assigned fleet size must be between 1 and 500 buses.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      validationErrors: errors,
      proposedRoute: null,
      before: null,
      after: null,
      tripTimeDeltaMin: null,
      delayDeltaMin: null,
      congestedSegmentsDelta: null,
      busesNeededDelta: null,
    };
  }

  const sameJunctions =
    draft.proposedJunctionIds.length === currentRoute.junctionIds.length &&
    draft.proposedJunctionIds.every((id, idx) => id === currentRoute.junctionIds[idx]);

  // Honor operator-edited stops if supplied and aligned with proposedJunctionIds
  let resolvedStops: BusStop[];
  if (draft.proposedStops && draft.proposedStops.length >= 2) {
    const validCustomStops = draft.proposedStops
      .filter(
        (s) =>
          s.junctionIndex >= 0 &&
          s.junctionIndex < draft.proposedJunctionIds.length &&
          draft.proposedJunctionIds[s.junctionIndex] === s.nodeId &&
          s.name.trim().length > 0,
      )
      .sort((a, b) => a.junctionIndex - b.junctionIndex);
    resolvedStops =
      validCustomStops.length >= 2
        ? validCustomStops.map((s) => ({
            junctionIndex: s.junctionIndex,
            nodeId: s.nodeId,
            name: s.name.trim(),
          }))
        : buildNamedStopsForJunctions(network, draft.proposedJunctionIds, currentRoute.code);
  } else if (sameJunctions) {
    resolvedStops = currentRoute.stops;
  } else {
    resolvedStops = buildNamedStopsForJunctions(
      network,
      draft.proposedJunctionIds,
      currentRoute.code,
    );
  }

  const proposedRoute: BusRouteDefinition = {
    ...currentRoute,
    junctionIds: [...draft.proposedJunctionIds],
    stops: resolvedStops,
    firstDepartureMin: draft.firstDepartureMin,
    lastDepartureMin: draft.lastDepartureMin,
    headwayMin: draft.headwayMin,
    assignedFleetBuses: Math.round(draft.assignedFleetBuses),
  };

  const before = evaluateBusRoute(
    network,
    currentRoute,
    trafficConfig,
    bprConfig,
    thresholds,
    assumptions,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  );
  const after = evaluateBusRoute(
    network,
    proposedRoute,
    trafficConfig,
    bprConfig,
    thresholds,
    assumptions,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  );

  return {
    valid: true,
    validationErrors: [],
    proposedRoute,
    before,
    after,
    tripTimeDeltaMin:
      Number.isFinite(after.expectedTripTimeMin) && Number.isFinite(before.expectedTripTimeMin)
        ? after.expectedTripTimeMin - before.expectedTripTimeMin
        : null,
    delayDeltaMin:
      Number.isFinite(after.totalDelayMin) && Number.isFinite(before.totalDelayMin)
        ? after.totalDelayMin - before.totalDelayMin
        : null,
    congestedSegmentsDelta: after.congestedSegments.length - before.congestedSegments.length,
    busesNeededDelta:
      after.fleetCheck && before.fleetCheck
        ? after.fleetCheck.busesNeeded - before.fleetCheck.busesNeeded
        : null,
  };
}

/**
 * Uses the routing engine (A*) to suggest an alternative connected junction sequence
 * between the route's start and end termini under the active SIMULATED traffic conditions,
 * and computes exact before-vs-after trip time, delay, congested roads, and fleet impact.
 */
export function suggestOptimizedBusRoute(
  network: RoadNetwork,
  currentRoute: BusRouteDefinition,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  assumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  departureTimeMinutes = 510,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): RouteOptimizationSuggestion {
  if (currentRoute.junctionIds.length < 2) {
    return {
      found: false,
      improved: false,
      strategyLabel: 'No route endpoints',
      summary: 'Route must have at least 2 junctions before an alternative can be computed.',
      suggestedJunctionIds: [],
      suggestedStops: [],
      comparison: null,
    };
  }

  const originId = currentRoute.junctionIds[0];
  const destinationId = currentRoute.junctionIds[currentRoute.junctionIds.length - 1];
  const baseTrafficCostFn = createTrafficCostFn(
    network,
    trafficConfig,
    bprConfig,
    dayOfWeek,
    incidents,
  );
  const snapshot = evaluateTrafficSnapshot(
    network,
    trafficConfig,
    bprConfig,
    thresholds,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  );

  // Strategy 1: Fastest traffic-aware path via A*
  const fastestRes = runAStar(
    network,
    originId,
    destinationId,
    baseTrafficCostFn,
    departureTimeMinutes,
    straightLineHeuristicMinutes,
  );

  // Strategy 2: Congestion-avoiding path (heavily penalize red/yellow segments)
  const congestionAvoidCostFn: EdgeCostFn = (edge, depTime) => {
    const baseMin = baseTrafficCostFn(edge, depTime);
    if (!Number.isFinite(baseMin)) return Infinity;
    const roadState = snapshot.roads[edge.undirectedIndex];
    if (!roadState) return baseMin;
    if (roadState.effectiveLevel === 'red') return baseMin * 4.0 + 3.0;
    if (roadState.effectiveLevel === 'yellow') return baseMin * 1.8 + 0.5;
    return baseMin;
  };
  const lowCongestionRes = runAStar(
    network,
    originId,
    destinationId,
    congestionAvoidCostFn,
    departureTimeMinutes,
    () => 0,
  );

  const isSameAsCurrent = (path: readonly string[]) =>
    path.length === currentRoute.junctionIds.length &&
    path.every((id, idx) => id === currentRoute.junctionIds[idx]);

  const candidates: { label: string; path: string[] }[] = [];
  if (fastestRes.ok && fastestRes.pathNodeIds.length >= 2 && !isSameAsCurrent(fastestRes.pathNodeIds)) {
    candidates.push({
      label: 'Fastest SIMULATED Traffic Path (A*)',
      path: fastestRes.pathNodeIds,
    });
  }
  if (
    lowCongestionRes.ok &&
    lowCongestionRes.pathNodeIds.length >= 2 &&
    !isSameAsCurrent(lowCongestionRes.pathNodeIds)
  ) {
    candidates.push({
      label: 'Congestion-Avoiding Corridor (A*)',
      path: lowCongestionRes.pathNodeIds,
    });
  }

  // Strategy 3: Edge-avoiding bypass if Strategies 1 & 2 matched current route
  if (candidates.length === 0) {
    const currentEdges = getUndirectedEdgeSetForPath(network, currentRoute.junctionIds);
    const bypassCostFn: EdgeCostFn = (edge, depTime) => {
      const baseMin = baseTrafficCostFn(edge, depTime);
      if (!Number.isFinite(baseMin)) return Infinity;
      return currentEdges.has(edge.undirectedIndex) ? baseMin * 3.0 + 2.0 : baseMin;
    };
    const bypassRes = runAStar(
      network,
      originId,
      destinationId,
      bypassCostFn,
      departureTimeMinutes,
      () => 0,
    );
    if (bypassRes.ok && bypassRes.pathNodeIds.length >= 2 && !isSameAsCurrent(bypassRes.pathNodeIds)) {
      candidates.push({
        label: 'Alternative Detour Corridor (A*)',
        path: bypassRes.pathNodeIds,
      });
    }
  }

  let bestChoice: {
    label: string;
    path: string[];
    stops: BusStop[];
    comparison: TransitProposalComparison;
  } | null = null;

  for (const cand of candidates) {
    const stops = buildNamedStopsForJunctions(network, cand.path, currentRoute.code);
    const comparison = evaluateTransitProposal(
      network,
      currentRoute,
      {
        targetRouteId: currentRoute.id,
        proposedJunctionIds: cand.path,
        proposedStops: stops,
        firstDepartureMin: currentRoute.firstDepartureMin,
        lastDepartureMin: currentRoute.lastDepartureMin,
        headwayMin: currentRoute.headwayMin,
        assignedFleetBuses: currentRoute.assignedFleetBuses,
        operatorNote: `Routing-engine suggestion (${cand.label})`,
      },
      trafficConfig,
      bprConfig,
      thresholds,
      assumptions,
      departureTimeMinutes,
      dayOfWeek,
      incidents,
    );
    if (!comparison.valid || !comparison.after || !comparison.before) continue;

    if (!bestChoice) {
      bestChoice = { label: cand.label, path: cand.path, stops, comparison };
    } else {
      const currTime = comparison.after.expectedTripTimeMin;
      const bestTime = bestChoice.comparison.after!.expectedTripTimeMin;
      const currCong = comparison.after.congestedSegments.length;
      const bestCong = bestChoice.comparison.after!.congestedSegments.length;
      if (currTime < bestTime - 1e-6 || (Math.abs(currTime - bestTime) <= 1e-6 && currCong < bestCong)) {
        bestChoice = { label: cand.label, path: cand.path, stops, comparison };
      }
    }
  }

  if (!bestChoice) {
    return {
      found: false,
      improved: false,
      strategyLabel: 'Current route already optimal',
      summary:
        'No distinct alternative connected corridor was found between these termini under current road closures.',
      suggestedJunctionIds: [],
      suggestedStops: [],
      comparison: null,
    };
  }

  const timeDelta = bestChoice.comparison.tripTimeDeltaMin ?? 0;
  const congDelta = bestChoice.comparison.congestedSegmentsDelta ?? 0;
  const improved = timeDelta < -1e-6 || congDelta < 0;

  const summary = improved
    ? `${bestChoice.label}: changes trip time by ${timeDelta >= 0 ? '+' : ''}${timeDelta.toFixed(2)} min and congested roads by ${congDelta >= 0 ? '+' : ''}${congDelta}.`
    : `${bestChoice.label}: current route is already fastest at this hour (alternative is ${timeDelta >= 0 ? '+' : ''}${timeDelta.toFixed(2)} min, congested roads ${congDelta >= 0 ? '+' : ''}${congDelta}).`;

  return {
    found: true,
    improved,
    strategyLabel: bestChoice.label,
    summary,
    suggestedJunctionIds: bestChoice.path,
    suggestedStops: bestChoice.stops,
    comparison: bestChoice.comparison,
  };
}
