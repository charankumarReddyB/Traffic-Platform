/**
 * Pure TypeScript RBAC types, role permission predicates, and defensive input
 * validators synchronized verbatim with firebase-blueprint.json and firestore.rules.
 *
 * IMPORTANT: UI predicates here are ONLY for presentation/navigation gating.
 * Authoritative access control is ALWAYS enforced server-side by Firestore Security Rules
 * against /users/{uid}.
 */

export type UserRole = 'user' | 'bus_operator' | 'ambulance' | 'admin';

export type AccountStatus = 'active' | 'suspended';

export type RequestableRole = 'bus_operator' | 'ambulance';

export type RoleRequestStatus = 'pending' | 'approved' | 'rejected';

export type AdminAuditAction =
  | 'approve_operator'
  | 'approve_ambulance'
  | 'reject_request'
  | 'update_role'
  | 'suspend_user'
  | 'reactivate_user'
  | 'assign_bus_routes'
  | 'create_account_record'
  | 'approve_transit_proposal'
  | 'reject_transit_proposal'
  | 'save_transit_route'
  | 'delete_transit_route'
  | 'save_scenario'
  | 'delete_scenario'
  | 'reseed_simulation'
  | 'update_thresholds';

export const USER_ROLES: readonly UserRole[] = ['user', 'bus_operator', 'ambulance', 'admin'];

export const VALID_APP_TABS = [
  'map',
  'prediction',
  'compare',
  'transit',
  'operator',
  'ambulance',
  'history',
  'scenarios',
  'evaluation',
  'verification',
  'reports',
  'demo',
  'limitations',
  'tests',
  'data-sources',
  'architecture',
  'account',
  'admin',
] as const;

export type AppTabId = (typeof VALID_APP_TABS)[number];

export const AMBULANCE_CODE_PATTERN = /^[A-Z0-9-]{3,24}$/;
export const DOC_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ROUTE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
export const MAX_ASSIGNED_BUS_ROUTES = 20;

