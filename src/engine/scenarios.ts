/**
 * Pure TypeScript Scenario Engine:
 * Evaluates a user-configured admin congestion scenario across four computed views:
 *   A) Route comparison before vs after admin road congestion
 *   B) Ambulance trip before vs after the change (with editable queue-bypass assumption)
 *   C) Two bus routes compared under the same scenario
 *   D) Unified before-and-after table: baseline vs changed estimated minutes,
 *      delay without rerouting, and minutes recovered by rerouting
 *
 * Also provides safe localStorage serialization/parsing and RFC-4180 CSV export.
 * Contains NO UI or framework imports.
 */

import {
  createAmbulanceCostFn,
  DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  planAmbulanceRoute,
  type AmbulanceBypassAssumptions,
  type AmbulanceRouteRecommendation,
  type AmbulanceSeverity,
} from './ambulance';
import { DEFAULT_BPR_COST_CONFIG } from './cost';
import type { TrainedPredictionModel } from './predict';
import {
  compareRoutes,
  scorePathTravelTimeMinutes,
  type RouteComparisonResult,
} from './routeComparison';
import {
  createTrafficCostFn,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
} from './trafficModel';
import {
  DEFAULT_TRANSIT_ASSUMPTIONS,
  evaluateBusRoute,
  type BusRouteDefinition,
  type BusRouteEvaluation,
  type TransitAssumptions,
} from './transit';
import type {
  BprCostConfig,
  CongestionThresholds,
  DayOfWeek,
  DirectedEdge,
  RoadIncident,
  RoadNetwork,
  TrafficModelConfig,
} from './types';

export interface StableRoadOverride {
  /** Canonical undirected node-pair key: sorted "nodeA::nodeB" so edge indices never drift across OSM loads. */
  stableRoadId: string;
  nodeA: string;
  nodeB: string;
  roadName: string;
  mode: 'load' | 'closed';
  overrideLoad: number;
  note: string;
  /** Optional legacy hint from the original graph (never used blindly on another graph). */
  edgeIndexHint?: number;
}

export interface ScenarioTrafficOverridesSummary {
  summary: string;
  incidentCount: number;
  closedCount: number;
}

export interface ScenarioDefinition {
  id: string;
  name: string;
  description?: string;
  createdAtIso: string;
  networkId?: string;
  networkLabel?: string;
  published?: boolean;
  departureTimeMinutes: number;
  dayOfWeek: DayOfWeek;
  routeOriginId: string;
  routeDestinationId: string;
  ambulanceOriginId: string;
  ambulanceHospitalName: string;
  ambulanceDestinationId: string;
  ambulanceSeverity: AmbulanceSeverity;
  /** Admin-configured congested or closed roads for the "after" condition (resolved for active network). */
  incidents: RoadIncident[];
  /** Graph-stable road incident records keyed by canonical nodeA::nodeB pairs. */
  stableIncidents?: StableRoadOverride[];
  /** List of canonical stable road identifiers ("nodeA::nodeB") affected by this scenario. */
  stableRoadIds?: string[];
  /** Compact metadata summary of traffic overrides stored in Firestore. */
  trafficOverrides?: ScenarioTrafficOverridesSummary;
  createdBy?: string;
  createdByName?: string;
  createdAtMs?: number | null;
  updatedAtMs?: number | null;
  source?: 'firestore' | 'local';
}

export interface ResolvedScenarioIncidents {
  incidents: RoadIncident[];
  matchedCount: number;
  unmatchedRoadIds: string[];
  networkMismatch: boolean;
}

/**
 * Produces a canonical, order-independent undirected road key ("nodeA::nodeB")
 * from two OSM/network junction node IDs.
 */
