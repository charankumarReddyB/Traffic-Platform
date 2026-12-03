/**
 * Pure TypeScript Ambulance Route Recommendation, Queue-Bypass Modeling,
 * GPS Bounding-Box Resolution, Trip Status Machine, and Movement Interpolation.
 *
 * Contains NO UI or framework imports.
 *
 * IMPORTANT RULES:
 * - Recommendation only: no traffic signals or other drivers are controlled.
 * - All traffic loads, ETAs, and movement are SIMULATED.
 * - Severity alters route choice ONLY through editable queue-bypass shares
 *   (labeled "ASSUMPTION, not measured"):
 *     time = freeFlow * (1 + bprAlpha * load^bprBeta * (1 - bypass))
 *   with defaults bprAlpha = 0.15, bprBeta = 4, bypass = { critical: 0.5, urgent: 0.25, routine: 0 }.
 * - Trip status transitions ONLY allow:
 *     Ready -> Active
 *     Active -> Completed
 *     Active -> Cancelled
 */

import { clampLoad, DEFAULT_BPR_COST_CONFIG } from './cost';
import { findNearestNode } from './routeComparison';
import { runAStar, straightLineHeuristicMinutes } from './router';
import {
  classifyCongestionLevel,
  computeRoadImportances,
  dailyTrafficPattern,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  isWeekendDay,
  seededRoadNoise,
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
  RoadNode,
  TrafficModelConfig,
} from './types';

export type AmbulanceSeverity = 'critical' | 'urgent' | 'routine';

export type AmbulanceTripStatus = 'Ready' | 'Active' | 'Completed' | 'Cancelled';

export const AMBULANCE_SEVERITIES: readonly AmbulanceSeverity[] = [
  'critical',
  'urgent',
  'routine',
];

export const AMBULANCE_STATUSES: readonly AmbulanceTripStatus[] = [
  'Ready',
  'Active',
  'Completed',
  'Cancelled',
];

/**
 * Editable queue-bypass share assumptions ("ASSUMPTION, not measured").
 * Defaults: critical = 0.5, urgent = 0.25, routine = 0.
 */
export interface AmbulanceBypassAssumptions {
  critical: number;
  urgent: number;
  routine: number;
}

export const DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS: AmbulanceBypassAssumptions = {
  critical: 0.5,
  urgent: 0.25,
  routine: 0,
};

export type StatusTransitionResult =
  | {
      ok: true;
      from: AmbulanceTripStatus;
      to: AmbulanceTripStatus;
    }
  | {
      ok: false;
      from: AmbulanceTripStatus;
      to: AmbulanceTripStatus;
      error: string;
    };

export interface GpsLocationResolution {
  insideMapArea: boolean;
  gpsLat: number;
  gpsLon: number;
  nearestNode: RoadNode | null;
  distanceToNearestKm: number;
  reason: string;
}

export interface AmbulanceRouteSegment {
  segmentIndex: number;
  edgeIndex: number;
  from: string;
  to: string;
  km: number;
  speedKmh: number;
  freeFlowMin: number;
  load: number;
  level: CongestionLevel;
  effectiveMin: number;
  startElapsedMin: number;
  endElapsedMin: number;
}

export interface AmbulanceAlternativeRoute {
  totalDistanceKm: number;
  etaMinutes: number;
  etaDifferenceVsPrimaryMin: number;
  congestedSegmentCount: number;
  sharedSegmentCount: number;
  pathNodeIds: string[];
  segments: AmbulanceRouteSegment[];
  avoidedAllCongestedSegments: boolean;
  reason: string;
}

export interface AmbulanceRouteRecommendation {
  ok: boolean;
  error?: string;
  severity: AmbulanceSeverity;
  bypassShare: number;
  originId: string;
  hospitalName: string;
  destinationId: string;
  departureTimeMinutes: number;
  dayOfWeek: DayOfWeek;
  totalDistanceKm: number;
  etaMinutes: number;
  routineEtaMinutes: number | null;
  etaSavedVsRoutineMin: number | null;
  estimatedArrivalClockMin: number;
  pathNodeIds: string[];
  segments: AmbulanceRouteSegment[];
  congestedSegmentCount: number;
  visitedNodesAStar: number;
  alternativeRoute: AmbulanceAlternativeRoute | null;
  alternativeUnavailableReason: string | null;
}

