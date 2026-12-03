import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bus,
  CheckCircle2,
  Clock,
  Cloud,
  FileEdit,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  buildNamedStopsForJunctions,
  canApproveOrRejectTransitProposal,
  canManageOfficialTransitRoutes,
  canSubmitProposalForRoute,
  canSubmitTransitProposals,
  countSharedUndirectedEdges,
  DAY_NAMES,
  DEFAULT_DELAY_ALERT_THRESHOLD_MIN,
  DEFAULT_TRANSIT_ASSUMPTIONS,
  evaluateBusRoute,
  evaluateTransitProposal,
  haversineKm,
  ROUTE_ID_PATTERN,
  SAMPLE_ROUTES_LABEL,
  SHORT_DAY_NAMES,
  suggestOptimizedBusRoute,
  validateTransitJunctionSequence,
  type BprCostConfig,
  type BusRouteDefinition,
  type BusStop,
  type CongestionLevel,
  type CongestionThresholds,
  type DayOfWeek,
  type ProposalStatus,
  type RoadIncident,
  type RoadNetwork,
  type RouteOptimizationSuggestion,
  type TrafficModelConfig,
  type TransitAssumptions,
  type TransitProposalDraft,
  type TransitProposalRecord,
  type UserProfileRecord,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput, type GraphPlaceSnapInfo } from './PlaceAutocompleteInput';

