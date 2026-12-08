# Implementation Plan — Asset Dashboard

> Status: planning and documentation only. No application code, database schema, records, users, permissions, or deployment targets are changed by this document.

## 1. Scope and safety rules

This plan applies to the development branch `feature/user-roles-permissions` of `mounirazzab-source/asset-dashboard`.

- Keep the currently published application unchanged.
- Do not merge to `main` or deploy without separate explicit approval.
- Do not delete or overwrite existing records, accounts, facilities, departments, applications, or permissions.
- Do not change Supabase schema, RLS, Auth users, Edge Functions, Storage, or data without presenting the exact proposed change and obtaining approval first.
- Treat all existing data as valuable; use additive, reversible migrations and verified backups before any approved data migration.
- Never expose secrets or privileged keys in source code, documentation, logs, or client bundles.

## 2. Initial read-only baseline

The following were inspected read-only on the development branch:

- `index.html`
- `sync.js`
- `config.js` (metadata only; secret values are not reproduced)

Recorded file blob SHAs at inspection:

| File | Blob SHA |
|---|---|
| `index.html` | `f7405eaaa6a9247ec0ecdc97c67fe34cea495e66` |
| `sync.js` | `6c081825ecbfa7d0b9a93821ee8c546cfdaef415` |
| `config.js` | `d944ec472e8518e5dd686547225667510d0b90f7` |

Read-only Supabase inspection identified two identity/data patterns:

- `hd_profiles`: 4 rows at inspection; linked to `auth.users`.
- `hd_records`: 59 rows at inspection; JSONB collections with a composite key `(collection, id)`.
- Legacy relational `profiles`: 1 row at inspection.
- Legacy relational operational tables exist; most inspected operational tables had zero rows.
- The inspected migration list was empty.

Counts are a point-in-time observation, not a guarantee of current counts. No data contents or credentials are reproduced here.

## 3. Current architecture — preserve while assessing

### Current application path

- Front end: static HTML/JavaScript application.
- Hosting: GitHub Pages.
- Authentication and cloud data: Supabase.
- Synchronization logic: `sync.js`.
- Existing JSONB model: `hd_records` and `hd_profiles`.
- Existing relational model: legacy tables such as `profiles`, `facilities`, `departments`, `tickets`, `assets`, `inventory_items`, and related tables.

### Identity source decision — not yet approved

Do not create a new user/profile system yet. First determine the authoritative identity/profile source and map:

1. Supabase Auth user ID.
2. `hd_profiles` identity and JSONB profile fields.
3. Legacy `profiles` identity and role fields.
4. Application role and permission interpretation.
5. Facility assignments and their consistency.

The implementation must not silently merge, delete, or rewrite either profile model.

## 4. Target functional architecture

The intended design is organized into these modules:

1. Identity, roles, permissions, dynamic facility/department management, and facility scope.
2. Helpdesk tickets, conversations, assignments, technical actions, and history.
3. Central inventory, stock requests, technical review, partial issue, and stock ledger.
4. Branch-wide work-order coordination plus facility-scoped technical execution.
5. Assets and asset lifecycle.
6. System applications and per-facility outages.
7. Medical devices connected to electronic systems, with facility/department ownership and network or serial connectivity details.
8. Notifications and durable record links.
9. Role-scoped dashboards, reporting, audit trail, and synchronization.

## 5. Approved business rules to preserve

### Roles

