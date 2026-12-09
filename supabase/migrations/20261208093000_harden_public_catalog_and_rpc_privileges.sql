-- Harden the public guest catalog without breaking the guest ticket-entry screen.
-- Anonymous users may read only the public catalog and active outage banner data.
-- Internal trigger/helper functions are no longer callable as public RPC endpoints.

-- Guests may insert permitted records through rec_guest_insert, but must not read raw hd_records.
-- Revoke table-level and column-level SELECT without disturbing the guest INSERT privilege.
revoke select on table public.hd_records from anon;
revoke select (collection, id, data, created_at) on table public.hd_records from anon;
drop policy if exists rec_guest_select_public_catalog on public.hd_records;

-- This is an intentional SECURITY DEFINER projection: guests receive only the explicitly
-- allow-listed catalog fields and active-outage fields below, never the underlying JSONB rows.
create or replace view public.hd_public_records as
select
  collection,
  id,
  case
    when collection = 'facilities' then jsonb_build_object(
      'id', data->'id',
      'name', data->'name',
      'type', data->'type'
    )
    when collection = 'departments' then jsonb_build_object(
      'id', data->'id',
      'name', data->'name'
    )
    when collection = 'apps' then jsonb_build_object(
      'id', data->'id',
      'name', data->'name',
      'status', data->'status'
    )
    when collection = 'outages' then jsonb_build_object(
      'id', data->'id',
      'facilityId', data->'facilityId',
      'appIds', data->'appIds',
      'occurredAt', data->'occurredAt',
      'restoredAt', data->'restoredAt'
    )
  end as data,
  created_at
from public.hd_records
where collection in ('facilities', 'departments', 'apps')
   or (
     collection = 'outages'
     and coalesce(data->>'restoredAt', '') = ''
   );

-- The view owner applies the explicit row/field projection above; callers cannot query hd_records.
alter view public.hd_public_records
  set (security_invoker = false, security_barrier = true);
comment on view public.hd_public_records is
  'Public guest projection only: allow-listed facility, department, app, and active-outage fields. Direct anon SELECT on hd_records is revoked.';
grant select on public.hd_public_records to anon, authenticated;

-- RLS helper functions are needed by authenticated policies, not anonymous callers.
revoke all on function public.hd_can_write(text, jsonb) from public, anon;
grant execute on function public.hd_can_write(text, jsonb) to authenticated;

revoke all on function public.hd_has_perm(text) from public, anon;
grant execute on function public.hd_has_perm(text) to authenticated;

revoke all on function public.hd_is_facility_manager() from public, anon;
grant execute on function public.hd_is_facility_manager() to authenticated;

revoke all on function public.hd_is_staff() from public, anon;
grant execute on function public.hd_is_staff() to authenticated;

revoke all on function public.hd_my_facilities() from public, anon;
grant execute on function public.hd_my_facilities() to authenticated;

-- These functions are invoked by database triggers, not by browser RPC calls.
revoke all on function public.guard_equipment_request_fields() from public, anon, authenticated;
revoke all on function public.notify_admin_for_technical_equipment_request() from public, anon, authenticated;
revoke all on function public.populate_equipment_request_identity() from public, anon, authenticated;

-- Keep the timestamp trigger's name resolution deterministic.
create or replace function public.hd_touch_record()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at := pg_catalog.now();
  new.updated_by := auth.uid();
  return new;
end;
$function$;

revoke all on function public.hd_touch_record() from public, anon, authenticated;

-- This event-trigger function is infrastructure-only and must not be exposed as RPC.
revoke all on function public.rls_auto_enable() from public, anon, authenticated;
