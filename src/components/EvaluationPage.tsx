import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FlaskConical,
  Info,
  Play,
  RotateCcw,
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
  DEFAULT_EXPERIMENT_CONFIG,
  DEFAULT_ROUTING_EVAL_CONFIG,
  EXPERIMENT_N_VALUES,
  exportExperimentResultsToCsv,
  exportRoutingEvaluationToCsv,
  runPairedRoutingEvaluationAsync,
  runPartialStaleExperimentAsync,
  type BprCostConfig,
  type PairedRoutingEvaluationResult,
  type PartialStaleExperimentResult,
  type RoadNetwork,
  type StalenessMinutes,
  type TrafficModelConfig,
  type TrainedPredictionModel,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';

interface EvaluationPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  latestRoutingEvalResult: PairedRoutingEvaluationResult | null;
  latestExperimentResult: PartialStaleExperimentResult | null;
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  onRoutingEvalComputed: (result: PairedRoutingEvaluationResult) => void;
  onExperimentResultComputed: (result: PartialStaleExperimentResult) => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

function triggerCsvDownload(csvText: string, filename: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function formatCiMin(mean: number, low: number, high: number, signed = false): string {
  const prefix = signed && mean > 0.0005 ? '+' : '';
  return `${prefix}${mean.toFixed(3)} min [${low.toFixed(3)}, ${high.toFixed(3)}]`;
}

function formatCiSec(mean: number, low: number, high: number, signed = false): string {
  const prefix = signed && mean > 0.005 ? '+' : '';
  return `${prefix}${mean.toFixed(1)} s [${low.toFixed(1)}, ${high.toFixed(1)}]`;
}

export default function EvaluationPage({
  network,
  trainedModel,
  latestRoutingEvalResult,
  latestExperimentResult,
  trafficConfig,
  bprConfig,
  onRoutingEvalComputed,
  onExperimentResultComputed,
  onLoadFromMapArea,
  onUseSampleCity,
}: EvaluationPageProps) {
  const [routingSeedInput, setRoutingSeedInput] = useState<number>(
    latestRoutingEvalResult?.config.seed ?? DEFAULT_ROUTING_EVAL_CONFIG.seed,
  );
  const [partialSeedInput, setPartialSeedInput] = useState<number>(
    latestExperimentResult?.config.seed ?? DEFAULT_EXPERIMENT_CONFIG.seed,
  );

  const [runningRouting, setRunningRouting] = useState(false);
  const [routingProgress, setRoutingProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: DEFAULT_ROUTING_EVAL_CONFIG.trials,
  });
  const cancelRoutingRef = useRef(false);

  const [runningPartial, setRunningPartial] = useState(false);
  const [partialProgress, setPartialProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: DEFAULT_EXPERIMENT_CONFIG.trials,
  });
  const cancelPartialRef = useRef(false);

  const [nFilter, setNFilter] = useState<'all' | StalenessMinutes>('all');

  const autoRanNetworkRef = useRef<RoadNetwork | null>(null);

  // (1) Prediction Accuracy rows computed directly from trainedModel
  const predictionErrorRows = useMemo(
    () => buildPredictionErrorReport(trainedModel),
    [trainedModel],
  );

  const predictionChartData = useMemo(
    () =>
      predictionErrorRows.map((r) => ({
        model:
          r.modelKey === 'randomForest'
            ? 'Random Forest'
            : r.modelKey === 'historicalMean'
              ? 'Historical Mean'
              : 'Last Observed',
        MAE: Number(r.mae.toFixed(4)),
        RMSE: Number(r.rmse.toFixed(4)),
      })),
    [predictionErrorRows],
  );

  const routingChartData = useMemo(() => {
    if (!latestRoutingEvalResult) return [];
    return latestRoutingEvalResult.methods.map((m) => ({
      method: m.label,
      meanMin: Number(m.meanMinutes.mean.toFixed(3)),
      ciLowMin: Number(m.meanMinutes.ciLow.toFixed(3)),
      ciHighMin: Number(m.meanMinutes.ciHigh.toFixed(3)),
    }));
  }, [latestRoutingEvalResult]);

  const partialKChartData = useMemo(() => {
    if (!latestExperimentResult) return [];
    return latestExperimentResult.summaryByK.map((row) => ({
      kLabel: row.k === 'all' ? `All (${row.effectiveK})` : `K=${row.effectiveK}`,
      busiestRegretSec: Number(row.busiestMeanRegretSec.mean.toFixed(2)),
      randomRegretSec: Number(row.randomMeanRegretSec.mean.toFixed(2)),
    }));
  }, [latestExperimentResult]);

  const filteredCells = useMemo(() => {
    if (!latestExperimentResult) return [];
    if (nFilter === 'all') return latestExperimentResult.cells;
    return latestExperimentResult.cells.filter((c) => c.stalenessMin === nFilter);
  }, [latestExperimentResult, nFilter]);

  async function runRoutingEval(customSeed?: number) {
    if (!network || !trainedModel || runningRouting) return;
    const targetSeed = Number.isFinite(customSeed)
      ? Math.trunc(customSeed!)
      : Math.trunc(routingSeedInput) || DEFAULT_ROUTING_EVAL_CONFIG.seed;
    cancelRoutingRef.current = false;
    setRunningRouting(true);
    setRoutingProgress({ done: 0, total: DEFAULT_ROUTING_EVAL_CONFIG.trials });
    try {
      const res = await runPairedRoutingEvaluationAsync(
        network,
        trainedModel,
        { ...DEFAULT_ROUTING_EVAL_CONFIG, seed: targetSeed },
        trafficConfig,
        bprConfig,
        (done, total) => setRoutingProgress({ done, total }),
        () => cancelRoutingRef.current,
      );
      if (res && !cancelRoutingRef.current) {
        onRoutingEvalComputed(res);
      }
    } finally {
      setRunningRouting(false);
    }
  }

  async function runPartialStudy(customSeed?: number) {
    if (!network || runningPartial) return;
    const targetSeed = Number.isFinite(customSeed)
      ? Math.trunc(customSeed!)
      : Math.trunc(partialSeedInput) || DEFAULT_EXPERIMENT_CONFIG.seed;
    cancelPartialRef.current = false;
    setRunningPartial(true);
    setPartialProgress({ done: 0, total: DEFAULT_EXPERIMENT_CONFIG.trials });
    try {
      const res = await runPartialStaleExperimentAsync(
        network,
        { ...DEFAULT_EXPERIMENT_CONFIG, seed: targetSeed },
        trafficConfig,
        bprConfig,
        (done, total) => setPartialProgress({ done, total }),
        () => cancelPartialRef.current,
      );
      if (res && !cancelPartialRef.current) {
        onExperimentResultComputed(res);
      }
    } finally {
      setRunningPartial(false);
    }
  }

  // Auto-compute Sections (2) and (3) sequentially once when Evaluation opens on a loaded network
  useEffect(() => {
    if (!network || !trainedModel) return;
    if (autoRanNetworkRef.current === network) return;
    if (latestRoutingEvalResult && latestExperimentResult) {
      autoRanNetworkRef.current = network;
      return;
    }

    autoRanNetworkRef.current = network;
    let cancelled = false;
    cancelRoutingRef.current = false;
    cancelPartialRef.current = false;

    async function runInitialEvaluation() {
      if (!network || !trainedModel) return;
      if (!latestRoutingEvalResult) {
        setRunningRouting(true);
        setRoutingProgress({ done: 0, total: DEFAULT_ROUTING_EVAL_CONFIG.trials });
        try {
          const rRes = await runPairedRoutingEvaluationAsync(
            network,
            trainedModel,
            { ...DEFAULT_ROUTING_EVAL_CONFIG, seed: routingSeedInput },
            trafficConfig,
            bprConfig,
            (done, total) => {
              if (!cancelled) setRoutingProgress({ done, total });
            },
            () => cancelled || cancelRoutingRef.current,
          );
          if (rRes && !cancelled && !cancelRoutingRef.current) {
            onRoutingEvalComputed(rRes);
          }
        } finally {
          if (!cancelled) setRunningRouting(false);
        }
      }

      if (cancelled || cancelPartialRef.current) return;

      if (!latestExperimentResult) {
        setRunningPartial(true);
        setPartialProgress({ done: 0, total: DEFAULT_EXPERIMENT_CONFIG.trials });
        try {
          const pRes = await runPartialStaleExperimentAsync(
            network,
            { ...DEFAULT_EXPERIMENT_CONFIG, seed: partialSeedInput },
            trafficConfig,
            bprConfig,
            (done, total) => {
              if (!cancelled) setPartialProgress({ done, total });
            },
            () => cancelled || cancelPartialRef.current,
          );
          if (pRes && !cancelled && !cancelPartialRef.current) {
            onExperimentResultComputed(pRes);
          }
        } finally {
          if (!cancelled) setRunningPartial(false);
        }
      }
    }

    void runInitialEvaluation();

    return () => {
      cancelled = true;
      cancelRoutingRef.current = true;
      cancelPartialRef.current = true;
    };
  }, [network, trainedModel]);

  if (!network || !trainedModel) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
        <FlaskConical className="mx-auto h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />
        <div className="flex justify-center">
          <DataSourceBadge kind="simulated" size="xs" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Evaluation (SIMULATED)
        </h1>
        <p className="mx-auto max-w-xl text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid) to
          compute Objective 7 evaluation metrics: prediction accuracy, 150-trip paired routing
          confidence intervals, and the partial-information regret study.
        </p>
        <LoadNetworkActionButtons
          onLoadFromMapArea={onLoadFromMapArea}
          onUseSampleCity={onUseSampleCity}
        />
      </section>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header & SIMULATED Banner */}
      <section className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <DataSourceBadge kind="simulated" size="xs" />
          <DataSourceBadge kind="historical" size="xs" />
          <GraphSourceStrip network={network} />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
          Objective 7: Evaluation of Route Recommendations &amp; Traffic Predictions (SIMULATED)
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Every metric, 95% bootstrap confidence interval, paired difference, and regret figure
          below is computed directly by the app over SIMULATED traffic and held-out chronological
          predictions. No external feeds or hard-coded numbers are used.
        </p>
      </section>

      {/* Methodology Note */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs text-slate-600 dark:text-slate-400 flex items-start gap-2.5">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" aria-hidden="true" />
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            Statistical Standard &amp; SIMULATED Provenance
          </div>
          <p className="leading-relaxed">
            In both paired studies below, a method or monitoring strategy is stated as{' '}
            <strong className="text-slate-900 dark:text-slate-100">better</strong> only when the
            95% bootstrap confidence interval for its paired difference strictly{' '}
            <strong className="text-slate-900 dark:text-slate-100">excludes zero</strong>; if zero
            lies inside the interval, the evaluation reports no statistically clear difference.
          </p>
        </div>
      </section>

      {/* (1) PREDICTION ACCURACY TABLE & CHART */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                1. Prediction Accuracy (Trained on SIMULATED Data)
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Chronological split ({trainedModel.evaluation.trainDaysLabel} train →{' '}
              {trainedModel.evaluation.testDaysLabel} test, zero shuffling) comparing Random Forest
              against two baselines on MAE and RMSE.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
            Seed {trainedModel.config.seed} ·{' '}
            {trainedModel.evaluation.testSamplesTotal.toLocaleString()} SIMULATED test points
          </span>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 space-y-3">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Model (SIMULATED Dataset)</th>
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
                      <td className="py-2.5 px-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {row.mae.toFixed(4)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-slate-900 dark:text-slate-100">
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

            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-slate-100">Verdict: </span>
              {trainedModel.evaluation.plainVerdict}
            </div>
          </div>

          <div className="lg:col-span-5 h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={predictionChartData}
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
                <Bar dataKey="MAE" name="MAE (SIMULATED)" fill="#1d4ed8" radius={[3, 3, 0, 0]} />
                <Bar dataKey="RMSE" name="RMSE (SIMULATED)" fill="#0f766e" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* (2) ROUTING EVALUATION OVER 150 PAIRED RANDOM TRIPS */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                2. Routing Evaluation Over 150 Paired Random Trips (SIMULATED)
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Compares distance-only, simulated-traffic-aware, and AI-predicted routing on the same
              150 random origin-destination pairs under shared SIMULATED travel-time scoring.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
              <span className="font-medium">Fixed seed:</span>
              <input
                type="number"
                value={routingSeedInput}
                onChange={(e) => setRoutingSeedInput(Number(e.target.value))}
                disabled={runningRouting}
                aria-label="Routing evaluation seed"
                className="w-24 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
              />
            </label>

            {runningRouting ? (
              <button
                type="button"
                onClick={() => {
                  cancelRoutingRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 whitespace-nowrap cursor-pointer"
              >
                <Square className="h-3 w-3" aria-hidden="true" />
                Stop ({routingProgress.done}/{routingProgress.total})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void runRoutingEval()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
              >
                {latestRoutingEvalResult ? (
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Play className="h-3 w-3" aria-hidden="true" />
                )}
                {latestRoutingEvalResult ? 'Recompute 150 Trips' : 'Run 150 Trips'}
              </button>
            )}

            {latestRoutingEvalResult && (
              <button
                type="button"
                onClick={() =>
                  triggerCsvDownload(
                    exportRoutingEvaluationToCsv(latestRoutingEvalResult),
                    `simulated_routing_eval_seed_${latestRoutingEvalResult.config.seed}.csv`,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                CSV
              </button>
            )}
          </div>
        </div>

        {!latestRoutingEvalResult ? (
          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-5 text-xs text-slate-600 dark:text-slate-400">
            {runningRouting
              ? `Computing paired random trips (${routingProgress.done}/${routingProgress.total}) with fixed seed ${routingSeedInput}...`
              : `Click Run 150 Trips to evaluate all three routing methods using fixed seed ${routingSeedInput}.`}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
              <span>Fixed seed: {latestRoutingEvalResult.config.seed}</span>
              <span aria-hidden="true">·</span>
              <span>Paired trips: {latestRoutingEvalResult.completedTrials}</span>
              <span aria-hidden="true">·</span>
              <span>
                Sim-Aware path differed from Distance:{' '}
                {latestRoutingEvalResult.simDiffersFromDistanceCount}/
                {latestRoutingEvalResult.completedTrials}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                AI path differed from Distance:{' '}
                {latestRoutingEvalResult.aiDiffersFromDistanceCount}/
                {latestRoutingEvalResult.completedTrials}
              </span>
              <span aria-hidden="true">·</span>
              <span>{latestRoutingEvalResult.durationMs.toFixed(0)} ms</span>
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-7 overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Routing Method (SIMULATED)</th>
                      <th className="py-2 px-3 text-right font-medium">Mean Time (min)</th>
                      <th className="py-2 px-3 text-right font-medium">95% Bootstrap CI</th>
                      <th className="py-2 pl-3 text-right font-medium">Median (min)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {latestRoutingEvalResult.methods.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {m.label}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {m.meanMinutes.mean.toFixed(3)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-700 dark:text-slate-300">
                          [{m.meanMinutes.ciLow.toFixed(3)}, {m.meanMinutes.ciHigh.toFixed(3)}]
                        </td>
                        <td className="py-2.5 pl-3 text-right text-slate-600 dark:text-slate-400">
                          {m.meanMinutes.median.toFixed(3)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="lg:col-span-5 h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={routingChartData}
                    margin={{ top: 8, right: 12, left: 0, bottom: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="method" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#475569' }}
                      label={{
                        value: 'Mean Minutes',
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
                      name="Mean SIMULATED Time (min)"
                      fill="#1d4ed8"
                      radius={[3, 3, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Paired Differences & Strict Excludes-Zero Verdicts */}
            <div className="space-y-2 border-t border-slate-100 dark:border-slate-800/80 pt-4">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Paired Differences (95% Bootstrap CI · Better Claimed Only When CI Excludes 0)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Paired Comparison</th>
                      <th className="py-2 px-3 text-right font-medium">
                        Mean Diff &amp; 95% CI (min)
                      </th>
                      <th className="py-2 px-3 text-center font-medium">Excludes 0?</th>
                      <th className="py-2 pl-3 font-medium">Statistical Conclusion (SIMULATED)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {latestRoutingEvalResult.pairedDifferences.map((d) => (
                      <tr key={d.id}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {d.label}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-800 dark:text-slate-200">
                          {formatCiMin(
                            d.diffMinutes.mean,
                            d.diffMinutes.ciLow,
                            d.diffMinutes.ciHigh,
                            true,
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center font-semibold">
                          <span
                            className={
                              d.ciExcludesZero
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {d.ciExcludesZero ? 'YES' : 'NO'}
                          </span>
                        </td>
                        <td className="py-2.5 pl-3 font-sans text-slate-700 dark:text-slate-300">
                          {d.verdictText}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* (3) PARTIAL INFORMATION STUDY: K (5, 15, 40, all) x N (1, 5, 10, 30) */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                3. Partial Information Study: Busiest vs Random Roads (SIMULATED)
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Regret in seconds when the router observes K roads (5, 15, 40, all) with readings up
              to N minutes old (1, 5, 10, 30), comparing busiest vs random roads at identical K.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
              <span className="font-medium">Fixed seed:</span>
              <input
                type="number"
                value={partialSeedInput}
                onChange={(e) => setPartialSeedInput(Number(e.target.value))}
                disabled={runningPartial}
                aria-label="Partial information study seed"
                className="w-24 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
              />
            </label>

            {runningPartial ? (
              <button
                type="button"
                onClick={() => {
                  cancelPartialRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 whitespace-nowrap cursor-pointer"
              >
                <Square className="h-3 w-3" aria-hidden="true" />
                Stop ({partialProgress.done}/{partialProgress.total})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void runPartialStudy()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
              >
                {latestExperimentResult ? (
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Play className="h-3 w-3" aria-hidden="true" />
                )}
                {latestExperimentResult ? 'Recompute 150 Trials' : 'Run Partial Info Study'}
              </button>
            )}

            {latestExperimentResult && (
              <button
                type="button"
                onClick={() =>
                  triggerCsvDownload(
                    exportExperimentResultsToCsv(latestExperimentResult),
                    `simulated_partial_info_seed_${latestExperimentResult.config.seed}.csv`,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                CSV
              </button>
            )}
          </div>
        </div>

        {!latestExperimentResult ? (
          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-5 text-xs text-slate-600 dark:text-slate-400">
            {runningPartial
              ? `Computing 16 (K × N) cells across paired trials (${partialProgress.done}/${partialProgress.total}) with fixed seed ${partialSeedInput}...`
              : `Click Run Partial Info Study to evaluate K (5, 15, 40, all) × N (1, 5, 10, 30) with fixed seed ${partialSeedInput}.`}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
              <span>Fixed seed: {latestExperimentResult.config.seed}</span>
              <span aria-hidden="true">·</span>
              <span>Completed trials: {latestExperimentResult.completedTrials}</span>
              <span aria-hidden="true">·</span>
              <span>Total roads: {latestExperimentResult.totalRoads}</span>
              <span aria-hidden="true">·</span>
              <span>Incidents/trial: {latestExperimentResult.incidentsPerTrial}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                K=all, N=0 min max regret:{' '}
                {latestExperimentResult.freshAllRoadsCheck.maxRegretSec.toFixed(2)} s
              </span>
            </div>

            {/* Summary by K */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Observed Roads (K)</th>
                    <th className="py-2 px-2 text-right font-medium">
                      Busiest Regret (95% CI)
                    </th>
                    <th className="py-2 px-2 text-right font-medium">
                      Random Regret (95% CI)
                    </th>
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
                      <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {formatCiSec(
                          row.pairedDiffRandomMinusBusiestSec.mean,
                          row.pairedDiffRandomMinusBusiestSec.ciLow,
                          row.pairedDiffRandomMinusBusiestSec.ciHigh,
                          true,
                        )}
                      </td>
                      <td className="py-2.5 pl-3 font-sans text-slate-700 dark:text-slate-300">
                        {row.verdictText}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              <strong className="text-slate-900 dark:text-slate-100">
                Overall Partial-K Summary (SIMULATED):{' '}
              </strong>
              {latestExperimentResult.overallPartialKComparison.verdictText}
            </div>

            {/* Chart: Mean Regret by K */}
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={partialKChartData}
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
                    name="Busiest Roads Strategy (s, SIMULATED)"
                    fill="#1d4ed8"
                    radius={[3, 3, 0, 0]}
                  />
                  <Bar
                    dataKey="randomRegretSec"
                    name="Random Roads Strategy (s, SIMULATED)"
                    fill="#d97706"
                    radius={[3, 3, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Full K x N (5, 15, 40, all x 1, 5, 10, 30 min) Breakdown Matrix */}
            <div className="space-y-3 border-t border-slate-100 dark:border-slate-800/80 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Full K × N Breakdown Matrix (Staleness N = 1, 5, 10, 30 min · SIMULATED)
                </h3>
                <div
                  className="flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 p-1"
                  role="tablist"
                  aria-label="Filter by staleness N minutes"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={nFilter === 'all'}
                    onClick={() => setNFilter('all')}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                      nFilter === 'all'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    All N (16 cells)
                  </button>
                  {EXPERIMENT_N_VALUES.map((nVal) => (
                    <button
                      key={nVal}
                      type="button"
                      role="tab"
                      aria-selected={nFilter === nVal}
                      onClick={() => setNFilter(nVal)}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                        nFilter === nVal
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      N = {nVal}m
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">K</th>
                      <th className="py-2 px-2 text-right font-medium">Max Age N</th>
                      <th className="py-2 px-2 text-right font-medium">Busiest Regret (95% CI)</th>
                      <th className="py-2 px-2 text-right font-medium">Random Regret (95% CI)</th>
                      <th className="py-2 px-2 text-right font-medium">
                        Paired Diff: Random − Busiest (95% CI)
                      </th>
                      <th className="py-2 pl-3 font-medium">Verdict</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {filteredCells.map((cell) => (
                      <tr key={`${cell.k}-${cell.stalenessMin}`}>
                        <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                          {cell.k === 'all' ? `All (${cell.effectiveK})` : `K=${cell.effectiveK}`}
                        </td>
                        <td className="py-2 px-2 text-right text-slate-600 dark:text-slate-400">
                          {cell.stalenessMin} min
                        </td>
                        <td className="py-2 px-2 text-right text-slate-800 dark:text-slate-200">
                          {formatCiSec(
                            cell.busiestRegretSec.mean,
                            cell.busiestRegretSec.ciLow,
                            cell.busiestRegretSec.ciHigh,
                          )}
                        </td>
                        <td className="py-2 px-2 text-right text-slate-800 dark:text-slate-200">
                          {formatCiSec(
                            cell.randomRegretSec.mean,
                            cell.randomRegretSec.ciLow,
                            cell.randomRegretSec.ciHigh,
                          )}
                        </td>
                        <td className="py-2 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {formatCiSec(
                            cell.pairedDiffRandomMinusBusiestSec.mean,
                            cell.pairedDiffRandomMinusBusiestSec.ciLow,
                            cell.pairedDiffRandomMinusBusiestSec.ciHigh,
                            true,
                          )}
                        </td>
                        <td className="py-2 pl-3 font-sans text-slate-700 dark:text-slate-300">
                          {cell.verdictText}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