- ADMIN — system administrator: manages users, roles, permissions, facilities, departments, system-wide settings, reports, audit records, and all modules, including central stock balances.
- IT_MANAGER (account currently identified as fatma) — IT/support manager: manages the technical support team, distributes technical assignments, follows engineers' work, monitors delays and performance, and reviews completion. This is a management role, not an ordinary technician role. The proposed removal of inventory_manage from this account is documented but has NOT been executed or approved for execution.
- FACILITY_MANAGER — facility manager: one account may cover multiple explicitly assigned facilities and switch between them; all access remains limited to those facilities.
- TECHNICIAN — technical support engineer: performs technical work only within assigned facilities; assignments can be added or changed by an authorized administrator and must be audited.
- STOREKEEPER — central storekeeper: manages the central store and stock issues; can view actual stock balances; is not tied to a facility.
- WORK_ORDER_MANAGER — work-order coordinator who receives work orders from authorized requesters across the branch, organizes and prioritizes them, assigns the responsible technician/team, and follows progress to completion. This person also performs technical support work within their own assigned facilities. Branch-wide work-order coordination is separate from facility-scoped technical execution.
- DIGITAL_TRANSFORMATION — digital transformation officer: manages/follows electronic applications and systems, documents and follows per-facility outages, monitors digital-transformation indicators and projects, and follows electronic integration of medical devices. No inventory-balance access.

### Facility scope

- Facility manager: one account may be assigned multiple facilities; the user can switch the active facility within that assigned set. Every read/write must still be enforced against the assigned facility set in the database.
- Technician: one or more assigned facilities; assignments may be added or changed by an authorized administrator, with an audit trail.
- No implicit fallback to the first facility or a hard-coded facility ID.
- Adding a facility must not automatically assign it to a user; assignments are explicit.
- Database policies must enforce facility scope; front-end filtering is not a security boundary.

### Tickets

- Tickets are durable records with a visible reference number.
- Authorized parties within the ticket's facility scope can participate in the same conversation.
- Replies/messages are separate from technical actions.
- Internal notes are visible only to specifically authorized staff.
- Preserve message sender identity and timestamps.
- Archive rather than routinely hard-delete records.

### Inventory and stock requests

- One central store serves all facilities.
- Actual stock balances are visible only to ADMIN and STOREKEEPER.
- Other roles may see only their request's quantities and progress, never central stock balances.
- A request may contain multiple items, each with its own status.
- Technical approval is required before issue.
- Partial issue is supported and remaining quantities stay open.
- Unavailable stock remains an open need; it is not automatically a rejection.
- Each successful issue creates a traceable stock transaction.
- Prevent duplicate deductions on retries; prohibit negative stock.
- Correct posted transactions through documented reversal/correction entries, not silent edits.

### Outages and retention

- Outages are recorded per facility, with branch-level aggregate reporting.
- Use soft-delete/archive and audit history for routine record lifecycle operations.

### Synchronization

- Show synchronized status only after server confirmation.
- Offline operations require durable queuing, retry handling, conflict detection, and idempotency.
- A local UI state must not imply a successful cloud write.

## 6. Proposed implementation sequence

### Phase 0 — baseline and safeguards

- Reconfirm branch, file SHAs, Supabase project, table inventory, policies, functions, and views.
- Inspect existing application flows and data mappings.
- Establish a documented backup and restore procedure before any approved database change.
- Define a test environment or isolated test dataset.

### Phase 1 — identity and access control

- Resolve the authoritative profile source without deleting either existing model.
- Specify roles, permissions, user-facility assignments, and administrative workflows.
- Define default-deny RLS policies and facility-scope checks.
- Enforce exact-one facility for facility managers and one-or-more for technicians.
- Test role boundaries and cross-facility isolation.

### Phase 2 — tickets and conversations

- Specify ticket references, status history, messages, internal notes, assignments, actions, and attachments.
- Enforce facility scope and message visibility in the database.
- Test concurrent assignment and conversation access.

### Phase 3 — inventory and requests

- Specify central stock, immutable transaction ledger, requests, per-item reviews, partial issues, and idempotency.
- Enforce balance confidentiality in tables, views, RPCs, reports, and APIs.
- Test approval, partial issue, unavailable stock, reversals, and duplicate retries.

### Phase 4 — work orders and assets

- Implement scoped work-order assignment and history.
- Link assets to facilities, departments, tickets, and work orders.
- Preserve asset movement and maintenance history.

### Phase 5 — applications, outages, and notifications

