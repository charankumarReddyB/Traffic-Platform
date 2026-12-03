import { useMemo, useState } from 'react';
import { CheckCircle2, MapPin, Search, X } from 'lucide-react';
import type { BusRouteDefinition, RoadNetwork } from '../engine';

export interface GraphPlaceSnapInfo {
  placeLabel: string;
  nodeId: string;
  snapDistanceMeters: number;
  placeLat: number;
  placeLng: number;
}

interface GraphPlaceSearchInputProps {
  id: string;
  label: string;
  network: RoadNetwork;
  busRoutes?: BusRouteDefinition[];
  placeholder?: string;
  badgeText?: string;
  badgeClass?: string;
  maxSnapMeters?: number;
  onSnapNode: (nodeId: string, info: GraphPlaceSnapInfo) => void;
  onClear?: () => void;
}

interface LocalSearchCandidate {
  key: string;
  label: string;
  sublabel: string;
  nodeId: string;
  lat: number;
  lon: number;
}

/**
 * Local road-graph search across loaded OpenStreetMap or SAMPLE road names,
 * hospital names, and junction IDs. Uses zero external APIs or Google Maps.
 */
export function GraphPlaceSearchInput({
  id,
  label,
  network,
  busRoutes = [],
  placeholder = 'Search road name, hospital, stop, or junction ID...',
  badgeText,
  badgeClass,
  onSnapNode,
  onClear,
}: GraphPlaceSearchInputProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<LocalSearchCandidate | null>(null);

  const candidates = useMemo<LocalSearchCandidate[]>(() => {
    const items: LocalSearchCandidate[] = [];
    const seenRoadNames = new Set<string>();
    const seenStops = new Set<string>();

    for (const hosp of network.hospitals) {
      const node = network.nodes.get(hosp.nodeId);
      if (!node) continue;
      items.push({
        key: `hosp:${hosp.name}:${hosp.nodeId}`,
        label: hosp.name,
        sublabel: `Hospital · Junction ${hosp.nodeId}`,
        nodeId: hosp.nodeId,
        lat: node.lat,
        lon: node.lon,
      });
    }

    for (const route of busRoutes) {
      for (const stop of route.stops) {
        const node = network.nodes.get(stop.nodeId);
        if (!node) continue;
        const stopKey = `${stop.nodeId}|${stop.name.toLowerCase()}`;
        if (seenStops.has(stopKey)) continue;
        seenStops.add(stopKey);
        items.push({
          key: `stop:${route.id}:${stop.junctionIndex}:${stop.nodeId}`,
          label: stop.name,
          sublabel: `Bus Stop (${route.code}) · Junction ${stop.nodeId}`,
          nodeId: stop.nodeId,
          lat: node.lat,
          lon: node.lon,
        });
      }
    }

    for (const edge of network.undirectedEdges) {
      const roadName = edge.name?.trim();
      if (!roadName) continue;
      const dedupKey = `${roadName.toLowerCase()}|${edge.a}`;
      if (seenRoadNames.has(dedupKey)) continue;
      seenRoadNames.add(dedupKey);
      const node = network.nodes.get(edge.a);
      if (!node) continue;
      items.push({
        key: `road:${edge.index}`,
        label: roadName,
        sublabel: `${edge.highway ?? 'road'} · Junction ${edge.a} (${edge.speedKmh} km/h)`,
        nodeId: edge.a,
        lat: node.lat,
        lon: node.lon,
      });
    }

    for (const nodeId of network.nodeIds.slice(0, 150)) {
      const node = network.nodes.get(nodeId);
      if (!node) continue;
      items.push({
        key: `node:${nodeId}`,
        label: `Junction ${nodeId}`,
        sublabel: `${node.lat.toFixed(5)}, ${node.lon.toFixed(5)}`,
        nodeId,
        lat: node.lat,
        lon: node.lon,
      });
    }

    return items;
  }, [network, busRoutes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) {
      return candidates.slice(0, 8);
    }
    return candidates
      .filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          c.sublabel.toLowerCase().includes(q) ||
          c.nodeId.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [candidates, query]);

  function handleSelect(item: LocalSearchCandidate) {
    setSelected(item);
    setQuery(item.label);
    setOpen(false);
    onSnapNode(item.nodeId, {
      placeLabel: item.label,
      nodeId: item.nodeId,
      snapDistanceMeters: 0,
      placeLat: item.lat,
      placeLng: item.lon,
    });
  }

  function handleClear() {
    setSelected(null);
    setQuery('');
    setOpen(false);
    onClear?.();
  }

  return (
    <div className="relative space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
        >
          {badgeText && (
            <span
              className={`inline-flex h-4 w-4 items-center justify-center rounded-sm text-[10px] font-bold text-white ${
                badgeClass ?? 'bg-blue-700'
              }`}
            >
              {badgeText}
            </span>
          )}
          <span>{label}</span>
        </label>
        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
          Graph search
        </span>
      </div>

      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-slate-500"
          aria-hidden="true"
        />
        <input
          id={id}
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            window.setTimeout(() => setOpen(false), 150);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-2 pl-8 pr-8 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {open && filtered.length > 0 && (
        <ul className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg divide-y divide-slate-100 dark:divide-slate-800">
          {filtered.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelect(item);
                }}
                className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <MapPin
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                    {item.label}
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    {item.sublabel}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selected && (
        <div className="flex items-center gap-1.5 text-[11px] text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            Selected <strong className="font-semibold">{selected.label}</strong> (
            <code className="font-mono">{selected.nodeId}</code>)
          </span>
        </div>
      )}
    </div>
  );
}
