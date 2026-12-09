# Role authorization and RLS proposal

Status: design for review only. This document is not an applied migration and makes no production database changes.

## 1. Verified current architecture

- The active browser application loads and synchronizes its collections through `public.hd_records` and authenticates staff against `public.hd_profiles`.
- The browser sync layer sends changed records with `upsert` and deletes removed records. Therefore both INSERT and UPDATE policies must be correct for every collection, and an unauthorized record in a batch can cause the sync batch to fail.
- The active `tickets` collection is JSONB. It currently stores `facilityId`, `assignee` (display-name string), `resolver`, `status`, and `history`. It does not consistently store a machine-verifiable technician UUID for the assignee.
- The separate relational tables `tickets`, `ticket_assignments`, and `ticket_history` have RLS policies that use a different `profiles` table and currently contain zero rows. They are not the active browser data path and must not be treated as the enforcement layer for `hd_records`.
- The live `hd_records` SELECT policy currently has an unrestricted fallback for authenticated staff. The live `hd_can_write(collection,data)` function also has an `ELSE true` fallback. This is the central least-privilege issue.
- The live `hd_is_facility_manager()` infers that role from a permission combination; `hd_is_staff()` only checks for a profile row and there is no verified active/disabled field in `hd_profiles.data`.
- Four `hd_profiles` rows were present during the audit. None had either new permission key.

## 2. Role and permission matrix proposal

| Role | Required permission keys | Permitted scope | Explicit exclusions |
|---|---|---|---|
| System administrator | `admin_panel` | System-wide administration, users, roles, configuration, approved administrative operations | None within the approved admin scope |
| IT/support manager | `support_team_manage`, `assignments_manage` | Branch-wide technical-team workload, ticket assignment/reassignment, progress and performance reporting | No user/role administration, no central inventory balance or stock movements |
| Work-order manager | `assignments_manage` | Branch-wide assignment coordination and assignment progress | No account administration, no central inventory operations |
| Facility manager | `requests_approve` plus explicit facility assignment | Assigned facility/facilities only; facility requests and local follow-up | No cross-facility ticket access unless separately approved |
| Technician | `tickets_manage` plus explicit facility assignment | Assigned facilities; execute and close only work assigned to that technician | No account administration, inventory management, or unrestricted cross-facility access |
| Storekeeper | `inventory_manage` and role key `storekeeper` | Central inventory operations through approved RPCs; equipment-request workflow as explicitly allowed | No unrestricted ticket or facility data |
| Digital transformation / applications | `apps_manage` | Applications and outage records needed for system-status management | No user administration or inventory management |

Role labels do not grant permissions. The database must check permission keys and facility scope on every operation.

## 3. Proposed authorization rules for the active `hd_records` path

### Read access

1. Reject unauthenticated access except the existing explicitly public/guest workflows.
2. Administrator: all approved collections.
3. Facilities, departments, and application catalog: readable to authenticated staff; writes restricted to administrator except application updates through `apps_manage`.
4. Inventory and inventory movements: readable only by administrator and the approved warehouse operator; direct writes remain blocked and must use the existing inventory RPCs.
5. Tickets:
   - `support_team_manage` or `assignments_manage`: branch-wide ticket visibility for coordination.
   - `tickets_manage` and facility manager: only records whose `facilityId` is in `hd_my_facilities()`.
   - Storekeeper: only the equipment-request subset needed by the warehouse workflow; do not expose general support tickets.
   - Unknown ticket types or records without a valid facility scope: deny by default unless the admin-only request path explicitly requires them.
6. Outages: applications-management staff and the support-management roles may see branch-wide outages; other staff are restricted to assigned facilities.
7. Notifications: administrator may read all. Other staff may read only notifications targeted to their role or auth user and either global or within their assigned facilities. Legacy notification `userId` values such as `U-01` are not UUIDs, so the user-specific branch cannot be considered reliable until the notification identity format is normalized.
8. Any unknown collection: deny by default.

### Write access