export function makeStableRoadKey(nodeA: string, nodeB: string): string {
  const a = nodeA.trim();
  const b = nodeB.trim();
  return a <= b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Computes a deterministic identifier for a loaded RoadNetwork so saved bus routes
 * and shared scenarios know which map area / graph they belong to.
 */
export function computeNetworkIdentifier(network: RoadNetwork): string {
  if (network.source?.bboxKey && network.source.bboxKey.trim().length > 0) {
    const cleanBbox = network.source.bboxKey.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return `osm_${cleanBbox}`.slice(0, 128);
  }
  // Deterministic 32-bit FNV-1a hash over sorted node IDs and edge count for offline network.json graphs
  let hash = 0x811c9dc5;
  const sampleIds = network.nodeIds.slice(0, 64);
  const signature = `${network.nodeIds.length}|${network.undirectedEdges.length}|${sampleIds.join(',')}`;
  for (let i = 0; i < signature.length; i++) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `net_${network.nodeIds.length}n_${network.undirectedEdges.length}e_${(hash >>> 0).toString(16)}`;
}

/**
 * Converts active RoadIncident records into graph-stable node-pair overrides so scenarios
 * never depend solely on ephemeral undirected edge indices.
 */
export function buildStableRoadOverrides(
  network: RoadNetwork,
  incidents: readonly RoadIncident[],
): {
  stableIncidents: StableRoadOverride[];
  stableRoadIds: string[];
  trafficOverrides: ScenarioTrafficOverridesSummary;
} {
  const stableIncidents: StableRoadOverride[] = [];
  const seenKeys = new Set<string>();
  let closedCount = 0;

  for (const inc of incidents) {
    const edge = network.undirectedEdges[inc.edgeIndex];
    if (!edge) {
      continue;
    }
    const stableRoadId = makeStableRoadKey(edge.a, edge.b);
    if (seenKeys.has(stableRoadId)) {
      continue;
    }
    seenKeys.add(stableRoadId);
    if (inc.mode === 'closed') {
      closedCount++;
    }
    const roadName = edge.name && edge.name.trim().length > 0 ? edge.name.trim() : `${edge.a} ↔ ${edge.b}`;
    stableIncidents.push({
      stableRoadId,
      nodeA: edge.a,
      nodeB: edge.b,
      roadName,
      mode: inc.mode,
      overrideLoad: inc.overrideLoad,
      note: inc.note,
      edgeIndexHint: inc.edgeIndex,
    });
  }

  const stableRoadIds = stableIncidents.map((item) => item.stableRoadId);
  const congestedCount = stableIncidents.length - closedCount;
  const summary =
    stableIncidents.length === 0
      ? 'No road overrides'
      : `${stableIncidents.length} road override(s): ${closedCount} closed, ${congestedCount} congested`;

  return {
    stableIncidents,
    stableRoadIds,
    trafficOverrides: {
      summary,
      incidentCount: stableIncidents.length,
      closedCount,
    },
  };
}

/**
 * Resolves a saved ScenarioDefinition's incidents onto the currently loaded RoadNetwork
 * strictly via canonical node-pair identifiers ("nodeA::nodeB") whenever stableIncidents
 * are present. Never blindly applies raw edgeIndex integers onto a mismatched OSM graph.
 */
export function resolveScenarioIncidentsForNetwork(
  network: RoadNetwork,
  scenario: ScenarioDefinition,
): ResolvedScenarioIncidents {
  const currentNetworkId = computeNetworkIdentifier(network);
  const networkMismatch = Boolean(scenario.networkId && scenario.networkId !== currentNetworkId);

  const edgeIndexByStableKey = new Map<string, number>();
  for (const edge of network.undirectedEdges) {
    const key = makeStableRoadKey(edge.a, edge.b);
    if (!edgeIndexByStableKey.has(key)) {
      edgeIndexByStableKey.set(key, edge.index);
    }
  }

  if (scenario.stableIncidents && scenario.stableIncidents.length > 0) {
    const resolved: RoadIncident[] = [];
    const unmatchedRoadIds: string[] = [];

    for (const item of scenario.stableIncidents) {
      const key = item.stableRoadId || makeStableRoadKey(item.nodeA, item.nodeB);
      const matchedEdgeIdx = edgeIndexByStableKey.get(key);
      if (matchedEdgeIdx !== undefined) {
        resolved.push({
          edgeIndex: matchedEdgeIdx,
          mode: item.mode,
          overrideLoad: item.overrideLoad,
          note: item.note,
        });
      } else {
        unmatchedRoadIds.push(`${item.roadName || key} (${key})`);
      }
    }

    return {
      incidents: resolved,
      matchedCount: resolved.length,
      unmatchedRoadIds,
      networkMismatch,
    };
  }

  // Legacy local scenarios saved without stableIncidents: only apply raw edge indices when on matching network
  if (networkMismatch) {
    return {
      incidents: [],
      matchedCount: 0,
      unmatchedRoadIds: scenario.incidents.map((inc) => `Legacy edge #${inc.edgeIndex} (different map area)`),
      networkMismatch: true,
    };
  }

  const validLegacy = scenario.incidents.filter(
    (inc) => inc.edgeIndex >= 0 && inc.edgeIndex < network.undirectedEdges.length,
  );
  return {
    incidents: validLegacy,
    matchedCount: validLegacy.length,
    unmatchedRoadIds: [],
    networkMismatch: false,
  };
}

export interface BeforeAfterSummaryRow {
  id: string;
  category: 'Route Comparison' | 'Ambulance' | 'Public Transport';
  label: string;
  baselineMinutes: number | null;
  changedWithoutReroutingMinutes: number | null;
  changedReroutedMinutes: number | null;
  delayWithoutReroutingMinutes: number | null;
  minutesRecoveredByRerouting: number | null;
  rerouteNote: string;
}

export interface BusScenarioPairComparison {
  route: BusRouteDefinition;
  baseline: BusRouteEvaluation;
  changed: BusRouteEvaluation;
  tripTimeDeltaMin: number | null;
  delayDeltaMin: number | null;
  congestedSegmentsDelta: number;
  busesNeededDelta: number | null;
}

export interface ScenarioEvaluationResult {
  scenario: ScenarioDefinition;
  /** Case A: Route comparison under baseline (no scenario incidents) vs changed conditions */
  caseA: {
    baseline: RouteComparisonResult;
    changed: RouteComparisonResult;
    fastestCurrentRouteChanged: boolean;
    fastestCurrentNoRerouteMin: number | null;
    fastestCurrentDelayWithoutRerouteMin: number | null;
    fastestCurrentRecoveredMin: number | null;
  };
  /** Case B: Ambulance trip before vs after the scenario change */
  caseB: {
    baseline: AmbulanceRouteRecommendation;
    changed: AmbulanceRouteRecommendation;
    routeChanged: boolean;
    noRerouteMinutes: number | null;
    delayWithoutReroutingMinutes: number | null;
    minutesRecoveredByRerouting: number | null;
  };
  /** Case C: Two bus routes compared under baseline vs changed scenario */
  caseC: {
    routes: BusScenarioPairComparison[];
  };
  /** Case D: Unified before-and-after impact summary table */
  caseD: BeforeAfterSummaryRow[];
}

function sameNodePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((node, i) => node === b[i]);
}

