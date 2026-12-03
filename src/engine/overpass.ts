/**
 * OpenStreetMap Overpass API road-network fetcher and graph builder.
 *
 * - Validates viewport bounding box (rejects areas larger than ~4 km x 4 km).
 * - Queries major roads (highway = trunk, primary, secondary, tertiary) and
 *   hospitals (amenity = hospital) from OpenStreetMap Overpass API.
 * - Builds nodes and undirected edges with lengths computed from Haversine distance
 *   and speeds parsed from OSM maxspeed tags or road-class defaults.
 * - Keeps strictly the largest connected component and snaps hospitals to it.
 * - Caches constructed OSM graphs in IndexedDB keyed by normalized bounding box.
 * - Polite Overpass usage: one request at a time, timeout, one delayed retry,
 *   progress updates, and clear error messages.
 * - NEVER ingests or caches any Google Maps data.
 */

import { haversineKm } from './geo';
import { buildRoadNetwork } from './networkLoader';
import {
  getCachedOsmNetwork,
  putCachedOsmNetwork,
  type CachedEdgeMeta,
  type CachedOsmNetworkEntry,
} from './osmCache';
import type {
  BoundingBox,
  OsmBuildStats,
  RawNetworkJson,
  RoadNetwork,
} from './types';

export const OSM_NETWORK_LABEL = 'OpenStreetMap roads, SIMULATED traffic';
export const OSM_ATTRIBUTION_TEXT = 'Road network © OpenStreetMap contributors (Overpass API)';

/** Maximum allowed viewport side length in km (~4 km x 4 km). */
export const MAX_VIEWPORT_SIDE_KM = 4.0;
const VIEWPORT_TOLERANCE_KM = 0.08;
const MIN_VIEWPORT_SIDE_KM = 0.05;

export interface OsmClassSpeedDefaults {
  trunk: number;
  primary: number;
  secondary: number;
  tertiary: number;
}

/** Default speed assumptions (km/h) per OSM road class when maxspeed tag is absent/unparseable. */
export const OSM_DEFAULT_SPEED_KMH: OsmClassSpeedDefaults = {
  trunk: 60,
  primary: 50,
  secondary: 40,
  tertiary: 30,
};

const ALLOWED_HIGHWAY_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);

const OVERPASS_PRIMARY_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const OVERPASS_MIRROR_ENDPOINT = 'https://overpass.kumi.systems/api/interpreter';
const OVERPASS_TIMEOUT_MS = 25_000;
const OVERPASS_RETRY_DELAY_MS = 3_500;

export interface ViewportCheckResult {
  valid: boolean;
  widthKm: number;
  heightKm: number;
  areaKm2: number;
  error?: string;
}

export type OverpassProgressStage =
  | 'validating'
  | 'checking-cache'
  | 'requesting'
  | 'waiting-retry'
  | 'retrying'
  | 'building'
  | 'caching';

export interface OverpassProgressUpdate {
  stage: OverpassProgressStage;
  message: string;
}

export type OsmLoadErrorCode =
  | 'VIEWPORT_TOO_LARGE'
  | 'VIEWPORT_INVALID'
  | 'REQUEST_IN_FLIGHT'
  | 'OVERPASS_TIMEOUT'
  | 'OVERPASS_RATE_LIMITED'
  | 'OVERPASS_HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'EMPTY_GRAPH'
  | 'BUILD_ERROR';

export type OsmLoadResult =
  | {
      ok: true;
      network: RoadNetwork;
      warnings: string[];
      fromCache: boolean;
      bboxKey: string;
      fetchedAtIso: string;
    }
  | {
      ok: false;
      error: string;
      code: OsmLoadErrorCode;
    };

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  nodes?: number[];
  tags?: Record<string, string>;
}

interface OverpassResponse {
  elements?: OverpassElement[];
  remark?: string;
}

// Strict single-request-at-a-time lock for Overpass API politeness
let overpassRequestInFlight = false;

export function isOverpassRequestInFlight(): boolean {
  return overpassRequestInFlight;
}

