import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Clock,
  MapPin,
  Search,
} from 'lucide-react';
import {
  compareRoutes,
  DAY_NAMES,
  findDivergentRouteExample,
  searchHospitals,
  SHORT_DAY_NAMES,
  type BprCostConfig,
  type BusRouteDefinition,
  type ComparisonStrategyId,
  type DayOfWeek,
  type RoadIncident,
  type RoadNetwork,
  type RouteComparisonResult,
  type SharedScoringBasis,
  type TrafficModelConfig,
  type TrainedPredictionModel,
} from '../engine';
import RouteComparisonMap from './RouteComparisonMap';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput } from './PlaceAutocompleteInput';

interface RouteComparisonPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  busRoutes?: BusRouteDefinition[];
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  incidents: ReadonlyMap<number, RoadIncident>;
  onComparisonChange?: (result: RouteComparisonResult | null) => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

const ROUTE_SWATCH: Record<ComparisonStrategyId, { colorClass: string; dashed?: boolean }> = {
  'shortest-distance': { colorClass: 'border-slate-600', dashed: true },
  'fastest-current': { colorClass: 'border-emerald-600' },
  'fastest-predicted': { colorClass: 'border-blue-700 dark:border-blue-500' },
};

function formatClock(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export default function RouteComparisonPage({
  network,
  trainedModel,
  busRoutes = [],
  trafficConfig,
  bprConfig,
  incidents,
  onComparisonChange,
  onLoadFromMapArea,
  onUseSampleCity,
}: RouteComparisonPageProps) {
  const [originId, setOriginId] = useState<string | null>(null);
  const [destinationId, setDestinationId] = useState<string | null>(null);
  const [pickTarget, setPickTarget] = useState<'origin' | 'destination'>('origin');

  const [departureTimeMinutes, setDepartureTimeMinutes] = useState<number>(540); // 09:00
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>(0); // Monday
  const [scoringBasis, setScoringBasis] = useState<SharedScoringBasis>('current');

  const [placeListMode, setPlaceListMode] = useState<'hospitals' | 'stops'>('hospitals');
  const [hospitalQuery, setHospitalQuery] = useState<string>('');
  const [stopQuery, setStopQuery] = useState<string>('');
  const [visibleRoutes, setVisibleRoutes] = useState<Record<ComparisonStrategyId, boolean>>({
    'shortest-distance': true,
    'fastest-current': true,
    'fastest-predicted': true,
  });

  // Pre-seed a meaningful default OD pair when a new network loads
  useEffect(() => {
    if (!network || network.nodeIds.length < 2) {
      setOriginId(null);
      setDestinationId(null);
      return;
    }

    if (originId && destinationId && network.nodes.has(originId) && network.nodes.has(destinationId)) {
      return;
    }

    if (trainedModel) {
      const example = findDivergentRouteExample(network, trainedModel, bprConfig, 0);
      if (example) {
        setOriginId(example.originId);
        setDestinationId(example.destinationId);
        return;
      }
    }

    if (network.hospitals.length > 0) {
      const destHospitalNode = network.hospitals[0].nodeId;
      const startNode = network.nodeIds.find((id) => id !== destHospitalNode) ?? network.nodeIds[0];
      setOriginId(startNode);
      setDestinationId(destHospitalNode);
    } else {
      setOriginId(network.nodeIds[0]);
      setDestinationId(network.nodeIds[network.nodeIds.length - 1]);
    }
  }, [network, trainedModel, bprConfig]);

  const matchingHospitals = useMemo(() => {
    if (!network) {
      return [];
    }
    return searchHospitals(network, hospitalQuery);
  }, [network, hospitalQuery]);

  const allBusStops = useMemo(() => {
    if (!network) {
      return [];
    }
    const items: {
      key: string;
      stopName: string;
      junctionId: string;
      routeLabels: string[];
    }[] = [];
    const byJunctionAndName = new Map<string, number>();

    for (const route of busRoutes) {
      for (const stop of route.stops) {
        if (!network.nodes.has(stop.nodeId)) continue;
        const mapKey = `${stop.nodeId}|${stop.name.toLowerCase()}`;
        const existingIdx = byJunctionAndName.get(mapKey);
        if (existingIdx !== undefined) {
          if (!items[existingIdx].routeLabels.includes(route.code)) {
            items[existingIdx].routeLabels.push(route.code);
          }
        } else {
          byJunctionAndName.set(mapKey, items.length);
          items.push({
            key: `${route.id}:${stop.junctionIndex}:${stop.nodeId}`,
            stopName: stop.name,
            junctionId: stop.nodeId,
            routeLabels: [route.code],
          });
        }
      }
    }
    return items;
  }, [network, busRoutes]);

  const matchingStops = useMemo(() => {
    const q = stopQuery.trim().toLowerCase();
    if (!q) return allBusStops;
    return allBusStops.filter(
      (s) =>
        s.stopName.toLowerCase().includes(q) ||
        s.junctionId.toLowerCase().includes(q) ||
        s.routeLabels.some((r) => r.toLowerCase().includes(q)),
    );
  }, [allBusStops, stopQuery]);

  const comparison = useMemo(() => {
    if (!network || !trainedModel || !originId || !destinationId) {
      return null;
    }
    return compareRoutes(
      network,
      originId,
      destinationId,
      departureTimeMinutes,
      dayOfWeek,
      trafficConfig,
      bprConfig,
      trainedModel,
      incidents,
      scoringBasis,
    );
  }, [
    network,
    trainedModel,
    originId,
    destinationId,
    departureTimeMinutes,
    dayOfWeek,
    trafficConfig,
    bprConfig,
    incidents,
    scoringBasis,
  ]);

  useEffect(() => {
    onComparisonChange?.(comparison);
  }, [comparison, onComparisonChange]);

  function handleMapPickNode(nodeId: string) {
    if (pickTarget === 'origin') {
      setOriginId(nodeId);
      setPickTarget('destination');
    } else {
      setDestinationId(nodeId);
      setPickTarget('origin');
    }
  }

  function handleSwap() {
    setOriginId(destinationId);
    setDestinationId(originId);
  }

  function toggleRouteVisibility(id: ComparisonStrategyId) {
    setVisibleRoutes((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  if (!network || !trainedModel) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Load a Road Network to Compare Routes
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
          Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid) to
          pick an origin and destination on the map or by road/hospital name, and compare shortest
          distance against fastest current and predicted SIMULATED traffic routes.
        </p>
        <LoadNetworkActionButtons
          onLoadFromMapArea={onLoadFromMapArea}
          onUseSampleCity={onUseSampleCity}
        />
      </section>
    );
  }

  const closedIncidentsCount = Array.from(incidents.values()).filter((i) => i.mode === 'closed').length;

  return (
    <div className="space-y-6">
      {/* SIMULATED Traffic Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200">
        <div className="flex flex-wrap items-center gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <DataSourceBadge kind="simulated" size="xs" />
          <GraphSourceStrip network={network} />
          <span>
            All three routes are evaluated under one shared SIMULATED travel-time model on the
            loaded road graph using A* and Dijkstra.
          </span>
        </div>
        {incidents.size > 0 && (
          <span className="font-mono tabular-nums text-amber-900 dark:text-amber-200 shrink-0">
            Active map incidents applied: {incidents.size} ({closedIncidentsCount} closed)
          </span>
        )}
      </div>

      {/* Map + Controls Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Map + Legend */}
        <div className="space-y-5 lg:col-span-8">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <MapPin className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span>Comparison Map</span>
              </div>

              {/* Map click mode toggle */}
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-500 dark:text-slate-400">Click map to set:</span>
                <div className="inline-flex rounded-md bg-slate-100 dark:bg-slate-800 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPickTarget('origin')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                      pickTarget === 'origin'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Origin
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickTarget('destination')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                      pickTarget === 'destination'
                        ? 'bg-red-700 text-white'
                        : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Destination
                  </button>
                </div>
              </div>
            </div>

            <RouteComparisonMap
              network={network}
              busRoutes={busRoutes}
              originId={originId}
              destinationId={destinationId}
              comparison={comparison}
              visibleRoutes={visibleRoutes}
              incidents={incidents}
              onMapPickNode={handleMapPickNode}
            />

            {/* Interactive Route Layer Toggles / Legend */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                {(
                  [
                    { id: 'shortest-distance', label: '1. Shortest by Distance' },
                    { id: 'fastest-current', label: '2. Fastest (Current SIMULATED)' },
                    { id: 'fastest-predicted', label: '3. Fastest (Predicted SIMULATED)' },
                  ] as const
                ).map((item) => {
                  const swatch = ROUTE_SWATCH[item.id];
                  return (
                    <label
                      key={item.id}
                      className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={visibleRoutes[item.id]}
                        onChange={() => toggleRouteVisibility(item.id)}
                        className="accent-blue-700 cursor-pointer"
                      />
                      <span
                        className={`inline-block h-0 w-5 border-t-[3px] ${swatch.colorClass} ${
                          swatch.dashed ? 'border-dashed' : ''
                        }`}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </label>
                  );
                })}
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                White circles = Hospitals · Amber markers = Bus stops
              </span>
            </div>
          </div>

          {/* Route Comparison Table & Plain Explanation */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Route Comparison Table
                  </h2>
                  <DataSourceBadge kind="simulated" size="xs" />
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Origin <code className="font-mono text-slate-800 dark:text-slate-200">{originId ?? '—'}</code> →
                  Destination <code className="font-mono text-slate-800 dark:text-slate-200">{destinationId ?? '—'}</code>{' '}
                  · Simulated departure {DAY_NAMES[dayOfWeek]} {formatClock(departureTimeMinutes)}
                </p>
              </div>

              {/* Editable shared scoring basis assumption */}
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-600 dark:text-slate-400">Score all 3 under:</span>
                <div className="inline-flex rounded-md bg-slate-100 dark:bg-slate-800 p-0.5">
                  <button
                    type="button"
                    onClick={() => setScoringBasis('current')}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      scoringBasis === 'current'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Current Traffic
                  </button>
                  <button
                    type="button"
                    onClick={() => setScoringBasis('predicted')}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      scoringBasis === 'predicted'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Predicted Traffic
                  </button>
                </div>
              </div>
            </div>

            {!comparison ? (
              <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                Select both an origin and a destination to compute all three routes.
              </div>
            ) : !comparison.hasRoute ? (
              <div
                role="status"
                className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-6 text-center space-y-1.5"
              >
                <div className="text-base font-semibold text-slate-900 dark:text-slate-100">No route</div>
                <p className="text-xs text-slate-600 dark:text-slate-400">{comparison.explanationSentence}</p>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 pr-4 font-medium">Route</th>
                        <th className="py-2.5 px-3 text-right font-medium">Distance (km)</th>
                        <th className="py-2.5 px-3 text-right font-medium">
                          Est. Minutes (Same{' '}
                          {scoringBasis === 'current' ? 'Current' : 'Predicted'} Traffic)
                        </th>
                        <th className="py-2.5 pl-3 text-right font-medium">
                          Nodes Expanded (A* vs Dijkstra)
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {comparison.routes.map((route) => {
                        const isBest = comparison.bestTimeRouteId === route.id;
                        const swatch = ROUTE_SWATCH[route.id];
                        return (
                          <tr key={route.id} className={isBest ? 'bg-blue-50/40 dark:bg-blue-950/30' : ''}>
                            <td className="py-3 pr-4">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={`inline-block h-0 w-4 shrink-0 border-t-[3px] ${swatch.colorClass} ${
                                    swatch.dashed ? 'border-dashed' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                                <div>
                                  <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
                                    <span>{route.label}</span>
                                    <DataSourceBadge kind="simulated" size="xs" />
                                    {isBest && (
                                      <span className="font-mono text-[11px] font-medium text-blue-700 dark:text-blue-400">
                                        Lowest SIMULATED time
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                    {route.ok
                                      ? `${route.pathEdges.length} road segments · ${
                                          route.isTimeBased
                                            ? 'time-minimizing objective'
                                            : 'distance-minimizing objective (not time-based)'
                                        }`
                                      : 'No route'}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                              {route.ok && route.distanceKm !== null
                                ? `${route.distanceKm.toFixed(2)} km`
                                : 'No route'}
                            </td>

                            <td className="py-3 px-3 text-right font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                              {route.ok && route.scoredMinutes !== null
                                ? `${route.scoredMinutes.toFixed(2)} min`
                                : 'No route'}
                            </td>

                            <td className="py-3 pl-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {route.ok &&
                              route.aStarNodesExpanded !== null &&
                              route.dijkstraNodesExpanded !== null
                                ? `${route.aStarNodesExpanded.toLocaleString()} vs ${route.dijkstraNodesExpanded.toLocaleString()}`
                                : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Plain sentence explaining why the best SIMULATED route was chosen */}
                <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3.5 text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Why this SIMULATED route was chosen:{' '}
                  </span>
                  {comparison.explanationSentence}
                </div>
              </>
            )}
          </section>
        </div>

        {/* Right: Origin/Destination Picker, Hospital Search, Departure Time */}
        <div className="space-y-5 lg:col-span-4">
          {/* Origin & Destination Selection */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Origin &amp; Destination</h2>
              <button
                type="button"
                onClick={handleSwap}
                disabled={!originId || !destinationId}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline disabled:text-slate-400 dark:disabled:text-slate-500 cursor-pointer"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                Swap
              </button>
            </div>

            <div className="space-y-3">
              <GraphPlaceSearchInput
                id="compare-origin-place"
                label="Local Graph Search — Origin (No external search)"
                badgeText="A"
                badgeClass="bg-emerald-600"
                network={network}
                busRoutes={busRoutes}
                placeholder="Search hospital, bus stop, road name, or node ID..."
                onSnapNode={(nodeId) => setOriginId(nodeId)}
              />

              <GraphPlaceSearchInput
                id="compare-dest-place"
                label="Local Graph Search — Destination (No external search)"
                badgeText="B"
                badgeClass="bg-red-600"
                network={network}
                busRoutes={busRoutes}
                placeholder="Search hospital, bus stop, road name, or node ID..."
                onSnapNode={(nodeId) => setDestinationId(nodeId)}
              />

              <div className="border-t border-slate-100 dark:border-slate-800/80 pt-3 space-y-3">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">Origin Node (Green marker)</span>
                <select
                  value={originId ?? ''}
                  onChange={(e) => setOriginId(e.target.value || null)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                >
                  <option value="">Select origin node...</option>
                  {network.nodeIds.slice(0, 400).map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                  {originId && !network.nodeIds.slice(0, 400).includes(originId) && (
                    <option value={originId}>{originId}</option>
                  )}
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">Destination Node (Red marker)</span>
                <select
                  value={destinationId ?? ''}
                  onChange={(e) => setDestinationId(e.target.value || null)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                >
                  <option value="">Select destination node...</option>
                  {network.nodeIds.slice(0, 400).map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                  {destinationId && !network.nodeIds.slice(0, 400).includes(destinationId) && (
                    <option value={destinationId}>{destinationId}</option>
                  )}
                </select>
              </label>
              </div>
            </div>

            {/* Choose Hospital or Bus Stop */}
            <div className="border-t border-slate-100 dark:border-slate-800/80 pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Choose Hospital or Bus Stop
                </span>
                <div className="inline-flex rounded-md bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPlaceListMode('hospitals')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                      placeListMode === 'hospitals'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Hospitals ({network.hospitals.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlaceListMode('stops')}
                    className={`rounded px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                      placeListMode === 'stops'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    Bus Stops ({allBusStops.length})
                  </button>
                </div>
              </div>

              {placeListMode === 'hospitals' ? (
                <>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400 dark:text-slate-500"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={hospitalQuery}
                      onChange={(e) => setHospitalQuery(e.target.value)}
                      placeholder="Filter hospitals by name or node ID..."
                      aria-label="Filter hospitals"
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                    />
                  </div>

                  {network.hospitals.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No hospitals listed in this road network. Click the map, pick a bus stop, or
                      use the node selectors above.
                    </p>
                  ) : matchingHospitals.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No hospitals matched &ldquo;{hospitalQuery}&rdquo;.
                    </p>
                  ) : (
                    <ul className="max-h-48 divide-y divide-slate-100 dark:divide-slate-800/80 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-800">
                      {matchingHospitals.slice(0, 25).map((hospital) => (
                        <li
                          key={`${hospital.name}-${hospital.nodeId}`}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-900 dark:text-slate-100">{hospital.name}</div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              Node {hospital.nodeId}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setOriginId(hospital.nodeId)}
                              className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                            >
                              Origin
                            </button>
                            <button
                              type="button"
                              onClick={() => setDestinationId(hospital.nodeId)}
                              className="rounded border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/50 px-2 py-1 text-[11px] font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
                            >
                              Dest
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400 dark:text-slate-500"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={stopQuery}
                      onChange={(e) => setStopQuery(e.target.value)}
                      placeholder="Filter bus stops by name, route, or node..."
                      aria-label="Filter bus stops"
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                    />
                  </div>

                  {allBusStops.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No bus stops generated on the active network yet.
                    </p>
                  ) : matchingStops.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No bus stops matched &ldquo;{stopQuery}&rdquo;.
                    </p>
                  ) : (
                    <ul className="max-h-48 divide-y divide-slate-100 dark:divide-slate-800/80 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-800">
                      {matchingStops.slice(0, 30).map((stop) => (
                        <li
                          key={stop.key}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                              {stop.stopName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {stop.routeLabels.join(', ')} · Node {stop.junctionId}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setOriginId(stop.junctionId)}
                              className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                            >
                              Origin
                            </button>
                            <button
                              type="button"
                              onClick={() => setDestinationId(stop.junctionId)}
                              className="rounded border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/50 px-2 py-1 text-[11px] font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
                            >
                              Dest
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </section>

          {/* Departure Time & Day Controls */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Clock className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span>Departure Time (SIMULATED)</span>
              </div>
              <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatClock(departureTimeMinutes)}
              </span>
            </div>

            <div className="space-y-2">
              <input
                type="range"
                min={0}
                max={1425}
                step={15}
                value={departureTimeMinutes}
                onChange={(e) => setDepartureTimeMinutes(Number(e.target.value))}
                aria-label="Departure time of day"
                className="h-2 w-full cursor-pointer accent-blue-700"
              />
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '03:00', min: 180 },
                  { label: '09:00', min: 540 },
                  { label: '13:00', min: 780 },
                  { label: '17:30', min: 1050 },
                ].map((preset) => (
                  <button
                    key={preset.min}
                    type="button"
                    onClick={() => setDepartureTimeMinutes(preset.min)}
                    className={`rounded py-1 font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                      departureTimeMinutes === preset.min
                        ? 'bg-slate-900 dark:bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-slate-100 dark:border-slate-800/80 pt-3">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">Day of Week</div>
              <div className="grid grid-cols-7 gap-1">
                {SHORT_DAY_NAMES.map((label, idx) => {
                  const d = idx as DayOfWeek;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setDayOfWeek(d)}
                      className={`rounded py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        dayOfWeek === d
                          ? 'bg-blue-700 text-white'
                          : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
