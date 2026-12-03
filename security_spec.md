# Security Specification — Phase 1 & Phase 2 RBAC and Operational Workflows

## Data Invariants
1. **User Profiles (`/users/{userId}`):**
   - Registration (`create`) by a user always sets `role == 'user'`, `status == 'active'`, `ambulanceCode == ''`, and `assignedBusRouteIds == []`.
   - Every element (`0..19`, max 20) of `assignedBusRouteIds` matches `^[a-zA-Z0-9_-]{1,64}$`.
   - Email addresses must be valid (`5..254` chars, regex) and `request.auth.token.email_verified == true`.
   - Non-admins can never update `/users/{userId}` (zero self-escalation path).
   - Admins cannot demote or suspend themselves, and demoting/suspending an active admin requires a different active admin who remains active after the write (`callerRemainsActiveAdmin()`).
2. **Role Requests (`/roleRequests/{requestId}`) & Locks (`/roleRequestLocks/{userId}`):**
   - Only active non-admin users can create a pending request, atomically guarded by `/roleRequestLocks/{uid}` to prevent duplicate pending requests.
   - Only active admins (other than the requester) can approve or reject; approval atomically updates `/users/{userId}` and releases the lock.
3. **Official Transit Routes (`/transitRoutes/{routeKey}`):**
   - Published official routes (`published == true`) are readable by general users and operators; admins can read all routes.
   - Only active admins can create, update, or delete `/transitRoutes/{routeKey}`.
   - Document ID `{routeKey}` must match `data.routeKey` and `data.id`, preventing duplicate route keys.
4. **Transit Proposals (`/transitProposals/{proposalId}`) & Locks (`/transitProposalLocks/{lockId}`):**
   - A `bus_operator` may ONLY create a proposal when `incoming().routeId in get(callerUserPath()).data.assignedBusRouteIds` (server-side assignment enforcement).
   - Active admins may also create proposals for any valid route, but no user (operator or admin) can approve or reject their own proposal (`existing().operatorUid != request.auth.uid`).
   - Duplicate pending proposals by the same operator for the same route are blocked server-side via atomic `/transitProposalLocks/{operatorUid}__{routeId}`.
   - Only active admins can approve or reject pending proposals; terminal states (`approved`, `rejected`) are immutable; approval atomically syncs `/transitRoutes/{routeId}` and releases the proposal lock.
   - Operators can read only their own proposals; admins can read all proposals.
5. **Shared Scenarios (`/scenarios/{scenarioId}`):**
   - Published shared scenarios (`published == true`) are readable by all users; admins can read all scenarios.
   - Only active admins can create, update, or delete shared scenarios.
   - Scenarios store `networkId`, `stableRoadIds`, `roadIncidents` (keyed by canonical `nodeA::nodeB` pairs), and `trafficOverrides`.
6. **Ambulance Trips (`/ambulanceTrips/{tripId}`):**
   - ONLY active ambulance operators with a valid `ambulanceCode` can create trips (`isAmbulance() && incoming().ambulanceCode == callerUser().ambulanceCode`), and can read only their own trips.
   - Active admins can read all ambulance trips (with `ambulanceCode`, `operatorUid`, `operatorName` attribution) for oversight, without creating trips as an ambulance unit.
   - Trips are immutable (`update: false`, `delete: false`).
7. **Admin Audit Logs (`/auditLogs/{logId}`):**
   - Readable and appendable only by active admins; covers role changes, suspensions, route/proposal management, scenario saves/deletes, simulation reseed (`reseed_simulation`), and congestion threshold edits (`update_thresholds`). Strictly immutable (`update: false`, `delete: false`).

## Adversarial Payloads ("Dirty Dozen" — All Must Return PERMISSION_DENIED)
1. **Self-Role Escalation:** Normal user updates `/users/{self}` with `role: 'admin'`.
2. **Array Element Poisoning:** Admin writes `assignedBusRouteIds: ['valid-1', 'bad route!']` (invalid index > 0).
3. **Admin Self-Demotion / Self-Suspension:** Admin updates `/users/{self}` with `role: 'user'` or `status: 'suspended'`.
4. **Duplicate Pending Role Request:** User creates a second `/roleRequests/{id}` while `/roleRequestLocks/{uid}` exists.
5. **Unassigned Route Proposal (Task 3):** Active `bus_operator` with `assignedBusRouteIds: ['sample-b1']` submits a `/transitProposals/{id}` with `routeId: 'sample-b2'`.
6. **Spoofed Operator UID on Proposal:** `bus_operator` creates `/transitProposals/{id}` with `operatorUid: 'other_operator_uid'`.
7. **Operator Self-Approval of Proposal:** `bus_operator` (or requester) updates `/transitProposals/{id}` to `status: 'approved'`.
8. **Duplicate Pending Transit Proposal:** Assigned `bus_operator` creates a second pending `/transitProposals/{id}` for the same `routeId` without waiting for review.
9. **Unauthorized Official Route Mutation:** `bus_operator` or `user` attempts `create`/`update`/`delete` on `/transitRoutes/sample-b1`.
10. **Unauthorized Shared Scenario Mutation:** `user`, `bus_operator`, or `ambulance` attempts `create`/`update`/`delete` on `/scenarios/SCN-1`.
11. **Shadow Field Injection:** Any user submits an undocumented ghost field (e.g. `isApprovedBySystem: true`) on `/transitProposals`, `/transitRoutes`, or `/scenarios`.
12. **Cross-Operator Ambulance Trip Access / Code Spoofing:** Ambulance operator reads another operator's `/ambulanceTrips/{id}` or writes a trip with a different `ambulanceCode`.