/**
 * Normalizes a bounding box into a deterministic IndexedDB cache key (4 decimals ≈ 11 m).
 */
export function formatBboxCacheKey(bbox: BoundingBox): string {
  return [
    bbox.south.toFixed(4),
    bbox.west.toFixed(4),
    bbox.north.toFixed(4),
    bbox.east.toFixed(4),
  ].join(',');
}

/**
 * Measures the geographic width & height of the viewport and rejects boxes larger than ~4 km x 4 km.
 */
export function validateViewportBounds(bbox: BoundingBox): ViewportCheckResult {
  const { south, west, north, east } = bbox;
  if (
    !Number.isFinite(south) ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east)
  ) {
    return {
      valid: false,
      widthKm: 0,
      heightKm: 0,
      areaKm2: 0,
      error: 'Map viewport bounds are not available yet. Pan or zoom the map and try again.',
    };
  }

  if (north <= south || east <= west || south < -85 || north > 85 || west < -180 || east > 180) {
    return {
      valid: false,
      widthKm: 0,
      heightKm: 0,
      areaKm2: 0,
      error:
        'Map viewport bounds are invalid or cross the antimeridian. Zoom into a local city area and try again.',
    };
  }

  const midLat = (south + north) / 2;
  const midLon = (west + east) / 2;
  const heightKm = haversineKm(south, midLon, north, midLon);
  const widthKm = haversineKm(midLat, west, midLat, east);
  const areaKm2 = widthKm * heightKm;

  if (widthKm < MIN_VIEWPORT_SIDE_KM || heightKm < MIN_VIEWPORT_SIDE_KM) {
    return {
      valid: false,
      widthKm,
      heightKm,
      areaKm2,
      error: `Map viewport (${widthKm.toFixed(2)} km × ${heightKm.toFixed(2)} km) is too small to contain a road network. Zoom out slightly and try again.`,
    };
  }

  const limit = MAX_VIEWPORT_SIDE_KM + VIEWPORT_TOLERANCE_KM;
  if (widthKm > limit || heightKm > limit) {
    return {
      valid: false,
      widthKm,
      heightKm,
      areaKm2,
      error: `Current map area is ${widthKm.toFixed(2)} km × ${heightKm.toFixed(2)} km, which exceeds the ${MAX_VIEWPORT_SIDE_KM.toFixed(0)} km × ${MAX_VIEWPORT_SIDE_KM.toFixed(0)} km limit. Zoom in closer (around zoom 15+) and try again.`,
    };
  }

  return {
    valid: true,
    widthKm,
    heightKm,
    areaKm2,
  };
}

/**
 * Parses OSM maxspeed tag into km/h. Returns null if missing or unparseable.
 */
export function parseMaxSpeedKmh(rawTag: string | undefined): number | null {
  if (!rawTag) {
    return null;
  }
  const normalized = rawTag.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  // Handle semicolon-separated directional limits by inspecting each token
  const parts = normalized.split(/[;,|]/).map((p) => p.trim());
  for (const part of parts) {
    const match = part.match(/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph|kmh)?$/i);
    if (!match) {
      continue;
    }
    const rawNum = Number(match[1]);
    if (!Number.isFinite(rawNum) || rawNum <= 0) {
      continue;
    }
    const unit = (match[2] ?? 'km/h').toLowerCase();
    const kmh = unit === 'mph' ? rawNum * 1.60934 : rawNum;
    const clamped = Math.min(130, Math.max(10, Math.round(kmh)));
    return clamped;
  }

  return null;
}

/**
 * Builds the Overpass QL query for major roads (trunk, primary, secondary, tertiary)
 * and hospitals (amenity = hospital) within the given bounding box.
 */