interface PublicTransportPageProps {
  network: RoadNetwork | null;
  networkId: string;
  routes: BusRouteDefinition[];
  assumptions: TransitAssumptions;
  proposals: TransitProposalRecord[];
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  incidents: ReadonlyMap<number, RoadIncident>;
  userProfile?: UserProfileRecord | null;
  defaultSubView?: 'routes' | 'proposals';
  transitSyncError?: string | null;
  skippedIncompatibleOfficialIds?: string[];
  onAssumptionsChange: (next: TransitAssumptions) => void;
  onSubmitProposal: (
    originalRoute: BusRouteDefinition,
    proposedRoute: BusRouteDefinition,
    justification: string,
  ) => Promise<void>;
  onReviewProposal: (
    proposal: TransitProposalRecord,
    decision: 'approved' | 'rejected',
    comment: string,
  ) => Promise<void>;
  onAdminSaveOfficialRoute: (route: BusRouteDefinition) => Promise<void>;
  onAdminDeleteOfficialRoute: (routeKey: string, routeLabel: string) => Promise<void>;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

const LEVEL_TEXT_CLASS: Record<CongestionLevel, string> = {
  green: 'text-emerald-700 dark:text-emerald-400',
  yellow: 'text-amber-700 dark:text-amber-400',
  red: 'text-red-700 dark:text-red-400',
  closed: 'text-slate-700 dark:text-slate-300',
};

const LEVEL_LABEL: Record<CongestionLevel, string> = {
  green: 'Green',
  yellow: 'Yellow',
  red: 'Red',
  closed: 'Closed',
};

function formatClock(minutes: number): string {
  if (!Number.isFinite(minutes)) {
    return 'Blocked';
  }
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatClockWithSec(minutes: number): string {
  if (!Number.isFinite(minutes)) {
    return 'Blocked';
  }
  const totalSec = Math.round((((minutes % 1440) + 1440) % 1440) * 60);
  const hh = String(Math.floor(totalSec / 3600) % 24).padStart(2, '0');
  const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatDateTimeMs(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatSigned(val: number | null, suffix = ' min'): string {
  if (val === null || !Number.isFinite(val)) {
    return '—';
  }
  const fixed = val.toFixed(2);
  return `${val > 0 ? '+' : ''}${fixed}${suffix}`;
}

function parseJunctionText(raw: string): string[] {
  return raw
    .split(/[\s,>→]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export default function PublicTransportPage({
  network,
  networkId,
  routes,
  assumptions,
  proposals,
  trafficConfig,
  bprConfig,
  thresholds,
  incidents,
  userProfile = null,
  defaultSubView = 'routes',
  transitSyncError = null,
  skippedIncompatibleOfficialIds = [],
  onAssumptionsChange,
  onSubmitProposal,
  onReviewProposal,
  onAdminSaveOfficialRoute,
  onAdminDeleteOfficialRoute,
  onLoadFromMapArea,
  onUseSampleCity,
}: PublicTransportPageProps) {
  const [subView, setSubView] = useState<'routes' | 'proposals'>(defaultSubView);
  const [departureTimeMinutes, setDepartureTimeMinutes] = useState<number>(510); // 08:30 AM peak
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>(0); // Monday

  const canSubmitAny = canSubmitTransitProposals(userProfile);
  const isAdmin = canManageOfficialTransitRoutes(userProfile);
  const canReviewAny = isAdmin;
  const isBusOperator = userProfile?.role === 'bus_operator' && userProfile.status === 'active';

  useEffect(() => {
    if (!canSubmitAny && subView === 'proposals') {
      setSubView('routes');
      return;
    }
    if (defaultSubView === 'proposals' && canSubmitAny) {
      setSubView('proposals');
    } else if (defaultSubView === 'routes') {
      setSubView('routes');
    }
  }, [defaultSubView, canSubmitAny]);

  // Strict Layer-1 UI authorization: only active assigned bus_operators or active admins may draft proposals
  const proposableRoutes = useMemo(() => {
    if (!canSubmitAny) return [];
    return routes.filter((r) => canSubmitProposalForRoute(userProfile, r.id));
  }, [routes, userProfile, canSubmitAny]);

  // Operator proposal editor state (includes editable ordered named stops)
  const [proposalRouteId, setProposalRouteId] = useState<string>('');
  const [junctionText, setJunctionText] = useState<string>('');
  const [propStops, setPropStops] = useState<BusStop[]>([]);
  const [propFirstDep, setPropFirstDep] = useState<number>(360);
  const [propLastDep, setPropLastDep] = useState<number>(1320);
  const [propHeadway, setPropHeadway] = useState<number>(15);
  const [propFleet, setPropFleet] = useState<number>(3);
  const [propJustification, setPropJustification] = useState<string>('');
  const [submitRejectionErrors, setSubmitRejectionErrors] = useState<string[]>([]);
  const [submitSuccessMsg, setSubmitSuccessMsg] = useState<string | null>(null);
  const [submittingProposal, setSubmittingProposal] = useState<boolean>(false);

  // Per-route routing-engine optimization suggestions
  const [routeSuggestions, setRouteSuggestions] = useState<
    Record<string, RouteOptimizationSuggestion>
  >({});

  // Proposal history filter & review state
  const [proposalStatusFilter, setProposalStatusFilter] = useState<'all' | ProposalStatus>('all');
  const [adminComments, setAdminComments] = useState<Record<string, string>>({});
  const [reviewingProposalId, setReviewingProposalId] = useState<string | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );

  // Admin Official Route Manager state
  const [showNewRouteForm, setShowNewRouteForm] = useState<boolean>(false);
  const [newRouteId, setNewRouteId] = useState<string>('route-b3');
  const [newRouteCode, setNewRouteCode] = useState<string>('B3');
  const [newRouteName, setNewRouteName] = useState<string>('Route B3 — Express Connector');
  const [newRouteJunctions, setNewRouteJunctions] = useState<string>('');
  const [newRouteHeadway, setNewRouteHeadway] = useState<number>(15);
  const [newRouteFleet, setNewRouteFleet] = useState<number>(3);
  const [routeActionBusyId, setRouteActionBusyId] = useState<string | null>(null);
  const [routeActionFeedback, setRouteActionFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Keep proposal editor synced when routes or operator assignments change
  useEffect(() => {
    const selectable = canSubmitAny ? proposableRoutes : routes;
    if (selectable.length === 0) {
      setProposalRouteId('');
      setJunctionText('');
      setPropStops([]);
      return;
    }
    const active = selectable.find((r) => r.id === proposalRouteId) ?? selectable[0];
    if (active.id !== proposalRouteId) {
      loadRouteIntoProposalForm(active);
    }
  }, [proposableRoutes, routes, canSubmitAny]);

  // Clear stale route optimization previews when network/clock/incidents change
  useEffect(() => {
    setRouteSuggestions({});
  }, [network, departureTimeMinutes, dayOfWeek, incidents, trafficConfig]);

  function loadRouteIntoProposalForm(
    route: BusRouteDefinition,
    overrideJunctions?: string[],
    overrideStops?: BusStop[],
    overrideJustification?: string,
  ) {
    const jIds = overrideJunctions ?? route.junctionIds;
    setProposalRouteId(route.id);
    setJunctionText(jIds.join(', '));
    setPropStops(
      overrideStops
        ? overrideStops.map((s) => ({ ...s }))
        : route.stops.map((s) => ({ ...s })),
    );
    setPropFirstDep(route.firstDepartureMin);
    setPropLastDep(route.lastDepartureMin);
    setPropHeadway(route.headwayMin);
    setPropFleet(route.assignedFleetBuses);
    setPropJustification(overrideJustification ?? '');
    setSubmitRejectionErrors([]);
    setSubmitSuccessMsg(null);
  }

  const evaluations = useMemo(() => {
    if (!network) {
      return [];
    }
    return routes.map((route) =>
      evaluateBusRoute(
        network,
        route,
        trafficConfig,
        bprConfig,
        thresholds,
        assumptions,
        departureTimeMinutes,
        dayOfWeek,
        incidents,
      ),
    );
  }, [
    network,
    routes,
    trafficConfig,
    bprConfig,
    thresholds,
    assumptions,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  ]);

  const corridorAvoidanceInfo = useMemo(() => {
    if (!network || routes.length < 2) return null;
    const stats = countSharedUndirectedEdges(network, routes[0].junctionIds, routes[1].junctionIds);
    return {
      routeACode: routes[0].code,
      routeBCode: routes[1].code,
      ...stats,
    };
  }, [network, routes]);

  const targetProposalRoute = useMemo(() => {
    const pool = canSubmitAny ? proposableRoutes : routes;
    return pool.find((r) => r.id === proposalRouteId) ?? pool[0] ?? null;
  }, [proposableRoutes, routes, proposalRouteId, canSubmitAny]);

  const canSubmitSelectedRoute =
    targetProposalRoute !== null &&
    canSubmitProposalForRoute(userProfile, targetProposalRoute.id);

  const hasPendingForSelectedRoute = useMemo(() => {
    if (!userProfile || !targetProposalRoute) return false;
    return proposals.some(
      (p) =>
        p.status === 'pending' &&
        p.operatorUid === userProfile.uid &&
        p.routeId === targetProposalRoute.id,
    );
  }, [proposals, userProfile, targetProposalRoute]);

  const parsedProposedJunctions = useMemo(() => parseJunctionText(junctionText), [junctionText]);

  // Synchronize editable stops list whenever parsedProposedJunctions changes
  const alignedEditableStops = useMemo(() => {
    if (!network || !targetProposalRoute || parsedProposedJunctions.length < 2) {
      return [];
    }
    const existingByIndex = new Map<number, BusStop>();
    for (const s of propStops) {
      if (parsedProposedJunctions[s.junctionIndex] === s.nodeId) {
        existingByIndex.set(s.junctionIndex, s);
      }
    }
    if (existingByIndex.size >= 2) {
      // Ensure start and end termini always exist as stops
      const lastIdx = parsedProposedJunctions.length - 1;
      if (!existingByIndex.has(0)) {
        existingByIndex.set(0, {
          junctionIndex: 0,
          nodeId: parsedProposedJunctions[0],
          name: `${targetProposalRoute.code} Start Terminus (${parsedProposedJunctions[0]})`,
        });
      }
      if (!existingByIndex.has(lastIdx)) {
        existingByIndex.set(lastIdx, {
          junctionIndex: lastIdx,
          nodeId: parsedProposedJunctions[lastIdx],
          name: `${targetProposalRoute.code} End Terminus (${parsedProposedJunctions[lastIdx]})`,
        });
      }
      return Array.from(existingByIndex.values()).sort((a, b) => a.junctionIndex - b.junctionIndex);
    }
    return buildNamedStopsForJunctions(network, parsedProposedJunctions, targetProposalRoute.code);
  }, [network, targetProposalRoute, parsedProposedJunctions, propStops]);

  const liveProposalComparison = useMemo(() => {
    if (!network || !targetProposalRoute) {
      return null;
    }
    const draft: TransitProposalDraft = {
      targetRouteId: targetProposalRoute.id,
      proposedJunctionIds: parsedProposedJunctions,
      proposedStops: alignedEditableStops,
      firstDepartureMin: propFirstDep,
      lastDepartureMin: propLastDep,
      headwayMin: propHeadway,
      assignedFleetBuses: propFleet,
      operatorNote: propJustification.trim().slice(0, 500),
    };
    return evaluateTransitProposal(
      network,
      targetProposalRoute,
      draft,
      trafficConfig,
      bprConfig,
      thresholds,
      assumptions,
      departureTimeMinutes,
      dayOfWeek,
      incidents,
    );
  }, [
    network,
    targetProposalRoute,
    parsedProposedJunctions,
    alignedEditableStops,
    propFirstDep,
    propLastDep,
    propHeadway,
    propFleet,
    propJustification,
    trafficConfig,
    bprConfig,
    thresholds,
    assumptions,
    departureTimeMinutes,
    dayOfWeek,
    incidents,
  ]);

  // Direct road neighbors of the last typed junction to assist operators in extending valid paths
  const nextValidNeighbors = useMemo(() => {
    if (!network || parsedProposedJunctions.length === 0) {
      return [];
    }
    const lastId = parsedProposedJunctions[parsedProposedJunctions.length - 1];
    const outgoing = network.adjacency.get(lastId) ?? [];
    const uniqueNeighbors = new Set<string>();
    for (const e of outgoing) {
      uniqueNeighbors.add(e.to);
    }
    return Array.from(uniqueNeighbors).slice(0, 12);
  }, [network, parsedProposedJunctions]);

  const filteredProposals = useMemo(() => {
    if (proposalStatusFilter === 'all') return proposals;
    return proposals.filter((p) => p.status === proposalStatusFilter);
  }, [proposals, proposalStatusFilter]);

  function handleAppendNeighbor(nodeId: string) {
    setSubmitRejectionErrors([]);
    setSubmitSuccessMsg(null);
    setJunctionText((prev) => (prev.trim() ? `${prev.trim()}, ${nodeId}` : nodeId));
  }

  function handleSuggestOptimizedRoute(route: BusRouteDefinition) {
    if (!network) return;
    const suggestion = suggestOptimizedBusRoute(
      network,
      route,
      trafficConfig,
      bprConfig,
      thresholds,
      assumptions,
      departureTimeMinutes,
      dayOfWeek,
      incidents,
    );
    setRouteSuggestions((prev) => ({ ...prev, [route.id]: suggestion }));
  }

  function handleToggleStopAtJunction(jIdx: number, nodeId: string) {
    if (!targetProposalRoute) return;
    const lastIdx = parsedProposedJunctions.length - 1;
    if (jIdx === 0 || jIdx === lastIdx) return; // Always keep start & end termini
    const exists = alignedEditableStops.some((s) => s.junctionIndex === jIdx);
    if (exists) {
      setPropStops(alignedEditableStops.filter((s) => s.junctionIndex !== jIdx));
    } else {
      const next: BusStop[] = [
        ...alignedEditableStops,
        {
          junctionIndex: jIdx,
          nodeId,
          name: `${targetProposalRoute.code} Stop (${nodeId})`,
        },
      ].sort((a, b) => a.junctionIndex - b.junctionIndex);
      setPropStops(next);
    }
  }

  function handleRenameStop(jIdx: number, nextName: string) {
    setPropStops(
      alignedEditableStops.map((s) =>
        s.junctionIndex === jIdx ? { ...s, name: nextName } : s,
      ),
    );
  }

  async function handleSubmitOperatorProposal() {
    setSubmitRejectionErrors([]);
    setSubmitSuccessMsg(null);
    if (!network || !targetProposalRoute || !liveProposalComparison) {
      return;
    }

    if (!canSubmitSelectedRoute) {
      setSubmitRejectionErrors([
        `Route "${targetProposalRoute.id}" is not assigned to your operator account.`,
      ]);
      return;
    }

    const errors: string[] = [];
    if (!liveProposalComparison.valid || !liveProposalComparison.proposedRoute) {
      errors.push(...liveProposalComparison.validationErrors);
    }
    const cleanJustification = propJustification.trim();
    if (cleanJustification.length < 5) {
      errors.push('Justification is required (at least 5 characters) explaining why this change is needed.');
    }
    if (errors.length > 0) {
      setSubmitRejectionErrors(errors);
      return;
    }

    setSubmittingProposal(true);
    try {
      await onSubmitProposal(
        targetProposalRoute,
        liveProposalComparison.proposedRoute!,
        cleanJustification,
      );
      setSubmitSuccessMsg(
        `Proposal submitted to Firestore for ${targetProposalRoute.code} (${targetProposalRoute.id}). It is now awaiting administrator review.`,
      );
      setPropJustification('');
    } catch (err) {
      setSubmitRejectionErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setSubmittingProposal(false);
    }
  }

  async function handleAdminReview(
    proposal: TransitProposalRecord,
    decision: 'approved' | 'rejected',
  ) {
    setReviewFeedback(null);
    setReviewingProposalId(proposal.id);
    try {
      const comment = (adminComments[proposal.id] ?? '').trim();
      await onReviewProposal(proposal, decision, comment);
      setReviewFeedback({
        kind: 'ok',
        text:
          decision === 'approved'
            ? `Proposal ${proposal.proposalId} approved — official route ${proposal.proposedRoute.code} (${proposal.routeId}) updated in Firestore and logged to /auditLogs.`
            : `Proposal ${proposal.proposalId} rejected and logged to /auditLogs.`,
      });
    } catch (err) {
      setReviewFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setReviewingProposalId(null);
    }
  }

  async function handlePublishRouteToFirestore(route: BusRouteDefinition) {
    setRouteActionFeedback(null);
    setRouteActionBusyId(route.id);
    try {
      await onAdminSaveOfficialRoute({
        ...route,
        name: route.name.replace(/\s*\(SAMPLE\)\s*$/i, '').trim() || route.name.trim() || route.code,
        isSample: false,
      });
      setRouteActionFeedback({
        kind: 'ok',
        text: `Published official route ${route.code} (${route.id}) to Cloud Firestore (/transitRoutes). All users will see this update automatically.`,
      });
    } catch (err) {
      setRouteActionFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRouteActionBusyId(null);
    }
  }

  async function handleDeleteOfficialRoute(route: BusRouteDefinition) {
    setRouteActionFeedback(null);
    setRouteActionBusyId(route.id);
    try {
      await onAdminDeleteOfficialRoute(route.id, route.name);
      setRouteActionFeedback({
        kind: 'ok',
        text: `Removed official route ${route.code} (${route.id}) from Firestore. Sample routes remain available as baseline demo data.`,
      });
    } catch (err) {
      setRouteActionFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRouteActionBusyId(null);
    }
  }

  async function handleCreateOfficialRoute() {
    if (!network) return;
    setRouteActionFeedback(null);
    const cleanId = newRouteId.trim();
    const cleanCode = newRouteCode.trim().toUpperCase();
    const cleanName = newRouteName.trim();
    const junctions = parseJunctionText(newRouteJunctions);

    if (!ROUTE_ID_PATTERN.test(cleanId)) {
      setRouteActionFeedback({
        kind: 'err',
        text: 'Route ID must be 1–64 alphanumeric, hyphen, or underscore characters (e.g. route-b3).',
      });
      return;
    }
    if (cleanCode.length < 1 || cleanCode.length > 16 || cleanName.length < 1) {
      setRouteActionFeedback({
        kind: 'err',
        text: 'Please provide a route code (1–16 chars) and route name.',
      });
      return;
    }
    const validation = validateTransitJunctionSequence(network, junctions, incidents);
    if (!validation.valid) {
      setRouteActionFeedback({
        kind: 'err',
        text: validation.errors.join(' '),
      });
      return;
    }

    const nextRoute: BusRouteDefinition = {
      id: cleanId,
      code: cleanCode,
      name: cleanName,
      junctionIds: junctions,
      stops: buildNamedStopsForJunctions(network, junctions, cleanCode),
      firstDepartureMin: 360,
      lastDepartureMin: 1320,
      headwayMin: Math.max(1, Math.round(newRouteHeadway)),
      assignedFleetBuses: Math.max(1, Math.round(newRouteFleet)),
      isSample: false,
      networkId,
      published: true,
    };

    setRouteActionBusyId('__create__');
    try {
      await onAdminSaveOfficialRoute(nextRoute);
      setShowNewRouteForm(false);
      setRouteActionFeedback({
        kind: 'ok',
        text: `Official route ${cleanCode} (${cleanId}) saved to Firestore (/transitRoutes/${cleanId}).`,
      });
    } catch (err) {
      setRouteActionFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRouteActionBusyId(null);
    }
  }

  function updateAssumption(field: keyof TransitAssumptions, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val)) {
      return;
    }
    onAssumptionsChange({ ...assumptions, [field]: val });
  }

  if (!network) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Load a Road Network to Simulate Public Transport
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
          Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid) to
          synchronize official bus routes from Firestore, evaluate sample routes under SIMULATED
          traffic, and submit or review operator route modification proposals.
        </p>
        <LoadNetworkActionButtons
          onLoadFromMapArea={onLoadFromMapArea}
          onUseSampleCity={onUseSampleCity}
        />
      </section>
    );
  }

  const pendingCount = proposals.filter((p) => p.status === 'pending').length;
  const officialCount = routes.filter((r) => r.isOfficial).length;

  return (
    <div className="space-y-6">
      {/* Explicit SAMPLE / OFFICIAL + SIMULATED banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200">
        <div className="flex items-start gap-2.5">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
            aria-hidden="true"
          />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded border border-amber-400 dark:border-amber-700 bg-amber-100 dark:bg-amber-900/60 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-950 dark:text-amber-100">
                {SAMPLE_ROUTES_LABEL}
              </span>
              <DataSourceBadge kind="simulated" size="xs" />
              <GraphSourceStrip network={network} />
              <span className="inline-flex items-center gap-1 rounded border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-800 dark:text-blue-300">
                <Cloud className="h-3 w-3" aria-hidden="true" />
                {`Firestore Sync: ${officialCount} official / ${routes.length} active routes`}
              </span>
            </div>
            <div>
              <span className="font-semibold">SIMULATED traffic evaluation</span>
              <span className="mx-2 text-amber-700 dark:text-amber-400" aria-hidden="true">
                ·
              </span>
              <span>
                Corridor A is the shortest path between far-apart junctions; Corridor B is an
                alternative avoiding Corridor A&apos;s roads
                {corridorAvoidanceInfo
                  ? ` (${corridorAvoidanceInfo.sharedCount} shared road segments out of ${corridorAvoidanceInfo.pathBEdgeCount})`
                  : ''}
                . All sample timetables and fleet checks are generated from the loaded graph and
                SIMULATED traffic.
              </span>
            </div>
          </div>
        </div>
      </div>

      {transitSyncError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-900 dark:text-red-200"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>Firestore public transport sync error: {transitSyncError}</span>
        </div>
      )}

      {skippedIncompatibleOfficialIds.length > 0 && (
        <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-4 py-2 text-xs text-slate-600 dark:text-slate-400">
          Note: {skippedIncompatibleOfficialIds.length} official Firestore route(s) (
          <span className="font-mono">{skippedIncompatibleOfficialIds.join(', ')}</span>) belong to a
          different map area and were not applied to the currently loaded road graph.
        </div>
      )}

      {/* Left Sub-Navigation + Active Public Transport Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <nav
          aria-label="Public transport sections"
          className="lg:col-span-3 lg:sticky lg:top-20 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-1"
        >
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            Transit Views
          </div>
          <button
            type="button"
            onClick={() => setSubView('routes')}
            className={`flex w-full items-center gap-2.5 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
              subView === 'routes'
                ? 'border-blue-700 dark:border-blue-500/70 bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200'
                : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
            }`}
          >
            <Bus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Routes &amp; Fleet Check</span>
          </button>
          {canSubmitAny ? (
            <button
              type="button"
              onClick={() => setSubView('proposals')}
              className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                subView === 'proposals'
                  ? 'border-blue-700 dark:border-blue-500/70 bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200'
                  : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <FileEdit className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {isAdmin ? 'Proposal Review & Queue' : 'Operator Proposals'}
                </span>
              </span>
              {pendingCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-blue-700 dark:text-blue-400 shrink-0">
                  ({pendingCount})
                </span>
              )}
            </button>
          ) : (
            <div className="px-2.5 py-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              Read-only public view. Operator route proposals require an active Bus Operator account.
            </div>
          )}

          {isBusOperator && userProfile && (
            <div className="mt-2 border-t border-slate-100 dark:border-slate-800/80 px-2.5 pt-2.5 text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                Your Assigned Routes
              </div>
              {userProfile.assignedBusRouteIds.length > 0 ? (
                <div className="flex flex-wrap gap-1 font-mono">
                  {userProfile.assignedBusRouteIds.map((rid) => (
                    <span
                      key={rid}
                      className="rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-1.5 py-0.5 text-[10px] text-blue-800 dark:text-blue-300"
                    >
                      {rid}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-amber-700 dark:text-amber-400">
                  None assigned yet. Ask an Admin to assign route IDs in Admin Console.
                </p>
              )}
            </div>
          )}
        </nav>

        <div className="lg:col-span-9 min-w-0 space-y-6">
          {/* Unified Place Search (snaps ≤ 300 m to road graph junction) */}
          <TransitPlaceLookupCard
            network={network}
            routes={routes}
            showAppendButton={subView === 'proposals' && canSubmitSelectedRoute}
            onAppendJunction={(nodeId) => handleAppendNeighbor(nodeId)}
          />

          {/* Shared Evaluation Clock & Editable Transit Assumptions */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Evaluation Hour & Day */}
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 lg:col-span-6">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  <Clock className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                  <span>SIMULATED Evaluation Hour</span>
                </div>
                <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {DAY_NAMES[dayOfWeek]} {formatClock(departureTimeMinutes)}
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={1425}
                step={15}
                value={departureTimeMinutes}
                onChange={(e) => setDepartureTimeMinutes(Number(e.target.value))}
                aria-label="Simulated bus evaluation time of day"
                className="h-2 w-full cursor-pointer accent-blue-700"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {[
                    { label: '03:00', min: 180 },
                    { label: '08:30 Peak', min: 510 },
                    { label: '13:00', min: 780 },
                    { label: '17:30 Peak', min: 1050 },
                  ].map((p) => (
                    <button
                      key={p.min}
                      type="button"
                      onClick={() => setDepartureTimeMinutes(p.min)}
                      className={`rounded px-2 py-1 text-xs font-medium cursor-pointer ${
                        departureTimeMinutes === p.min
                          ? 'bg-slate-900 dark:bg-blue-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {SHORT_DAY_NAMES.map((label, idx) => {
                    const d = idx as DayOfWeek;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => setDayOfWeek(d)}
                        className={`rounded px-2 py-1 text-xs font-medium cursor-pointer ${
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

            {/* Editable Transit Assumptions (Rule 5 — explicitly labeled ASSUMPTION) */}
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 lg:col-span-6">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Editable Public Transport Settings
                    </h2>
                    <span className="rounded border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                      ASSUMPTION
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Cycle ={' '}
                    <code className="font-mono text-slate-700 dark:text-slate-300">
                      (1 + returnRatio) × trip + layover
                    </code>{' '}
                    · Buses ={' '}
                    <code className="font-mono text-slate-700 dark:text-slate-300">
                      ceil(cycle / headway)
                    </code>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onAssumptionsChange({ ...DEFAULT_TRANSIT_ASSUMPTIONS })}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  Reset
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Dwell / stop (s)
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="300"
                    step="5"
                    value={assumptions.dwellSecondsPerStop}
                    onChange={(e) => updateAssumption('dwellSecondsPerStop', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                  <span className="block font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    ASSUMPTION (30 s)
                  </span>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Layover (min)
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    step="1"
                    value={assumptions.layoverMinutes}
                    onChange={(e) => updateAssumption('layoverMinutes', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                  <span className="block font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    ASSUMPTION (5 min)
                  </span>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Return ratio
                  </span>
                  <input
                    type="number"
                    min="0.5"
                    max="2.0"
                    step="0.1"
                    value={assumptions.returnTripFactor}
                    onChange={(e) => updateAssumption('returnTripFactor', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                  <span className="block font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    ASSUMPTION (1.0 = equal)
                  </span>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Delay alert (&gt; min)
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    step="0.25"
                    value={assumptions.delayAlertThresholdMin ?? DEFAULT_DELAY_ALERT_THRESHOLD_MIN}
                    onChange={(e) => updateAssumption('delayAlertThresholdMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                  <span className="block font-mono text-[10px] text-slate-500 dark:text-slate-400">
                    Flags delayed stops
                  </span>
                </label>
              </div>
            </section>
          </div>

          {/* VIEW 1: Bus Routes (Official Firestore + Sample), Stop Arrivals, Timetable & Fleet Check */}
          {subView === 'routes' && (
            <div className="space-y-6">
              {isAdmin && (
                <section className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/20 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-slate-800 dark:text-slate-200">
                      <span className="font-semibold">Administrator Official Route Registry:</span>{' '}
                      Publish approved routes to Firestore (<code className="font-mono">/transitRoutes</code>)
                      for cross-user synchronization. Sample routes stay preserved as baseline demo data.
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewRouteForm((v) => !v);
                        if (!newRouteJunctions && routes.length > 0) {
                          setNewRouteJunctions(routes[0].junctionIds.join(', '));
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      {showNewRouteForm ? 'Close Route Form' : 'Create Official Route'}
                    </button>
                  </div>

                  {showNewRouteForm && (
                    <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Route Key / ID
                          </span>
                          <input
                            type="text"
                            maxLength={64}
                            value={newRouteId}
                            onChange={(e) => setNewRouteId(e.target.value)}
                            placeholder="route-b3"
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Code
                          </span>
                          <input
                            type="text"
                            maxLength={16}
                            value={newRouteCode}
                            onChange={(e) => setNewRouteCode(e.target.value)}
                            placeholder="B3"
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Route Name
                          </span>
                          <input
                            type="text"
                            maxLength={120}
                            value={newRouteName}
                            onChange={(e) => setNewRouteName(e.target.value)}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>
                      </div>
                      <label className="block space-y-1 text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          Connected Junction Sequence (comma-separated node IDs)
                        </span>
                        <textarea
                          rows={2}
                          value={newRouteJunctions}
                          onChange={(e) => setNewRouteJunctions(e.target.value)}
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <label className="space-y-1 text-xs">
                            <span className="block font-medium text-slate-700 dark:text-slate-300">
                              Headway (min)
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={240}
                              value={newRouteHeadway}
                              onChange={(e) => setNewRouteHeadway(Number(e.target.value))}
                              className="w-24 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
                            />
                          </label>
                          <label className="space-y-1 text-xs">
                            <span className="block font-medium text-slate-700 dark:text-slate-300">
                              Fleet Buses
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={500}
                              value={newRouteFleet}
                              onChange={(e) => setNewRouteFleet(Number(e.target.value))}
                              className="w-24 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          disabled={routeActionBusyId === '__create__'}
                          onClick={() => void handleCreateOfficialRoute()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer"
                        >
                          {routeActionBusyId === '__create__' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Save className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Save Official Route to Firestore
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {routeActionFeedback && (
                <div
                  role={routeActionFeedback.kind === 'err' ? 'alert' : 'status'}
                  className={`flex items-start gap-2 rounded-md border px-4 py-2.5 text-xs ${
                    routeActionFeedback.kind === 'err'
                      ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                      : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                  }`}
                >
                  {routeActionFeedback.kind === 'err' ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{routeActionFeedback.text}</span>
                </div>
              )}

              {evaluations.map((ev) => {
                const canProposeThis = canSubmitProposalForRoute(userProfile, ev.route.id);
                const isBusy = routeActionBusyId === ev.route.id;
                const suggestion = routeSuggestions[ev.route.id] ?? null;

                return (
                  <section
                    key={ev.route.id}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5"
                  >
                    {/* Route Header */}
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            {ev.route.name}
                          </h2>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            [{ev.route.id}]
                          </span>
                          {ev.route.isOfficial ? (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                              <Cloud className="h-3 w-3" aria-hidden="true" />
                              Official (Firestore Synced)
                            </span>
                          ) : (
                            <span className="rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                              {SAMPLE_ROUTES_LABEL}
                            </span>
                          )}
                          {isBusOperator && canProposeThis && (
                            <span className="rounded border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 text-[11px] font-medium text-blue-800 dark:text-blue-300">
                              Assigned to You
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-xs text-slate-500 dark:text-slate-400 break-words">
                          Junction sequence ({ev.route.junctionIds.length}):{' '}
                          {ev.route.junctionIds.join(' → ')}
                        </div>
                        {ev.route.isOfficial && ev.route.updatedByName && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Last updated by {ev.route.updatedByName} ·{' '}
                            {formatDateTimeMs(ev.route.updatedAtMs)}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleSuggestOptimizedRoute(ev.route)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-3 py-1.5 text-xs font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 whitespace-nowrap cursor-pointer"
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          Suggest Optimized Route (A*)
                        </button>

                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePublishRouteToFirestore(ev.route)}
                              className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-1.5 text-xs font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {ev.route.isOfficial ? 'Sync Official Route' : 'Publish Official'}
                            </button>
                            {ev.route.isOfficial && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteOfficialRoute(ev.route)}
                                className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Remove Official
                              </button>
                            )}
                          </>
                        )}

                        {canProposeThis ? (
                          <button
                            type="button"
                            onClick={() => {
                              loadRouteIntoProposalForm(ev.route);
                              setSubView('proposals');
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap cursor-pointer"
                          >
                            <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
                            Edit Stops / Propose
                          </button>
                        ) : isBusOperator ? (
                          <span className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            Not Assigned
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Inline Routing-Engine Optimization Suggestion (Before vs After) */}
                    {suggestion && (
                      <div className="rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 p-4 space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 font-semibold text-blue-950 dark:text-blue-200">
                            <Sparkles className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                            <span>Route Optimization Suggestion — {suggestion.strategyLabel}</span>
                          </div>
                          {suggestion.found && canProposeThis && (
                            <button
                              type="button"
                              onClick={() => {
                                loadRouteIntoProposalForm(
                                  ev.route,
                                  suggestion.suggestedJunctionIds,
                                  suggestion.suggestedStops,
                                  `Apply routing-engine suggestion (${suggestion.strategyLabel})`,
                                );
                                setSubView('proposals');
                              }}
                              className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-3 py-1 text-xs font-medium text-white hover:bg-blue-800 cursor-pointer"
                            >
                              Load into Proposal Editor
                            </button>
                          )}
                        </div>
                        <p className="text-slate-700 dark:text-slate-300">{suggestion.summary}</p>
                        {suggestion.found && suggestion.comparison?.before && suggestion.comparison?.after && (
                          <div className="space-y-2">
                            <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                              Suggested sequence ({suggestion.suggestedJunctionIds.length}):{' '}
                              {suggestion.suggestedJunctionIds.join(' → ')}
                            </div>
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 font-mono text-xs tabular-nums">
                              <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                                <div className="font-sans text-[11px] text-slate-500">Trip Time (Before → After)</div>
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {suggestion.comparison.before.expectedTripTimeMin.toFixed(2)} →{' '}
                                  {suggestion.comparison.after.expectedTripTimeMin.toFixed(2)} min (
                                  {formatSigned(suggestion.comparison.tripTimeDeltaMin)})
                                </div>
                              </div>
                              <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                                <div className="font-sans text-[11px] text-slate-500">Congested Roads</div>
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  {suggestion.comparison.before.congestedSegments.length} →{' '}
                                  {suggestion.comparison.after.congestedSegments.length} (
                                  {(suggestion.comparison.congestedSegmentsDelta ?? 0) > 0 ? '+' : ''}
                                  {suggestion.comparison.congestedSegmentsDelta ?? 0})
                                </div>
                              </div>
                              <div className="rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2">
                                <div className="font-sans text-[11px] text-slate-500">Traffic Delay</div>
                                <div className="font-semibold text-slate-900 dark:text-slate-100">
                                  +{suggestion.comparison.before.totalDelayMin.toFixed(2)} → +
                                  {suggestion.comparison.after.totalDelayMin.toFixed(2)} min (
                                  {formatSigned(suggestion.comparison.delayDeltaMin)})
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* KPI Strip */}
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-6">
                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">Distance</div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {ev.totalDistanceKm.toFixed(2)} km
                        </div>
                      </div>

                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Free-Flow Trip Time
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {ev.freeFlowTripTimeMin.toFixed(2)} min
                        </div>
                      </div>

                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          SIMULATED Trip Time
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {ev.blockedByClosure ? 'Blocked' : `${ev.expectedTripTimeMin.toFixed(2)} min`}
                        </div>
                      </div>

                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          SIMULATED Delay
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-400">
                          {ev.blockedByClosure ? 'Blocked' : `+${ev.totalDelayMin.toFixed(2)} min`}
                        </div>
                      </div>

                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Delay Alerts (&gt;{ev.delayAlertThresholdMin.toFixed(2)}m)
                        </div>
                        <div
                          className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
                            ev.delayedStopCount > 0
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {ev.delayedStopCount} / {ev.stopArrivals.length} stops
                        </div>
                      </div>

                      <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          Congested Segments
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {ev.congestedSegments.length} / {Math.max(0, ev.route.junctionIds.length - 1)}
                        </div>
                      </div>
                    </div>

                    {/* Fleet Check & Timetable Preview */}
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                      {/* Fleet Check */}
                      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-4 space-y-2 lg:col-span-6">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            Fleet Check (SIMULATED)
                          </h3>
                          {ev.fleetCheck ? (
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-xs font-semibold ${
                                ev.fleetCheck.fleetEnough
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {ev.fleetCheck.fleetEnough ? (
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {ev.fleetCheck.fleetEnough
                                ? `Fleet Enough (${ev.fleetCheck.surplusOrShortfall} spare)`
                                : `Fleet Shortfall (need ${Math.abs(ev.fleetCheck.surplusOrShortfall)} more)`}
                            </span>
                          ) : (
                            <span className="text-xs font-semibold text-red-700 dark:text-red-400">
                              Route blocked by closed road
                            </span>
                          )}
                        </div>

                        {ev.fleetCheck && (
                          <div className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 space-y-1">
                            <div>
                              Cycle time = (1 + {ev.fleetCheck.returnTripFactor.toFixed(1)}) ×{' '}
                              {ev.fleetCheck.tripTimeMin.toFixed(2)} +{' '}
                              {ev.fleetCheck.layoverMinutes} min ={' '}
                              <strong>{ev.fleetCheck.cycleTimeMin.toFixed(2)} min</strong>
                            </div>
                            <div>
                              Buses needed = ceil({ev.fleetCheck.cycleTimeMin.toFixed(2)} /{' '}
                              {ev.fleetCheck.headwayMin}) ={' '}
                              <strong>{ev.fleetCheck.busesNeeded}</strong> · Assigned fleet:{' '}
                              <strong>{ev.fleetCheck.assignedFleetBuses}</strong>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Timetable Preview */}
                      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-4 space-y-2 lg:col-span-6">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                            Timetable Preview ({ev.route.isOfficial ? 'Official Plan' : 'SAMPLE'})
                          </h3>
                          <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                            {ev.timetable.totalDailyTrips} departures/day
                          </span>
                        </div>
                        <div className="font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                          First: <strong>{formatClock(ev.timetable.firstDepartureMin)}</strong> ·
                          Last: <strong>{formatClock(ev.timetable.lastDepartureMin)}</strong> ·
                          Headway: <strong>{ev.timetable.headwayMin} min</strong>
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                          {ev.timetable.sampleTrips.map((trip) => (
                            <span key={trip.tripNumber}>
                              #{trip.tripNumber}: {formatClock(trip.departureMin)} →{' '}
                              {formatClock(trip.expectedArrivalMin)}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Per-Stop Table & Congested Segments */}
                    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                      <div className="lg:col-span-7">
                        <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Per-Stop Free-Flow vs SIMULATED Expected Arrival (Depart{' '}
                          {formatClock(ev.departureTimeMinutes)}, {assumptions.dwellSecondsPerStop}s
                          dwell)
                        </h3>
                        <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                          <table className="w-full border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-left text-slate-500 dark:text-slate-400">
                                <th className="py-2 px-3 font-medium">Stop</th>
                                <th className="py-2 px-2 font-medium">Junction</th>
                                <th className="py-2 px-2 text-right font-medium">Free-Flow</th>
                                <th className="py-2 px-2 text-right font-medium">Expected</th>
                                <th className="py-2 px-3 text-right font-medium">Delay</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                              {ev.stopArrivals.map((stop) => (
                                <tr
                                  key={`${stop.stopOrder}-${stop.nodeId}`}
                                  className={
                                    stop.isDelayed ? 'bg-red-50/50 dark:bg-red-950/20' : undefined
                                  }
                                >
                                  <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                                    <span>
                                      {stop.stopOrder}. {stop.stopName}
                                    </span>
                                    {stop.isDelayed && (
                                      <span className="ml-2 inline-flex items-center rounded bg-red-100 dark:bg-red-950/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-red-800 dark:text-red-300">
                                        DELAYED
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2 px-2 font-mono text-slate-600 dark:text-slate-400">
                                    {stop.nodeId}
                                  </td>
                                  <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                    {formatClockWithSec(stop.freeFlowArrivalClockMin)}
                                  </td>
                                  <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                                    {formatClockWithSec(stop.expectedArrivalClockMin)}
                                  </td>
                                  <td
                                    className={`py-2 px-3 text-right font-mono tabular-nums ${
                                      stop.isDelayed
                                        ? 'font-semibold text-red-700 dark:text-red-400'
                                        : 'text-amber-700 dark:text-amber-400'
                                    }`}
                                  >
                                    {Number.isFinite(stop.delayMin)
                                      ? `+${stop.delayMin.toFixed(2)} min`
                                      : 'Blocked'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className="lg:col-span-5">
                        <h3 className="mb-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Congested Segments Along Route ({ev.congestedSegments.length})
                        </h3>
                        {ev.congestedSegments.length === 0 ? (
                          <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-4 text-xs text-slate-600 dark:text-slate-400">
                            No congested segments (all roads are Green at{' '}
                            {formatClock(ev.departureTimeMinutes)} on {DAY_NAMES[ev.dayOfWeek]}).
                          </div>
                        ) : (
                          <ul className="max-h-60 divide-y divide-slate-100 dark:divide-slate-800/80 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-800">
                            {ev.congestedSegments.map((seg) => (
                              <li
                                key={`${seg.segmentIndex}-${seg.edgeIndex}`}
                                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                                    {seg.from} → {seg.to}
                                  </div>
                                  <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                                    {seg.km.toFixed(2)} km · {seg.freeFlowMin.toFixed(2)} →{' '}
                                    {Number.isFinite(seg.expectedMin)
                                      ? `${seg.expectedMin.toFixed(2)} min (+${seg.delayMin.toFixed(2)})`
                                      : 'Blocked'}
                                  </div>
                                </div>
                                <div className="text-right font-mono tabular-nums shrink-0">
                                  <div className={`font-semibold ${LEVEL_TEXT_CLASS[seg.level]}`}>
                                    {seg.level === 'closed'
                                      ? 'CLOSED'
                                      : (seg.load ?? 0).toFixed(2)}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {LEVEL_LABEL[seg.level]}
                                  </div>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          {/* VIEW 2: Operator Proposals & Admin Approve / Reject Workflow (Firestore Persisted) */}
          {subView === 'proposals' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Left: Operator Proposal Editor */}
                <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-6">
                  <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Bus Route Modification Proposal Editor
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Proposals are persisted to Cloud Firestore (
                      <code className="font-mono">/transitProposals</code>) and validated server-side
                      against your assigned bus routes.
                    </p>
                    {isBusOperator && userProfile && (
                      <p className="mt-1.5 font-mono text-[11px] text-blue-800 dark:text-blue-300">
                        Your assigned bus routes:{' '}
                        {userProfile.assignedBusRouteIds.length > 0
                          ? userProfile.assignedBusRouteIds.join(', ')
                          : 'none assigned yet (contact an Admin)'}
                      </p>
                    )}
                  </div>

                  {!canSubmitAny ? (
                    <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 p-3.5 text-xs text-amber-900 dark:text-amber-200">
                      General users have read-only access to published bus routes. Sign in with an
                      active admin-approved <code className="font-mono">bus_operator</code> account
                      assigned to a route (or an <code className="font-mono">admin</code> account)
                      to submit route modification proposals.
                    </div>
                  ) : proposableRoutes.length === 0 ? (
                    <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 p-3.5 text-xs text-amber-900 dark:text-amber-200">
                      No assigned bus routes match the currently loaded map area. An administrator
                      must assign bus route IDs (for example{' '}
                      <code className="font-mono">{routes.map((r) => r.id).join(', ')}</code>) to
                      your operator account in the Admin Console before you can submit proposals.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-end justify-between gap-2">
                        <label className="flex-1 min-w-[200px] space-y-1 text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {isBusOperator ? 'Assigned Target Route' : 'Target Route'}
                          </span>
                          <select
                            value={targetProposalRoute?.id ?? ''}
                            onChange={(e) => {
                              const found = proposableRoutes.find((r) => r.id === e.target.value);
                              if (found) {
                                loadRouteIntoProposalForm(found);
                              }
                            }}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                          >
                            {proposableRoutes.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name} [{r.id}]
                              </option>
                            ))}
                          </select>
                        </label>
                        {targetProposalRoute && (
                          <button
                            type="button"
                            onClick={() => {
                              const sug = suggestOptimizedBusRoute(
                                network,
                                targetProposalRoute,
                                trafficConfig,
                                bprConfig,
                                thresholds,
                                assumptions,
                                departureTimeMinutes,
                                dayOfWeek,
                                incidents,
                              );
                              if (sug.found) {
                                setJunctionText(sug.suggestedJunctionIds.join(', '));
                                setPropStops(sug.suggestedStops);
                                setPropJustification(
                                  `Apply routing-engine suggestion (${sug.strategyLabel})`,
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-3 py-2 text-xs font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 whitespace-nowrap cursor-pointer"
                          >
                            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                            Auto-Suggest Route (A*)
                          </button>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <label
                            htmlFor="proposal-junctions"
                            className="font-medium text-slate-700 dark:text-slate-300"
                          >
                            Proposed Junction Sequence (comma-separated node IDs)
                          </label>
                          {targetProposalRoute && (
                            <button
                              type="button"
                              onClick={() => {
                                setJunctionText(targetProposalRoute.junctionIds.join(', '));
                                setPropStops(targetProposalRoute.stops.map((s) => ({ ...s })));
                              }}
                              className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              Reset to current
                            </button>
                          )}
                        </div>
                        <textarea
                          id="proposal-junctions"
                          rows={3}
                          value={junctionText}
                          onChange={(e) => {
                            setJunctionText(e.target.value);
                            setSubmitRejectionErrors([]);
                            setSubmitSuccessMsg(null);
                          }}
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                        />

                        {nextValidNeighbors.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                            <span>Append connected neighbor:</span>
                            {nextValidNeighbors.map((neighborId) => (
                              <button
                                key={neighborId}
                                type="button"
                                onClick={() => handleAppendNeighbor(neighborId)}
                                className="inline-flex items-center gap-0.5 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-1.5 py-0.5 font-mono text-slate-800 dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-blue-950/60 hover:border-blue-300 dark:hover:border-blue-700 cursor-pointer"
                              >
                                <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                                {neighborId}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Ordered Named Stops Editor */}
                      {parsedProposedJunctions.length >= 2 && (
                        <div className="space-y-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              Ordered Named Stops ({alignedEditableStops.length} active stops)
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Toggle stops or rename inline
                            </span>
                          </div>
                          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                            {parsedProposedJunctions.map((nodeId, jIdx) => {
                              const isTerminus =
                                jIdx === 0 || jIdx === parsedProposedJunctions.length - 1;
                              const activeStop = alignedEditableStops.find(
                                (s) => s.junctionIndex === jIdx,
                              );
                              return (
                                <div
                                  key={`${jIdx}-${nodeId}`}
                                  className="flex items-center gap-2 text-xs"
                                >
                                  <input
                                    type="checkbox"
                                    checked={Boolean(activeStop)}
                                    disabled={isTerminus}
                                    onChange={() => handleToggleStopAtJunction(jIdx, nodeId)}
                                    aria-label={`Include junction ${nodeId} as bus stop`}
                                    className="h-3.5 w-3.5 accent-blue-700 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                  <span className="w-16 shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    {nodeId}
                                  </span>
                                  {activeStop ? (
                                    <input
                                      type="text"
                                      maxLength={80}
                                      value={activeStop.name}
                                      onChange={(e) => handleRenameStop(jIdx, e.target.value)}
                                      className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 focus:outline-none"
                                    />
                                  ) : (
                                    <span className="text-[11px] italic text-slate-400 dark:text-slate-500">
                                      Pass-through junction (no dwell)
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            First dep ({formatClock(propFirstDep)})
                          </span>
                          <input
                            type="number"
                            min="0"
                            max="1425"
                            step="15"
                            value={propFirstDep}
                            onChange={(e) => setPropFirstDep(Number(e.target.value))}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Last dep ({formatClock(propLastDep)})
                          </span>
                          <input
                            type="number"
                            min="15"
                            max="1439"
                            step="15"
                            value={propLastDep}
                            onChange={(e) => setPropLastDep(Number(e.target.value))}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Headway (min)
                          </span>
                          <input
                            type="number"
                            min="1"
                            max="240"
                            step="1"
                            value={propHeadway}
                            onChange={(e) => setPropHeadway(Number(e.target.value))}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="block font-medium text-slate-700 dark:text-slate-300">
                            Assigned Fleet
                          </span>
                          <input
                            type="number"
                            min="1"
                            max="500"
                            step="1"
                            value={propFleet}
                            onChange={(e) => setPropFleet(Number(e.target.value))}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
                          />
                        </label>
                      </div>

                      <label className="block space-y-1 text-xs">
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          Justification (required, 5–500 characters)
                        </span>
                        <textarea
                          rows={2}
                          maxLength={500}
                          value={propJustification}
                          onChange={(e) => {
                            setPropJustification(e.target.value);
                            setSubmitRejectionErrors([]);
                          }}
                          placeholder="Explain why this route or headway adjustment improves service or reduces peak congestion..."
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                        />
                      </label>

                      {hasPendingForSelectedRoute && (
                        <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 p-3 text-xs text-amber-900 dark:text-amber-200">
                          You already have a <strong>pending</strong> proposal for{' '}
                          <code className="font-mono">{targetProposalRoute?.id}</code>. Wait for
                          administrator review before submitting another proposal for this route.
                        </div>
                      )}

                      {submitRejectionErrors.length > 0 && (
                        <div
                          role="alert"
                          className="rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-900 dark:text-red-200 space-y-1"
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            <XCircle
                              className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                              aria-hidden="true"
                            />
                            <span>Proposal Cannot Be Submitted</span>
                          </div>
                          <ul className="ml-5 list-disc space-y-0.5 font-mono text-[11px]">
                            {submitRejectionErrors.map((err, i) => (
                              <li key={i}>{err}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {submitSuccessMsg && (
                        <div
                          role="status"
                          className="flex items-start gap-2 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 p-3 text-xs text-emerald-900 dark:text-emerald-200"
                        >
                          <CheckCircle2
                            className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                          <span>{submitSuccessMsg}</span>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleSubmitOperatorProposal()}
                        disabled={
                          submittingProposal ||
                          !canSubmitSelectedRoute ||
                          hasPendingForSelectedRoute
                        }
                        className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                      >
                        {submittingProposal && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        )}
                        {submittingProposal
                          ? 'Submitting Proposal to Firestore...'
                          : 'Submit Proposal for Admin Review'}
                      </button>
                    </>
                  )}
                </section>

                {/* Right: Live Before vs After Proposal Impact */}
                <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-6">
                  <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Interactive Before vs After Preview (SIMULATED at{' '}
                      {formatClock(departureTimeMinutes)})
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Compares the current active route against your proposed junction sequence and
                      schedule.
                    </p>
                  </div>

                  {!liveProposalComparison ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Select an assigned route to preview changes.
                    </p>
                  ) : !liveProposalComparison.valid ? (
                    <div className="rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-4 text-xs text-red-900 dark:text-red-200 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <XCircle
                          className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400"
                          aria-hidden="true"
                        />
                        <span>Proposed Sequence Invalid (Will Be Rejected)</span>
                      </div>
                      <ul className="ml-5 list-disc space-y-1 font-mono text-[11px]">
                        {liveProposalComparison.validationErrors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    liveProposalComparison.before &&
                    liveProposalComparison.after && (
                      <div className="space-y-4">
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                                <th className="py-2 pr-3 font-medium">Metric</th>
                                <th className="py-2 px-2 text-right font-medium">Before</th>
                                <th className="py-2 px-2 text-right font-medium">After</th>
                                <th className="py-2 pl-2 text-right font-medium">Change</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                              <tr>
                                <td className="py-2.5 pr-3 font-sans text-slate-800 dark:text-slate-200">
                                  SIMULATED Trip Time
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                  {liveProposalComparison.before.expectedTripTimeMin.toFixed(2)} min
                                </td>
                                <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                                  {liveProposalComparison.after.expectedTripTimeMin.toFixed(2)} min
                                </td>
                                <td className="py-2.5 pl-2 text-right text-slate-700 dark:text-slate-300">
                                  {formatSigned(liveProposalComparison.tripTimeDeltaMin)}
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2.5 pr-3 font-sans text-slate-800 dark:text-slate-200">
                                  SIMULATED Traffic Delay
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                  +{liveProposalComparison.before.totalDelayMin.toFixed(2)} min
                                </td>
                                <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                                  +{liveProposalComparison.after.totalDelayMin.toFixed(2)} min
                                </td>
                                <td className="py-2.5 pl-2 text-right text-slate-700 dark:text-slate-300">
                                  {formatSigned(liveProposalComparison.delayDeltaMin)}
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2.5 pr-3 font-sans text-slate-800 dark:text-slate-200">
                                  Congested Roads
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                  {liveProposalComparison.before.congestedSegments.length}
                                </td>
                                <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                                  {liveProposalComparison.after.congestedSegments.length}
                                </td>
                                <td className="py-2.5 pl-2 text-right text-slate-700 dark:text-slate-300">
                                  {liveProposalComparison.congestedSegmentsDelta !== null
                                    ? `${liveProposalComparison.congestedSegmentsDelta > 0 ? '+' : ''}${liveProposalComparison.congestedSegmentsDelta}`
                                    : '—'}
                                </td>
                              </tr>
                              <tr>
                                <td className="py-2.5 pr-3 font-sans text-slate-800 dark:text-slate-200">
                                  Buses Needed / Assigned
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                                  {liveProposalComparison.before.fleetCheck
                                    ? `${liveProposalComparison.before.fleetCheck.busesNeeded} / ${liveProposalComparison.before.fleetCheck.assignedFleetBuses}`
                                    : '—'}
                                </td>
                                <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                                  {liveProposalComparison.after.fleetCheck
                                    ? `${liveProposalComparison.after.fleetCheck.busesNeeded} / ${liveProposalComparison.after.fleetCheck.assignedFleetBuses}`
                                    : '—'}
                                </td>
                                <td className="py-2.5 pl-2 text-right text-slate-700 dark:text-slate-300">
                                  {liveProposalComparison.busesNeededDelta !== null
                                    ? `${liveProposalComparison.busesNeededDelta > 0 ? '+' : ''}${liveProposalComparison.busesNeededDelta}`
                                    : '—'}
                                </td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )
                  )}
                </section>
              </div>

              {/* Firestore Proposal Review Queue & History */}
              <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck
                      className="h-4 w-4 text-blue-700 dark:text-blue-400"
                      aria-hidden="true"
                    />
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {isAdmin
                        ? 'Administrator Proposal Review Queue & History (All Operators)'
                        : 'Your Submitted Proposal Status & History'}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(['all', 'pending', 'approved', 'rejected'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setProposalStatusFilter(st)}
                        className={`rounded px-2 py-1 text-[11px] font-medium capitalize cursor-pointer ${
                          proposalStatusFilter === st
                            ? 'bg-blue-700 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                    <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {filteredProposals.length} shown · {pendingCount} pending
                    </span>
                  </div>
                </div>

                {reviewFeedback && (
                  <div
                    role={reviewFeedback.kind === 'err' ? 'alert' : 'status'}
                    className={`flex items-start gap-2 rounded-md border px-3.5 py-2.5 text-xs ${
                      reviewFeedback.kind === 'err'
                        ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                        : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                    }`}
                  >
                    {reviewFeedback.kind === 'err' ? (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span>{reviewFeedback.text}</span>
                  </div>
                )}

                {filteredProposals.length === 0 ? (
                  <p className="py-4 text-xs text-slate-500 dark:text-slate-400">
                    No {proposalStatusFilter === 'all' ? '' : `${proposalStatusFilter} `}proposals
                    found in Cloud Firestore.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredProposals.map((prop) => {
                      const canReviewThis = canApproveOrRejectTransitProposal(
                        userProfile,
                        prop.operatorUid,
                      );
                      const isSelfProposal = userProfile?.uid === prop.operatorUid;
                      const isReviewBusy = reviewingProposalId === prop.id;
                      const liveEval =
                        network && prop.originalRoute.junctionIds.length >= 2
                          ? evaluateTransitProposal(
                              network,
                              prop.originalRoute,
                              prop.draft,
                              trafficConfig,
                              bprConfig,
                              thresholds,
                              assumptions,
                              departureTimeMinutes,
                              dayOfWeek,
                              incidents,
                            )
                          : null;

                      return (
                        <li key={prop.id} className="py-4 first:pt-2 last:pb-0 space-y-3">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                  {prop.originalRoute.code} — {prop.targetRouteLabel}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                  {prop.proposalId} · Route {prop.routeId}
                                </span>
                              </div>
                              <div className="text-xs text-slate-600 dark:text-slate-400">
                                Submitted by{' '}
                                <span className="font-semibold text-slate-800 dark:text-slate-200">
                                  {prop.operatorName}
                                </span>{' '}
                                <span className="font-mono text-[11px]">({prop.operatorUid})</span>{' '}
                                · {prop.createdAtLabel}
                              </div>
                              <div className="text-xs text-slate-700 dark:text-slate-300 break-words">
                                <span className="font-semibold">Justification:</span>{' '}
                                {prop.justification || '—'}
                              </div>
                            </div>

                            <span
                              className={`font-mono text-xs font-semibold uppercase ${
                                prop.status === 'approved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : prop.status === 'rejected'
                                    ? 'text-red-700 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              {prop.status}
                            </span>
                          </div>

                          {/* Original vs Proposed Route Comparison */}
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-1">
                              <div className="font-semibold text-slate-700 dark:text-slate-300">
                                Original Route
                              </div>
                              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                                Headway {prop.originalRoute.headwayMin} min · Fleet{' '}
                                {prop.originalRoute.assignedFleetBuses} buses ·{' '}
                                {formatClock(prop.originalRoute.firstDepartureMin)}–
                                {formatClock(prop.originalRoute.lastDepartureMin)}
                              </div>
                              <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400 break-words">
                                Path ({prop.originalRoute.junctionIds.length}):{' '}
                                {prop.originalRoute.junctionIds.join(' → ')}
                              </div>
                            </div>

                            <div className="rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50/40 dark:bg-blue-950/25 p-3 space-y-1">
                              <div className="font-semibold text-blue-900 dark:text-blue-200">
                                Proposed Route Changes
                              </div>
                              <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                Headway {prop.proposedRoute.headwayMin} min · Fleet{' '}
                                {prop.proposedRoute.assignedFleetBuses} buses ·{' '}
                                {formatClock(prop.proposedRoute.firstDepartureMin)}–
                                {formatClock(prop.proposedRoute.lastDepartureMin)}
                              </div>
                              <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 break-words">
                                Path ({prop.proposedRoute.junctionIds.length}):{' '}
                                {prop.proposedRoute.junctionIds.join(' → ')}
                              </div>
                            </div>
                          </div>

                          {liveEval?.valid && liveEval.before && liveEval.after && (
                            <div className="rounded-md bg-slate-50 dark:bg-slate-800/60 p-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 flex flex-wrap gap-x-6 gap-y-1">
                              <span>
                                SIM Trip time: {liveEval.before.expectedTripTimeMin.toFixed(2)} →{' '}
                                <strong>{liveEval.after.expectedTripTimeMin.toFixed(2)} min</strong>{' '}
                                ({formatSigned(liveEval.tripTimeDeltaMin)})
                              </span>
                              <span>
                                Congested roads: {liveEval.before.congestedSegments.length} →{' '}
                                <strong>{liveEval.after.congestedSegments.length}</strong>
                              </span>
                              {liveEval.after.fleetCheck && (
                                <span>
                                  Fleet after: {liveEval.after.fleetCheck.busesNeeded} needed /{' '}
                                  {liveEval.after.fleetCheck.assignedFleetBuses} assigned (
                                  {liveEval.after.fleetCheck.fleetEnough ? 'Enough' : 'Shortfall'})
                                </span>
                              )}
                            </div>
                          )}

                          {prop.status === 'pending' ? (
                            canReviewAny ? (
                              canReviewThis ? (
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    maxLength={400}
                                    value={adminComments[prop.id] ?? ''}
                                    onChange={(e) =>
                                      setAdminComments((prev) => ({
                                        ...prev,
                                        [prop.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="Approval or rejection comment (saved & audited)..."
                                    className="min-w-[220px] flex-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={isReviewBusy}
                                    onClick={() => void handleAdminReview(prop, 'approved')}
                                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                  >
                                    {isReviewBusy ? (
                                      <Loader2
                                        className="h-3.5 w-3.5 animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    Approve &amp; Publish
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isReviewBusy}
                                    onClick={() => void handleAdminReview(prop, 'rejected')}
                                    className="inline-flex items-center gap-1.5 rounded-md border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                  >
                                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                    Reject
                                  </button>
                                </div>
                              ) : isSelfProposal ? (
                                <div className="text-xs text-amber-800 dark:text-amber-300">
                                  Self-review blocked: another active administrator must approve or
                                  reject proposals you submitted.
                                </div>
                              ) : null
                            ) : (
                              <div className="text-xs text-slate-500 dark:text-slate-400">
                                Pending administrator review — you will see feedback here
                                automatically once reviewed.
                              </div>
                            )
                          ) : (
                            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-3 py-2 text-xs text-slate-700 dark:text-slate-300 space-y-0.5">
                              <div>
                                <span className="font-semibold">Administrator feedback:</span>{' '}
                                {prop.adminComment || 'No comment provided.'}
                              </div>
                              <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                Reviewed: {formatDateTimeMs(prop.reviewedAtMs)}
                                {prop.adminUid ? ` · Reviewer UID: ${prop.adminUid}` : ''}
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface TransitPlaceLookupCardProps {
  network: RoadNetwork;
  routes: BusRouteDefinition[];
  showAppendButton: boolean;
  onAppendJunction: (nodeId: string) => void;
}

function TransitPlaceLookupCard({
  network,
  routes,
  showAppendButton,
  onAppendJunction,
}: TransitPlaceLookupCardProps) {
  const [snapped, setSnapped] = useState<GraphPlaceSnapInfo | null>(null);

  useEffect(() => {
    setSnapped(null);
  }, [network]);

  const routeMatches = useMemo(() => {
    if (!snapped) return [];
    const snappedNode = network.nodes.get(snapped.nodeId);
    if (!snappedNode) return [];

    return routes
      .map((route) => {
        const direct = route.junctionIds.includes(snapped.nodeId);
        let bestStopId = route.junctionIds[0] ?? '';
        let bestMeters = Infinity;
        for (const jId of route.junctionIds) {
          const jNode = network.nodes.get(jId);
          if (!jNode) continue;
          const distM = Math.round(
            haversineKm(snappedNode.lat, snappedNode.lon, jNode.lat, jNode.lon) * 1000,
          );
          if (distM < bestMeters) {
            bestMeters = distM;
            bestStopId = jId;
          }
        }
        return {
          routeId: route.id,
          routeName: route.name,
          direct,
          bestStopId,
          bestMeters: Number.isFinite(bestMeters) ? bestMeters : null,
        };
      })
      .sort((a, b) => (a.bestMeters ?? Infinity) - (b.bestMeters ?? Infinity));
  }, [network, routes, snapped]);

  return (
    <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Find Nearest Graph Junction &amp; Bus Stop by Place
          </h2>
          <DataSourceBadge kind="simulated" size="xs" />
        </div>
        {showAppendButton && snapped && (
          <button
            type="button"
            onClick={() => onAppendJunction(snapped.nodeId)}
            className="inline-flex items-center gap-1 rounded-md border border-blue-300 dark:border-blue-800/70 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-1 text-xs font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Append {snapped.nodeId} to Proposal
          </button>
        )}
      </div>

      <GraphPlaceSearchInput
        id="transit-place-search"
        label="Search Place on Road Network"
        network={network}
        placeholder="Search place (min 3 chars, snaps ≤ 300 m to nearest junction)..."
        onSnapNode={(_nodeId, info) => setSnapped(info)}
        onClear={() => setSnapped(null)}
      />

      {snapped && routeMatches.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
          {routeMatches.map((m) => (
            <div
              key={m.routeId}
              className={`rounded border px-2.5 py-1 font-mono ${
                m.direct
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/35 text-emerald-900 dark:text-emerald-200'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-300'
              }`}
            >
              <span className="font-sans font-semibold">{m.routeName}:</span>{' '}
              {m.direct
                ? `serves junction ${snapped.nodeId} directly`
                : `nearest stop ${m.bestStopId} (${m.bestMeters !== null ? `${m.bestMeters} m` : '—'})`}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
