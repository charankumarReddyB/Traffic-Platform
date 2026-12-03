import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Database,
  Download,
  Flame,
  Grid,
  Loader2,
  RotateCcw,
  Sliders,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  computePeakHoursSummary,
  DAY_NAMES,
  DEFAULT_BPR_COST_CONFIG,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  HISTORICAL_DATASET_NAME,
  OSM_DEFAULT_SPEED_KMH,
  SHORT_DAY_NAMES,
  validateViewportBounds,
  type BoundingBox,
  type CongestionLevel,
  type CongestionThresholds,
  type DayOfWeek,
  type OsmClassSpeedDefaults,
  type OverpassProgressUpdate,
  type RoadIncident,
  type RoadNetwork,
  type TrafficModelConfig,
  type TrafficSnapshot,
} from '../engine';
import TrafficMap from './TrafficMap';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput } from './PlaceAutocompleteInput';

interface TrafficMapPageProps {
  network: RoadNetwork | null;
  snapshot: TrafficSnapshot | null;
  timeOfDayMinutes: number;
  dayOfWeek: DayOfWeek;
  trafficConfig: TrafficModelConfig;
  thresholds: CongestionThresholds;
  classSpeedDefaults: OsmClassSpeedDefaults;
  incidents: Map<number, RoadIncident>;
  osmLoading: boolean;
  osmProgress: OverpassProgressUpdate | null;
  osmError: string | null;
  osmCacheCount: number;
  onTimeChange: (minutes: number) => void;
  onDayChange: (day: DayOfWeek) => void;
  onTrafficConfigChange: (next: TrafficModelConfig) => void;
  onThresholdsChange: (next: CongestionThresholds) => void;
  onClassSpeedDefaultsChange: (next: OsmClassSpeedDefaults) => void;
  onUpsertIncident: (incident: RoadIncident) => void;
  onRemoveIncident: (edgeIndex: number) => void;
  onClearAllIncidents: () => void;
  onLoadNetworkForBounds: (bbox: BoundingBox) => void;
  onUseSampleCity: () => void;
  onClearOsmCache: () => void;
  onViewportBoundsChange?: (bbox: BoundingBox) => void;
}

const LEVEL_TEXT_CLASS: Record<CongestionLevel, string> = {
  green: 'text-emerald-700 dark:text-emerald-400',
  yellow: 'text-amber-700 dark:text-amber-400',
  red: 'text-red-700 dark:text-red-400',
  closed: 'text-slate-700 dark:text-slate-300',
};

const LEVEL_SWATCH_CLASS: Record<CongestionLevel, string> = {
  green: 'bg-emerald-600',
  yellow: 'bg-amber-600',
  red: 'bg-red-600',
  closed: 'bg-slate-600',
};

const LEVEL_SHORT_LABEL: Record<CongestionLevel, string> = {
  green: 'Green',
  yellow: 'Yellow',
  red: 'Red',
  closed: 'Closed',
};