export function buildOverpassQuery(bbox: BoundingBox): string {
  const s = bbox.south.toFixed(6);
  const w = bbox.west.toFixed(6);
  const n = bbox.north.toFixed(6);
  const e = bbox.east.toFixed(6);
  const box = `${s},${w},${n},${e}`;

  return [
    '[out:json][timeout:25];',
    '(',
    `  way["highway"~"^(trunk|primary|secondary|tertiary)$"](${box});`,
    ')->.roads;',
    '(',
    `  node["amenity"="hospital"](${box});`,
    `  way["amenity"="hospital"](${box});`,
    `  relation["amenity"="hospital"](${box});`,
    ')->.hospitals;',
    '.roads out body;',
    '.roads >;',
    'out skel qt;',
    '.hospitals out center tags;',
  ].join('\n');
}

interface SegmentCandidate {
  a: string;
  b: string;
  km: number;
  speedKmh: number;
  highway: string;
  name?: string;
  speedFromTag: boolean;
  geometry: [number, number][];
}

/**
 * Pure graph builder transforming an Overpass JSON payload into a RawNetworkJson + edge metadata
 * restricted to the largest connected component.
 */
export function extractGraphFromOverpassPayload(
  payload: OverpassResponse,
  classSpeedDefaults: OsmClassSpeedDefaults = OSM_DEFAULT_SPEED_KMH,
):
  | {
      ok: true;
      rawNetwork: RawNetworkJson;
      edgeMeta: CachedEdgeMeta[];
      stats: OsmBuildStats;
      warnings: string[];
    }
  | { ok: false; error: string } {
  const elements = Array.isArray(payload.elements) ? payload.elements : [];

  const osmNodes = new Map<number, { lat: number; lon: number }>();
  const roadWays: OverpassElement[] = [];
  const rawHospitals: Array<{ name: string; lat: number; lon: number }> = [];

  for (const el of elements) {
    if (el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      osmNodes.set(el.id, { lat: el.lat, lon: el.lon });
    }

    const tags = el.tags;
    if (
      el.type === 'way' &&
      tags?.highway &&
      ALLOWED_HIGHWAY_CLASSES.has(tags.highway) &&
      Array.isArray(el.nodes) &&
      el.nodes.length >= 2
    ) {
      roadWays.push(el);
    }

    if (tags?.amenity === 'hospital') {
      const lat = el.type === 'node' ? el.lat : el.center?.lat;
      const lon = el.type === 'node' ? el.lon : el.center?.lon;
      if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
        const name = (
          tags.name ||
          tags['name:en'] ||
          tags.official_name ||
          tags.operator ||
          `Hospital (OSM #${el.id})`
        ).trim();
        rawHospitals.push({ name, lat, lon });
      }
    }
  }

  if (roadWays.length === 0) {
    return {
      ok: false,
      error:
        'No major roads (trunk, primary, secondary, or tertiary) were found in this map area. Pan to an urban area or zoom out slightly (within 4 km × 4 km) and try again.',
    };
  }

  // Count how many times each OSM node appears across all road ways to identify true junctions
  const nodeUsageCount = new Map<number, number>();
  for (const way of roadWays) {
    const wayNodes = way.nodes ?? [];
    for (let i = 0; i < wayNodes.length; i++) {
      const nid = wayNodes[i];
      if (!osmNodes.has(nid)) continue;
      nodeUsageCount.set(nid, (nodeUsageCount.get(nid) ?? 0) + 1);
    }
  }

  // Contract pure degree-2 intermediate shape nodes within each way while summing exact Haversine lengths
  const rawSegments: SegmentCandidate[] = [];
  const usedEdgeKeys = new Set<string>();
  let speedFromTagCount = 0;
  let speedFromDefaultCount = 0;

  function pushSegment(
    segNodeIds: number[],
    highway: string,
    speedKmh: number,
    speedFromTag: boolean,
    roadName: string | undefined,
  ): void {
    if (segNodeIds.length < 2) return;
    const firstId = segNodeIds[0];
    const lastId = segNodeIds[segNodeIds.length - 1];

    // Prevent self-loops (e.g., closed roundabouts with no intermediate junction) by splitting at midpoint
    if (firstId === lastId) {
      if (segNodeIds.length >= 3) {
        const mid = Math.floor(segNodeIds.length / 2);
        pushSegment(segNodeIds.slice(0, mid + 1), highway, speedKmh, speedFromTag, roadName);
        pushSegment(segNodeIds.slice(mid), highway, speedKmh, speedFromTag, roadName);
      }
      return;
    }

    const a = String(firstId);
    const b = String(lastId);
    const pairKey = a < b ? `${a}|${b}` : `${b}|${a}`;

    // If a parallel corridor shares the same endpoints and has an intermediate node, split once to keep both corridors
    if (usedEdgeKeys.has(pairKey)) {
      if (segNodeIds.length >= 3) {
        const mid = Math.floor(segNodeIds.length / 2);
        const midId = String(segNodeIds[mid]);
        const leftKey = a < midId ? `${a}|${midId}` : `${midId}|${a}`;
        const rightKey = midId < b ? `${midId}|${b}` : `${b}|${midId}`;
        if (!usedEdgeKeys.has(leftKey) && !usedEdgeKeys.has(rightKey)) {
          pushSegment(segNodeIds.slice(0, mid + 1), highway, speedKmh, speedFromTag, roadName);
          pushSegment(segNodeIds.slice(mid), highway, speedKmh, speedFromTag, roadName);
        }
      }
      return;
    }

    let totalKm = 0;
    const geometry: [number, number][] = [];
    let prev: { lat: number; lon: number } | null = null;
    for (const nid of segNodeIds) {
      const pt = osmNodes.get(nid);
      if (!pt) continue;
      geometry.push([pt.lat, pt.lon]);
      if (prev) {
        totalKm += haversineKm(prev.lat, prev.lon, pt.lat, pt.lon);
      }
      prev = pt;
    }

    if (geometry.length < 2 || !Number.isFinite(totalKm)) {
      return;
    }

    // Guard against degenerate zero-length duplicate nodes
    const startPt = osmNodes.get(firstId)!;
    const endPt = osmNodes.get(lastId)!;
    const straightKm = haversineKm(startPt.lat, startPt.lon, endPt.lat, endPt.lon);
    const safeKm = Math.max(totalKm, straightKm, 0.001);

    usedEdgeKeys.add(pairKey);
    if (speedFromTag) {
      speedFromTagCount++;
    } else {
      speedFromDefaultCount++;
    }

    rawSegments.push({
      a,
      b,
      km: Number(safeKm.toFixed(5)),
      speedKmh,
      highway,
      name: roadName,
      speedFromTag,
      geometry,
    });
  }

  for (const way of roadWays) {
    const highway = way.tags?.highway ?? 'tertiary';
    const parsedMaxSpeed = parseMaxSpeedKmh(way.tags?.maxspeed);
    const speedFromTag = parsedMaxSpeed !== null;
    const defaultByClass =
      highway === 'trunk'
        ? classSpeedDefaults.trunk
        : highway === 'primary'
          ? classSpeedDefaults.primary
          : highway === 'secondary'
            ? classSpeedDefaults.secondary
            : classSpeedDefaults.tertiary;
    const speedKmh = parsedMaxSpeed ?? defaultByClass ?? 35;
    const roadName = way.tags?.name?.trim() || way.tags?.ref?.trim() || undefined;

    const validNodeIds = (way.nodes ?? []).filter((nid) => osmNodes.has(nid));
    if (validNodeIds.length < 2) continue;

    let segStart = 0;
    for (let i = 1; i < validNodeIds.length; i++) {
      const nid = validNodeIds[i];
      const isEndpoint = i === validNodeIds.length - 1;
      const isJunction = (nodeUsageCount.get(nid) ?? 0) > 1;
      if (isEndpoint || isJunction) {
        pushSegment(validNodeIds.slice(segStart, i + 1), highway, speedKmh, speedFromTag, roadName);
        segStart = i;
      }
    }
  }

  if (rawSegments.length === 0) {
    return {
      ok: false,
      error: 'Unable to construct connected road segments from the OpenStreetMap response.',
    };
  }

  // Build adjacency for connected component analysis
  const adj = new Map<string, string[]>();
  for (const seg of rawSegments) {
    if (!adj.has(seg.a)) adj.set(seg.a, []);
    if (!adj.has(seg.b)) adj.set(seg.b, []);
    adj.get(seg.a)!.push(seg.b);
    adj.get(seg.b)!.push(seg.a);
  }

  // Find the largest connected component via BFS
  const visited = new Set<string>();
  let largestComponent = new Set<string>();
  let totalComponents = 0;

  for (const nodeId of adj.keys()) {
    if (visited.has(nodeId)) continue;
    totalComponents++;
    const comp = new Set<string>();
    const queue: string[] = [nodeId];
    visited.add(nodeId);
    comp.add(nodeId);

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const neighbors = adj.get(curr) ?? [];
      for (const nxt of neighbors) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          comp.add(nxt);
          queue.push(nxt);
        }
      }
    }

    if (comp.size > largestComponent.size) {
      largestComponent = comp;
    }
  }

  if (largestComponent.size < 2) {
    return {
      ok: false,
      error:
        'The largest connected road component in this area has fewer than 2 junctions. Pan or zoom slightly to include more major roads.',
    };
  }

  // Filter nodes and edges strictly to the largest connected component
  const nodesObj: Record<string, [number, number]> = {};
  const componentNodeList: Array<{ id: string; lat: number; lon: number }> = [];

  for (const nodeId of largestComponent) {
    const pt = osmNodes.get(Number(nodeId));
    if (!pt) continue;
    nodesObj[nodeId] = [pt.lat, pt.lon];
    componentNodeList.push({ id: nodeId, lat: pt.lat, lon: pt.lon });
  }

  const keptSegments = rawSegments.filter(
    (seg) => largestComponent.has(seg.a) && largestComponent.has(seg.b),
  );

  const edgesArr: RawNetworkJson['edges'] = [];
  const edgeMeta: CachedEdgeMeta[] = [];
  let keptTagSpeedCount = 0;
  let keptDefaultSpeedCount = 0;

  for (const seg of keptSegments) {
    edgesArr.push([seg.a, seg.b, seg.km, seg.speedKmh]);
    edgeMeta.push({
      highway: seg.highway,
      name: seg.name,
      speedFromTag: seg.speedFromTag,
      geometry: seg.geometry,
    });
    if (seg.speedFromTag) keptTagSpeedCount++;
    else keptDefaultSpeedCount++;
  }

  // Deduplicate nearby hospitals with identical normalized name (OSM often tags both building & node)
  const dedupedHospitals: Array<{ name: string; lat: number; lon: number }> = [];
  for (const hosp of rawHospitals) {
    const norm = hosp.name.toLowerCase().replace(/\s+/g, ' ').trim();
    const isDup = dedupedHospitals.some(
      (existing) =>
        existing.name.toLowerCase().replace(/\s+/g, ' ').trim() === norm &&
        haversineKm(existing.lat, existing.lon, hosp.lat, hosp.lon) < 0.15,
    );
    if (!isDup) {
      dedupedHospitals.push(hosp);
    }
  }

  // Snap each hospital to the nearest junction in the largest connected component
  const hospitalsArr: RawNetworkJson['hospitals'] = [];
  const seenHospitalPairs = new Set<string>();
  for (const hosp of dedupedHospitals) {
    let bestId = componentNodeList[0].id;
    let bestDist = Infinity;
    for (const n of componentNodeList) {
      const d = haversineKm(hosp.lat, hosp.lon, n.lat, n.lon);
      if (d < bestDist) {
        bestDist = d;
        bestId = n.id;
      }
    }
    const pairKey = `${hosp.name.toLowerCase()}|${bestId}`;
    if (!seenHospitalPairs.has(pairKey)) {
      seenHospitalPairs.add(pairKey);
      hospitalsArr.push([hosp.name, bestId]);
    }
  }

  const droppedDisconnectedNodes = adj.size - largestComponent.size;
  const droppedDisconnectedEdges = rawSegments.length - keptSegments.length;

  const warnings: string[] = [];
  if (totalComponents > 1 && droppedDisconnectedNodes > 0) {
    warnings.push(
      `Kept the largest connected component (${largestComponent.size} junctions, ${keptSegments.length} roads) and trimmed ${droppedDisconnectedNodes} disconnected junction(s) / ${droppedDisconnectedEdges} edge(s) across ${totalComponents - 1} isolated fragment(s).`,
    );
  }
  if (keptDefaultSpeedCount > 0) {
    warnings.push(
      `Speeds: ${keptTagSpeedCount} road(s) used OSM maxspeed tags and ${keptDefaultSpeedCount} used class defaults (trunk ${classSpeedDefaults.trunk}, primary ${classSpeedDefaults.primary}, secondary ${classSpeedDefaults.secondary}, tertiary ${classSpeedDefaults.tertiary} km/h).`,
    );
  }
  if (hospitalsArr.length === 0) {
    warnings.push(
      'No OpenStreetMap amenity=hospital features were mapped inside this viewport. Ambulance routing still works with any junction.',
    );
  }

  return {
    ok: true,
    rawNetwork: {
      nodes: nodesObj,
      edges: edgesArr,
      hospitals: hospitalsArr,
    },
    edgeMeta,
    stats: {
      rawWayCount: roadWays.length,
      rawNodeCount: osmNodes.size,
      totalComponents,
      droppedDisconnectedNodes,
      droppedDisconnectedEdges,
      speedFromTagCount: keptTagSpeedCount,
      speedFromDefaultCount: keptDefaultSpeedCount,
      rawHospitalCount: rawHospitals.length,
    },
    warnings,
  };
}

