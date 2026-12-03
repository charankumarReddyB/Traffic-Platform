/**
 * Pure TypeScript SIMULATED urban traffic model.
 *
 * Base load per road:
 *   baseLoad = clamp(roadImportance * dailyPattern(time) * weekendFactor + seededNoise, minLoad, maxLoad)
 *
 * - roadImportance: derived from geographic centrality (central roads busier than peripheral roads).
 * - dailyPattern: smooth 24-hour curve with morning and evening rush-hour peaks.
 * - weekendFactor: multiplier applied on Saturday/Sunday (1.0 on weekdays).
 * - seededNoise: deterministic seeded pseudo-random offset so repeated runs match bit-for-bit.
 */

import { bprTravelTimeMinutes, clampLoad, DEFAULT_BPR_COST_CONFIG, MINUTES_PER_DAY } from './cost';
import { haversineKm } from './geo';
import type {
  BprCostConfig,
  CongestionLevel,
  CongestionThresholds,
  DayOfWeek,
  DirectedEdge,
  EdgeCostFn,
  IncidentChangeSummary,
  LevelCounts,
  RoadIncident,
  RoadNetwork,
  RoadTrafficState,
  TrafficModelConfig,
  TrafficSnapshot,
} from './types';

export const DAY_NAMES: readonly string[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export const SHORT_DAY_NAMES: readonly string[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const DEFAULT_CONGESTION_THRESHOLDS: CongestionThresholds = {
  yellowMin: 0.7,
  redMin: 1.2,
};

export const DEFAULT_TRAFFIC_MODEL_CONFIG: TrafficModelConfig = {
  seed: 42,
  centralImportance: 1.35,
  peripheralImportance: 0.65,
  baseDailyFactor: 0.35,
  morningPeakHour: 8.5, // 08:30
  morningPeakHeight: 0.8,
  eveningPeakHour: 17.5, // 17:30
  eveningPeakHeight: 0.85,
  peakSpreadHours: 2.0,
  weekendFactor: 0.75,
  noiseAmplitude: 0.08,
};

export function isWeekendDay(dayOfWeek: DayOfWeek): boolean {
  return dayOfWeek === 5 || dayOfWeek === 6;
}

/**
 * Classifies a SIMULATED load value into green / yellow / red (or closed).
 * Boundaries:
 * - green: load < yellowMin (default < 0.7)
 * - yellow: yellowMin <= load <= redMin (default 0.7 to 1.2)
 * - red: load > redMin (default > 1.2)
 */
export function classifyCongestionLevel(
  load: number,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  closed = false,
): CongestionLevel {
  if (closed) {
    return 'closed';
  }
  if (load < thresholds.yellowMin) {
    return 'green';
  }
  if (load <= thresholds.redMin) {
    return 'yellow';
  }
  return 'red';
}

/**
 * Deterministic hash-based PRNG (Mulberry32 mix) mapping (seed, dayOfWeek, edgeIndex)
 * to a repeatable value in [-noiseAmplitude, +noiseAmplitude].
 */
export function seededRoadNoise(
  seed: number,
  dayOfWeek: DayOfWeek,
  edgeIndex: number,
  noiseAmplitude: number,
): number {
  if (noiseAmplitude <= 0) {
    return 0;
  }
  // Combine integers into a 32-bit state via deterministic mixing
  let h = Math.imul(Math.trunc(seed) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ Math.imul(dayOfWeek + 1, 0xc2b2ae35), 0x27d4eb2d);
  h = Math.imul(h ^ Math.imul(edgeIndex + 1, 0x165667b1), 0x85ebca6b);
  h = (h ^ (h >>> 15)) >>> 0;
  // One Mulberry32 step for clean uniform distribution in [0, 1)
  h = (h + 0x6d2b79f5) >>> 0;
  let t = Math.imul(h ^ (h >>> 15), 1 | h);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return (u * 2 - 1) * noiseAmplitude;
}

function circularMinutesDiff(aMin: number, bMin: number): number {
  const diff = Math.abs(aMin - bMin) % MINUTES_PER_DAY;
  return Math.min(diff, MINUTES_PER_DAY - diff);
}

/**
 * Computes the SIMULATED daily traffic pattern multiplier at a given time of day (in minutes).
 */
export function dailyTrafficPattern(
  timeOfDayMinutes: number,
  config: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
): number {
  const tod = ((timeOfDayMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const spreadMin = Math.max(15, config.peakSpreadHours * 60);
  const morningCenter = config.morningPeakHour * 60;
  const eveningCenter = config.eveningPeakHour * 60;

  const dMorning = circularMinutesDiff(tod, morningCenter);
  const dEvening = circularMinutesDiff(tod, eveningCenter);

  const morningWave = Math.exp(-0.5 * Math.pow(dMorning / spreadMin, 2));
  const eveningWave = Math.exp(-0.5 * Math.pow(dEvening / spreadMin, 2));

  return (
    config.baseDailyFactor +
    config.morningPeakHeight * morningWave +
    config.eveningPeakHeight * eveningWave
  );
}

/**
 * Returns a normalized [0, 1] major-road score from an OSM highway class tag.
 * Returns null if the edge has no highway class tag.
 */
function highwayMajornessScore(highway?: string): number | null {
  if (!highway) {
    return null;
  }
  const h = highway.toLowerCase();
  if (h === 'motorway' || h === 'motorway_link') return 1.0;
  if (h === 'trunk' || h === 'trunk_link') return 0.95;
  if (h === 'primary' || h === 'primary_link') return 0.85;
  if (h === 'secondary' || h === 'secondary_link') return 0.6;
  if (h === 'tertiary' || h === 'tertiary_link') return 0.35;
  return 0.25;
}

/**
 * Computes per-road importance multipliers based on BOTH geographic centrality
 * (central roads busier than peripheral roads) and road class / speed hierarchy
 * (major roads busier than minor roads).
 */
export function computeRoadImportances(
  network: RoadNetwork,
  config: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
): Float64Array {
  const count = network.undirectedEdges.length;
  const result = new Float64Array(count);
  if (count === 0) {
    return result;
  }

  // Compute geographic centroid of all nodes
  let sumLat = 0;
  let sumLon = 0;
  for (const node of network.nodes.values()) {
    sumLat += node.lat;
    sumLon += node.lon;
  }
  const centerLat = sumLat / network.nodes.size;
  const centerLon = sumLon / network.nodes.size;

  // Compute midpoint distance from centroid and speed range for every undirected road
  const edgeDistances = new Float64Array(count);
  let maxDistKm = 0;
  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  let anyHighwayTag = false;

  for (let i = 0; i < count; i++) {
    const edge = network.undirectedEdges[i];
    const nodeA = network.nodes.get(edge.a)!;
    const nodeB = network.nodes.get(edge.b)!;
    const midLat = (nodeA.lat + nodeB.lat) / 2;
    const midLon = (nodeA.lon + nodeB.lon) / 2;
    const dist = haversineKm(midLat, midLon, centerLat, centerLon);
    edgeDistances[i] = dist;
    if (dist > maxDistKm) {
      maxDistKm = dist;
    }
    if (edge.speedKmh < minSpeed) {
      minSpeed = edge.speedKmh;
    }
    if (edge.speedKmh > maxSpeed) {
      maxSpeed = edge.speedKmh;
    }
    if (edge.highway) {
      anyHighwayTag = true;
    }
  }

  const speedSpan = maxSpeed - minSpeed;

  for (let i = 0; i < count; i++) {
    const edge = network.undirectedEdges[i];
    const centrality = maxDistKm > 0 ? 1 - edgeDistances[i] / maxDistKm : 1;

    // Major-road score: prefer OSM highway class when present, otherwise normalized speed
    const tagScore = highwayMajornessScore(edge.highway);
    let majorScore: number;
    if (tagScore !== null) {
      majorScore = tagScore;
    } else if (!anyHighwayTag && speedSpan > 1e-6) {
      majorScore = (edge.speedKmh - minSpeed) / speedSpan;
    } else {
      majorScore = centrality;
    }

    // Blend geographic centrality (72%) + major-road hierarchy (28%)
    const combinedScore = 0.72 * centrality + 0.28 * majorScore;

    result[i] =
      config.peripheralImportance +
      (config.centralImportance - config.peripheralImportance) * combinedScore;
  }

  return result;
}

export interface HourlyPeakEntry {
  hour: number;
  label: string;
  dailyFactor: number;
  meanLoad: number;
  redRoadCount: number;
}

export interface PeakHoursSummary {
  hourlyProfile: HourlyPeakEntry[];
  topPeakHours: HourlyPeakEntry[];
  morningPeak: HourlyPeakEntry;
  eveningPeak: HourlyPeakEntry;
  quietestHour: HourlyPeakEntry;
}

/**
 * Dynamically computes the 24-hour SIMULATED load profile for the loaded network
 * on a given weekday and identifies the busiest peak hours and quietest hour.
 */
export function computePeakHoursSummary(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  dayOfWeek: DayOfWeek = 0,
): PeakHoursSummary {
  const importances = computeRoadImportances(network, trafficConfig);
  const count = network.undirectedEdges.length;
  const weekendMult = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;

  // Precompute deterministic per-edge noise for this weekday
  const noises = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    noises[i] = seededRoadNoise(trafficConfig.seed, dayOfWeek, i, trafficConfig.noiseAmplitude);
  }

  const hourlyProfile: HourlyPeakEntry[] = [];
  for (let h = 0; h < 24; h++) {
    const dailyFactor = dailyTrafficPattern(h * 60, trafficConfig);
    let sumLoad = 0;
    let redCount = 0;
    for (let i = 0; i < count; i++) {
      const load = clampLoad(
        importances[i] * dailyFactor * weekendMult + noises[i],
        bprConfig.minLoad,
        bprConfig.maxLoad,
      );
      sumLoad += load;
      if (load > thresholds.redMin) {
        redCount++;
      }
    }
    hourlyProfile.push({
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      dailyFactor,
      meanLoad: count > 0 ? sumLoad / count : 0,
      redRoadCount: redCount,
    });
  }

  const byLoadDesc = [...hourlyProfile].sort((a, b) => b.meanLoad - a.meanLoad);
  const topPeakHours = byLoadDesc.slice(0, 4);
  const morningWindow = hourlyProfile.slice(5, 13);
  const eveningWindow = hourlyProfile.slice(14, 22);
  const morningPeak = [...morningWindow].sort((a, b) => b.meanLoad - a.meanLoad)[0] ?? hourlyProfile[8];
  const eveningPeak = [...eveningWindow].sort((a, b) => b.meanLoad - a.meanLoad)[0] ?? hourlyProfile[17];
  const quietestHour = byLoadDesc[byLoadDesc.length - 1] ?? hourlyProfile[3];

  return {
    hourlyProfile,
    topPeakHours,
    morningPeak,
    eveningPeak,
    quietestHour,
  };
}

/**
 * Evaluates a complete SIMULATED traffic snapshot for every road in the network at the
 * specified time of day, day of week, and set of road incidents.
 */
export function evaluateTrafficSnapshot(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  thresholds: CongestionThresholds = DEFAULT_CONGESTION_THRESHOLDS,
  timeOfDayMinutes = 510,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): TrafficSnapshot {
  const importances = computeRoadImportances(network, trafficConfig);
  const dailyFactor = dailyTrafficPattern(timeOfDayMinutes, trafficConfig);
  const weekend = isWeekendDay(dayOfWeek);
  const weekendMultiplier = weekend ? trafficConfig.weekendFactor : 1.0;

  const roads: RoadTrafficState[] = [];
  const incidentChanges: IncidentChangeSummary[] = [];

  const baseLevelCounts: LevelCounts = { green: 0, yellow: 0, red: 0, closed: 0 };
  const levelCounts: LevelCounts = { green: 0, yellow: 0, red: 0, closed: 0 };

  let sumBaseLoad = 0;
  let sumEffectiveLoad = 0;
  let openRoadCount = 0;
  let sumBaseTime = 0;
  let sumEffectiveTime = 0;

  for (let i = 0; i < network.undirectedEdges.length; i++) {
    const edge = network.undirectedEdges[i];
    const importance = importances[i];
    const noise = seededRoadNoise(trafficConfig.seed, dayOfWeek, i, trafficConfig.noiseAmplitude);

    const rawBaseLoad = importance * dailyFactor * weekendMultiplier + noise;
    const baseLoad = clampLoad(rawBaseLoad, bprConfig.minLoad, bprConfig.maxLoad);
    const baseLevel = classifyCongestionLevel(baseLoad, thresholds, false) as Exclude<
      CongestionLevel,
      'closed'
    >;
    const baseTravelTimeMin = bprTravelTimeMinutes(
      edge.freeFlowMin,
      baseLoad,
      bprConfig.bprAlpha,
      bprConfig.bprBeta,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );

    baseLevelCounts[baseLevel]++;
    sumBaseLoad += baseLoad;
    sumBaseTime += baseTravelTimeMin;

    const incident = incidents.get(i) ?? null;
    let effectiveLoad: number | null = baseLoad;
    let effectiveLevel: CongestionLevel = baseLevel;
    let effectiveTravelTimeMin = baseTravelTimeMin;

    if (incident) {
      if (incident.mode === 'closed') {
        effectiveLoad = null;
        effectiveLevel = 'closed';
        effectiveTravelTimeMin = Infinity;
      } else {
        effectiveLoad = clampLoad(incident.overrideLoad, bprConfig.minLoad, bprConfig.maxLoad);
        effectiveLevel = classifyCongestionLevel(effectiveLoad, thresholds, false);
        effectiveTravelTimeMin = bprTravelTimeMinutes(
          edge.freeFlowMin,
          effectiveLoad,
          bprConfig.bprAlpha,
          bprConfig.bprBeta,
          bprConfig.minLoad,
          bprConfig.maxLoad,
        );
      }

      incidentChanges.push({
        edgeIndex: i,
        a: edge.a,
        b: edge.b,
        mode: incident.mode,
        note: incident.note,
        baseLoad,
        effectiveLoad,
        loadDelta: effectiveLoad === null ? null : effectiveLoad - baseLoad,
        baseLevel,
        effectiveLevel,
        baseTravelTimeMin,
        effectiveTravelTimeMin,
        travelTimeDeltaMin:
          effectiveTravelTimeMin === Infinity
            ? Infinity
            : effectiveTravelTimeMin - baseTravelTimeMin,
      });
    }

    levelCounts[effectiveLevel]++;
    if (effectiveLoad !== null) {
      sumEffectiveLoad += effectiveLoad;
      sumEffectiveTime += effectiveTravelTimeMin;
      openRoadCount++;
    }

    roads.push({
      edgeIndex: i,
      a: edge.a,
      b: edge.b,
      km: edge.km,
      speedKmh: edge.speedKmh,
      freeFlowMin: edge.freeFlowMin,
      importance,
      baseLoad,
      baseLevel,
      baseTravelTimeMin,
      effectiveLoad,
      effectiveLevel,
      effectiveTravelTimeMin,
      hasIncident: incident !== null,
      incident,
    });
  }

  // Top 5 hotspots: closed roads surface first, then highest effective SIMULATED load
  const hotspots = [...roads]
    .sort((x, y) => {
      const scoreX = x.effectiveLevel === 'closed' ? Number.MAX_SAFE_INTEGER : (x.effectiveLoad ?? 0);
      const scoreY = y.effectiveLevel === 'closed' ? Number.MAX_SAFE_INTEGER : (y.effectiveLoad ?? 0);
      if (scoreY !== scoreX) {
        return scoreY - scoreX;
      }
      return y.baseTravelTimeMin - x.baseTravelTimeMin;
    })
    .slice(0, 5);

  const totalRoads = roads.length;
  const avgBaseLoad = totalRoads > 0 ? sumBaseLoad / totalRoads : 0;
  const avgEffectiveLoad = openRoadCount > 0 ? sumEffectiveLoad / openRoadCount : 0;
  const avgBaseTravelTimeMin = totalRoads > 0 ? sumBaseTime / totalRoads : 0;
  const avgEffectiveTravelTimeMin = openRoadCount > 0 ? sumEffectiveTime / openRoadCount : 0;

  return {
    timeOfDayMinutes,
    dayOfWeek,
    isWeekend: weekend,
    dailyFactor,
    weekendMultiplier,
    roads,
    hotspots,
    levelCounts,
    baseLevelCounts,
    levelCountDeltas: {
      green: levelCounts.green - baseLevelCounts.green,
      yellow: levelCounts.yellow - baseLevelCounts.yellow,
      red: levelCounts.red - baseLevelCounts.red,
      closed: levelCounts.closed - baseLevelCounts.closed,
    },
    avgBaseLoad,
    avgEffectiveLoad,
    avgLoadDelta: avgEffectiveLoad - avgBaseLoad,
    avgBaseTravelTimeMin,
    avgEffectiveTravelTimeMin,
    incidentChanges,
  };
}

/**
 * Builds a time-dependent SIMULATED EdgeCostFn backed by the road importance, daily peaks,
 * weekend factor, seeded noise, and active incidents so Dijkstra and A* can route on it directly.
 */
export function createTrafficCostFn(
  network: RoadNetwork,
  trafficConfig: TrafficModelConfig = DEFAULT_TRAFFIC_MODEL_CONFIG,
  bprConfig: BprCostConfig = DEFAULT_BPR_COST_CONFIG,
  dayOfWeek: DayOfWeek = 0,
  incidents: ReadonlyMap<number, RoadIncident> = new Map(),
): EdgeCostFn {
  const importances = computeRoadImportances(network, trafficConfig);
  const weekendMultiplier = isWeekendDay(dayOfWeek) ? trafficConfig.weekendFactor : 1.0;

  return (edge: DirectedEdge, departureTimeMinutes: number): number => {
    const incident = incidents.get(edge.undirectedIndex);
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

    const importance = importances[edge.undirectedIndex] ?? 1.0;
    const dailyFactor = dailyTrafficPattern(departureTimeMinutes, trafficConfig);
    const noise = seededRoadNoise(
      trafficConfig.seed,
      dayOfWeek,
      edge.undirectedIndex,
      trafficConfig.noiseAmplitude,
    );
    const load = clampLoad(
      importance * dailyFactor * weekendMultiplier + noise,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );
    return bprTravelTimeMinutes(
      edge.freeFlowMin,
      load,
      bprConfig.bprAlpha,
      bprConfig.bprBeta,
      bprConfig.minLoad,
      bprConfig.maxLoad,
    );
  };
}
