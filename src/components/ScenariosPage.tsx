import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Cloud,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Plus,
  Save,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  AMBULANCE_SEVERITIES,
  buildStableRoadOverrides,
  canManageSharedScenarios,
  computeNetworkIdentifier,
  DAY_NAMES,
  evaluateScenario,
  exportScenarioResultsToCsv,
  makeStableRoadKey,
  resolveScenarioIncidentsForNetwork,
  type AmbulanceBypassAssumptions,
  type AmbulanceSeverity,
  type BprCostConfig,
  type BusRouteDefinition,
  type CongestionThresholds,
  type DayOfWeek,
  type RoadIncident,
  type RoadNetwork,
  type ScenarioDefinition,
  type TrafficModelConfig,
  type TrainedPredictionModel,
  type TransitAssumptions,
  type UserProfileRecord,
} from '../engine';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import { GraphPlaceSearchInput } from './PlaceAutocompleteInput';

interface ScenariosPageProps {
  network: RoadNetwork | null;
  trainedModel: TrainedPredictionModel | null;
  busRoutes: BusRouteDefinition[];
  timeOfDayMinutes: number;
  dayOfWeek: DayOfWeek;
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  transitAssumptions: TransitAssumptions;
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions;
  mapIncidents: ReadonlyMap<number, RoadIncident>;
  userProfile?: UserProfileRecord | null;
  sharedScenarios: ScenarioDefinition[];
  localScenarios: ScenarioDefinition[];
  scenarioSyncError?: string | null;
  onSaveSharedScenario: (scenario: ScenarioDefinition) => Promise<string>;
  onDeleteSharedScenario: (scenarioId: string, scenarioName: string) => Promise<void>;
  onSaveLocalScenario: (scenario: ScenarioDefinition) => void;
  onDeleteLocalScenario: (scenarioId: string) => void;
  onLoadFromMapArea?: () => void;
  onUseSampleCity: () => void;
}

