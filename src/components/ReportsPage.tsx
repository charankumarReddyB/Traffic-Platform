import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  FlaskConical,
  Info,
  Play,
  Printer,
  Square,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildPredictionErrorReport,
  computeDefaultRouteComparisonForReport,
  computeSavedScenarioReports,
  computeTransitFleetReport,
  computeTripHistorySummary,
  DAY_NAMES,
  DEFAULT_EXPERIMENT_CONFIG,
  DEFAULT_ROUTING_EVAL_CONFIG,
  runPairedRoutingEvaluationAsync,
  runPartialStaleExperimentAsync,
  type AmbulanceBypassAssumptions,
  type AmbulanceTripRecord,
  type BprCostConfig,
  type BusRouteDefinition,
  type CongestionThresholds,
  type DayOfWeek,
  type PairedRoutingEvaluationResult,
  type PartialStaleExperimentResult,
  type RoadIncident,
  type RoadNetwork,
  type RouteComparisonResult,
  type ScenarioDefinition,
  type TrafficModelConfig,
  type TrainedPredictionModel,
  type TransitAssumptions,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';

interface ReportsPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  latestRouteComparison: RouteComparisonResult | null;
  savedScenarios: ScenarioDefinition[];
  latestRoutingEvalResult: PairedRoutingEvaluationResult | null;
  latestExperimentResult: PartialStaleExperimentResult | null;
  transitRoutes: BusRouteDefinition[];
  transitAssumptions: TransitAssumptions;
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions;
  ambulanceTripHistory: AmbulanceTripRecord[];
  canViewTripHistory: boolean;
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  timeOfDayMinutes: number;
  dayOfWeek: DayOfWeek;
  incidents: ReadonlyMap<number, RoadIncident>;
  onRoutingEvalComputed: (result: PairedRoutingEvaluationResult) => void;
  onExperimentResultComputed: (result: PartialStaleExperimentResult) => void;
  onNavigateTab: (tab: 'compare' | 'scenarios' | 'transit') => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

function formatClock(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatMaybeNum(value: number | null, digits = 2, suffix = ''): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  return `${value.toFixed(digits)}${suffix}`;
}

function formatSignedMin(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const sign = value > 0.005 ? '+' : '';
  return `${sign}${value.toFixed(2)} min`;
}

function formatCiSec(mean: number, low: number, high: number, signed = false): string {
  const prefix = signed && mean > 0.005 ? '+' : '';
  return `${prefix}${mean.toFixed(1)} s [${low.toFixed(1)}, ${high.toFixed(1)}]`;
}

function formatCiMin(mean: number, low: number, high: number, signed = false): string {
  const prefix = signed && mean > 0.0005 ? '+' : '';
  return `${prefix}${mean.toFixed(3)} min [${low.toFixed(3)}, ${high.toFixed(3)}]`;
}

