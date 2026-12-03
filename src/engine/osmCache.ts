/**
 * IndexedDB cache for OpenStreetMap road networks keyed by normalized bounding box.
 * Stores ONLY OpenStreetMap Overpass-derived graph data (never Google Maps data).
 */

import type { BoundingBox, OsmBuildStats, RawNetworkJson } from './types';

const OSM_CACHE_DB_NAME = 'urban_route_platform_osm_cache_v1';
const OSM_CACHE_DB_VERSION = 1;
const OSM_CACHE_STORE_NAME = 'osm_road_networks';

export interface CachedEdgeMeta {
  highway?: string;
  name?: string;
  speedFromTag?: boolean;
  geometry?: [number, number][];
}

export interface CachedOsmNetworkEntry {
  bboxKey: string;
  bbox: BoundingBox;
  rawNetwork: RawNetworkJson;
  edgeMeta: CachedEdgeMeta[];
  stats: OsmBuildStats;
  warnings: string[];
  fetchedAtIso: string;
}

export interface OsmCacheSummary {
  supported: boolean;
  entryCount: number;
  bboxKeys: string[];
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openOsmCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(OSM_CACHE_DB_NAME, OSM_CACHE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OSM_CACHE_STORE_NAME)) {
        db.createObjectStore(OSM_CACHE_STORE_NAME, { keyPath: 'bboxKey' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open OpenStreetMap IndexedDB cache.'));
  });
}

export async function getCachedOsmNetwork(bboxKey: string): Promise<CachedOsmNetworkEntry | null> {
  if (!isIndexedDbAvailable()) {
    return null;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openOsmCacheDb();
    return await new Promise<CachedOsmNetworkEntry | null>((resolve, reject) => {
      const tx = db!.transaction(OSM_CACHE_STORE_NAME, 'readonly');
      const store = tx.objectStore(OSM_CACHE_STORE_NAME);
      const req = store.get(bboxKey);
      req.onsuccess = () => {
        const result = req.result as CachedOsmNetworkEntry | undefined;
        resolve(result ?? null);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read IndexedDB cache entry.'));
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function putCachedOsmNetwork(entry: CachedOsmNetworkEntry): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    return false;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openOsmCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(OSM_CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(OSM_CACHE_STORE_NAME);
      const req = store.put(entry);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('Failed to store IndexedDB cache entry.'));
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function getOsmCacheSummary(): Promise<OsmCacheSummary> {
  if (!isIndexedDbAvailable()) {
    return { supported: false, entryCount: 0, bboxKeys: [] };
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openOsmCacheDb();
    const keys = await new Promise<string[]>((resolve, reject) => {
      const tx = db!.transaction(OSM_CACHE_STORE_NAME, 'readonly');
      const store = tx.objectStore(OSM_CACHE_STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => resolve((req.result ?? []).map(String));
      req.onerror = () => reject(req.error ?? new Error('Failed to read IndexedDB keys.'));
    });
    return { supported: true, entryCount: keys.length, bboxKeys: keys };
  } catch {
    return { supported: false, entryCount: 0, bboxKeys: [] };
  } finally {
    db?.close();
  }
}

export async function clearOsmCache(): Promise<void> {
  if (!isIndexedDbAvailable()) {
    return;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openOsmCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(OSM_CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(OSM_CACHE_STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error('Failed to clear OpenStreetMap cache.'));
    });
  } finally {
    db?.close();
  }
}