function buildIncidentMap(incidents: readonly RoadIncident[]): Map<number, RoadIncident> {
  const map = new Map<number, RoadIncident>();
  for (const inc of incidents) {
    map.set(inc.edgeIndex, inc);
  }
  return map;
}

function reconstructEdgesForNodeIds(
  network: RoadNetwork,
  pathNodeIds: readonly string[],
): DirectedEdge[] {
  const edges: DirectedEdge[] = [];
  for (let i = 0; i < pathNodeIds.length - 1; i++) {
    const from = pathNodeIds[i];
    const to = pathNodeIds[i + 1];
    const outgoing = network.adjacency.get(from) ?? [];
    const match = outgoing.find((e) => e.to === to);
    if (!match) {
      return [];
    }
    edges.push(match);
  }
  return edges;
}

/**
 * Evaluates Cases A, B, C, and D for a scenario comparing baseline (no scenario incidents)
 * against the admin-congested/closed scenario roads.
 */
export function evaluateScenario(
  network: RoadNetwork,
  scenario: ScenarioDefinition,
  trainedModel: TrainedPredictionModel,
  busRoutes: readonly BusRouteDefinition[],
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  transitAssumptions: TransitAssumptions = DEFAULT_TRANSIT_ASSUMPTIONS,
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions = DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
): ScenarioEvaluationResult {
  const baselineIncidents = new Map<number, RoadIncident>();
  const changedIncidents = buildIncidentMap(scenario.incidents);

  const depMin = scenario.departureTimeMinutes;
  const day = scenario.dayOfWeek;

  // --- CASE A: Route Comparison before & after ---
  const compBaseline = compareRoutes(
    network,
    scenario.routeOriginId,
    scenario.routeDestinationId,
    depMin,
    day,
    trafficConfig,
    bprConfig,
    trainedModel,
    baselineIncidents,
    'current',
  );
  const compChanged = compareRoutes(
    network,
    scenario.routeOriginId,
    scenario.routeDestinationId,
    depMin,
    day,
    trafficConfig,
    bprConfig,
    trainedModel,
    changedIncidents,
    'current',
  );

  const changedCurrentCostFn = createTrafficCostFn(
    network,
    trafficConfig,
    bprConfig,
    day,
    changedIncidents,
  );

  const baseFastCurr = compBaseline.routes.find((r) => r.id === 'fastest-current')!;
  const chgFastCurr = compChanged.routes.find((r) => r.id === 'fastest-current')!;
  const baseDist = compBaseline.routes.find((r) => r.id === 'shortest-distance')!;
  const chgDist = compChanged.routes.find((r) => r.id === 'shortest-distance')!;

  const fastestCurrentRouteChanged =
    baseFastCurr.ok &&
    chgFastCurr.ok &&
    !sameNodePath(baseFastCurr.pathNodeIds, chgFastCurr.pathNodeIds);

  const fastestCurrentNoRerouteMin = baseFastCurr.ok
    ? scorePathTravelTimeMinutes(baseFastCurr.pathEdges, changedCurrentCostFn, depMin)
    : null;

  const fastestCurrentDelayWithoutRerouteMin =
    baseFastCurr.ok &&
    baseFastCurr.scoredMinutes !== null &&
    fastestCurrentNoRerouteMin !== null &&
    Number.isFinite(fastestCurrentNoRerouteMin)
      ? fastestCurrentNoRerouteMin - baseFastCurr.scoredMinutes
      : null;

  const fastestCurrentRecoveredMin =
    chgFastCurr.ok &&
    chgFastCurr.scoredMinutes !== null &&
    fastestCurrentNoRerouteMin !== null &&
    Number.isFinite(fastestCurrentNoRerouteMin)
      ? Math.max(0, fastestCurrentNoRerouteMin - chgFastCurr.scoredMinutes)
      : null;

  const distNoRerouteMin = baseDist.ok
    ? scorePathTravelTimeMinutes(baseDist.pathEdges, changedCurrentCostFn, depMin)
    : null;
  const distDelayNoRerouteMin =
    baseDist.ok &&
    baseDist.scoredMinutes !== null &&
    distNoRerouteMin !== null &&
    Number.isFinite(distNoRerouteMin)
      ? distNoRerouteMin - baseDist.scoredMinutes
      : null;
  const distRecoveredMin =
    chgDist.ok &&
    chgDist.scoredMinutes !== null &&
    distNoRerouteMin !== null &&
    Number.isFinite(distNoRerouteMin)
      ? Math.max(0, distNoRerouteMin - chgDist.scoredMinutes)
      : null;

  // --- CASE B: Ambulance Trip before & after ---
  const ambBaseline = planAmbulanceRoute(
    network,
    scenario.ambulanceOriginId,
    scenario.ambulanceDestinationId,
    scenario.ambulanceHospitalName,
    scenario.ambulanceSeverity,
    ambulanceBypassAssumptions,
    depMin,
    day,
    trafficConfig,
    bprConfig,
    thresholds,
    baselineIncidents,
  );
  const ambChanged = planAmbulanceRoute(
    network,
    scenario.ambulanceOriginId,
    scenario.ambulanceDestinationId,
    scenario.ambulanceHospitalName,
    scenario.ambulanceSeverity,
    ambulanceBypassAssumptions,
    depMin,
    day,
    trafficConfig,
    bprConfig,
    thresholds,
    changedIncidents,
  );

  const changedAmbCostFn = createAmbulanceCostFn(
    network,
    scenario.ambulanceSeverity,
    ambulanceBypassAssumptions,
    trafficConfig,
    bprConfig,
    day,
    changedIncidents,
  );

  const ambBaselineEdges = ambBaseline.ok
    ? reconstructEdgesForNodeIds(network, ambBaseline.pathNodeIds)
    : [];
  const ambNoRerouteMin =
    ambBaseline.ok && ambBaselineEdges.length === Math.max(0, ambBaseline.pathNodeIds.length - 1)
      ? scorePathTravelTimeMinutes(ambBaselineEdges, changedAmbCostFn, depMin)
      : null;

  const ambDelayWithoutRerouteMin =
    ambBaseline.ok && ambNoRerouteMin !== null && Number.isFinite(ambNoRerouteMin)
      ? ambNoRerouteMin - ambBaseline.etaMinutes
      : null;

  const ambRecoveredMin =
    ambChanged.ok && ambNoRerouteMin !== null && Number.isFinite(ambNoRerouteMin)
      ? Math.max(0, ambNoRerouteMin - ambChanged.etaMinutes)
      : null;

  const ambRouteChanged =
    ambBaseline.ok &&
    ambChanged.ok &&
    !sameNodePath(ambBaseline.pathNodeIds, ambChanged.pathNodeIds);

  // --- CASE C: Two Bus Routes compared under the same scenario ---
  const targetBusRoutes = busRoutes.slice(0, 2);
  const busComparisons: BusScenarioPairComparison[] = targetBusRoutes.map((route) => {
    const baseline = evaluateBusRoute(
      network,
      route,
      trafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      depMin,
      day,
      baselineIncidents,
    );
    const changed = evaluateBusRoute(
      network,
      route,
      trafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      depMin,
      day,
      changedIncidents,
    );

    const tripTimeDeltaMin =
      baseline.valid &&
      changed.valid &&
      Number.isFinite(baseline.expectedTripTimeMin) &&
      Number.isFinite(changed.expectedTripTimeMin)
        ? changed.expectedTripTimeMin - baseline.expectedTripTimeMin
        : null;

    const delayDeltaMin =
      baseline.valid &&
      changed.valid &&
      Number.isFinite(baseline.totalDelayMin) &&
      Number.isFinite(changed.totalDelayMin)
        ? changed.totalDelayMin - baseline.totalDelayMin
        : null;

    const busesNeededDelta =
      baseline.fleetCheck && changed.fleetCheck
        ? changed.fleetCheck.busesNeeded - baseline.fleetCheck.busesNeeded
        : null;

    return {
      route,
      baseline,
      changed,
      tripTimeDeltaMin,
      delayDeltaMin,
      congestedSegmentsDelta: changed.congestedSegments.length - baseline.congestedSegments.length,
      busesNeededDelta,
    };
  });

  // --- CASE D: Unified Before-and-After Table ---
  const caseD: BeforeAfterSummaryRow[] = [
    {
      id: 'fastest-current',
      category: 'Route Comparison',
      label: `Fastest Current Traffic (${scenario.routeOriginId} → ${scenario.routeDestinationId})`,
      baselineMinutes: baseFastCurr.ok ? baseFastCurr.scoredMinutes : null,
      changedWithoutReroutingMinutes: fastestCurrentNoRerouteMin,
      changedReroutedMinutes: chgFastCurr.ok ? chgFastCurr.scoredMinutes : null,
      delayWithoutReroutingMinutes: fastestCurrentDelayWithoutRerouteMin,
      minutesRecoveredByRerouting: fastestCurrentRecoveredMin,
      rerouteNote: !chgFastCurr.ok
        ? 'No reachable detour under changed conditions'
        : fastestCurrentNoRerouteMin === Infinity
          ? 'Baseline path blocked by road closure; rerouted around closure'
          : fastestCurrentRouteChanged
            ? 'Switched to faster alternate corridor'
            : 'Baseline corridor remained fastest',
    },
    {
      id: 'shortest-distance',
      category: 'Route Comparison',
      label: `Shortest by Distance (${scenario.routeOriginId} → ${scenario.routeDestinationId})`,
      baselineMinutes: baseDist.ok ? baseDist.scoredMinutes : null,
      changedWithoutReroutingMinutes: distNoRerouteMin,
      changedReroutedMinutes: chgDist.ok ? chgDist.scoredMinutes : null,
      delayWithoutReroutingMinutes: distDelayNoRerouteMin,
      minutesRecoveredByRerouting: distRecoveredMin,
      rerouteNote: !chgDist.ok
        ? 'No reachable path under changed conditions'
        : distNoRerouteMin === Infinity
          ? 'Distance-shortest path blocked; detoured around closure'
          : 'Distance-only objective ignores non-closure congestion',
    },
    {
      id: 'ambulance-trip',
      category: 'Ambulance',
      label: `Ambulance (${scenario.ambulanceSeverity}, ${scenario.ambulanceOriginId} → ${scenario.ambulanceHospitalName})`,
      baselineMinutes: ambBaseline.ok ? ambBaseline.etaMinutes : null,
      changedWithoutReroutingMinutes: ambNoRerouteMin,
      changedReroutedMinutes: ambChanged.ok ? ambChanged.etaMinutes : null,
      delayWithoutReroutingMinutes: ambDelayWithoutRerouteMin,
      minutesRecoveredByRerouting: ambRecoveredMin,
      rerouteNote: !ambChanged.ok
        ? 'Hospital unreachable under changed closures'
        : ambNoRerouteMin === Infinity
          ? 'Baseline ambulance path blocked; recommended detour around closure'
          : ambRouteChanged
            ? 'Recommended alternate corridor under queue-bypass assumption'
            : 'Baseline corridor remained lowest SIMULATED ETA',
    },
  ];

  for (const bus of busComparisons) {
    const baseMin =
      bus.baseline.valid && Number.isFinite(bus.baseline.expectedTripTimeMin)
        ? bus.baseline.expectedTripTimeMin
        : null;
    const chgMin =
      bus.changed.valid && Number.isFinite(bus.changed.expectedTripTimeMin)
        ? bus.changed.expectedTripTimeMin
        : bus.changed.blockedByClosure
          ? Infinity
          : null;
    caseD.push({
      id: `bus-${bus.route.id}`,
      category: 'Public Transport',
      label: `Bus ${bus.route.code} — ${bus.route.name}`,
      baselineMinutes: baseMin,
      changedWithoutReroutingMinutes: chgMin,
      changedReroutedMinutes: chgMin,
      delayWithoutReroutingMinutes: bus.tripTimeDeltaMin,
      minutesRecoveredByRerouting: bus.changed.blockedByClosure ? null : 0,
      rerouteNote: bus.changed.blockedByClosure
        ? 'Fixed bus corridor blocked by road closure (operator proposal required)'
        : 'Fixed bus stops (no automatic rerouting)',
    });
  }

  return {
    scenario,
    caseA: {
      baseline: compBaseline,
      changed: compChanged,
      fastestCurrentRouteChanged,
      fastestCurrentNoRerouteMin,
      fastestCurrentDelayWithoutRerouteMin,
      fastestCurrentRecoveredMin,
    },
    caseB: {
      baseline: ambBaseline,
      changed: ambChanged,
      routeChanged: ambRouteChanged,
      noRerouteMinutes: ambNoRerouteMin,
      delayWithoutReroutingMinutes: ambDelayWithoutRerouteMin,
      minutesRecoveredByRerouting: ambRecoveredMin,
    },
    caseC: {
      routes: busComparisons,
    },
    caseD,
  };
}