- Implement per-facility outage records and branch reporting.
- Make notifications point to durable records.
- Preserve notification and outage history.

### Phase 6 — reporting, audit, and synchronization

- Build role-scoped reports.
- Centralize immutable audit events.
- Replace optimistic sync indicators with confirmed operation states.
- Add offline queue and conflict recovery.

### Phase 7 — migration, acceptance, and release

- Map old JSONB collections and legacy relational records to the target model.
- Run a trial migration against an isolated copy.
- Reconcile counts, identifiers, relationships, and representative field values.
- Run security and functional acceptance tests.
- Obtain separate approval for production migration, merge, and deployment.

## 7. Data migration principles

- Do not drop `hd_records`, `hd_profiles`, or legacy tables as part of initial implementation.
- Do not assume similarly named legacy and JSONB collections are interchangeable.
- Produce an explicit source-to-target mapping for every collection and table.
- Preserve original identifiers and source references wherever possible.
- Detect duplicates and conflicting records; do not resolve them by silent overwrite.
- Record migration batch, source, timestamp, and reconciliation outcome.
- Keep a rollback plan and retain the original data until migration acceptance is signed off.

## 8. Security acceptance criteria

- Default deny for unclassified tables and operations.
- No authorization based on user-editable metadata.
- RLS covers every exposed table.
- Views do not unintentionally bypass RLS; review view ownership and security-invoker behavior.
- UPDATE policies include both row visibility and new-row checks.
- Privileged functions have explicit execution grants, safe search paths, and authorization checks.
- No client-side service-role or secret keys.
- Inventory balance cannot be obtained by unauthorized roles through direct table access, views, RPCs, reports, or API endpoints.
- Cross-facility reads and writes are denied at the database layer.
- Audit records are protected against ordinary user modification or deletion.

## 9. Change approval gates

No implementation change proceeds without a separate review and explicit approval of the exact change.

| Change category | Required approval |
|---|---|
| New or modified application file | Review diff and approve file change |
| New database table/index/constraint | Review SQL and impact, then approve |
| RLS policy or database function | Review exact policy/function and test plan, then approve |
| User, role, or facility assignment change | Explicit approval of affected accounts and assignments |
| Data migration or backfill | Approve mapping, backup, trial results, and rollback plan |
| Merge to `main` | Separate explicit approval |
| Production deployment | Separate explicit approval |

### Backend authorization integration audit (read-only)

Observed in the live project during the role-permission review:

- The active application data path uses `hd_records` JSONB collections. The current `tickets` collection contains 11 records and ticket assignment/resolver values are stored as strings inside each JSON record; no dedicated active `work_orders` collection was found in the collection inventory.
- The legacy relational tables `tickets`, `ticket_assignments`, and `ticket_history` currently contain zero rows. Their RLS policies call `is_it_management()`, which checks the separate legacy `profiles` table for `admin` or `it_manager`. This must not be mistaken for enforcement on the active `hd_profiles` + `hd_records` application path.
- The active `hd_records` SELECT policy currently allows authenticated staff broad reads in its fallback branch; facility scoping is applied only when `hd_is_facility_manager()` returns true. The current `hd_can_write(collection, data)` function also returns true for collections not explicitly listed in its CASE expression, subject to its current facility-manager condition.
- The current active policies do not check the new `support_team_manage` or `assignments_manage` keys. Adding them to the UI permission catalog does not provide server-side authorization.
- The live profile check found 4 `hd_profiles` rows and zero users with either new permission at the time of review. No profile or assignment data was changed.

Backend implementation must target the active `hd_records`/ `hd_profiles` model, define explicit allowed operations and facility scope per collection, replace permissive fallback behavior with default-deny behavior, and add server-side checks for assignment/team-management actions. The legacy relational ticket policies should remain separate until an approved data-model migration actually moves the application to those tables.

No SQL, RLS policy, function, user permission, or production record was changed during this audit. The exact migration and test matrix remain subject to review and separate approval before any database change.


