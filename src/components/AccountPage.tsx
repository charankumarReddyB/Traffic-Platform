import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  LogIn,
  LogOut,
  Send,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  roleDisplayLabel,
  type RequestableRole,
  type RoleRequestRecord,
  type UserProfileRecord,
} from '../engine';
import {
  signInWithGoogle,
  signOutCurrentUser,
  submitRoleRequest,
  subscribeToOwnRoleRequests,
} from '../firebase/client';

interface AccountPageProps {
  authReady: boolean;
  authUser: User | null;
  userProfile: UserProfileRecord | null;
  profileError: string | null;
}

function formatMs(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AccountPage({
  authReady,
  authUser,
  userProfile,
  profileError,
}: AccountPageProps) {
  const [signingIn, setSigningIn] = useState(false);
  const [authActionError, setAuthActionError] = useState<string | null>(null);

  // Role request form state
  const [requestedRole, setRequestedRole] = useState<RequestableRole>('bus_operator');
  const [justification, setJustification] = useState<string>('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [requestFeedback, setRequestFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [ownRequests, setOwnRequests] = useState<RoleRequestRecord[]>([]);

  useEffect(() => {
    if (!authReady || !authUser) {
      setOwnRequests([]);
      return;
    }
    const unsub = subscribeToOwnRoleRequests(
      authUser.uid,
      (list) => setOwnRequests(list),
      (err) => setAuthActionError(err.message),
    );
    return () => unsub();
  }, [authReady, authUser]);

  async function handleSignIn() {
    setAuthActionError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthActionError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    setAuthActionError(null);
    try {
      await signOutCurrentUser();
    } catch (err) {
      setAuthActionError(err instanceof Error ? err.message : 'Unable to sign out.');
    }
  }

  async function handleSubmitRoleRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!userProfile) return;
    setRequestFeedback(null);
    setSubmittingRequest(true);
    try {
      await submitRoleRequest(userProfile, requestedRole, justification);
      setJustification('');
      setRequestFeedback({
        ok: true,
        text: `Submitted ${roleDisplayLabel(requestedRole)} access request for admin review.`,
      });
    } catch (err) {
      setRequestFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to submit request.',
      });
    } finally {
      setSubmittingRequest(false);
    }
  }


  const hasPendingRequest = ownRequests.some((r) => r.status === 'pending');

  return (
    <div className="space-y-6">
      {/* Firebase RBAC Security Notice */}
      <div
        role="status"
        className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 text-xs text-slate-700 dark:text-slate-300"
      >
        <Shield className="mt-0.5 h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" aria-hidden="true" />
        <div>
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            Firebase Authentication &amp; Firestore Server-Enforced RBAC:
          </span>{' '}
          Registration always creates role <code className="font-mono text-slate-900 dark:text-slate-100">user</code> (General Public).
          Roles are never trusted from the browser—they are stored in{' '}
          <code className="font-mono text-slate-900 dark:text-slate-100">/users/{'{uid}'}</code>, writable only by an
          active admin, and enforced server-side by deployed Firestore Security Rules.
        </div>
      </div>

      {(profileError || authActionError) && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-xs text-red-800 dark:text-red-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <div className="break-words">{profileError || authActionError}</div>
        </div>
      )}

      {/* Auth / Profile Card */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Account &amp; Role Access
            </h1>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Sign in with Google via Firebase Authentication. General Public users cannot open Admin, Bus Operator, or
              Ambulance pages—even by typing the URL. Suspended accounts cannot log in.
            </p>
          </div>

          {!authReady ? (
            <span className="text-xs text-slate-500 dark:text-slate-400">Checking authentication...</span>
          ) : authUser ? (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign Out
            </button>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void handleSignIn()}
              className="inline-flex items-center gap-2 rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              {signingIn ? 'Signing in...' : 'Sign In / Register with Google'}
            </button>
          )}
        </div>

        {!authUser ? (
          <div className="py-4 text-sm text-slate-600 dark:text-slate-400 space-y-2">
            <p>
              You are currently signed out. Sign in with Google to create or load your Firestore
              account profile.
            </p>
            <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-400 space-y-1">
              <li>First-time sign-in always creates a General Public profile with role <strong>user</strong>.</li>
              <li>
                <strong>bus_operator</strong> and <strong>ambulance</strong> accounts are approved
                or provisioned solely by an admin (ambulance accounts receive an ambulance code).
              </li>
              <li>
                The first <strong>admin</strong> is created manually in the Firebase Console, never
                by sign-up.
              </li>
              <li>
                Suspended accounts are blocked from logging in and immediately lose access.
              </li>
            </ul>
          </div>
        ) : !userProfile ? (
          <div className="py-4 text-xs text-slate-600 dark:text-slate-400">
            Loading your verified account profile...
          </div>
        ) : (
          <div className="space-y-4">
            {userProfile.status === 'suspended' && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-md border border-red-300 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 p-3.5 text-xs text-red-900 dark:text-red-200"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
                <div>
                  <span className="font-semibold">Account Suspended:</span> An administrator has
                  suspended this account. All elevated operational permissions have been revoked in
                  Firestore Security Rules.
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Signed-in Identity</div>
                <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {userProfile.displayName}
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-600 dark:text-slate-400 break-all">
                  {userProfile.email}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Firestore Role (Server-Verified)</div>
                <div className="mt-1 text-sm font-semibold text-blue-800 dark:text-blue-300">
                  {roleDisplayLabel(userProfile.role)}{' '}
                  <span className="font-mono text-xs font-normal text-slate-500 dark:text-slate-400">
                    ({userProfile.role})
                  </span>
                </div>
                <div
                  className={`mt-0.5 text-xs font-semibold ${
                    userProfile.status === 'active' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  Status: {userProfile.status}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Ambulance Code / Assigned Routes</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {userProfile.ambulanceCode || 'None'}
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-600 dark:text-slate-400">
                  Bus routes:{' '}
                  {userProfile.assignedBusRouteIds.length > 0
                    ? userProfile.assignedBusRouteIds.join(', ')
                    : 'None'}
                </div>
              </div>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-3">
                <div className="text-xs text-slate-500 dark:text-slate-400">Account UID</div>
                <div className="mt-1 font-mono text-xs text-slate-800 dark:text-slate-200 break-all">
                  {userProfile.uid}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Share only with an administrator if requesting manual provisioning
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Role Upgrade Request Form (for active standard users) */}
      {userProfile && userProfile.status === 'active' && userProfile.role === 'user' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800/80 pb-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Request Bus Operator or Ambulance Role
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
              Requests are written to Firestore (<code className="font-mono">/roleRequests</code>)
              with status <code className="font-mono">pending</code> and can only be approved or
              rejected by an active admin.
            </p>
          </div>

          <form onSubmit={(e) => void handleSubmitRoleRequest(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="space-y-1 text-xs">
                <span className="block font-medium text-slate-700 dark:text-slate-300">Requested Role</span>
                <select
                  value={requestedRole}
                  onChange={(e) => setRequestedRole(e.target.value as RequestableRole)}
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                >
                  <option value="bus_operator">Bus Operator (bus_operator)</option>
                  <option value="ambulance">Ambulance Unit (ambulance)</option>
                </select>
              </label>

              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="block font-medium text-slate-700 dark:text-slate-300">
                  Justification (5–400 characters)
                </span>
                <input
                  type="text"
                  required
                  minLength={5}
                  maxLength={400}
                  value={justification}
                  onChange={(e) => setJustification(e.target.value)}
                  placeholder="e.g., Transit route planner for Corridor B1 or Emergency Medical Unit operator"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-700 dark:focus:border-blue-500 focus:outline-none"
                />
              </label>
            </div>

            {requestFeedback && (
              <div
                className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                  requestFeedback.ok
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                    : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300'
                }`}
              >
                {requestFeedback.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                )}
                <span>{requestFeedback.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submittingRequest || hasPendingRequest}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 dark:disabled:bg-slate-700 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {hasPendingRequest
                ? 'Pending Request Awaiting Admin Review'
                : submittingRequest
                  ? 'Submitting...'
                  : 'Submit Role Request'}
            </button>
          </form>
        </section>
      )}

      {/* User's Own Submitted Requests */}
      {authUser && ownRequests.length > 0 && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Your Role Requests</h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-4 font-medium">Requested Role</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 font-medium">Justification</th>
                  <th className="py-2 pr-4 font-medium">Admin Note / Code</th>
                  <th className="py-2 font-medium">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {ownRequests.map((req) => (
                  <tr key={req.id}>
                    <td className="py-2.5 pr-4 font-semibold text-slate-900 dark:text-slate-100">
                      {roleDisplayLabel(req.requestedRole)}
                    </td>
                    <td
                      className={`py-2.5 pr-4 font-semibold ${
                        req.status === 'approved'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : req.status === 'rejected'
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {req.status}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-700 dark:text-slate-300">{req.justification}</td>
                    <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-400">
                      {req.assignedAmbulanceCode ? (
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          Code: {req.assignedAmbulanceCode} ·{' '}
                        </span>
                      ) : null}
                      {req.reviewNote || 'Awaiting admin review'}
                    </td>
                    <td className="py-2.5 font-mono text-slate-500 dark:text-slate-400">{formatMs(req.createdAtMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* First Admin Manual Setup Guide (shown only to signed-in non-admin users, without exposing internal project/database IDs) */}
      {authUser && userProfile && userProfile.role !== 'admin' && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-slate-700 dark:text-slate-300" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              First Admin Setup (Manual in Firebase Console — Never via Sign-Up)
            </h2>
          </div>
          <ol className="list-decimal pl-5 space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
            <li>
              Sign in with Google so your initial{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">role: &quot;user&quot;</code>{' '}
              profile is created automatically.
            </li>
            <li>
              If you are the project owner setting up the very first administrator, open Cloud
              Firestore in your Firebase Console and locate your user record in the{' '}
              <code className="font-mono text-slate-800 dark:text-slate-200">users</code> collection
              using your Account UID shown above.
            </li>
            <li>
              Change <code className="font-mono text-slate-900 dark:text-slate-100">role</code> from{' '}
              <code className="font-mono">&quot;user&quot;</code> to{' '}
              <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">&quot;admin&quot;</code>{' '}
              (keep <code className="font-mono">status: &quot;active&quot;</code>).
            </li>
            <li>
              The app automatically syncs with your verified profile and unlocks the Admin Console
              (including administrator-only security rule inspection).
            </li>
          </ol>
        </section>
      )}
    </div>
  );
}
