import { Bus, Clock, Database, Map as MapIcon, Radio } from 'lucide-react';
import type { BusRouteDefinition, RoadNetwork, TrainedPredictionModel } from '../engine';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';

interface DataSourcesPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  transitRoutes: BusRouteDefinition[];
  osmCacheCount: number;
}

export default function DataSourcesPage({
  network,
  trainedModel,
  transitRoutes,
  osmCacheCount,
}: DataSourcesPageProps) {
  const sampleRouteCount = transitRoutes.filter((r) => r.isSample).length;
  const officialRouteCount = transitRoutes.filter((r) => r.isOfficial).length;

  const sources = [
    {
      key: 'road-network',
      name: 'Road Network',
      statusLabel: 'OpenStreetMap',
      statusClass:
        'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300',
      Icon: MapIcon,
      origin: 'OpenStreetMap Overpass API (major roads and hospitals) via Leaflet map area, with SAMPLE city grid fallback',
      usage:
        'Provides junction coordinates, Haversine edge lengths, posted or default road speeds, and hospital locations for all three core modules.',
      runtimeState: network
        ? `Loaded: ${network.counts.nodes.toLocaleString()} junctions, ${network.counts.undirectedEdges.toLocaleString()} two-way roads, ${network.counts.hospitals.toLocaleString()} hospitals · IndexedDB cached areas: ${osmCacheCount}`
        : `No road network loaded yet · IndexedDB cached areas: ${osmCacheCount}`,
    },
    {
      key: 'traffic-history',
      name: 'Traffic History',
      statusLabel: 'SIMULATED',
      statusClass:
        'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-300',
      Icon: Clock,
      origin: 'Deterministic BPR congestion model and seeded 4-week hourly time-series generator',
      usage:
        'Supplies historical and simulated road loads for AI-Based Traffic Management, Random Forest chronological training/testing, scenarios, and routing.',
      runtimeState: trainedModel
        ? `Active dataset: ${trainedModel.evaluation.trainSamplesTotal.toLocaleString()} training samples (${trainedModel.evaluation.trainDaysLabel}) and ${trainedModel.evaluation.testSamplesTotal.toLocaleString()} test samples (${trainedModel.evaluation.testDaysLabel})`
        : 'Load a road network to generate the simulated historical time series and train the model.',
    },
    {
      key: 'bus-routes',
      name: 'Bus Routes',
      statusLabel: 'SAMPLE',
      statusClass:
        'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-900 dark:text-sky-300',
      Icon: Bus,
      origin: 'Graph-derived sample transit corridors with Firestore official route and proposal storage',
      usage:
        'Evaluates headway feasibility, fleet sizing, stop arrival delays, and operator route modification proposals in Smart Public Transport Optimization.',
      runtimeState:
        transitRoutes.length > 0
          ? `Active routes: ${transitRoutes.length} total (${sampleRouteCount} sample, ${officialRouteCount} Firestore official)`
          : 'Load a road network to generate sample bus routes on the active graph.',
    },
    {
      key: 'live-feed',
      name: 'Live Feed',
      statusLabel: 'FUTURE WORK',
      statusClass:
        'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
      Icon: Radio,
      origin: 'External municipal traffic sensors, loop detectors, probe vehicles, and GTFS-RT streams',
      usage:
        'Not connected in the current platform. All core traffic calculations rely strictly on historical or simulated data.',
      runtimeState: 'Status: Not implemented (deferred to future work).',
    },
  ];

  return (
    <div className="space-y-6">
      <section className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <DataSourceBadge kind="historical" size="xs" />
          <DataSourceBadge kind="simulated" size="xs" />
          <GraphSourceStrip network={network} />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Data Sources &amp; Status
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          All traffic in this platform comes from historical or simulated data. No live or
          real-time traffic feeds are connected to the core routing, prediction, transit, or
          emergency modules.
        </p>
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <Database className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
            <span>Registered Data Sources</span>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Runtime counts computed directly from loaded state
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
              <tr>
                <th className="px-5 py-3 font-semibold">Data Source</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Source Description</th>
                <th className="px-5 py-3 font-semibold">Current Session State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {sources.map((src) => {
                const Icon = src.Icon;
                return (
                  <tr key={src.key} className="align-top">
                    <td className="px-5 py-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Icon className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
                        <span>{src.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-semibold ${src.statusClass}`}
                      >
                        {src.statusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-4 space-y-1 text-slate-700 dark:text-slate-300">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{src.origin}</div>
                      <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{src.usage}</p>
                    </td>
                    <td className="px-5 py-4 font-mono text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      {src.runtimeState}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300 space-y-1.5">
        <div className="font-semibold text-slate-900 dark:text-slate-100">
          Data Provenance Policy
        </div>
        <p>
          Road networks come from <strong>OpenStreetMap</strong> (cached locally in IndexedDB) or
          the built-in <strong>SAMPLE</strong> city fallback grid. All traffic loads, predictions,
          route comparisons, transit metrics, and emergency routes are strictly{' '}
          <strong>SIMULATED</strong> or <strong>HISTORICAL</strong> — no live traffic feeds are
          connected.
        </p>
      </section>
    </div>
  );
}