/**
 * Escapes a single CSV field according to RFC-4180 and neutralizes leading formula characters.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && typeof value === 'string') {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function fmtNum(v: number | null): string {
  if (v === null) return 'N/A';
  if (!Number.isFinite(v)) return 'Blocked';
  return v.toFixed(3);
}

/**
 * Exports a scenario's before-and-after results (Cases A, B, C, D) to a SIMULATED CSV string.
 */
export function exportScenarioResultsToCsv(result: ScenarioEvaluationResult): string {
  const lines: string[] = [];

  lines.push(
    [
      'Data Label',
      'Scenario Name',
      'Category',
      'Case Item',
      'Baseline Est. Minutes',
      'Changed Without Rerouting Minutes',
      'Changed Rerouted Minutes',
      'Delay Without Rerouting Minutes',
      'Minutes Recovered By Rerouting',
      'Notes',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  for (const row of result.caseD) {
    lines.push(
      [
        'SIMULATED',
        result.scenario.name,
        row.category,
        row.label,
        fmtNum(row.baselineMinutes),
        fmtNum(row.changedWithoutReroutingMinutes),
        fmtNum(row.changedReroutedMinutes),
        fmtNum(row.delayWithoutReroutingMinutes),
        fmtNum(row.minutesRecoveredByRerouting),
        row.rerouteNote,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  // Append Case A (Route Comparison before vs after) breakdown
  lines.push('');
  lines.push(
    [
      'Case A Route Strategy',
      'Data Label',
      'Baseline Est. Minutes',
      'Changed Est. Minutes',
      'Baseline Distance (km)',
      'Changed Distance (km)',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  for (let i = 0; i < result.caseA.baseline.routes.length; i++) {
    const baseR = result.caseA.baseline.routes[i];
    const chgR = result.caseA.changed.routes[i];
    lines.push(
      [
        baseR.label,
        'SIMULATED',
        fmtNum(baseR.scoredMinutes),
        fmtNum(chgR?.scoredMinutes ?? null),
        fmtNum(baseR.distanceKm),
        fmtNum(chgR?.distanceKm ?? null),
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  // Append Case C (Two Bus Routes compared under scenario) breakdown
  if (result.caseC.routes.length > 0) {
    lines.push('');
    lines.push(
      [
        'Case C Bus Route',
        'Data Label',
        'Baseline Trip (min)',
        'Changed Trip (min)',
        'Baseline Congested Segs',
        'Changed Congested Segs',
        'Baseline Buses Needed',
        'Changed Buses Needed',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    for (const item of result.caseC.routes) {
      lines.push(
        [
          `${item.route.code} - ${item.route.name}`,
          'SIMULATED / SAMPLE',
          fmtNum(item.baseline.valid ? item.baseline.expectedTripTimeMin : null),
          item.changed.blockedByClosure
            ? 'Blocked'
            : fmtNum(item.changed.valid ? item.changed.expectedTripTimeMin : null),
          item.baseline.congestedSegments.length,
          item.changed.congestedSegments.length,
          item.baseline.fleetCheck?.busesNeeded ?? 'N/A',
          item.changed.fleetCheck?.busesNeeded ?? 'N/A',
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
  }

  // Append incident metadata rows at the bottom for full reproducibility
  lines.push('');
  lines.push(
    ['SIMULATED Scenario Incidents', 'Road Edge Index', 'Mode', 'Override Load', 'Note']
      .map(escapeCsvCell)
      .join(','),
  );
  for (const inc of result.scenario.incidents) {
    lines.push(
      [
        result.scenario.name,
        inc.edgeIndex,
        inc.mode,
        inc.mode === 'closed' ? 'CLOSED' : inc.overrideLoad.toFixed(2),
        inc.note,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\r\n');
}

/**
 * Safely parses saved ScenarioDefinition records from localStorage JSON.
 */
export function parseSavedScenarios(raw: string | null): ScenarioDefinition[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is ScenarioDefinition =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.departureTimeMinutes === 'number' &&
        typeof item.dayOfWeek === 'number' &&
        typeof item.routeOriginId === 'string' &&
        typeof item.routeDestinationId === 'string' &&
        typeof item.ambulanceOriginId === 'string' &&
        typeof item.ambulanceDestinationId === 'string' &&
        (item.ambulanceSeverity === 'critical' ||
          item.ambulanceSeverity === 'urgent' ||
          item.ambulanceSeverity === 'routine') &&
        Array.isArray(item.incidents),
    );
  } catch {
    return [];
  }
}