export interface UserProfileRecord {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  status: AccountStatus;
  ambulanceCode: string;
  assignedBusRouteIds: string[];
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

export interface RoleRequestRecord {
  id: string;
  userId: string;
  userEmail: string;
  userDisplayName: string;
  requestedRole: RequestableRole;
  justification: string;
  status: RoleRequestStatus;
  reviewedByUid: string;
  reviewedByEmail: string;
  reviewNote: string;
  assignedAmbulanceCode: string;
  createdAtMs: number | null;
  updatedAtMs: number | null;
}

export interface AdminAuditLogRecord {
  id: string;
  actorUid: string;
  actorEmail: string;
  action: AdminAuditAction;
  targetUserId: string;
  targetUserEmail: string;
  summary: string;
  createdAtMs: number | null;
}

export interface RegistrationProfilePayload {
  uid: string;
  email: string;
  displayName: string;
  role: 'user';
  status: 'active';
  ambulanceCode: '';
  assignedBusRouteIds: [];
}

/**
 * Builds the initial Firestore /users/{uid} creation payload during self-registration.
 * Registration ALWAYS creates role: 'user' (general public) and status: 'active';
 * browser state can never elevate a newly registered account to admin or operator.
 */
export function buildRegistrationProfilePayload(
  uid: string,
  email: string,
  displayName: string,
): RegistrationProfilePayload {
  const cleanEmail = clampStringLength(email, 254);
  const fallbackName = cleanEmail.split('@')[0] || 'User';
  const cleanName = clampStringLength(displayName || fallbackName, 120) || 'User';
  return {
    uid: clampStringLength(uid, 128),
    email: cleanEmail,
    displayName: cleanName,
    role: 'user',
    status: 'active',
    ambulanceCode: '',
    assignedBusRouteIds: [],
  };
}

export function isActiveProfile(profile: UserProfileRecord | null): profile is UserProfileRecord {
  return profile !== null && profile.status === 'active';
}

export function isSuspendedProfile(profile: UserProfileRecord | null): boolean {
  return profile !== null && profile.status === 'suspended';
}

export function canLoginWithProfile(profile: UserProfileRecord | null): {
  allowed: boolean;
  reason?: string;
} {
  if (isSuspendedProfile(profile)) {
    return {
      allowed: false,
      reason: 'Login refused: this account has been suspended by an administrator.',
    };
  }
  return { allowed: true };
}

export function canAccessAdminPages(profile: UserProfileRecord | null): boolean {
  return isActiveProfile(profile) && profile.role === 'admin';
}

export function canAccessBusOperatorDashboard(profile: UserProfileRecord | null): boolean {
  return isActiveProfile(profile) && (profile.role === 'bus_operator' || profile.role === 'admin');
}

export function canAccessAmbulancePages(profile: UserProfileRecord | null): boolean {
  if (!isActiveProfile(profile)) {
    return false;
  }
  if (profile.role === 'admin') {
    return true;
  }
  return profile.role === 'ambulance' && isValidAmbulanceCodeFormat(profile.ambulanceCode);
}

/**
 * Creating/recording an ambulance trip is allowed ONLY for active ambulance operator
 * accounts with an admin-assigned ambulance code (also enforced in firestore.rules).
 */
export function canRecordAmbulanceTrip(profile: UserProfileRecord | null): boolean {
  return (
    isActiveProfile(profile) &&
    profile.role === 'ambulance' &&
    isValidAmbulanceCodeFormat(profile.ambulanceCode)
  );
}

export function canSubmitTransitProposals(profile: UserProfileRecord | null): boolean {
  return isActiveProfile(profile) && (profile.role === 'bus_operator' || profile.role === 'admin');
}

/**
 * Strict route-assignment check: active admins can submit for any valid route ID,
 * while active bus_operators may ONLY submit proposals for routes explicitly present
 * in their assignedBusRouteIds list (also enforced server-side in firestore.rules).
 */
export function canSubmitProposalForRoute(
  profile: UserProfileRecord | null,
  routeId: string,
): boolean {
  if (!isActiveProfile(profile) || !ROUTE_ID_PATTERN.test(routeId)) {
    return false;
  }
  if (profile.role === 'admin') {
    return true;
  }
  if (profile.role === 'bus_operator') {
    return profile.assignedBusRouteIds.includes(routeId);
  }
  return false;
}

export function canReviewTransitProposals(profile: UserProfileRecord | null): boolean {
  return isActiveProfile(profile) && profile.role === 'admin';
}

export function canApproveOrRejectTransitProposal(
  actor: UserProfileRecord | null,
  operatorUid: string,
): boolean {
  return canAccessAdminPages(actor) && actor!.uid !== operatorUid;
}

export function canManageOfficialTransitRoutes(profile: UserProfileRecord | null): boolean {
  return canAccessAdminPages(profile);
}

export function canManageSharedScenarios(profile: UserProfileRecord | null): boolean {
  return canAccessAdminPages(profile);
}

const TAB_SET = new Set<string>(VALID_APP_TABS);

const TAB_ALIASES: Record<string, AppTabId> = {
  'traffic-map': 'map',
  'route-compare': 'compare',
  'public-transport': 'transit',
  'bus-operator': 'operator',
  'bus-dashboard': 'operator',
  emergency: 'ambulance',
  'trip-history': 'history',
  'guided-demo': 'demo',
  'self-tests': 'tests',
  datasources: 'data-sources',
};

function normalizeAddressToken(raw: string): AppTabId | null {
  const cleaned = raw.trim().toLowerCase().replace(/^[/#]+|[/#]+$/g, '');
  if (!cleaned) return null;
  const firstSegment = cleaned.split('/')[0];
  if (TAB_SET.has(firstSegment)) {
    return firstSegment as AppTabId;
  }
  if (firstSegment in TAB_ALIASES) {
    return TAB_ALIASES[firstSegment];
  }
  return null;
}

/**
 * Parses URL pathname, hash (#/admin, #admin), or query string (?tab=admin) into a valid tab.
 * Prevents users from bypassing role access by typing protected paths or hashes directly.
 */
export function parseTabFromAddress(
  pathname: string,
  hash: string,
  search = '',
): AppTabId {
  const trimmedSearch = search.startsWith('?') ? search.slice(1) : search;
  if (trimmedSearch) {
    const params = new URLSearchParams(trimmedSearch);
    const qTab = params.get('tab');
    if (qTab) {
      const resolved = normalizeAddressToken(qTab);
      if (resolved) return resolved;
    }
  }
  const fromHash = normalizeAddressToken(hash);
  if (fromHash) return fromHash;

  const fromPath = normalizeAddressToken(pathname);
  if (fromPath) return fromPath;

  return 'map';
}

export function formatHashForTab(tab: AppTabId): string {
  return `#/${tab}`;
}

export function isRestrictedTab(tab: AppTabId): boolean {
  return tab === 'admin' || tab === 'ambulance' || tab === 'history' || tab === 'operator';
}

/**
 * Enforces role-based page access even when a user navigates directly by typing a URL.
 */
export function canAccessTab(
  tab: AppTabId,
  profile: UserProfileRecord | null,
): { allowed: boolean; reason?: string } {
  if (isSuspendedProfile(profile)) {
    if (isRestrictedTab(tab)) {
      return {
        allowed: false,
        reason: 'This account is suspended. Protected role pages cannot be opened.',
      };
    }
  }

  switch (tab) {
    case 'admin':
      return canAccessAdminPages(profile)
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              'Only active administrator accounts verified in Firestore (/users/{uid}) can open the Admin Governance Console.',
          };
    case 'ambulance':
    case 'history':
      return canAccessAmbulancePages(profile)
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              'Only active ambulance accounts with an assigned ambulance code (or active administrators for oversight) can open Emergency pages.',
          };
    case 'operator':
      return canAccessBusOperatorDashboard(profile)
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              'Only active admin-approved Bus Operator accounts (or administrators) can open the Bus Operator Schedule & Proposal Dashboard.',
          };
    default:
      return { allowed: true };
  }
}

