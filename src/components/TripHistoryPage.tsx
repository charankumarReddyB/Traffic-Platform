import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, RotateCcw } from 'lucide-react';
import {
  DAY_NAMES,
  type AmbulanceSeverity,
  type AmbulanceTripRecord,
} from '../engine';

interface TripHistoryPageProps {
  trips: AmbulanceTripRecord[];
  isAdminView?: boolean;
  isLocalSession?: boolean;
  onReturnToConsole: () => void;
}

function formatClockMinutes(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso || '—';
  }
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function toLocalDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function severityLabel(severity: AmbulanceSeverity): string {
  if (severity === 'critical') return 'Critical';
  if (severity === 'urgent') return 'Urgent';
  return 'Routine';
}

export default function TripHistoryPage({
  trips,
  isAdminView = false,
  isLocalSession = false,
  onReturnToConsole,
}: TripHistoryPageProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'Completed' | 'Cancelled'>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | AmbulanceSeverity>('all');
  const [ambulanceFilter, setAmbulanceFilter] = useState<string>('all');
  const [dateFilter, setDateFilter] = useState<string>('');

  const availableAmbulanceCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const t of trips) {
      const code = (t.ambulanceCode ?? '').trim();
      if (code.length > 0) {
        codes.add(code);
      }
    }
    return Array.from(codes).sort((a, b) => a.localeCompare(b));
  }, [trips]);

  const filteredTrips = useMemo(() => {
    return trips.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) {
        return false;
      }
      if (severityFilter !== 'all' && t.severity !== severityFilter) {
        return false;
      }
      if (ambulanceFilter !== 'all') {
        const code = (t.ambulanceCode ?? '').trim();
        if (ambulanceFilter === '__unassigned__') {
          if (code.length > 0) return false;
        } else if (code !== ambulanceFilter) {
          return false;
        }
      }
      if (dateFilter) {
        const tripDate = toLocalDateKey(t.endedAtIso || t.createdAtIso);
        if (tripDate !== dateFilter) {
          return false;
        }
      }
      return true;
    });
  }, [trips, statusFilter, severityFilter, ambulanceFilter, dateFilter]);

  const hasActiveFilters =
    statusFilter !== 'all' ||
    severityFilter !== 'all' ||
    ambulanceFilter !== 'all' ||
    dateFilter !== '';

  function clearFilters() {
    setStatusFilter('all');
    setSeverityFilter('all');
    setAmbulanceFilter('all');
    setDateFilter('');
  }

  const stats = useMemo(() => {
    const completed = trips.filter((t) => t.status === 'Completed');
    const cancelled = trips.filter((t) => t.status === 'Cancelled');
    const meanEta =
      completed.length > 0
        ? completed.reduce((acc, t) => acc + t.plannedEtaMinutes, 0) / completed.length
        : null;
    return {
      total: trips.length,
      completedCount: completed.length,
      cancelledCount: cancelled.length,
      meanCompletedEta: meanEta,
    };
  }, [trips]);

  return (
    <div className="space-y-6">
      {/* Mandatory Safety & Simulation Banner */}
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <div>
            <span className="font-semibold">
              Recommendation only: no traffic signals or other drivers are controlled.
            </span>{' '}
            Saved records reflect <span className="font-semibold">SIMULATED</span> trips and
            editable queue-bypass assumptions (ASSUMPTION, not measured).
          </div>
        </div>
        <button
          type="button"
          onClick={onReturnToConsole}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 dark:border-amber-700/80 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-amber-100/50 dark:hover:bg-amber-900/40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" aria-hidden="true" />
          Back to Ambulance Console
        </button>
      </div>

      {/* Header & Summary Metrics */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Ambulance Trip History (SIMULATED)
            </h1>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {isAdminView
                ? 'Administrator oversight view: displaying immutable simulated ambulance trip records across authorized ambulance units from Firestore (/ambulanceTrips) with full ambulance code and operator attribution.'
                : 'Ambulance operator view: showing only your own immutable simulated ambulance trip records from Firestore (/ambulanceTrips). Firestore security rules block access from other accounts.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Saved Trips</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {stats.total}
            </div>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Completed</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {stats.completedCount}
            </div>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Cancelled</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-700 dark:text-red-400">
              {stats.cancelledCount}
            </div>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">Mean Completed SIM ETA</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {stats.meanCompletedEta !== null ? `${stats.meanCompletedEta.toFixed(2)} m` : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* Filters & History Table */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>Ambulance ID:</span>
              <select
                value={ambulanceFilter}
                onChange={(e) => setAmbulanceFilter(e.target.value)}
                aria-label="Filter by Ambulance ID"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                <option value="all">All Units</option>
                {availableAmbulanceCodes.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
                <option value="__unassigned__">Unassigned / Admin</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>Date:</span>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                aria-label="Filter by Date"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>Trip Status:</span>
              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'Completed' | 'Cancelled')
                }
                aria-label="Filter by Trip Status"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                <option value="all">All</option>
                <option value="Completed">Completed</option>
                <option value="Cancelled">Cancelled</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>Severity:</span>
              <select
                value={severityFilter}
                onChange={(e) =>
                  setSeverityFilter(e.target.value as 'all' | AmbulanceSeverity)
                }
                aria-label="Filter by Severity"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                <option value="all">All</option>
                <option value="critical">Critical</option>
                <option value="urgent">Urgent</option>
                <option value="routine">Routine</option>
              </select>
            </label>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Clear Filters
              </button>
            )}
          </div>

          <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
            Showing {filteredTrips.length} of {trips.length} trips
          </span>
        </div>

        {filteredTrips.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
            {trips.length === 0
              ? 'No simulated ambulance trips have been completed or cancelled yet. Run a trip from the Ambulance Console to record history.'
              : 'No saved trips match the current filters.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Trip ID</th>
                  <th className="py-2.5 pr-4 font-medium">Ambulance ID</th>
                  {isAdminView && <th className="py-2.5 pr-4 font-medium">Operator Name &amp; UID</th>}
                  <th className="py-2.5 pr-4 font-medium">Origin</th>
                  <th className="py-2.5 pr-4 font-medium">Destination Hospital</th>
                  <th className="py-2.5 pr-4 font-medium">Severity</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Distance</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Est. Travel Time</th>
                  <th className="py-2.5 pr-4 font-medium">Trip Status</th>
                  <th className="py-2.5 font-medium">Date &amp; Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredTrips.map((trip) => (
                  <tr key={trip.id} className="align-top">
                    <td className="py-3 pr-4">
                      <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {trip.id}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {DAY_NAMES[trip.dayOfWeek]} {formatClockMinutes(trip.departureClockMinutes)}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                        {trip.ambulanceCode && trip.ambulanceCode.trim().length > 0
                          ? trip.ambulanceCode
                          : 'Admin / Unassigned'}
                      </span>
                    </td>
                    {isAdminView && (
                      <td className="py-3 pr-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {trip.operatorName && trip.operatorName.trim().length > 0
                            ? trip.operatorName
                            : 'Recorded Operator'}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                          {trip.operatorUid || '—'}
                        </div>
                      </td>
                    )}
                    <td className="py-3 pr-4">
                      <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {trip.originNodeId}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {trip.originSource === 'gps' ? 'Browser GPS' : 'Manual'}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {trip.hospitalName}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        Node {trip.destinationNodeId} · {trip.routeNodeCount} nodes
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <div
                        className={`font-semibold ${
                          trip.severity === 'critical'
                            ? 'text-red-700 dark:text-red-400'
                            : trip.severity === 'urgent'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-blue-700 dark:text-blue-400'
                        }`}
                      >
                        {severityLabel(trip.severity)}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        bypass {trip.bypassShareUsed.toFixed(2)}
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {trip.distanceKm.toFixed(2)} km
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {trip.plannedEtaMinutes.toFixed(2)} min
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        sim {trip.simulatedElapsedMinutes.toFixed(2)} min
                      </div>
                    </td>
                    <td className="py-3 pr-4 whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          trip.status === 'Completed'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {trip.status}
                      </span>
                    </td>
                    <td className="py-3 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400 space-y-0.5 whitespace-nowrap">
                      <div>End: {formatTimestamp(trip.endedAtIso)}</div>
                      <div>Start: {formatTimestamp(trip.startedAtIso)}</div>
                      <div>Log: {formatTimestamp(trip.createdAtIso)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
