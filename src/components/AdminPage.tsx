import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bus,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileCode2,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  UserCheck,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import firestoreRulesRaw from '../../firestore.rules?raw';
import {
  DEFAULT_CONGESTION_THRESHOLDS,
  DEFAULT_TRAFFIC_MODEL_CONFIG,
  roleDisplayLabel,
  USER_ROLES,
  type AdminAuditLogRecord,
  type BusRouteDefinition,
  type CongestionThresholds,
  type RequestableRole,
  type RoleRequestRecord,
  type TrafficModelConfig,
  type TransitProposalRecord,
  type UserProfileRecord,
  type UserRole,
} from '../engine';
import {
  adminApproveRoleRequest,
  adminAssignBusRoutes,
  adminCreateAccountRecord,
  adminRejectRoleRequest,
  adminSetUserSuspended,
  adminUpdateUserRoleAndCode,
  subscribeToAllRoleRequests,
  subscribeToAllUsers,
  subscribeToAuditLogs,
} from '../firebase/client';

interface AdminPageProps {
  adminProfile: UserProfileRecord;
  busRoutes: BusRouteDefinition[];
  transitProposals: TransitProposalRecord[];
  trafficConfig: TrafficModelConfig;
  thresholds: CongestionThresholds;
  onReviewTransitProposal: (
    proposal: TransitProposalRecord,
    decision: 'approved' | 'rejected',
    comment: string,
  ) => Promise<void>;
  onAdminReseedSimulation: (nextSeed: number) => Promise<void>;
  onAdminUpdateThresholds: (next: CongestionThresholds) => Promise<void>;
}

type AdminSubTab =
  | 'users'
  | 'requests'
  | 'proposals'
  | 'provision'
  | 'simulation'
  | 'audit'
  | 'rules';

