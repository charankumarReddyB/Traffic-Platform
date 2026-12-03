/**
 * Firebase SDK initialization, startup connection validation, structured Firestore
 * error handling, and server-enforced RBAC Firestore operations.
 */

import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  buildRegistrationProfilePayload,
  buildStableRoadOverrides,
  canAccessAdminPages,
  canAccessAmbulancePages,
  canApproveOrRejectTransitProposal,
  canLoginWithProfile,
  canManageOfficialTransitRoutes,
  canManageSharedScenarios,
  canModifyAdminRoleOrStatus,
  canRecordAmbulanceTrip,
  canSubmitProposalForRoute,
  clampStringLength,
  computeNetworkIdentifier,
  isValidAmbulanceCodeFormat,
  isValidEmailFormat,
  isValidFirestoreDocId,
  makeStableRoadKey,
  MAX_ASSIGNED_BUS_ROUTES,
  normalizeAmbulanceCode,
  ROUTE_ID_PATTERN,
  toCanonicalRouteSnapshot,
  type AdminAuditAction,
  type AdminAuditLogRecord,
  type AmbulanceTripRecord,
  type BusRouteDefinition,
  type BusStop,
  type RequestableRole,
  type RoadNetwork,
  type RoleRequestRecord,
  type ScenarioDefinition,
  type StableRoadOverride,
  type TransitProposalRecord,
  type UserProfileRecord,
  type UserRole,
} from '../engine';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Note: Startup connectivity probes against default-deny paths were removed to avoid
// unnecessary permission-denied errors; real Firestore errors are handled per authenticated operation.

function timestampToMs(val: unknown): number | null {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  return null;
}

function generateSafeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}_${Date.now().toString(36).toUpperCase()}_${rand}`;
}

function mapUserProfile(uid: string, raw: Record<string, unknown>): UserProfileRecord {
  const roleRaw = raw.role;
  const role: UserRole =
    roleRaw === 'admin' ||
    roleRaw === 'bus_operator' ||
    roleRaw === 'ambulance' ||
    roleRaw === 'user'
      ? roleRaw
      : 'user';

  const status = raw.status === 'suspended' ? 'suspended' : 'active';
  const assignedBusRouteIds = Array.isArray(raw.assignedBusRouteIds)
    ? raw.assignedBusRouteIds.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    uid: typeof raw.uid === 'string' ? raw.uid : uid,
    email: typeof raw.email === 'string' ? raw.email : '',
    displayName: typeof raw.displayName === 'string' ? raw.displayName : 'User',
    role,
    status,
    ambulanceCode: typeof raw.ambulanceCode === 'string' ? raw.ambulanceCode : '',
    assignedBusRouteIds,
    createdAtMs: timestampToMs(raw.createdAt),
    updatedAtMs: timestampToMs(raw.updatedAt),
  };
}

function mapRoleRequest(id: string, raw: Record<string, unknown>): RoleRequestRecord {
  return {
    id: typeof raw.id === 'string' ? raw.id : id,
    userId: typeof raw.userId === 'string' ? raw.userId : '',
    userEmail: typeof raw.userEmail === 'string' ? raw.userEmail : '',
    userDisplayName: typeof raw.userDisplayName === 'string' ? raw.userDisplayName : '',
    requestedRole: raw.requestedRole === 'ambulance' ? 'ambulance' : 'bus_operator',
    justification: typeof raw.justification === 'string' ? raw.justification : '',
    status:
      raw.status === 'approved' || raw.status === 'rejected' ? raw.status : 'pending',
    reviewedByUid: typeof raw.reviewedByUid === 'string' ? raw.reviewedByUid : '',
    reviewedByEmail: typeof raw.reviewedByEmail === 'string' ? raw.reviewedByEmail : '',
    reviewNote: typeof raw.reviewNote === 'string' ? raw.reviewNote : '',
    assignedAmbulanceCode:
      typeof raw.assignedAmbulanceCode === 'string' ? raw.assignedAmbulanceCode : '',
    createdAtMs: timestampToMs(raw.createdAt),
    updatedAtMs: timestampToMs(raw.updatedAt),
  };
}

function mapAuditLog(id: string, raw: Record<string, unknown>): AdminAuditLogRecord {
  return {
    id: typeof raw.id === 'string' ? raw.id : id,
    actorUid: typeof raw.actorUid === 'string' ? raw.actorUid : '',
    actorEmail: typeof raw.actorEmail === 'string' ? raw.actorEmail : '',
    action: (typeof raw.action === 'string' ? raw.action : 'update_role') as AdminAuditAction,
    targetUserId: typeof raw.targetUserId === 'string' ? raw.targetUserId : '',
    targetUserEmail: typeof raw.targetUserEmail === 'string' ? raw.targetUserEmail : '',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    createdAtMs: timestampToMs(raw.createdAt),
  };
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserProfileOnSignIn(result.user);
  return result.user;
}

export async function signOutCurrentUser(): Promise<void> {
  try {
    window.localStorage.removeItem('urban_route_platform_ambulance_trips_v1');
  } catch {
    // Ignore storage access errors
  }
  await signOut(auth);
}

/**
 * Ensures a Firestore /users/{uid} document exists on sign-in.
 * Registration ALWAYS creates role: "user", status: "active", ambulanceCode: "", assignedBusRouteIds: [].
 * The first admin is NEVER created by sign-up — it must be promoted manually in Firebase Console.
 * Suspended accounts are signed out immediately and refused login.
 */
export async function ensureUserProfileOnSignIn(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existing = mapUserProfile(snap.id, snap.data());
      const loginCheck = canLoginWithProfile(existing);
      if (!loginCheck.allowed) {
        await signOutCurrentUser();
        throw new Error(
          loginCheck.reason ?? 'Login refused: this account has been suspended by an administrator.',
        );
      }
      return;
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('suspended')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, path);
  }

  const email = clampStringLength(user.email ?? '', 254);
  if (!isValidEmailFormat(email)) {
    throw new Error('Verified email address is required to create a user profile.');
  }
  const payload = buildRegistrationProfilePayload(
    user.uid,
    email,
    user.displayName || email.split('@')[0] || 'User',
  );

  try {
    await setDoc(ref, {
      ...payload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToOwnUserProfile(
  uid: string,
  onData: (profile: UserProfileRecord | null) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(mapUserProfile(snap.id, snap.data()));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeToAllUsers(
  onData: (users: UserProfileRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'users';
  return onSnapshot(
    query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200)),
    (snap) => {
      const list = snap.docs.map((d) => mapUserProfile(d.id, d.data()));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function submitRoleRequest(
  profile: UserProfileRecord,
  requestedRole: RequestableRole,
  rawJustification: string,
): Promise<void> {
  if (profile.status !== 'active') {
    throw new Error('Suspended accounts cannot submit role access requests.');
  }
  if (profile.role === 'admin') {
    throw new Error('Administrator accounts do not need to submit role access requests.');
  }
  if (profile.role === requestedRole) {
    throw new Error(`Your account already holds the ${requestedRole} role.`);
  }

  const justification = clampStringLength(rawJustification, 400);
  if (justification.length < 5) {
    throw new Error('Please provide a brief justification (at least 5 characters).');
  }

  const lockRef = doc(db, 'roleRequestLocks', profile.uid);
  try {
    const [lockSnap, pendingSnap] = await Promise.all([
      getDoc(lockRef),
      getDocs(
        query(
          collection(db, 'roleRequests'),
          where('userId', '==', profile.uid),
          where('status', '==', 'pending'),
          limit(1),
        ),
      ),
    ]);
    if (lockSnap.exists() || !pendingSnap.empty) {
      throw new Error(
        'You already have a pending role request awaiting administrator review.',
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('already have a pending role request')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `roleRequestLocks/${profile.uid}`);
  }

  const requestId = generateSafeDocId('REQ');
  const path = `roleRequests/${requestId}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'roleRequests', requestId), {
    id: requestId,
    userId: profile.uid,
    userEmail: clampStringLength(profile.email, 254),
    userDisplayName: clampStringLength(profile.displayName, 120),
    requestedRole,
    justification,
    status: 'pending',
    reviewedByUid: '',
    reviewedByEmail: '',
    reviewNote: '',
    assignedAmbulanceCode: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(lockRef, {
    userId: profile.uid,
    requestId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToOwnRoleRequests(
  uid: string,
  onData: (requests: RoleRequestRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'roleRequests';
  const q = query(collection(db, 'roleRequests'), where('userId', '==', uid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapRoleRequest(d.id, d.data()))
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeToAllRoleRequests(
  onData: (requests: RoleRequestRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'roleRequests';
  const q = query(collection(db, 'roleRequests'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => mapRoleRequest(d.id, d.data())));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeToAuditLogs(
  onData: (logs: AdminAuditLogRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'auditLogs';
  const q = query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => mapAuditLog(d.id, d.data())));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

async function countActiveAdminsForGuard(): Promise<number> {
  const snap = await getDocs(
    query(
      collection(db, 'users'),
      where('role', '==', 'admin'),
      where('status', '==', 'active'),
      limit(2),
    ),
  );
  return snap.size;
}

/**
 * Admin-only atomic batch: approves a pending role request, updates /users/{uid} role
 * (and ambulanceCode when approving ambulance), releases any pending lock, and appends an immutable /auditLogs entry.
 */
export async function adminApproveRoleRequest(
  adminProfile: UserProfileRecord,
  request: RoleRequestRecord,
  rawAmbulanceCode: string,
  rawReviewNote: string,
): Promise<void> {
  if (request.userId === adminProfile.uid) {
    throw new Error('Administrators cannot approve their own role requests.');
  }

  const code =
    request.requestedRole === 'ambulance' ? normalizeAmbulanceCode(rawAmbulanceCode) : '';
  if (request.requestedRole === 'ambulance' && !isValidAmbulanceCodeFormat(code)) {
    throw new Error(
      'An ambulance code (3–24 uppercase letters, numbers, or hyphens, e.g. AMB-101) is required.',
    );
  }

  const lockRef = doc(db, 'roleRequestLocks', request.userId);
  let shouldDeleteLock = false;
  try {
    const lockSnap = await getDoc(lockRef);
    shouldDeleteLock = lockSnap.exists() && lockSnap.data()?.requestId === request.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `roleRequestLocks/${request.userId}`);
  }

  const reviewNote = clampStringLength(rawReviewNote || 'Approved by admin.', 300);
  const logId = generateSafeDocId('AUD');
  const action: AdminAuditAction =
    request.requestedRole === 'ambulance' ? 'approve_ambulance' : 'approve_operator';
  const summary = clampStringLength(
    request.requestedRole === 'ambulance'
      ? `Approved ambulance role (${code}) for ${request.userEmail}. Note: ${reviewNote}`
      : `Approved bus_operator role for ${request.userEmail}. Note: ${reviewNote}`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'roleRequests', request.id), {
    status: 'approved',
    reviewedByUid: adminProfile.uid,
    reviewedByEmail: clampStringLength(adminProfile.email, 254),
    reviewNote,
    assignedAmbulanceCode: code,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'users', request.userId), {
    role: request.requestedRole,
    ambulanceCode: code,
    updatedAt: serverTimestamp(),
  });
  if (shouldDeleteLock) {
    batch.delete(lockRef);
  }
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action,
    targetUserId: request.userId,
    targetUserEmail: clampStringLength(request.userEmail, 254),
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `roleRequests/${request.id}`);
  }
}

export async function adminRejectRoleRequest(
  adminProfile: UserProfileRecord,
  request: RoleRequestRecord,
  rawReviewNote: string,
): Promise<void> {
  if (request.userId === adminProfile.uid) {
    throw new Error('Administrators cannot review their own role requests.');
  }

  const lockRef = doc(db, 'roleRequestLocks', request.userId);
  let shouldDeleteLock = false;
  try {
    const lockSnap = await getDoc(lockRef);
    shouldDeleteLock = lockSnap.exists() && lockSnap.data()?.requestId === request.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `roleRequestLocks/${request.userId}`);
  }

  const reviewNote = clampStringLength(rawReviewNote || 'Rejected by admin.', 300);
  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `Rejected ${request.requestedRole} request from ${request.userEmail}. Note: ${reviewNote}`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'roleRequests', request.id), {
    status: 'rejected',
    reviewedByUid: adminProfile.uid,
    reviewedByEmail: clampStringLength(adminProfile.email, 254),
    reviewNote,
    assignedAmbulanceCode: '',
    updatedAt: serverTimestamp(),
  });
  if (shouldDeleteLock) {
    batch.delete(lockRef);
  }
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action: 'reject_request',
    targetUserId: request.userId,
    targetUserEmail: clampStringLength(request.userEmail, 254),
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `roleRequests/${request.id}`);
  }
}