export function normalizeAmbulanceCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidAmbulanceCodeFormat(code: string): boolean {
  return AMBULANCE_CODE_PATTERN.test(normalizeAmbulanceCode(code));
}

export function isValidFirestoreDocId(id: string): boolean {
  return DOC_ID_PATTERN.test(id);
}

export function isValidEmailFormat(email: string): boolean {
  const trimmed = email.trim();
  return trimmed.length >= 5 && trimmed.length <= 254 && EMAIL_PATTERN.test(trimmed);
}

export function isValidAssignedRouteIds(routes: readonly unknown[]): boolean {
  if (!Array.isArray(routes) || routes.length > MAX_ASSIGNED_BUS_ROUTES) {
    return false;
  }
  for (let i = 0; i < routes.length; i++) {
    const item = routes[i];
    if (typeof item !== 'string' || !ROUTE_ID_PATTERN.test(item)) {
      return false;
    }
  }
  return true;
}

export function canModifyAdminRoleOrStatus(
  actor: UserProfileRecord | null,
  target: UserProfileRecord,
  nextRole: UserRole,
  nextStatus: AccountStatus,
  activeAdminCount: number,
): { allowed: boolean; reason?: string } {
  if (!canAccessAdminPages(actor)) {
    return { allowed: false, reason: 'Only an active administrator can modify account roles or status.' };
  }
  const removesAdminPrivilege = nextRole !== 'admin' || nextStatus !== 'active';
  if (target.uid === actor!.uid && removesAdminPrivilege) {
    return {
      allowed: false,
      reason: 'Administrators cannot demote or suspend their own active account.',
    };
  }
  const targetIsActiveAdmin = target.role === 'admin' && target.status === 'active';
  if (targetIsActiveAdmin && removesAdminPrivilege && activeAdminCount <= 1) {
    return {
      allowed: false,
      reason: 'Cannot demote or suspend the last active administrator account.',
    };
  }
  return { allowed: true };
}

export function clampStringLength(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

export function roleDisplayLabel(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'bus_operator':
      return 'Bus Operator';
    case 'ambulance':
      return 'Ambulance Operator';
    case 'user':
      return 'General Public';
  }
}