See [ROLE-RLS-PROPOSAL.md](./ROLE-RLS-PROPOSAL.md) for the detailed role matrix, collection authorization rules, data prerequisites, SQL implementation sequence, and pre-production test matrix.

## 12. Current status

- This document is an implementation plan, not an implementation.
- The baseline inspection was read-only.
- No application code has been changed by the plan.
- No Supabase schema, RLS, Auth users, records, or permissions have been changed.
- No merge or deployment has been performed.

## 11. Role and workflow decisions confirmed during requirements review

### IT/support management and work-order coordination

- The IT/support manager is responsible for the technical support team: distributing technical assignments, monitoring assigned work, following delays, reviewing completion, and monitoring team performance.
- The work-order manager receives work orders from authorized people across the branch, coordinates and prioritizes them, assigns technicians/teams, and follows each order through completion.
- The work-order manager is also a technical support engineer and may personally perform technical work only within their explicitly assigned facilities.
- These are distinct responsibilities: branch-wide work-order coordination versus technical-team management and facility-scoped execution. Do not collapse them into one permission.


### Confirmed distinction: IT/support manager versus system administrator

- The IT/support manager is a separate role from ADMIN (system administrator).
- Role key: `it_manager`; Arabic label: `مدير إدارة الدعم الفني`.
- The IT/support manager's business responsibility is branch-wide technical-team management: distributing assignments, monitoring progress and delays, reviewing completion, and following team performance.
- The role must not inherit `admin_panel`, user administration, system configuration, or central inventory-balance access merely because it is a management role.
- The current application change adds this role to the role catalog and login label mapping only. It does not assign permissions automatically or change existing users.
- The current permission catalog has no dedicated `support_team_manage` / `assignments_manage` permission. Until those permissions and database-side authorization are designed and tested, an `it_manager` account must not be treated as having branch-wide operational access simply from its role label.
- Do not remove any existing permission from any account as part of this role-catalog change.

### Dedicated support-team and assignment permissions

- Add permission key `support_team_manage`: allows the IT/support manager to review the support-team roster, workload, assignment progress, delays, completion quality, and team performance across the branch. It does not grant system administration, account administration, role editing, central inventory balances, or unrestricted facility-record access.
- Add permission key `assignments_manage`: allows authorized coordination of technical assignments/work orders across the branch, including prioritizing, assigning, reassigning, and following work through completion. It does not by itself grant authority to edit user accounts or change facility assignments.
- Intended role mapping: `it_manager` requires both permissions; `work_order_manager` uses `assignments_manage` without `support_team_manage`; technicians execute work only within their assigned facility scope. The role label alone never grants either permission.
- The application currently exposes these as independent permission checkboxes and recognizes the role during save/login and legacy role inference. No existing user is granted either permission automatically.
- These are permission-catalog changes only. Until database functions and RLS policies are separately reviewed, implemented, and tested, these keys must not be treated as server-side authorization or as granting branch-wide data access.
- Do not change any existing account's permissions or facility assignments as part of this work.

### Facility manager and facility administration

- A facility manager uses one account for all facilities explicitly assigned to that account and can switch the active facility in the application.
- The selected facility is a user-interface context only; database authorization must independently verify membership in the user's assigned facility set for every operation.
- Authorized administrators can add facilities, edit facility details, archive facilities, manage departments, and explicitly assign support staff and facility managers.
- New facilities are not automatically assigned to existing users.
- Facility and assignment changes must be recorded in the audit trail.

### Central inventory and last-stock-entry notice

- Actual stock balances remain visible only to ADMIN and STOREKEEPER.
- The “last stock entry” notice and its details (including who recorded it and when) must be visible only to ADMIN. It must not be exposed to other roles through UI, queries, views, reports, APIs, or direct database access.
- The previously identified inventory_manage permission on fatma is a proposed removal only. No permission has been removed.

