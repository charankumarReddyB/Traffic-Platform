import { OSM_NETWORK_LABEL, SAMPLE_CITY_LABEL, type RoadNetwork } from '../engine';

export type DataSourceKind =
  | 'openstreetmap'
  | 'simulated'
  | 'sample'
  | 'historical'
  | 'future';

interface DataSourceBadgeProps {
  kind: DataSourceKind;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Unmistakable source badge labeling data provenance on every page:
 * OPENSTREETMAP, SIMULATED, SAMPLE, HISTORICAL, or FUTURE WORK.
 * Never claims live or real-time traffic.
 */
export function DataSourceBadge({ kind, size = 'sm', className = '' }: DataSourceBadgeProps) {
  const sizeClass =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px]'
      : 'px-2 py-0.5 text-[11px]';

  if (kind === 'openstreetmap') {
    return (
      <span
        className={`inline-flex items-center rounded border border-emerald-300 dark:border-emerald-800/80 bg-emerald-50 dark:bg-emerald-950/50 font-mono font-semibold tracking-tight text-emerald-800 dark:text-emerald-300 whitespace-nowrap shrink-0 ${sizeClass} ${className}`}
      >
        OPENSTREETMAP
      </span>
    );
  }

  if (kind === 'sample') {
    return (
      <span
        className={`inline-flex items-center rounded border border-sky-300 dark:border-sky-800/80 bg-sky-50 dark:bg-sky-950/50 font-mono font-semibold tracking-tight text-sky-900 dark:text-sky-300 whitespace-nowrap shrink-0 ${sizeClass} ${className}`}
      >
        SAMPLE
      </span>
    );
  }

  if (kind === 'historical') {
    return (
      <span
        className={`inline-flex items-center rounded border border-indigo-300 dark:border-indigo-800/80 bg-indigo-50 dark:bg-indigo-950/50 font-mono font-semibold tracking-tight text-indigo-800 dark:text-indigo-300 whitespace-nowrap shrink-0 ${sizeClass} ${className}`}
      >
        HISTORICAL
      </span>
    );
  }

  if (kind === 'future') {
    return (
      <span
        className={`inline-flex items-center rounded border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 font-mono font-semibold tracking-tight text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0 ${sizeClass} ${className}`}
      >
        FUTURE WORK
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center rounded border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/45 font-mono font-semibold tracking-tight text-amber-900 dark:text-amber-300 whitespace-nowrap shrink-0 ${sizeClass} ${className}`}
    >
      SIMULATED
    </span>
  );
}

interface PagePurposeBannerProps {
  moduleName: string;
  pageTitle: string;
  purpose: string;
  badge: DataSourceKind;
  secondaryBadge?: DataSourceKind;
}

/**
 * Consistent opening banner rendered at the top of every page showing its module,
 * one-line purpose, and OPENSTREETMAP / SIMULATED / SAMPLE provenance badge.
 */
export function PagePurposeBanner({
  moduleName,
  pageTitle,
  purpose,
  badge,
  secondaryBadge,
}: PagePurposeBannerProps) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-blue-700 dark:text-blue-400">{moduleName}</span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{pageTitle}</span>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">{purpose}</p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <DataSourceBadge kind={badge} size="sm" />
        {secondaryBadge && <DataSourceBadge kind={secondaryBadge} size="sm" />}
      </div>
    </div>
  );
}

/**
 * Compact strip displaying the active simulation graph source (OPENSTREETMAP or SAMPLE).
 */
export function GraphSourceStrip({ network }: { network: RoadNetwork | null }) {
  if (!network) return null;
  const isOsm = network.source?.kind === 'osm-overpass';
  const isSample = network.source?.kind === 'sample-city';
  const label = isOsm
    ? OSM_NETWORK_LABEL
    : isSample
      ? SAMPLE_CITY_LABEL
      : network.source?.label ?? 'Loaded road graph, SIMULATED traffic';
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
      <DataSourceBadge kind={isOsm ? 'openstreetmap' : 'sample'} size="xs" />
      <span>{label}</span>
      <span aria-hidden="true">·</span>
      <span>{network.counts.nodes.toLocaleString()} junctions</span>
      <span aria-hidden="true">·</span>
      <span>{network.counts.undirectedEdges.toLocaleString()} roads</span>
    </span>
  );
}
