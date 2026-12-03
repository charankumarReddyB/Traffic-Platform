/**
 * Pure TypeScript Report Aggregation Engine.
 * Every table row and chart series is computed directly from engine outputs and
 * recorded session/Firestore data. No numbers are hand-typed or invented.
 * Contains NO UI or framework imports.
 */

import type {
  AmbulanceBypassAssumptions,
  AmbulanceSeverity,
  AmbulanceTripRecord,
} from './ambulance';
import { findDivergentRouteExample, type TrainedPredictionModel } from './predict';
import { compareRoutes, type RouteComparisonResult } from './routeComparison';
import {
  evaluateScenario,
  type ScenarioDefinition,
  type ScenarioEvaluationResult,
} from './scenarios';
import {
  evaluateBusRoute,
  type BusRouteDefinition,
  type BusRouteEvaluation,
  type TransitAssumptions,
} from './transit';
import type {
  BprCostConfig,
  CongestionThresholds,
  DayOfWeek,
  RoadIncident,
  RoadNetwork,
  TrafficModelConfig,
} from './types';

export interface PredictionErrorReportRow {
  modelKey: 'randomForest' | 'historicalMean' | 'lastObserved';
  label: string;
  mae: number;
  rmse: number;
  sampleCount: number;
}

export interface SeverityTripSummaryRow {
  severity: AmbulanceSeverity;
  label: string;
  count: number;
  completedCount: number;
  cancelledCount: number;
  avgPlannedEtaMin: number | null;
  avgDistanceKm: number | null;
}

export interface TripHistoryReportSummary {
  totalTrips: number;
  completedCount: number;
  cancelledCount: number;
  avgDistanceKm: number | null;
  avgPlannedEtaMin: number | null;
  avgElapsedMin: number | null;
  bySeverity: SeverityTripSummaryRow[];
}

export function buildPredictionErrorReport(
  trainedModel: TrainedPredictionModel | null,
): PredictionErrorReportRow[] {
  if (!trainedModel) {
    return [];
  }
  const ev = trainedModel.evaluation;
  return [
    {
      modelKey: 'randomForest',
      label: ev.randomForest.label,
      mae: ev.randomForest.mae,
      rmse: ev.randomForest.rmse,
      sampleCount: ev.testSamplesTotal,
    },
    {
      modelKey: 'historicalMean',
      label: ev.historicalMean.label,
      mae: ev.historicalMean.mae,
      rmse: ev.historicalMean.rmse,
      sampleCount: ev.testSamplesTotal,
    },
    {
      modelKey: 'lastObserved',
      label: ev.lastObserved.label,
      mae: ev.lastObserved.mae,
      rmse: ev.lastObserved.rmse,
      sampleCount: ev.testSamplesTotal,
    },
  ];
}

export function computeDefaultRouteComparisonForReport(
  network: RoadNetwork | null,
  trainedModel: TrainedPredictionModel | null,
  trafficConfig: TrafficModelConfig,
  bprConfig: BprCostConfig,
  incidents: ReadonlyMap<number, RoadIncident>,
  departureTimeMinutes: number,
  dayOfWeek: DayOfWeek,
): RouteComparisonResult | null {
  if (!network || !trainedModel || network.nodeIds.length < 2) {
    return null;
  }

  let originId: string | null = null;
  let destinationId: string | null = null;

  if (trainedModel) {
    const example = findDivergentRouteExample(network, trainedModel, bprConfig, dayOfWeek);
    if (example) {
      originId = example.originId;
      destinationId = example.destinationId;
    }
  }

  if (!originId || !destinationId) {
    if (network.hospitals.length > 0) {
      destinationId = network.hospitals[0].nodeId;
      originId = network.nodeIds.find((id) => id !== destinationId) ?? network.nodeIds[0];
    } else {
      originId = network.nodeIds[0];
      destinationId = network.nodeIds[network.nodeIds.length - 1];
    }
  }

  return compareRoutes(
    network,
    originId,
    destinationId,
    departureTimeMinutes,
    dayOfWeek,
    trafficConfig,
    bprConfig,
    trainedModel,
    incidents,
    'current',
  );
}

