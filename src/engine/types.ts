/**
 * Core pure-TypeScript types for the SIMULATED road network and routing engine.
 * Contains no UI or framework imports.
 */

export interface RawNetworkJson {
  nodes: Record<string, [number, number]>;
  edges: [string | number, string | number, number, number][];
  hospitals: [string, string | number][];
}

export interface RoadNode {
  id: string;
  lat: number;
  lon: number;
}

export interface BoundingBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface OsmBuildStats {
  rawWayCount: number;
  rawNodeCount: number;
  totalComponents: number;
  droppedDisconnectedNodes: number;
  droppedDisconnectedEdges: number;
  speedFromTagCount: number;
  speedFromDefaultCount: number;
  rawHospitalCount: number;
}

export interface NetworkSourceInfo {
  kind: 'osm-overpass' | 'sample-city' | 'json-file';
  label: string;
  attribution: string;
  bbox?: BoundingBox;
  bboxKey?: string;
  loadedFromCache?: boolean;
  fetchedAtIso?: string;
  stats?: OsmBuildStats;
}

export interface UndirectedEdge {
  index: number;
  a: string;
  b: string;
  km: number;
  speedKmh: number;
  freeFlowMin: number;
  /** Optional OSM highway class (trunk, primary, secondary, tertiary). */
  highway?: string;
  /** Optional OSM road name. */
  name?: string;
  /** True when speed came from an OSM maxspeed tag; false when class default was used. */
  speedFromTag?: boolean;
  /** Optional intermediate [lat, lon] polyline coordinates from OpenStreetMap geometry. */
  geometry?: [number, number][];
}

export interface DirectedEdge {
  id: string;
  undirectedIndex: number;
  from: string;
  to: string;
  km: number;
  speedKmh: number;
  freeFlowMin: number;
}

export interface Hospital {
  name: string;
  nodeId: string;
}

export interface NetworkCounts {
  nodes: number;
  undirectedEdges: number;
  directedEdges: number;
  hospitals: number;
}

export interface RoadNetwork {
  nodes: Map<string, RoadNode>;
  nodeIds: string[];
  undirectedEdges: UndirectedEdge[];
  directedEdges: DirectedEdge[];
  adjacency: Map<string, DirectedEdge[]>;
  hospitals: Hospital[];
  /** Highest posted edge speed in the loaded network (km/h). */
  maxSpeedKmh: number;
  /**
   * Maximum speed used by the A* straight-line heuristic (km/h).
   * Equals maxSpeedKmh whenever every edge has km >= straight-line distance;
   * otherwise raised to the highest implied straight-line speed so the heuristic
   * never overestimates travel time.
   */
  heuristicMaxSpeedKmh: number;
  /**
   * Scale divisor (>= 1) applied to Haversine distance for distance-minimizing A*
   * so the straight-line heuristic never overestimates edge km if input distances are rounded.
   */
  heuristicDistanceDivisor: number;
  counts: NetworkCounts;
  /** Provenance metadata distinguishing OpenStreetMap Overpass graphs from offline network.json uploads. */
  source?: NetworkSourceInfo;
}