function formatMs(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function AdminPage({
  adminProfile,
  busRoutes,
  transitProposals,
  trafficConfig,
  thresholds,
  onReviewTransitProposal,
  onAdminReseedSimulation,
  onAdminUpdateThresholds,
}: AdminPageProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('users');
  const [users, setUsers] = useState<UserProfileRecord[]>([]);
  const [requests, setRequests] = useState<RoleRequestRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogRecord[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Per-user draft edits in Users table
  const [roleDrafts, setRoleDrafts] = useState<Record<string, UserRole>>({});
  const [codeDrafts, setCodeDrafts] = useState<Record<string, string>>({});
  const [routeDrafts, setRouteDrafts] = useState<Record<string, string[]>>({});

  // Per-request review drafts
  const [reqCodeDrafts, setReqCodeDrafts] = useState<Record<string, string>>({});
  const [reqNoteDrafts, setReqNoteDrafts] = useState<Record<string, string>>({});

  // Transit proposal comment drafts
  const [propNoteDrafts, setPropNoteDrafts] = useState<Record<string, string>>({});

  // Simulation seed & congestion threshold drafts
  const [seedDraft, setSeedDraft] = useState<string>(String(trafficConfig.seed));
  const [yellowMinDraft, setYellowMinDraft] = useState<string>(String(thresholds.yellowMin));
  const [redMinDraft, setRedMinDraft] = useState<string>(String(thresholds.redMin));

  useEffect(() => {
    setSeedDraft(String(trafficConfig.seed));
  }, [trafficConfig.seed]);

  useEffect(() => {
    setYellowMinDraft(String(thresholds.yellowMin));
    setRedMinDraft(String(thresholds.redMin));
  }, [thresholds.yellowMin, thresholds.redMin]);

  // Provision account record form
  const [provUid, setProvUid] = useState('');
  const [provEmail, setProvEmail] = useState('');
  const [provName, setProvName] = useState('');
  const [provRole, setProvRole] = useState<RequestableRole>('bus_operator');
  const [provCode, setProvCode] = useState('AMB-101');
  const [provRoutes, setProvRoutes] = useState<string[]>([]);
  const [copiedRules, setCopiedRules] = useState(false);

  const availableRouteOptions = useMemo(() => {
    if (busRoutes.length > 0) {
      return busRoutes.map((r) => ({ id: r.id, label: `${r.code} — ${r.name}` }));
    }
    return [
      { id: 'sample-b1', label: 'B1 — Sample Corridor 1' },
      { id: 'sample-b2', label: 'B2 — Sample Corridor 2' },
    ];
  }, [busRoutes]);

  useEffect(() => {
    const unsubUsers = subscribeToAllUsers(
      (list) => setUsers(list),
      (err) => setErrorMsg(err.message),
    );
    const unsubReqs = subscribeToAllRoleRequests(
      (list) => setRequests(list),
      (err) => setErrorMsg(err.message),
    );
    const unsubLogs = subscribeToAuditLogs(
      (list) => setAuditLogs(list),
      (err) => setErrorMsg(err.message),
    );
    return () => {
      unsubUsers();
      unsubReqs();
      unsubLogs();
    };
  }, []);

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'pending').length,
    [requests],
  );

  const pendingProposalsCount = useMemo(
    () => transitProposals.filter((p) => p.status === 'pending').length,
    [transitProposals],
  );

  const activeAdminCount = useMemo(
    () => users.filter((u) => u.role === 'admin' && u.status === 'active').length,
    [users],
  );

  function showSuccess(msg: string) {
    setErrorMsg(null);
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(null), 4000);
  }

  async function handleSaveUserRole(u: UserProfileRecord) {
    const nextRole = roleDrafts[u.uid] ?? u.role;
    const nextCode = codeDrafts[u.uid] ?? u.ambulanceCode;
    setBusyKey(`role-${u.uid}`);
    setErrorMsg(null);
    try {
      await adminUpdateUserRoleAndCode(adminProfile, u, nextRole, nextCode, 'Updated in Admin Users tab');
      showSuccess(`Updated role for ${u.email} to ${nextRole}. Logged to Audit Log.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update role.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleSuspend(u: UserProfileRecord) {
    const suspend = u.status === 'active';
    setBusyKey(`susp-${u.uid}`);
    setErrorMsg(null);
    try {
      await adminSetUserSuspended(
        adminProfile,
        u,
        suspend,
        suspend ? 'Suspended from Admin Users tab.' : 'Reactivated from Admin Users tab.',
      );
      showSuccess(
        `${suspend ? 'Suspended' : 'Reactivated'} ${u.email}. Logged to Audit Log.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to change suspension status.');
    } finally {
      setBusyKey(null);
    }
  }

  function toggleRouteDraft(uid: string, currentAssigned: string[], routeId: string) {
    setRouteDrafts((prev) => {
      const base = prev[uid] ?? currentAssigned;
      const next = base.includes(routeId)
        ? base.filter((id) => id !== routeId)
        : [...base, routeId];
      return { ...prev, [uid]: next };
    });
  }

  async function handleSaveBusRoutes(u: UserProfileRecord) {
    const chosen = routeDrafts[u.uid] ?? u.assignedBusRouteIds;
    setBusyKey(`routes-${u.uid}`);
    setErrorMsg(null);
    try {
      await adminAssignBusRoutes(adminProfile, u, chosen);
      showSuccess(`Updated assigned bus routes for ${u.email}. Logged to Audit Log.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to assign bus routes.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApproveRequest(req: RoleRequestRecord) {
    const code = reqCodeDrafts[req.id] ?? 'AMB-101';
    const note = reqNoteDrafts[req.id] ?? '';
    setBusyKey(`approve-${req.id}`);
    setErrorMsg(null);
    try {
      await adminApproveRoleRequest(adminProfile, req, code, note);
      showSuccess(
        `Approved ${req.requestedRole} request for ${req.userEmail}. Role updated and audit logged.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to approve request.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRejectRequest(req: RoleRequestRecord) {
    const note = reqNoteDrafts[req.id] ?? '';
    setBusyKey(`reject-${req.id}`);
    setErrorMsg(null);
    try {
      await adminRejectRoleRequest(adminProfile, req, note);
      showSuccess(`Rejected ${req.requestedRole} request for ${req.userEmail}. Audit logged.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reject request.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleProvisionRecord(e: React.FormEvent) {
    e.preventDefault();
    setBusyKey('provision');
    setErrorMsg(null);
    try {
      await adminCreateAccountRecord(
        adminProfile,
        provUid,
        provEmail,
        provName,
        provRole,
        provCode,
        provRoutes,
      );
      setProvUid('');
      setProvEmail('');
      setProvName('');
      showSuccess(`Created ${provRole} profile record and recorded audit log.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create account record.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCopyRules() {
    try {
      await navigator.clipboard.writeText(firestoreRulesRaw);
      setCopiedRules(true);
      setTimeout(() => setCopiedRules(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  }

  async function handleReviewBusProposal(
    prop: TransitProposalRecord,
    decision: 'approved' | 'rejected',
  ) {
    const comment = (propNoteDrafts[prop.id] ?? '').trim();
    setBusyKey(`tprop-${prop.id}`);
    setErrorMsg(null);
    try {
      await onReviewTransitProposal(prop, decision, comment);
      showSuccess(
        `${decision === 'approved' ? 'Approved' : 'Rejected'} bus proposal ${prop.proposalId} (${prop.proposedRoute.code}). Logged to Audit Log.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to review bus route proposal.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReseed(overrideSeed?: number) {
    const parsed = overrideSeed ?? Math.round(Number(seedDraft));
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 999_999_999) {
      setErrorMsg('Simulation seed must be an integer between 1 and 999,999,999.');
      return;
    }
    setBusyKey('reseed');
    setErrorMsg(null);
    try {
      setSeedDraft(String(parsed));
      await onAdminReseedSimulation(parsed);
      showSuccess(`Simulation reseeded to ${parsed} and Random Forest retrained. Logged to Audit Log.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reseed simulation.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApplyThresholds(e: React.FormEvent) {
    e.preventDefault();
    const yellowMin = Number(yellowMinDraft);
    const redMin = Number(redMinDraft);
    if (
      !Number.isFinite(yellowMin) ||
      !Number.isFinite(redMin) ||
      yellowMin < 0.1 ||
      yellowMin >= redMin ||
      redMin > 5
    ) {
      setErrorMsg(
        'Congestion thresholds must satisfy 0.10 <= Yellow Min (Green Max) < Red Min (Yellow Max) <= 5.00.',
      );
      return;
    }
    setBusyKey('thresholds');
    setErrorMsg(null);
    try {
      await onAdminUpdateThresholds({ yellowMin, redMin });
      showSuccess(
        `Updated congestion thresholds to Green < ${yellowMin.toFixed(2)}, Red > ${redMin.toFixed(2)}. Logged to Audit Log.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update congestion thresholds.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Admin Governance Console
              </h1>
            </div>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Verified Firestore admin: <span className="font-mono text-slate-800 dark:text-slate-200">{adminProfile.email}</span>. Every role update, suspension, route assignment, proposal review, simulation reseed, and threshold change writes an immutable entry to <code className="font-mono">/auditLogs</code>.
            </p>
          </div>
          <div className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {users.length} users · {pendingCount} role req · {pendingProposalsCount} bus prop · {auditLogs.length} audit entries
          </div>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-xs text-red-800 dark:text-red-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <div className="break-words">{errorMsg}</div>
        </div>
      )}

      {feedbackMsg && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-900 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {/* Left Sub-Navigation + Active Panel */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <nav
          aria-label="Admin console sections"
          className="lg:col-span-3 lg:sticky lg:top-20 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-1"
        >
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            Admin Sections
          </div>
          {(
            [
              { id: 'users', label: `Users (${users.length})`, Icon: Users },
              { id: 'requests', label: `Role Requests (${pendingCount} pending)`, Icon: UserCheck },
              { id: 'proposals', label: `Bus Proposals (${pendingProposalsCount} pending)`, Icon: Bus },
              { id: 'provision', label: 'Create Operator / Ambulance', Icon: UserPlus },
              { id: 'simulation', label: 'Reseed & Thresholds', Icon: SlidersHorizontal },
              { id: 'audit', label: `Audit Log (${auditLogs.length})`, Icon: ClipboardList },
              { id: 'rules', label: 'Firestore Rules', Icon: FileCode2 },
            ] as const
          ).map(({ id, label, Icon }) => {
            const isActive = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`flex w-full items-center gap-2.5 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'border-blue-700 dark:border-blue-500/70 bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200'
                    : 'border-transparent bg-transparent text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="lg:col-span-9 min-w-0 space-y-6">
      {/* TAB 1: USERS LIST, ROLE MANAGEMENT, SUSPENSION & BUS ROUTE ASSIGNMENT */}
      {subTab === 'users' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Registered Users, Roles, Suspensions &amp; Bus Route Assignments
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Assigning role <code className="font-mono">ambulance</code> requires a valid ambulance
              code (e.g. <code className="font-mono">AMB-101</code>). Suspending an account revokes
              its Firestore access immediately.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">User &amp; UID</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Role &amp; Ambulance Code</th>
                  <th className="py-2.5 pr-4 font-medium">Assigned Bus Routes</th>
                  <th className="py-2.5 font-medium text-right">Account Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {users.map((u) => {
                  const draftRole = roleDrafts[u.uid] ?? u.role;
                  const draftCode = codeDrafts[u.uid] ?? u.ambulanceCode;
                  const draftRoutes = routeDrafts[u.uid] ?? u.assignedBusRouteIds;
                  const isSelf = u.uid === adminProfile.uid;
                  const isLastActiveAdmin =
                    u.role === 'admin' && u.status === 'active' && activeAdminCount <= 1;
                  const lockAdminControls = isSelf || isLastActiveAdmin;

                  return (
                    <tr key={u.uid} className="align-top">
                      <td className="py-3 pr-4">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {u.displayName} {isSelf ? '(You)' : ''}
                        </div>
                        <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">{u.email}</div>
                        <div className="font-mono text-[10px] text-slate-400 dark:text-slate-500 break-all">
                          {u.uid}
                        </div>
                        {isLastActiveAdmin && (
                          <div className="mt-1 text-[10px] font-medium text-blue-700 dark:text-blue-400">
                            Last active admin (protected from demotion/suspension)
                          </div>
                        )}
                      </td>

                      <td className="py-3 pr-4">
                        <span
                          className={`font-semibold ${
                            u.status === 'active' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                          }`}
                        >
                          {u.status}
                        </span>
                      </td>

                      <td className="py-3 pr-4 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={draftRole}
                            disabled={lockAdminControls}
                            onChange={(e) =>
                              setRoleDrafts((prev) => ({
                                ...prev,
                                [u.uid]: e.target.value as UserRole,
                              }))
                            }
                            aria-label={`Role for ${u.email}`}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 disabled:bg-slate-100 dark:disabled:bg-slate-800"
                          >
                            {USER_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {roleDisplayLabel(r)} ({r})
                              </option>
                            ))}
                          </select>

                          {draftRole === 'ambulance' && (
                            <input
                              type="text"
                              maxLength={24}
                              value={draftCode}
                              onChange={(e) =>
                                setCodeDrafts((prev) => ({ ...prev, [u.uid]: e.target.value }))
                              }
                              placeholder="AMB-101"
                              aria-label={`Ambulance code for ${u.email}`}
                              className="w-28 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs uppercase text-slate-900 dark:text-slate-100"
                            />
                          )}

                          <button
                            type="button"
                            disabled={lockAdminControls || busyKey === `role-${u.uid}`}
                            onClick={() => void handleSaveUserRole(u)}
                            className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                          >
                            Save Role
                          </button>
                        </div>
                      </td>

                      <td className="py-3 pr-4 space-y-1.5">
                        <div className="flex flex-wrap gap-2">
                          {availableRouteOptions.map((opt) => {
                            const checked = draftRoutes.includes(opt.id);
                            return (
                              <label
                                key={opt.id}
                                className="inline-flex items-center gap-1 text-[11px] text-slate-700 dark:text-slate-300"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    toggleRouteDraft(u.uid, u.assignedBusRouteIds, opt.id)
                                  }
                                  className="accent-blue-700"
                                />
                                <span className="font-mono">{opt.id}</span>
                              </label>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          disabled={busyKey === `routes-${u.uid}`}
                          onClick={() => void handleSaveBusRoutes(u)}
                          className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
                        >
                          Assign Routes
                        </button>
                      </td>

                      <td className="py-3 text-right">
                        <button
                          type="button"
                          disabled={lockAdminControls || busyKey === `susp-${u.uid}`}
                          onClick={() => void handleToggleSuspend(u)}
                          className={`rounded border px-2.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer ${
                            u.status === 'active'
                              ? 'border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60'
                              : 'border-emerald-300 dark:border-emerald-800/70 bg-white dark:bg-slate-900 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/60'
                          }`}
                        >
                          {u.status === 'active' ? 'Suspend' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: OPERATOR / AMBULANCE ROLE REQUESTS */}
      {subTab === 'requests' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Operator &amp; Ambulance Access Requests
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Approving a request atomically updates the request, promotes the user's Firestore
              profile, and appends an audit log entry. Ambulance approvals require an ambulance code.
            </p>
          </div>

          {requests.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No operator or ambulance role requests have been submitted yet.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {requests.map((req) => (
                <li key={req.id} className="py-4 first:pt-1 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {req.userDisplayName}{' '}
                        <span className="font-mono font-normal text-slate-600 dark:text-slate-400">
                          ({req.userEmail})
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-700 dark:text-slate-300">
                        Requested:{' '}
                        <span className="font-semibold text-blue-800 dark:text-blue-300">
                          {roleDisplayLabel(req.requestedRole)}
                        </span>{' '}
                        · Status:{' '}
                        <span
                          className={`font-semibold ${
                            req.status === 'approved'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : req.status === 'rejected'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {req.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{req.justification}</p>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {formatMs(req.createdAtMs)}
                    </span>
                  </div>

                  {req.status === 'pending' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {req.requestedRole === 'ambulance' && (
                        <input
                          type="text"
                          maxLength={24}
                          value={reqCodeDrafts[req.id] ?? 'AMB-101'}
                          onChange={(e) =>
                            setReqCodeDrafts((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                          placeholder="Ambulance Code (AMB-101)"
                          className="w-40 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-mono text-xs uppercase text-slate-900 dark:text-slate-100"
                        />
                      )}
                      <input
                        type="text"
                        maxLength={300}
                        value={reqNoteDrafts[req.id] ?? ''}
                        onChange={(e) =>
                          setReqNoteDrafts((prev) => ({ ...prev, [req.id]: e.target.value }))
                        }
                        placeholder="Admin review note (optional)"
                        className="min-w-[200px] flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={busyKey === `approve-${req.id}`}
                        onClick={() => void handleApproveRequest(req)}
                        className="inline-flex items-center gap-1 rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === `reject-${req.id}`}
                        onClick={() => void handleRejectRequest(req)}
                        className="inline-flex items-center gap-1 rounded border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  ) : (
                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      Reviewed by {req.reviewedByEmail || req.reviewedByUid}
                      {req.assignedAmbulanceCode ? ` · Code: ${req.assignedAmbulanceCode}` : ''}
                      {req.reviewNote ? ` · Note: ${req.reviewNote}` : ''}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* TAB 2B: BUS ROUTE MODIFICATION PROPOSALS */}
      {subTab === 'proposals' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Bus Operator Route &amp; Timetable Proposals
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Approve or reject route modification proposals from <code className="font-mono">/transitProposals</code>. Approvals atomically publish the updated official corridor to <code className="font-mono">/transitRoutes</code> and log an entry in <code className="font-mono">/auditLogs</code>.
            </p>
          </div>

          {transitProposals.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No bus route modification proposals have been submitted yet.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {transitProposals.map((prop) => {
                const isSelf = prop.operatorUid === adminProfile.uid;
                const isBusy = busyKey === `tprop-${prop.id}`;
                return (
                  <li key={prop.id} className="py-4 first:pt-1 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {prop.proposedRoute.code} — {prop.targetRouteLabel}{' '}
                          <span className="font-mono font-normal text-slate-500 dark:text-slate-400">
                            ({prop.proposalId})
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                          Submitted by <span className="font-semibold">{prop.operatorName}</span> · Headway{' '}
                          <span className="font-mono">
                            {prop.originalRoute.headwayMin} → {prop.proposedRoute.headwayMin} min
                          </span>{' '}
                          · Fleet{' '}
                          <span className="font-mono">
                            {prop.originalRoute.assignedFleetBuses} → {prop.proposedRoute.assignedFleetBuses}
                          </span>{' '}
                          · Stops{' '}
                          <span className="font-mono">
                            {prop.originalRoute.stops.length} → {prop.proposedRoute.stops.length}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
                          <span className="font-semibold">Justification:</span> {prop.justification}
                        </p>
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

                    {prop.status === 'pending' ? (
                      isSelf ? (
                        <div className="text-xs text-amber-800 dark:text-amber-300">
                          Self-review blocked: another active administrator must review proposals submitted by your UID.
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            maxLength={400}
                            value={propNoteDrafts[prop.id] ?? ''}
                            onChange={(e) =>
                              setPropNoteDrafts((prev) => ({ ...prev, [prop.id]: e.target.value }))
                            }
                            placeholder="Review comment (saved to Firestore & audit log)"
                            className="min-w-[200px] flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleReviewBusProposal(prop, 'approved')}
                            className="inline-flex items-center gap-1 rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Approve &amp; Publish
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleReviewBusProposal(prop, 'rejected')}
                            className="inline-flex items-center gap-1 rounded border border-red-300 dark:border-red-800/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/60 disabled:opacity-50 cursor-pointer"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            Reject
                          </button>
                        </div>
                      )
                    ) : (
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        Reviewed by {prop.adminUid || 'Admin'}
                        {prop.adminComment ? ` · Note: ${prop.adminComment}` : ''}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* TAB 3: CREATE OPERATOR / AMBULANCE PROFILE RECORD */}
      {subTab === 'provision' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Create Bus Operator or Ambulance Profile Record
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Pre-create a Firestore <code className="font-mono">/users/{'{uid}'}</code> profile for
              a known Firebase Auth UID so the account receives its elevated role and ambulance code
              without self-registration escalation. Existing UIDs are checked first and rejected to
              prevent accidental overwrites—use the Users tab to edit existing accounts.
            </p>
          </div>

          <form onSubmit={(e) => void handleProvisionRecord(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Target Firebase Auth UID</span>
                <input
                  type="text"
                  required
                  maxLength={128}
                  value={provUid}
                  onChange={(e) => setProvUid(e.target.value)}
                  placeholder="e.g. a1B2c3D4e5F6g7H8..."
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Email Address</span>
                <input
                  type="email"
                  required
                  maxLength={254}
                  value={provEmail}
                  onChange={(e) => setProvEmail(e.target.value)}
                  placeholder="operator@city.org"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Display Name</span>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                  placeholder="Transit Dispatch Unit 1"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Role</span>
                <select
                  value={provRole}
                  onChange={(e) => setProvRole(e.target.value as RequestableRole)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="bus_operator">Bus Operator (bus_operator)</option>
                  <option value="ambulance">Ambulance Operator (ambulance)</option>
                </select>
              </label>
            </div>

            {provRole === 'ambulance' ? (
              <label className="block max-w-xs space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Required Ambulance Code (e.g. AMB-101)
                </span>
                <input
                  type="text"
                  required
                  maxLength={24}
                  value={provCode}
                  onChange={(e) => setProvCode(e.target.value)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs uppercase text-slate-900 dark:text-slate-100"
                />
              </label>
            ) : (
              <div className="space-y-1.5 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Assign Bus Routes</span>
                <div className="flex flex-wrap gap-3">
                  {availableRouteOptions.map((opt) => (
                    <label key={opt.id} className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={provRoutes.includes(opt.id)}
                        onChange={() =>
                          setProvRoutes((prev) =>
                            prev.includes(opt.id)
                              ? prev.filter((x) => x !== opt.id)
                              : [...prev, opt.id],
                          )
                        }
                        className="accent-blue-700"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busyKey === 'provision'}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Create Profile Record &amp; Log Audit Entry
            </button>
          </form>
        </section>
      )}

      {/* TAB 3B: RESEED SIMULATION & CONGESTION THRESHOLDS */}
      {subTab === 'simulation' && (
        <div className="space-y-6">
          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Reseed SIMULATED Traffic &amp; Retrain Prediction Model
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Changes the seeded pseudo-random generator for the 4-week SIMULATED traffic dataset, retrains the Random Forest model, re-runs all engine self-tests, and records a <code className="font-mono">reseed_simulation</code> entry in <code className="font-mono">/auditLogs</code>.
              </p>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Simulation Seed (current: {trafficConfig.seed})
                </span>
                <input
                  type="number"
                  min="1"
                  max="999999999"
                  step="1"
                  value={seedDraft}
                  onChange={(e) => setSeedDraft(e.target.value)}
                  className="w-44 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <button
                type="button"
                disabled={busyKey === 'reseed'}
                onClick={() => void handleReseed()}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Apply Seed &amp; Retrain
              </button>

              <button
                type="button"
                disabled={busyKey === 'reseed'}
                onClick={() => {
                  const nextSeed = Math.floor(1000 + Math.random() * 90000);
                  void handleReseed(nextSeed);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
              >
                Randomize &amp; Reseed
              </button>

              <button
                type="button"
                disabled={busyKey === 'reseed'}
                onClick={() => void handleReseed(DEFAULT_TRAFFIC_MODEL_CONFIG.seed)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
              >
                Reset Default ({DEFAULT_TRAFFIC_MODEL_CONFIG.seed})
              </button>
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Change Congestion Map &amp; Alert Thresholds (SIMULATED)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Green below Green Max, Yellow from Green Max to Yellow Max, Red &amp; Alert above Yellow Max. Updates live across Traffic Map, Public Transport, and Self-Tests, and writes an <code className="font-mono">update_thresholds</code> audit log.
              </p>
            </div>

            <form onSubmit={(e) => void handleApplyThresholds(e)} className="flex flex-wrap items-end gap-4">
              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Yellow Start / Green Max (current: {thresholds.yellowMin.toFixed(2)})
                </span>
                <input
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="4.9"
                  value={yellowMinDraft}
                  onChange={(e) => setYellowMinDraft(e.target.value)}
                  className="w-36 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Red Alert Trigger (current: {thresholds.redMin.toFixed(2)})
                </span>
                <input
                  type="number"
                  step="0.05"
                  min="0.2"
                  max="5.0"
                  value={redMinDraft}
                  onChange={(e) => setRedMinDraft(e.target.value)}
                  className="w-40 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
              </label>

              <button
                type="submit"
                disabled={busyKey === 'thresholds'}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Apply Thresholds &amp; Log
              </button>

              <button
                type="button"
                disabled={busyKey === 'thresholds'}
                onClick={() => {
                  setYellowMinDraft(String(DEFAULT_CONGESTION_THRESHOLDS.yellowMin));
                  setRedMinDraft(String(DEFAULT_CONGESTION_THRESHOLDS.redMin));
                  void onAdminUpdateThresholds({ ...DEFAULT_CONGESTION_THRESHOLDS }).then(() =>
                    showSuccess('Restored default congestion thresholds (0.70 / 1.20) and logged to Audit Log.'),
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
              >
                Reset Default ({DEFAULT_CONGESTION_THRESHOLDS.yellowMin} / {DEFAULT_CONGESTION_THRESHOLDS.redMin})
              </button>
            </form>
          </section>
        </div>
      )}

      {/* TAB 4: IMMUTABLE ADMIN AUDIT LOG */}
      {subTab === 'audit' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Admin Audit Log (Append-Only in Firestore)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Firestore security rules prohibit updating or deleting any document in{' '}
              <code className="font-mono">/auditLogs</code>.
            </p>
          </div>

          {auditLogs.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No administrative actions have been recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-4 font-medium">Timestamp</th>
                    <th className="py-2 pr-4 font-medium">Admin</th>
                    <th className="py-2 pr-4 font-medium">Action</th>
                    <th className="py-2 pr-4 font-medium">Target User</th>
                    <th className="py-2 font-medium">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {auditLogs.map((log) => (
                    <tr key={log.id} className="align-top">
                      <td className="py-2.5 pr-4 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {formatMs(log.createdAtMs)}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                        {log.actorEmail}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] font-semibold text-blue-800 dark:text-blue-300">
                        {log.action}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                        {log.targetUserEmail || log.targetUserId}
                      </td>
                      <td className="py-2.5 text-slate-700 dark:text-slate-300">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 5: DEPLOYED FIRESTORE SECURITY RULES */}
      {subTab === 'rules' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Deployed Firestore Security Rules (<code className="font-mono">firestore.rules</code>)
              </h2>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Review and harden these rules before sharing broadly.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyRules()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              {copiedRules ? 'Copied' : 'Copy Rules'}
            </button>
          </div>
          <pre className="max-h-[520px] overflow-auto rounded-md border border-slate-200 dark:border-slate-800 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
            {firestoreRulesRaw}
          </pre>
        </section>
      )}
        </div>
      </div>
    </div>
  );
}
