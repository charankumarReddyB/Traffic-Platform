import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Info,
  Play,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  escapeCsvCell,
  type RoadNetwork,
  type SelfTestSuiteResult,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';

interface VerificationPageProps {
  network: RoadNetwork | null;
  fileName: string | null;
  suiteResult: SelfTestSuiteResult | null;
  onRunAllSelfTests: () => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

type ResultFilter = 'all' | 'passed' | 'failed';

function formatRunDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function downloadVerificationCsv(suite: SelfTestSuiteResult, fileName: string | null) {
  const headers = [
    'run_timestamp_iso',
    'network_file',
    'test_id',
    'test_name',
    'status',
    'duration_ms',
    'summary',
    'details',
  ];
  const rows = suite.results.map((r) => [
    suite.ranAtIso,
    fileName ?? 'network.json',
    r.id,
    r.name,
    r.passed ? 'PASS' : 'FAIL',
    r.durationMs.toFixed(2),
    r.summary,
    r.details.join(' | '),
  ]);
  const csv = [headers, ...rows]
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(','))
    .join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `verification-self-tests-${suite.ranAtIso.slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function VerificationPage({
  network,
  fileName,
  suiteResult,
  onRunAllSelfTests,
  onLoadFromMapArea,
  onUseSampleCity,
}: VerificationPageProps) {
  const [filter, setFilter] = useState<ResultFilter>('all');

  const networkDisplayLabel =
    network?.source?.label ?? fileName ?? 'network.json';

  const filteredResults = useMemo(() => {
    if (!suiteResult) {
      return [];
    }
    if (filter === 'passed') {
      return suiteResult.results.filter((r) => r.passed);
    }
    if (filter === 'failed') {
      return suiteResult.results.filter((r) => !r.passed);
    }
    return suiteResult.results;
  }, [suiteResult, filter]);

  const failedCount = suiteResult ? suiteResult.totalCount - suiteResult.passedCount : 0;

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <DataSourceBadge kind="simulated" size="xs" />
            <GraphSourceStrip network={network} />
            <span>All pass/fail verdicts computed directly by our SIMULATED engine</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Verification
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Executes every built-in self-test across routing, SIMULATED traffic modeling,
            Random Forest prediction, route comparison, public transport fleet and path validation,
            ambulance dispatch rules, and role-based access control predicates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {suiteResult && (
            <button
              type="button"
              onClick={() => downloadVerificationCsv(suiteResult, networkDisplayLabel)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export SIMULATED CSV
            </button>
          )}
          <button
            type="button"
            onClick={onRunAllSelfTests}
            disabled={!network}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Run All Self-Tests
          </button>
        </div>
      </section>

      {/* Explicit Verification Scope & Data Boundaries */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
            <Info className="h-4 w-4 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <span>Verification Scope &amp; Data Boundaries</span>
          </div>
          <div className="flex items-center gap-1.5">
            <DataSourceBadge kind="simulated" size="xs" />
            <DataSourceBadge kind="openstreetmap" size="xs" />
          </div>
        </div>
        <ul className="grid grid-cols-1 gap-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400 md:grid-cols-2">
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Road graph source:</strong>{' '}
            Self-tests execute directly on the active OpenStreetMap Overpass road graph or the
            fallback SAMPLE city grid.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Our engine&apos;s traffic is simulated:</strong>{' '}
            All road loads, BPR travel times, congestion hotspots, scenarios, transit checks, and
            emergency routing checks run on a seeded SIMULATED traffic engine — never live feeds.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">
              AI model trained on simulated data:
            </strong>{' '}
            The in-browser Random Forest regressor trains strictly on synthetic Weeks 1–3 history
            from our simulated traffic model and is evaluated chronologically on held-out Week 4.
          </li>
          <li>
            <strong className="text-slate-900 dark:text-slate-100">Signals are never controlled:</strong>{' '}
            Ambulance dispatch is recommendation only; traffic signals are never controlled or
            preempted, and other drivers are never directed.
          </li>
        </ul>
      </section>

      {!network ? (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
          <ShieldCheck className="mx-auto h-7 w-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Load a Road Network to Run Verification
          </h2>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid)
            to run all graph-dependent and rule-based self-tests and generate a timestamped
            verification report.
          </p>
          <LoadNetworkActionButtons
            onLoadFromMapArea={onLoadFromMapArea}
            onUseSampleCity={onUseSampleCity}
          />
        </section>
      ) : !suiteResult ? (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Ready to Verify</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Click <strong>Run All Self-Tests</strong> above to execute every self-test on{' '}
            <code className="font-mono text-slate-800 dark:text-slate-200">{fileName ?? 'network.json'}</code>.
          </p>
        </section>
      ) : (
        <>
          {/* Summary Metrics Row */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
              <div className="space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Overall Result</div>
                <div
                  className={`flex items-center gap-1.5 font-mono text-xl font-semibold tabular-nums ${
                    suiteResult.allPassed ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {suiteResult.allPassed ? (
                    <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{suiteResult.allPassed ? 'ALL PASS' : 'FAILED'}</span>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Total Tests Passed</div>
                <div className="font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {suiteResult.passedCount} / {suiteResult.totalCount}
                </div>
                <div className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {failedCount} failed · {suiteResult.totalDurationMs.toFixed(1)} ms
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Run Date &amp; Time</div>
                <div className="flex items-center gap-1.5 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  <Clock className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                  <span>{formatRunDateTime(suiteResult.ranAtIso)}</span>
                </div>
                <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 break-all">
                  {suiteResult.ranAtIso}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">Tested Network</div>
                <div
                  className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100"
                  title={networkDisplayLabel}
                >
                  {networkDisplayLabel}
                </div>
                <div className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {network.counts.nodes.toLocaleString()} nodes ·{' '}
                  {network.counts.undirectedEdges.toLocaleString()} roads
                </div>
              </div>
            </div>
          </section>

          {/* Filter Bar & Full Self-Test List */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Self-Test Results ({filteredResults.length} shown of {suiteResult.totalCount})
              </div>

              <div
                className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1"
                role="tablist"
                aria-label="Filter verification results"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'all'}
                  onClick={() => setFilter('all')}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    filter === 'all'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  All ({suiteResult.totalCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'passed'}
                  onClick={() => setFilter('passed')}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    filter === 'passed'
                      ? 'bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Passed ({suiteResult.passedCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'failed'}
                  onClick={() => setFilter('failed')}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    filter === 'failed'
                      ? 'bg-white dark:bg-slate-900 text-red-800 dark:text-red-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Failed ({failedCount})
                </button>
              </div>
            </div>

            {filteredResults.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No self-tests match the selected filter.
              </div>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredResults.map((test) => (
                  <li key={test.id} className="px-5 py-4 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {test.passed ? (
                          <CheckCircle2
                            className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                        ) : (
                          <XCircle
                            className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {test.name}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-300">{test.summary}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 font-mono text-xs tabular-nums shrink-0">
                        <span
                          className={
                            test.passed
                              ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                              : 'font-semibold text-red-700 dark:text-red-400'
                          }
                        >
                          {test.passed ? 'PASS' : 'FAIL'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">{test.durationMs.toFixed(1)} ms</span>
                      </div>
                    </div>

                    {test.details.length > 0 && (
                      <ul className="ml-6.5 space-y-1 border-t border-slate-100 dark:border-slate-800/80 pt-2 text-xs text-slate-600 dark:text-slate-400">
                        {test.details.map((line, idx) => (
                          <li key={idx} className="font-mono text-[11px] leading-relaxed break-words">
                            {line}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
