import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  GitBranch,
  Play,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  createPredictedCostFn,
  DAY_NAMES,
  DEFAULT_PREDICTION_MODEL_CONFIG,
  findDivergentRouteExample,
  getPredictedHotspotsForHour,
  getPredictionDayCurve,
  HISTORICAL_DATASET_NAME,
  PREDICTION_FEATURE_NAMES,
  runAStar,
  runDijkstra,
  SHORT_DAY_NAMES,
  type BprCostConfig,
  type CongestionThresholds,
  type DayOfWeek,
  type PredictionModelConfig,
  type RoadNetwork,
  type TrainedPredictionModel,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput } from './PlaceAutocompleteInput';

interface TrafficPredictionPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  predictionConfig: PredictionModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  onPredictionConfigChange: (next: PredictionModelConfig) => void;
  onRetrain: (config: PredictionModelConfig) => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

const LEVEL_TEXT_CLASS = {
  green: 'text-emerald-700 dark:text-emerald-400',
  yellow: 'text-amber-700 dark:text-amber-400',
  red: 'text-red-700 dark:text-red-400',
} as const;

const LEVEL_LABEL = {
  green: 'Green',
  yellow: 'Yellow',
  red: 'Red',
} as const;

export default function TrafficPredictionPage({
  network,
  trainedModel,
  predictionConfig,
  bprConfig,
  thresholds,
  onPredictionConfigChange,
  onRetrain,
  onLoadFromMapArea,
  onUseSampleCity,
}: TrafficPredictionPageProps) {
  const [selectedDay, setSelectedDay] = useState<DayOfWeek>(0); // Monday of Week 4
  const [selectedHour, setSelectedHour] = useState<number>(9); // 09:00
  const [selectedRoadEdge, setSelectedRoadEdge] = useState<number | null>(null); // null = network mean

  // Interactive prediction-driven routing comparison (03:00 vs 09:00)
  const [routeOrigin, setRouteOrigin] = useState<string>('');
  const [routeDest, setRouteDest] = useState<string>('');

  const divergentExample = useMemo(() => {
    if (!network || !trainedModel) {
      return null;
    }
    return findDivergentRouteExample(network, trainedModel, bprConfig, selectedDay);
  }, [network, trainedModel, bprConfig, selectedDay]);

  // Pre-populate OD pair with a divergent example (or first/last node) when network/model loads
  useEffect(() => {
    if (!network || network.nodeIds.length < 2) {
      setRouteOrigin('');
      setRouteDest('');
      return;
    }
    if (divergentExample) {
      setRouteOrigin(divergentExample.originId);
      setRouteDest(divergentExample.destinationId);
    } else if (!network.nodes.has(routeOrigin) || !network.nodes.has(routeDest)) {
      setRouteOrigin(network.nodeIds[0]);
      setRouteDest(network.nodeIds[network.nodeIds.length - 1]);
    }
  }, [network, divergentExample]);

  const hourlyCurve = useMemo(() => {
    if (!trainedModel) {
      return [];
    }
    return getPredictionDayCurve(trainedModel, selectedDay, selectedRoadEdge);
  }, [trainedModel, selectedDay, selectedRoadEdge]);

  const predictedHotspots = useMemo(() => {
    if (!network || !trainedModel) {
      return [];
    }
    return getPredictedHotspotsForHour(
      network,
      trainedModel,
      bprConfig,
      thresholds,
      selectedDay,
      selectedHour,
    );
  }, [network, trainedModel, bprConfig, thresholds, selectedDay, selectedHour]);

  const routeComparison = useMemo(() => {
    if (!network || !trainedModel || !routeOrigin || !routeDest) {
      return null;
    }
    const predictedCostFn = createPredictedCostFn(trainedModel, bprConfig, selectedDay);
    const aStar03 = runAStar(network, routeOrigin, routeDest, predictedCostFn, 180); // 03:00
    const aStar09 = runAStar(network, routeOrigin, routeDest, predictedCostFn, 540); // 09:00
    const dijkstra03 = runDijkstra(network, routeOrigin, routeDest, predictedCostFn, 180);
    const dijkstra09 = runDijkstra(network, routeOrigin, routeDest, predictedCostFn, 540);

    let routesDiffer = false;
    if (aStar03.ok && aStar09.ok) {
      routesDiffer =
        aStar03.pathNodeIds.length !== aStar09.pathNodeIds.length ||
        aStar03.pathNodeIds.some((id, idx) => id !== aStar09.pathNodeIds[idx]);
    }

    return { aStar03, aStar09, dijkstra03, dijkstra09, routesDiffer };
  }, [network, trainedModel, bprConfig, selectedDay, routeOrigin, routeDest]);

  function updateField(field: keyof PredictionModelConfig, raw: string) {
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      return;
    }
    onPredictionConfigChange({ ...predictionConfig, [field]: num });
  }

  if (!network || !trainedModel) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Load a Road Network to Train the Traffic Prediction Model
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
          Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid) to
          generate 4 weeks of SIMULATED hourly history, train the in-browser Random Forest regressor
          on Weeks 1–3, evaluate against both baselines on Week 4, and route with predicted loads.
        </p>
        <LoadNetworkActionButtons
          onLoadFromMapArea={onLoadFromMapArea}
          onUseSampleCity={onUseSampleCity}
        />
      </section>
    );
  }

  const evalData = trainedModel.evaluation;
  const beatsAllBaselines =
    evalData.beatsHistoricalMeanMae &&
    evalData.beatsHistoricalMeanRmse &&
    evalData.beatsLastObservedMae &&
    evalData.beatsLastObservedRmse;

  const errorRows = [
    evalData.randomForest,
    evalData.historicalMean,
    evalData.lastObserved,
  ];

  const bestBaselineMae = Math.min(evalData.historicalMean.mae, evalData.lastObserved.mae);
  const bestBaselineRmse = Math.min(evalData.historicalMean.rmse, evalData.lastObserved.rmse);

  return (
    <div className="space-y-6">
      {/* Explicit "trained on SIMULATED data" Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded border border-amber-400 dark:border-amber-700 bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-950 dark:text-amber-100">
                Trained on SIMULATED data
              </span>
              <DataSourceBadge kind="simulated" size="xs" />
              <GraphSourceStrip network={network} />
            </div>
            <div>
              <span className="font-semibold">
                {trainedModel.datasetName || HISTORICAL_DATASET_NAME}
              </span>
              <span className="mx-2 text-amber-700 dark:text-amber-400" aria-hidden="true">
                ·
              </span>
              <span>
                4-week hourly history generated from the SIMULATED traffic model (seed{' '}
                <code className="font-mono">{trainedModel.trafficSeed}</code>). Strict chronological
                split: {evalData.trainDaysLabel} train, {evalData.testDaysLabel} test (no shuffling,
                no overlap, no future leakage).
              </span>
            </div>
          </div>
        </div>
        <span className="font-mono tabular-nums text-amber-900 dark:text-amber-200 shrink-0">
          Trained in {trainedModel.trainingDurationMs.toFixed(1)} ms
        </span>
      </div>

      {/* Editable Random Forest Hyperparameters */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              In-Browser Random Forest Regressor Settings — {trainedModel.datasetName}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Features ({PREDICTION_FEATURE_NAMES.length}):{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">
                {PREDICTION_FEATURE_NAMES.join(', ')}
              </code>{' '}
              · Train rows:{' '}
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {evalData.trainSamplesTotal.toLocaleString()}
              </span>{' '}
              · Test rows (Week 4):{' '}
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {evalData.testSamplesTotal.toLocaleString()}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const reset = { ...DEFAULT_PREDICTION_MODEL_CONFIG };
                onPredictionConfigChange(reset);
                onRetrain(reset);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Defaults
            </button>
            <button
              type="button"
              onClick={() => onRetrain(predictionConfig)}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Retrain Model
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">Trees (nTrees)</span>
            <input
              type="number"
              min="1"
              max="80"
              step="2"
              value={predictionConfig.nTrees}
              onChange={(e) => updateField('nTrees', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">Max Depth</span>
            <input
              type="number"
              min="1"
              max="16"
              step="1"
              value={predictionConfig.maxDepth}
              onChange={(e) => updateField('maxDepth', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">Min Leaf Samples</span>
            <input
              type="number"
              min="1"
              max="50"
              step="1"
              value={predictionConfig.minSamplesLeaf}
              onChange={(e) => updateField('minSamplesLeaf', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">Features / Split (1–6)</span>
            <input
              type="number"
              min="1"
              max="6"
              step="1"
              value={predictionConfig.maxFeatures}
              onChange={(e) => updateField('maxFeatures', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">Max Samples / Tree</span>
            <input
              type="number"
              min="100"
              max="20000"
              step="500"
              value={predictionConfig.maxSamplesPerTree}
              onChange={(e) => updateField('maxSamplesPerTree', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="block font-medium text-slate-700 dark:text-slate-300">RF Training Seed</span>
            <input
              type="number"
              step="1"
              value={predictionConfig.seed}
              onChange={(e) => updateField('seed', e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>
        </div>
      </section>

      {/* Hourly Curve + Week 4 Error Table */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Hourly Curve for Chosen Day */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Hourly Load Curve — Week 4 Test {DAY_NAMES[selectedDay]} (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Random Forest predictions vs Historical Mean baseline, Last Observed Value, and
                Week 4 SIMULATED actuals.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <span className="text-slate-600 dark:text-slate-400">Road:</span>
              <select
                value={selectedRoadEdge === null ? 'all' : String(selectedRoadEdge)}
                onChange={(e) =>
                  setSelectedRoadEdge(e.target.value === 'all' ? null : Number(e.target.value))
                }
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                <option value="all">Network Mean ({network.counts.undirectedEdges} roads)</option>
                {selectedRoadEdge !== null &&
                  selectedRoadEdge >= 200 &&
                  network.undirectedEdges[selectedRoadEdge] && (
                    <option value={selectedRoadEdge}>
                      #{selectedRoadEdge}: {network.undirectedEdges[selectedRoadEdge].a} ↔{' '}
                      {network.undirectedEdges[selectedRoadEdge].b}
                    </option>
                  )}
                {network.undirectedEdges.slice(0, 200).map((edge) => (
                  <option key={edge.index} value={edge.index}>
                    #{edge.index}: {edge.a} ↔ {edge.b}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <GraphPlaceSearchInput
            id="prediction-road-place-search"
            label="Inspect Predicted Road Curve by Place Search"
            network={network}
            placeholder="Search a place to snap to nearest road segment (≤ 300 m)..."
            onSnapNode={(nodeId) => {
              const connectedRoad = network.undirectedEdges.find(
                (e) => e.a === nodeId || e.b === nodeId,
              );
              if (connectedRoad) {
                setSelectedRoadEdge(connectedRoad.index);
              }
            }}
            onClear={() => setSelectedRoadEdge(null)}
          />

          {/* Day of Week Selector */}
          <div className="grid grid-cols-7 gap-1.5">
            {SHORT_DAY_NAMES.map((dayLabel, idx) => {
              const d = idx as DayOfWeek;
              const active = selectedDay === d;
              return (
                <button
                  key={dayLabel}
                  type="button"
                  onClick={() => setSelectedDay(d)}
                  className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer ${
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

          <div className="h-[310px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={hourlyCurve} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono' }}
                  interval={2}
                />
                <YAxis
                  domain={[0, 2]}
                  tick={{ fontSize: 11, fill: '#64748B', fontFamily: 'JetBrains Mono' }}
                  width={36}
                />
                <Tooltip
                  contentStyle={{
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono, monospace',
                    borderRadius: '6px',
                    borderColor: '#CBD5E1',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                <Line
                  type="monotone"
                  dataKey="actualWeek4Load"
                  name="Week 4 SIMULATED Actual"
                  stroke="#16A34A"
                  strokeWidth={1.75}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="rfLoad"
                  name="Random Forest Prediction"
                  stroke="#1D4ED8"
                  strokeWidth={2.5}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="historicalMeanLoad"
                  name="Historical Mean (road, hour)"
                  stroke="#D97706"
                  strokeWidth={1.75}
                  strokeDasharray="6 4"
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="lastObservedLoad"
                  name="Last Observed (t − 1h)"
                  stroke="#64748B"
                  strokeWidth={1.5}
                  strokeDasharray="2 4"
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Week 4 Test Error Table & Plain Verdict */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Test-Week Error Table (Week 4 Holdout)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Computed on all{' '}
                <span className="font-mono tabular-nums">
                  {evalData.testSamplesTotal.toLocaleString()}
                </span>{' '}
                Week 4 road-hour observations (lower is better).
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Model</th>
                    <th className="py-2 px-2 text-right font-medium">MAE</th>
                    <th className="py-2 pl-2 text-right font-medium">RMSE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {errorRows.map((row) => {
                    const isRf = row.modelKey === 'randomForest';
                    return (
                      <tr key={row.modelKey} className={isRf ? 'bg-blue-50/40 dark:bg-blue-950/30 font-medium' : ''}>
                        <td className="py-2.5 pr-3 text-slate-900 dark:text-slate-100">{row.label}</td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {row.mae.toFixed(4)}
                        </td>
                        <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {row.rmse.toFixed(4)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Honest Plain-Language Verdict */}
            <div
              className={`rounded-md border p-3.5 text-xs leading-relaxed ${
                beatsAllBaselines
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-200'
                  : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-950 dark:text-red-200'
              }`}
            >
              <div className="flex items-start gap-2">
                {beatsAllBaselines ? (
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
                )}
                <div className="space-y-1">
                  <div className="font-semibold">
                    {beatsAllBaselines
                      ? 'Baseline Comparison: Model Beats Both Baselines'
                      : 'Baseline Comparison: Model Does NOT Beat All Baselines'}
                  </div>
                  <p>{evalData.plainVerdict}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800/80 pt-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
            RF vs best baseline: MAE {(evalData.randomForest.mae - bestBaselineMae).toFixed(4)} ·
            RMSE {(evalData.randomForest.rmse - bestBaselineRmse).toFixed(4)}
          </div>
        </section>
      </div>

      {/* Predicted Hotspots for Chosen Hour + Prediction-Driven Routing Comparison */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Predicted Hotspots for a Chosen Hour */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Predicted Hotspots — {DAY_NAMES[selectedDay]} {String(selectedHour).padStart(2, '0')}
                :00
              </h2>
            </div>

            <label className="flex items-center gap-2 text-xs">
              <span className="text-slate-600 dark:text-slate-400">Hour:</span>
              <select
                value={selectedHour}
                onChange={(e) => setSelectedHour(Number(e.target.value))}
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </label>
          </div>

          <ol className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {predictedHotspots.map((spot, idx) => (
              <li key={spot.edgeIndex} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold tabular-nums text-slate-400 dark:text-slate-500">
                      0{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedRoadEdge(spot.edgeIndex)}
                      className="truncate font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-700 dark:hover:text-blue-400 cursor-pointer"
                    >
                      {spot.a} ↔ {spot.b}
                    </button>
                  </div>
                  <div className="mt-0.5 pl-6 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                    Road #{spot.edgeIndex} · {spot.km.toFixed(2)} km · imp{' '}
                    {spot.importance.toFixed(2)} · {spot.predictedTravelTimeMin.toFixed(2)} min
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div
                    className={`font-mono text-xs font-semibold tabular-nums ${LEVEL_TEXT_CLASS[spot.level]}`}
                  >
                    {spot.predictedLoad.toFixed(2)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{LEVEL_LABEL[spot.level]}</div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* Prediction-Driven Routing Proof (03:00 vs 09:00 via Prompt 1 Dijkstra & A*) */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Prediction-Driven Routing Check (03:00 vs 09:00 on {DAY_NAMES[selectedDay]})
              </h2>
            </div>
            {divergentExample && (
              <button
                type="button"
                onClick={() => {
                  setRouteOrigin(divergentExample.originId);
                  setRouteDest(divergentExample.destinationId);
                }}
                className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Load Divergent Example Pair
              </button>
            )}
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400">
            Reuses Dijkstra and A* from <code className="font-mono text-slate-800 dark:text-slate-200">src/engine/router.ts</code>{' '}
            with <code className="font-mono text-slate-800 dark:text-slate-200">cost(edge, t)</code> driven by the
            Random Forest&apos;s predicted SIMULATED load at the exact arrival time on each road.
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <GraphPlaceSearchInput
              id="prediction-route-origin-search"
              label="Search Origin Place"
              badgeText="A"
              badgeClass="bg-emerald-600"
              network={network}
              onSnapNode={(nodeId) => setRouteOrigin(nodeId)}
            />
            <GraphPlaceSearchInput
              id="prediction-route-dest-search"
              label="Search Destination Place"
              badgeText="B"
              badgeClass="bg-red-600"
              network={network}
              onSnapNode={(nodeId) => setRouteDest(nodeId)}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">Origin Node</span>
              <select
                value={routeOrigin}
                onChange={(e) => setRouteOrigin(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                {routeOrigin && !network.nodeIds.slice(0, 300).includes(routeOrigin) && (
                  <option value={routeOrigin}>{routeOrigin} (snapped)</option>
                )}
                {network.nodeIds.slice(0, 300).map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">Destination Node</span>
              <select
                value={routeDest}
                onChange={(e) => setRouteDest(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                {routeDest && !network.nodeIds.slice(0, 300).includes(routeDest) && (
                  <option value={routeDest}>{routeDest} (snapped)</option>
                )}
                {network.nodeIds.slice(0, 300).map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {routeComparison && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3.5 space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Depart 03:00 (Off-Peak)</div>
                  {routeComparison.aStar03.ok ? (
                    <>
                      <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        Predicted time:{' '}
                        <strong>{routeComparison.aStar03.totalCostMinutes.toFixed(2)} min</strong> ·{' '}
                        {routeComparison.aStar03.totalDistanceKm.toFixed(2)} km ·{' '}
                        {routeComparison.aStar03.pathEdges.length} roads
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                        Path: {routeComparison.aStar03.pathNodeIds.join(' → ')}
                      </div>
                      {routeComparison.dijkstra03.ok && (
                        <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          Dijkstra check: {routeComparison.dijkstra03.totalCostMinutes.toFixed(2)}{' '}
                          min (A* settled {routeComparison.aStar03.visitedNodes} vs Dijkstra{' '}
                          {routeComparison.dijkstra03.visitedNodes} nodes)
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-red-700 dark:text-red-400">{routeComparison.aStar03.error}</div>
                  )}
                </div>

                <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3.5 space-y-1.5 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-slate-100">Depart 09:00 (Morning Peak)</div>
                  {routeComparison.aStar09.ok ? (
                    <>
                      <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        Predicted time:{' '}
                        <strong>{routeComparison.aStar09.totalCostMinutes.toFixed(2)} min</strong> ·{' '}
                        {routeComparison.aStar09.totalDistanceKm.toFixed(2)} km ·{' '}
                        {routeComparison.aStar09.pathEdges.length} roads
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                        Path: {routeComparison.aStar09.pathNodeIds.join(' → ')}
                      </div>
                      {routeComparison.dijkstra09.ok && (
                        <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          Dijkstra check: {routeComparison.dijkstra09.totalCostMinutes.toFixed(2)}{' '}
                          min (A* settled {routeComparison.aStar09.visitedNodes} vs Dijkstra{' '}
                          {routeComparison.dijkstra09.visitedNodes} nodes)
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-red-700 dark:text-red-400">{routeComparison.aStar09.error}</div>
                  )}
                </div>
              </div>

              {routeComparison.aStar03.ok && routeComparison.aStar09.ok && (
                <div className="font-mono text-xs text-slate-700 dark:text-slate-300">
                  Route outcome:{' '}
                  <strong className={routeComparison.routesDiffer ? 'text-blue-700 dark:text-blue-400' : 'text-slate-800 dark:text-slate-200'}>
                    {routeComparison.routesDiffer
                      ? 'DIFFERENT ROUTE CHOSEN at 09:00 vs 03:00 based on predicted congestion.'
                      : 'Same path chosen for this OD pair (time increased by ' +
                        (
                          routeComparison.aStar09.totalCostMinutes -
                          routeComparison.aStar03.totalCostMinutes
                        ).toFixed(2) +
                        ' min).'}
                  </strong>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
