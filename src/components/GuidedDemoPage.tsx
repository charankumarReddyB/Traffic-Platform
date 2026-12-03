import { useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bus,
  CheckCircle2,
  GitCompare,
  Play,
  Route,
  Sparkles,
} from 'lucide-react';
import {
  compareRoutes,
  computeNetworkIdentifier,
  DAY_NAMES,
  evaluateScenario,
  generateSampleBusRoutes,
  generateSampleCityNetwork,
  haversineKm,
  planAmbulanceRoute,
  SAMPLE_ROUTES_LABEL,
  trainPredictionModel,
  type AmbulanceBypassAssumptions,
  type BprCostConfig,
  type BusRouteDefinition,
  type CongestionThresholds,
  type DayOfWeek,
  type OsmClassSpeedDefaults,
  type PredictionModelConfig,
  type RoadIncident,
  type RoadNetwork,
  type RouteComparisonResult,
  type ScenarioDefinition,
  type ScenarioEvaluationResult,
  type TrafficModelConfig,
  type TrainedPredictionModel,
  type TransitAssumptions,
} from '../engine';
import { DataSourceBadge, GraphSourceStrip } from './DataSourceBadge';
import LoadNetworkActionButtons from './LoadNetworkActionButtons';

export const GUIDED_DEMO_SEED = 20260401;
export const GUIDED_DEMO_DEPARTURE_MIN = 510; // 08:30 AM peak
export const GUIDED_DEMO_DAY: DayOfWeek = 0; // Monday

interface GuidedDemoPageProps {
  network: RoadNetwork | null;
  trafficConfig: TrafficModelConfig;
  bprConfig: BprCostConfig;
  thresholds: CongestionThresholds;
  predictionConfig: PredictionModelConfig;
  transitAssumptions: TransitAssumptions;
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions;
  classSpeedDefaults: OsmClassSpeedDefaults;
  transitRoutes: BusRouteDefinition[];
  onUseSampleCity: () => void;
  onLoadFromMapArea?: () => void;
}

interface DemoStepTrace {
  stepNumber: number;
  title: string;
  detail: string;
}

interface DemoAResult {
  seed: number;
  originId: string;
  destinationId: string;
  congestedRoadLabel: string;
  steps: DemoStepTrace[];
  baseline: RouteComparisonResult;
  changed: RouteComparisonResult;
  noRerouteMin: number | null;
  delayNoRerouteMin: number | null;
  recoveredMin: number | null;
  routeSwitched: boolean;
}

interface DemoBResult {
  seed: number;
  originId: string;
  hospitalName: string;
  destinationId: string;
  bypassShare: number;
  congestedRoadLabel: string;
  steps: DemoStepTrace[];
  scenarioEval: ScenarioEvaluationResult;
}

interface DemoCResult {
  seed: number;
  congestedRoadLabel: string;
  steps: DemoStepTrace[];
  scenarioEval: ScenarioEvaluationResult;
}