export default function ReportsPage({
  network,
  trainedModel,
  latestRouteComparison,
  savedScenarios,
  latestRoutingEvalResult,
  latestExperimentResult,
  transitRoutes,
  transitAssumptions,
  ambulanceBypassAssumptions,
  ambulanceTripHistory,
  canViewTripHistory,
  trafficConfig,
  bprConfig,
  thresholds,
  timeOfDayMinutes,
  dayOfWeek,
  incidents,
  onRoutingEvalComputed,
  onExperimentResultComputed,
  onNavigateTab,
  onLoadFromMapArea,
  onUseSampleCity,
}: ReportsPageProps) {
  const [runningRoutingEval, setRunningRoutingEval] = useState(false);
  const [routingProgress, setRoutingProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: DEFAULT_ROUTING_EVAL_CONFIG.trials,
  });
  const cancelRoutingRef = useRef(false);

  const [runningExperiment, setRunningExperiment] = useState(false);
  const [expProgress, setExpProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: DEFAULT_EXPERIMENT_CONFIG.trials,
  });
  const cancelExpRef = useRef(false);

  // 1. Prediction Errors (computed directly from trainedModel)
  const predictionErrorRows = useMemo(
    () => buildPredictionErrorReport(trainedModel),
    [trainedModel],
  );

  // 2. Route Comparisons (uses latest user comparison if matching current network, else computes live)
  const activeRouteComparison = useMemo(() => {
    if (
      latestRouteComparison &&
      network &&
      network.nodes.has(latestRouteComparison.originId) &&
      network.nodes.has(latestRouteComparison.destinationId)
    ) {
      return latestRouteComparison;
    }
    return computeDefaultRouteComparisonForReport(
      network,
      trainedModel,
      trafficConfig,
      bprConfig,
      incidents,
      timeOfDayMinutes,
      dayOfWeek,
    );
  }, [
    latestRouteComparison,
    network,
    trainedModel,
    trafficConfig,
    bprConfig,
    incidents,
    timeOfDayMinutes,
    dayOfWeek,
  ]);

  const routeComparisonChartData = useMemo(() => {
    if (!activeRouteComparison) return [];
    return activeRouteComparison.routes.map((r) => ({
      name:
        r.id === 'shortest-distance'
          ? 'Shortest Dist.'
          : r.id === 'fastest-current'
            ? 'Fastest Current'
            : 'Fastest Predicted',
      estimatedMin:
        r.scoredMinutes !== null && Number.isFinite(r.scoredMinutes)
          ? Number(r.scoredMinutes.toFixed(2))
          : 0,
      aStarExpanded: r.aStarNodesExpanded ?? 0,
      dijkstraExpanded: r.dijkstraNodesExpanded ?? 0,
    }));
  }, [activeRouteComparison]);

  // 3. Scenarios (computed live from savedScenarios)
  const evaluatedScenarios = useMemo(
    () =>
      computeSavedScenarioReports(
        network,
        savedScenarios,
        transitRoutes,
        trainedModel,
        trafficConfig,
        bprConfig,
        thresholds,
        transitAssumptions,
        ambulanceBypassAssumptions,
      ),
    [
      network,
      savedScenarios,
      transitRoutes,
      trainedModel,
      trafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    ],
  );

  // 4A. Paired Routing Evaluation chart data (computed directly from latestRoutingEvalResult)
  const routingEvalChartData = useMemo(() => {
    if (!latestRoutingEvalResult) return [];
    return latestRoutingEvalResult.methods.map((m) => ({
      method: m.label,
      meanMin: Number(m.meanMinutes.mean.toFixed(3)),
    }));
  }, [latestRoutingEvalResult]);

  // 4B. Partial-Information Study chart data (computed directly from latestExperimentResult)
  const experimentChartData = useMemo(() => {
    if (!latestExperimentResult) return [];
    return latestExperimentResult.summaryByK.map((row) => ({
      kLabel: row.k === 'all' ? `All (${row.effectiveK})` : `K=${row.effectiveK}`,
      busiestRegretSec: Number(row.busiestMeanRegretSec.mean.toFixed(2)),
      randomRegretSec: Number(row.randomMeanRegretSec.mean.toFixed(2)),
    }));
  }, [latestExperimentResult]);

  // 5. Bus Fleet Checks (computed live for every route in transitRoutes)
  const busFleetEvaluations = useMemo(
    () =>
      computeTransitFleetReport(
        network,
        transitRoutes,
        trafficConfig,
        bprConfig,
        thresholds,
        transitAssumptions,
        timeOfDayMinutes,
        dayOfWeek,
        incidents,
      ),
    [
      network,
      transitRoutes,
      trafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      timeOfDayMinutes,
      dayOfWeek,
      incidents,
    ],
  );

  const busFleetChartData = useMemo(
    () =>
      busFleetEvaluations.map((ev) => ({
        routeName: ev.route.name,
        freeFlowMin: Number(ev.freeFlowTripTimeMin.toFixed(2)),
        simulatedMin: Number.isFinite(ev.expectedTripTimeMin)
          ? Number(ev.expectedTripTimeMin.toFixed(2))
          : 0,
        busesNeeded: ev.fleetCheck ? ev.fleetCheck.busesNeeded : 0,
        assignedFleet: ev.fleetCheck ? ev.fleetCheck.assignedFleetBuses : 0,
      })),
    [busFleetEvaluations],
  );

  // 6. Ambulance Trip History (computed directly from recorded trips)
  const tripSummary = useMemo(
    () => computeTripHistorySummary(ambulanceTripHistory),
    [ambulanceTripHistory],
  );

  const tripSeverityChartData = useMemo(
    () =>
      tripSummary.bySeverity.map((row) => ({
        severity: row.label,
        completed: row.completedCount,
        cancelled: row.cancelledCount,
        avgEtaMin: row.avgPlannedEtaMin !== null ? Number(row.avgPlannedEtaMin.toFixed(2)) : 0,
      })),
    [tripSummary],
  );

  async function handleRunRoutingEvalFromReports() {
    if (!network || !trainedModel || runningRoutingEval) return;
    cancelRoutingRef.current = false;
    setRunningRoutingEval(true);
    setRoutingProgress({ done: 0, total: DEFAULT_ROUTING_EVAL_CONFIG.trials });
    try {
      const res = await runPairedRoutingEvaluationAsync(
        network,
        trainedModel,
        DEFAULT_ROUTING_EVAL_CONFIG,
        trafficConfig,
        bprConfig,
        (done, total) => setRoutingProgress({ done, total }),
        () => cancelRoutingRef.current,
      );
      if (res) {
        onRoutingEvalComputed(res);
      }
    } finally {
      setRunningRoutingEval(false);
    }
  }

  async function handleRunExperimentFromReports() {
    if (!network || runningExperiment) return;
    cancelExpRef.current = false;
    setRunningExperiment(true);
    setExpProgress({ done: 0, total: DEFAULT_EXPERIMENT_CONFIG.trials });
    try {
      const res = await runPartialStaleExperimentAsync(
        network,
        DEFAULT_EXPERIMENT_CONFIG,
        trafficConfig,
        bprConfig,
        (done, total) => setExpProgress({ done, total }),
        () => cancelExpRef.current,
      );
      if (res) {
        onExperimentResultComputed(res);
      }
    } finally {
      setRunningExperiment(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Header & SIMULATED banner + Export Printable Page */}
      <section className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <DataSourceBadge kind="simulated" size="xs" />
            <GraphSourceStrip network={network} />
            <span>Every table and chart below is built strictly from computed SIMULATED engine results</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Clock {formatClock(timeOfDayMinutes)} ({DAY_NAMES[dayOfWeek]})
            </span>
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="print:hidden inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            Export Printable Page
          </button>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Computed Reports
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Consolidated evidence across prediction error evaluation, route comparison, saved
          before-and-after scenarios, the 150-trip paired routing evaluation, the partial-and-stale
          information Monte Carlo study, sample bus fleet checks, and logged ambulance trips. Every
          number is computed dynamically from the loaded road graph with zero hard-coded values.
        </p>
      </section>

      {/* Explicit Data Scope & Boundary Card */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
            <Info className="h-4 w-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <span>Reporting Scope &amp; Data Provenance</span>
          </div>
          <div className="flex items-center gap-1.5">
            <DataSourceBadge kind="simulated" size="xs" />
            <DataSourceBadge kind="historical" size="xs" />
            <DataSourceBadge kind="openstreetmap" size="xs" />
          </div>
        </div>
        <ul className="grid grid-cols-1 gap-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400 md:grid-cols-2">
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Road graph source:</strong>{' '}
            All charts and tables compute directly from the active OpenStreetMap Overpass road graph
            or the fallback SAMPLE city grid.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Our engine&apos;s traffic is simulated:</strong>{' '}
            Every chart and table below reflects our seeded SIMULATED BPR traffic model — no live or
            real-time traffic feeds are connected.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">
              AI model trained on simulated data:
            </strong>{' '}
            Section 1 evaluates our in-browser Random Forest trained strictly on synthetic Weeks 1–3
            simulated history and tested chronologically on Week 4.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Signals are never controlled:</strong>{' '}
            Emergency dispatch and Section 6 trip logs are recommendation only; traffic signals are
            never controlled or preempted.
          </li>
        </ul>
      </section>

      {!network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
          <BarChart3 className="mx-auto h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Load a Road Network to Compute Network Reports
          </h2>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Prediction errors, route comparisons, scenario evaluations, Monte Carlo experiments, and
            bus fleet checks are computed on demand once a road network is loaded from Traffic Map
            (OpenStreetMap) or the fallback SAMPLE city grid. Recorded trip history (for authorized
            accounts) is shown at the bottom.
          </p>
          <LoadNetworkActionButtons
            onLoadFromMapArea={onLoadFromMapArea}
            onUseSampleCity={onUseSampleCity}
          />
        </section>
      )}

      {/* 1. Prediction Errors */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                1. Prediction Errors (Trained on SIMULATED Data)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Time-ordered split: trained on Weeks 1–3, evaluated on held-out Week 4 without
                shuffling.
              </p>
            </div>
            {trainedModel && (
              <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                {trainedModel.evaluation.testSamplesTotal.toLocaleString()} test points
              </span>
            )}
          </div>

          {!trainedModel ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No trained prediction model is currently available for this network.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7 space-y-3">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                        <th className="py-2 pr-3 font-medium">Model</th>
                        <th className="py-2 px-3 text-right font-medium">Week 4 MAE</th>
                        <th className="py-2 px-3 text-right font-medium">Week 4 RMSE</th>
                        <th className="py-2 pl-3 text-right font-medium">Test Samples</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                      {predictionErrorRows.map((row) => (
                        <tr key={row.modelKey}>
                          <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                            {row.label}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-800 dark:text-slate-200">
                            {row.mae.toFixed(4)}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-800 dark:text-slate-200">
                            {row.rmse.toFixed(4)}
                          </td>
                          <td className="py-2.5 pl-3 text-right text-slate-600 dark:text-slate-400">
                            {row.sampleCount.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  {trainedModel.evaluation.plainVerdict}
                </p>
              </div>

              <div className="lg:col-span-5 h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={predictionErrorRows.map((r) => ({
                      model:
                        r.modelKey === 'randomForest'
                          ? 'Random Forest'
                          : r.modelKey === 'historicalMean'
                            ? 'Hist. Mean'
                            : 'Last Obs.',
                      MAE: Number(r.mae.toFixed(4)),
                      RMSE: Number(r.rmse.toFixed(4)),
                    }))}
                    margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="model" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip
                      formatter={(value) =>
                        typeof value === 'number' ? value.toFixed(4) : String(value)
                      }
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="MAE" fill="#1d4ed8" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="RMSE" fill="#0f766e" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 2. Route Comparisons */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                2. Route Comparisons (SIMULATED Traffic)
              </h2>
              {activeRouteComparison && (
                <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                  Origin {activeRouteComparison.originId} → Destination{' '}
                  {activeRouteComparison.destinationId} · Departure{' '}
                  {formatClock(activeRouteComparison.departureTimeMinutes)} (
                  {DAY_NAMES[activeRouteComparison.dayOfWeek]}) · All scored under{' '}
                  {activeRouteComparison.scoringBasis === 'current'
                    ? 'current SIMULATED traffic'
                    : 'predicted SIMULATED traffic'}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('compare')}
              className="print:hidden text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Change OD Pair in Compare
            </button>
          </div>

          {!activeRouteComparison ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No origin-destination comparison could be computed on this network.
            </p>
          ) : (
            <div className="space-y-5">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Strategy</th>
                      <th className="py-2 px-3 text-right font-medium">Distance (km)</th>
                      <th className="py-2 px-3 text-right font-medium">Est. Minutes (Shared Traffic)</th>
                      <th className="py-2 px-3 text-right font-medium">A* Expanded</th>
                      <th className="py-2 pl-3 text-right font-medium">Dijkstra Expanded</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {activeRouteComparison.routes.map((row) => (
                      <tr key={row.id}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {row.label}
                          {row.id === activeRouteComparison.bestTimeRouteId && (
                            <span className="ml-2 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                              [Best]
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-800 dark:text-slate-200">
                          {row.ok && row.distanceKm !== null
                            ? `${row.distanceKm.toFixed(2)} km`
                            : 'No route'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-900 dark:text-slate-100">
                          {row.ok && row.scoredMinutes !== null
                            ? `${row.scoredMinutes.toFixed(2)} min`
                            : 'No route'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700 dark:text-slate-300">
                          {row.aStarNodesExpanded !== null
                            ? row.aStarNodesExpanded.toLocaleString()
                            : '—'}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-slate-700 dark:text-slate-300">
                          {row.dijkstraNodesExpanded !== null
                            ? row.dijkstraNodesExpanded.toLocaleString()
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                {activeRouteComparison.explanationSentence}
              </p>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Estimated Travel Time Under Shared SIMULATED Traffic (min)
                  </div>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={routeComparisonChartData}
                        margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip
                          formatter={(value) =>
                            typeof value === 'number' ? `${value.toFixed(2)} min` : String(value)
                          }
                        />
                        <Bar
                          dataKey="estimatedMin"
                          name="Est. Minutes"
                          fill="#1d4ed8"
                          radius={[3, 3, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Search Nodes Expanded (A* vs Dijkstra)
                  </div>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={routeComparisonChartData}
                        margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <Bar
                          dataKey="aStarExpanded"
                          name="A* Nodes"
                          fill="#0f766e"
                          radius={[3, 3, 0, 0]}
                        />
                        <Bar
                          dataKey="dijkstraExpanded"
                          name="Dijkstra Nodes"
                          fill="#64748b"
                          radius={[3, 3, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 3. Scenarios */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                3. Saved Scenarios — Before vs After Impact (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Every saved scenario is re-evaluated directly against the current network and
                SIMULATED traffic assumptions.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('scenarios')}
              className="print:hidden text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Manage Scenarios
            </button>
          </div>

          {evaluatedScenarios.length === 0 ? (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-5 text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-3">
              <span>
                No saved scenarios match this loaded network yet. Create and save a congestion
                scenario on the Scenarios page to populate this report table and chart.
              </span>
              <button
                type="button"
                onClick={() => onNavigateTab('scenarios')}
                className="print:hidden rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
              >
                Open Scenarios Page
              </button>
            </div>
          ) : (
            <div className="space-y-8">
              {evaluatedScenarios.map((ev) => {
                const chartRows = ev.caseD.map((row) => ({
                  name: row.label.length > 22 ? `${row.label.slice(0, 20)}…` : row.label,
                  Baseline:
                    row.baselineMinutes !== null && Number.isFinite(row.baselineMinutes)
                      ? Number(row.baselineMinutes.toFixed(2))
                      : 0,
                  WithoutRerouting:
                    row.changedWithoutReroutingMinutes !== null &&
                    Number.isFinite(row.changedWithoutReroutingMinutes)
                      ? Number(row.changedWithoutReroutingMinutes.toFixed(2))
                      : 0,
                  Rerouted:
                    row.changedReroutedMinutes !== null &&
                    Number.isFinite(row.changedReroutedMinutes)
                      ? Number(row.changedReroutedMinutes.toFixed(2))
                      : 0,
                }));

                return (
                  <div
                    key={ev.scenario.id}
                    className="space-y-4 border-t border-slate-100 dark:border-slate-800/80 pt-4 first:border-t-0 first:pt-0"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{ev.scenario.name}</h3>
                      <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {ev.scenario.incidents.length} modified road(s) ·{' '}
                        {formatClock(ev.scenario.departureTimeMinutes)} (
                        {DAY_NAMES[ev.scenario.dayOfWeek]})
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                            <th className="py-2 pr-3 font-medium">Category</th>
                            <th className="py-2 px-2 font-medium">Case</th>
                            <th className="py-2 px-2 text-right font-medium">Baseline</th>
                            <th className="py-2 px-2 text-right font-medium">No Reroute</th>
                            <th className="py-2 px-2 text-right font-medium">Rerouted</th>
                            <th className="py-2 px-2 text-right font-medium">Delay (No Reroute)</th>
                            <th className="py-2 pl-2 text-right font-medium">Recovered</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                          {ev.caseD.map((row) => (
                            <tr key={row.id}>
                              <td className="py-2 pr-3 font-sans text-slate-600 dark:text-slate-400">{row.category}</td>
                              <td className="py-2 px-2 font-sans font-medium text-slate-900 dark:text-slate-100">
                                {row.label}
                              </td>
                              <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                                {formatMaybeNum(row.baselineMinutes, 2, ' min')}
                              </td>
                              <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                                {formatMaybeNum(row.changedWithoutReroutingMinutes, 2, ' min')}
                              </td>
                              <td className="py-2 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                                {formatMaybeNum(row.changedReroutedMinutes, 2, ' min')}
                              </td>
                              <td className="py-2 px-2 text-right text-amber-800 dark:text-amber-300">
                                {formatSignedMin(row.delayWithoutReroutingMinutes)}
                              </td>
                              <td className="py-2 pl-2 text-right text-emerald-700 dark:text-emerald-400">
                                {formatMaybeNum(row.minutesRecoveredByRerouting, 2, ' min')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="h-56">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={chartRows}
                          margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                        >
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                          <Tooltip
                            formatter={(value) =>
                              typeof value === 'number' ? `${value.toFixed(2)} min` : String(value)
                            }
                          />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          <Bar dataKey="Baseline" fill="#64748b" radius={[3, 3, 0, 0]} />
                          <Bar
                            dataKey="WithoutRerouting"
                            name="Without Rerouting"
                            fill="#d97706"
                            radius={[3, 3, 0, 0]}
                          />
                          <Bar dataKey="Rerouted" fill="#1d4ed8" radius={[3, 3, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 4. Evaluation — 150 Paired Random Trips */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                4. Paired Routing Evaluation — 150 Trips (SIMULATED, 95% Bootstrap CI)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Compares distance-only, simulated-traffic-aware, and AI-predicted routing across
                paired random origin-destination trips. Better claimed only when the 95% CI
                excludes zero.
              </p>
            </div>
            <div className="flex items-center gap-3 print:hidden">
              {runningRoutingEval ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelRoutingRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 cursor-pointer"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  Stop ({routingProgress.done}/{routingProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!trainedModel}
                  onClick={() => void handleRunRoutingEvalFromReports()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  <Play className="h-3 w-3" aria-hidden="true" />
                  {latestRoutingEvalResult ? 'Recompute 150 Trips' : 'Compute 150-Trip Evaluation'}
                </button>
              )}
            </div>
          </div>

          {!latestRoutingEvalResult ? (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-5 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2.5">
              <FlaskConical className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>
                Click <strong>Compute 150-Trip Evaluation</strong> above (or open the Evaluation
                page) with seed {DEFAULT_ROUTING_EVAL_CONFIG.seed} to populate this table and chart.
              </span>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                Seed: {latestRoutingEvalResult.config.seed} · Paired trips:{' '}
                {latestRoutingEvalResult.completedTrials} · Sim differed from dist:{' '}
                {latestRoutingEvalResult.simDiffersFromDistanceCount} · AI differed from dist:{' '}
                {latestRoutingEvalResult.aiDiffersFromDistanceCount}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="lg:col-span-7 space-y-4">
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                          <th className="py-2 pr-3 font-medium">Routing Strategy</th>
                          <th className="py-2 px-2 text-right font-medium">Mean (95% Bootstrap CI)</th>
                          <th className="py-2 pl-2 text-right font-medium">Median</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                        {latestRoutingEvalResult.methods.map((m) => (
                          <tr key={m.id}>
                            <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                              {m.label}
                            </td>
                            <td className="py-2.5 px-2 text-right text-slate-900 dark:text-slate-100">
                              {formatCiMin(
                                m.meanMinutes.mean,
                                m.meanMinutes.ciLow,
                                m.meanMinutes.ciHigh,
                              )}
                            </td>
                            <td className="py-2.5 pl-2 text-right text-slate-600 dark:text-slate-400">
                              {m.meanMinutes.median.toFixed(3)} min
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                          <th className="py-2 pr-3 font-medium">Paired Difference</th>
                          <th className="py-2 px-2 text-right font-medium">Diff (95% CI)</th>
                          <th className="py-2 pl-3 font-medium">Verdict</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                        {latestRoutingEvalResult.pairedDifferences.map((diff) => (
                          <tr key={diff.id}>
                            <td className="py-2 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                              {diff.label}
                            </td>
                            <td className="py-2 px-2 text-right text-slate-900 dark:text-slate-100">
                              {formatCiMin(
                                diff.diffMinutes.mean,
                                diff.diffMinutes.ciLow,
                                diff.diffMinutes.ciHigh,
                                true,
                              )}
                            </td>
                            <td className="py-2 pl-3 font-sans text-slate-700 dark:text-slate-300">
                              {diff.verdictText}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="lg:col-span-5 h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={routingEvalChartData}
                      margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="method" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis
                        tick={{ fontSize: 11, fill: '#475569' }}
                        label={{
                          value: 'Mean Travel Time (min)',
                          angle: -90,
                          position: 'insideLeft',
                          style: { fontSize: 11, fill: '#64748b' },
                        }}
                      />
                      <Tooltip
                        formatter={(value) =>
                          typeof value === 'number' ? `${value.toFixed(3)} min` : String(value)
                        }
                      />
                      <Bar
                        dataKey="meanMin"
                        name="Mean Minutes"
                        fill="#1d4ed8"
                        radius={[3, 3, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 5. Partial-Information Study */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                5. Partial &amp; Stale Information Study (SIMULATED Monte Carlo)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Paired Monte Carlo trials comparing Busiest Roads vs Random Roads monitoring with
                95% bootstrap confidence intervals.
              </p>
            </div>
            <div className="flex items-center gap-3 print:hidden">
              {runningExperiment ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelExpRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 cursor-pointer"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  Stop ({expProgress.done}/{expProgress.total})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRunExperimentFromReports()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                >
                  <Play className="h-3 w-3" aria-hidden="true" />
                  {latestExperimentResult ? 'Recompute 150 Trials' : 'Compute 150-Trial Study'}
                </button>
              )}
            </div>
          </div>

          {!latestExperimentResult ? (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-5 text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2.5">
              <FlaskConical className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>
                Click <strong>Compute 150-Trial Study</strong> above to run the paired Monte Carlo
                trials (seed {DEFAULT_EXPERIMENT_CONFIG.seed}) and populate this table and chart.
              </span>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                Seed: {latestExperimentResult.config.seed} · Completed trials:{' '}
                {latestExperimentResult.completedTrials} · Total roads:{' '}
                {latestExperimentResult.totalRoads} · Incidents/trial:{' '}
                {latestExperimentResult.incidentsPerTrial}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Observed Roads (K)</th>
                      <th className="py-2 px-2 text-right font-medium">Busiest Regret (95% CI)</th>
                      <th className="py-2 px-2 text-right font-medium">Random Regret (95% CI)</th>
                      <th className="py-2 px-2 text-right font-medium">
                        Paired Diff: Random − Busiest (95% CI)
                      </th>
                      <th className="py-2 pl-3 font-medium">Verdict (CI excludes 0?)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {latestExperimentResult.summaryByK.map((row) => (
                      <tr key={String(row.k)}>
                        <td className="py-2.5 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                          {row.k === 'all' ? `All (${row.effectiveK})` : `K = ${row.effectiveK}`}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-800 dark:text-slate-200">
                          {formatCiSec(
                            row.busiestMeanRegretSec.mean,
                            row.busiestMeanRegretSec.ciLow,
                            row.busiestMeanRegretSec.ciHigh,
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-800 dark:text-slate-200">
                          {formatCiSec(
                            row.randomMeanRegretSec.mean,
                            row.randomMeanRegretSec.ciLow,
                            row.randomMeanRegretSec.ciHigh,
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-900 dark:text-slate-100">
                          {formatCiSec(
                            row.pairedDiffRandomMinusBusiestSec.mean,
                            row.pairedDiffRandomMinusBusiestSec.ciLow,
                            row.pairedDiffRandomMinusBusiestSec.ciHigh,
                            true,
                          )}
                        </td>
                        <td className="py-2.5 pl-3 font-sans text-slate-700 dark:text-slate-300">{row.verdictText}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                <strong>Overall Partial-K Summary: </strong>
                {latestExperimentResult.overallPartialKComparison.verdictText}
              </p>

              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={experimentChartData}
                    margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="kLabel" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#475569' }}
                      label={{
                        value: 'Mean Regret (s)',
                        angle: -90,
                        position: 'insideLeft',
                        style: { fontSize: 11, fill: '#64748b' },
                      }}
                    />
                    <Tooltip
                      formatter={(value) =>
                        typeof value === 'number' ? `${value.toFixed(2)} s` : String(value)
                      }
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar
                      dataKey="busiestRegretSec"
                      name="Busiest Roads Strategy (s)"
                      fill="#1d4ed8"
                      radius={[3, 3, 0, 0]}
                    />
                    <Bar
                      dataKey="randomRegretSec"
                      name="Random Roads Strategy (s)"
                      fill="#d97706"
                      radius={[3, 3, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 6. Bus Fleet Checks */}
      {network && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                6. Bus Fleet Checks (SAMPLE ROUTES, SIMULATED)
              </h2>
              <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                Assumptions: dwell {transitAssumptions.dwellSecondsPerStop}s/stop · layover{' '}
                {transitAssumptions.layoverMinutes} min · return factor{' '}
                {transitAssumptions.returnTripFactor}x · Clock {formatClock(timeOfDayMinutes)} (
                {DAY_NAMES[dayOfWeek]})
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('transit')}
              className="print:hidden text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Edit Transit Settings
            </button>
          </div>

          {busFleetEvaluations.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">No sample bus routes generated for this graph.</p>
          ) : (
            <div className="space-y-5">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Sample Route</th>
                      <th className="py-2 px-2 text-right font-medium">Stops</th>
                      <th className="py-2 px-2 text-right font-medium">Free-Flow</th>
                      <th className="py-2 px-2 text-right font-medium">SIMULATED Trip</th>
                      <th className="py-2 px-2 text-right font-medium">Delay</th>
                      <th className="py-2 px-2 text-right font-medium">Congested Segs</th>
                      <th className="py-2 px-2 text-right font-medium">Cycle Time</th>
                      <th className="py-2 px-2 text-right font-medium">Buses Needed / Fleet</th>
                      <th className="py-2 pl-2 text-right font-medium">Fleet Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {busFleetEvaluations.map((ev) => (
                      <tr key={ev.route.id}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {ev.route.name}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                          {ev.route.stops.length}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                          {ev.freeFlowTripTimeMin.toFixed(2)} min
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {Number.isFinite(ev.expectedTripTimeMin)
                            ? `${ev.expectedTripTimeMin.toFixed(2)} min`
                            : 'Blocked'}
                        </td>
                        <td className="py-2.5 px-2 text-right text-amber-800 dark:text-amber-300">
                          {Number.isFinite(ev.totalDelayMin)
                            ? `+${ev.totalDelayMin.toFixed(2)} min`
                            : 'Blocked'}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                          {ev.congestedSegments.length}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                          {ev.fleetCheck ? `${ev.fleetCheck.cycleTimeMin.toFixed(1)} min` : '—'}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-900 dark:text-slate-100">
                          {ev.fleetCheck
                            ? `${ev.fleetCheck.busesNeeded} / ${ev.fleetCheck.assignedFleetBuses}`
                            : '—'}
                        </td>
                        <td className="py-2.5 pl-2 text-right font-sans font-semibold">
                          {ev.fleetCheck ? (
                            <span
                              className={
                                ev.fleetCheck.fleetEnough ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                              }
                            >
                              {ev.fleetCheck.fleetEnough ? 'Fleet Enough' : 'Fleet Shortfall'}
                            </span>
                          ) : (
                            <span className="text-red-700 dark:text-red-400">Route Blocked</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Free-Flow vs SIMULATED Trip Time (min)
                  </div>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={busFleetChartData}
                        margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="routeName" tick={{ fontSize: 11, fill: '#475569' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip
                          formatter={(value) =>
                            typeof value === 'number' ? `${value.toFixed(2)} min` : String(value)
                          }
                        />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <Bar
                          dataKey="freeFlowMin"
                          name="Free-Flow (min)"
                          fill="#64748b"
                          radius={[3, 3, 0, 0]}
                        />
                        <Bar
                          dataKey="simulatedMin"
                          name="SIMULATED Trip (min)"
                          fill="#1d4ed8"
                          radius={[3, 3, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Buses Needed vs Assigned Fleet
                  </div>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={busFleetChartData}
                        margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis dataKey="routeName" tick={{ fontSize: 11, fill: '#475569' }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <Bar
                          dataKey="busesNeeded"
                          name="Buses Needed"
                          fill="#d97706"
                          radius={[3, 3, 0, 0]}
                        />
                        <Bar
                          dataKey="assignedFleet"
                          name="Assigned Fleet"
                          fill="#0f766e"
                          radius={[3, 3, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* 7. Ambulance Trip History */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              7. Ambulance Trip History Summary (SIMULATED — Recommendation Only)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Computed strictly from completed or cancelled trips recorded by authorized Ambulance
              or Admin accounts.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
            {tripSummary.totalTrips} logged trip(s)
          </span>
        </div>

        {!canViewTripHistory ? (
          <div className="flex items-start gap-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-4 text-xs text-slate-600 dark:text-slate-400">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <span>
              Ambulance trip history is protected by role-based access control and is visible only
              to signed-in active <code className="font-mono">ambulance</code> or{' '}
              <code className="font-mono">admin</code> accounts.
            </span>
          </div>
        ) : tripSummary.totalTrips === 0 ? (
          <div className="flex items-start gap-2.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-4 text-xs text-slate-600 dark:text-slate-400">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <span>
              No ambulance trips have been recorded yet. Complete or cancel a simulated dispatch on
              the Ambulance Console (requires an active Ambulance or Admin account) to populate trip
              metrics, charts, and rows here.
            </span>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Total Trips</div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {tripSummary.totalTrips}
                </div>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Completed</div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {tripSummary.completedCount}
                </div>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Cancelled</div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-amber-800 dark:text-amber-300">
                  {tripSummary.cancelledCount}
                </div>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Avg Distance</div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatMaybeNum(tripSummary.avgDistanceKm, 2, ' km')}
                </div>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Avg Planned ETA</div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatMaybeNum(tripSummary.avgPlannedEtaMin, 2, ' min')}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7 overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Severity</th>
                      <th className="py-2 px-2 text-right font-medium">Total</th>
                      <th className="py-2 px-2 text-right font-medium">Completed</th>
                      <th className="py-2 px-2 text-right font-medium">Cancelled</th>
                      <th className="py-2 px-2 text-right font-medium">Avg ETA</th>
                      <th className="py-2 pl-2 text-right font-medium">Avg Dist.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {tripSummary.bySeverity.map((row) => (
                      <tr key={row.severity}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {row.label}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-900 dark:text-slate-100">{row.count}</td>
                        <td className="py-2.5 px-2 text-right text-emerald-700 dark:text-emerald-400">
                          {row.completedCount}
                        </td>
                        <td className="py-2.5 px-2 text-right text-amber-800 dark:text-amber-300">
                          {row.cancelledCount}
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-800 dark:text-slate-200">
                          {formatMaybeNum(row.avgPlannedEtaMin, 2, ' min')}
                        </td>
                        <td className="py-2.5 pl-2 text-right text-slate-800 dark:text-slate-200">
                          {formatMaybeNum(row.avgDistanceKm, 2, ' km')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="lg:col-span-5 h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={tripSeverityChartData}
                    margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="severity" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar
                      dataKey="completed"
                      name="Completed"
                      fill="#0f766e"
                      radius={[3, 3, 0, 0]}
                    />
                    <Bar
                      dataKey="cancelled"
                      name="Cancelled"
                      fill="#d97706"
                      radius={[3, 3, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800/80 pt-4">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Ended At</th>
                    <th className="py-2 px-2 font-medium">Hospital</th>
                    <th className="py-2 px-2 font-medium">Severity</th>
                    <th className="py-2 px-2 text-right font-medium">Bypass Share</th>
                    <th className="py-2 px-2 text-right font-medium">Distance</th>
                    <th className="py-2 px-2 text-right font-medium">Planned ETA</th>
                    <th className="py-2 pl-2 text-right font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                  {ambulanceTripHistory.slice(0, 20).map((trip) => (
                    <tr key={trip.id}>
                      <td className="py-2 pr-3 text-slate-600 dark:text-slate-400">
                        {trip.endedAtIso ? new Date(trip.endedAtIso).toLocaleString() : '—'}
                      </td>
                      <td className="py-2 px-2 font-sans text-slate-900 dark:text-slate-100">{trip.hospitalName}</td>
                      <td className="py-2 px-2 font-sans capitalize text-slate-800 dark:text-slate-200">
                        {trip.severity}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                        {trip.bypassShareUsed.toFixed(2)}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700 dark:text-slate-300">
                        {trip.distanceKm.toFixed(2)} km
                      </td>
                      <td className="py-2 px-2 text-right text-slate-900 dark:text-slate-100">
                        {trip.plannedEtaMinutes.toFixed(2)} min
                      </td>
                      <td className="py-2 pl-2 text-right font-sans font-semibold">
                        <span
                          className={
                            trip.status === 'Completed' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-800 dark:text-amber-300'
                          }
                        >
                          {trip.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
