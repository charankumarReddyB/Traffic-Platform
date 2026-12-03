/**
 * Pure TypeScript generator for the fallback SAMPLE city road network.
 * Produces a deterministic, connected two-way road grid centered on Anna Nagar,
 * Chennai (13.085, 80.21) with Haversine lengths, editable road-class speeds,
 * and sample hospitals. Strictly labelled SAMPLE — never real road data.
 */

import { haversineKm } from './geo';
import { buildRoadNetwork } from './networkLoader';
import { OSM_DEFAULT_SPEED_KMH, type OsmClassSpeedDefaults } from './overpass';
import type { BoundingBox, RawNetworkJson, RoadNetwork } from './types';

export const ANNA_NAGAR_DEFAULT_CENTER = {
  lat: 13.085,
  lon: 80.21,
} as const;

export const ANNA_NAGAR_DEFAULT_ZOOM = 14;

export const SAMPLE_CITY_LABEL = 'SAMPLE generated city grid, SIMULATED traffic';
export const SAMPLE_CITY_ATTRIBUTION = 'Generated fallback grid (SAMPLE data — not real OpenStreetMap roads)';

const AVENUE_NAMES = [
  '1st Avenue (Sample)',
  '2nd Avenue (Sample)',
  '3rd Avenue (Sample)',
  '4th Avenue (Sample)',
  '5th Avenue (Sample)',
  '6th Avenue (Sample)',
  '7th Avenue (Sample)',
];

const CROSS_STREET_NAMES = [
  'West Ring Road (Sample)',
  'West Main Road (Sample)',
  'Shanthi Cross St (Sample)',
  'Central Roundtana Rd (Sample)',
  'Tower Park Rd (Sample)',
  'East Main Road (Sample)',
  'East Ring Road (Sample)',
];

function classifyRowHighway(row: number, rows: number): keyof OsmClassSpeedDefaults {
  if (row === 0 || row === rows - 1) return 'trunk';
  if (row === Math.floor(rows / 2)) return 'primary';
  if (row === 1 || row === rows - 2) return 'secondary';
  return 'tertiary';
}

function classifyColHighway(col: number, cols: number): keyof OsmClassSpeedDefaults {
  if (col === 0 || col === cols - 1) return 'trunk';
  if (col === Math.floor(cols / 2)) return 'primary';
  if (col === 1 || col === cols - 2) return 'secondary';
  return 'tertiary';
}

/**
 * Generates a deterministic 7x7 connected two-way road grid centered on Anna Nagar, Chennai.
 * Edge lengths are exact Haversine distances and speeds come from the editable road-class defaults.
 */
export function generateSampleCityNetwork(
  classSpeedDefaults: OsmClassSpeedDefaults = OSM_DEFAULT_SPEED_KMH,
): RoadNetwork {
  const rows = 7;
  const cols = 7;
  const latStep = 0.0032; // ~0.355 km per block => ~2.13 km height
  const lonStep = 0.0036; // ~0.390 km per block => ~2.34 km width
  const startLat = ANNA_NAGAR_DEFAULT_CENTER.lat - ((rows - 1) / 2) * latStep;
  const startLon = ANNA_NAGAR_DEFAULT_CENTER.lon - ((cols - 1) / 2) * lonStep;

  const nodes: Record<string, [number, number]> = {};
  const nodeCoords = new Map<string, [number, number]>();

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = `S${r + 1}_${c + 1}`;
      // Subtle deterministic offset so corridors look urban while preserving grid connectivity
      const lat = Number((startLat + r * latStep).toFixed(6));
      const lon = Number((startLon + c * lonStep).toFixed(6));
      nodes[id] = [lat, lon];
      nodeCoords.set(id, [lat, lon]);
    }
  }

  const edges: RawNetworkJson['edges'] = [];
  const edgeMeta: Array<{
    highway: keyof OsmClassSpeedDefaults;
    name: string;
    geometry: [number, number][];
  }> = [];

  for (let r = 0; r < rows; r++) {
    const rowHighway = classifyRowHighway(r, rows);
    const rowSpeed = Math.max(10, Math.min(130, classSpeedDefaults[rowHighway]));
    const rowName = AVENUE_NAMES[r] ?? `Sample Avenue ${r + 1}`;

    for (let c = 0; c < cols; c++) {
      const u = `S${r + 1}_${c + 1}`;
      const [uLat, uLon] = nodeCoords.get(u)!;

      // East-West two-way link
      if (c + 1 < cols) {
        const v = `S${r + 1}_${c + 2}`;
        const [vLat, vLon] = nodeCoords.get(v)!;
        const km = Number(haversineKm(uLat, uLon, vLat, vLon).toFixed(5));
        edges.push([u, v, km, rowSpeed]);
        edgeMeta.push({
          highway: rowHighway,
          name: rowName,
          geometry: [
            [uLat, uLon],
            [vLat, vLon],
          ],
        });
      }

      // North-South two-way link
      if (r + 1 < rows) {
        const v = `S${r + 2}_${c + 1}`;
        const [vLat, vLon] = nodeCoords.get(v)!;
        const colHighway = classifyColHighway(c, cols);
        const colSpeed = Math.max(10, Math.min(130, classSpeedDefaults[colHighway]));
        const colName = CROSS_STREET_NAMES[c] ?? `Sample Cross Rd ${c + 1}`;
        const km = Number(haversineKm(uLat, uLon, vLat, vLon).toFixed(5));
        edges.push([u, v, km, colSpeed]);
        edgeMeta.push({
          highway: colHighway,
          name: colName,
          geometry: [
            [uLat, uLon],
            [vLat, vLon],
          ],
        });
      }
    }
  }

  const hospitals: RawNetworkJson['hospitals'] = [
    ['Sample Anna Nagar General Hospital', 'S4_4'],
    ['Sample West Trauma Care', 'S2_2'],
    ['Sample East Emergency Hospital', 'S6_6'],
  ];

  const built = buildRoadNetwork({ nodes, edges, hospitals });
  if (!built.ok) {
    throw new Error(`Failed to generate sample city network: ${built.error}`);
  }

  const { network } = built;
  for (let i = 0; i < network.undirectedEdges.length; i++) {
    const meta = edgeMeta[i];
    if (meta) {
      network.undirectedEdges[i].highway = meta.highway;
      network.undirectedEdges[i].name = meta.name;
      network.undirectedEdges[i].speedFromTag = false;
      network.undirectedEdges[i].geometry = meta.geometry;
    }
  }

  const bbox: BoundingBox = {
    south: Number(startLat.toFixed(6)),
    west: Number(startLon.toFixed(6)),
    north: Number((startLat + (rows - 1) * latStep).toFixed(6)),
    east: Number((startLon + (cols - 1) * lonStep).toFixed(6)),
  };

  network.source = {
    kind: 'sample-city',
    label: SAMPLE_CITY_LABEL,
    attribution: SAMPLE_CITY_ATTRIBUTION,
    bbox,
    loadedFromCache: false,
    fetchedAtIso: new Date().toISOString(),
  };

  return network;
}