interface DemoDResult {
  seed: number;
  congestedRoadLabel: string;
  steps: DemoStepTrace[];
  scenarioEval: ScenarioEvaluationResult;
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

function pickFarthestNode(network: RoadNetwork, targetNodeId: string): string {
  const target = network.nodes.get(targetNodeId);
  if (!target) {
    return network.nodeIds.find((id) => id !== targetNodeId) ?? network.nodeIds[0];
  }
  let bestId = network.nodeIds[0];
  let bestDist = -1;
  for (const nodeId of network.nodeIds) {
    if (nodeId === targetNodeId) continue;
    const node = network.nodes.get(nodeId);
    if (!node) continue;
    const d = haversineKm(node.lat, node.lon, target.lat, target.lon);
    if (d > bestDist) {
      bestDist = d;
      bestId = nodeId;
    }
  }
  return bestId;
}

export default function GuidedDemoPage({
  network,
  trafficConfig,
  bprConfig,
  thresholds,
  predictionConfig,
  transitAssumptions,
  ambulanceBypassAssumptions,
  classSpeedDefaults,
  transitRoutes,
  onUseSampleCity,
  onLoadFromMapArea,
}: GuidedDemoPageProps) {
  const modelCacheRef = useRef<{
    network: RoadNetwork;
    model: TrainedPredictionModel;
    trafficConfig: TrafficModelConfig;
  } | null>(null);

  const [demoA, setDemoA] = useState<DemoAResult | null>(null);
  const [demoB, setDemoB] = useState<DemoBResult | null>(null);
  const [demoC, setDemoC] = useState<DemoCResult | null>(null);
  const [demoD, setDemoD] = useState<DemoDResult | null>(null);

  function getActiveNetworkAndModel(): {
    activeNetwork: RoadNetwork;
    demoTrafficConfig: TrafficModelConfig;
    demoModel: TrainedPredictionModel;
    corridors: BusRouteDefinition[];
    sourceLabel: string;
  } {
    let activeNetwork = network;
    if (!activeNetwork || activeNetwork.nodeIds.length < 4 || activeNetwork.undirectedEdges.length < 4) {
      onUseSampleCity();
      activeNetwork = generateSampleCityNetwork(classSpeedDefaults);
    }

    const demoTrafficConfig: TrafficModelConfig = {
      ...trafficConfig,
      seed: GUIDED_DEMO_SEED,
    };

    let demoModel: TrainedPredictionModel;
    if (
      modelCacheRef.current &&
      modelCacheRef.current.network === activeNetwork &&
      modelCacheRef.current.trafficConfig.seed === demoTrafficConfig.seed
    ) {
      demoModel = modelCacheRef.current.model;
    } else {
      demoModel = trainPredictionModel(
        activeNetwork,
        demoTrafficConfig,
        bprConfig,
        predictionConfig,
      );
      modelCacheRef.current = {
        network: activeNetwork,
        model: demoModel,
        trafficConfig: demoTrafficConfig,
      };
    }

    const validActiveBusRoutes = transitRoutes.filter(
      (r) =>
        r.junctionIds.length >= 2 &&
        r.junctionIds.every((id) => activeNetwork.nodes.has(id)),
    );
    const corridors =
      validActiveBusRoutes.length >= 2
        ? validActiveBusRoutes.slice(0, 2)
        : generateSampleBusRoutes(activeNetwork).slice(0, 2);

    const sourceLabel =
      activeNetwork.source?.label || `Road Graph (${activeNetwork.counts.nodes} junctions)`;

    return { activeNetwork, demoTrafficConfig, demoModel, corridors, sourceLabel };
  }

  function buildDemoContext() {
    const ctx = getActiveNetworkAndModel();
    const { activeNetwork, demoTrafficConfig, demoModel, corridors } = ctx;

    const firstCorridor = corridors[0];
    const originId =
      firstCorridor && firstCorridor.junctionIds.length >= 2
        ? firstCorridor.junctionIds[0]
        : activeNetwork.nodeIds[0];
    const destinationId =
      firstCorridor && firstCorridor.junctionIds.length >= 2
        ? firstCorridor.junctionIds[firstCorridor.junctionIds.length - 1]
        : pickFarthestNode(activeNetwork, originId);

    const hospital = activeNetwork.hospitals[0] ?? null;
    const hospitalDestId = hospital ? hospital.nodeId : destinationId;
    const hospitalName = hospital ? hospital.name : `Junction ${hospitalDestId}`;
    const ambulanceOriginId = pickFarthestNode(activeNetwork, hospitalDestId);

    // Pick baseline fastest-current middle road to congest for Demo A/D
    const emptyIncidents = new Map<number, RoadIncident>();
    const baselineComp = compareRoutes(
      activeNetwork,
      originId,
      destinationId,
      GUIDED_DEMO_DEPARTURE_MIN,
      GUIDED_DEMO_DAY,
      demoTrafficConfig,
      bprConfig,
      demoModel,
      emptyIncidents,
      'current',
    );
    const fastCurr = baselineComp.routes.find((r) => r.id === 'fastest-current');
    const odEdgeIndices: number[] = [];
    if (fastCurr && fastCurr.ok && fastCurr.pathEdges.length > 0) {
      const midIdx = Math.floor(fastCurr.pathEdges.length / 2);
      odEdgeIndices.push(fastCurr.pathEdges[midIdx].undirectedIndex);
      if (fastCurr.pathEdges.length >= 4 && midIdx + 1 < fastCurr.pathEdges.length) {
        odEdgeIndices.push(fastCurr.pathEdges[midIdx + 1].undirectedIndex);
      }
    } else if (activeNetwork.undirectedEdges.length > 0) {
      odEdgeIndices.push(0);
    }

    // Pick baseline ambulance middle road for Demo B
    const baselineAmb = planAmbulanceRoute(
      activeNetwork,
      ambulanceOriginId,
      hospitalDestId,
      hospitalName,
      'critical',
      ambulanceBypassAssumptions,
      GUIDED_DEMO_DEPARTURE_MIN,
      GUIDED_DEMO_DAY,
      demoTrafficConfig,
      bprConfig,
      thresholds,
      emptyIncidents,
    );
    const ambEdgeIndices: number[] = [];
    if (baselineAmb.ok && baselineAmb.segments.length > 0) {
      const midSeg = baselineAmb.segments[Math.floor(baselineAmb.segments.length / 2)];
      ambEdgeIndices.push(midSeg.edgeIndex);
    } else if (odEdgeIndices.length > 0) {
      ambEdgeIndices.push(odEdgeIndices[0]);
    }

    return {
      ...ctx,
      originId,
      destinationId,
      hospitalDestId,
      hospitalName,
      ambulanceOriginId,
      odEdgeIndices,
      ambEdgeIndices,
    };
  }

  function formatRoadLabel(activeNetwork: RoadNetwork, edgeIndices: number[]): string {
    if (edgeIndices.length === 0) return 'None';
    return edgeIndices
      .map((idx) => {
        const edge = activeNetwork.undirectedEdges[idx];
        return edge ? `#${idx} (${edge.a} ↔ ${edge.b})` : `#${idx}`;
      })
      .join(', ');
  }

  function runDemoScenarioA(): DemoAResult {
    const {
      activeNetwork,
      demoTrafficConfig,
      demoModel,
      corridors,
      originId,
      destinationId,
      hospitalDestId,
      hospitalName,
      ambulanceOriginId,
      odEdgeIndices,
      sourceLabel,
    } = buildDemoContext();

    const incidents: RoadIncident[] = odEdgeIndices.map((edgeIndex) => ({
      edgeIndex,
      mode: 'load',
      overrideLoad: 1.9,
      note: 'Guided Demo A congestion',
    }));

    const scenario: ScenarioDefinition = {
      id: 'DEMO_SCENARIO_A',
      name: 'Guided Demo A — Congestion',
      createdAtIso: new Date().toISOString(),
      networkId: computeNetworkIdentifier(activeNetwork),
      networkLabel: sourceLabel,
      departureTimeMinutes: GUIDED_DEMO_DEPARTURE_MIN,
      dayOfWeek: GUIDED_DEMO_DAY,
      routeOriginId: originId,
      routeDestinationId: destinationId,
      ambulanceOriginId,
      ambulanceHospitalName: hospitalName,
      ambulanceDestinationId: hospitalDestId,
      ambulanceSeverity: 'critical',
      incidents,
    };

    const ev = evaluateScenario(
      activeNetwork,
      scenario,
      demoModel,
      corridors,
      demoTrafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );

    const roadLabel = formatRoadLabel(activeNetwork, odEdgeIndices);
    const baseFast = ev.caseA.baseline.routes.find((r) => r.id === 'fastest-current');
    const chgFast = ev.caseA.changed.routes.find((r) => r.id === 'fastest-current');

    const result: DemoAResult = {
      seed: GUIDED_DEMO_SEED,
      originId,
      destinationId,
      congestedRoadLabel: roadLabel,
      steps: [
        {
          stepNumber: 1,
          title: 'Lock Fixed Seed & Departure Window',
          detail: `Seed ${GUIDED_DEMO_SEED} locked on "${sourceLabel}" at 08:30 (${DAY_NAMES[GUIDED_DEMO_DAY]} peak) with Random Forest trained on Weeks 1–3.`,
        },
        {
          stepNumber: 2,
          title: 'Compute Baseline Routes (OD Pair)',
          detail: `Evaluated Shortest Distance, Fastest Current (${fmtMin(baseFast?.scoredMinutes ?? null)}), and Fastest Predicted for ${originId} → ${destinationId}.`,
        },
        {
          stepNumber: 3,
          title: 'Inject SIMULATED Corridor Congestion',
          detail: `Set BPR volume/capacity load = 1.90 (above Red threshold ${thresholds.redMin.toFixed(2)}) on baseline corridor road(s) ${roadLabel}.`,
        },
        {
          stepNumber: 4,
          title: 'Recompute & Compare Detour Recovery',
          detail: `Without rerouting: ${fmtMin(ev.caseA.fastestCurrentNoRerouteMin)}. With traffic-aware rerouting: ${fmtMin(chgFast?.scoredMinutes ?? null)} (${fmtMin(ev.caseA.fastestCurrentRecoveredMin)} recovered).`,
        },
      ],
      baseline: ev.caseA.baseline,
      changed: ev.caseA.changed,
      noRerouteMin: ev.caseA.fastestCurrentNoRerouteMin,
      delayNoRerouteMin: ev.caseA.fastestCurrentDelayWithoutRerouteMin,
      recoveredMin: ev.caseA.fastestCurrentRecoveredMin,
      routeSwitched: ev.caseA.fastestCurrentRouteChanged,
    };
    setDemoA(result);
    return result;
  }

  function runDemoScenarioB(): DemoBResult {
    const {
      activeNetwork,
      demoTrafficConfig,
      demoModel,
      corridors,
      originId,
      destinationId,
      hospitalDestId,
      hospitalName,
      ambulanceOriginId,
      ambEdgeIndices,
      sourceLabel,
    } = buildDemoContext();

    const incidents: RoadIncident[] = ambEdgeIndices.map((edgeIndex) => ({
      edgeIndex,
      mode: 'load',
      overrideLoad: 1.95,
      note: 'Guided Demo B emergency bottleneck',
    }));

    const scenario: ScenarioDefinition = {
      id: 'DEMO_SCENARIO_B',
      name: 'Guided Demo B — Ambulance Trip',
      createdAtIso: new Date().toISOString(),
      networkId: computeNetworkIdentifier(activeNetwork),
      networkLabel: sourceLabel,
      departureTimeMinutes: GUIDED_DEMO_DEPARTURE_MIN,
      dayOfWeek: GUIDED_DEMO_DAY,
      routeOriginId: originId,
      routeDestinationId: destinationId,
      ambulanceOriginId,
      ambulanceHospitalName: hospitalName,
      ambulanceDestinationId: hospitalDestId,
      ambulanceSeverity: 'critical',
      incidents,
    };

    const ev = evaluateScenario(
      activeNetwork,
      scenario,
      demoModel,
      corridors,
      demoTrafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );

    const roadLabel = formatRoadLabel(activeNetwork, ambEdgeIndices);
    const bypassShare = ambulanceBypassAssumptions.critical;

    const result: DemoBResult = {
      seed: GUIDED_DEMO_SEED,
      originId: ambulanceOriginId,
      hospitalName,
      destinationId: hospitalDestId,
      bypassShare,
      congestedRoadLabel: roadLabel,
      steps: [
        {
          stepNumber: 1,
          title: 'Set Fixed Seed, Hospital & Critical Severity',
          detail: `Seed ${GUIDED_DEMO_SEED} · Dispatch from ${ambulanceOriginId} → ${hospitalName} (${hospitalDestId}) with critical queue-bypass share ${bypassShare.toFixed(2)} (ASSUMPTION, not measured).`,
        },
        {
          stepNumber: 2,
          title: 'Compute Baseline SIMULATED Ambulance ETA',
          detail: `Primary route: ${ev.caseB.baseline.totalDistanceKm.toFixed(2)} km, baseline ETA ${ev.caseB.baseline.etaMinutes.toFixed(2)} min (${ev.caseB.baseline.visitedNodesAStar} A* nodes expanded).`,
        },
        {
          stepNumber: 3,
          title: 'Apply Severe Bottleneck on Primary Ambulance Link',
          detail: `Applied load = 1.95 on ${roadLabel}; staying on baseline corridor increases ETA to ${fmtMin(ev.caseB.noRerouteMinutes)}.`,
        },
        {
          stepNumber: 4,
          title: 'Recommend Emergency Detour (Recommendation Only)',
          detail: `Updated ETA: ${ev.caseB.changed.etaMinutes.toFixed(2)} min (${fmtMin(ev.caseB.minutesRecoveredByRerouting)} recovered). ${ev.caseB.routeChanged ? 'Recommended path switched to avoid congestion.' : 'Primary link stayed fastest even under bypass assumption.'}`,
        },
      ],
      scenarioEval: ev,
    };
    setDemoB(result);
    return result;
  }

  function runDemoScenarioC(): DemoCResult {
    const {
      activeNetwork,
      demoTrafficConfig,
      demoModel,
      corridors,
      originId,
      destinationId,
      hospitalDestId,
      hospitalName,
      ambulanceOriginId,
      odEdgeIndices,
      sourceLabel,
    } = buildDemoContext();

    // Congest a middle edge on Corridor A so Corridor A vs Corridor B divergence shows clearly
    const cA = corridors[0];
    let targetEdgeIdx = odEdgeIndices[0] ?? 0;
    if (cA && cA.junctionIds.length >= 2) {
      const midPos = Math.floor((cA.junctionIds.length - 1) / 2);
      const u = cA.junctionIds[midPos];
      const v = cA.junctionIds[midPos + 1];
      const edge = (activeNetwork.adjacency.get(u) ?? []).find((e) => e.to === v);
      if (edge) {
        targetEdgeIdx = edge.undirectedIndex;
      }
    }

    const incidents: RoadIncident[] = [
      {
        edgeIndex: targetEdgeIdx,
        mode: 'load',
        overrideLoad: 1.85,
        note: 'Guided Demo C Corridor A slowdown',
      },
    ];

    const scenario: ScenarioDefinition = {
      id: 'DEMO_SCENARIO_C',
      name: 'Guided Demo C — Bus Route Comparison',
      createdAtIso: new Date().toISOString(),
      networkId: computeNetworkIdentifier(activeNetwork),
      networkLabel: sourceLabel,
      departureTimeMinutes: GUIDED_DEMO_DEPARTURE_MIN,
      dayOfWeek: GUIDED_DEMO_DAY,
      routeOriginId: originId,
      routeDestinationId: destinationId,
      ambulanceOriginId,
      ambulanceHospitalName: hospitalName,
      ambulanceDestinationId: hospitalDestId,
      ambulanceSeverity: 'critical',
      incidents,
    };

    const ev = evaluateScenario(
      activeNetwork,
      scenario,
      demoModel,
      corridors,
      demoTrafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );

    const roadLabel = formatRoadLabel(activeNetwork, [targetEdgeIdx]);
    const r0 = ev.caseC.routes[0];
    const r1 = ev.caseC.routes[1];

    const result: DemoCResult = {
      seed: GUIDED_DEMO_SEED,
      congestedRoadLabel: roadLabel,
      steps: [
        {
          stepNumber: 1,
          title: 'Load Two Far-Apart Bus Corridors (SAMPLE ROUTES)',
          detail: `Seed ${GUIDED_DEMO_SEED} · Comparing ${r0 ? `${r0.route.code} (${r0.route.stops.length} stops)` : 'Corridor A'} and ${r1 ? `${r1.route.code} (${r1.route.stops.length} stops)` : 'Corridor B'} under identical SIMULATED traffic.`,
        },
        {
          stepNumber: 2,
          title: 'Compute Free-Flow & Baseline Peak Travel Times',
          detail: `Evaluated dwell (${transitAssumptions.dwellSecondsPerStop}s/stop), layover (${transitAssumptions.layoverMinutes} min), and return factor (${transitAssumptions.returnTripFactor}x) at 08:30.`,
        },
        {
          stepNumber: 3,
          title: 'Apply Corridor A Congestion Incident',
          detail: `Set load = 1.85 on ${roadLabel} along Corridor A and re-evaluated both fixed-stop corridors.`,
        },
        {
          stepNumber: 4,
          title: 'Compare Delay & Fleet Requirement Impact',
          detail: `${r0 ? `${r0.route.code}: ${r0.baseline.expectedTripTimeMin.toFixed(2)} → ${r0.changed.expectedTripTimeMin.toFixed(2)} min (${r0.changed.fleetCheck?.busesNeeded ?? '—'} buses needed)` : ''} · ${r1 ? `${r1.route.code}: ${r1.baseline.expectedTripTimeMin.toFixed(2)} → ${r1.changed.expectedTripTimeMin.toFixed(2)} min (${r1.changed.fleetCheck?.busesNeeded ?? '—'} buses needed)` : ''}.`,
        },
      ],
      scenarioEval: ev,
    };
    setDemoC(result);
    return result;
  }

  function runDemoScenarioD(): DemoDResult {
    const {
      activeNetwork,
      demoTrafficConfig,
      demoModel,
      corridors,
      originId,
      destinationId,
      hospitalDestId,
      hospitalName,
      ambulanceOriginId,
      odEdgeIndices,
      ambEdgeIndices,
      sourceLabel,
    } = buildDemoContext();

    const combinedIndices = Array.from(new Set([...odEdgeIndices, ...ambEdgeIndices]));
    const incidents: RoadIncident[] = combinedIndices.map((edgeIndex) => ({
      edgeIndex,
      mode: 'load',
      overrideLoad: 1.9,
      note: 'Guided Demo D combined congestion',
    }));

    const scenario: ScenarioDefinition = {
      id: 'DEMO_SCENARIO_D',
      name: 'Guided Demo D — Before-and-After Summary',
      createdAtIso: new Date().toISOString(),
      networkId: computeNetworkIdentifier(activeNetwork),
      networkLabel: sourceLabel,
      departureTimeMinutes: GUIDED_DEMO_DEPARTURE_MIN,
      dayOfWeek: GUIDED_DEMO_DAY,
      routeOriginId: originId,
      routeDestinationId: destinationId,
      ambulanceOriginId,
      ambulanceHospitalName: hospitalName,
      ambulanceDestinationId: hospitalDestId,
      ambulanceSeverity: 'critical',
      incidents,
    };

    const ev = evaluateScenario(
      activeNetwork,
      scenario,
      demoModel,
      corridors,
      demoTrafficConfig,
      bprConfig,
      thresholds,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );

    const roadLabel = formatRoadLabel(activeNetwork, combinedIndices);
    const totalRecovered = ev.caseD.reduce(
      (sum, row) =>
        sum +
        (row.minutesRecoveredByRerouting !== null &&
        Number.isFinite(row.minutesRecoveredByRerouting)
          ? row.minutesRecoveredByRerouting
          : 0),
      0,
    );

    const result: DemoDResult = {
      seed: GUIDED_DEMO_SEED,
      congestedRoadLabel: roadLabel,
      steps: [
        {
          stepNumber: 1,
          title: 'Assemble Multi-Module Benchmark Under Fixed Seed',
          detail: `Seed ${GUIDED_DEMO_SEED} · Combined OD comparison (${originId} → ${destinationId}), emergency run (→ ${hospitalName}), and ${corridors.length} SAMPLE bus routes.`,
        },
        {
          stepNumber: 2,
          title: 'Record Baseline Conditions (No Incidents)',
          detail: `Evaluated all ${ev.caseD.length} benchmark rows before road congestion at 08:30 ${DAY_NAMES[GUIDED_DEMO_DAY]}.`,
        },
        {
          stepNumber: 3,
          title: 'Score Without-Rerouting Delay Under Incident Load 1.90',
          detail: `Congested ${roadLabel} and held vehicles on their baseline routes to isolate congestion delay without dynamic rerouting.`,
        },
        {
          stepNumber: 4,
          title: 'Re-Optimize & Quantify Minutes Recovered',
          detail: `Computed rerouted travel times across all rows; aggregate SIMULATED recovery across reroutable modes = ${totalRecovered.toFixed(2)} min.`,
        },
      ],
      scenarioEval: ev,
    };
    setDemoD(result);
    return result;
  }

  function handleRunAllDemos() {
    runDemoScenarioA();
    runDemoScenarioB();
    runDemoScenarioC();
    runDemoScenarioD();
  }

  return (
    <div className="space-y-6">
      {/* Header Strip */}
      <section className="space-y-3 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <DataSourceBadge kind="simulated" size="xs" />
            <DataSourceBadge kind="sample" size="xs" />
            <GraphSourceStrip network={network} />
            <span className="font-mono tabular-nums">
              Fixed Demo Seed: <strong className="text-slate-800 dark:text-slate-200">{GUIDED_DEMO_SEED}</strong> · 08:30 {DAY_NAMES[GUIDED_DEMO_DAY]}
            </span>
          </div>

          <button
            type="button"
            onClick={handleRunAllDemos}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Run All 4 Guided Demos
          </button>
        </div>

        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Guided Demo Mode
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Four deterministic single-click demonstrations using fixed seed{' '}
          <code className="font-mono">{GUIDED_DEMO_SEED}</code> and visible step-by-step traces.
          Each button computes real engine results directly on the active road network (or loads the
          fallback SAMPLE city grid automatically if none is loaded yet).
        </p>

        {!network && (
          <div className="pt-1 flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 text-xs">
            <span className="text-slate-600 dark:text-slate-400">
              No road map loaded yet — clicking any demo button below will auto-load the SAMPLE city
              grid, or you can load OpenStreetMap roads first:
            </span>
            <LoadNetworkActionButtons
              onLoadFromMapArea={onLoadFromMapArea}
              onUseSampleCity={onUseSampleCity}
            />
          </div>
        )}
      </section>

      {/* Four Scenario Launcher Buttons */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div className="flex flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase text-blue-700 dark:text-blue-400">
                Scenario A
              </span>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Congestion &amp; Detour Routing
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Congests the baseline shortest corridor and updates distance, current, and predicted
              routes.
            </p>
          </div>
          <button
            type="button"
            onClick={runDemoScenarioA}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800 cursor-pointer"
          >
            <Route className="h-3.5 w-3.5" aria-hidden="true" />
            Run Scenario A: Congestion
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase text-red-700 dark:text-red-400">
                Scenario B
              </span>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Ambulance Emergency Dispatch
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Evaluates a critical hospital run before/after a corridor bottleneck under queue-bypass
              assumptions.
            </p>
          </div>
          <button
            type="button"
            onClick={runDemoScenarioB}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-red-700 px-3 py-2 text-xs font-medium text-white hover:bg-red-800 cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Run Scenario B: Ambulance Trip
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase text-sky-800 dark:text-sky-300">
                Scenario C
              </span>
              <DataSourceBadge kind="sample" size="xs" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Bus Route Comparison
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Compares two sample bus corridors under the same simulated incident: delay and fleet
              checks.
            </p>
          </div>
          <button
            type="button"
            onClick={runDemoScenarioC}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 dark:bg-slate-100 px-3 py-2 text-xs font-medium text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 cursor-pointer"
          >
            <Bus className="h-3.5 w-3.5" aria-hidden="true" />
            Run Scenario C: Bus Comparison
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">
                Scenario D
              </span>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Before-and-After Table
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Combines route comparison, emergency, and transit rows showing delay vs recovered
              minutes.
            </p>
          </div>
          <button
            type="button"
            onClick={runDemoScenarioD}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-800 cursor-pointer"
          >
            <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
            Run Scenario D: Before &amp; After
          </button>
        </div>
      </section>

      {!demoA && !demoB && !demoC && !demoD && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
          <Sparkles className="mx-auto h-6 w-6 text-blue-700 dark:text-blue-400" aria-hidden="true" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Select Any Demo Scenario Above to Compute Live Steps &amp; Results
          </div>
          <p className="mx-auto max-w-lg text-xs text-slate-500 dark:text-slate-400">
            All metrics, travel times, and route detours shown after clicking will be freshly
            computed with fixed seed <code className="font-mono">{GUIDED_DEMO_SEED}</code> — no
            hard-coded numbers.
          </p>
        </section>
      )}

      {/* Result A: Congestion */}
      {demoA && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Scenario A Result — Congestion &amp; Route Comparison Updating
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
              Seed {demoA.seed} · Congested: {demoA.congestedRoadLabel}
            </span>
          </div>

          <StepTraceList steps={demoA.steps} />

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium">Strategy</th>
                  <th className="py-2 px-3 text-right font-medium">Baseline Est.</th>
                  <th className="py-2 px-3 text-right font-medium">Congested Est.</th>
                  <th className="py-2 px-3 text-right font-medium">Distance (After)</th>
                  <th className="py-2 pl-3 text-right font-medium">A* / Dijkstra Nodes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                {demoA.baseline.routes.map((baseR, idx) => {
                  const chgR = demoA.changed.routes[idx];
                  return (
                    <tr key={baseR.id}>
                      <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                        {baseR.label}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-700 dark:text-slate-300">
                        {fmtMin(baseR.scoredMinutes)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                        {fmtMin(chgR?.scoredMinutes ?? null)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-700 dark:text-slate-300">
                        {chgR?.distanceKm !== null && chgR?.distanceKm !== undefined
                          ? `${chgR.distanceKm.toFixed(2)} km`
                          : '—'}
                      </td>
                      <td className="py-2.5 pl-3 text-right text-slate-600 dark:text-slate-400">
                        {chgR?.aStarNodesExpanded ?? '—'} / {chgR?.dijkstraNodesExpanded ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-3.5 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Without Rerouting</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {fmtMin(demoA.noRerouteMin)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Delay Without Rerouting</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-red-700 dark:text-red-400">
                {fmtSignedMin(demoA.delayNoRerouteMin)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Recovered by Rerouting</div>
              <div className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {fmtMin(demoA.recoveredMin)} ({demoA.routeSwitched ? 'Detoured' : 'Same corridor'})
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Result B: Ambulance Trip */}
      {demoB && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Scenario B Result — Ambulance Emergency Trip
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
              Seed {demoB.seed} · Critical bypass {demoB.bypassShare.toFixed(2)} (ASSUMPTION, not measured)
            </span>
          </div>

          <div className="flex items-start gap-2 rounded-md border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
            <span>
              <strong>Recommendation only: no traffic signals or other drivers are controlled.</strong>{' '}
              Destination: {demoB.hospitalName} (Node {demoB.destinationId}).
            </span>
          </div>

          <StepTraceList steps={demoB.steps} />

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                Baseline ETA
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {demoB.scenarioEval.caseB.baseline.ok
                  ? `${demoB.scenarioEval.caseB.baseline.etaMinutes.toFixed(2)} min`
                  : 'No route'}
              </div>
              <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {demoB.scenarioEval.caseB.baseline.totalDistanceKm.toFixed(2)} km
              </div>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                If No Reroute
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-red-700 dark:text-red-400">
                {fmtMin(demoB.scenarioEval.caseB.noRerouteMinutes)}
              </div>
              <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                Delay {fmtSignedMin(demoB.scenarioEval.caseB.delayWithoutReroutingMinutes)}
              </div>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                Rerouted ETA
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {demoB.scenarioEval.caseB.changed.ok
                  ? `${demoB.scenarioEval.caseB.changed.etaMinutes.toFixed(2)} min`
                  : 'No route'}
              </div>
              <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {demoB.scenarioEval.caseB.changed.totalDistanceKm.toFixed(2)} km
              </div>
            </div>

            <div className="rounded-md border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400">
                Minutes Recovered
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {fmtMin(demoB.scenarioEval.caseB.minutesRecoveredByRerouting)}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {demoB.scenarioEval.caseB.routeChanged ? 'Alternate detour' : 'Primary held'}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Result C: Bus Route Comparison */}
      {demoC && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Scenario C Result — Bus Route Comparison ({SAMPLE_ROUTES_LABEL})
              </h2>
              <DataSourceBadge kind="sample" size="xs" />
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
              Seed {demoC.seed} · Incident: {demoC.congestedRoadLabel}
            </span>
          </div>

          <StepTraceList steps={demoC.steps} />

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium">Sample Corridor</th>
                  <th className="py-2 px-2 text-right font-medium">Free-Flow</th>
                  <th className="py-2 px-2 text-right font-medium">Baseline SIM</th>
                  <th className="py-2 px-2 text-right font-medium">Congested SIM</th>
                  <th className="py-2 px-2 text-right font-medium">Trip Delta</th>
                  <th className="py-2 px-2 text-right font-medium">Congested Segs</th>
                  <th className="py-2 pl-2 text-right font-medium">Buses Needed / Fleet</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                {demoC.scenarioEval.caseC.routes.map((item) => (
                  <tr key={item.route.id}>
                    <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                      {item.route.code} — {item.route.name}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-600 dark:text-slate-400">
                      {item.baseline.freeFlowTripTimeMin.toFixed(2)} min
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                      {fmtMin(item.baseline.expectedTripTimeMin)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                      {fmtMin(item.changed.expectedTripTimeMin)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-amber-800 dark:text-amber-300">
                      {fmtSignedMin(item.tripTimeDeltaMin)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                      {item.baseline.congestedSegments.length} → {item.changed.congestedSegments.length}
                    </td>
                    <td className="py-2.5 pl-2 text-right text-slate-900 dark:text-slate-100">
                      {item.changed.fleetCheck
                        ? `${item.changed.fleetCheck.busesNeeded} / ${item.changed.fleetCheck.assignedFleetBuses} (${item.changed.fleetCheck.fleetEnough ? 'Enough' : 'Short'})`
                        : 'Blocked'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Result D: Before-and-After Table */}
      {demoD && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Scenario D Result — Unified Before-and-After Table (SIMULATED)
              </h2>
              <DataSourceBadge kind="simulated" size="xs" />
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
              Seed {demoD.seed} · Congested: {demoD.congestedRoadLabel}
            </span>
          </div>

          <StepTraceList steps={demoD.steps} />

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium">Category &amp; Case</th>
                  <th className="py-2 px-2 text-right font-medium">Baseline Est.</th>
                  <th className="py-2 px-2 text-right font-medium">No Reroute</th>
                  <th className="py-2 px-2 text-right font-medium">Rerouted</th>
                  <th className="py-2 px-2 text-right font-medium">Delay (No Reroute)</th>
                  <th className="py-2 px-2 text-right font-medium">Recovered</th>
                  <th className="py-2 pl-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                {demoD.scenarioEval.caseD.map((row) => (
                  <tr key={row.id} className="align-top">
                    <td className="py-2.5 pr-3 font-sans">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        {row.category}
                      </div>
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {row.label}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                      {fmtMin(row.baselineMinutes)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">
                      {fmtMin(row.changedWithoutReroutingMinutes)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold text-slate-900 dark:text-slate-100">
                      {fmtMin(row.changedReroutedMinutes)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-red-700 dark:text-red-400">
                      {fmtSignedMin(row.delayWithoutReroutingMinutes)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                      {fmtMin(row.minutesRecoveredByRerouting)}
                    </td>
                    <td className="py-2.5 pl-3 font-sans text-slate-600 dark:text-slate-400">
                      {row.rerouteNote}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function StepTraceList({ steps }: { steps: DemoStepTrace[] }) {
  return (
    <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {steps.map((step) => (
        <li
          key={step.stepNumber}
          className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3 text-xs space-y-1"
        >
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-700 font-mono text-[10px] font-bold text-white">
              {step.stepNumber}
            </span>
            <span>{step.title}</span>
          </div>
          <p className="pl-7 text-slate-600 dark:text-slate-400 leading-relaxed">{step.detail}</p>
        </li>
      ))}
    </ol>
  );
}