export function computeTransitFleetReport(
  network: RoadNetwork | null,
  routes: readonly BusRouteDefinition[],
  trafficConfig: TrafficModelConfig,
  bprConfig: BprCostConfig,
  thresholds: CongestionThresholds,
  assumptions: TransitAssumptions,
  departureTimeMinutes: number,
  dayOfWeek: DayOfWeek,
  incidents: ReadonlyMap<number, RoadIncident>,
): BusRouteEvaluation[] {
  if (!network || routes.length === 0) {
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
}

export function computeSavedScenarioReports(
  network: RoadNetwork | null,
  savedScenarios: readonly ScenarioDefinition[],
  busRoutes: readonly BusRouteDefinition[],
  trainedModel: TrainedPredictionModel | null,
  trafficConfig: TrafficModelConfig,
  bprConfig: BprCostConfig,
  thresholds: CongestionThresholds,
  transitAssumptions: TransitAssumptions,
  ambulanceBypassAssumptions: AmbulanceBypassAssumptions,
): ScenarioEvaluationResult[] {
  if (!network || !trainedModel || savedScenarios.length === 0) {
    return [];
  }
  return savedScenarios
    .filter(
      (s) =>
        network.nodes.has(s.routeOriginId) &&
        network.nodes.has(s.routeDestinationId) &&
        network.nodes.has(s.ambulanceOriginId) &&
        network.nodes.has(s.ambulanceDestinationId),
    )
    .map((scenario) =>
      evaluateScenario(
        network,
        scenario,
        trainedModel,
        busRoutes,
        trafficConfig,
        bprConfig,
        thresholds,
        transitAssumptions,
        ambulanceBypassAssumptions,
      ),
    );
}

export function computeTripHistorySummary(
  trips: readonly AmbulanceTripRecord[],
): TripHistoryReportSummary {
  const totalTrips = trips.length;
  const completedCount = trips.filter((t) => t.status === 'Completed').length;
  const cancelledCount = trips.filter((t) => t.status === 'Cancelled').length;

  const avgDistanceKm =
    totalTrips > 0
      ? trips.reduce((acc, t) => acc + t.distanceKm, 0) / totalTrips
      : null;
  const avgPlannedEtaMin =
    totalTrips > 0
      ? trips.reduce((acc, t) => acc + t.plannedEtaMinutes, 0) / totalTrips
      : null;
  const avgElapsedMin =
    totalTrips > 0
      ? trips.reduce((acc, t) => acc + t.simulatedElapsedMinutes, 0) / totalTrips
      : null;

  const severities: { key: AmbulanceSeverity; label: string }[] = [
    { key: 'critical', label: 'Critical' },
    { key: 'urgent', label: 'Urgent' },
    { key: 'routine', label: 'Routine' },
  ];

  const bySeverity: SeverityTripSummaryRow[] = severities.map(({ key, label }) => {
    const group = trips.filter((t) => t.severity === key);
    const n = group.length;
    return {
      severity: key,
      label,
      count: n,
      completedCount: group.filter((t) => t.status === 'Completed').length,
      cancelledCount: group.filter((t) => t.status === 'Cancelled').length,
      avgPlannedEtaMin:
        n > 0 ? group.reduce((acc, t) => acc + t.plannedEtaMinutes, 0) / n : null,
      avgDistanceKm:
        n > 0 ? group.reduce((acc, t) => acc + t.distanceKm, 0) / n : null,
    };
  });

  return {
    totalTrips,
    completedCount,
    cancelledCount,
    avgDistanceKm,
    avgPlannedEtaMin,
    avgElapsedMin,
    bySeverity,
  };
}
