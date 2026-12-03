import { Cpu, Database, Globe, Layers, Users } from 'lucide-react';
import { DataSourceBadge } from './DataSourceBadge';

type ComponentStatus = 'implemented' | 'future';

interface ArchitectureBox {
  title: string;
  detail: string;
  status: ComponentStatus;
}

interface ArchitectureLayer {
  id: string;
  level: string;
  name: string;
  description: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  boxes: ArchitectureBox[];
}

const ARCHITECTURE_LAYERS: ArchitectureLayer[] = [
  {
    id: 'user-layer',
    level: 'Layer 1',
    name: 'User',
    description: 'Role-authenticated stakeholders interacting with the platform interface.',
    Icon: Users,
    boxes: [
      {
        title: 'General Public',
        detail: 'Inspects simulated traffic maps, forecasts, route comparisons, public transport schedules, scenarios, and reports.',
        status: 'implemented',
      },
      {
        title: 'Bus Operators',
        detail: 'Views assigned transit corridors and submits route modification proposals for administrative review.',
        status: 'implemented',
      },
      {
        title: 'Ambulance Operators',
        detail: 'Uses the role-gated Emergency Route Optimization console and accesses their own dispatch trip history.',
        status: 'implemented',
      },
      {
        title: 'Admins',
        detail: 'Manages user roles, reviews operator requests and transit proposals, publishes official routes/scenarios, and audits logs.',
        status: 'implemented',
      },
    ],
  },
  {
    id: 'application-layer',
    level: 'Layer 2',
    name: 'Application',
    description: 'The three core approved proposal modules exposed to users.',
    Icon: Layers,
    boxes: [
      {
        title: 'AI-Based Traffic Management',
        detail: 'Traffic Map, Prediction, and Route Compare views built on the simulated traffic and forecasting engine.',
        status: 'implemented',
      },
      {
        title: 'Smart Public Transport Optimization',
        detail: 'Sample and official bus route evaluation, headway/fleet sizing, and operator proposal approval workflow.',
        status: 'implemented',
      },
      {
        title: 'Emergency Route Optimization',
        detail: 'Severity-weighted hospital route recommendation, simulated dispatch playback, and trip history logging.',
        status: 'implemented',
      },
    ],
  },
  {
    id: 'processing-layer',
    level: 'Layer 3',
    name: 'Processing',
    description: 'Pure TypeScript analytical, graph-routing, and machine-learning computation engines.',
    Icon: Cpu,
    boxes: [
      {
        title: 'Data Preprocessing',
        detail: 'OpenStreetMap graph parsing, largest connected component extraction, Haversine lengths, and chronological feature preparation.',
        status: 'implemented',
      },
      {
        title: 'ML Models',
        detail: 'In-browser Random Forest load regressor evaluated chronologically against Historical Mean and Last Observed baselines.',
        status: 'implemented',
      },
      {
        title: 'A* and Dijkstra',
        detail: 'Time-dependent BPR shortest-path routing with binary MinHeap and admissible straight-line heuristics.',
        status: 'implemented',
      },
      {
        title: 'Prediction Engine',
        detail: 'Generates predicted-load edge cost functions for time-dependent route comparison and congestion hotspot ranking.',
        status: 'implemented',
      },
      {
        title: 'External Feed Ingestion & Signal Study',
        detail: 'Ingesting external traffic feeds and simulated corridor signal timing optimization (signals are never hardware-controlled).',
        status: 'future',
      },
    ],
  },
  {
    id: 'database-layer',
    level: 'Layer 4',
    name: 'Database',
    description: 'Persistent cloud and browser storage supporting multi-role workflows and graph caching.',
    Icon: Database,
    boxes: [
      {
        title: 'Cloud Firestore & Firebase Auth',
        detail: 'Stores RBAC profiles, role requests, official transit routes, route proposals, shared scenarios, ambulance trips, and audit logs.',
        status: 'implemented',
      },
      {
        title: 'IndexedDB Road Graph Cache',
        detail: 'Caches loaded OpenStreetMap road networks locally by bounding box with manual cache clearing.',
        status: 'implemented',
      },
      {
        title: 'Historical Traffic Warehouse',
        detail: 'Long-term multi-month storage for external municipal traffic archives and GTFS schedule snapshots.',
        status: 'future',
      },
    ],
  },
  {
    id: 'external-data-layer',
    level: 'Layer 5',
    name: 'External Data',
    description: 'External geospatial and traffic data sources feeding or planned for the platform.',
    Icon: Globe,
    boxes: [
      {
        title: 'Open Map Data (OpenStreetMap)',
        detail: 'Road network geometry, road classes, posted speeds, and hospital locations via Overpass API or offline network.json.',
        status: 'implemented',
      },
      {
        title: 'Historical Datasets (External Archives)',
        detail: 'External municipal historical speed/flow datasets and published GTFS transit feeds (current traffic history is SIMULATED and bus routes are SAMPLE).',
        status: 'future',
      },
      {
        title: 'Live Traffic & Sensor Feeds',
        detail: 'External road sensors, probe telemetry, and live transit feeds (not connected in the current system).',
        status: 'future',
      },
    ],
  },
];

function StatusTag({ status }: { status: ComponentStatus }) {
  if (status === 'implemented') {
    return (
      <span className="inline-flex items-center rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-800 dark:text-emerald-300 whitespace-nowrap shrink-0">
        Implemented
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0">
      Future
    </span>
  );
}

export default function ArchitecturePage() {
  return (
    <div className="space-y-6">
      <section className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <DataSourceBadge kind="simulated" size="xs" />
          <span className="inline-flex items-center rounded border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-800 dark:text-emerald-300">
            Implemented
          </span>
          <span className="inline-flex items-center rounded border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600 dark:text-slate-300">
            Future
          </span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          System Architecture
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          Five-layer platform architecture aligned with the approved proposal. Each component box is
          marked explicitly as implemented in the current build or reserved for future work.
        </p>
      </section>

      <div className="space-y-4">
        {ARCHITECTURE_LAYERS.map((layer) => {
          const Icon = layer.Icon;
          return (
            <section
              key={layer.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <span className="rounded bg-blue-50 dark:bg-blue-950/60 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-800 dark:text-blue-300">
                    {layer.level}
                  </span>
                  <Icon className="h-4 w-4 text-slate-500 dark:text-slate-400" aria-hidden={true} />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {layer.name} Layer
                  </h2>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{layer.description}</p>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {layer.boxes.map((box) => (
                  <div
                    key={box.title}
                    className={`rounded-md border p-3.5 space-y-2 ${
                      box.status === 'implemented'
                        ? 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40'
                        : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/30 dark:bg-slate-900/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {box.title}
                      </h3>
                      <StatusTag status={box.status} />
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                      {box.detail}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