function formatClockMinutes(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function fmtMin(v: number | null): string {
  if (v === null) return '—';
  if (!Number.isFinite(v)) return 'Blocked';
  return `${v.toFixed(2)} min`;
}

function fmtSignedMin(v: number | null): string {
  if (v === null) return '—';
  if (!Number.isFinite(v)) return 'Blocked';
  const sign = v > 0.005 ? '+' : '';
  return `${sign}${v.toFixed(2)} min`;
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

export default function ScenariosPage({
  network,
  trainedModel,
  busRoutes,
  timeOfDayMinutes,
  dayOfWeek,
  trafficConfig,
  bprConfig,
  thresholds,
  transitAssumptions,
  ambulanceBypassAssumptions,
  mapIncidents,
  userProfile = null,
  sharedScenarios,
  localScenarios,
  scenarioSyncError = null,
  onSaveSharedScenario,
  onDeleteSharedScenario,
  onSaveLocalScenario,
  onDeleteLocalScenario,
  onLoadFromMapArea,
  onUseSampleCity,
}: ScenariosPageProps) {
  const isAdmin = canManageSharedScenarios(userProfile);

  const [scenarioName, setScenarioName] = useState<string>('Central Corridor Congestion');
  const [scenarioDescription, setScenarioDescription] = useState<string>('');
  const [editingSharedId, setEditingSharedId] = useState<string | null>(null);
  const [depMinutes, setDepMinutes] = useState<number>(timeOfDayMinutes);
  const [scenarioDay, setScenarioDay] = useState<DayOfWeek>(dayOfWeek);
  const [routeOriginId, setRouteOriginId] = useState<string>('');
  const [routeDestinationId, setRouteDestinationId] = useState<string>('');
  const [ambulanceOriginId, setAmbulanceOriginId] = useState<string>('');
  const [ambulanceHospitalIdx, setAmbulanceHospitalIdx] = useState<number>(0);
  const [ambulanceSeverity, setAmbulanceSeverity] = useState<AmbulanceSeverity>('critical');
  const [scenarioIncidents, setScenarioIncidents] = useState<RoadIncident[]>([]);

  // Editor form for adding/updating a congested road
  const [selectedEdgeIdx, setSelectedEdgeIdx] = useState<number>(0);
  const [incidentMode, setIncidentMode] = useState<'load' | 'closed'>('load');
  const [overrideLoad, setOverrideLoad] = useState<number>(1.85);
  const [incidentNote, setIncidentNote] = useState<string>('Admin congestion test');

  // Saved list tab & status banners
  const [listSourceTab, setListSourceTab] = useState<'shared' | 'local'>(() =>
    sharedScenarios.length > 0 ? 'shared' : 'local',
  );
  const [savingShared, setSavingShared] = useState<boolean>(false);
  const [deletingSharedId, setDeletingSharedId] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(
    null,
  );

  const currentNetworkId = useMemo(
    () => (network ? computeNetworkIdentifier(network) : ''),
    [network],
  );

  // Initialize sensible defaults whenever a new road network is loaded
  useEffect(() => {
    if (!network || network.nodeIds.length < 2) {
      setRouteOriginId('');
      setRouteDestinationId('');
      setAmbulanceOriginId('');
      setScenarioIncidents([]);
      setEditingSharedId(null);
      return;
    }

    const firstNode = network.nodeIds[0];
    const lastNode = network.nodeIds[network.nodeIds.length - 1];
    const hospDest = network.hospitals.length > 0 ? network.hospitals[0].nodeId : lastNode;
    const ambStart = network.nodeIds.find((id) => id !== hospDest) ?? firstNode;

    setRouteOriginId(firstNode);
    setRouteDestinationId(lastNode);
    setAmbulanceOriginId(ambStart);
    setAmbulanceHospitalIdx(0);
    setSelectedEdgeIdx(0);
    setScenarioIncidents([]);
    setEditingSharedId(null);
  }, [network]);

  const activeHospital = useMemo(() => {
    if (!network || network.hospitals.length === 0) return null;
    const idx = Math.max(0, Math.min(ambulanceHospitalIdx, network.hospitals.length - 1));
    return network.hospitals[idx];
  }, [network, ambulanceHospitalIdx]);

  const ambulanceDestinationId = activeHospital ? activeHospital.nodeId : routeDestinationId;
  const ambulanceHospitalName = activeHospital
    ? activeHospital.name
    : ambulanceDestinationId
      ? `Junction ${ambulanceDestinationId}`
      : 'None';

  const currentScenario: ScenarioDefinition | null = useMemo(() => {
    if (
      !network ||
      !routeOriginId ||
      !routeDestinationId ||
      !ambulanceOriginId ||
      !ambulanceDestinationId
    ) {
      return null;
    }
    const stable = buildStableRoadOverrides(network, scenarioIncidents);
    return {
      id: editingSharedId ?? `SCN_${Date.now().toString(36).toUpperCase()}`,
      name: scenarioName.trim() || 'Untitled Scenario',
      description: scenarioDescription.trim(),
      createdAtIso: new Date().toISOString(),
      networkId: currentNetworkId,
      networkLabel: network.source?.label || `Road Graph (${network.nodeIds.length} junctions)`,
      published: true,
      departureTimeMinutes: depMinutes,
      dayOfWeek: scenarioDay,
      routeOriginId,
      routeDestinationId,
      ambulanceOriginId,
      ambulanceHospitalName,
      ambulanceDestinationId,
      ambulanceSeverity,
      incidents: scenarioIncidents,
      stableIncidents: stable.stableIncidents,
      stableRoadIds: stable.stableRoadIds,
      trafficOverrides: stable.trafficOverrides,
      source: editingSharedId ? 'firestore' : 'local',
    };
  }, [
    network,
    editingSharedId,
    scenarioName,
    scenarioDescription,
    currentNetworkId,
    depMinutes,
    scenarioDay,
    routeOriginId,
    routeDestinationId,
    ambulanceOriginId,
    ambulanceHospitalName,
    ambulanceDestinationId,
    ambulanceSeverity,
    scenarioIncidents,
  ]);

  const evaluation = useMemo(() => {
    if (!network || !trainedModel || !currentScenario) {
      return null;
    }
    return evaluateScenario(
      network,
      currentScenario,
      trainedModel,
      busRoutes,
      trafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );
  }, [
    network,
    trainedModel,
    currentScenario,
    busRoutes,
    trafficConfig,
    bprConfig,
    thresholds,
    transitAssumptions,
    ambulanceBypassAssumptions,
  ]);

  function handleAddOrUpdateIncident() {
    if (!network || selectedEdgeIdx < 0 || selectedEdgeIdx >= network.undirectedEdges.length) {
      return;
    }
    const clampedLoad = Math.max(bprConfig.minLoad, Math.min(bprConfig.maxLoad, overrideLoad));
    const nextItem: RoadIncident = {
      edgeIndex: selectedEdgeIdx,
      mode: incidentMode,
      overrideLoad: clampedLoad,
      note: incidentNote.trim(),
    };
    setScenarioIncidents((prev) => {
      const filtered = prev.filter((item) => item.edgeIndex !== selectedEdgeIdx);
      return [...filtered, nextItem];
    });
  }

  function handleRemoveIncident(edgeIndex: number) {
    setScenarioIncidents((prev) => prev.filter((item) => item.edgeIndex !== edgeIndex));
  }

  function handleCongestActiveBaselineRoute() {
    if (!evaluation) return;
    const baseFast = evaluation.caseA.baseline.routes.find((r) => r.id === 'fastest-current');
    if (!baseFast || !baseFast.ok || baseFast.pathEdges.length === 0) {
      return;
    }
    const edges = baseFast.pathEdges;
    const pickCount = Math.min(3, Math.max(1, Math.ceil(edges.length / 2)));
    const startIdx = Math.max(0, Math.floor((edges.length - pickCount) / 2));
    const chosen: RoadIncident[] = [];
    for (let i = startIdx; i < startIdx + pickCount && i < edges.length; i++) {
      chosen.push({
        edgeIndex: edges[i].undirectedIndex,
        mode: 'load',
        overrideLoad: Math.min(bprConfig.maxLoad, 1.9),
        note: 'Congested baseline corridor road',
      });
    }
    setScenarioIncidents(chosen);
  }

  function handleImportMapIncidents() {
    setScenarioIncidents(Array.from(mapIncidents.values()));
  }

  async function handleSaveToFirestore(asNew: boolean) {
    if (!currentScenario || !isAdmin) return;
    setSavingShared(true);
    setSaveNotice(null);
    try {
      const target: ScenarioDefinition = asNew
        ? { ...currentScenario, id: `SCN_${Date.now().toString(36).toUpperCase()}`, source: 'local' }
        : { ...currentScenario, source: editingSharedId ? 'firestore' : 'local' };
      const savedId = await onSaveSharedScenario(target);
      setEditingSharedId(savedId);
      setListSourceTab('shared');
      setSaveNotice({
        kind: 'ok',
        text: `${asNew || !editingSharedId ? 'Published' : 'Updated'} shared scenario "${currentScenario.name}" (${savedId}) to Cloud Firestore with ${currentScenario.stableRoadIds?.length ?? 0} stable road identifier(s).`,
      });
    } catch (err) {
      setSaveNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingShared(false);
    }
  }

  function handleSaveToLocalScratchpad() {
    if (!currentScenario) return;
    const toSave: ScenarioDefinition = {
      ...currentScenario,
      id: `LOCAL_${Date.now().toString(36).toUpperCase()}`,
      createdAtIso: new Date().toISOString(),
      source: 'local',
    };
    onSaveLocalScenario(toSave);
    setListSourceTab('local');
    setSaveNotice({
      kind: 'ok',
      text: `Saved "${toSave.name}" to your optional local browser scratchpad (offline only).`,
    });
  }

  async function handleDeleteShared(sc: ScenarioDefinition) {
    if (!isAdmin) return;
    setDeletingSharedId(sc.id);
    setSaveNotice(null);
    try {
      await onDeleteSharedScenario(sc.id, sc.name);
      if (editingSharedId === sc.id) {
        setEditingSharedId(null);
      }
      setSaveNotice({
        kind: 'ok',
        text: `Deleted shared scenario "${sc.name}" from Cloud Firestore.`,
      });
    } catch (err) {
      setSaveNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingSharedId(null);
    }
  }

  function handleLoadSavedScenario(saved: ScenarioDefinition) {
    if (!network) return;
    setScenarioName(saved.name);
    setScenarioDescription(saved.description ?? '');
    setEditingSharedId(saved.source === 'firestore' && isAdmin ? saved.id : null);
    setDepMinutes(saved.departureTimeMinutes);
    setScenarioDay(saved.dayOfWeek);

    const missingEndpoints: string[] = [];
    if (network.nodes.has(saved.routeOriginId)) {
      setRouteOriginId(saved.routeOriginId);
    } else if (saved.routeOriginId) {
      missingEndpoints.push(`origin ${saved.routeOriginId}`);
    }
    if (network.nodes.has(saved.routeDestinationId)) {
      setRouteDestinationId(saved.routeDestinationId);
    } else if (saved.routeDestinationId) {
      missingEndpoints.push(`destination ${saved.routeDestinationId}`);
    }
    if (network.nodes.has(saved.ambulanceOriginId)) {
      setAmbulanceOriginId(saved.ambulanceOriginId);
    }
    const hIdx = network.hospitals.findIndex((h) => h.nodeId === saved.ambulanceDestinationId);
    if (hIdx >= 0) {
      setAmbulanceHospitalIdx(hIdx);
    }
    setAmbulanceSeverity(saved.ambulanceSeverity);

    // Resolve overrides strictly via canonical stable node-pair IDs so another OSM graph is never corrupted
    const resolution = resolveScenarioIncidentsForNetwork(network, saved);
    setScenarioIncidents(resolution.incidents);

    if (resolution.networkMismatch || resolution.unmatchedRoadIds.length > 0 || missingEndpoints.length > 0) {
      const parts: string[] = [];
      if (resolution.networkMismatch) {
        parts.push(
          `Scenario "${saved.name}" was created for a different road network (${saved.networkLabel || saved.networkId}).`,
        );
      }
      if (resolution.unmatchedRoadIds.length > 0) {
        parts.push(
          `${resolution.unmatchedRoadIds.length} stable road override(s) did not exist in the current graph and were safely skipped (matched ${resolution.matchedCount}).`,
        );
      }
      if (missingEndpoints.length > 0) {
        parts.push(`Unmatched endpoints (${missingEndpoints.join(', ')}) kept current defaults.`);
      }
      setSaveNotice({
        kind: 'warn',
        text: parts.join(' '),
      });
    } else {
      setSaveNotice({
        kind: 'ok',
        text: `Loaded "${saved.name}" — matched ${resolution.matchedCount} road override(s) via canonical node-pair IDs.`,
      });
    }
  }

  function handleExportCsv() {
    if (!evaluation) return;
    const csv = exportScenarioResultsToCsv(evaluation);
    const slug = (evaluation.scenario.name || 'scenario')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    triggerCsvDownload(csv, `simulated_scenario_${slug || 'results'}.csv`);
  }

  if (!network || !trainedModel) {
    return (
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          What-If Scenarios (SIMULATED)
        </h1>
        <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
          Load OpenStreetMap roads from Traffic Map (or generate the fallback SAMPLE city grid) to
          view shared Firestore scenarios, congest selected roads using stable node-pair
          identifiers, and compute before-and-after impacts across routes, ambulance dispatch, and
          bus routes.
        </p>
        <LoadNetworkActionButtons
          onLoadFromMapArea={onLoadFromMapArea}
          onUseSampleCity={onUseSampleCity}
        />
      </section>
    );
  }

  const displayedScenarios = listSourceTab === 'shared' ? sharedScenarios : localScenarios;

  return (
    <div className="space-y-6">
      {/* SIMULATED Banner & Action Bar */}
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-xs text-amber-950 dark:text-amber-200"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
            aria-hidden="true"
          />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <DataSourceBadge kind="simulated" size="xs" />
              <GraphSourceStrip network={network} />
              <span className="inline-flex items-center gap-1 rounded border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-800 dark:text-blue-300">
                <Cloud className="h-3 w-3" aria-hidden="true" />
                Shared Firestore: {sharedScenarios.length}
              </span>
            </div>
            <div>
              <span className="font-semibold">SIMULATED Scenario Analysis:</span> Road overrides are
              saved with canonical node-pair identifiers (<code className="font-mono">nodeA::nodeB</code>)
              and network IDs so switching map areas never alters unrelated roads. Ambulance trips
              are{' '}
              <span className="font-semibold">
                recommendation only: no traffic signals or other drivers are controlled.
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={!currentScenario || savingShared}
                onClick={() => void handleSaveToFirestore(false)}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                {savingShared ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {editingSharedId ? 'Update Shared Scenario' : 'Publish Shared Scenario'}
              </button>
              {editingSharedId && (
                <button
                  type="button"
                  disabled={!currentScenario || savingShared}
                  onClick={() => void handleSaveToFirestore(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-50 cursor-pointer"
                >
                  Save as New
                </button>
              )}
            </>
          )}

          <button
            type="button"
            disabled={!currentScenario}
            onClick={handleSaveToLocalScratchpad}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Save className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" aria-hidden="true" />
            Save Locally
          </button>

          <button
            type="button"
            disabled={!evaluation}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export CSV
          </button>
        </div>
      </div>

      {scenarioSyncError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-900 dark:text-red-200"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <span>Firestore scenario sync error: {scenarioSyncError}</span>
        </div>
      )}

      {saveNotice && (
        <div
          role={saveNotice.kind === 'err' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-md border px-4 py-2.5 text-xs ${
            saveNotice.kind === 'err'
              ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
              : saveNotice.kind === 'warn'
                ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
          }`}
        >
          {saveNotice.kind === 'err' ? (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : saveNotice.kind === 'warn' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <BookmarkCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{saveNotice.text}</span>
        </div>
      )}

      {/* Scenario Builder + Saved Scenarios Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Admin Road Congestion & Scenario Settings */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 lg:col-span-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h1 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                What-If Scenario Builder (SIMULATED)
              </h1>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                Active network ID: {currentNetworkId}
                {editingSharedId ? ` · Editing shared ${editingSharedId}` : ''}
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              {scenarioIncidents.length} modified road(s) vs clean baseline
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="space-y-1 text-xs sm:col-span-2">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Scenario Name
              </span>
              <input
                type="text"
                maxLength={100}
                value={scenarioName}
                onChange={(e) => setScenarioName(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Day of Week
              </span>
              <select
                value={scenarioDay}
                onChange={(e) => setScenarioDay(Number(e.target.value) as DayOfWeek)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
              >
                {DAY_NAMES.map((name, idx) => (
                  <option key={name} value={idx}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Description (saved with shared Firestore scenarios)
            </span>
            <input
              type="text"
              maxLength={500}
              value={scenarioDescription}
              onChange={(e) => setScenarioDescription(e.target.value)}
              placeholder="e.g., Peak-hour arterial lane closure near hospital corridor to evaluate ambulance detour"
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
            />
          </label>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">
                SIMULATED Departure Time
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {DAY_NAMES[scenarioDay]} {formatClockMinutes(depMinutes)}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1425}
              step={15}
              value={depMinutes}
              onChange={(e) => setDepMinutes(Number(e.target.value))}
              className="w-full accent-blue-700"
            />
          </div>

          {/* Graph Place Search for Case A & Case B Endpoints */}
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 sm:grid-cols-3">
            <GraphPlaceSearchInput
              id="scenario-case-a-origin-search"
              label="Case A Origin Place"
              badgeText="A"
              badgeClass="bg-emerald-600"
              network={network}
              onSnapNode={(nodeId) => setRouteOriginId(nodeId)}
            />
            <GraphPlaceSearchInput
              id="scenario-case-a-dest-search"
              label="Case A Destination Place"
              badgeText="B"
              badgeClass="bg-red-600"
              network={network}
              onSnapNode={(nodeId) => setRouteDestinationId(nodeId)}
            />
            <GraphPlaceSearchInput
              id="scenario-case-b-amb-search"
              label="Case B Amb. Start Place"
              badgeText="E"
              badgeClass="bg-amber-600"
              network={network}
              onSnapNode={(nodeId) => setAmbulanceOriginId(nodeId)}
            />
          </div>

          {/* Case A & Case B Trip Endpoints */}
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Case A Origin
              </span>
              <select
                value={routeOriginId}
                onChange={(e) => setRouteOriginId(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
              >
                {network.nodeIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Case A Destination
              </span>
              <select
                value={routeDestinationId}
                onChange={(e) => setRouteDestinationId(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
              >
                {network.nodeIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Case B Amb. Start
              </span>
              <select
                value={ambulanceOriginId}
                onChange={(e) => setAmbulanceOriginId(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100"
              >
                {network.nodeIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Case B Hospital
              </span>
              {network.hospitals.length > 0 ? (
                <select
                  value={ambulanceHospitalIdx}
                  onChange={(e) => setAmbulanceHospitalIdx(Number(e.target.value))}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                >
                  {network.hospitals.map((h, idx) => (
                    <option key={`${h.nodeId}-${idx}`} value={idx}>
                      {h.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 px-2 py-1.5 font-mono text-xs text-slate-600 dark:text-slate-400">
                  {ambulanceDestinationId}
                </div>
              )}
            </label>

            <label className="space-y-1 text-xs">
              <span className="block font-medium text-slate-700 dark:text-slate-300">
                Amb. Severity
              </span>
              <select
                value={ambulanceSeverity}
                onChange={(e) => setAmbulanceSeverity(e.target.value as AmbulanceSeverity)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              >
                {AMBULANCE_SEVERITIES.map((sev) => (
                  <option key={sev} value={sev}>
                    {sev} (bypass {ambulanceBypassAssumptions[sev].toFixed(2)})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Road Congestion Overrides */}
          <div className="space-y-3 border-t border-slate-100 dark:border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Road Congestion Overrides (Keyed by Canonical Node Pairs)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCongestActiveBaselineRoute}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-1 text-xs font-medium text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 cursor-pointer"
                >
                  <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                  Congest Active Route Roads
                </button>
                {mapIncidents.size > 0 && (
                  <button
                    type="button"
                    onClick={handleImportMapIncidents}
                    className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                  >
                    Import Map Incidents ({mapIncidents.size})
                  </button>
                )}
                {scenarioIncidents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setScenarioIncidents([])}
                    className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <select
                value={selectedEdgeIdx}
                onChange={(e) => setSelectedEdgeIdx(Number(e.target.value))}
                aria-label="Select road to congest"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 sm:col-span-4"
              >
                {network.undirectedEdges.map((edge) => (
                  <option key={edge.index} value={edge.index}>
                    {edge.name ? `${edge.name} · ` : ''}
                    {edge.a} ↔ {edge.b} ({edge.km.toFixed(2)} km)
                  </option>
                ))}
              </select>

              <select
                value={incidentMode}
                onChange={(e) => setIncidentMode(e.target.value as 'load' | 'closed')}
                aria-label="Incident mode"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 sm:col-span-2"
              >
                <option value="load">Set Load</option>
                <option value="closed">Close Road</option>
              </select>

              <input
                type="number"
                min={bprConfig.minLoad}
                max={bprConfig.maxLoad}
                step={0.05}
                disabled={incidentMode === 'closed'}
                value={overrideLoad}
                onChange={(e) => setOverrideLoad(Number(e.target.value))}
                aria-label="SIMULATED override load"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 disabled:bg-slate-100 dark:disabled:bg-slate-800 sm:col-span-2"
              />

              <input
                type="text"
                maxLength={60}
                value={incidentNote}
                onChange={(e) => setIncidentNote(e.target.value)}
                placeholder="Reason (optional)"
                aria-label="Incident note"
                className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 sm:col-span-2"
              />

              <button
                type="button"
                onClick={handleAddOrUpdateIncident}
                className="inline-flex items-center justify-center gap-1 rounded-md bg-slate-900 dark:bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-blue-500 cursor-pointer sm:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Apply Road
              </button>
            </div>

            {scenarioIncidents.length > 0 ? (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
                {scenarioIncidents.map((inc) => {
                  const edge = network.undirectedEdges[inc.edgeIndex];
                  const stableKey = edge ? makeStableRoadKey(edge.a, edge.b) : `edge:${inc.edgeIndex}`;
                  return (
                    <li
                      key={inc.edgeIndex}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="font-mono text-slate-800 dark:text-slate-200">
                        <span className="font-sans font-medium">
                          {edge?.name || `Road #${inc.edgeIndex}`}
                        </span>{' '}
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          [{stableKey}]
                        </span>
                        :{' '}
                        <span
                          className={
                            inc.mode === 'closed'
                              ? 'font-semibold text-red-700 dark:text-red-400'
                              : 'font-semibold text-amber-800 dark:text-amber-300'
                          }
                        >
                          {inc.mode === 'closed'
                            ? 'CLOSED'
                            : `SIM load = ${inc.overrideLoad.toFixed(2)}`}
                        </span>
                        {inc.note ? (
                          <span className="font-sans text-slate-500 dark:text-slate-400">
                            {' '}
                            · {inc.note}
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveIncident(inc.edgeIndex)}
                        className="text-slate-400 dark:text-slate-500 hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                        aria-label={`Remove override for road ${stableKey}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No roads modified yet — click <strong>Congest Active Route Roads</strong> or add
                specific roads above to compare baseline vs changed conditions.
              </p>
            )}
          </div>
        </section>

        {/* Right Panel: Shared Firestore Scenarios & Optional Local Scratchpad */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3 lg:col-span-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 dark:bg-slate-800 p-0.5 w-full">
              <button
                type="button"
                onClick={() => setListSourceTab('shared')}
                className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
                  listSourceTab === 'shared'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Cloud className="h-3 w-3" aria-hidden="true" />
                Shared ({sharedScenarios.length})
              </button>
              <button
                type="button"
                onClick={() => setListSourceTab('local')}
                className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer ${
                  listSourceTab === 'local'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <HardDrive className="h-3 w-3" aria-hidden="true" />
                Local ({localScenarios.length})
              </button>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {listSourceTab === 'shared'
              ? isAdmin
                ? 'Shared scenarios in Cloud Firestore (/scenarios) sync automatically across all users. Only active admins can publish, edit, or delete them.'
                : 'Published shared scenarios synced automatically from Cloud Firestore (/scenarios). Read-only for non-admin accounts.'
              : 'Optional offline scratchpad stored only in this browser (localStorage).'}
          </p>

          {displayedScenarios.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {listSourceTab === 'shared'
                ? isAdmin
                  ? 'No shared scenarios published yet. Click Publish Shared Scenario to sync one across all users.'
                  : 'No published shared scenarios available yet.'
                : 'Click Save Local Scratchpad to keep an offline draft in this browser.'}
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800/80 max-h-[380px] overflow-y-auto">
              {displayedScenarios.map((sc) => {
                const isSameGraph = !sc.networkId || sc.networkId === currentNetworkId;
                const overrideCount = sc.stableRoadIds?.length ?? sc.incidents.length;
                const isDeleting = deletingSharedId === sc.id;
                const canDelete = listSourceTab === 'local' || isAdmin;

                return (
                  <li key={sc.id} className="py-3 first:pt-1 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {sc.name}
                        </div>
                        {sc.description && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                            {sc.description}
                          </div>
                        )}
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {DAY_NAMES[sc.dayOfWeek].slice(0, 3)}{' '}
                          {formatClockMinutes(sc.departureTimeMinutes)} · {overrideCount} stable
                          road(s)
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono ${
                              isSameGraph
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            {isSameGraph ? 'Matching map area' : 'Different map area'}
                          </span>
                          {sc.createdByName && listSourceTab === 'shared' && (
                            <span className="text-slate-500 dark:text-slate-400">
                              by {sc.createdByName}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleLoadSavedScenario(sc)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                        >
                          <FolderOpen className="h-3 w-3" aria-hidden="true" />
                          Load
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() =>
                              listSourceTab === 'shared'
                                ? void handleDeleteShared(sc)
                                : onDeleteLocalScenario(sc.id)
                            }
                            className="rounded border border-slate-200 dark:border-slate-800 p-1 text-slate-400 dark:text-slate-500 hover:border-red-200 dark:hover:border-red-800 hover:text-red-700 dark:hover:text-red-400 disabled:opacity-50 cursor-pointer"
                            aria-label={`Delete scenario ${sc.name}`}
                          >
                            {isDeleting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Trash2 className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* CASE D: Unified Before-and-After Table (Top-level Executive Summary) */}
      {evaluation && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Case D — Before-and-After Summary Table (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Compares baseline (no scenario overrides) against changed conditions, showing total
                delay if vehicles stay on the baseline path and minutes recovered by rerouting.
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              All values computed on demand · SIMULATED
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Category &amp; Case</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Baseline Est.</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Changed (No Reroute)</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Changed (Rerouted)</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Delay w/o Rerouting</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Recovered by Rerouting</th>
                  <th className="py-2.5 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {evaluation.caseD.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td className="py-3 pr-4">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        {row.category}
                      </div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {row.label}
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {fmtMin(row.baselineMinutes)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {fmtMin(row.changedWithoutReroutingMinutes)}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {fmtMin(row.changedReroutedMinutes)}
                    </td>
                    <td
                      className={`py-3 pr-4 text-right font-mono font-semibold tabular-nums ${
                        row.delayWithoutReroutingMinutes !== null &&
                        row.delayWithoutReroutingMinutes > 0.01
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {fmtSignedMin(row.delayWithoutReroutingMinutes)}
                    </td>
                    <td
                      className={`py-3 pr-4 text-right font-mono font-semibold tabular-nums ${
                        row.minutesRecoveredByRerouting !== null &&
                        row.minutesRecoveredByRerouting > 0.01
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {fmtMin(row.minutesRecoveredByRerouting)}
                    </td>
                    <td className="py-3 text-slate-600 dark:text-slate-400">{row.rerouteNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* CASES A & B Side-by-Side */}
      {evaluation && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* CASE A: Route Comparison Updated */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Case A — Route Comparison Before vs After (SIMULATED)
              </h2>
              <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                {evaluation.scenario.routeOriginId} → {evaluation.scenario.routeDestinationId} ·{' '}
                {evaluation.caseA.fastestCurrentRouteChanged
                  ? 'Fastest route switched path'
                  : 'Fastest route stayed on same path'}
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Strategy</th>
                    <th className="py-2 pr-3 font-medium text-right">Baseline</th>
                    <th className="py-2 pr-3 font-medium text-right">Changed</th>
                    <th className="py-2 font-medium text-right">Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                  {evaluation.caseA.baseline.routes.map((baseRoute, idx) => {
                    const chgRoute = evaluation.caseA.changed.routes[idx];
                    const delta =
                      baseRoute.scoredMinutes !== null &&
                      chgRoute.scoredMinutes !== null &&
                      Number.isFinite(baseRoute.scoredMinutes) &&
                      Number.isFinite(chgRoute.scoredMinutes)
                        ? chgRoute.scoredMinutes - baseRoute.scoredMinutes
                        : null;
                    return (
                      <tr key={baseRoute.id}>
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                          {baseRoute.label}
                        </td>
                        <td className="py-2.5 pr-3 text-right text-slate-700 dark:text-slate-300">
                          {baseRoute.ok
                            ? `${baseRoute.scoredMinutes?.toFixed(2)} m (${baseRoute.distanceKm?.toFixed(2)} km)`
                            : 'No route'}
                        </td>
                        <td className="py-2.5 pr-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {chgRoute.ok
                            ? `${chgRoute.scoredMinutes?.toFixed(2)} m (${chgRoute.distanceKm?.toFixed(2)} km)`
                            : 'No route'}
                        </td>
                        <td
                          className={`py-2.5 text-right font-semibold ${
                            delta !== null && delta > 0.01
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {fmtSignedMin(delta)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-3 gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Without Rerouting</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtMin(evaluation.caseA.fastestCurrentNoRerouteMin)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Delay w/o Reroute</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                  {fmtSignedMin(evaluation.caseA.fastestCurrentDelayWithoutRerouteMin)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Recovered by Reroute</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {fmtMin(evaluation.caseA.fastestCurrentRecoveredMin)}
                </div>
              </div>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <div>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Changed condition explanation:{' '}
                </span>
                {evaluation.caseA.changed.explanationSentence}
              </div>
            </div>
          </section>

          {/* CASE B: Ambulance Trip Before vs After */}
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Case B — Ambulance Trip Before vs After (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300 font-medium">
                Recommendation only: no traffic signals or other drivers are controlled · Bypass{' '}
                {ambulanceBypassAssumptions[evaluation.scenario.ambulanceSeverity].toFixed(2)}{' '}
                (ASSUMPTION, not measured)
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Baseline Condition
                </div>
                <div className="font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {evaluation.caseB.baseline.ok
                    ? `${evaluation.caseB.baseline.etaMinutes.toFixed(2)} min`
                    : 'No route'}
                </div>
                <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                  {evaluation.caseB.baseline.ok
                    ? `${evaluation.caseB.baseline.totalDistanceKm.toFixed(2)} km · ${evaluation.caseB.baseline.pathNodeIds.length} junctions`
                    : evaluation.caseB.baseline.error}
                </div>
              </div>

              <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Changed Condition (Rerouted)
                </div>
                <div className="font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {evaluation.caseB.changed.ok
                    ? `${evaluation.caseB.changed.etaMinutes.toFixed(2)} min`
                    : 'No route'}
                </div>
                <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                  {evaluation.caseB.changed.ok
                    ? `${evaluation.caseB.changed.totalDistanceKm.toFixed(2)} km · ${evaluation.caseB.changed.pathNodeIds.length} junctions`
                    : evaluation.caseB.changed.error}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs">
              <div>
                <div className="text-slate-500 dark:text-slate-400">Without Rerouting</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtMin(evaluation.caseB.noRerouteMinutes)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Delay w/o Reroute</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                  {fmtSignedMin(evaluation.caseB.delayWithoutReroutingMinutes)}
                </div>
              </div>
              <div>
                <div className="text-slate-500 dark:text-slate-400">Recovered by Reroute</div>
                <div className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {fmtMin(evaluation.caseB.minutesRecoveredByRerouting)}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* CASE C: Two Bus Routes Compared Under the Same Scenario */}
      {evaluation && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Case C — Two Bus Routes Compared Under Scenario (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                Dwell {transitAssumptions.dwellSecondsPerStop}s, Layover{' '}
                {transitAssumptions.layoverMinutes} min, Return ratio{' '}
                {transitAssumptions.returnTripFactor.toFixed(2)}
              </p>
            </div>
          </div>

          {evaluation.caseC.routes.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No bus routes available for this network.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {evaluation.caseC.routes.map((item) => (
                <div
                  key={item.route.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                >
                  <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-2">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.route.code} — {item.route.name}
                    </div>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      Headway {item.route.headwayMin} min · Fleet {item.route.assignedFleetBuses}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-500 dark:text-slate-400">
                        Baseline
                      </div>
                      <div className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        Trip: {fmtMin(item.baseline.expectedTripTimeMin)}
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Delay: {fmtMin(item.baseline.totalDelayMin)}
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Congested segs: {item.baseline.congestedSegments.length}
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Buses needed: {item.baseline.fleetCheck?.busesNeeded ?? '—'} (
                        {item.baseline.fleetCheck?.fleetEnough ? 'Enough' : 'Short'})
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="font-semibold text-slate-500 dark:text-slate-400">
                        Changed Scenario
                      </div>
                      <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        Trip:{' '}
                        {item.changed.blockedByClosure
                          ? 'Blocked'
                          : fmtMin(item.changed.expectedTripTimeMin)}
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Delay:{' '}
                        {item.changed.blockedByClosure
                          ? 'Blocked'
                          : fmtMin(item.changed.totalDelayMin)}
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Congested segs: {item.changed.congestedSegments.length} (
                        {item.congestedSegmentsDelta >= 0 ? '+' : ''}
                        {item.congestedSegmentsDelta})
                      </div>
                      <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        Buses needed: {item.changed.fleetCheck?.busesNeeded ?? '—'}{' '}
                        {item.changed.fleetCheck
                          ? item.changed.fleetCheck.fleetEnough
                            ? '(Enough)'
                            : '(Short)'
                          : ''}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