1. `facilities` and `departments`: administrator only.
2. `apps`: administrator or `apps_manage`.
3. `assets`: `assets_manage` or the approved facility-manager scope; validate the record facility against `hd_my_facilities()`.
4. `inventory` and `inventory_movements`: no direct client writes; keep existing audited RPCs and triggers as the only write path.
5. `tickets`:
   - `tickets_manage`: create/update support tickets only inside the user's assigned facility scope.
   - `assignments_manage`: may change assignment-specific fields only; must not be allowed to replace ticket descriptions, facility, requester, device details, request quantities, approvals, or inventory-related fields.
   - `support_team_manage` alone: read/report access only; assignment changes additionally require `assignments_manage`.
   - New-device requests retain the existing admin/RPC-only approval and disbursement guards.
   - Delete: administrator only; no ordinary role should delete tickets.
6. `outages`: `apps_manage` and the explicitly approved support-management scope, with facility restrictions for non-branch roles.
7. `notifications`: do not permit arbitrary client writes to arbitrary recipients. The existing client-generated notifications need a follow-up design: preferably server-side notification creation and a narrowly scoped read-state update. Do not broaden write access just to make the current batch sync pass.
8. Any unknown collection: deny by default.


### Current profile-data constraint

The latest read-only profile audit found two technician profiles, but only one currently has a non-empty `facilityIds` array. The roster RPC draft intentionally returns only technicians with explicit facility assignments, so it will currently return at most that one eligible technician until an administrator updates the other account's facility assignment through the normal user-management workflow. No profile or facility assignment was changed as part of this work.

## 4. Required data-model change before technician-level assignment RLS

The active JSON ticket currently stores `assignee` as a display-name string. A name is not a stable or secure identity and cannot be used to prove that the signed-in technician owns a task.

