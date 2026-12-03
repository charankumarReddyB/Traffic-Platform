/**
 * Pure TypeScript loader and validator for uploaded network.json files.
 * Expected JSON shape:
 *   {
 *     nodes: { [id]: [lat, lon] },
 *     edges: [[a, b, km, speedKmh], ...],
 *     hospitals: [[name, nodeId], ...]
 *   }
 * All edges are treated as two-way roads.
 */

import { freeFlowTimeMinutes } from './cost';
import { haversineKm } from './geo';
import type {
  DirectedEdge,
  Hospital,
  NetworkLoadResult,
  RoadNetwork,
  RoadNode,
  UndirectedEdge,
} from './types';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseNetworkJsonText(jsonText: string): NetworkLoadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return { ok: false, error: `Failed to parse JSON: ${message}` };
  }
  return buildRoadNetwork(parsed);
}

export function buildRoadNetwork(raw: unknown): NetworkLoadResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Root JSON value must be an object with nodes, edges, and hospitals.' };
  }

  if (!isPlainObject(raw.nodes)) {
    return { ok: false, error: 'Missing or invalid "nodes" object in network.json.' };
  }
  if (!Array.isArray(raw.edges)) {
    return { ok: false, error: 'Missing or invalid "edges" array in network.json.' };
  }
  if (!Array.isArray(raw.hospitals)) {
    return { ok: false, error: 'Missing or invalid "hospitals" array in network.json.' };
  }

  const nodes = new Map<string, RoadNode>();
  const adjacency = new Map<string, DirectedEdge[]>();
  const nodeIds: string[] = [];

  for (const [rawId, rawCoords] of Object.entries(raw.nodes)) {
    const id = String(rawId);
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
      return { ok: false, error: `Node "${id}" must map to [lat, lon].` };
    }
    const lat = Number(rawCoords[0]);
    const lon = Number(rawCoords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return { ok: false, error: `Node "${id}" has invalid coordinates: [${rawCoords[0]}, ${rawCoords[1]}].` };
    }
    nodes.set(id, { id, lat, lon });
    adjacency.set(id, []);
    nodeIds.push(id);
  }

  if (nodeIds.length === 0) {
    return { ok: false, error: 'Network must contain at least one node.' };
  }

  const undirectedEdges: UndirectedEdge[] = [];
  const directedEdges: DirectedEdge[] = [];
  const warnings: string[] = [];
  let maxSpeedKmh = 0;
  let heuristicMaxSpeedKmh = 0;
  let heuristicDistanceDivisor = 1;
  let shorterThanStraightLineCount = 0;

  for (let i = 0; i < raw.edges.length; i++) {
    const entry = raw.edges[i];
    if (!Array.isArray(entry) || entry.length < 4) {
      return { ok: false, error: `Edge at index ${i} must be [a, b, km, speedKmh].` };
    }

    const a = String(entry[0]);
    const b = String(entry[1]);
    const km = Number(entry[2]);
    const speedKmh = Number(entry[3]);

    const nodeA = nodes.get(a);
    const nodeB = nodes.get(b);
    if (!nodeA) {
      return { ok: false, error: `Edge at index ${i} references unknown node "${a}".` };
    }
    if (!nodeB) {
      return { ok: false, error: `Edge at index ${i} references unknown node "${b}".` };
    }
    if (!Number.isFinite(km) || km < 0) {
      return { ok: false, error: `Edge at index ${i} ("${a}"-"${b}") has invalid distance km: ${entry[2]}.` };
    }
    if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
      return { ok: false, error: `Edge at index ${i} ("${a}"-"${b}") has invalid speedKmh: ${entry[3]}.` };
    }

    const freeFlowMin = freeFlowTimeMinutes(km, speedKmh);
    const straightKm = haversineKm(nodeA.lat, nodeA.lon, nodeB.lat, nodeB.lon);

    if (speedKmh > maxSpeedKmh) {
      maxSpeedKmh = speedKmh;
    }
    if (speedKmh > heuristicMaxSpeedKmh) {
      heuristicMaxSpeedKmh = speedKmh;
    }

    // Preserve A* admissibility if rounded input km is slightly shorter than Haversine straight-line km.
    if (straightKm > km && km > 0) {
      shorterThanStraightLineCount++;
      const distRatio = straightKm / km;
      if (distRatio > heuristicDistanceDivisor) {
        heuristicDistanceDivisor = distRatio;
      }
      const impliedStraightSpeed = distRatio * speedKmh;
      if (impliedStraightSpeed > heuristicMaxSpeedKmh) {
        heuristicMaxSpeedKmh = impliedStraightSpeed;
      }
    }

    undirectedEdges.push({
      index: i,
      a,
      b,
      km,
      speedKmh,
      freeFlowMin,
    });

    const forward: DirectedEdge = {
      id: `e${i}_f`,
      undirectedIndex: i,
      from: a,
      to: b,
      km,
      speedKmh,
      freeFlowMin,
    };
    const backward: DirectedEdge = {
      id: `e${i}_b`,
      undirectedIndex: i,
      from: b,
      to: a,
      km,
      speedKmh,
      freeFlowMin,
    };

    directedEdges.push(forward, backward);
    adjacency.get(a)!.push(forward);
    adjacency.get(b)!.push(backward);
  }

  if (shorterThanStraightLineCount > 0) {
    warnings.push(
      `${shorterThanStraightLineCount} edge(s) had km slightly shorter than Haversine straight-line distance; heuristic upper-bound speed adjusted from ${maxSpeedKmh.toFixed(2)} to ${heuristicMaxSpeedKmh.toFixed(2)} km/h to guarantee A* never overestimates.`,
    );
  }

  const hospitals: Hospital[] = [];
  for (let i = 0; i < raw.hospitals.length; i++) {
    const entry = raw.hospitals[i];
    if (!Array.isArray(entry) || entry.length < 2) {
      return { ok: false, error: `Hospital at index ${i} must be [name, nodeId].` };
    }
    const name = String(entry[0]).trim();
    const nodeId = String(entry[1]);
    if (name.length === 0) {
      return { ok: false, error: `Hospital at index ${i} has an empty name.` };
    }
    if (!nodes.has(nodeId)) {
      return { ok: false, error: `Hospital "${name}" references unknown node "${nodeId}".` };
    }
    hospitals.push({ name, nodeId });
  }

  const network: RoadNetwork = {
    nodes,
    nodeIds,
    undirectedEdges,
    directedEdges,
    adjacency,
    hospitals,
    maxSpeedKmh,
    heuristicMaxSpeedKmh,
    heuristicDistanceDivisor,
    counts: {
      nodes: nodes.size,
      undirectedEdges: undirectedEdges.length,
      directedEdges: directedEdges.length,
      hospitals: hospitals.length,
    },
  };

  return { ok: true, network, warnings };
}