export interface SimulatedAmbulancePosition {
  lat: number;
  lon: number;
  progressRatio: number;
  elapsedSimulatedMin: number;
  remainingSimulatedMin: number;
  distanceTraveledKm: number;
  remainingDistanceKm: number;
  currentSegmentIndex: number;
  currentFromNodeId: string;
  currentToNodeId: string;
  arrived: boolean;
}

export type StartLocationSource = 'gps' | 'manual';

export interface AmbulanceTripRecord {
  id: string;
  ambulanceCode?: string;
  operatorUid?: string;
  operatorName?: string;
  severity: AmbulanceSeverity;
  bypassShareUsed: number;
  status: 'Completed' | 'Cancelled';
  originNodeId: string;
  originSource: StartLocationSource;
  hospitalName: string;
  destinationNodeId: string;
  distanceKm: number;
  plannedEtaMinutes: number;
  simulatedElapsedMinutes: number;
  departureClockMinutes: number;
  dayOfWeek: DayOfWeek;
  createdAtIso: string;
  startedAtIso: string;
  endedAtIso: string;
  routeNodeCount: number;
}

/**
 * Clamps a queue-bypass share into [0, 1].
 */
export function clampBypassShare(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export function getBypassShareForSeverity(
  severity: AmbulanceSeverity,
  assumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): number {
  return clampBypassShare(assumptions[severity]);
}

/**
 * Ambulance edge travel time formula under SIMULATED traffic:
 *   time = freeFlow * (1 + bprAlpha * clampedLoad^bprBeta * (1 - bypass))
 * With default BPR alpha = 0.15 and beta = 4:
 *   time = freeFlow * (1 + 0.15 * load^4 * (1 - bypass))
 */
export function ambulanceEdgeTravelTimeMinutes(
  freeFlowMin: number,
  load: number,
  bypassShare: number,
  bprAlpha = DEFAULT_BPR_COST_CONFIG.bprAlpha,
  bprBeta = DEFAULT_BPR_COST_CONFIG.bprBeta,
  minLoad = DEFAULT_BPR_COST_CONFIG.minLoad,
  maxLoad = DEFAULT_BPR_COST_CONFIG.maxLoad,
): number {
  const x = clampLoad(load, minLoad, maxLoad);
  const bypass = clampBypassShare(bypassShare);
  return freeFlowMin * (1 + bprAlpha * Math.pow(x, bprBeta) * (1 - bypass));
}

/**
 * Builds a time-dependent EdgeCostFn for an ambulance of the given severity under
 * the SIMULATED traffic model and active road incidents.
 * Closed incident roads return Infinity (impassable).
 * Severity changes edge costs ONLY through its editable queue-bypass share.
 */
export function createAmbulanceCostFn(
  network: RoadNetwork,
  severity: AmbulanceSeverity,
  bypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): EdgeCostFn {
  const bypassShare = getBypassShareForSeverity(severity, bypassAssumptions);
  const importances = computeRoadImportances(network, trafficConfig);
  const weekendMultiplier = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;

  return (edge: DirectedEdge, departureTimeMinutes: number): number => {
    const incident = incidents.get(edge.undirectedIndex);
    if (incident?.mode === 'closed') {
      return Infinity;
    }

    let load: number;
    if (incident?.mode === 'load') {
      load = clampLoad(incident.overrideLoad, bprConfig.minLoad, bprConfig.maxLoad);
    } else {
      const importance = importances[edge.undirectedIndex] ?? 1;
      const dailyFactor = dailyTrafficPattern(departureTimeMinutes, trafficConfig);
      const noise = seededRoadNoise(
        trafficConfig.seed,
        dayOfWeek,
        edge.undirectedIndex,
        trafficConfig.noiseAmplitude,
      );
      load = clampLoad(
        importance * dailyFactor * weekendMultiplier + noise,
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
    }

    return ambulanceEdgeTravelTimeMinutes(
      edge.freeFlowMin,
      load,
      bypassShare,
      bprConfig.bprAlpha,
      bprConfig.bprBeta,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );
  };
}

/**
 * Helper to compute effective SIMULATED road load for a single edge at a given time.
 */
function computeEffectiveEdgeLoad(
  edgeIndex: number,
  importances: Float64Array,
  departureTimeMinutes: number,
  dayOfWeek: DayOfWeek,
  trafficConfig: TrafficModelConfig,
  bprConfig: BprCostConfig,
  incidents: ReadonlyMap<number, RoadIncident>,
): { closed: boolean; load: number } {
  const incident = incidents.get(edgeIndex);
  if (incident?.mode === 'closed') {
    return { closed: true, load: bprConfig.maxLoad };
  }
  if (incident?.mode === 'load') {
    return {
      closed: false,
      load: clampLoad(incident.overrideLoad, bprConfig.minLoad, bprConfig.maxLoad),
    };
  }
  const importance = importances[edgeIndex] ?? 1;
  const dailyFactor = dailyTrafficPattern(departureTimeMinutes, trafficConfig);
  const weekendMultiplier = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;
  const noise = seededRoadNoise(
    trafficConfig.seed,
    dayOfWeek,
    edgeIndex,
    trafficConfig.noiseAmplitude,
  );
  const load = clampLoad(
    importance * dailyFactor * weekendMultiplier + noise,
    bprConfig.minLoad,
    bprConfig.maxLoad,
  );
  return { closed: false, load };
}

/**
 * Computes the recommended ambulance route using A* (reusing the core routing engine)
 * under SIMULATED traffic with the selected severity's queue-bypass share.
 */
export function planAmbulanceRoute(
  network: RoadNetwork,
  originId: string,
  destinationId: string,
  hospitalName: string,
  severity: AmbulanceSeverity,
  bypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  departureTimeMinutes = 510,
  dayOfWeek: DayOfWeek = 0,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): AmbulanceRouteRecommendation {
  const bypassShare = getBypassShareForSeverity(severity, bypassAssumptions);
  const costFn = createAmbulanceCostFn(
    network,
    severity,
    bypassAssumptions,
    trafficConfig,
    bprConfig,
    dayOfWeek,
    incidents,
  );

  const route = runAStar(
    network,
    originId,
    destinationId,
    costFn,
    departureTimeMinutes,
    straightLineHeuristicMinutes,
  );

  if (!route.ok) {
    return {
      ok: false,
      error: route.error,
      severity,
      bypassShare,
      originId,
      hospitalName,
      destinationId,
      departureTimeMinutes,
      dayOfWeek,
      totalDistanceKm: 0,
      etaMinutes: 0,
      routineEtaMinutes: null,
      etaSavedVsRoutineMin: null,
      estimatedArrivalClockMin: departureTimeMinutes,
      pathNodeIds: [],
      segments: [],
      congestedSegmentCount: 0,
      visitedNodesAStar: 0,
      alternativeRoute: null,
      alternativeUnavailableReason: null,
    };
  }

  // Compute routine baseline under the exact same SIMULATED traffic for comparison
  let routineEtaMinutes: number | null = null;
  if (severity === 'routine') {
    routineEtaMinutes = route.totalCostMinutes;
  } else {
    const routineCostFn = createAmbulanceCostFn(
      network,
      'routine',
      bypassAssumptions,
      trafficConfig,
      bprConfig,
      dayOfWeek,
      incidents,
    );
    const routineRoute = runAStar(
      network,
      originId,
      destinationId,
      routineCostFn,
      departureTimeMinutes,
      straightLineHeuristicMinutes,
    );
    if (routineRoute.ok) {
      routineEtaMinutes = routineRoute.totalCostMinutes;
    }
  }

  const importances = computeRoadImportances(network, trafficConfig);

  function evaluatePathSegments(pathEdges: readonly DirectedEdge[]): {
    segments: AmbulanceRouteSegment[];
    congestedSegmentCount: number;
    totalEffectiveMin: number;
  } {
    const segs: AmbulanceRouteSegment[] = [];
    let elapsed = 0;
    let congestedCount = 0;

    for (let i = 0; i < pathEdges.length; i++) {
      const edge = pathEdges[i];
      const segDepartureMin = departureTimeMinutes + elapsed;
      const { closed, load } = computeEffectiveEdgeLoad(
        edge.undirectedIndex,
        importances,
        segDepartureMin,
        dayOfWeek,
        trafficConfig,
        bprConfig,
        incidents,
      );
      const effectiveMin = closed
        ? Infinity
        : ambulanceEdgeTravelTimeMinutes(
            edge.freeFlowMin,
            load,
            bypassShare,
            bprConfig.bprAlpha,
            bprConfig.bprBeta,
            bprConfig.minLoad,
            bprConfig.maxLoad,
          );
      const level = classifyCongestionLevel(load, thresholds, closed);
      if (level !== 'green') {
        congestedCount++;
      }

      segs.push({
        segmentIndex: i,
        edgeIndex: edge.undirectedIndex,
        from: edge.from,
        to: edge.to,
        km: edge.km,
        speedKmh: edge.speedKmh,
        freeFlowMin: edge.freeFlowMin,
        load,
        level,
        effectiveMin,
        startElapsedMin: elapsed,
        endElapsedMin: elapsed + effectiveMin,
      });

      elapsed += effectiveMin;
    }

    return {
      segments: segs,
      congestedSegmentCount: congestedCount,
      totalEffectiveMin: elapsed,
    };
  }

  const primaryEval = evaluatePathSegments(route.pathEdges);
  const etaMinutes = route.totalCostMinutes;
  const etaSavedVsRoutineMin =
    routineEtaMinutes !== null ? routineEtaMinutes - etaMinutes : null;

  // When congestion (yellow/red) appears on the first route, search for an alternative detour
  let alternativeRoute: AmbulanceAlternativeRoute | null = null;
  let alternativeUnavailableReason: string | null = null;

  if (primaryEval.congestedSegmentCount > 0 && originId !== destinationId) {
    const primaryEdgeSet = new Set(primaryEval.segments.map((s) => s.edgeIndex));
    const congestedEdgeSet = new Set(
      primaryEval.segments.filter((s) => s.level !== 'green').map((s) => s.edgeIndex),
    );

    const samePath = (a: readonly string[], b: readonly string[]) =>
      a.length === b.length && a.every((node, i) => node === b[i]);

    // First try strictly avoiding every congested road from the first route
    const strictBypassCostFn: EdgeCostFn = (edge, depMin) => {
      if (congestedEdgeSet.has(edge.undirectedIndex)) {
        return Infinity;
      }
      return costFn(edge, depMin);
    };

    let altAStar = runAStar(
      network,
      originId,
      destinationId,
      strictBypassCostFn,
      departureTimeMinutes,
      straightLineHeuristicMinutes,
    );
    let avoidedAllCongestedSegments = true;

    // If strict avoidance disconnects origin->hospital, try heavily penalizing congested primary roads
    if (!altAStar.ok || samePath(altAStar.pathNodeIds, route.pathNodeIds)) {
      avoidedAllCongestedSegments = false;
      const penalizedCostFn: EdgeCostFn = (edge, depMin) => {
        const base = costFn(edge, depMin);
        if (!Number.isFinite(base)) {
          return Infinity;
        }
        return congestedEdgeSet.has(edge.undirectedIndex) ? base * 4.0 : base;
      };
      altAStar = runAStar(
        network,
        originId,
        destinationId,
        penalizedCostFn,
        departureTimeMinutes,
        straightLineHeuristicMinutes,
      );
    }

    if (altAStar.ok && !samePath(altAStar.pathNodeIds, route.pathNodeIds)) {
      const altEval = evaluatePathSegments(altAStar.pathEdges);
      const sharedSegmentCount = altEval.segments.filter((s) =>
        primaryEdgeSet.has(s.edgeIndex),
      ).length;
      const etaDiff = altEval.totalEffectiveMin - etaMinutes;
      const diffWord =
        Math.abs(etaDiff) < 0.01
          ? 'same ETA'
          : etaDiff > 0
            ? `+${etaDiff.toFixed(2)} min vs primary`
            : `${etaDiff.toFixed(2)} min vs primary`;

      alternativeRoute = {
        totalDistanceKm: altAStar.totalDistanceKm,
        etaMinutes: altEval.totalEffectiveMin,
        etaDifferenceVsPrimaryMin: etaDiff,
        congestedSegmentCount: altEval.congestedSegmentCount,
        sharedSegmentCount,
        pathNodeIds: altAStar.pathNodeIds,
        segments: altEval.segments,
        avoidedAllCongestedSegments,
        reason: avoidedAllCongestedSegments
          ? `Avoids all ${congestedEdgeSet.size} congested road segment(s) on the first route (${altAStar.totalDistanceKm.toFixed(2)} km, ${altEval.totalEffectiveMin.toFixed(2)} min, ${diffWord}).`
          : `Alternative partial detour avoiding avoidable congested segments (${altAStar.totalDistanceKm.toFixed(2)} km, ${altEval.totalEffectiveMin.toFixed(2)} min, ${diffWord}).`,
      };
    } else {
      alternativeUnavailableReason =
        'No distinct alternative detour exists around the congested road segment(s) on this network.';
    }
  }

  return {
    ok: true,
    severity,
    bypassShare,
    originId,
    hospitalName,
    destinationId,
    departureTimeMinutes,
    dayOfWeek,
    totalDistanceKm: route.totalDistanceKm,
    etaMinutes,
    routineEtaMinutes,
    etaSavedVsRoutineMin,
    estimatedArrivalClockMin: departureTimeMinutes + etaMinutes,
    pathNodeIds: route.pathNodeIds,
    segments: primaryEval.segments,
    congestedSegmentCount: primaryEval.congestedSegmentCount,
    visitedNodesAStar: route.visitedNodes,
    alternativeRoute,
    alternativeUnavailableReason,
  };
}

/**
 * Strictly enforces ambulance trip status transitions.
 * Allowed transitions ONLY:
 *   Ready  -> Active
 *   Active -> Completed
 *   Active -> Cancelled
 */
export function canTransitionTripStatus(
  from: AmbulanceTripStatus,
  to: AmbulanceTripStatus,
): boolean {
  if (from === 'Ready' && to === 'Active') {
    return true;
  }
  if (from === 'Active' && (to === 'Completed' || to === 'Cancelled')) {
    return true;
  }
  return false;
}

export function transitionTripStatus(
  from: AmbulanceTripStatus,
  to: AmbulanceTripStatus,
): StatusTransitionResult {
  if (canTransitionTripStatus(from, to)) {
    return { ok: true, from, to };
  }
  return {
    ok: false,
    from,
    to,
    error: `Invalid ambulance trip status transition: "${from}" → "${to}". Allowed transitions are Ready → Active, Active → Completed, and Active → Cancelled.`,
  };
}

/**
 * Checks whether browser GPS coordinates fall inside the loaded road network's map area
 * (bounding box with a modest 10% / 0.005 deg edge grace margin) and snaps to the
 * nearest road junction.
 */
export function resolveGpsStartLocation(
  network: RoadNetwork,
  gpsLat: number,
  gpsLon: number,
): GpsLocationResolution {
  if (!Number.isFinite(gpsLat) || !Number.isFinite(gpsLon)) {
    return {
      insideMapArea: false,
      gpsLat,
      gpsLon,
      nearestNode: null,
      distanceToNearestKm: Infinity,
      reason: 'GPS returned non-numeric coordinates. Please pick a start junction manually.',
    };
  }

  if (network.nodes.size === 0) {
    return {
      insideMapArea: false,
      gpsLat,
      gpsLon,
      nearestNode: null,
      distanceToNearestKm: Infinity,
      reason: 'Loaded road network contains no junctions.',
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const node of network.nodes.values()) {
    if (node.lat < minLat) minLat = node.lat;
    if (node.lat > maxLat) maxLat = node.lat;
    if (node.lon < minLon) minLon = node.lon;
    if (node.lon > maxLon) maxLon = node.lon;
  }

  const latPad = Math.max((maxLat - minLat) * 0.1, 0.005);
  const lonPad = Math.max((maxLon - minLon) * 0.1, 0.005);

  const insideBounds =
    gpsLat >= minLat - latPad &&
    gpsLat <= maxLat + latPad &&
    gpsLon >= minLon - lonPad &&
    gpsLon <= maxLon + lonPad;

  const nearest = findNearestNode(network, gpsLat, gpsLon);
  if (!nearest) {
    return {
      insideMapArea: false,
      gpsLat,
      gpsLon,
      nearestNode: null,
      distanceToNearestKm: Infinity,
      reason: 'Could not locate a nearest junction in the loaded road network.',
    };
  }

  if (!insideBounds) {
    return {
      insideMapArea: false,
      gpsLat,
      gpsLon,
      nearestNode: nearest.node,
      distanceToNearestKm: nearest.distanceKm,
      reason: `Your browser GPS location (${gpsLat.toFixed(4)}, ${gpsLon.toFixed(4)}) is ${nearest.distanceKm.toFixed(1)} km outside the loaded map area. Please select a start junction on the map or from the list.`,
    };
  }

  return {
    insideMapArea: true,
    gpsLat,
    gpsLon,
    nearestNode: nearest.node,
    distanceToNearestKm: nearest.distanceKm,
    reason: `GPS matched to nearest junction "${nearest.node.id}" (${nearest.distanceKm.toFixed(2)} km away).`,
  };
}

/**
 * Interpolates the SIMULATED moving ambulance position along a recommended route
 * given elapsed simulated minutes since departure.
 */
export function interpolateAmbulancePosition(
  network: RoadNetwork,
  recommendation: AmbulanceRouteRecommendation,
  elapsedSimulatedMin: number,
): SimulatedAmbulancePosition | null {
  if (!recommendation.ok || recommendation.pathNodeIds.length === 0) {
    return null;
  }

  const originNode = network.nodes.get(recommendation.originId);
  const destNode = network.nodes.get(recommendation.destinationId);
  if (!originNode || !destNode) {
    return null;
  }

  const totalEta = recommendation.etaMinutes;
  const totalKm = recommendation.totalDistanceKm;

  // Zero-length route (origin === destination)
  if (recommendation.segments.length === 0 || totalEta <= 0) {
    return {
      lat: destNode.lat,
      lon: destNode.lon,
      progressRatio: 1,
      elapsedSimulatedMin: 0,
      remainingSimulatedMin: 0,
      distanceTraveledKm: totalKm,
      remainingDistanceKm: 0,
      currentSegmentIndex: 0,
      currentFromNodeId: recommendation.originId,
      currentToNodeId: recommendation.destinationId,
      arrived: true,
    };
  }

  const clampedElapsed = Math.max(0, Math.min(elapsedSimulatedMin, totalEta));

  if (clampedElapsed >= totalEta) {
    const lastSeg = recommendation.segments[recommendation.segments.length - 1];
    return {
      lat: destNode.lat,
      lon: destNode.lon,
      progressRatio: 1,
      elapsedSimulatedMin: totalEta,
      remainingSimulatedMin: 0,
      distanceTraveledKm: totalKm,
      remainingDistanceKm: 0,
      currentSegmentIndex: recommendation.segments.length - 1,
      currentFromNodeId: lastSeg.from,
      currentToNodeId: lastSeg.to,
      arrived: true,
    };
  }

  let kmBefore = 0;
  for (let i = 0; i < recommendation.segments.length; i++) {
    const seg = recommendation.segments[i];
    if (clampedElapsed <= seg.endElapsedMin || i === recommendation.segments.length - 1) {
      const segDuration = seg.endElapsedMin - seg.startElapsedMin;
      const frac =
        segDuration > 0
          ? Math.max(0, Math.min(1, (clampedElapsed - seg.startElapsedMin) / segDuration))
          : 1;

      const fromNode = network.nodes.get(seg.from) ?? originNode;
      const toNode = network.nodes.get(seg.to) ?? destNode;
      const lat = fromNode.lat + (toNode.lat - fromNode.lat) * frac;
      const lon = fromNode.lon + (toNode.lon - fromNode.lon) * frac;
      const distanceTraveledKm = kmBefore + seg.km * frac;

      return {
        lat,
        lon,
        progressRatio: totalEta > 0 ? clampedElapsed / totalEta : 1,
        elapsedSimulatedMin: clampedElapsed,
        remainingSimulatedMin: Math.max(0, totalEta - clampedElapsed),
        distanceTraveledKm,
        remainingDistanceKm: Math.max(0, totalKm - distanceTraveledKm),
        currentSegmentIndex: i,
        currentFromNodeId: seg.from,
        currentToNodeId: seg.to,
        arrived: false,
      };
    }
    kmBefore += seg.km;
  }

  return null;
}

/**
 * Safely parses stored ambulance trip history JSON (e.g. from localStorage).
 */
export function parseSavedTripHistory(raw: string | null): AmbulanceTripRecord[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is AmbulanceTripRecord =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        (item.severity === 'critical' || item.severity === 'urgent' || item.severity === 'routine') &&
        (item.status === 'Completed' || item.status === 'Cancelled') &&
        typeof item.originNodeId === 'string' &&
        typeof item.destinationNodeId === 'string' &&
        typeof item.hospitalName === 'string' &&
        typeof item.plannedEtaMinutes === 'number' &&
        typeof item.distanceKm === 'number' &&
        typeof item.createdAtIso === 'string' &&
        typeof item.startedAtIso === 'string' &&
        typeof item.endedAtIso === 'string',
    );
  } catch {
    return [];
  }
}
