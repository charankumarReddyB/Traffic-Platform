/**
 * Pure geographic distance helper using the Haversine formula.
 */

import type { RoadNetwork } from './types';

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Maximum allowed snap distance (in meters) from a searched place's
 * coordinates to the nearest road-graph junction.
 */
export const MAX_PLACE_SNAP_METERS = 300;

export type JunctionSnapResult =
  | {
      ok: true;
      nodeId: string;
      snapDistanceMeters: number;
      nodeLat: number;
      nodeLon: number;
    }
  | {
      ok: false;
      nearestNodeId: string | null;
      snapDistanceMeters: number | null;
      maxMeters: number;
      error: string;
    };

/**
 * Computes straight-line great-circle distance in kilometers between two
 * WGS84 latitude/longitude points.
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  if (lat1 === lat2 && lon1 === lon2) {
    return 0;
  }
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const radLat1 = lat1 * DEG_TO_RAD;
  const radLat2 = lat2 * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const a = sinDLat * sinDLat + Math.cos(radLat1) * Math.cos(radLat2) * sinDLon * sinDLon;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return EARTH_RADIUS_KM * c;
}

/**
 * Snaps WGS84 coordinates to the nearest junction in the loaded RoadNetwork.
 * Pure lookup: never mutates or adds external data to the graph.
 * Rejects any point farther than `maxMeters` (default 300 m).
 */
export function snapCoordinatesToNearestJunction(
  network: RoadNetwork,
  lat: number,
  lon: number,
  maxMeters: number = MAX_PLACE_SNAP_METERS,
): JunctionSnapResult {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return {
      ok: false,
      nearestNodeId: null,
      snapDistanceMeters: null,
      maxMeters,
      error: 'Selected place does not have valid latitude/longitude coordinates.',
    };
  }

  let bestNodeId: string | null = null;
  let bestMeters = Infinity;
  let bestLat = 0;
  let bestLon = 0;

  for (const node of network.nodes.values()) {
    const meters = haversineKm(lat, lon, node.lat, node.lon) * 1000;
    if (meters < bestMeters) {
      bestMeters = meters;
      bestNodeId = node.id;
      bestLat = node.lat;
      bestLon = node.lon;
    }
  }

  if (bestNodeId === null || !Number.isFinite(bestMeters)) {
    return {
      ok: false,
      nearestNodeId: null,
      snapDistanceMeters: null,
      maxMeters,
      error: 'No road-graph junctions are loaded to snap to.',
    };
  }

  const roundedMeters = Math.round(bestMeters);

  if (bestMeters > maxMeters) {
    return {
      ok: false,
      nearestNodeId: bestNodeId,
      snapDistanceMeters: roundedMeters,
      maxMeters,
      error: `Rejected: nearest graph junction (${bestNodeId}) is ${roundedMeters.toLocaleString()} m away, which exceeds the ${maxMeters} m limit. Choose a place inside the loaded map area or reload that map area.`,
    };
  }

  return {
    ok: true,
    nodeId: bestNodeId,
    snapDistanceMeters: roundedMeters,
    nodeLat: bestLat,
    nodeLon: bestLon,
  };
}

/**
 * Computes the geographic center of the loaded RoadNetwork for Places search bias.
 */
export function getNetworkCenter(network: RoadNetwork): { lat: number; lng: number } {
  const bbox = network.source?.bbox;
  if (
    bbox &&
    Number.isFinite(bbox.south) &&
    Number.isFinite(bbox.north) &&
    Number.isFinite(bbox.west) &&
    Number.isFinite(bbox.east)
  ) {
    return {
      lat: (bbox.south + bbox.north) / 2,
      lng: (bbox.west + bbox.east) / 2,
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

  if (
    Number.isFinite(minLat) &&
    Number.isFinite(maxLat) &&
    Number.isFinite(minLon) &&
    Number.isFinite(maxLon)
  ) {
    return {
      lat: (minLat + maxLat) / 2,
      lng: (minLon + maxLon) / 2,
    };
  }
  return { lat: 13.085, lng: 80.21 };
}

