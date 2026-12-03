import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bus,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FileJson,
  FlaskConical,
  Grid,
  Info,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Map as MapIcon,
  Menu,
  Moon,
  Play,
  RotateCcw,
  Route,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  TrendingUp,
  User as UserIcon,
  X,
  XCircle,
} from 'lucide-react';
import {
  canAccessAdminPages,
  canAccessAmbulancePages,
  canAccessBusOperatorDashboard,
  canAccessTab,
  canRecordAmbulanceTrip,
  canSubmitTransitProposals,
  clearOsmCache,
  computeNetworkIdentifier,
  DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
  DEFAULT_BPR_COST_CONFIG,
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_PREDICTION_MODEL_CONFIG,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  DEFAULT_TRANSIT_ASSUMPTIONS,
  evaluateTrafficSnapshot,
  formatHashForTab,
  generateSampleBusRoutes,
  generateSampleCityNetwork,
  getOsmCacheSummary,
  isRestrictedTab,
  isSuspendedProfile,
  loadRoadNetworkForViewport,
  mergeOfficialAndSampleBusRoutes,
  OSM_DEFAULT_SPEED_KMH,
  OSM_NETWORK_LABEL,
  parseSavedScenarios,
  parseTabFromAddress,
  roleDisplayLabel,
  runAllSelfTests,
  SAMPLE_CITY_LABEL,
  trainPredictionModel,
  type AmbulanceBypassAssumptions,
  type AmbulanceTripRecord,
  type AppTabId,
  type BoundingBox,
  type BprCostConfig,
  type BusRouteDefinition,
  type CongestionThresholds,
  type DayOfWeek,
  type OsmClassSpeedDefaults,
  type OverpassProgressUpdate,
  type PairedRoutingEvaluationResult,
  type PartialStaleExperimentResult,
  type PredictionModelConfig,
  type RoadIncident,
  type RoadNetwork,
  type RouteComparisonResult,
  type ScenarioDefinition,
  type SelfTestSuiteResult,
  type TrafficModelConfig,
  type TrainedPredictionModel,
  type TransitAssumptions,
  type TransitProposalRecord,
  type UserProfileRecord,
} from './engine';
import {
  adminDeleteSharedScenario,
  adminDeleteTransitRoute,
  adminLogSimulationAction,
  adminReviewTransitProposal,
  adminSaveSharedScenario,
  adminSaveTransitRoute,
  auth,
  ensureUserProfileOnSignIn,
  saveAmbulanceTripToFirestore,
  signOutCurrentUser,
  submitTransitProposalToFirestore,
  subscribeToAmbulanceTrips,
  subscribeToOwnUserProfile,
  subscribeToSharedScenarios,
  subscribeToTransitProposals,
  subscribeToTransitRoutes,
} from './firebase/client';
import TrafficMapPage from './components/TrafficMapPage';
import TrafficPredictionPage from './components/TrafficPredictionPage';
import RouteComparisonPage from './components/RouteComparisonPage';
import PublicTransportPage from './components/PublicTransportPage';
import AmbulanceConsolePage from './components/AmbulanceConsolePage';
import TripHistoryPage from './components/TripHistoryPage';
import ScenariosPage from './components/ScenariosPage';
import AccountPage from './components/AccountPage';
import AdminPage from './components/AdminPage';
import VerificationPage from './components/VerificationPage';
import EvaluationPage from './components/EvaluationPage';
import ReportsPage from './components/ReportsPage';
import GuidedDemoPage from './components/GuidedDemoPage';
import LimitationsPage from './components/LimitationsPage';
import DataSourcesPage from './components/DataSourcesPage';
import ArchitecturePage from './components/ArchitecturePage';
import {
  DataSourceBadge,
  PagePurposeBanner,
  type DataSourceKind,
} from './components/DataSourceBadge';

type ActiveTab = AppTabId;

const LEGACY_TRIP_HISTORY_STORAGE_KEY = 'urban_route_platform_ambulance_trips_v1';
const SCENARIOS_STORAGE_KEY = 'urban_route_platform_scenarios_v1';
const THEME_STORAGE_KEY = 'urban_route_platform_theme';

const DEFAULT_ANNA_NAGAR_BBOX: BoundingBox = {
  south: 13.074,
  west: 80.199,
  north: 13.096,
  east: 80.221,
};

interface PageMeta {
  title: string;
  moduleName: string;
  purpose: string;
  badge: DataSourceKind;
  secondaryBadge?: DataSourceKind;
}

const PAGE_META: Record<ActiveTab, PageMeta> = {
  map: {
    title: 'Traffic Map',
    moduleName: 'AI-Based Traffic Management',
    purpose: 'Inspect simulated road congestion, adjust time-of-day load curves, and place manual road incidents on the loaded road graph.',
    badge: 'simulated',
  },
  prediction: {
    title: 'Prediction',
    moduleName: 'AI-Based Traffic Management',
    purpose: 'Train and evaluate an in-browser Random Forest model on simulated historical hourly traffic against chronological baselines.',
    badge: 'historical',
    secondaryBadge: 'simulated',
  },
  compare: {
    title: 'Route Compare',
    moduleName: 'AI-Based Traffic Management',
    purpose: 'Compare shortest-distance, simulated traffic-aware, and prediction-driven routes under one shared travel-time model.',
    badge: 'simulated',
  },
  transit: {
    title: 'Public Transport',
    moduleName: 'Smart Public Transport Optimization',
    purpose: 'View sample and official approved bus corridors, travel times, and timetables under simulated traffic.',
    badge: 'simulated',
    secondaryBadge: 'sample',
  },
  operator: {
    title: 'Bus Operator Dashboard',
    moduleName: 'Smart Public Transport Optimization',
    purpose: 'Manage assigned bus corridors, headways, fleet sizing, and route modification proposals under simulated traffic.',
    badge: 'simulated',
    secondaryBadge: 'sample',
  },
  ambulance: {
    title: 'Emergency',
    moduleName: 'Emergency Route Optimization',
    purpose: 'Recommend severity-weighted hospital routes under simulated congestion with playback and verified dispatch logging.',
    badge: 'simulated',
  },
  history: {
    title: 'Emergency Trip History',
    moduleName: 'Emergency Route Optimization',
    purpose: 'Review immutable simulated ambulance trip records stored in Firestore with role-based access enforcement.',
    badge: 'simulated',
  },
  scenarios: {
    title: 'Scenarios',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Configure road closures or load overrides and measure simulated before-and-after impacts across all three modules.',
    badge: 'simulated',
  },
  evaluation: {
    title: 'Evaluation',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Evaluate prediction errors, 150-trip paired routing confidence intervals, and partial-information regret under SIMULATED conditions.',
    badge: 'simulated',
  },
  verification: {
    title: 'Verification',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Audit automated engine self-test pass/fail verdicts and export reproducible verification tables from the loaded network.',
    badge: 'simulated',
  },
  reports: {
    title: 'Reports',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Review computed performance tables and charts aggregated directly from simulated engine runs with no hard-coded numbers.',
    badge: 'simulated',
  },
  demo: {
    title: 'Guided Demo',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Run four deterministic fixed-seed demonstrations (Scenarios A–D) with visible step traces and real computed results.',
    badge: 'simulated',
    secondaryBadge: 'sample',
  },
  limitations: {
    title: 'Limitations',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Document modeling assumptions, simulated traffic boundaries, and scope limits across the platform.',
    badge: 'simulated',
  },
  tests: {
    title: 'Self-Tests',
    moduleName: 'Evaluation & Analysis',
    purpose: 'Load an OpenStreetMap or offline road network, configure BPR assumptions, and execute all deterministic engine self-tests.',
    badge: 'simulated',
  },
  'data-sources': {
    title: 'Data Sources',
    moduleName: 'Proposal Documentation',
    purpose: 'Inspect every map, traffic history, bus route, and future data source together with its current implementation status.',
    badge: 'historical',
    secondaryBadge: 'simulated',
  },
  architecture: {
    title: 'Architecture',
    moduleName: 'Proposal Documentation',
    purpose: 'Review the five-layer platform architecture showing implemented modules and components reserved for future work.',
    badge: 'simulated',
  },
  account: {
    title: 'Account & Role Access',
    moduleName: 'Governance',
    purpose: 'Manage sign-in, view your Firestore-verified role profile, and submit operator or emergency access requests.',
    badge: 'simulated',
  },
  admin: {
    title: 'Admin Governance Console',
    moduleName: 'Governance',
    purpose: 'Manage user roles, review access requests, assign bus corridors, and inspect immutable administrative audit logs.',
    badge: 'simulated',
  },
};