export async function adminUpdateUserRoleAndCode(
  adminProfile: UserProfileRecord,
  targetUser: UserProfileRecord,
  nextRole: UserRole,
  rawAmbulanceCode: string,
  rawReason: string,
): Promise<void> {
  let activeAdminCount = 2;
  if (targetUser.role === 'admin' && targetUser.status === 'active' && nextRole !== 'admin') {
    try {
      activeAdminCount = await countActiveAdminsForGuard();
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'users');
    }
  }

  const guard = canModifyAdminRoleOrStatus(
    adminProfile,
    targetUser,
    nextRole,
    targetUser.status,
    activeAdminCount,
  );
  if (!guard.allowed) {
    throw new Error(guard.reason ?? 'This role modification is not permitted.');
  }

  const code = nextRole === 'ambulance' ? normalizeAmbulanceCode(rawAmbulanceCode) : '';
  if (nextRole === 'ambulance' && !isValidAmbulanceCodeFormat(code)) {
    throw new Error(
      'Ambulance accounts require a valid ambulance code (3–24 uppercase letters/digits/hyphens, e.g. AMB-101).',
    );
  }

  const logId = generateSafeDocId('AUD');
  const reason = clampStringLength(rawReason || 'Updated via Admin Console.', 200);
  const summary = clampStringLength(
    `Changed role for ${targetUser.email} from ${targetUser.role} to ${nextRole}${code ? ` (code ${code})` : ''}. ${reason}`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'users', targetUser.uid), {
    role: nextRole,
    ambulanceCode: code,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action: 'update_role',
    targetUserId: targetUser.uid,
    targetUserEmail: clampStringLength(targetUser.email, 254),
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function adminSetUserSuspended(
  adminProfile: UserProfileRecord,
  targetUser: UserProfileRecord,
  suspend: boolean,
  rawReason: string,
): Promise<void> {
  const nextStatus = suspend ? 'suspended' : 'active';
  let activeAdminCount = 2;
  if (suspend && targetUser.role === 'admin' && targetUser.status === 'active') {
    try {
      activeAdminCount = await countActiveAdminsForGuard();
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'users');
    }
  }

  const guard = canModifyAdminRoleOrStatus(
    adminProfile,
    targetUser,
    targetUser.role,
    nextStatus,
    activeAdminCount,
  );
  if (!guard.allowed) {
    throw new Error(guard.reason ?? 'This account status change is not permitted.');
  }

  const action: AdminAuditAction = suspend ? 'suspend_user' : 'reactivate_user';
  const reason = clampStringLength(rawReason || (suspend ? 'Suspended by admin.' : 'Reactivated by admin.'), 220);
  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `${suspend ? 'Suspended' : 'Reactivated'} account ${targetUser.email} (${targetUser.role}). ${reason}`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'users', targetUser.uid), {
    status: nextStatus,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action,
    targetUserId: targetUser.uid,
    targetUserEmail: clampStringLength(targetUser.email, 254),
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function adminAssignBusRoutes(
  adminProfile: UserProfileRecord,
  targetUser: UserProfileRecord,
  routeIds: readonly string[],
): Promise<void> {
  const sanitized = Array.from(
    new Set(
      routeIds
        .map((id) => clampStringLength(id, 64))
        .filter((id) => ROUTE_ID_PATTERN.test(id)),
    ),
  ).slice(0, MAX_ASSIGNED_BUS_ROUTES);

  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `Assigned bus routes [${sanitized.join(', ') || 'none'}] to ${targetUser.email}.`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'users', targetUser.uid), {
    assignedBusRouteIds: sanitized,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action: 'assign_bus_routes',
    targetUserId: targetUser.uid,
    targetUserEmail: clampStringLength(targetUser.email, 254),
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

/**
 * Admin-only pre-provisioning of a /users/{uid} record for a bus_operator or ambulance account.
 * Verifies the UID format and checks that no profile document already exists before writing.
 */
export async function adminCreateAccountRecord(
  adminProfile: UserProfileRecord,
  rawUid: string,
  rawEmail: string,
  rawDisplayName: string,
  role: RequestableRole,
  rawAmbulanceCode: string,
  routeIds: readonly string[],
): Promise<void> {
  const uid = rawUid.trim();
  if (!isValidFirestoreDocId(uid)) {
    throw new Error(
      'Invalid Firebase Auth UID. Use 1–128 alphanumeric, hyphen, or underscore characters only (no spaces or slashes).',
    );
  }
  if (uid === adminProfile.uid) {
    throw new Error('Cannot pre-provision a record using your own active administrator UID.');
  }

  const email = clampStringLength(rawEmail, 254);
  if (!isValidEmailFormat(email)) {
    throw new Error('Please enter a valid account email address (e.g. operator@domain.org).');
  }

  const displayName = clampStringLength(rawDisplayName || email.split('@')[0], 120);
  if (displayName.length < 1) {
    throw new Error('Display name is required.');
  }

  const code = role === 'ambulance' ? normalizeAmbulanceCode(rawAmbulanceCode) : '';
  if (role === 'ambulance' && !isValidAmbulanceCodeFormat(code)) {
    throw new Error('Ambulance account requires a code like AMB-101 (3–24 uppercase letters/digits/hyphens).');
  }

  const assignedRoutes =
    role === 'bus_operator'
      ? Array.from(
          new Set(
            routeIds
              .map((r) => clampStringLength(r, 64))
              .filter((r) => ROUTE_ID_PATTERN.test(r)),
          ),
        ).slice(0, MAX_ASSIGNED_BUS_ROUTES)
      : [];

  // Check whether a user document already exists for this UID to prevent duplicate overwrite errors
  const targetRef = doc(db, 'users', uid);
  try {
    const existingSnap = await getDoc(targetRef);
    if (existingSnap.exists()) {
      const existingData = existingSnap.data();
      const existingEmail =
        typeof existingData.email === 'string' && existingData.email
          ? ` (${existingData.email})`
          : '';
      throw new Error(
        `A user profile already exists for UID "${uid}"${existingEmail}. Update the account in the Users tab instead of creating a duplicate record.`,
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('already exists for UID')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  }

  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `Created ${role} profile record for ${email} (UID ${uid})${code ? ` with ambulance code ${code}` : ''}.`,
    400,
  );

  const batch = writeBatch(db);
  batch.set(targetRef, {
    uid,
    email,
    displayName,
    role,
    status: 'active',
    ambulanceCode: code,
    assignedBusRouteIds: assignedRoutes,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(adminProfile.email, 254),
    action: 'create_account_record',
    targetUserId: uid,
    targetUserEmail: email,
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `users/${uid}`);
  }
}

export async function saveAmbulanceTripToFirestore(
  profile: UserProfileRecord,
  record: AmbulanceTripRecord,
): Promise<void> {
  if (!canRecordAmbulanceTrip(profile)) {
    throw new Error(
      'Only active ambulance operator accounts with a valid ambulance code can save ambulance trip records.',
    );
  }

  const tripId = isValidFirestoreDocId(record.id) ? record.id : generateSafeDocId('AMB');
  const path = `ambulanceTrips/${tripId}`;
  const code = normalizeAmbulanceCode(profile.ambulanceCode || '');
  const operatorName = clampStringLength(
    profile.displayName || profile.email || 'Ambulance Operator',
    120,
  );

  try {
    await setDoc(doc(db, 'ambulanceTrips', tripId), {
      id: tripId,
      operatorUid: profile.uid,
      operatorName,
      ambulanceCode: isValidAmbulanceCodeFormat(code) ? code : '',
      severity: record.severity,
      bypassShareUsed: Math.max(0, Math.min(1, record.bypassShareUsed)),
      status: record.status,
      originNodeId: clampStringLength(record.originNodeId, 64),
      originSource: record.originSource,
      hospitalName: clampStringLength(record.hospitalName, 160),
      destinationNodeId: clampStringLength(record.destinationNodeId, 64),
      distanceKm: Math.max(0, record.distanceKm),
      plannedEtaMinutes: Math.max(0, record.plannedEtaMinutes),
      simulatedElapsedMinutes: Math.max(0, record.simulatedElapsedMinutes),
      departureClockMinutes: Math.max(0, Math.min(1440, record.departureClockMinutes)),
      dayOfWeek: Math.max(0, Math.min(6, Math.round(record.dayOfWeek))),
      routeNodeCount: Math.max(1, Math.round(record.routeNodeCount)),
      createdAtIso: clampStringLength(record.createdAtIso, 64),
      startedAtIso: clampStringLength(record.startedAtIso, 64),
      endedAtIso: clampStringLength(record.endedAtIso, 64),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeToAmbulanceTrips(
  profile: UserProfileRecord,
  onData: (trips: AmbulanceTripRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  if (!canAccessAmbulancePages(profile)) {
    onData([]);
    return () => {};
  }

  const path = 'ambulanceTrips';
  const q =
    profile.role === 'admin'
      ? query(collection(db, 'ambulanceTrips'), orderBy('createdAt', 'desc'), limit(200))
      : query(
          collection(db, 'ambulanceTrips'),
          where('operatorUid', '==', profile.uid),
          limit(200),
        );

  return onSnapshot(
    q,
    (snap) => {
      const trips: AmbulanceTripRecord[] = snap.docs
        .map((d): AmbulanceTripRecord => {
          const data = d.data();
          const severity: AmbulanceTripRecord['severity'] =
            data.severity === 'critical' ||
            data.severity === 'urgent' ||
            data.severity === 'routine'
              ? data.severity
              : 'routine';
          const status: AmbulanceTripRecord['status'] =
            data.status === 'Cancelled' ? 'Cancelled' : 'Completed';
          const originSource: AmbulanceTripRecord['originSource'] =
            data.originSource === 'gps' ? 'gps' : 'manual';
          return {
            id: typeof data.id === 'string' ? data.id : d.id,
            ambulanceCode: typeof data.ambulanceCode === 'string' ? data.ambulanceCode : '',
            operatorUid: typeof data.operatorUid === 'string' ? data.operatorUid : '',
            operatorName: typeof data.operatorName === 'string' ? data.operatorName : '',
            severity,
            bypassShareUsed: typeof data.bypassShareUsed === 'number' ? data.bypassShareUsed : 0,
            status,
            originNodeId: typeof data.originNodeId === 'string' ? data.originNodeId : '',
            originSource,
            hospitalName: typeof data.hospitalName === 'string' ? data.hospitalName : '',
            destinationNodeId:
              typeof data.destinationNodeId === 'string' ? data.destinationNodeId : '',
            distanceKm: typeof data.distanceKm === 'number' ? data.distanceKm : 0,
            plannedEtaMinutes:
              typeof data.plannedEtaMinutes === 'number' ? data.plannedEtaMinutes : 0,
            simulatedElapsedMinutes:
              typeof data.simulatedElapsedMinutes === 'number'
                ? data.simulatedElapsedMinutes
                : 0,
            departureClockMinutes:
              typeof data.departureClockMinutes === 'number' ? data.departureClockMinutes : 510,
            dayOfWeek:
              typeof data.dayOfWeek === 'number' && data.dayOfWeek >= 0 && data.dayOfWeek <= 6
                ? (data.dayOfWeek as AmbulanceTripRecord['dayOfWeek'])
                : 0,
            createdAtIso: typeof data.createdAtIso === 'string' ? data.createdAtIso : '',
            startedAtIso: typeof data.startedAtIso === 'string' ? data.startedAtIso : '',
            endedAtIso: typeof data.endedAtIso === 'string' ? data.endedAtIso : '',
            routeNodeCount: typeof data.routeNodeCount === 'number' ? data.routeNodeCount : 1,
          };
        })
        .sort((a, b) => b.endedAtIso.localeCompare(a.endedAtIso));
      onData(trips);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Phase 2: Official Bus Routes (/transitRoutes), Operator Proposals (/transitProposals),
// and Shared What-If Scenarios (/scenarios)
// ---------------------------------------------------------------------------

function mapBusStops(raw: unknown): BusStop[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
    .map((item, idx) => ({
      junctionIndex: typeof item.junctionIndex === 'number' ? item.junctionIndex : idx,
      nodeId: typeof item.nodeId === 'string' ? item.nodeId : '',
      name: typeof item.name === 'string' ? item.name : `Stop ${idx + 1}`,
    }));
}

function mapRouteSnapshot(raw: unknown, fallbackId = 'route'): BusRouteDefinition {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const junctionIds = Array.isArray(data.junctionIds)
    ? data.junctionIds.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    id: typeof data.id === 'string' ? data.id : fallbackId,
    code: typeof data.code === 'string' ? data.code : 'R',
    name: typeof data.name === 'string' ? data.name : fallbackId,
    junctionIds,
    stops: mapBusStops(data.stops),
    firstDepartureMin: typeof data.firstDepartureMin === 'number' ? data.firstDepartureMin : 360,
    lastDepartureMin: typeof data.lastDepartureMin === 'number' ? data.lastDepartureMin : 1320,
    headwayMin: typeof data.headwayMin === 'number' ? data.headwayMin : 15,
    assignedFleetBuses:
      typeof data.assignedFleetBuses === 'number' ? data.assignedFleetBuses : 2,
    isSample: Boolean(data.isSample),
  };
}

function mapTransitRouteDoc(docId: string, raw: Record<string, unknown>): BusRouteDefinition {
  const base = mapRouteSnapshot(raw, docId);
  return {
    ...base,
    id: typeof raw.routeKey === 'string' ? raw.routeKey : base.id,
    networkId: typeof raw.networkId === 'string' ? raw.networkId : '',
    published: raw.published !== false,
    isOfficial: true,
    updatedByUid: typeof raw.updatedByUid === 'string' ? raw.updatedByUid : '',
    updatedByName: typeof raw.updatedByName === 'string' ? raw.updatedByName : '',
    updatedAtMs: timestampToMs(raw.updatedAt),
  };
}

function formatCreatedAtLabel(ms: number | null): string {
  if (!ms) return 'Just now';
  return new Date(ms).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function mapTransitProposalDoc(docId: string, raw: Record<string, unknown>): TransitProposalRecord {
  const proposalId = typeof raw.proposalId === 'string' ? raw.proposalId : docId;
  const routeId = typeof raw.routeId === 'string' ? raw.routeId : '';
  const originalRoute = mapRouteSnapshot(raw.originalRoute, routeId || 'route');
  const proposedRoute = mapRouteSnapshot(raw.proposedRoute, routeId || 'route');
  const justification = typeof raw.justification === 'string' ? raw.justification : '';
  const createdAtMs = timestampToMs(raw.createdAt);
  const reviewedAtMs = timestampToMs(raw.reviewedAt);
  const status: TransitProposalRecord['status'] =
    raw.status === 'approved' || raw.status === 'rejected' ? raw.status : 'pending';

  return {
    id: proposalId,
    proposalId,
    routeId,
    networkId: typeof raw.networkId === 'string' ? raw.networkId : '',
    operatorUid: typeof raw.operatorUid === 'string' ? raw.operatorUid : '',
    operatorName: typeof raw.operatorName === 'string' ? raw.operatorName : 'Operator',
    createdAtLabel: formatCreatedAtLabel(createdAtMs),
    targetRouteId: routeId,
    targetRouteLabel: originalRoute.name || proposedRoute.name || routeId,
    draft: {
      targetRouteId: routeId,
      proposedJunctionIds: [...proposedRoute.junctionIds],
      firstDepartureMin: proposedRoute.firstDepartureMin,
      lastDepartureMin: proposedRoute.lastDepartureMin,
      headwayMin: proposedRoute.headwayMin,
      assignedFleetBuses: proposedRoute.assignedFleetBuses,
      operatorNote: justification,
    },
    originalRoute,
    proposedRoute,
    justification,
    status,
    adminUid: typeof raw.adminUid === 'string' ? raw.adminUid : '',
    adminComment: typeof raw.adminComment === 'string' ? raw.adminComment : '',
    createdAtMs,
    reviewedAtMs,
  };
}

export function subscribeToTransitRoutes(
  isAdminView: boolean,
  onData: (routes: BusRouteDefinition[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'transitRoutes';
  const q = isAdminView
    ? query(collection(db, 'transitRoutes'), limit(100))
    : query(collection(db, 'transitRoutes'), where('published', '==', true), limit(100));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapTransitRouteDoc(d.id, d.data()))
        .sort((a, b) => a.code.localeCompare(b.code));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

/**
 * Admin-only persistence for an official bus route in /transitRoutes/{routeKey}.
 * Preserves immutable createdAt when updating an existing route document so duplicate
 * records are never created.
 */
export async function adminSaveTransitRoute(
  adminProfile: UserProfileRecord,
  route: BusRouteDefinition,
  networkId: string,
  published = true,
): Promise<void> {
  if (!canManageOfficialTransitRoutes(adminProfile)) {
    throw new Error('Only an active administrator can save official bus routes.');
  }
  const routeKey = clampStringLength(route.id, 64);
  if (!ROUTE_ID_PATTERN.test(routeKey)) {
    throw new Error('Invalid route identifier. Use 1–64 alphanumeric, hyphen, or underscore characters.');
  }
  if (route.junctionIds.length < 2 || route.junctionIds.length > 200) {
    throw new Error('Bus route must contain between 2 and 200 connected junctions.');
  }

  const routeRef = doc(db, 'transitRoutes', routeKey);
  let existsAlready = false;
  try {
    const existingSnap = await getDoc(routeRef);
    existsAlready = existingSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `transitRoutes/${routeKey}`);
  }

  const canonical = toCanonicalRouteSnapshot({ ...route, id: routeKey });
  const cleanNetworkId = clampStringLength(networkId || 'default_network', 128);
  const updatedByName = clampStringLength(
    adminProfile.displayName || adminProfile.email || 'Admin',
    120,
  );
  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `${existsAlready ? 'Updated' : 'Published'} official bus route ${canonical.code} (${routeKey}) on ${cleanNetworkId}: headway ${canonical.headwayMin} min, fleet ${canonical.assignedFleetBuses}.`,
    400,
  );

  const mutablePayload = {
    code: clampStringLength(canonical.code, 16),
    name: clampStringLength(canonical.name, 120),
    networkId: cleanNetworkId,
    published,
    junctionIds: canonical.junctionIds,
    stops: canonical.stops.slice(0, 60),
    firstDepartureMin: canonical.firstDepartureMin,
    lastDepartureMin: canonical.lastDepartureMin,
    headwayMin: canonical.headwayMin,
    assignedFleetBuses: canonical.assignedFleetBuses,
    isSample: false,
    updatedByUid: adminProfile.uid,
    updatedByName,
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);
  if (existsAlready) {
    batch.update(routeRef, mutablePayload);
  } else {
    batch.set(routeRef, {
      routeKey,
      id: routeKey,
      ...mutablePayload,
      createdAt: serverTimestamp(),
    });
  }
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
    action: 'save_transit_route',
    targetUserId: routeKey,
    targetUserEmail: '',
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `transitRoutes/${routeKey}`);
  }
}

export async function adminDeleteTransitRoute(
  adminProfile: UserProfileRecord,
  routeKey: string,
  routeLabel: string,
): Promise<void> {
  if (!canManageOfficialTransitRoutes(adminProfile)) {
    throw new Error('Only an active administrator can delete official bus routes.');
  }
  const cleanKey = clampStringLength(routeKey, 64);
  if (!ROUTE_ID_PATTERN.test(cleanKey)) {
    throw new Error('Invalid route identifier.');
  }

  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `Removed official bus route ${routeLabel || cleanKey} (${cleanKey}) from Firestore.`,
    400,
  );

  const batch = writeBatch(db);
  batch.delete(doc(db, 'transitRoutes', cleanKey));
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
    action: 'delete_transit_route',
    targetUserId: cleanKey,
    targetUserEmail: '',
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `transitRoutes/${cleanKey}`);
  }
}

export function subscribeToTransitProposals(
  profile: UserProfileRecord | null,
  onData: (proposals: TransitProposalRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  if (!profile || profile.status !== 'active') {
    onData([]);
    return () => {};
  }

  const path = 'transitProposals';
  const q =
    profile.role === 'admin'
      ? query(collection(db, 'transitProposals'), orderBy('createdAt', 'desc'), limit(200))
      : query(
          collection(db, 'transitProposals'),
          where('operatorUid', '==', profile.uid),
          limit(100),
        );

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapTransitProposalDoc(d.id, d.data()))
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

/**
 * Layer-2 client authorization + atomic Firestore batch for submitting a bus route proposal.
 * Strictly validates that bus_operators can ONLY submit proposals for routes in their
 * assignedBusRouteIds list and prevents duplicate pending proposals via /transitProposalLocks.
 */
export async function submitTransitProposalToFirestore(
  profile: UserProfileRecord,
  networkId: string,
  originalRoute: BusRouteDefinition,
  proposedRoute: BusRouteDefinition,
  rawJustification: string,
): Promise<string> {
  const routeId = clampStringLength(originalRoute.id, 64);
  if (!canSubmitProposalForRoute(profile, routeId)) {
    throw new Error(
      profile.role === 'bus_operator'
        ? `Unauthorized route: "${routeId}" is not assigned to your operator account (${profile.assignedBusRouteIds.join(', ') || 'none'}).`
        : 'Only an active assigned bus operator or administrator can submit route proposals.',
    );
  }
  if (proposedRoute.id !== originalRoute.id) {
    throw new Error('Proposed route ID must match the selected target route.');
  }

  const justification = clampStringLength(rawJustification, 500);
  if (justification.length < 5) {
    throw new Error('Please provide a justification of at least 5 characters for your proposal.');
  }

  const lockId = `${profile.uid}__${routeId}`;
  const lockRef = doc(db, 'transitProposalLocks', lockId);
  try {
    const [lockSnap, pendingSnap] = await Promise.all([
      getDoc(lockRef),
      getDocs(
        query(
          collection(db, 'transitProposals'),
          where('operatorUid', '==', profile.uid),
          where('routeId', '==', routeId),
          where('status', '==', 'pending'),
          limit(1),
        ),
      ),
    ]);
    if (lockSnap.exists() || !pendingSnap.empty) {
      throw new Error(
        `You already have a pending modification proposal for route "${routeId}". Wait for administrator review before submitting another.`,
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('already have a pending modification proposal')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, `transitProposalLocks/${lockId}`);
  }

  const proposalId = generateSafeDocId('TPROP');
  const cleanNetworkId = clampStringLength(networkId || 'default_network', 128);
  const operatorName = clampStringLength(
    profile.displayName || profile.email || 'Bus Operator',
    120,
  );
  const origSnapshot = toCanonicalRouteSnapshot({ ...originalRoute, id: routeId });
  const propSnapshot = toCanonicalRouteSnapshot({ ...proposedRoute, id: routeId });

  const batch = writeBatch(db);
  batch.set(doc(db, 'transitProposals', proposalId), {
    proposalId,
    routeId,
    networkId: cleanNetworkId,
    operatorUid: profile.uid,
    operatorName,
    originalRoute: origSnapshot,
    proposedRoute: propSnapshot,
    justification,
    status: 'pending',
    adminUid: '',
    adminComment: '',
    createdAt: serverTimestamp(),
    reviewedAt: null,
  });
  batch.set(lockRef, {
    operatorUid: profile.uid,
    routeId,
    proposalId,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return proposalId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `transitProposals/${proposalId}`);
  }
}

/**
 * Admin-only atomic review batch:
 * - Blocks self-review (admin cannot approve/reject own proposal)
 * - Updates /transitProposals/{proposalId} to approved/rejected
 * - On approval, atomically publishes/updates /transitRoutes/{routeId}
 * - Releases /transitProposalLocks/{operatorUid}__{routeId}
 * - Appends an immutable /auditLogs entry
 */
export async function adminReviewTransitProposal(
  adminProfile: UserProfileRecord,
  proposal: TransitProposalRecord,
  decision: 'approved' | 'rejected',
  rawComment: string,
): Promise<void> {
  if (!canApproveOrRejectTransitProposal(adminProfile, proposal.operatorUid)) {
    throw new Error(
      adminProfile.uid === proposal.operatorUid
        ? 'Administrators cannot approve or reject their own route proposals.'
        : 'Only an active administrator can review route proposals.',
    );
  }
  if (proposal.status !== 'pending') {
    throw new Error('This proposal has already been reviewed and locked.');
  }

  const routeId = clampStringLength(proposal.routeId, 64);
  const lockId = `${proposal.operatorUid}__${routeId}`;
  const lockRef = doc(db, 'transitProposalLocks', lockId);
  const routeRef = doc(db, 'transitRoutes', routeId);

  let shouldDeleteLock = false;
  let routeExistsAlready = false;

  try {
    const [lockSnap, routeSnap] = await Promise.all([
      getDoc(lockRef),
      decision === 'approved' ? getDoc(routeRef) : Promise.resolve(null),
    ]);
    shouldDeleteLock = lockSnap.exists() && lockSnap.data()?.proposalId === proposal.proposalId;
    routeExistsAlready = Boolean(routeSnap && routeSnap.exists());
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `transitProposals/${proposal.proposalId}`);
  }

  const adminComment = clampStringLength(
    rawComment || (decision === 'approved' ? 'Approved by administrator.' : 'Rejected by administrator.'),
    400,
  );
  const logId = generateSafeDocId('AUD');
  const action: AdminAuditAction =
    decision === 'approved' ? 'approve_transit_proposal' : 'reject_transit_proposal';
  const summary = clampStringLength(
    `${decision === 'approved' ? 'Approved' : 'Rejected'} transit proposal ${proposal.proposalId} for route ${proposal.proposedRoute.code} (${routeId}) by ${proposal.operatorName}. Comment: ${adminComment}`,
    400,
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'transitProposals', proposal.proposalId), {
    status: decision,
    adminUid: adminProfile.uid,
    adminComment,
    reviewedAt: serverTimestamp(),
  });

  if (decision === 'approved') {
    const canonical = toCanonicalRouteSnapshot({
      ...proposal.proposedRoute,
      id: routeId,
      isSample: false,
    });
    const updatedByName = clampStringLength(
      adminProfile.displayName || adminProfile.email || 'Admin',
      120,
    );
    const cleanedRouteName =
      canonical.name.replace(/\s*\(SAMPLE\)\s*$/i, '').trim() ||
      canonical.name.trim() ||
      canonical.code;
    const mutableRoutePayload = {
      code: clampStringLength(canonical.code, 16),
      name: clampStringLength(cleanedRouteName, 120),
      networkId: clampStringLength(proposal.networkId || 'default_network', 128),
      published: true,
      junctionIds: canonical.junctionIds,
      stops: canonical.stops.slice(0, 60),
      firstDepartureMin: canonical.firstDepartureMin,
      lastDepartureMin: canonical.lastDepartureMin,
      headwayMin: canonical.headwayMin,
      assignedFleetBuses: canonical.assignedFleetBuses,
      isSample: false,
      updatedByUid: adminProfile.uid,
      updatedByName,
      updatedAt: serverTimestamp(),
    };
    if (routeExistsAlready) {
      batch.update(routeRef, mutableRoutePayload);
    } else {
      batch.set(routeRef, {
        routeKey: routeId,
        id: routeId,
        ...mutableRoutePayload,
        createdAt: serverTimestamp(),
      });
    }
  }

  if (shouldDeleteLock) {
    batch.delete(lockRef);
  }

  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
    action,
    targetUserId: proposal.operatorUid,
    targetUserEmail: '',
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `transitProposals/${proposal.proposalId}`);
  }
}

function mapStableIncidents(raw: unknown): StableRoadOverride[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
    .map((item) => {
      const nodeA = typeof item.nodeA === 'string' ? item.nodeA : '';
      const nodeB = typeof item.nodeB === 'string' ? item.nodeB : '';
      const stableRoadId =
        typeof item.stableRoadId === 'string' && item.stableRoadId.length > 0
          ? item.stableRoadId
          : nodeA && nodeB
            ? makeStableRoadKey(nodeA, nodeB)
            : '';
      return {
        stableRoadId,
        nodeA,
        nodeB,
        roadName: typeof item.roadName === 'string' ? item.roadName : stableRoadId,
        mode: item.mode === 'closed' ? ('closed' as const) : ('load' as const),
        overrideLoad: typeof item.overrideLoad === 'number' ? item.overrideLoad : 1.5,
        note: typeof item.note === 'string' ? item.note : '',
        edgeIndexHint:
          typeof item.edgeIndexHint === 'number' ? item.edgeIndexHint : undefined,
      };
    })
    .filter((item) => item.stableRoadId.length > 0);
}

function mapSharedScenarioDoc(docId: string, raw: Record<string, unknown>): ScenarioDefinition {
  const createdAtMs = timestampToMs(raw.createdAt);
  const updatedAtMs = timestampToMs(raw.updatedAt);
  const stableIncidents = mapStableIncidents(raw.roadIncidents);
  const stableRoadIds = Array.isArray(raw.stableRoadIds)
    ? raw.stableRoadIds.filter((s): s is string => typeof s === 'string')
    : stableIncidents.map((item) => item.stableRoadId);

  const overridesRaw =
    raw.trafficOverrides && typeof raw.trafficOverrides === 'object'
      ? (raw.trafficOverrides as Record<string, unknown>)
      : {};
  const trafficOverrides = {
    summary:
      typeof overridesRaw.summary === 'string'
        ? overridesRaw.summary
        : `${stableIncidents.length} road override(s)`,
    incidentCount:
      typeof overridesRaw.incidentCount === 'number'
        ? overridesRaw.incidentCount
        : stableIncidents.length,
    closedCount:
      typeof overridesRaw.closedCount === 'number'
        ? overridesRaw.closedCount
        : stableIncidents.filter((i) => i.mode === 'closed').length,
  };

  const severity: ScenarioDefinition['ambulanceSeverity'] =
    raw.ambulanceSeverity === 'critical' ||
    raw.ambulanceSeverity === 'urgent' ||
    raw.ambulanceSeverity === 'routine'
      ? raw.ambulanceSeverity
      : 'critical';

  return {
    id: typeof raw.scenarioId === 'string' ? raw.scenarioId : docId,
    name: typeof raw.scenarioName === 'string' ? raw.scenarioName : 'Shared Scenario',
    description: typeof raw.description === 'string' ? raw.description : '',
    createdAtIso: createdAtMs ? new Date(createdAtMs).toISOString() : new Date().toISOString(),
    networkId: typeof raw.networkId === 'string' ? raw.networkId : '',
    networkLabel: typeof raw.networkLabel === 'string' ? raw.networkLabel : '',
    published: raw.published !== false,
    departureTimeMinutes:
      typeof raw.departureTimeMinutes === 'number' ? raw.departureTimeMinutes : 510,
    dayOfWeek:
      typeof raw.dayOfWeek === 'number' && raw.dayOfWeek >= 0 && raw.dayOfWeek <= 6
        ? (raw.dayOfWeek as ScenarioDefinition['dayOfWeek'])
        : 0,
    routeOriginId: typeof raw.routeOriginId === 'string' ? raw.routeOriginId : '',
    routeDestinationId: typeof raw.routeDestinationId === 'string' ? raw.routeDestinationId : '',
    ambulanceOriginId: typeof raw.ambulanceOriginId === 'string' ? raw.ambulanceOriginId : '',
    ambulanceHospitalName:
      typeof raw.ambulanceHospitalName === 'string' ? raw.ambulanceHospitalName : '',
    ambulanceDestinationId:
      typeof raw.ambulanceDestinationId === 'string' ? raw.ambulanceDestinationId : '',
    ambulanceSeverity: severity,
    incidents: [],
    stableIncidents,
    stableRoadIds,
    trafficOverrides,
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : '',
    createdByName: typeof raw.createdByName === 'string' ? raw.createdByName : 'Admin',
    createdAtMs,
    updatedAtMs,
    source: 'firestore',
  };
}

export function subscribeToSharedScenarios(
  isAdminView: boolean,
  onData: (scenarios: ScenarioDefinition[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = 'scenarios';
  const q = isAdminView
    ? query(collection(db, 'scenarios'), orderBy('updatedAt', 'desc'), limit(100))
    : query(collection(db, 'scenarios'), where('published', '==', true), limit(100));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapSharedScenarioDoc(d.id, d.data()))
        .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

/**
 * Admin-only persistence for a shared What-If Scenario in /scenarios/{scenarioId}.
 * Persists graph-stable canonical node-pair identifiers (stableRoadIds + roadIncidents)
 * alongside networkId so loading another OSM graph never alters unrelated roads.
 */
export async function adminSaveSharedScenario(
  adminProfile: UserProfileRecord,
  scenario: ScenarioDefinition,
  network: RoadNetwork,
  published = true,
): Promise<string> {
  if (!canManageSharedScenarios(adminProfile)) {
    throw new Error('Only an active administrator can save or update shared scenarios.');
  }

  const scenarioName = clampStringLength(scenario.name, 100);
  if (scenarioName.length < 1) {
    throw new Error('Scenario name is required.');
  }

  const scenarioId =
    scenario.source === 'firestore' && isValidFirestoreDocId(scenario.id)
      ? scenario.id
      : generateSafeDocId('SCN');

  const scenarioRef = doc(db, 'scenarios', scenarioId);
  let existsAlready = false;
  try {
    const snap = await getDoc(scenarioRef);
    existsAlready = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `scenarios/${scenarioId}`);
  }

  const networkId = clampStringLength(computeNetworkIdentifier(network), 128);
  const networkLabel = clampStringLength(
    network.source?.label || `Road Graph (${network.nodeIds.length} junctions)`,
    160,
  );
  const { stableIncidents, stableRoadIds, trafficOverrides } = buildStableRoadOverrides(
    network,
    scenario.incidents,
  );
  const description = clampStringLength(scenario.description ?? '', 500);
  const createdByName = clampStringLength(
    adminProfile.displayName || adminProfile.email || 'Admin',
    120,
  );

  const mutablePayload = {
    scenarioName,
    description,
    networkId,
    networkLabel,
    published,
    departureTimeMinutes: Math.max(0, Math.min(1439, Math.round(scenario.departureTimeMinutes))),
    dayOfWeek: Math.max(0, Math.min(6, Math.round(scenario.dayOfWeek))),
    routeOriginId: clampStringLength(scenario.routeOriginId, 64),
    routeDestinationId: clampStringLength(scenario.routeDestinationId, 64),
    ambulanceOriginId: clampStringLength(scenario.ambulanceOriginId, 64),
    ambulanceHospitalName: clampStringLength(scenario.ambulanceHospitalName || 'Hospital', 160),
    ambulanceDestinationId: clampStringLength(scenario.ambulanceDestinationId, 64),
    ambulanceSeverity: scenario.ambulanceSeverity,
    roadIncidents: stableIncidents.slice(0, 50),
    trafficOverrides: {
      summary: clampStringLength(trafficOverrides.summary, 240),
      incidentCount: Math.min(50, trafficOverrides.incidentCount),
      closedCount: Math.min(50, trafficOverrides.closedCount),
    },
    stableRoadIds: stableRoadIds.slice(0, 50),
    createdByName,
    updatedAt: serverTimestamp(),
  };

  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `${existsAlready ? 'Updated' : 'Published'} shared scenario "${scenarioName}" (${scenarioId}) on ${networkId} with ${stableRoadIds.length} stable road override(s).`,
    400,
  );

  const batch = writeBatch(db);
  if (existsAlready) {
    batch.update(scenarioRef, mutablePayload);
  } else {
    batch.set(scenarioRef, {
      scenarioId,
      ...mutablePayload,
      createdBy: adminProfile.uid,
      createdAt: serverTimestamp(),
    });
  }
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
    action: 'save_scenario',
    targetUserId: scenarioId,
    targetUserEmail: '',
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return scenarioId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `scenarios/${scenarioId}`);
  }
}

export async function adminDeleteSharedScenario(
  adminProfile: UserProfileRecord,
  scenarioId: string,
  scenarioName: string,
): Promise<void> {
  if (!canManageSharedScenarios(adminProfile)) {
    throw new Error('Only an active administrator can delete shared scenarios.');
  }
  const cleanId = clampStringLength(scenarioId, 128);
  if (!isValidFirestoreDocId(cleanId)) {
    throw new Error('Invalid scenario ID.');
  }

  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(
    `Deleted shared scenario "${scenarioName || cleanId}" (${cleanId}).`,
    400,
  );

  const batch = writeBatch(db);
  batch.delete(doc(db, 'scenarios', cleanId));
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminProfile.uid,
    actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
    action: 'delete_scenario',
    targetUserId: cleanId,
    targetUserEmail: '',
    summary,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `scenarios/${cleanId}`);
  }
}

export async function adminLogSimulationAction(
  adminProfile: UserProfileRecord,
  action: 'reseed_simulation' | 'update_thresholds',
  targetId: string,
  rawSummary: string,
): Promise<void> {
  if (!canAccessAdminPages(adminProfile)) {
    throw new Error('Only an active administrator can change simulation seeds or thresholds.');
  }
  const cleanTargetId = isValidFirestoreDocId(targetId) ? targetId : 'SIM_CONFIG';
  const logId = generateSafeDocId('AUD');
  const summary = clampStringLength(rawSummary, 400);
  if (summary.length < 3) {
    throw new Error('Audit summary must be at least 3 characters.');
  }

  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: adminProfile.uid,
      actorEmail: clampStringLength(auth.currentUser?.email || adminProfile.email, 254),
      action,
      targetUserId: cleanTargetId,
      targetUserEmail: '',
      summary,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `auditLogs/${logId}`);
  }
}