Before enforcing technician-only assignment access, add `assigneeUserId` (UUID referencing the authenticated user's profile) to new and updated ticket records. Keep `assignee` as the display label for compatibility. Backfill old records only where a human can verify the mapping; do not guess identity from names. Until the mapping is complete, enforce facility scope and do not claim technician-specific isolation is complete.


## 4A. Frontend identity fields staged on the feature branch

The current feature-branch UI model is being extended with:
- `assigneeUserId`: stable authenticated-user UUID for the assigned technician; the existing `assignee` display-name field remains unchanged for compatibility.
- `resolverUserId`: stable authenticated-user UUID for the staff member who closes/resolves the ticket; the existing `resolver` display-name field remains unchanged.
- New ticket creation initializes both IDs as empty because the current UI does not yet have a secure technician roster/assignment workflow. Existing tickets are not auto-mapped from display names.
- Ticket resolution records the current session UUID in `resolverUserId`.
- Newly generated role/facility notifications use `userId: null` and a `notificationType`, rather than the legacy placeholder `U-01`. Existing notification records are not rewritten.

This is only a frontend JSON data-shape improvement. It does not enable technician-level RLS by itself. The next implementation step must expose a minimal authorized technician roster (for assignment managers only) through a server-checked RPC, add an assignment UI, and enforce the allowed-field changes in PostgreSQL before claiming secure technician-level ownership.


## 4B. Assignment RPC draft (review required)

A non-migration SQL design draft is stored at [ASSIGNMENT-RPC-DRAFT.sql](./ASSIGNMENT-RPC-DRAFT.sql). It proposes:
- A minimal technician roster visible only to authenticated users with `assignments_manage` (or administrators through the existing permission helper).
- An atomic assignment function that verifies the technician's role, `tickets_manage` permission, and facility membership; excludes equipment-request tickets; appends an assignment event to history; and records the assigning user UUID.
- Explicit function execution grants for authenticated users only, with `PUBLIC` and `anon` execution revoked.

The draft is not applied and has not been run as SQL. The current live profile model has no verified active/disabled flag, so the draft calls out that limitation rather than assuming all profiles are active. The UI must call the assignment RPC directly and refresh the server record; it must not re-submit a whole-ticket JSON upsert after the RPC.


## 4C. Assignment UI staged on the feature branch

The ticket details modal now includes an assignment selector for administrators and users with `assignments_manage`. It requests the minimal roster through `hd_support_team_roster`, filters the choices to technicians assigned to the ticket's facility, and submits the selection through `hd_assign_ticket`. After the RPC succeeds, the browser reloads server data without pushing a stale whole-ticket JSON upsert. Until the SQL draft is approved and deployed, the UI reports that the roster service is not enabled; it does not fall back to client-side profile reads or direct ticket updates.

## 5. Required protection against whole-record JSONB replacement

The browser uses JSONB `upsert`, so a policy that merely checks `assignments_manage` would otherwise let an assignment manager replace the entire ticket object.

The proposed database guard must compare `OLD.data` and `NEW.data` and reject unauthorized changes to protected fields. Assignment changes must use the dedicated RPC draft rather than a whole-ticket client upsert. The RPC itself writes:
- `assignee` and `assigneeUserId`
- `assignedByUserId` and `assignedAt` (server-controlled audit fields)
- `history` (one server-generated assignment event)

The client-side assignment allowlist must not include `assignedByUserId`, `assignedAt`, or arbitrary `history` replacement. The RPC also creates a user-targeted `ticket_assigned` notification using the actual UUID.

Do not include `facilityId`, `requesterUserId`, `requestStatus`, `qty`, `approvedQty`, `fulfilledQty`, `itemId`, or stock fields in any assignment allowlist. Approval/disbursement RPC guards remain authoritative.

Technician execution updates need a separate allowlist and assignment check. The identity fields include `resolverUserId`; the exact fields (status, resolver, resolverUserId, resolvedAt, solution, history) must be aligned with the current UI operations before the trigger is finalized.

## 6. Proposed SQL implementation sequence

1. Add narrowly scoped helper functions for permission checks, assigned-facility checks, record visibility, and role-specific update validation. Keep `search_path` fixed and revoke default `PUBLIC`/anon execution for privileged helpers; do not revoke authenticated execution from helpers used by RLS unless policies are moved to a private schema or otherwise remain executable.
2. Replace the `rec_select` policy with explicit per-collection visibility rules and a deny-by-default branch.
3. Replace `rec_insert`, `rec_update`, and `rec_delete` policies with explicit collection allowlists. Keep both `USING` and `WITH CHECK` on UPDATE so records cannot be moved across facilities.
4. Add a JSONB field-change guard for assignment-only and technician execution paths after the UI's exact field updates are confirmed.
5. Normalize notification recipient identity and move notification creation to a server-controlled path before tightening notification write access.
6. Add `assigneeUserId` support to the UI and sync path before enabling technician-level assignment RLS.
7. Run policy tests using separate authenticated identities for each role. Verify both positive access and explicit denials, plus guest insert and inventory RPC regression.

## 7. Mandatory pre-production test matrix

| Test identity | Read | Allowed write | Must be denied |
|---|---|---|---|
| Admin | All approved records | User administration and approved admin operations | Any bypass of protected RPC/trigger invariants |
| IT/support manager | All branch tickets/outages and minimum team roster needed for performance | Assign/reassign work; approved support-team operations | Edit user roles, edit stock balances, direct inventory movement writes |
| Work-order manager | Branch tickets and minimum technician roster needed for assignment | Assignment fields only | Edit ticket requester/facility/quantity/approval/stock fields |
| Facility manager | Only assigned facilities and their permitted requests | Approved local operations and request approval | Read/write another facility's tickets |
| Technician | Assigned facilities; own assigned work after UUID mapping | Execution fields only on own assigned work | Reassign work, change facility, approve equipment, edit inventory |
| Storekeeper | Inventory and approved equipment requests only | Existing warehouse RPCs | General support ticket access, direct inventory table writes |
| Digital transformation | Apps and approved outage data | Application/outage operations | User administration, inventory, unrelated tickets |
| Guest | Existing public catalog and guest submission surface | Guest insert only for allowed ticket/outage/notification workflow | Read staff data, update or delete any record |
| Authenticated user with no permissions | Minimum public staff catalog only | None | All protected collections and all writes |

Also test: invalid/missing `facilityId`; unknown collection; cross-facility record update; UPDATE with modified facility; upsert insert-vs-update behavior; duplicate sync batch; notification role/facility scoping; new-device request approval/disbursement guards; integer quantity enforcement; inactive account behavior once an explicit active flag is designed.

## 8. Approval gates and non-goals

- This is a design proposal, not an executable migration.
- No production SQL, RLS policy, trigger, function, profile, or ticket was changed.
- No existing user permissions or facility assignments may be changed without separate approval.
- Do not create a paid Supabase branch.
- Do not merge to `main`, deploy, or apply a migration without separate explicit approval.
- Before generating the final migration, confirm the assignment field allowlist and notification strategy against the exact current UI behavior. Then generate and test the migration in a safe non-production environment or with an agreed rollback plan; do not claim tests passed unless they were actually run.
