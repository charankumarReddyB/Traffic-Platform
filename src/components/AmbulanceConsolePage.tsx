import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  History,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Square,
  Upload,
} from 'lucide-react';
import {
  AMBULANCE_SEVERITIES,
  DAY_NAMES,
  DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  interpolateAmbulancePosition,
  planAmbulanceRoute,
  resolveGpsStartLocation,
  transitionTripStatus,
  type AmbulanceBypassAssumptions,
  type AmbulanceRouteRecommendation,
  type AmbulanceSeverity,
  type AmbulanceTripRecord,
  type AmbulanceTripStatus,
  type BprCostConfig,
  type CongestionThresholds,
  type DayOfWeek,
  type GpsLocationResolution,
  type RoadIncident,
  type RoadNetwork,
  type StartLocationSource,
  type TrafficModelConfig,
} from '../engine';
import AmbulanceMap from './AmbulanceMap';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput } from './PlaceAutocompleteInput';

interface AmbulanceConsolePageProps {
  network: RoadNetwork | null;
  timeOfDayMinutes: number;
  dayOfWeek: DayOfWeek;
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  incidents: ReadonlyMap<number, RoadIncident>;
  bypassAssumptions: AmbulanceBypassAssumptions;
  tripHistoryCount: number;
  onTimeChange: (minutes: number) => void;
  onDayChange: (day: DayOfWeek) => void;
  onBypassAssumptionsChange: (next: AmbulanceBypassAssumptions) => void;
  onSaveTripRecord: (record: AmbulanceTripRecord) => void;
  canRecordTrip?: boolean;
  onOpenTripHistory: () => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

const SPEED_OPTIONS = [1, 5, 15, 60] as const;

function formatClockMinutes(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function severityLabel(severity: AmbulanceSeverity): string {
  if (severity === 'critical') return 'Critical';
  if (severity === 'urgent') return 'Urgent';
  return 'Routine';
}

function statusTextClass(status: AmbulanceTripStatus): string {
  switch (status) {
    case 'Ready':
      return 'text-slate-800 dark:text-slate-200';
    case 'Active':
      return 'text-blue-700 dark:text-blue-400';
    case 'Completed':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Cancelled':
      return 'text-red-700 dark:text-red-400';
  }
}

function levelColorClass(level: string): string {
  switch (level) {
    case 'red':
      return 'text-red-700 dark:text-red-400';
    case 'yellow':
      return 'text-amber-700 dark:text-amber-400';
    case 'closed':
      return 'text-slate-900 dark:text-slate-100';
    default:
      return 'text-emerald-700 dark:text-emerald-400';
  }
}

export default function AmbulanceConsolePage({
  network,
  timeOfDayMinutes,
  dayOfWeek,
  trafficConfig,
  bprConfig,
  thresholds,
  incidents,
  bypassAssumptions,
  tripHistoryCount,
  onTimeChange,
  onDayChange,
  onBypassAssumptionsChange,
  onSaveTripRecord,
  canRecordTrip = true,
  onOpenTripHistory,
  onLoadFromMapArea,
  onUseSampleCity,
}: AmbulanceConsolePageProps) {
  const [selectedHospitalIdx, setSelectedHospitalIdx] = useState<number>(0);
  const [fallbackDestNodeId, setFallbackDestNodeId] = useState<string>('');
  const [originId, setOriginId] = useState<string>('');
  const [originSource, setOriginSource] = useState<StartLocationSource>('manual');
  const [severity, setSeverity] = useState<AmbulanceSeverity>('critical');

  // Browser GPS state
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'requesting' | 'resolved' | 'fallback'>(
    'idle',
  );
  const [gpsMessage, setGpsMessage] = useState<string>(
    'Request browser GPS to locate your start junction, or pick a junction manually on the map or list.',
  );
  const [gpsResolution, setGpsResolution] = useState<GpsLocationResolution | null>(null);

  // Active trip lifecycle & playback state
  const [tripId, setTripId] = useState<string>(() => `AMB-${Date.now().toString(36).toUpperCase()}`);
  const [tripStatus, setTripStatus] = useState<AmbulanceTripStatus>('Ready');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [createdAtIso, setCreatedAtIso] = useState<string>(() => new Date().toISOString());
  const [startedAtIso, setStartedAtIso] = useState<string | null>(null);
  const [endedAtIso, setEndedAtIso] = useState<string | null>(null);

  // Frozen snapshot of the route once dispatched (Active / Completed / Cancelled)
  const [selectedRouteChoice, setSelectedRouteChoice] = useState<'primary' | 'alternative'>('primary');
  const [lockedRecommendation, setLockedRecommendation] =
    useState<AmbulanceRouteRecommendation | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(15);
  const [elapsedSimulatedMin, setElapsedSimulatedMin] = useState<number>(0);

  // Reset selections cleanly whenever a new network.json is loaded
  useEffect(() => {
    if (!network || network.nodeIds.length === 0) {
      setOriginId('');
      setFallbackDestNodeId('');
      setLockedRecommendation(null);
      setTripStatus('Ready');
      setIsPlaying(false);
      setElapsedSimulatedMin(0);
      return;
    }

    setSelectedHospitalIdx(0);
    const defaultDest =
      network.hospitals.length > 0
        ? network.hospitals[0].nodeId
        : network.nodeIds[network.nodeIds.length - 1];
    setFallbackDestNodeId(defaultDest);

    // Pick a default start junction different from the destination hospital
    const defaultStart =
      network.nodeIds.find((id) => id !== defaultDest) ?? network.nodeIds[0];
    setOriginId(defaultStart);
    setOriginSource('manual');
    setGpsStatus('idle');
    setGpsResolution(null);
    setGpsMessage(
      'Click "Use Browser GPS" to request location permission, or pick a start junction on the map or list.',
    );

    setTripId(`AMB-${Date.now().toString(36).toUpperCase()}`);
    setTripStatus('Ready');
    setStatusError(null);
    setCreatedAtIso(new Date().toISOString());
    setStartedAtIso(null);
    setEndedAtIso(null);
    setLockedRecommendation(null);
    setSelectedRouteChoice('primary');
    setIsPlaying(false);
    setElapsedSimulatedMin(0);
  }, [network]);

  const activeHospital = useMemo(() => {
    if (!network) return null;
    if (network.hospitals.length > 0) {
      const idx = Math.min(selectedHospitalIdx, network.hospitals.length - 1);
      return network.hospitals[Math.max(0, idx)];
    }
    return null;
  }, [network, selectedHospitalIdx]);

  const destinationId = activeHospital ? activeHospital.nodeId : fallbackDestNodeId;
  const hospitalName = activeHospital
    ? activeHospital.name
    : destinationId
      ? `Junction ${destinationId}`
      : 'None';

  // Live preview route recommendation while status === 'Ready'
  const liveRecommendation = useMemo(() => {
    if (!network || !originId || !destinationId) {
      return null;
    }
    return planAmbulanceRoute(
      network,
      originId,
      destinationId,
      hospitalName,
      severity,
      bypassAssumptions,
      timeOfDayMinutes,
      dayOfWeek,
      trafficConfig,
      bprConfig,
      thresholds,
      incidents,
    );
  }, [
    network,
    originId,
    destinationId,
    hospitalName,
    severity,
    bypassAssumptions,
    timeOfDayMinutes,
    dayOfWeek,
    trafficConfig,
    bprConfig,
    thresholds,
    incidents,
  ]);

  const activeReadyRecommendation = useMemo<AmbulanceRouteRecommendation | null>(() => {
    if (!liveRecommendation) {
      return null;
    }
    if (
      selectedRouteChoice === 'alternative' &&
      liveRecommendation.ok &&
      liveRecommendation.alternativeRoute
    ) {
      const alt = liveRecommendation.alternativeRoute;
      return {
        ...liveRecommendation,
        totalDistanceKm: alt.totalDistanceKm,
        etaMinutes: alt.etaMinutes,
        etaSavedVsRoutineMin:
          liveRecommendation.routineEtaMinutes !== null
            ? liveRecommendation.routineEtaMinutes - alt.etaMinutes
            : null,
        estimatedArrivalClockMin: liveRecommendation.departureTimeMinutes + alt.etaMinutes,
        pathNodeIds: alt.pathNodeIds,
        segments: alt.segments,
        congestedSegmentCount: alt.congestedSegmentCount,
      };
    }
    return liveRecommendation;
  }, [liveRecommendation, selectedRouteChoice]);

  useEffect(() => {
    if (
      selectedRouteChoice === 'alternative' &&
      (!liveRecommendation || !liveRecommendation.ok || !liveRecommendation.alternativeRoute)
    ) {
      setSelectedRouteChoice('primary');
    }
  }, [liveRecommendation, selectedRouteChoice]);

  const displayedRecommendation =
    tripStatus === 'Ready' ? activeReadyRecommendation : lockedRecommendation;

  const secondaryRouteOverlay = useMemo(() => {
    if (!liveRecommendation || !liveRecommendation.ok) {
      return null;
    }
    if (tripStatus !== 'Ready') {
      return null;
    }
    if (selectedRouteChoice === 'primary' && liveRecommendation.alternativeRoute) {
      const alt = liveRecommendation.alternativeRoute;
      return {
        label: 'Alternative Route Avoiding Congestion (SIMULATED)',
        pathNodeIds: alt.pathNodeIds,
        totalDistanceKm: alt.totalDistanceKm,
        etaMinutes: alt.etaMinutes,
      };
    }
    if (selectedRouteChoice === 'alternative' && liveRecommendation.alternativeRoute) {
      return {
        label: 'Primary Congested Route (SIMULATED)',
        pathNodeIds: liveRecommendation.pathNodeIds,
        totalDistanceKm: liveRecommendation.totalDistanceKm,
        etaMinutes: liveRecommendation.etaMinutes,
      };
    }
    return null;
  }, [liveRecommendation, tripStatus, selectedRouteChoice]);

  const ambulancePosition = useMemo(() => {
    if (!network || !displayedRecommendation || !displayedRecommendation.ok) {
      return null;
    }
    return interpolateAmbulancePosition(network, displayedRecommendation, elapsedSimulatedMin);
  }, [network, displayedRecommendation, elapsedSimulatedMin]);

  // Ref tracking elapsed time & one-time completion guard to avoid side effects inside React updaters
  const elapsedRef = useRef<number>(0);
  elapsedRef.current = elapsedSimulatedMin;
  const completedTripIdRef = useRef<string | null>(null);

  // Ref for latest save callback + trip metadata to avoid stale closures on completion
  const completionMetaRef = useRef({
    tripId,
    originSource,
    createdAtIso,
    startedAtIso,
    onSaveTripRecord,
    canRecordTrip,
  });
  completionMetaRef.current = {
    tripId,
    originSource,
    createdAtIso,
    startedAtIso,
    onSaveTripRecord,
    canRecordTrip,
  };

  // Simulated movement animation loop (runs only while Active and Playing)
  useEffect(() => {
    if (tripStatus !== 'Active' || !isPlaying || !lockedRecommendation || !lockedRecommendation.ok) {
      return;
    }

    const totalEtaMin = lockedRecommendation.etaMinutes;
    let rafId = 0;
    let lastTimestamp = performance.now();

    const step = (now: number) => {
      const deltaRealSec = Math.min(0.25, Math.max(0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      // 1x = 1 simulated second per 1 real second (deltaRealSec / 60 simulated minutes)
      const deltaSimMin = (deltaRealSec / 60) * speedMultiplier;
      const next = elapsedRef.current + deltaSimMin;

      if (next >= totalEtaMin) {
        elapsedRef.current = totalEtaMin;
        setElapsedSimulatedMin(totalEtaMin);

        const meta = completionMetaRef.current;
        if (completedTripIdRef.current !== meta.tripId) {
          completedTripIdRef.current = meta.tripId;
          const tr = transitionTripStatus('Active', 'Completed');
          if (tr.ok) {
            const finishedIso = new Date().toISOString();
            setTripStatus('Completed');
            setIsPlaying(false);
            setEndedAtIso(finishedIso);

            if (meta.canRecordTrip) {
              meta.onSaveTripRecord({
                id: meta.tripId,
                severity: lockedRecommendation.severity,
                bypassShareUsed: lockedRecommendation.bypassShare,
                status: 'Completed',
                originNodeId: lockedRecommendation.originId,
                originSource: meta.originSource,
                hospitalName: lockedRecommendation.hospitalName,
                destinationNodeId: lockedRecommendation.destinationId,
                distanceKm: lockedRecommendation.totalDistanceKm,
                plannedEtaMinutes: lockedRecommendation.etaMinutes,
                simulatedElapsedMinutes: totalEtaMin,
                departureClockMinutes: lockedRecommendation.departureTimeMinutes,
                dayOfWeek: lockedRecommendation.dayOfWeek,
                createdAtIso: meta.createdAtIso,
                startedAtIso: meta.startedAtIso ?? finishedIso,
                endedAtIso: finishedIso,
                routeNodeCount: lockedRecommendation.pathNodeIds.length,
              });
            }
          }
        }
        return;
      }

      elapsedRef.current = next;
      setElapsedSimulatedMin(next);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [tripStatus, isPlaying, speedMultiplier, lockedRecommendation]);

  function handleRequestGps() {
    if (!network || tripStatus !== 'Ready') {
      return;
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsStatus('fallback');
      setGpsResolution(null);
      setGpsMessage(
        'Browser geolocation is unavailable in this environment. Pick a start junction on the map or from the list below.',
      );
      return;
    }

    setGpsStatus('requesting');
    setGpsMessage('Requesting browser GPS permission...');

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const resolution = resolveGpsStartLocation(
          network,
          pos.coords.latitude,
          pos.coords.longitude,
        );
        setGpsResolution(resolution);

        if (resolution.insideMapArea && resolution.nearestNode) {
          setOriginId(resolution.nearestNode.id);
          setOriginSource('gps');
          setGpsStatus('resolved');
          setGpsMessage(resolution.reason);
        } else {
          setGpsStatus('fallback');
          setGpsMessage(resolution.reason);
        }
      },
      (err) => {
        setGpsStatus('fallback');
        setGpsResolution(null);
        if (err.code === err.PERMISSION_DENIED) {
          setGpsMessage(
            'Browser GPS permission was denied. Please pick a start junction on the map or from the list below.',
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsMessage(
            'GPS position could not be determined. Please pick a start junction on the map or from the list below.',
          );
        } else {
          setGpsMessage(
            'GPS request timed out. Please pick a start junction on the map or from the list below.',
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 0,
      },
    );
  }

  function handleManualPickOrigin(nodeId: string) {
    if (tripStatus !== 'Ready') {
      return;
    }
    setOriginId(nodeId);
    setOriginSource('manual');
  }

  function handleStartOrResume() {
    setStatusError(null);

    if (tripStatus === 'Ready') {
      if (!activeReadyRecommendation || !activeReadyRecommendation.ok) {
        setStatusError(
          activeReadyRecommendation?.error ?? 'Cannot start trip: no valid route to destination.',
        );
        return;
      }

      const tr = transitionTripStatus(tripStatus, 'Active');
      if (!tr.ok) {
        setStatusError(tr.error);
        return;
      }

      const nowIso = new Date().toISOString();
      setLockedRecommendation(activeReadyRecommendation);
      setStartedAtIso(nowIso);
      setEndedAtIso(null);
      setElapsedSimulatedMin(0);

      // Handle zero-duration route (start === hospital node) cleanly through Active -> Completed
      if (activeReadyRecommendation.etaMinutes <= 0) {
        const doneTr = transitionTripStatus('Active', 'Completed');
        if (doneTr.ok) {
          setTripStatus('Completed');
          setIsPlaying(false);
          setEndedAtIso(nowIso);
          if (canRecordTrip) {
            onSaveTripRecord({
              id: tripId,
              severity: activeReadyRecommendation.severity,
              bypassShareUsed: activeReadyRecommendation.bypassShare,
              status: 'Completed',
              originNodeId: activeReadyRecommendation.originId,
              originSource,
              hospitalName: activeReadyRecommendation.hospitalName,
              destinationNodeId: activeReadyRecommendation.destinationId,
              distanceKm: activeReadyRecommendation.totalDistanceKm,
              plannedEtaMinutes: 0,
              simulatedElapsedMinutes: 0,
              departureClockMinutes: activeReadyRecommendation.departureTimeMinutes,
              dayOfWeek: activeReadyRecommendation.dayOfWeek,
              createdAtIso,
              startedAtIso: nowIso,
              endedAtIso: nowIso,
              routeNodeCount: activeReadyRecommendation.pathNodeIds.length,
            });
          }
        }
        return;
      }

      setTripStatus('Active');
      setIsPlaying(true);
      return;
    }

    if (tripStatus === 'Active') {
      setIsPlaying(true);
    }
  }

  function handlePause() {
    if (tripStatus === 'Active') {
      setIsPlaying(false);
    }
  }

  function handleCancelTrip() {
    setStatusError(null);
    const tr = transitionTripStatus(tripStatus, 'Cancelled');
    if (!tr.ok) {
      setStatusError(tr.error);
      return;
    }

    const cancelledIso = new Date().toISOString();
    setTripStatus('Cancelled');
    setIsPlaying(false);
    setEndedAtIso(cancelledIso);

    if (canRecordTrip && lockedRecommendation && lockedRecommendation.ok) {
      onSaveTripRecord({
        id: tripId,
        severity: lockedRecommendation.severity,
        bypassShareUsed: lockedRecommendation.bypassShare,
        status: 'Cancelled',
        originNodeId: lockedRecommendation.originId,
        originSource,
        hospitalName: lockedRecommendation.hospitalName,
        destinationNodeId: lockedRecommendation.destinationId,
        distanceKm: lockedRecommendation.totalDistanceKm,
        plannedEtaMinutes: lockedRecommendation.etaMinutes,
        simulatedElapsedMinutes: elapsedSimulatedMin,
        departureClockMinutes: lockedRecommendation.departureTimeMinutes,
        dayOfWeek: lockedRecommendation.dayOfWeek,
        createdAtIso,
        startedAtIso: startedAtIso ?? cancelledIso,
        endedAtIso: cancelledIso,
        routeNodeCount: lockedRecommendation.pathNodeIds.length,
      });
    }
  }

  function handlePrepareNewTrip() {
    setTripId(`AMB-${Date.now().toString(36).toUpperCase()}`);
    setTripStatus('Ready');
    setStatusError(null);
    setCreatedAtIso(new Date().toISOString());
    setStartedAtIso(null);
    setEndedAtIso(null);
    setLockedRecommendation(null);
    setIsPlaying(false);
    setElapsedSimulatedMin(0);
  }

  function updateBypassField(field: AmbulanceSeverity, rawValue: string) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clamped = Math.max(0, Math.min(1, parsed));
    onBypassAssumptionsChange({ ...bypassAssumptions, [field]: clamped });
  }

  const bypassOrderWarning =
    bypassAssumptions.critical < bypassAssumptions.urgent ||
    bypassAssumptions.urgent < bypassAssumptions.routine;

  if (!network) {
    return (
      <div className="space-y-6">
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <div>
            <span className="font-semibold">
              Recommendation only: no traffic signals or other drivers are controlled.
            </span>{' '}
            All ambulance routes, ETAs, and movement playback are SIMULATED.
          </div>
        </div>

        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Ambulance Route Console (SIMULATED)
          </h1>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
            Load OpenStreetMap roads and hospitals from Traffic Map (or generate the fallback SAMPLE
            city grid) to choose a destination hospital, test editable queue-bypass assumptions, and
            simulate ambulance movement along the recommended route.
          </p>
          <LoadNetworkActionButtons
            onLoadFromMapArea={onLoadFromMapArea}
            onUseSampleCity={onUseSampleCity}
          />
        </section>
      </div>
    );
  }

  const progressPercent =
    ambulancePosition !== null ? Math.round(ambulancePosition.progressRatio * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Mandatory Safety & Simulation Banner */}
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <DataSourceBadge kind="simulated" size="xs" />
              <GraphSourceStrip network={network} />
            </div>
            <div>
              <span className="font-semibold">
                Recommendation only: no traffic signals or other drivers are controlled.
              </span>{' '}
              All road loads, queue-bypass ETAs, and vehicle movement are{' '}
              <span className="font-semibold">SIMULATED</span>.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenTripHistory}
          className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 dark:border-amber-700/80 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-amber-100/50 dark:hover:bg-amber-900/40 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <History className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" aria-hidden="true" />
          Trip History ({tripHistoryCount})
        </button>
      </div>

      {/* Main Two-Column Console Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Dispatch Inputs, GPS Start Location, and Queue-Bypass Assumptions */}
        <div className="space-y-5 lg:col-span-4">
          {/* Dispatch Setup Card */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h1 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Ambulance Dispatch (SIMULATED)
              </h1>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">{tripId}</span>
            </div>

            {!canRecordTrip && (
              <div className="rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
                Administrator oversight preview: Firestore security rules permit creating saved trip records ONLY for active Ambulance Operator accounts with an assigned ambulance code.
              </div>
            )}

            {tripStatus !== 'Ready' && (
              <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 text-xs text-slate-600 dark:text-slate-400">
                Dispatch settings are locked while trip status is{' '}
                <span className={`font-semibold ${statusTextClass(tripStatus)}`}>{tripStatus}</span>.
              </div>
            )}

            {/* Hospital Destination Selector */}
            <div className="space-y-1.5">
              <label
                htmlFor="ambulance-hospital-select"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Destination Hospital
              </label>
              {network.hospitals.length > 0 ? (
                <select
                  id="ambulance-hospital-select"
                  value={selectedHospitalIdx}
                  disabled={tripStatus !== 'Ready'}
                  onChange={(e) => setSelectedHospitalIdx(Number(e.target.value))}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-500"
                >
                  {network.hospitals.map((h, idx) => (
                    <option key={`${h.nodeId}-${idx}`} value={idx}>
                      {h.name} (Node {h.nodeId})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    No hospitals are defined in this network.json; choose any destination junction:
                  </p>
                  <select
                    id="ambulance-hospital-select"
                    value={fallbackDestNodeId}
                    disabled={tripStatus !== 'Ready'}
                    onChange={(e) => setFallbackDestNodeId(e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-800"
                  >
                    {network.nodeIds.map((id) => (
                      <option key={id} value={id}>
                        Junction {id}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Severity Selector */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Incident Severity (sets queue-bypass share only)
              </div>
              <div className="grid grid-cols-3 gap-2">
                {AMBULANCE_SEVERITIES.map((sev) => {
                  const active = severity === sev;
                  const share = bypassAssumptions[sev];
                  return (
                    <button
                      key={sev}
                      type="button"
                      disabled={tripStatus !== 'Ready'}
                      onClick={() => setSeverity(sev)}
                      className={`rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer disabled:cursor-not-allowed ${
                        active
                          ? sev === 'critical'
                            ? 'border-red-600 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                            : sev === 'urgent'
                              ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/35 text-amber-950 dark:text-amber-200'
                              : 'border-blue-700 dark:border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-950 dark:text-blue-200'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="text-xs font-semibold">{severityLabel(sev)}</div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums opacity-80">
                        bypass {share.toFixed(2)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Starting Location: Browser GPS + Manual Fallback */}
            <div className="space-y-2 border-t border-slate-100 dark:border-slate-800/80 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Starting Location</span>
                <button
                  type="button"
                  disabled={tripStatus !== 'Ready' || gpsStatus === 'requesting'}
                  onClick={handleRequestGps}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  <Crosshair className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                  {gpsStatus === 'requesting' ? 'Locating...' : 'Use Browser GPS'}
                </button>
              </div>

              <div
                className={`rounded-md border px-3 py-2 text-xs leading-relaxed ${
                  gpsStatus === 'resolved'
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                    : gpsStatus === 'fallback'
                      ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-200'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400'
                }`}
              >
                {gpsMessage}
              </div>

              {tripStatus === 'Ready' && (
                <GraphPlaceSearchInput
                  id="ambulance-start-place-search"
                  label="Search Starting Place"
                  network={network}
                  placeholder="Search loaded road name, hospital, or junction ID..."
                  onSnapNode={(nodeId) => handleManualPickOrigin(nodeId)}
                />
              )}

              <div className="space-y-1">
                <label
                  htmlFor="ambulance-start-junction"
                  className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400"
                >
                  <span>Start Junction (or click map)</span>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Source: {originSource === 'gps' ? 'GPS snapped' : 'Manual'}
                  </span>
                </label>
                <select
                  id="ambulance-start-junction"
                  value={originId}
                  disabled={tripStatus !== 'Ready'}
                  onChange={(e) => handleManualPickOrigin(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-500"
                >
                  {network.nodeIds.map((id) => (
                    <option key={id} value={id}>
                      Junction {id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* SIMULATED Traffic Clock */}
            <div className="space-y-2 border-t border-slate-100 dark:border-slate-800/80 pt-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">SIMULATED Traffic Clock</span>
                <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {DAY_NAMES[dayOfWeek]} {formatClockMinutes(timeOfDayMinutes)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1425}
                step={15}
                disabled={tripStatus !== 'Ready'}
                value={timeOfDayMinutes}
                onChange={(e) => onTimeChange(Number(e.target.value))}
                aria-label="SIMULATED departure hour"
                className="w-full accent-blue-700 disabled:opacity-50"
              />
              <div className="flex items-center gap-2">
                <label htmlFor="ambulance-day-select" className="text-xs text-slate-600 dark:text-slate-400">
                  Day:
                </label>
                <select
                  id="ambulance-day-select"
                  value={dayOfWeek}
                  disabled={tripStatus !== 'Ready'}
                  onChange={(e) => onDayChange(Number(e.target.value) as DayOfWeek)}
                  className="flex-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-800"
                >
                  {DAY_NAMES.map((name, idx) => (
                    <option key={name} value={idx}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Editable Queue-Bypass Assumptions Card */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Queue-Bypass Shares
                </h2>
                <p className="mt-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  ASSUMPTION, not measured
                </p>
              </div>
              <button
                type="button"
                disabled={tripStatus !== 'Ready'}
                onClick={() =>
                  onBypassAssumptionsChange({ ...DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS })
                }
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset
              </button>
            </div>

            <p className="font-mono text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
              time = freeFlow * (1 + {bprConfig.bprAlpha} * load^{bprConfig.bprBeta} * (1 - bypass))
            </p>

            <div className="grid grid-cols-3 gap-3">
              {AMBULANCE_SEVERITIES.map((sev) => (
                <label key={sev} className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    {severityLabel(sev)}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={tripStatus !== 'Ready'}
                    value={bypassAssumptions[sev]}
                    onChange={(e) => updateBypassField(sev, e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none disabled:bg-slate-100 dark:disabled:bg-slate-800"
                  />
                </label>
              ))}
            </div>

            {bypassOrderWarning && (
              <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                Note: Queue-bypass shares are currently out of severity order (expected Critical ≥
                Urgent ≥ Routine). Self-test #12 will flag this until restored.
              </div>
            )}
          </section>
        </div>

        {/* Right Column: KPIs, Leaflet Map with Moving Marker, Playback Controls & Route Details */}
        <div className="space-y-5 lg:col-span-8">
          {/* Trip Summary KPI Strip */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Trip Status</div>
                <div className={`mt-1 text-lg font-semibold ${statusTextClass(tripStatus)}`}>
                  {tripStatus}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {severityLabel(displayedRecommendation?.severity ?? severity)} · bypass{' '}
                  {(displayedRecommendation?.bypassShare ?? bypassAssumptions[severity]).toFixed(2)}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Route Distance</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {displayedRecommendation?.ok
                    ? `${displayedRecommendation.totalDistanceKm.toFixed(2)} km`
                    : 'No route'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {displayedRecommendation?.ok
                    ? `${displayedRecommendation.segments.length} road segments`
                    : 'Unreachable'}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">SIMULATED ETA</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {displayedRecommendation?.ok
                    ? `${displayedRecommendation.etaMinutes.toFixed(2)} min`
                    : '—'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {displayedRecommendation?.ok
                    ? `Est. arrival ${formatClockMinutes(displayedRecommendation.estimatedArrivalClockMin)}`
                    : '—'}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                <div className="text-xs text-slate-500 dark:text-slate-400">Simulated Progress</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {displayedRecommendation?.ok ? `${progressPercent}%` : '—'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {ambulancePosition
                    ? `${ambulancePosition.remainingSimulatedMin.toFixed(1)} min left`
                    : 'Ready to simulate'}
                </div>
              </div>
            </div>

            {displayedRecommendation?.ok &&
              displayedRecommendation.etaSavedVsRoutineMin !== null &&
              displayedRecommendation.severity !== 'routine' && (
                <div className="mt-4 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs text-slate-600 dark:text-slate-400">
                  Under this <span className="font-semibold">ASSUMPTION, not measured</span>{' '}
                  queue-bypass share ({displayedRecommendation.bypassShare.toFixed(2)}), the
                  SIMULATED ETA is{' '}
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {displayedRecommendation.etaSavedVsRoutineMin.toFixed(2)} min
                  </span>{' '}
                  shorter than the Routine (bypass {bypassAssumptions.routine.toFixed(2)}) estimate
                  of{' '}
                  <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {displayedRecommendation.routineEtaMinutes?.toFixed(2)} min
                  </span>
                  .
                </div>
              )}

            {displayedRecommendation && !displayedRecommendation.ok && (
              <div
                role="alert"
                className="mt-4 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2.5 text-xs text-red-800 dark:text-red-300"
              >
                <span className="font-semibold">No route available:</span>{' '}
                {displayedRecommendation.error}
              </div>
            )}

            {statusError && (
              <div
                role="alert"
                className="mt-3 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-800 dark:text-red-300"
              >
                {statusError}
              </div>
            )}
          </section>

          {/* Interactive Map + Movement Simulation Controls */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recommended Route &amp; SIMULATED Movement
                </h2>
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {tripStatus === 'Ready'
                  ? 'Click map to set start junction'
                  : `Trip ${tripStatus} · ${originId} → ${hospitalName}`}
              </span>
            </div>

            <AmbulanceMap
              network={network}
              originId={displayedRecommendation?.originId ?? (originId || null)}
              destinationId={displayedRecommendation?.destinationId ?? (destinationId || null)}
              hospitalName={displayedRecommendation?.hospitalName ?? hospitalName}
              recommendation={displayedRecommendation}
              secondaryRouteOverlay={secondaryRouteOverlay}
              ambulancePosition={ambulancePosition}
              tripStatus={tripStatus}
              gpsPoint={
                gpsResolution
                  ? {
                      lat: gpsResolution.gpsLat,
                      lon: gpsResolution.gpsLon,
                      insideMapArea: gpsResolution.insideMapArea,
                    }
                  : null
              }
              incidents={incidents}
              canPickStartOnMap={tripStatus === 'Ready'}
              onMapPickStartNode={handleManualPickOrigin}
            />

            {/* Alternative Congestion-Avoiding Route Notice / Switcher */}
            {liveRecommendation?.ok && liveRecommendation.congestedSegmentCount > 0 && (
              <div className="rounded-md border border-teal-200 dark:border-teal-900/60 bg-teal-50/70 dark:bg-teal-950/30 p-3.5 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 font-semibold text-teal-950 dark:text-teal-200">
                    <span
                      className="inline-block h-0 w-5 border-t-[3px] border-dashed border-teal-600"
                      aria-hidden="true"
                    />
                    <span>
                      Alternative Route (Congestion Detected on {liveRecommendation.congestedSegmentCount}{' '}
                      Segment{liveRecommendation.congestedSegmentCount === 1 ? '' : 's'} of First Route)
                    </span>
                  </div>
                  {liveRecommendation.alternativeRoute && tripStatus === 'Ready' && (
                    <div className="inline-flex rounded-md bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-800 p-0.5">
                      <button
                        type="button"
                        onClick={() => setSelectedRouteChoice('primary')}
                        className={`rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                          selectedRouteChoice === 'primary'
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        Primary Route
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedRouteChoice('alternative')}
                        className={`rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                          selectedRouteChoice === 'alternative'
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        Use Alternative
                      </button>
                    </div>
                  )}
                </div>
                {liveRecommendation.alternativeRoute ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-teal-900 dark:text-teal-200">
                    <span>{liveRecommendation.alternativeRoute.reason}</span>
                    <span className="font-mono tabular-nums font-semibold">
                      {liveRecommendation.alternativeRoute.totalDistanceKm.toFixed(2)} km ·{' '}
                      {liveRecommendation.alternativeRoute.etaMinutes.toFixed(2)} min ·{' '}
                      {liveRecommendation.alternativeRoute.congestedSegmentCount} congested ·{' '}
                      {liveRecommendation.alternativeRoute.sharedSegmentCount} shared road(s)
                    </span>
                  </div>
                ) : (
                  <p className="text-slate-700 dark:text-slate-300">
                    {liveRecommendation.alternativeUnavailableReason ??
                      'No distinct alternative detour exists on this road network.'}
                  </p>
                )}
              </div>
            )}

            {/* Progress Bar */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                <span>
                  Elapsed:{' '}
                  {ambulancePosition
                    ? `${ambulancePosition.elapsedSimulatedMin.toFixed(2)} min`
                    : '0.00 min'}
                </span>
                <span>
                  Distance covered:{' '}
                  {ambulancePosition
                    ? `${ambulancePosition.distanceTraveledKm.toFixed(2)} / ${displayedRecommendation?.totalDistanceKm.toFixed(2) ?? '0.00'} km`
                    : '0.00 km'}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                <div
                  className={`h-full transition-all duration-150 ${
                    tripStatus === 'Completed'
                      ? 'bg-emerald-600'
                      : tripStatus === 'Cancelled'
                        ? 'bg-slate-400'
                        : 'bg-blue-700'
                  }`}
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            {/* Playback & Lifecycle Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                {(tripStatus === 'Ready' || (tripStatus === 'Active' && !isPlaying)) && (
                  <button
                    type="button"
                    disabled={
                      tripStatus === 'Ready' &&
                      (!liveRecommendation || !liveRecommendation.ok)
                    }
                    onClick={handleStartOrResume}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    {tripStatus === 'Ready' ? 'Start Trip (Play)' : 'Resume'}
                  </button>
                )}

                {tripStatus === 'Active' && isPlaying && (
                  <button
                    type="button"
                    onClick={handlePause}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                  >
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Pause
                  </button>
                )}

                {tripStatus === 'Active' && (
                  <button
                    type="button"
                    onClick={handleCancelTrip}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-red-700 dark:text-red-400 transition-colors hover:bg-red-50 dark:hover:bg-red-950/60 cursor-pointer"
                  >
                    <Square className="h-3.5 w-3.5" aria-hidden="true" />
                    Cancel Trip
                  </button>
                )}

                {(tripStatus === 'Completed' || tripStatus === 'Cancelled') && (
                  <>
                    <button
                      type="button"
                      onClick={handlePrepareNewTrip}
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Prepare Next Trip
                    </button>
                    <button
                      type="button"
                      onClick={onOpenTripHistory}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                    >
                      <History className="h-3.5 w-3.5" aria-hidden="true" />
                      View Trip History
                    </button>
                  </>
                )}
              </div>

              {/* Speed Controls */}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-600 dark:text-slate-400 mr-1">Sim speed:</span>
                {SPEED_OPTIONS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setSpeedMultiplier(spd)}
                    className={`rounded border px-2.5 py-1 font-mono text-xs tabular-nums transition-colors cursor-pointer ${
                      speedMultiplier === spd
                        ? 'border-blue-700 dark:border-blue-500 bg-blue-50 dark:bg-blue-950/50 font-semibold text-blue-800 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            {/* Trip Completion / Cancellation Receipt */}
            {(tripStatus === 'Completed' || tripStatus === 'Cancelled') && (
              <div
                className={`rounded-md border px-3.5 py-2.5 text-xs ${
                  tripStatus === 'Completed'
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-950 dark:text-emerald-200'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200'
                }`}
              >
                <span className="font-semibold">
                  Trip {tripId} {tripStatus.toLowerCase()} and saved to Trip History.
                </span>{' '}
                Started: <span className="font-mono">{startedAtIso ? new Date(startedAtIso).toLocaleTimeString() : '—'}</span> ·
                Ended: <span className="font-mono">{endedAtIso ? new Date(endedAtIso).toLocaleTimeString() : '—'}</span>
              </div>
            )}
          </section>

          {/* Recommended Route Segment Table */}
          {displayedRecommendation?.ok && (
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Recommended Route Segments (SIMULATED)
                </h2>
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {displayedRecommendation.pathNodeIds.length} junctions ·{' '}
                  {displayedRecommendation.congestedSegmentCount} congested segments · A* expanded{' '}
                  {displayedRecommendation.visitedNodesAStar} nodes
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">#</th>
                      <th className="py-2 pr-3 font-medium">Segment</th>
                      <th className="py-2 pr-3 font-medium text-right">Distance</th>
                      <th className="py-2 pr-3 font-medium text-right">SIM Load</th>
                      <th className="py-2 pr-3 font-medium text-right">Free-Flow</th>
                      <th className="py-2 pr-3 font-medium text-right">Est. Time</th>
                      <th className="py-2 font-medium text-right">Cumul. ETA</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                    {displayedRecommendation.segments.map((seg) => {
                      const isCurrent =
                        tripStatus === 'Active' &&
                        ambulancePosition?.currentSegmentIndex === seg.segmentIndex;
                      return (
                        <tr
                          key={seg.segmentIndex}
                          className={isCurrent ? 'bg-blue-50/70 dark:bg-blue-950/40' : undefined}
                        >
                          <td className="py-2 pr-3 text-slate-500 dark:text-slate-400">{seg.segmentIndex + 1}</td>
                          <td className="py-2 pr-3 text-slate-900 dark:text-slate-100">
                            {seg.from} → {seg.to}
                          </td>
                          <td className="py-2 pr-3 text-right text-slate-700 dark:text-slate-300">
                            {seg.km.toFixed(2)} km
                          </td>
                          <td className={`py-2 pr-3 text-right font-semibold ${levelColorClass(seg.level)}`}>
                            {seg.load.toFixed(2)}
                          </td>
                          <td className="py-2 pr-3 text-right text-slate-600 dark:text-slate-400">
                            {seg.freeFlowMin.toFixed(2)} m
                          </td>
                          <td className="py-2 pr-3 text-right text-slate-900 dark:text-slate-100">
                            {seg.effectiveMin.toFixed(2)} m
                          </td>
                          <td className="py-2 text-right text-slate-700 dark:text-slate-300">
                            {seg.endElapsedMin.toFixed(2)} m
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