function formatClock(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatSigned(value: number, decimals = 2): string {
  const fixed = value.toFixed(decimals);
  return value > 0 ? `+${fixed}` : fixed;
}

function formatSignedInt(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

export default function TrafficMapPage({
  network,
  snapshot,
  timeOfDayMinutes,
  dayOfWeek,
  trafficConfig,
  thresholds,
  classSpeedDefaults,
  incidents,
  osmLoading,
  osmProgress,
  osmError,
  osmCacheCount,
  onTimeChange,
  onDayChange,
  onTrafficConfigChange,
  onThresholdsChange,
  onClassSpeedDefaultsChange,
  onUpsertIncident,
  onRemoveIncident,
  onClearAllIncidents,
  onLoadNetworkForBounds,
  onUseSampleCity,
  onClearOsmCache,
  onViewportBoundsChange,
}: TrafficMapPageProps) {
  const [selectedEdgeIndex, setSelectedEdgeIndex] = useState<number | null>(null);
  const [incidentMode, setIncidentMode] = useState<'load' | 'closed'>('load');
  const [incidentLoadInput, setIncidentLoadInput] = useState<number>(1.6);
  const [incidentNoteInput, setIncidentNoteInput] = useState<string>('');
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [viewportBounds, setViewportBounds] = useState<BoundingBox | null>(null);

  const viewportCheck = useMemo(
    () => (viewportBounds ? validateViewportBounds(viewportBounds) : null),
    [viewportBounds],
  );

  function handleBoundsUpdate(bbox: BoundingBox) {
    setViewportBounds(bbox);
    onViewportBoundsChange?.(bbox);
  }

  function handleLoadAreaClick() {
    if (!viewportBounds) return;
    onLoadNetworkForBounds(viewportBounds);
  }

  const effectiveSelectedIndex = useMemo(() => {
    if (!network || network.undirectedEdges.length === 0) {
      return null;
    }
    if (selectedEdgeIndex !== null && selectedEdgeIndex < network.undirectedEdges.length) {
      return selectedEdgeIndex;
    }
    return snapshot?.hotspots[0]?.edgeIndex ?? 0;
  }, [network, selectedEdgeIndex, snapshot]);

  const selectedRoad = useMemo(() => {
    if (!snapshot || effectiveSelectedIndex === null) {
      return null;
    }
    return snapshot.roads[effectiveSelectedIndex] ?? null;
  }, [snapshot, effectiveSelectedIndex]);

  const peakSummary = useMemo(() => {
    if (!network) {
      return null;
    }
    return computePeakHoursSummary(
      network,
      trafficConfig,
      DEFAULT_BPR_COST_CONFIG,
      thresholds,
      dayOfWeek,
    );
  }, [network, trafficConfig, thresholds, dayOfWeek]);

  const redAlerts = useMemo(() => {
    if (!snapshot) {
      return [];
    }
    return snapshot.roads
      .filter((r) => r.effectiveLevel === 'red')
      .sort((a, b) => (b.effectiveLoad ?? 0) - (a.effectiveLoad ?? 0));
  }, [snapshot]);

  function handleSelectRoad(edgeIndex: number) {
    setSelectedEdgeIndex(edgeIndex);
    const existing = incidents.get(edgeIndex);
    if (existing) {
      setIncidentMode(existing.mode);
      setIncidentLoadInput(existing.overrideLoad);
      setIncidentNoteInput(existing.note);
    } else if (snapshot?.roads[edgeIndex]) {
      setIncidentMode('load');
      setIncidentLoadInput(Number(Math.min(2, snapshot.roads[edgeIndex].baseLoad + 0.5).toFixed(2)));
      setIncidentNoteInput('');
    }
  }

  function handleApplyIncident() {
    if (effectiveSelectedIndex === null) {
      return;
    }
    const clampedLoad = Math.min(2, Math.max(0, Number.isFinite(incidentLoadInput) ? incidentLoadInput : 1.5));
    onUpsertIncident({
      edgeIndex: effectiveSelectedIndex,
      mode: incidentMode,
      overrideLoad: clampedLoad,
      note: incidentNoteInput.trim().slice(0, 80),
    });
  }

  function updateTrafficField(field: keyof TrafficModelConfig, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val)) {
      return;
    }
    onTrafficConfigChange({ ...trafficConfig, [field]: val });
  }

  function updateThresholdField(field: keyof CongestionThresholds, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val)) {
      return;
    }
    onThresholdsChange({ ...thresholds, [field]: val });
  }

  function updateClassSpeedField(field: keyof OsmClassSpeedDefaults, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val)) {
      return;
    }
    onClassSpeedDefaultsChange({
      ...classSpeedDefaults,
      [field]: Math.max(10, Math.min(130, val)),
    });
  }

  const osmLoaderBar = (
    <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              OpenStreetMap Road Network Loader (Leaflet)
            </h2>
            <DataSourceBadge kind="openstreetmap" size="xs" />
            {viewportCheck && (
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  viewportCheck.valid
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'font-semibold text-amber-700 dark:text-amber-400'
                }`}
              >
                Map area: {viewportCheck.widthKm.toFixed(2)} × {viewportCheck.heightKm.toFixed(2)} km
                {!viewportCheck.valid ? ' (zoom in to ≤ 4 × 4 km)' : ''}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Pan or zoom the OpenStreetMap map below to any urban area up to 4 km × 4 km and load
            major roads &amp; hospitals via Overpass (cached in IndexedDB), or generate the fallback
            SAMPLE city grid.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={osmLoading || !viewportBounds || (viewportCheck ? !viewportCheck.valid : false)}
            onClick={handleLoadAreaClick}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            {osmLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{osmLoading ? 'Loading OpenStreetMap...' : 'Load roads for this map area'}</span>
          </button>

          <button
            type="button"
            disabled={osmLoading}
            onClick={onUseSampleCity}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Grid className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Use sample city (SAMPLE)</span>
          </button>

          <button
            type="button"
            disabled={osmLoading || osmCacheCount === 0}
            onClick={onClearOsmCache}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap cursor-pointer"
          >
            <Database className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Clear cache ({osmCacheCount})</span>
          </button>
        </div>
      </div>

      {osmProgress && (
        <div className="flex items-center gap-2 rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
          <span>{osmProgress.message}</span>
        </div>
      )}

      {osmError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-900 dark:text-red-200"
        >
          <span>{osmError}</span>
          <button
            type="button"
            onClick={onUseSampleCity}
            className="rounded border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-red-800 dark:text-red-300 hover:bg-red-100/60 cursor-pointer shrink-0"
          >
            Use sample city (SAMPLE)
          </button>
        </div>
      )}
    </section>
  );

  if (!network || !snapshot) {
    return (
      <div className="space-y-5">
        {osmLoaderBar}

        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Select an Urban Area on OpenStreetMap (Default: Anna Nagar, Chennai)
            </span>
            <span className="font-mono text-[11px]">
              Tiles © OpenStreetMap contributors · No file upload required
            </span>
          </div>
          <TrafficMap
            network={null}
            snapshot={null}
            selectedEdgeIndex={null}
            onSelectEdge={() => {}}
            onViewportBoundsChange={handleBoundsUpdate}
          />
        </section>
      </div>
    );
  }

  const totalRoads = snapshot.roads.length;
  const thresholdsInvalid = thresholds.yellowMin <= 0 || thresholds.redMin <= thresholds.yellowMin;

  return (
    <div className="space-y-6">
      {osmLoaderBar}

      {/* Explicit SIMULATED traffic banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <DataSourceBadge kind="simulated" size="xs" />
              <GraphSourceStrip network={network} />
            </div>
            <div>
              <span className="font-semibold">SIMULATED traffic</span>
              <span className="mx-2 text-amber-700 dark:text-amber-400" aria-hidden="true">
                ·
              </span>
              <span>
                All road loads, congestion levels, BPR travel times, hotspots, and incident impacts
                are computed by a seeded simulation model — not live or real-time feeds.
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowSettings((prev) => !prev)}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/70 dark:border-amber-700/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-amber-100/50 dark:hover:bg-amber-900/40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
          {showSettings ? 'Hide Model & Threshold Settings' : 'Edit Model & Threshold Settings'}
        </button>
      </div>

      {/* Editable Traffic Model & Congestion Threshold Settings */}
      {showSettings && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Editable SIMULATED Traffic Model &amp; Congestion Thresholds
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Dataset: <strong className="text-slate-700 dark:text-slate-300">{HISTORICAL_DATASET_NAME}</strong>{' '}
                (4 weeks hourly). Formula:{' '}
                <code className="font-mono text-slate-700 dark:text-slate-300">
                  baseLoad = importance * dailyPattern * weekendFactor + seededNoise
                </code>
                . All assumptions are editable and immediately update the map, hotspots, peak
                hours, alerts, and self-tests.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onTrafficConfigChange({ ...DEFAULT_TRAFFIC_MODEL_CONFIG });
                onThresholdsChange({ ...DEFAULT_CONGESTION_THRESHOLDS });
                onClassSpeedDefaultsChange({ ...OSM_DEFAULT_SPEED_KMH });
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Defaults
            </button>
          </div>

          <div className="space-y-4">
            <div>
              <div className="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                Congestion Level Thresholds (Legend Boundaries)
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">
                    Green below / Yellow starts at
                  </span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1.95"
                    value={thresholds.yellowMin}
                    onChange={(e) => updateThresholdField('yellowMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">
                    Yellow up to / Red above
                  </span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="2.0"
                    value={thresholds.redMin}
                    onChange={(e) => updateThresholdField('redMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <div className="flex items-end pb-1.5 text-xs text-slate-600 dark:text-slate-400">
                  {thresholdsInvalid ? (
                    <span className="font-medium text-red-700 dark:text-red-400">
                      Require 0 &lt; yellow threshold &lt; red threshold.
                    </span>
                  ) : (
                    <span className="font-mono tabular-nums">
                      Green &lt; {thresholds.yellowMin.toFixed(2)} · Yellow{' '}
                      {thresholds.yellowMin.toFixed(2)}–{thresholds.redMin.toFixed(2)} · Red &gt;{' '}
                      {thresholds.redMin.toFixed(2)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800/80 pt-4">
              <div className="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                SIMULATED Load Model Assumptions
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">PRNG Seed</span>
                  <input
                    type="number"
                    step="1"
                    value={trafficConfig.seed}
                    onChange={(e) => updateTrafficField('seed', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Central importance</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="2.5"
                    value={trafficConfig.centralImportance}
                    onChange={(e) => updateTrafficField('centralImportance', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Outer importance</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="2.0"
                    value={trafficConfig.peripheralImportance}
                    onChange={(e) => updateTrafficField('peripheralImportance', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Base daily factor</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1.5"
                    value={trafficConfig.baseDailyFactor}
                    onChange={(e) => updateTrafficField('baseDailyFactor', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Weekend factor</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="1.5"
                    value={trafficConfig.weekendFactor}
                    onChange={(e) => updateTrafficField('weekendFactor', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Noise amplitude (±)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="0.5"
                    value={trafficConfig.noiseAmplitude}
                    onChange={(e) => updateTrafficField('noiseAmplitude', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">AM peak hour</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="23.5"
                    value={trafficConfig.morningPeakHour}
                    onChange={(e) => updateTrafficField('morningPeakHour', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">AM peak height</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="1.5"
                    value={trafficConfig.morningPeakHeight}
                    onChange={(e) => updateTrafficField('morningPeakHeight', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">PM peak hour</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="23.5"
                    value={trafficConfig.eveningPeakHour}
                    onChange={(e) => updateTrafficField('eveningPeakHour', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">PM peak height</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="1.5"
                    value={trafficConfig.eveningPeakHeight}
                    onChange={(e) => updateTrafficField('eveningPeakHeight', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block text-slate-600 dark:text-slate-400">Peak spread (hrs)</span>
                  <input
                    type="number"
                    step="0.25"
                    min="0.5"
                    max="6"
                    value={trafficConfig.peakSpreadHours}
                    onChange={(e) => updateTrafficField('peakSpreadHours', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </div>
            </div>

            <div className="border-t border-slate-100 dark:border-slate-800/80 pt-4">
              <div className="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                Default Road-Class Speeds (km/h when OpenStreetMap maxspeed tag is absent)
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {(['trunk', 'primary', 'secondary', 'tertiary'] as const).map((roadClass) => (
                  <label key={roadClass} className="space-y-1 text-xs">
                    <span className="block capitalize text-slate-600 dark:text-slate-400">
                      {roadClass} (km/h)
                    </span>
                    <input
                      type="number"
                      step="5"
                      min="10"
                      max="130"
                      value={classSpeedDefaults[roadClass]}
                      onChange={(e) => updateClassSpeedField(roadClass, e.target.value)}
                      className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Main 2-column Interactive Map Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Map + Legend + Clock Slider */}
        <div className="space-y-5 lg:col-span-8">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                SIMULATED Congestion Map
              </h2>
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                <span>
                  {DAY_NAMES[dayOfWeek]} {formatClock(timeOfDayMinutes)}
                </span>
                <span aria-hidden="true">·</span>
                <span>Mean load {snapshot.avgEffectiveLoad.toFixed(2)}</span>
                <span aria-hidden="true">·</span>
                <span>Click any road to edit incident</span>
              </div>
            </div>

            <TrafficMap
              network={network}
              snapshot={snapshot}
              selectedEdgeIndex={effectiveSelectedIndex}
              onSelectEdge={handleSelectRoad}
              onViewportBoundsChange={handleBoundsUpdate}
            />

            {/* Congestion Legend with Exact Active & Editable Thresholds + Seed */}
            <div className="space-y-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-5">
                  <div className="flex items-center gap-2">
                    <span className="inline-block h-2.5 w-5 rounded-xs bg-emerald-600" aria-hidden="true" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Green</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      &lt; {thresholds.yellowMin.toFixed(2)} ({snapshot.levelCounts.green}/{totalRoads})
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="inline-block h-2.5 w-5 rounded-xs bg-amber-600" aria-hidden="true" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Yellow</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {thresholds.yellowMin.toFixed(2)}–{thresholds.redMin.toFixed(2)} (
                      {snapshot.levelCounts.yellow}/{totalRoads})
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="inline-block h-2.5 w-5 rounded-xs bg-red-600" aria-hidden="true" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Red</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      &gt; {thresholds.redMin.toFixed(2)} ({snapshot.levelCounts.red}/{totalRoads})
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className="inline-block h-0 w-5 border-t-2 border-dashed border-slate-600"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Closed</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      ({snapshot.levelCounts.closed})
                    </span>
                  </div>
                </div>

                <div className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  Daily factor {snapshot.dailyFactor.toFixed(2)} · Day mult{' '}
                  {snapshot.weekendMultiplier.toFixed(2)}x
                </div>
              </div>

              {/* Quick Inline Editable Thresholds & PRNG Seed */}
              <div className="flex flex-wrap items-center gap-4 rounded-md bg-slate-50 dark:bg-slate-800/60 px-3 py-2">
                <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Yellow ≥</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.05"
                    max="1.95"
                    aria-label="Yellow threshold minimum load"
                    value={thresholds.yellowMin}
                    onChange={(e) => updateThresholdField('yellowMin', e.target.value)}
                    className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Red &gt;</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    max="2.0"
                    aria-label="Red threshold minimum load"
                    value={thresholds.redMin}
                    onChange={(e) => updateThresholdField('redMin', e.target.value)}
                    className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 focus:outline-none"
                  />
                </label>

                <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <span className="font-medium">Seed</span>
                  <input
                    type="number"
                    step="1"
                    aria-label="Traffic simulation PRNG seed"
                    value={trafficConfig.seed}
                    onChange={(e) => updateTrafficField('seed', e.target.value)}
                    className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 focus:outline-none"
                  />
                </label>

                <span className="ml-auto text-[11px] text-slate-500 dark:text-slate-400">
                  {HISTORICAL_DATASET_NAME}
                </span>
              </div>
            </div>
          </div>

          {/* Clock Sliders (Hour of Day + Weekday) */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Clock className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <span>SIMULATED Clock</span>
              </div>
              <div className="flex items-center gap-2 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                <span>{DAY_NAMES[dayOfWeek]}</span>
                <span className="text-slate-400 dark:text-slate-500" aria-hidden="true">
                  ·
                </span>
                <span>{formatClock(timeOfDayMinutes)}</span>
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                  ({snapshot.isWeekend ? `Weekend ${trafficConfig.weekendFactor}x` : 'Weekday 1.0x'})
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                <label htmlFor="clock-hour-slider" className="font-medium">
                  Hour of Day (15-min steps)
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { label: '03:00 Off-Peak', min: 180 },
                    { label: '08:30 AM Peak', min: 510 },
                    { label: '13:00 Midday', min: 780 },
                    { label: '17:30 PM Peak', min: 1050 },
                  ].map((preset) => (
                    <button
                      key={preset.min}
                      type="button"
                      onClick={() => onTimeChange(preset.min)}
                      className={`rounded px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        timeOfDayMinutes === preset.min
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <input
                id="clock-hour-slider"
                type="range"
                min={0}
                max={1425}
                step={15}
                value={timeOfDayMinutes}
                onChange={(e) => onTimeChange(Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-blue-700"
              />

              <div className="flex justify-between font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:45</span>
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-100 dark:border-slate-800/80 pt-3">
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                <label htmlFor="clock-weekday-slider" className="font-medium">
                  Weekday Slider
                </label>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {DAY_NAMES[dayOfWeek]} ({snapshot.isWeekend ? 'Weekend' : 'Weekday'})
                </span>
              </div>
              <input
                id="clock-weekday-slider"
                type="range"
                min={0}
                max={6}
                step={1}
                value={dayOfWeek}
                onChange={(e) => onDayChange(Number(e.target.value) as DayOfWeek)}
                className="h-2 w-full cursor-pointer accent-blue-700"
              />
              <div className="grid grid-cols-7 gap-1.5">
                {SHORT_DAY_NAMES.map((dayLabel, idx) => {
                  const d = idx as DayOfWeek;
                  const active = dayOfWeek === d;
                  return (
                    <button
                      key={dayLabel}
                      type="button"
                      onClick={() => onDayChange(d)}
                      className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-blue-700 text-white'
                          : 'border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      {dayLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Congestion Alerts (Roads Above Red Threshold) */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`h-4 w-4 ${
                    redAlerts.length > 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                  aria-hidden="true"
                />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Congestion Alerts — Roads Above Red Threshold (&gt; {thresholds.redMin.toFixed(2)})
                </h2>
              </div>
              <span
                className={`rounded px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                  redAlerts.length > 0
                    ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300'
                    : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                }`}
              >
                {redAlerts.length} alert{redAlerts.length === 1 ? '' : 's'}
              </span>
            </div>

            {redAlerts.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                No roads currently exceed the red threshold ({thresholds.redMin.toFixed(2)}) at{' '}
                {DAY_NAMES[dayOfWeek]} {formatClock(timeOfDayMinutes)}. Move the hour slider to
                morning (08:30) or evening (17:30) peak, or lower the red threshold, to inspect
                severe congestion alerts.
              </p>
            ) : (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 max-h-56 overflow-y-auto pr-1">
                {redAlerts.map((road) => {
                  const isSelected = effectiveSelectedIndex === road.edgeIndex;
                  const excess = (road.effectiveLoad ?? 0) - thresholds.redMin;
                  return (
                    <li key={road.edgeIndex}>
                      <button
                        type="button"
                        onClick={() => handleSelectRoad(road.edgeIndex)}
                        className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40'
                            : 'border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/25 hover:bg-red-100/70 dark:hover:bg-red-950/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-900 dark:text-slate-100">
                            #{road.edgeIndex}: {road.a} ↔ {road.b}
                          </div>
                          <div className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                            {road.effectiveTravelTimeMin.toFixed(2)} min (base{' '}
                            {road.freeFlowMin.toFixed(2)} min)
                            {road.hasIncident ? ' · Incident' : ''}
                          </div>
                        </div>
                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className="font-semibold text-red-700 dark:text-red-400">
                            {(road.effectiveLoad ?? 0).toFixed(2)}
                          </div>
                          <div className="text-[10px] text-red-600 dark:text-red-400">
                            +{excess.toFixed(2)} over red
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Right Column: Top 5 Hotspots + Incident Editor + What Changed */}
        <div className="space-y-5 lg:col-span-4">
          {/* Top 5 Hotspots */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div className="flex items-center gap-2">
                <Flame className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Top 5 Hotspots (SIMULATED)
                </h2>
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">By severity / load</span>
            </div>

            {snapshot.hotspots.length === 0 ? (
              <p className="py-4 text-xs text-slate-500 dark:text-slate-400">No roads available in loaded network.</p>
            ) : (
              <ol className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {snapshot.hotspots.map((road, rank) => {
                  const isSelected = effectiveSelectedIndex === road.edgeIndex;
                  return (
                    <li key={road.edgeIndex}>
                      <button
                        type="button"
                        onClick={() => handleSelectRoad(road.edgeIndex)}
                        className={`flex w-full items-center justify-between gap-3 py-2.5 px-2 text-left transition-colors rounded cursor-pointer ${
                          isSelected ? 'bg-blue-50 dark:bg-blue-950/50' : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold tabular-nums text-slate-400 dark:text-slate-500">
                              0{rank + 1}
                            </span>
                            <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {road.a} ↔ {road.b}
                            </span>
                          </div>
                          <div className="mt-0.5 pl-6 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                            Road #{road.edgeIndex} · {road.km.toFixed(2)} km ·{' '}
                            {road.effectiveLevel === 'closed'
                              ? 'Impassable'
                              : `${road.effectiveTravelTimeMin.toFixed(2)} min`}
                            {road.hasIncident ? ' · Incident' : ''}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div
                            className={`font-mono text-xs font-semibold tabular-nums ${LEVEL_TEXT_CLASS[road.effectiveLevel]}`}
                          >
                            {road.effectiveLevel === 'closed'
                              ? 'CLOSED'
                              : (road.effectiveLoad ?? 0).toFixed(2)}
                          </div>
                          <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span
                              className={`inline-block h-1.5 w-3 rounded-xs ${LEVEL_SWATCH_CLASS[road.effectiveLevel]}`}
                              aria-hidden="true"
                            />
                            <span>{LEVEL_SHORT_LABEL[road.effectiveLevel]}</span>
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          {/* Peak Hours Summary (computed dynamically for selected day) */}
          {peakSummary && (
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Peak Hours ({DAY_NAMES[dayOfWeek]}, SIMULATED)
                  </h2>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400">Click to jump</span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => onTimeChange(peakSummary.morningPeak.hour * 60)}
                  className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-2 text-left hover:border-blue-500 cursor-pointer"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">AM Peak</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {peakSummary.morningPeak.label}
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-amber-700 dark:text-amber-400">
                    mean {peakSummary.morningPeak.meanLoad.toFixed(2)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onTimeChange(peakSummary.eveningPeak.hour * 60)}
                  className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-2 text-left hover:border-blue-500 cursor-pointer"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">PM Peak</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {peakSummary.eveningPeak.label}
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-red-700 dark:text-red-400">
                    mean {peakSummary.eveningPeak.meanLoad.toFixed(2)}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onTimeChange(peakSummary.quietestHour.hour * 60)}
                  className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-2 text-left hover:border-blue-500 cursor-pointer"
                >
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Quietest</div>
                  <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {peakSummary.quietestHour.label}
                  </div>
                  <div className="font-mono text-[11px] tabular-nums text-emerald-700 dark:text-emerald-400">
                    mean {peakSummary.quietestHour.meanLoad.toFixed(2)}
                  </div>
                </button>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Busiest hours ranked by network mean load
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {peakSummary.topPeakHours.map((entry, idx) => (
                    <button
                      key={entry.hour}
                      type="button"
                      onClick={() => onTimeChange(entry.hour * 60)}
                      className="flex items-center justify-between rounded border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                    >
                      <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                        #{idx + 1} {entry.label}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                        {entry.meanLoad.toFixed(2)} ({entry.redRoadCount} red)
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Incident Editor */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Incident Editor (SIMULATED)
              </h2>
              {incidents.size > 0 && (
                <button
                  type="button"
                  onClick={onClearAllIncidents}
                  className="text-xs font-medium text-red-700 dark:text-red-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Clear All ({incidents.size})
                </button>
              )}
            </div>

            <div className="space-y-3">
              <GraphPlaceSearchInput
                id="traffic-map-place-search"
                label="Find Road by Place Search"
                network={network}
                placeholder="Search a place to snap to nearest road junction (≤ 300 m)..."
                onSnapNode={(nodeId) => {
                  const connectedRoad = network.undirectedEdges.find(
                    (e) => e.a === nodeId || e.b === nodeId,
                  );
                  if (connectedRoad) {
                    handleSelectRoad(connectedRoad.index);
                  }
                }}
              />

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">Selected Road</span>
                <select
                  value={effectiveSelectedIndex ?? ''}
                  onChange={(e) => handleSelectRoad(Number(e.target.value))}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                >
                  {snapshot.roads.map((road) => (
                    <option key={road.edgeIndex} value={road.edgeIndex}>
                      #{road.edgeIndex}: {road.a} ↔ {road.b} ({road.km.toFixed(2)} km)
                      {road.hasIncident ? ' [INCIDENT]' : ''}
                    </option>
                  ))}
                </select>
              </label>

              {selectedRoad && (
                <div className="rounded-md bg-slate-50 dark:bg-slate-800/60 p-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 space-y-1">
                  <div>
                    Baseline SIMULATED load: <strong>{selectedRoad.baseLoad.toFixed(2)}</strong> (
                    {LEVEL_SHORT_LABEL[selectedRoad.baseLevel]}) ·{' '}
                    {selectedRoad.baseTravelTimeMin.toFixed(2)} min
                  </div>
                  <div>
                    Current effective:{' '}
                    <strong className={LEVEL_TEXT_CLASS[selectedRoad.effectiveLevel]}>
                      {selectedRoad.effectiveLevel === 'closed'
                        ? 'CLOSED'
                        : `${(selectedRoad.effectiveLoad ?? 0).toFixed(2)} (${LEVEL_SHORT_LABEL[selectedRoad.effectiveLevel]})`}
                    </strong>
                    {selectedRoad.effectiveLevel !== 'closed'
                      ? ` · ${selectedRoad.effectiveTravelTimeMin.toFixed(2)} min`
                      : ''}
                  </div>
                </div>
              )}

              {/* Mode toggle: Set Load vs Close Road */}
              <div className="grid grid-cols-2 gap-1.5 rounded-md bg-slate-100 dark:bg-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setIncidentMode('load')}
                  className={`rounded py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    incidentMode === 'load'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Set Custom Load
                </button>
                <button
                  type="button"
                  onClick={() => setIncidentMode('closed')}
                  className={`rounded py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    incidentMode === 'closed'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Close Road
                </button>
              </div>

              {incidentMode === 'load' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="incident-load-range" className="font-medium text-slate-700 dark:text-slate-300">
                      SIMULATED Load Override (0.00 – 2.00)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="2"
                      value={incidentLoadInput}
                      onChange={(e) => setIncidentLoadInput(Number(e.target.value))}
                      className="w-20 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <input
                    id="incident-load-range"
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={Math.min(2, Math.max(0, incidentLoadInput))}
                    onChange={(e) => setIncidentLoadInput(Number(e.target.value))}
                    className="h-2 w-full cursor-pointer accent-blue-700"
                  />
                </div>
              )}

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">Incident Note (optional)</span>
                <input
                  type="text"
                  maxLength={80}
                  placeholder="e.g., Construction lane closure"
                  value={incidentNoteInput}
                  onChange={(e) => setIncidentNoteInput(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                />
              </label>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleApplyIncident}
                  disabled={effectiveSelectedIndex === null}
                  className="flex-1 rounded-md bg-blue-700 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                >
                  {incidentMode === 'closed' ? 'Close Selected Road' : 'Apply Custom Load'}
                </button>
                {selectedRoad?.hasIncident && (
                  <button
                    type="button"
                    onClick={() => onRemoveIncident(selectedRoad.edgeIndex)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                    title="Remove incident on selected road"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Revert
                  </button>
                )}
              </div>
            </div>

            {/* Show What Changed */}
            <div className="border-t border-slate-100 dark:border-slate-800/80 pt-4 space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">What Changed</h3>
                <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {snapshot.incidentChanges.length} active incident(s)
                </span>
              </div>

              {snapshot.incidentChanges.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No incidents applied. Select a road above to override its SIMULATED load or close
                  it and inspect exact before-vs-after deltas.
                </p>
              ) : (
                <div className="space-y-3">
                  {/* Network-wide computed deltas */}
                  <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3 font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-300 space-y-1">
                    <div className="font-sans text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Network-Wide Impact (SIMULATED)
                    </div>
                    <div>
                      Mean open-road load: {snapshot.avgBaseLoad.toFixed(3)} →{' '}
                      {snapshot.avgEffectiveLoad.toFixed(3)} ({formatSigned(snapshot.avgLoadDelta, 3)})
                    </div>
                    <div>
                      Road counts: Green {formatSignedInt(snapshot.levelCountDeltas.green)} · Yellow{' '}
                      {formatSignedInt(snapshot.levelCountDeltas.yellow)} · Red{' '}
                      {formatSignedInt(snapshot.levelCountDeltas.red)} · Closed{' '}
                      {formatSignedInt(snapshot.levelCountDeltas.closed)}
                    </div>
                  </div>

                  {/* Per-road incident changes */}
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {snapshot.incidentChanges.map((change) => (
                      <li key={change.edgeIndex} className="py-2.5 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => handleSelectRoad(change.edgeIndex)}
                            className="truncate font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-700 dark:hover:text-blue-400 cursor-pointer"
                          >
                            #{change.edgeIndex}: {change.a} ↔ {change.b}
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveIncident(change.edgeIndex)}
                            className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                          >
                            Revert
                          </button>
                        </div>

                        {change.note && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 break-words">
                            Note: {change.note}
                          </div>
                        )}

                        <div className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                          {change.mode === 'closed' ? (
                            <span>
                              Load {change.baseLoad.toFixed(2)} ({LEVEL_SHORT_LABEL[change.baseLevel]})
                              → <strong className="text-slate-900 dark:text-slate-100">CLOSED</strong> (was{' '}
                              {change.baseTravelTimeMin.toFixed(2)} min, now impassable)
                            </span>
                          ) : (
                            <span>
                              Load {change.baseLoad.toFixed(2)} →{' '}
                              <strong className={LEVEL_TEXT_CLASS[change.effectiveLevel]}>
                                {(change.effectiveLoad ?? 0).toFixed(2)}
                              </strong>{' '}
                              ({formatSigned(change.loadDelta ?? 0, 2)}) · Level{' '}
                              {LEVEL_SHORT_LABEL[change.baseLevel]} →{' '}
                              {LEVEL_SHORT_LABEL[change.effectiveLevel]} · Time{' '}
                              {change.baseTravelTimeMin.toFixed(2)} →{' '}
                              {change.effectiveTravelTimeMin.toFixed(2)} min (
                              {formatSigned(change.travelTimeDeltaMin, 2)} min)
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
