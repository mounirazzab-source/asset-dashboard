-- DESIGN DRAFT ONLY — NOT A SUPABASE MIGRATION.
-- Do not execute against production until the complete SQL and test plan are reviewed and explicitly approved.
-- Purpose: expose a minimal technician roster to assignment managers and perform assignment
-- atomically on the active public.hd_records JSONB ticket model.
--
-- Verified assumptions from the live project:
--   public.hd_profiles(id uuid, data jsonb)
--   public.hd_records(collection text, id text, data jsonb, updated_at timestamptz, updated_by uuid)
--   ticket JSON uses facilityId, track, assignee, history
--   technician profiles use data.role='technician', data.permissions and data.facilityIds
--
-- No account status field was verified in hd_profiles.data. These functions therefore do not
-- claim to exclude disabled accounts; add a verified active-state rule before production use.

create or replace function public.hd_support_team_roster()
returns table (
  user_id uuid,
  display_name text,
  role text,
  facility_ids text[]
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    p.id,
    coalesce(nullif(p.data->>'name', ''), nullif(p.data->>'username', ''), 'فني دعم فني'),
    p.data->>'role',
    array(
      select jsonb_array_elements_text(
        case
          when jsonb_typeof(p.data->'facilityIds') = 'array' then p.data->'facilityIds'
          else '[]'::jsonb
        end
      )
    )
  from public.hd_profiles as p
  where auth.uid() is not null
    and public.hd_is_staff()
    and public.hd_has_perm('assignments_manage')
    and p.data->>'role' = 'technician'
    and coalesce(p.data->'permissions', '[]'::jsonb) @> '["tickets_manage"]'::jsonb
    and case
      when jsonb_typeof(p.data->'facilityIds') = 'array'
        then jsonb_array_length(p.data->'facilityIds') > 0
      else false
    end
  order by coalesce(nullif(p.data->>'name', ''), nullif(p.data->>'username', ''), 'فني دعم فني');
$function$;

revoke all on function public.hd_support_team_roster() from public;
revoke all on function public.hd_support_team_roster() from anon;
grant execute on function public.hd_support_team_roster() to authenticated;


create or replace function public.hd_assign_ticket(
  p_ticket_id text,
  p_assignee_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_ticket public.hd_records%rowtype;
  v_assignee_profile jsonb;
  v_actor_profile jsonb;
  v_assignee_name text;
  v_actor_name text;
  v_now timestamptz := now();
  v_history jsonb;
  v_new_data jsonb;
  v_notification_id text := 'N-ASG-' || gen_random_uuid()::text;
begin
  if auth.uid() is null or not public.hd_is_staff() then
    raise exception 'Authenticated staff account required'
      using errcode = '42501';
  end if;

  if not public.hd_has_perm('assignments_manage') then
    raise exception 'Assignment management permission required'
      using errcode = '42501';
  end if;

  if p_ticket_id is null or length(trim(p_ticket_id)) = 0 or p_assignee_user_id is null then
    raise exception 'Ticket ID and technician account are required'
      using errcode = '22023';
  end if;

  select r.*
    into v_ticket
  from public.hd_records as r
  where r.collection = 'tickets'
    and r.id = p_ticket_id
  for update;

  if not found then
    raise exception 'Ticket not found'
      using errcode = 'P0002';
  end if;

  if coalesce(v_ticket.data->>'track', '') = 'new_device_req' then
    raise exception 'Equipment requests cannot be assigned through this operation'
      using errcode = '42501';
  end if;

  if coalesce(v_ticket.data->>'status', '') = 'مغلق'
     or coalesce(v_ticket.data->>'status', '') like 'تمت استعادة السيستم%' then
    raise exception 'Closed tickets cannot be reassigned'
      using errcode = '42501';
  end if;

  if nullif(v_ticket.data->>'facilityId', '') is null then
    raise exception 'Ticket has no valid facility and cannot be assigned'
      using errcode = '22023';
  end if;

  select p.data
    into v_assignee_profile
  from public.hd_profiles as p
  where p.id = p_assignee_user_id;

  if not found
     or v_assignee_profile->>'role' is distinct from 'technician'
     or not (coalesce(v_assignee_profile->'permissions', '[]'::jsonb) @> '["tickets_manage"]'::jsonb)
     or not (
       coalesce(v_assignee_profile->'facilityIds', '[]'::jsonb)
       ? (v_ticket.data->>'facilityId')
     ) then
    raise exception 'Selected technician is not authorized for this ticket facility'
      using errcode = '42501';
  end if;

  select p.data
    into v_actor_profile
  from public.hd_profiles as p
  where p.id = auth.uid();

  v_assignee_name := coalesce(
    nullif(v_assignee_profile->>'name', ''),
    nullif(v_assignee_profile->>'username', ''),
    'فني دعم فني'
  );

  v_actor_name := coalesce(
    nullif(v_actor_profile->>'name', ''),
    nullif(v_actor_profile->>'username', ''),
    'مدير أوامر الشغل'
  );

  v_history := case
    when jsonb_typeof(v_ticket.data->'history') = 'array' then v_ticket.data->'history'
    else '[]'::jsonb
  end;

  v_new_data := v_ticket.data || jsonb_build_object(
    'assignee', v_assignee_name,
    'assigneeUserId', p_assignee_user_id::text,
    'assignedByUserId', auth.uid()::text,
    'assignedAt', v_now,
    'history', v_history || jsonb_build_array(
      jsonb_build_object(
        'at', v_now,
        'actor', v_actor_name,
        'action', 'إسناد التذكرة إلى ' || v_assignee_name
      )
    )
  );

  update public.hd_records as r
     set data = v_new_data,
         updated_at = v_now,
         updated_by = auth.uid()
   where r.collection = 'tickets'
     and r.id = p_ticket_id;

  insert into public.hd_records (collection, id, data, updated_by)
  values (
    'notifications',
    v_notification_id,
    jsonb_build_object(
      'id', v_notification_id,
      'userId', p_assignee_user_id::text,
      'targetRole', null,
      'notificationType', 'ticket_assigned',
      'facilityId', v_ticket.data->>'facilityId',
      'requestId', p_ticket_id,
      'text', 'تم إسناد التذكرة #' || p_ticket_id || ' إليك: ' || coalesce(v_ticket.data->>'summary', ''),
      'time', 'الآن',
      'createdAt', v_now,
      'read', false,
      'isPersistent', true
    ),
    auth.uid()
  );

  return v_new_data;
end;
$function$;

revoke all on function public.hd_assign_ticket(text, uuid) from public;
revoke all on function public.hd_assign_ticket(text, uuid) from anon;
grant execute on function public.hd_assign_ticket(text, uuid) to authenticated;

-- Expected test cases before production:
-- 1. Unauthenticated caller cannot call either function.
-- 2. Authenticated user without assignments_manage receives no roster and cannot assign.
-- 3. Admin and assignments_manage users can read the minimal roster.
-- 4. Roster returns only technician profiles with tickets_manage and at least one facility.
-- 5. Technician cannot be assigned outside their facilityIds.
-- 6. Equipment-request tickets are rejected.
-- 7. Unknown ticket IDs are rejected.
-- 8. Assignment appends one history event and updates assigneeUserId/assignedByUserId/assignedAt.
-- 9. Requester, facilityId, quantities, approvals, and inventory fields remain unchanged.
-- 10. Concurrent assignment attempts serialize on the ticket row (FOR UPDATE).
-- 11. Disabled-account behavior remains untested until a real active-state field is defined.