/**
 * Hydrates a RoadNetwork from raw graph data + OSM edge metadata + provenance.
 */
function hydrateOsmRoadNetwork(
  entry: CachedOsmNetworkEntry,
  fromCache: boolean,
  classSpeedDefaults?: OsmClassSpeedDefaults,
): { ok: true; network: RoadNetwork; warnings: string[] } | { ok: false; error: string } {
  const adjustedRaw: RawNetworkJson = classSpeedDefaults
    ? {
        ...entry.rawNetwork,
        edges: entry.rawNetwork.edges.map((edgeTuple, idx) => {
          const meta = entry.edgeMeta[idx];
          if (meta && meta.speedFromTag === false && meta.highway) {
            const overrideSpeed =
              meta.highway === 'trunk'
                ? classSpeedDefaults.trunk
                : meta.highway === 'primary'
                  ? classSpeedDefaults.primary
                  : meta.highway === 'secondary'
                    ? classSpeedDefaults.secondary
                    : classSpeedDefaults.tertiary;
            if (Number.isFinite(overrideSpeed) && overrideSpeed > 0) {
              return [edgeTuple[0], edgeTuple[1], edgeTuple[2], overrideSpeed];
            }
          }
          return edgeTuple;
        }),
      }
    : entry.rawNetwork;
  const built = buildRoadNetwork(adjustedRaw);
  if (!built.ok) {
    return built;
  }

  const { network } = built;
  for (let i = 0; i < network.undirectedEdges.length; i++) {
    const meta = entry.edgeMeta[i];
    if (meta) {
      network.undirectedEdges[i].highway = meta.highway;
      network.undirectedEdges[i].name = meta.name;
      network.undirectedEdges[i].speedFromTag = meta.speedFromTag;
      network.undirectedEdges[i].geometry = meta.geometry;
    }
  }

  network.source = {
    kind: 'osm-overpass',
    label: OSM_NETWORK_LABEL,
    attribution: OSM_ATTRIBUTION_TEXT,
    bbox: entry.bbox,
    bboxKey: entry.bboxKey,
    loadedFromCache: fromCache,
    fetchedAtIso: entry.fetchedAtIso,
    stats: entry.stats,
  };

  return {
    ok: true,
    network,
    warnings: [...entry.warnings, ...built.warnings],
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

async function postOverpassQuery(
  endpoint: string,
  query: string,
  timeoutMs: number,
): Promise<{ status: number; payload?: OverpassResponse; errorText?: string }> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = new URLSearchParams({ data: query });
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        status: response.status,
        errorText: text.slice(0, 200),
      };
    }

    const payload = (await response.json()) as OverpassResponse;
    return { status: response.status, payload };
  } finally {
    globalThis.clearTimeout(timeoutId);
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

/**
 * Loads an OpenStreetMap road network for the given map bounding box:
 * 1. Rejects viewports larger than ~4 km x 4 km.
 * 2. Enforces single in-flight request lock.
 * 3. Returns cached IndexedDB graph immediately if present for this bounding box.
 * 4. Otherwise queries OpenStreetMap Overpass API with timeout + 1 delayed retry.
 * 5. Builds the largest connected component graph and caches it in IndexedDB.
 */
export async function loadRoadNetworkForViewport(
  bbox: BoundingBox,
  options?: {
    bypassCache?: boolean;
    classSpeedDefaults?: OsmClassSpeedDefaults;
    onProgress?: (update: OverpassProgressUpdate) => void;
  },
): Promise<OsmLoadResult> {
  const emit = options?.onProgress ?? (() => {});
  const speedDefaults = options?.classSpeedDefaults ?? OSM_DEFAULT_SPEED_KMH;

  emit({ stage: 'validating', message: 'Validating map viewport size (max 4 km × 4 km)...' });
  const check = validateViewportBounds(bbox);
  if (!check.valid) {
    return {
      ok: false,
      code: check.widthKm > MAX_VIEWPORT_SIDE_KM || check.heightKm > MAX_VIEWPORT_SIDE_KM
        ? 'VIEWPORT_TOO_LARGE'
        : 'VIEWPORT_INVALID',
      error: check.error ?? 'Invalid map viewport bounds.',
    };
  }

  if (overpassRequestInFlight) {
    return {
      ok: false,
      code: 'REQUEST_IN_FLIGHT',
      error:
        'An OpenStreetMap Overpass request is already in progress. Please wait for it to finish before starting another.',
    };
  }

  const bboxKey = formatBboxCacheKey(bbox);
  overpassRequestInFlight = true;

  try {
    // Step 1: Check IndexedDB cache first
    if (!options?.bypassCache) {
      emit({ stage: 'checking-cache', message: 'Checking IndexedDB cache for this map area...' });
      const cached = await getCachedOsmNetwork(bboxKey);
      if (cached) {
        emit({ stage: 'building', message: 'Restoring cached OpenStreetMap road graph...' });
        const hydrated = hydrateOsmRoadNetwork(cached, true, speedDefaults);
        if (hydrated.ok) {
          return {
            ok: true,
            network: hydrated.network,
            warnings: hydrated.warnings,
            fromCache: true,
            bboxKey,
            fetchedAtIso: cached.fetchedAtIso,
          };
        }
      }
    }

    // Step 2: Polite Overpass API request with timeout and at most ONE delayed retry
    const query = buildOverpassQuery(bbox);
    let payload: OverpassResponse | null = null;
    let lastErrorCode: OsmLoadErrorCode = 'NETWORK_ERROR';
    let lastErrorMessage = 'Unable to contact OpenStreetMap Overpass API.';

    const endpoints = [OVERPASS_PRIMARY_ENDPOINT, OVERPASS_MIRROR_ENDPOINT];

    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 0) {
        emit({
          stage: 'requesting',
          message: `Requesting OpenStreetMap major roads & hospitals (${check.widthKm.toFixed(1)} × ${check.heightKm.toFixed(1)} km)...`,
        });
      } else {
        emit({
          stage: 'waiting-retry',
          message: `Overpass API was busy or timed out. Waiting ${(OVERPASS_RETRY_DELAY_MS / 1000).toFixed(1)} s before 1 polite retry...`,
        });
        await sleep(OVERPASS_RETRY_DELAY_MS);
        emit({
          stage: 'retrying',
          message: 'Retrying OpenStreetMap Overpass request (attempt 2 of 2)...',
        });
      }

      try {
        const res = await postOverpassQuery(endpoints[attempt], query, OVERPASS_TIMEOUT_MS);

        if (res.status === 200 && res.payload) {
          // Overpass sometimes returns HTTP 200 with a runtime timeout remark and 0 elements
          const hasRemarkError =
            typeof res.payload.remark === 'string' &&
            res.payload.remark.toLowerCase().includes('runtime error') &&
            (!res.payload.elements || res.payload.elements.length === 0);

          if (hasRemarkError) {
            lastErrorCode = 'OVERPASS_TIMEOUT';
            lastErrorMessage = `OpenStreetMap Overpass server timed out: ${res.payload.remark}`;
            continue;
          }

          payload = res.payload;
          break;
        }

        if (res.status === 429) {
          lastErrorCode = 'OVERPASS_RATE_LIMITED';
          lastErrorMessage =
            'OpenStreetMap Overpass API rate limit reached (HTTP 429). Please wait a few seconds before trying again.';
        } else if (res.status === 504 || res.status === 503 || res.status === 502) {
          lastErrorCode = 'OVERPASS_TIMEOUT';
          lastErrorMessage = `OpenStreetMap Overpass server is temporarily busy (HTTP ${res.status}).`;
        } else {
          lastErrorCode = 'OVERPASS_HTTP_ERROR';
          lastErrorMessage = `OpenStreetMap Overpass API returned HTTP ${res.status}${res.errorText ? `: ${res.errorText}` : ''}.`;
        }

        if (!isRetryableStatus(res.status)) {
          break;
        }
      } catch (err) {
        const isAbort =
          err instanceof DOMException
            ? err.name === 'AbortError'
            : err instanceof Error && err.name === 'AbortError';

        if (isAbort) {
          lastErrorCode = 'OVERPASS_TIMEOUT';
          lastErrorMessage = `OpenStreetMap Overpass request timed out after ${Math.round(OVERPASS_TIMEOUT_MS / 1000)} seconds. Try a slightly smaller area or try again shortly.`;
        } else {
          lastErrorCode = 'NETWORK_ERROR';
          lastErrorMessage =
            err instanceof Error
              ? `Network error contacting OpenStreetMap Overpass API: ${err.message}`
              : 'Network error contacting OpenStreetMap Overpass API.';
        }
      }
    }

    if (!payload) {
      return {
        ok: false,
        code: lastErrorCode,
        error: `${lastErrorMessage} You can retry in a moment or click "Use sample city" to load a generated SAMPLE grid.`,
      };
    }

    // Step 3: Build road graph, Haversine lengths, speeds, largest connected component, and hospitals
    emit({
      stage: 'building',
      message: 'Building road graph, Haversine edge lengths & largest connected component...',
    });
    const extracted = extractGraphFromOverpassPayload(payload, speedDefaults);
    if (!extracted.ok) {
      return {
        ok: false,
        code: 'EMPTY_GRAPH',
        error: extracted.error,
      };
    }

    const fetchedAtIso = new Date().toISOString();
    const cacheEntry: CachedOsmNetworkEntry = {
      bboxKey,
      bbox: { ...bbox },
      rawNetwork: extracted.rawNetwork,
      edgeMeta: extracted.edgeMeta,
      stats: extracted.stats,
      warnings: extracted.warnings,
      fetchedAtIso,
    };

    // Step 4: Save to IndexedDB cache by bounding box
    emit({ stage: 'caching', message: 'Caching OpenStreetMap road graph in IndexedDB...' });
    await putCachedOsmNetwork(cacheEntry);

    const hydrated = hydrateOsmRoadNetwork(cacheEntry, false, speedDefaults);
    if (!hydrated.ok) {
      return {
        ok: false,
        code: 'BUILD_ERROR',
        error: hydrated.error,
      };
    }

    return {
      ok: true,
      network: hydrated.network,
      warnings: hydrated.warnings,
      fromCache: false,
      bboxKey,
      fetchedAtIso,
    };
  } finally {
    overpassRequestInFlight = false;
  }
}