export type NetworkLoadResult =
  | {
      ok: true;
      network: RoadNetwork;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Editable assumptions for the SIMULATED BPR congestion and time-of-day load model.
 */
export interface BprCostConfig {
  /** BPR alpha coefficient (default 0.15). */
  bprAlpha: number;
  /** BPR beta exponent (default 4). */
  bprBeta: number;
  /** Lower clamp for volume/capacity load ratio x (default 0). */
  minLoad: number;
  /** Upper clamp for volume/capacity load ratio x (default 2). */
  maxLoad: number;
  /** Simulated off-peak volume/capacity load ratio. */
  baseLoad: number;
  /** Simulated additional load added at rush-hour peak. */
  peakAddedLoad: number;
  /** Simulated morning peak center in minutes after midnight (e.g., 510 = 08:30). */
  morningPeakMin: number;
  /** Simulated evening peak center in minutes after midnight (e.g., 1050 = 17:30). */
  eveningPeakMin: number;
  /** Gaussian spread (sigma) of each simulated rush-hour peak in minutes. */
  peakSpreadMin: number;
}

/**
 * Time-dependent edge cost function returning simulated travel time in minutes
 * for traversing `edge` when departing at `departureTimeMinutes`.
 */
export type EdgeCostFn = (edge: DirectedEdge, departureTimeMinutes: number) => number;

export type RoutingAlgorithm = 'dijkstra' | 'astar';

export type RouteErrorCode =
  | 'UNKNOWN_ORIGIN'
  | 'UNKNOWN_DESTINATION'
  | 'INVALID_DEPARTURE_TIME'
  | 'INVALID_EDGE_COST'
  | 'UNREACHABLE';

export type RouteResult =
  | {
      ok: true;
      algorithm: RoutingAlgorithm;
      originId: string;
      destinationId: string;
      departureTimeMinutes: number;
      arrivalTimeMinutes: number;
      totalCostMinutes: number;
      totalDistanceKm: number;
      pathNodeIds: string[];
      pathEdges: DirectedEdge[];
      visitedNodes: number;
    }
  | {
      ok: false;
      algorithm: RoutingAlgorithm;
      errorCode: RouteErrorCode;
      error: string;
    };

export interface SelfTestResult {
  id: string;
  name: string;
  passed: boolean;
  summary: string;
  details: string[];
  durationMs: number;
}

export interface SelfTestSuiteResult {
  allPassed: boolean;
  passedCount: number;
  totalCount: number;
  totalDurationMs: number;
  ranAtIso: string;
  results: SelfTestResult[];
}

/** 0 = Monday ... 4 = Friday, 5 = Saturday, 6 = Sunday */
export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type CongestionLevel = 'green' | 'yellow' | 'red' | 'closed';

/**
 * Editable congestion thresholds:
 * - green: load < yellowMin (default < 0.7)
 * - yellow: yellowMin <= load <= redMin (default 0.7 to 1.2)
 * - red: load > redMin (default > 1.2)
 */
export interface CongestionThresholds {
  yellowMin: number;
  redMin: number;
}

/**
 * Editable assumptions for the SIMULATED traffic load model:
 * baseLoad = roadImportance * dailyPattern * weekendFactor + seededNoise
 */
export interface TrafficModelConfig {
  seed: number;
  /** Road importance multiplier at geographic center of the network (busier). */
  centralImportance: number;
  /** Road importance multiplier at the outer periphery of the network. */
  peripheralImportance: number;
  /** Off-peak baseline daily pattern multiplier. */
  baseDailyFactor: number;
  /** Morning peak center hour (0–23.75, e.g., 8.5 = 08:30). */
  morningPeakHour: number;
  /** Additional daily pattern height at morning peak. */
  morningPeakHeight: number;
  /** Evening peak center hour (0–23.75, e.g., 17.5 = 17:30). */
  eveningPeakHour: number;
  /** Additional daily pattern height at evening peak. */
  eveningPeakHeight: number;
  /** Gaussian peak spread (sigma) in hours. */
  peakSpreadHours: number;
  /** Multiplier applied on Saturday and Sunday (weekdays = 1.0). */
  weekendFactor: number;
  /** Max absolute amplitude of seeded deterministic noise (+/- noiseAmplitude). */
  noiseAmplitude: number;
}

export interface RoadIncident {
  edgeIndex: number;
  mode: 'load' | 'closed';
  /** Custom simulated load when mode === 'load' (clamped to BPR load bounds). */
  overrideLoad: number;
  /** Optional plain-text label entered by user (must be escaped when rendered). */
  note: string;
}

export interface RoadTrafficState {
  edgeIndex: number;
  a: string;
  b: string;
  km: number;
  speedKmh: number;
  freeFlowMin: number;
  importance: number;
  baseLoad: number;
  baseLevel: Exclude<CongestionLevel, 'closed'>;
  baseTravelTimeMin: number;
  effectiveLoad: number | null;
  effectiveLevel: CongestionLevel;
  effectiveTravelTimeMin: number;
  hasIncident: boolean;
  incident: RoadIncident | null;
}

export interface IncidentChangeSummary {
  edgeIndex: number;
  a: string;
  b: string;
  mode: 'load' | 'closed';
  note: string;
  baseLoad: number;
  effectiveLoad: number | null;
  loadDelta: number | null;
  baseLevel: Exclude<CongestionLevel, 'closed'>;
  effectiveLevel: CongestionLevel;
  baseTravelTimeMin: number;
  effectiveTravelTimeMin: number;
  travelTimeDeltaMin: number;
}

export interface LevelCounts {
  green: number;
  yellow: number;
  red: number;
  closed: number;
}

export interface TrafficSnapshot {
  timeOfDayMinutes: number;
  dayOfWeek: DayOfWeek;
  isWeekend: boolean;
  dailyFactor: number;
  weekendMultiplier: number;
  roads: RoadTrafficState[];
  hotspots: RoadTrafficState[];
  levelCounts: LevelCounts;
  baseLevelCounts: LevelCounts;
  levelCountDeltas: LevelCounts;
  avgBaseLoad: number;
  avgEffectiveLoad: number;
  avgLoadDelta: number;
  avgBaseTravelTimeMin: number;
  avgEffectiveTravelTimeMin: number;
  incidentChanges: IncidentChangeSummary[];
}