### Medical devices connected to electronic systems

Create a dedicated module for medical devices connected to facility electronic systems. Each device record should support:

- Device name, category/specialty (for example laboratory or radiology), facility, department, manufacturer, model, serial number, operational status, and notes.
- Connected system/interface where applicable (for example HIS, LIS, RIS, or PACS).
- Connection type: network or serial.
- For network connections: IP address and port where applicable.
- For serial connections: relevant interface parameters such as COM port and baud rate where applicable.
- Created/updated timestamps and the identity of the staff member who recorded or changed the data.
- Change history, particularly for facility, department, IP address, connection type, and device status.

Data-entry and access rules:

- The support engineer assigned to a facility records and updates devices for that facility only.
- The IT/support manager monitors registration completeness across facilities.
- ADMIN and the designated IT/systems management role can view branch-wide device reports.
- Link device records to related tickets and work orders so a fault can be traced from the device record.
- Include device counts and useful breakdowns in the main dashboard, such as facility, department, device type, network versus serial connection, incomplete records, and reported stopped devices.
- Support adding new facilities and departments through the application; device forms and reports must use the live facility/department records rather than hard-coded lists.
- A new facility must be explicitly assigned to relevant support staff before they can register its devices.
- Active network probing (for example ping or port tests) is a later, separately reviewed capability; storing connection details does not imply permission to probe devices.

### Versioning and application attribution

- Display the current application version in the interface using a consistent semantic version format (MAJOR.MINOR.PATCH).
- Preserve and inspect the existing version before choosing the next version; do not reset to v1.0.0 without evidence.
- Keep the version value in one maintainable source of truth and document release changes.
- Display the attribution text: “Design by Mounir Sayed”.

### Dashboard and reports

- Add medical-device summary indicators to the main dashboard.
- Provide facility, department, device category, connection type, status, and incomplete-data reports.
- Provide export options such as Excel/PDF subject to role authorization.
- Dashboard cards and reports must apply the same data-scope and confidentiality rules as the underlying records.

### Requirements still needing detailed specification

- Exact fields and controlled vocabularies for facility types, departments, medical device categories, system interfaces, and serial connection parameters.
- Whether the IT/support manager and the system administrator are represented as distinct roles in the final role catalog and the exact permission identifiers for each.
- Detailed lifecycle rules for device decommissioning, replacement, relocation, and duplicate serial numbers.
- Any active network diagnostic capability, which remains out of scope until separately specified and approved.

- This update records requirements and design decisions only; it does not implement them.
- No account, permission, facility assignment, database schema, RLS policy, application code, or production data was changed by this documentation update.


## Asset registration for assigned facilities

- The assets tab includes a dedicated registration form for authenticated staff with the explicit `assets_manage` permission.
- Non-admin users can choose only from facility IDs assigned in their own `hd_profiles.data.facilityIds`; the database independently validates the same scope.
- Captured device data: type, manufacturer, model, serial number, CPU, RAM, storage, operating system/firmware, IP address, MAC address, status, purchase date, warranty end, and notes.
- Captured internal location: building/wing, floor, room/clinic, and free-text location detail. At least one location field is required.
- The barcode is generated server-side and becomes the `hd_records.id` for the `assets` collection.
- The active `departments` catalogue contains seven global entries and currently has no facility-to-department mapping. The RPC validates that a selected department exists but cannot claim it is assigned to a specific facility.
- The live database currently has no `assets` collection rows; the sample asset objects in the old client state are not persisted and are cleared by the Supabase loading path.
- Proposed backend SQL is staged in `docs/ASSET-REGISTRATION-DRAFT.sql`. It scopes asset SELECT/UPDATE/DELETE to assigned facilities, blocks direct client INSERT/UPSERT into assets, and adds the narrow creation RPC; all new assets must pass through that RPC.
- No production SQL, RLS policy, user permission, facility assignment, or live asset record has been changed. Saving will require review and explicit approval to apply the SQL.