function formatClockMinutes(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    typeof window !== 'undefined'
      ? parseTabFromAddress(window.location.pathname, window.location.hash, window.location.search)
      : 'map',
  );
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });

  useEffect(() => {
    function syncFromAddressBar() {
      setActiveTab(
        parseTabFromAddress(window.location.pathname, window.location.hash, window.location.search),
      );
    }
    window.addEventListener('hashchange', syncFromAddressBar);
    window.addEventListener('popstate', syncFromAddressBar);
    return () => {
      window.removeEventListener('hashchange', syncFromAddressBar);
      window.removeEventListener('popstate', syncFromAddressBar);
    };
  }, []);

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage quota errors
    }
  }, [theme]);
  const [fileName, setFileName] = useState<string | null>(null);
  const [network, setNetwork] = useState<RoadNetwork | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  // OpenStreetMap Overpass loader, road-class speed defaults & IndexedDB cache state
  const [osmLoading, setOsmLoading] = useState(false);
  const [osmProgress, setOsmProgress] = useState<OverpassProgressUpdate | null>(null);
  const [osmError, setOsmError] = useState<string | null>(null);
  const [osmCacheCount, setOsmCacheCount] = useState<number>(0);
  const [classSpeedDefaults, setClassSpeedDefaults] = useState<OsmClassSpeedDefaults>({
    ...OSM_DEFAULT_SPEED_KMH,
  });
  const lastViewportBoundsRef = useRef<BoundingBox | null>(null);

  useEffect(() => {
    void getOsmCacheSummary().then((summary) => {
      setOsmCacheCount(summary.entryCount);
    });
  }, []);

  // Editable BPR routing assumptions (Step 1)
  const [costConfig, setCostConfig] = useState<BprCostConfig>({ ...DEFAULT_BPR_COST_CONFIG });

  // Editable SIMULATED traffic model, congestion thresholds, clock, and incidents (Step 2)
  const [trafficConfig, setTrafficConfig] = useState<TrafficModelConfig>({
    ...DEFAULT_TRAFFIC_MODEL_CONFIG,
  });
  const [thresholds, setThresholds] = useState<CongestionThresholds>({
    ...DEFAULT_CONGESTION_THRESHOLDS,
  });
  const [timeOfDayMinutes, setTimeOfDayMinutes] = useState<number>(510); // 08:30 AM peak
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>(0); // Monday
  const [incidents, setIncidents] = useState<Map<number, RoadIncident>>(() => new Map());

  // Editable Random Forest prediction model config & trained model (Step 3)
  const [predictionConfig, setPredictionConfig] = useState<PredictionModelConfig>({
    ...DEFAULT_PREDICTION_MODEL_CONFIG,
  });
  const [trainedModel, setTrainedModel] = useState<TrainedPredictionModel | null>(null);

  // Public transport sample routes (local demo defaults) + official Firestore routes & proposals
  const [sampleTransitRoutes, setSampleTransitRoutes] = useState<BusRouteDefinition[]>([]);
  const [officialTransitRoutes, setOfficialTransitRoutes] = useState<BusRouteDefinition[]>([]);
  const [transitAssumptions, setTransitAssumptions] = useState<TransitAssumptions>({
    ...DEFAULT_TRANSIT_ASSUMPTIONS,
  });
  const [transitProposals, setTransitProposals] = useState<TransitProposalRecord[]>([]);
  const [transitSyncError, setTransitSyncError] = useState<string | null>(null);

  // Ambulance queue-bypass assumptions and Firestore-only trip history (never persisted in localStorage)
  const [ambulanceBypassAssumptions, setAmbulanceBypassAssumptions] =
    useState<AmbulanceBypassAssumptions>({
      ...DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS,
    });
  const [ambulanceTripHistory, setAmbulanceTripHistory] = useState<AmbulanceTripRecord[]>([]);

  // Purge any legacy browser localStorage ambulance trip records on mount
  useEffect(() => {
    try {
      window.localStorage.removeItem(LEGACY_TRIP_HISTORY_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  // Shared scenarios from Firestore + optional offline localStorage scratchpad
  const [sharedScenarios, setSharedScenarios] = useState<ScenarioDefinition[]>([]);
  const [scenarioSyncError, setScenarioSyncError] = useState<string | null>(null);
  const [savedScenarios, setSavedScenarios] = useState<ScenarioDefinition[]>(() => {
    if (typeof window === 'undefined') {
      return [];
    }
    try {
      return parseSavedScenarios(window.localStorage.getItem(SCENARIOS_STORAGE_KEY)).map((s) => ({
        ...s,
        source: 'local' as const,
      }));
    } catch {
      return [];
    }
  });

  const [suiteResult, setSuiteResult] = useState<SelfTestSuiteResult | null>(null);
  const [latestRouteComparison, setLatestRouteComparison] = useState<RouteComparisonResult | null>(
    null,
  );
  const [latestRoutingEvalResult, setLatestRoutingEvalResult] =
    useState<PairedRoutingEvaluationResult | null>(null);
  const [latestExperimentResult, setLatestExperimentResult] =
    useState<PartialStaleExperimentResult | null>(null);

  // Firebase Auth & Firestore-verified user profile (role NEVER trusted from browser)
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [tripSyncError, setTripSyncError] = useState<string | null>(null);
  const suspendedNoticeRef = useRef<string | null>(null);

  const hasBusOperatorAccess = canAccessBusOperatorDashboard(userProfile);
  const hasAmbulanceAccess = canAccessAmbulancePages(userProfile);
  const canCreateAmbulanceTrips = canRecordAmbulanceTrip(userProfile);
  const hasAdminAccess = canAccessAdminPages(userProfile);
  const isAccountSuspended = isSuspendedProfile(userProfile);
  const canOpenEmergencyPages = hasAmbulanceAccess;
  const activeEmergencyTrips = hasAmbulanceAccess ? ambulanceTripHistory : [];
  const tabAccess = canAccessTab(activeTab, userProfile);

  const currentNetworkId = useMemo(
    () => (network ? computeNetworkIdentifier(network) : ''),
    [network],
  );

  const { routes: transitRoutes, skippedIncompatibleOfficialIds } = useMemo(
    () =>
      mergeOfficialAndSampleBusRoutes(
        sampleTransitRoutes,
        officialTransitRoutes,
        network,
        currentNetworkId,
      ),
    [sampleTransitRoutes, officialTransitRoutes, network, currentNetworkId],
  );

  const allScenariosForReports = useMemo(() => {
    const seen = new Set<string>();
    const combined: ScenarioDefinition[] = [];
    for (const s of [...sharedScenarios, ...savedScenarios]) {
      if (!seen.has(s.id)) {
        seen.add(s.id);
        combined.push(s);
      }
    }
    return combined;
  }, [sharedScenarios, savedScenarios]);

  useEffect(() => {
    let profileUnsub: (() => void) | null = null;
    const authUnsub = onAuthStateChanged(auth, (user) => {
      if (profileUnsub) {
        profileUnsub();
        profileUnsub = null;
      }
      setAuthUser(user);

      if (!user) {
        setUserProfile(null);
        setAmbulanceTripHistory([]);
        setTransitProposals([]);
        setTripSyncError(null);
        setProfileError(suspendedNoticeRef.current);
        try {
          window.localStorage.removeItem(LEGACY_TRIP_HISTORY_STORAGE_KEY);
        } catch {
          // Ignore storage access errors
        }
        setAuthReady(true);
        return;
      }

      suspendedNoticeRef.current = null;
      setProfileError(null);
      void ensureUserProfileOnSignIn(user).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('suspended')) {
          suspendedNoticeRef.current = msg;
        }
        setProfileError(msg);
      });

      profileUnsub = subscribeToOwnUserProfile(
        user.uid,
        (profile) => {
          if (profile && isSuspendedProfile(profile)) {
            const msg = 'Login refused: this account has been suspended by an administrator.';
            suspendedNoticeRef.current = msg;
            setUserProfile(null);
            setAmbulanceTripHistory([]);
            setTransitProposals([]);
            setProfileError(msg);
            setAuthReady(true);
            void signOutCurrentUser();
            return;
          }
          setUserProfile(profile);
          setAuthReady(true);
        },
        (err) => {
          setProfileError(err.message);
          setAuthReady(true);
        },
      );
    });

    return () => {
      if (profileUnsub) {
        profileUnsub();
      }
      authUnsub();
    };
  }, []);

  useEffect(() => {
    if (!userProfile || !canAccessAmbulancePages(userProfile)) {
      setTripSyncError(null);
      setAmbulanceTripHistory([]);
      return;
    }
    const unsub = subscribeToAmbulanceTrips(
      userProfile,
      (trips) => {
        setTripSyncError(null);
        setAmbulanceTripHistory(trips);
      },
      (err) => {
        setTripSyncError(err.message);
      },
    );
    return () => unsub();
  }, [userProfile?.uid, userProfile?.role, userProfile?.status, userProfile?.ambulanceCode]);

  // Real-time Firestore listener: Official Bus Routes (/transitRoutes)
  useEffect(() => {
    const unsub = subscribeToTransitRoutes(
      hasAdminAccess,
      (routesList) => {
        setTransitSyncError(null);
        setOfficialTransitRoutes(routesList);
      },
      (err) => {
        setTransitSyncError(err.message);
      },
    );
    return () => unsub();
  }, [hasAdminAccess]);

  // Real-time Firestore listener: Bus Route Proposals (/transitProposals)
  useEffect(() => {
    if (!userProfile || userProfile.status !== 'active') {
      setTransitProposals([]);
      return;
    }
    const unsub = subscribeToTransitProposals(
      userProfile,
      (items) => {
        setTransitSyncError(null);
        setTransitProposals(items);
      },
      (err) => {
        setTransitSyncError(err.message);
      },
    );
    return () => unsub();
  }, [userProfile?.uid, userProfile?.role, userProfile?.status]);

  // Real-time Firestore listener: Shared What-If Scenarios (/scenarios)
  useEffect(() => {
    const unsub = subscribeToSharedScenarios(
      hasAdminAccess,
      (items) => {
        setScenarioSyncError(null);
        setSharedScenarios(items);
      },
      (err) => {
        setScenarioSyncError(err.message);
      },
    );
    return () => unsub();
  }, [hasAdminAccess]);

  const trafficSnapshot = useMemo(() => {
    if (!network) {
      return null;
    }
    return evaluateTrafficSnapshot(
      network,
      trafficConfig,
      costConfig,
      thresholds,
      timeOfDayMinutes,
      dayOfWeek,
      incidents,
    );
  }, [network, trafficConfig, costConfig, thresholds, timeOfDayMinutes, dayOfWeek, incidents]);

  function trainAndRunTests(
    targetNetwork: RoadNetwork,
    bprCfg: BprCostConfig,
    trCfg: TrafficModelConfig,
    thresh: CongestionThresholds,
    predCfg: PredictionModelConfig,
    trAssumptions: TransitAssumptions = transitAssumptions,
    ambBypass: AmbulanceBypassAssumptions = ambulanceBypassAssumptions,
  ) {
    const model = trainPredictionModel(targetNetwork, trCfg, bprCfg, predCfg);
    setTrainedModel(model);
    const result = runAllSelfTests(
      targetNetwork,
      bprCfg,
      trCfg,
      thresh,
      predCfg,
      model,
      trAssumptions,
      ambBypass,
    );
    setSuiteResult(result);
  }

  function applyLoadedNetwork(
    nextNetwork: RoadNetwork,
    nextWarnings: string[],
    sourceDisplayName: string,
  ) {
    setFileName(sourceDisplayName);
    setNetwork(nextNetwork);
    setWarnings(nextWarnings);
    setIncidents(new Map());
    setLatestRouteComparison(null);
    setLatestRoutingEvalResult(null);
    setLatestExperimentResult(null);
    setSampleTransitRoutes(generateSampleBusRoutes(nextNetwork));
    trainAndRunTests(
      nextNetwork,
      costConfig,
      trafficConfig,
      thresholds,
      predictionConfig,
      transitAssumptions,
      ambulanceBypassAssumptions,
    );
  }

  async function handleLoadNetworkForBounds(bbox: BoundingBox) {
    if (osmLoading) return;
    setOsmError(null);
    setLoadError(null);
    setOsmLoading(true);
    setOsmProgress({
      stage: 'validating',
      message: 'Validating map viewport size (max 4 km × 4 km)...',
    });

    try {
      const result = await loadRoadNetworkForViewport(bbox, {
        classSpeedDefaults,
        onProgress: (update) => setOsmProgress(update),
      });

      if (!result.ok) {
        setOsmError(result.error);
        return;
      }

      applyLoadedNetwork(result.network, result.warnings, OSM_NETWORK_LABEL);
      const summary = await getOsmCacheSummary();
      setOsmCacheCount(summary.entryCount);
    } catch (err) {
      setOsmError(
        err instanceof Error
          ? err.message
          : 'Unexpected error loading road network from OpenStreetMap Overpass API.',
      );
    } finally {
      setOsmLoading(false);
      setOsmProgress(null);
    }
  }

  function handleUseSampleCity() {
    setOsmError(null);
    setLoadError(null);
    const sampleNetwork = generateSampleCityNetwork(classSpeedDefaults);
    applyLoadedNetwork(sampleNetwork, [], SAMPLE_CITY_LABEL);
  }

  async function handleClearOsmCache() {
    await clearOsmCache();
    setOsmCacheCount(0);
  }

  function handleHeaderLoadMapNetwork() {
    if (activeTab !== 'map') {
      selectTab('map');
    }
    const targetBbox = lastViewportBoundsRef.current ?? DEFAULT_ANNA_NAGAR_BBOX;
    void handleLoadNetworkForBounds(targetBbox);
  }

  function updateConfigField(field: keyof BprCostConfig, rawValue: string) {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) {
      return;
    }
    setCostConfig((prev) => ({ ...prev, [field]: parsed }));
  }

  function handleResetAssumptions() {
    const resetBpr = { ...DEFAULT_BPR_COST_CONFIG };
    const resetTraffic = { ...DEFAULT_TRAFFIC_MODEL_CONFIG };
    const resetThresh = { ...DEFAULT_CONGESTION_THRESHOLDS };
    const resetPred = { ...DEFAULT_PREDICTION_MODEL_CONFIG };
    const resetTransit = { ...DEFAULT_TRANSIT_ASSUMPTIONS };
    const resetAmbBypass = { ...DEFAULT_AMBULANCE_BYPASS_ASSUMPTIONS };
    setCostConfig(resetBpr);
    setTrafficConfig(resetTraffic);
    setThresholds(resetThresh);
    setPredictionConfig(resetPred);
    setTransitAssumptions(resetTransit);
    setAmbulanceBypassAssumptions(resetAmbBypass);
    setLatestRoutingEvalResult(null);
    setLatestExperimentResult(null);
    if (network) {
      trainAndRunTests(
        network,
        resetBpr,
        resetTraffic,
        resetThresh,
        resetPred,
        resetTransit,
        resetAmbBypass,
      );
    }
  }

  function handleRerunTests() {
    if (network) {
      trainAndRunTests(network, costConfig, trafficConfig, thresholds, predictionConfig);
    }
  }

  function handleRetrainPrediction(nextPredConfig: PredictionModelConfig) {
    setLatestRoutingEvalResult(null);
    if (network) {
      trainAndRunTests(network, costConfig, trafficConfig, thresholds, nextPredConfig);
    }
  }

  function handleUpsertIncident(incident: RoadIncident) {
    setIncidents((prev) => {
      const next = new Map(prev);
      next.set(incident.edgeIndex, incident);
      return next;
    });
  }

  function handleRemoveIncident(edgeIndex: number) {
    setIncidents((prev) => {
      const next = new Map(prev);
      next.delete(edgeIndex);
      return next;
    });
  }

  function handleClearAllIncidents() {
    setIncidents(new Map());
  }

  async function handleSubmitTransitProposal(
    originalRoute: BusRouteDefinition,
    proposedRoute: BusRouteDefinition,
    justification: string,
  ): Promise<void> {
    if (!userProfile || !canSubmitTransitProposals(userProfile)) {
      throw new Error(
        'Only an active admin-approved Bus Operator (for assigned routes) or Administrator can submit transit proposals.',
      );
    }
    await submitTransitProposalToFirestore(
      userProfile,
      currentNetworkId || 'default_network',
      originalRoute,
      proposedRoute,
      justification,
    );
  }

  async function handleReviewTransitProposal(
    proposal: TransitProposalRecord,
    decision: 'approved' | 'rejected',
    comment: string,
  ): Promise<void> {
    if (!userProfile || !hasAdminAccess) {
      throw new Error('Only an active administrator can approve or reject bus route proposals.');
    }
    await adminReviewTransitProposal(userProfile, proposal, decision, comment);
  }

  async function handleAdminReseedSimulation(nextSeed: number): Promise<void> {
    if (!userProfile || !hasAdminAccess) {
      throw new Error('Only an active administrator can reseed the simulation.');
    }
    const cleanSeed = Math.max(1, Math.min(999_999_999, Math.round(nextSeed)));
    const nextTrafficConfig: TrafficModelConfig = {
      ...trafficConfig,
      seed: cleanSeed,
    };
    setTrafficConfig(nextTrafficConfig);
    setLatestRoutingEvalResult(null);
    setLatestExperimentResult(null);
    if (network) {
      trainAndRunTests(network, costConfig, nextTrafficConfig, thresholds, predictionConfig);
    }
    await adminLogSimulationAction(
      userProfile,
      'reseed_simulation',
      'SIM_SEED',
      `Reseeded SIMULATED traffic generator to seed ${cleanSeed} and retrained Random Forest.`,
    );
  }

  async function handleAdminUpdateThresholds(next: CongestionThresholds): Promise<void> {
    if (!userProfile || !hasAdminAccess) {
      throw new Error('Only an active administrator can modify congestion thresholds.');
    }
    setThresholds(next);
    if (network) {
      trainAndRunTests(network, costConfig, trafficConfig, next, predictionConfig);
    }
    await adminLogSimulationAction(
      userProfile,
      'update_thresholds',
      'SIM_THRESHOLDS',
      `Updated SIMULATED congestion thresholds to yellowMin=${next.yellowMin.toFixed(2)}, redMin=${next.redMin.toFixed(2)}.`,
    );
  }

  async function handleAdminSaveOfficialRoute(route: BusRouteDefinition): Promise<void> {
    if (!userProfile) {
      throw new Error('Only an active administrator can save official bus routes.');
    }
    await adminSaveTransitRoute(userProfile, route, currentNetworkId || 'default_network', true);
  }

  async function handleAdminDeleteOfficialRoute(
    routeKey: string,
    routeLabel: string,
  ): Promise<void> {
    if (!userProfile) {
      throw new Error('Only an active administrator can delete official bus routes.');
    }
    await adminDeleteTransitRoute(userProfile, routeKey, routeLabel);
  }

  function handleSaveAmbulanceTrip(record: AmbulanceTripRecord) {
    if (!userProfile || !canRecordAmbulanceTrip(userProfile)) {
      setTripSyncError(
        'Only active ambulance operator accounts with an assigned ambulance code can record trip logs in Firestore.',
      );
      return;
    }
    setTripSyncError(null);
    void saveAmbulanceTripToFirestore(userProfile, record).catch((err) => {
      setTripSyncError(err instanceof Error ? err.message : String(err));
    });
  }

  async function handleSaveSharedScenario(scenario: ScenarioDefinition): Promise<string> {
    if (!userProfile || !network) {
      throw new Error('Load a road network and sign in as an active administrator first.');
    }
    return adminSaveSharedScenario(userProfile, scenario, network, true);
  }

  async function handleDeleteSharedScenario(
    scenarioId: string,
    scenarioName: string,
  ): Promise<void> {
    if (!userProfile) {
      throw new Error('Only an active administrator can delete shared scenarios.');
    }
    await adminDeleteSharedScenario(userProfile, scenarioId, scenarioName);
  }

  function handleSaveLocalScenario(scenario: ScenarioDefinition) {
    setSavedScenarios((prev) => {
      const next = [scenario, ...prev.filter((item) => item.id !== scenario.id)];
      try {
        window.localStorage.setItem(SCENARIOS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  function handleDeleteLocalScenario(scenarioId: string) {
    setSavedScenarios((prev) => {
      const next = prev.filter((item) => item.id !== scenarioId);
      try {
        window.localStorage.setItem(SCENARIOS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  function selectTab(tab: ActiveTab) {
    setActiveTab(tab);
    setMobileNavOpen(false);
    try {
      const nextHash = formatHashForTab(tab);
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
    } catch {
      // Ignore history/hash restriction errors in sandboxed iframes
    }
    if ((tab === 'verification' || tab === 'tests') && network) {
      trainAndRunTests(
        network,
        costConfig,
        trafficConfig,
        thresholds,
        predictionConfig,
        transitAssumptions,
        ambulanceBypassAssumptions,
      );
    }
  }

  function renderNavButton(tab: ActiveTab, label: string, Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>) {
    const isActive = activeTab === tab;
    return (
      <button
        key={tab}
        type="button"
        onClick={() => selectTab(tab)}
        className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
          isActive
            ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-slate-100'
        }`}
      >
        <Icon
          className={`h-4 w-4 shrink-0 ${
            isActive ? 'text-blue-700 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'
          }`}
          aria-hidden={true}
        />
        <span className="truncate">{label}</span>
      </button>
    );
  }

  const sidebarContent = (
    <div className="flex h-full flex-col">
      {/* Sidebar Brand Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-4 dark:border-slate-800">
        <span className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
          Urban Route Platform
        </span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:hidden dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer"
          aria-label="Close navigation menu"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Primary Left Navigation */}
      <nav
        className="flex-1 overflow-y-auto px-3 py-4 space-y-5"
        aria-label="Primary navigation"
      >
        <div className="space-y-1">
          <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            AI-Based Traffic Management
          </div>
          {renderNavButton('map', 'Traffic Map', MapIcon)}
          {renderNavButton('prediction', 'Prediction', TrendingUp)}
          {renderNavButton('compare', 'Route Compare', Route)}
        </div>

        <div className="space-y-1">
          <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Smart Public Transport Optimization
          </div>
          {renderNavButton('transit', 'Public Transport', Bus)}
          {hasBusOperatorAccess && renderNavButton('operator', 'Operator Dashboard', SlidersHorizontal)}
        </div>

        {hasAmbulanceAccess && (
          <div className="space-y-1">
            <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
              Emergency Route Optimization
            </div>
            {renderNavButton('ambulance', 'Emergency', Activity)}
            {renderNavButton('history', 'Trip History', Clock)}
          </div>
        )}

        <div className="space-y-1">
          <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
            Analysis &amp; Proposal Docs
          </div>
          {renderNavButton('scenarios', 'Scenarios', SlidersHorizontal)}
          {renderNavButton('evaluation', 'Evaluation', FlaskConical)}
          {renderNavButton('verification', 'Verification', ShieldCheck)}
          {renderNavButton('reports', 'Reports', BarChart3)}
          {renderNavButton('demo', 'Guided Demo', Play)}
          {renderNavButton('limitations', 'Limitations', Info)}
          {renderNavButton('tests', 'Self-Tests', FileJson)}
          {renderNavButton('data-sources', 'Data Sources', Database)}
          {renderNavButton('architecture', 'Architecture', Layers)}
        </div>

        {hasAdminAccess && (
          <div className="space-y-1">
            <div className="px-3 pb-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
              Governance
            </div>
            {renderNavButton('admin', 'Admin Console', Shield)}
          </div>
        )}
      </nav>

      {/* Sidebar Footer: Account + Light / Dark Theme Switch */}
      <div className="border-t border-slate-200 p-3 space-y-2.5 dark:border-slate-800">
        <button
          type="button"
          onClick={() => selectTab('account')}
          className={`flex w-full items-center gap-2.5 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
            activeTab === 'account'
              ? 'border-blue-700 bg-blue-50 text-blue-900 dark:border-blue-500 dark:bg-blue-950/50 dark:text-blue-200'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:bg-slate-800'
          }`}
          title="Account & role verification"
        >
          {hasAdminAccess ? (
            <Shield className="h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" aria-hidden="true" />
          ) : (
            <UserIcon className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">
              {!authReady
                ? 'Checking Auth...'
                : userProfile
                  ? userProfile.status === 'suspended'
                    ? 'Account Suspended'
                    : roleDisplayLabel(userProfile.role)
                  : 'Sign In / Account'}
            </div>
            {userProfile?.email && (
              <div className="truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                {userProfile.email}
              </div>
            )}
          </div>
        </button>

        {/* Light / Dark Mode Segmented Toggle */}
        <div
          className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1 dark:bg-slate-800"
          role="group"
          aria-label="Color theme"
        >
          <button
            type="button"
            onClick={() => setTheme('light')}
            aria-pressed={theme === 'light'}
            className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              theme === 'light'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Light</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme('dark')}
            aria-pressed={theme === 'dark'}
            className={`inline-flex items-center justify-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              theme === 'dark'
                ? 'bg-slate-900 dark:bg-blue-600 text-slate-100 shadow-xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Dark</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Desktop Persistent Left Sidebar */}
      <aside className="print:hidden hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:sticky lg:top-0 lg:h-screen border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Left Navigation Drawer */}
      {mobileNavOpen && (
        <div className="print:hidden fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-64 max-w-[82vw] flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Right Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {isAccountSuspended && userProfile && (
          <div
            role="alert"
            className="print:hidden border-b border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/90 px-4 py-2.5 text-xs text-red-950 dark:text-red-100 sticky top-0 z-50 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400"
                  aria-hidden="true"
                />
                <span>
                  <strong>Account Suspended ({userProfile.email}):</strong> An administrator has
                  suspended this account. Access to protected operational modules (Admin Console,
                  Ambulance Console, Trip History, and role requests) is immediately revoked in both
                  the interface and Firestore Security Rules.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => selectTab('account')}
                  className="rounded border border-red-300 dark:border-red-700 bg-white dark:bg-red-950 px-2.5 py-1 text-[11px] font-medium text-red-900 dark:text-red-100 hover:bg-red-100 dark:hover:bg-red-900/60 cursor-pointer"
                >
                  Account Status
                </button>
                <button
                  type="button"
                  onClick={() => void signOutCurrentUser()}
                  className="inline-flex items-center gap-1 rounded bg-red-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-800 cursor-pointer"
                >
                  <LogOut className="h-3 w-3" aria-hidden="true" />
                  Sign Out
                </button>
              </div>
            </div>
          </div>
        )}
        <header className="print:hidden sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900/95">
          <div className="flex items-center justify-between gap-4 px-5 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-50 lg:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                aria-label="Open navigation menu"
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                {PAGE_META[activeTab].title}
              </span>
              <DataSourceBadge kind={PAGE_META[activeTab].badge} size="xs" />
              {PAGE_META[activeTab].secondaryBadge && (
                <DataSourceBadge kind={PAGE_META[activeTab].secondaryBadge} size="xs" />
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {theme === 'dark' ? (
                  <>
                    <Sun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                    <span className="hidden sm:inline">Light Mode</span>
                  </>
                ) : (
                  <>
                    <Moon className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" aria-hidden="true" />
                    <span className="hidden sm:inline">Dark Mode</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={osmLoading}
                onClick={handleHeaderLoadMapNetwork}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0 cursor-pointer"
                title="Load OpenStreetMap major roads and hospitals for the current map area (<= 4 km x 4 km)"
              >
                {osmLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden md:inline">
                  {osmLoading ? 'Loading OSM roads...' : 'Load road network for this map area'}
                </span>
                <span className="md:hidden">
                  {osmLoading ? 'Loading...' : 'Load map roads'}
                </span>
              </button>
            </div>
          </div>

          {/* Loaded Network Context Line */}
          {network && (
            <div className="border-t border-slate-200 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-1.5 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                  <span className="font-sans font-medium text-slate-800 dark:text-slate-200">
                    {network.source?.kind === 'osm-overpass'
                      ? OSM_NETWORK_LABEL
                      : fileName ?? 'network.json'}
                  </span>
                  {network.source?.kind === 'osm-overpass' && (
                    <span className="rounded bg-sky-100 dark:bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-medium text-sky-800 dark:text-sky-300">
                      {network.source.loadedFromCache ? 'IndexedDB cache' : 'Overpass'}
                    </span>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{network.counts.nodes.toLocaleString()} junctions</span>
                  <span aria-hidden="true">·</span>
                  <span>{network.counts.undirectedEdges.toLocaleString()} two-way roads</span>
                  <span aria-hidden="true">·</span>
                  <span>{network.counts.hospitals.toLocaleString()} hospitals</span>
                </div>
                {suiteResult && (
                  <button
                    type="button"
                    onClick={() => selectTab('verification')}
                    className="font-mono text-xs tabular-nums hover:underline cursor-pointer"
                  >
                    <span
                      className={
                        suiteResult.allPassed
                          ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                          : 'text-red-700 dark:text-red-400 font-semibold'
                      }
                    >
                      Self-tests: {suiteResult.passedCount}/{suiteResult.totalCount} passed
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </header>

        {loadError && activeTab !== 'tests' && (
          <div className="mx-auto w-full max-w-6xl px-5 pt-5">
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-md border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-200"
            >
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold">Failed to load road network</div>
                <div className="font-mono break-words">{loadError}</div>
              </div>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-6">
        <div className="print:hidden">
          <PagePurposeBanner
            moduleName={PAGE_META[activeTab].moduleName}
            pageTitle={PAGE_META[activeTab].title}
            purpose={PAGE_META[activeTab].purpose}
            badge={PAGE_META[activeTab].badge}
            secondaryBadge={PAGE_META[activeTab].secondaryBadge}
          />
        </div>

        {activeTab === 'data-sources' && (
          <DataSourcesPage
            network={network}
            trainedModel={trainedModel}
            transitRoutes={transitRoutes}
            osmCacheCount={osmCacheCount}
          />
        )}

        {activeTab === 'architecture' && <ArchitecturePage />}

        {activeTab === 'map' && (
          <TrafficMapPage
            network={network}
            snapshot={trafficSnapshot}
            timeOfDayMinutes={timeOfDayMinutes}
            dayOfWeek={dayOfWeek}
            trafficConfig={trafficConfig}
            thresholds={thresholds}
            classSpeedDefaults={classSpeedDefaults}
            incidents={incidents}
            osmLoading={osmLoading}
            osmProgress={osmProgress}
            osmError={osmError}
            osmCacheCount={osmCacheCount}
            onTimeChange={setTimeOfDayMinutes}
            onDayChange={setDayOfWeek}
            onTrafficConfigChange={setTrafficConfig}
            onThresholdsChange={setThresholds}
            onClassSpeedDefaultsChange={setClassSpeedDefaults}
            onUpsertIncident={handleUpsertIncident}
            onRemoveIncident={handleRemoveIncident}
            onClearAllIncidents={handleClearAllIncidents}
            onLoadNetworkForBounds={(bbox) => void handleLoadNetworkForBounds(bbox)}
            onUseSampleCity={handleUseSampleCity}
            onClearOsmCache={() => void handleClearOsmCache()}
            onViewportBoundsChange={(bbox) => {
              lastViewportBoundsRef.current = bbox;
            }}
          />
        )}

        {activeTab === 'prediction' && (
          <TrafficPredictionPage
            network={network}
            trainedModel={trainedModel}
            predictionConfig={predictionConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            onPredictionConfigChange={setPredictionConfig}
            onRetrain={handleRetrainPrediction}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {activeTab === 'compare' && (
          <RouteComparisonPage
            network={network}
            trainedModel={trainedModel}
            busRoutes={transitRoutes}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            incidents={incidents}
            onComparisonChange={setLatestRouteComparison}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {!authReady && isRestrictedTab(activeTab) ? (
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
            <span>Verifying Firebase account and Firestore RBAC permissions...</span>
          </section>
        ) : !tabAccess.allowed ? (
          <section
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-6 space-y-3"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-red-800 dark:text-red-300">
              <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {isAccountSuspended
                  ? `Account Suspended — ${PAGE_META[activeTab].title} Blocked`
                  : `Access Restricted — ${PAGE_META[activeTab].title}`}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {tabAccess.reason ??
                'Your verified Firebase Firestore profile does not have permission to open this role page.'}
            </p>
            <button
              type="button"
              onClick={() => selectTab('account')}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 cursor-pointer"
            >
              Open Account &amp; Role Verification
            </button>
          </section>
        ) : null}

        {authReady && tabAccess.allowed && activeTab === 'transit' && (
          <PublicTransportPage
            network={network}
            networkId={currentNetworkId}
            routes={transitRoutes}
            assumptions={transitAssumptions}
            proposals={canSubmitTransitProposals(userProfile) ? transitProposals : []}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            incidents={incidents}
            userProfile={userProfile}
            defaultSubView="routes"
            transitSyncError={transitSyncError}
            skippedIncompatibleOfficialIds={skippedIncompatibleOfficialIds}
            onAssumptionsChange={setTransitAssumptions}
            onSubmitProposal={handleSubmitTransitProposal}
            onReviewProposal={handleReviewTransitProposal}
            onAdminSaveOfficialRoute={handleAdminSaveOfficialRoute}
            onAdminDeleteOfficialRoute={handleAdminDeleteOfficialRoute}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {authReady && tabAccess.allowed && activeTab === 'operator' && hasBusOperatorAccess && (
          <PublicTransportPage
            network={network}
            networkId={currentNetworkId}
            routes={transitRoutes}
            assumptions={transitAssumptions}
            proposals={transitProposals}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            incidents={incidents}
            userProfile={userProfile}
            defaultSubView="proposals"
            transitSyncError={transitSyncError}
            skippedIncompatibleOfficialIds={skippedIncompatibleOfficialIds}
            onAssumptionsChange={setTransitAssumptions}
            onSubmitProposal={handleSubmitTransitProposal}
            onReviewProposal={handleReviewTransitProposal}
            onAdminSaveOfficialRoute={handleAdminSaveOfficialRoute}
            onAdminDeleteOfficialRoute={handleAdminDeleteOfficialRoute}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {authReady && tabAccess.allowed && activeTab === 'ambulance' && canOpenEmergencyPages && userProfile && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Verified Role: {roleDisplayLabel(userProfile.role)}
                </span>
                {userProfile.ambulanceCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
                      Unit {userProfile.ambulanceCode}
                    </span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="font-mono text-slate-500 dark:text-slate-400">{userProfile.email}</span>
              </div>
              {tripSyncError && (
                <span className="font-mono text-red-700 dark:text-red-400">Firestore sync error: {tripSyncError}</span>
              )}
            </div>
            <AmbulanceConsolePage
              network={network}
              timeOfDayMinutes={timeOfDayMinutes}
              dayOfWeek={dayOfWeek}
              trafficConfig={trafficConfig}
              bprConfig={costConfig}
              thresholds={thresholds}
              incidents={incidents}
              bypassAssumptions={ambulanceBypassAssumptions}
              tripHistoryCount={activeEmergencyTrips.length}
              canRecordTrip={canCreateAmbulanceTrips}
              onTimeChange={setTimeOfDayMinutes}
              onDayChange={setDayOfWeek}
              onBypassAssumptionsChange={setAmbulanceBypassAssumptions}
              onSaveTripRecord={handleSaveAmbulanceTrip}
              onOpenTripHistory={() => selectTab('history')}
              onLoadFromMapArea={() => selectTab('map')}
              onUseSampleCity={handleUseSampleCity}
            />
          </div>
        )}

        {authReady && tabAccess.allowed && activeTab === 'history' && canOpenEmergencyPages && (
          <TripHistoryPage
            trips={activeEmergencyTrips}
            isAdminView={hasAdminAccess}
            isLocalSession={false}
            onReturnToConsole={() => selectTab('ambulance')}
          />
        )}

        {activeTab === 'account' && (
          <AccountPage
            authReady={authReady}
            authUser={authUser}
            userProfile={userProfile}
            profileError={profileError}
          />
        )}

        {authReady && tabAccess.allowed && activeTab === 'admin' && hasAdminAccess && userProfile && (
          <AdminPage
            adminProfile={userProfile}
            busRoutes={transitRoutes}
            transitProposals={transitProposals}
            trafficConfig={trafficConfig}
            thresholds={thresholds}
            onReviewTransitProposal={handleReviewTransitProposal}
            onAdminReseedSimulation={handleAdminReseedSimulation}
            onAdminUpdateThresholds={handleAdminUpdateThresholds}
          />
        )}

        {activeTab === 'scenarios' && (
          <ScenariosPage
            network={network}
            trainedModel={trainedModel}
            busRoutes={transitRoutes}
            timeOfDayMinutes={timeOfDayMinutes}
            dayOfWeek={dayOfWeek}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            transitAssumptions={transitAssumptions}
            ambulanceBypassAssumptions={ambulanceBypassAssumptions}
            mapIncidents={incidents}
            userProfile={userProfile}
            sharedScenarios={sharedScenarios}
            localScenarios={savedScenarios}
            scenarioSyncError={scenarioSyncError}
            onSaveSharedScenario={handleSaveSharedScenario}
            onDeleteSharedScenario={handleDeleteSharedScenario}
            onSaveLocalScenario={handleSaveLocalScenario}
            onDeleteLocalScenario={handleDeleteLocalScenario}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {activeTab === 'evaluation' && (
          <EvaluationPage
            network={network}
            trainedModel={trainedModel}
            latestRoutingEvalResult={latestRoutingEvalResult}
            latestExperimentResult={latestExperimentResult}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            onRoutingEvalComputed={setLatestRoutingEvalResult}
            onExperimentResultComputed={setLatestExperimentResult}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {activeTab === 'verification' && (
          <VerificationPage
            network={network}
            fileName={fileName}
            suiteResult={suiteResult}
            onRunAllSelfTests={handleRerunTests}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {activeTab === 'reports' && (
          <ReportsPage
            network={network}
            trainedModel={trainedModel}
            latestRouteComparison={latestRouteComparison}
            savedScenarios={allScenariosForReports}
            latestRoutingEvalResult={latestRoutingEvalResult}
            latestExperimentResult={latestExperimentResult}
            transitRoutes={transitRoutes}
            transitAssumptions={transitAssumptions}
            ambulanceBypassAssumptions={ambulanceBypassAssumptions}
            ambulanceTripHistory={canOpenEmergencyPages ? activeEmergencyTrips : []}
            canViewTripHistory={canOpenEmergencyPages}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            timeOfDayMinutes={timeOfDayMinutes}
            dayOfWeek={dayOfWeek}
            incidents={incidents}
            onRoutingEvalComputed={setLatestRoutingEvalResult}
            onExperimentResultComputed={setLatestExperimentResult}
            onNavigateTab={(tab) => selectTab(tab)}
            onLoadFromMapArea={() => selectTab('map')}
            onUseSampleCity={handleUseSampleCity}
          />
        )}

        {activeTab === 'demo' && (
          <GuidedDemoPage
            network={network}
            trafficConfig={trafficConfig}
            bprConfig={costConfig}
            thresholds={thresholds}
            predictionConfig={predictionConfig}
            transitAssumptions={transitAssumptions}
            ambulanceBypassAssumptions={ambulanceBypassAssumptions}
            classSpeedDefaults={classSpeedDefaults}
            transitRoutes={transitRoutes}
            onUseSampleCity={handleUseSampleCity}
            onLoadFromMapArea={() => selectTab('map')}
          />
        )}

        {activeTab === 'limitations' && (
          <LimitationsPage
            bprConfig={costConfig}
            thresholds={thresholds}
            transitAssumptions={transitAssumptions}
            ambulanceBypassAssumptions={ambulanceBypassAssumptions}
            classSpeedDefaults={classSpeedDefaults}
          />
        )}

        {activeTab === 'tests' && (
          <div className="space-y-8">
            <section className="space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Engine Self-Test Suite &amp; Road Network
              </h1>
              <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Load major roads and hospitals directly from OpenStreetMap Overpass via the Leaflet
                Traffic Map (cached by bounding box in IndexedDB), or generate the built-in SAMPLE
                city grid. All built-in engine self-tests run automatically after loading.
              </p>
            </section>

            {/* Road Network Source (OpenStreetMap Overpass or Fallback SAMPLE City Grid) */}
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <div className="flex h-full flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        <Download className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                        <span>Primary: OpenStreetMap Overpass</span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                        Position the Leaflet Traffic Map to any urban area up to 4 km × 4 km and
                        click{' '}
                        <strong className="font-semibold text-slate-800 dark:text-slate-200">
                          Load roads for this map area
                        </strong>{' '}
                        (labeled <code className="font-mono">{OSM_NETWORK_LABEL}</code>).
                      </p>
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => selectTab('map')}
                          className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 cursor-pointer"
                        >
                          <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Open Traffic Map
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleClearOsmCache()}
                          disabled={osmLoading || osmCacheCount === 0}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
                        >
                          <Database className="h-3.5 w-3.5" aria-hidden="true" />
                          Clear cache ({osmCacheCount})
                        </button>
                      </div>
                    </div>

                    <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                        <Grid className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                        <span>Fallback: Built-In SAMPLE City Grid</span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                        Generate a connected 7 × 7 two-way sample road grid centered on Anna Nagar,
                        Chennai using your editable road-class speed defaults — no file upload
                        required.
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800/80 pt-3">
                    <div className="min-w-0 text-xs text-slate-500 dark:text-slate-400">
                      {fileName ? (
                        <span className="block truncate font-mono text-slate-700 dark:text-slate-300" title={fileName}>
                          Active: {fileName}
                        </span>
                      ) : (
                        <span>No road network loaded yet.</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleUseSampleCity}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Grid className="h-3.5 w-3.5" aria-hidden="true" />
                      Use sample city (SAMPLE)
                    </button>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-7">
                <div className="flex h-full flex-col justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Loaded Road Network Counts
                      </h2>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {network?.source?.kind === 'osm-overpass'
                          ? OSM_NETWORK_LABEL
                          : 'Two-way roads · SIMULATED graph metrics'}
                      </span>
                    </div>

                    {loadError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-xs text-red-800 dark:text-red-300"
                      >
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                        <div className="space-y-1">
                          <div className="font-semibold">Failed to load network.json</div>
                          <div className="font-mono break-words">{loadError}</div>
                        </div>
                      </div>
                    )}

                    {network ? (
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                        <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                          <div className="text-xs text-slate-500 dark:text-slate-400">Junctions</div>
                          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {network.counts.nodes.toLocaleString()}
                          </div>
                        </div>

                        <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                          <div className="text-xs text-slate-500 dark:text-slate-400">Roads (Two-Way)</div>
                          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {network.counts.undirectedEdges.toLocaleString()}
                          </div>
                          <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                            {network.counts.directedEdges.toLocaleString()} directed
                          </div>
                        </div>

                        <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                          <div className="text-xs text-slate-500 dark:text-slate-400">Hospitals</div>
                          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {network.counts.hospitals.toLocaleString()}
                          </div>
                        </div>

                        <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                          <div className="text-xs text-slate-500 dark:text-slate-400">Max Posted Speed</div>
                          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {network.maxSpeedKmh.toFixed(1)}
                          </div>
                          <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                            km/h
                          </div>
                        </div>
                      </div>
                    ) : (
                      !loadError && (
                        <div className="border-t border-slate-100 dark:border-slate-800/80 py-8 text-sm text-slate-500 dark:text-slate-400">
                          Click <strong>Load road network for this map area</strong> on Traffic Map
                          (or click <strong>Use sample city (SAMPLE)</strong>) to display computed
                          junction, road, and hospital counts.
                        </div>
                      )
                    )}

                    {warnings.length > 0 && (
                      <div className="space-y-1.5 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/35 p-3 text-xs text-amber-900 dark:text-amber-200">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle
                            className="h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400"
                            aria-hidden="true"
                          />
                          <span>Geometry Note</span>
                        </div>
                        {warnings.map((warning, idx) => (
                          <p key={idx} className="leading-relaxed">
                            {warning}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>

                  {network && network.hospitals.length > 0 && (
                    <div className="mt-4 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-xs text-slate-600 dark:text-slate-400">
                      <span className="font-medium text-slate-700 dark:text-slate-300">Hospitals in file: </span>
                      {network.hospitals
                        .slice(0, 6)
                        .map((h) => `${h.name} (node ${h.nodeId})`)
                        .join(' · ')}
                      {network.hospitals.length > 6
                        ? ` · +${network.hospitals.length - 6} more`
                        : ''}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Editable SIMULATED BPR Cost Assumptions */}
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    SIMULATED BPR Congestion &amp; Time-of-Day Assumptions
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Formula: <code className="font-mono text-slate-700 dark:text-slate-300">t0 = (km / speed) * 60</code>{' '}
                    ·{' '}
                    <code className="font-mono text-slate-700 dark:text-slate-300">
                      t = t0 * (1 + alpha * x^beta)
                    </code>{' '}
                    with load <code className="font-mono text-slate-700 dark:text-slate-300">x</code> clamped to{' '}
                    <code className="font-mono text-slate-700 dark:text-slate-300">
                      [{costConfig.minLoad}, {costConfig.maxLoad}]
                    </code>
                    .
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResetAssumptions}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/70 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset Defaults
                  </button>
                  <button
                    type="button"
                    onClick={handleRerunTests}
                    disabled={!network}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    Re-run Self-Tests
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">BPR alpha</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={costConfig.bprAlpha}
                    onChange={(e) => updateConfigField('bprAlpha', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">BPR beta</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={costConfig.bprBeta}
                    onChange={(e) => updateConfigField('bprBeta', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">Load clamp min</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max={costConfig.maxLoad}
                    value={costConfig.minLoad}
                    onChange={(e) => updateConfigField('minLoad', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">Load clamp max</span>
                  <input
                    type="number"
                    step="0.1"
                    min={costConfig.minLoad}
                    value={costConfig.maxLoad}
                    onChange={(e) => updateConfigField('maxLoad', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">SIMULATED base load x</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="2"
                    value={costConfig.baseLoad}
                    onChange={(e) => updateConfigField('baseLoad', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">SIMULATED peak added x</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    max="2"
                    value={costConfig.peakAddedLoad}
                    onChange={(e) => updateConfigField('peakAddedLoad', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Morning peak ({formatClockMinutes(costConfig.morningPeakMin)})
                  </span>
                  <input
                    type="number"
                    step="15"
                    min="0"
                    max="1439"
                    value={costConfig.morningPeakMin}
                    onChange={(e) => updateConfigField('morningPeakMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">
                    Evening peak ({formatClockMinutes(costConfig.eveningPeakMin)})
                  </span>
                  <input
                    type="number"
                    step="15"
                    min="0"
                    max="1439"
                    value={costConfig.eveningPeakMin}
                    onChange={(e) => updateConfigField('eveningPeakMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="block font-medium text-slate-700 dark:text-slate-300">Peak spread sigma (min)</span>
                  <input
                    type="number"
                    step="10"
                    min="1"
                    max="360"
                    value={costConfig.peakSpreadMin}
                    onChange={(e) => updateConfigField('peakSpreadMin', e.target.value)}
                    className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </div>
            </section>

            {/* Self-Test Results List */}
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Engine Self-Test Results (SIMULATED)
                </h2>
                {suiteResult ? (
                  <div className="flex items-center gap-2 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                    <span
                      className={
                        suiteResult.allPassed
                          ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                          : 'font-semibold text-red-700 dark:text-red-400'
                      }
                    >
                      {suiteResult.passedCount}/{suiteResult.totalCount} PASSED
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{suiteResult.totalDurationMs.toFixed(1)} ms total</span>
                  </div>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">Waiting for road network</span>
                )}
              </div>

              {suiteResult ? (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {suiteResult.results.map((test) => (
                    <li key={test.id} className="py-4 first:pt-4 last:pb-0">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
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
                          <div>
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{test.name}</div>
                            <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-300">{test.summary}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 font-mono text-xs tabular-nums shrink-0">
                          <span
                            className={`font-semibold ${
                              test.passed ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                            }`}
                          >
                            {test.passed ? 'PASS' : 'FAIL'}
                          </span>
                          <span className="text-slate-300" aria-hidden="true">
                            /
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">{test.durationMs.toFixed(1)} ms</span>
                        </div>
                      </div>

                      <ul className="mt-2.5 ml-6.5 space-y-1 font-mono text-xs text-slate-600 dark:text-slate-400">
                        {test.details.map((line, lineIdx) => (
                          <li key={lineIdx} className="break-words">
                            {line}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  Load OpenStreetMap roads from Traffic Map or click{' '}
                  <strong>Use sample city (SAMPLE)</strong> to run all built-in engine self-tests
                  automatically.
                </div>
              )}
            </section>
          </div>
        )}
        </main>
      </div>
    </div>
  );
}
