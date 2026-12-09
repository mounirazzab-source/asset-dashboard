-- Restrict equipment-request decisions to the system administrator.
-- This migration changes request metadata only; it never adjusts inventory balances.

create or replace function public.decide_equipment_request(
  p_request_id text,
  p_decision text,
  p_approved_quantity numeric default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request public.hd_records%rowtype;
  v_requested numeric;
  v_fulfilled numeric;
  v_approved numeric := 0;
  v_actor text;
  v_new_data jsonb;
  v_action text;
  v_storekeeper_id uuid;
begin
  if auth.uid() is null or not public.hd_is_staff() then
    raise exception 'Unauthenticated or inactive user';
  end if;
  if not public.hd_has_perm('admin_panel') then
    raise exception 'Only the system administrator may decide equipment requests';
  end if;
  if p_decision is null or p_decision not in ('approve_full', 'approve_partial', 'reject', 'needs_review', 'approve') then
    raise exception 'Unsupported equipment request decision';
  end if;

  select * into v_request
  from public.hd_records
  where collection = 'tickets' and id = p_request_id
    and data->>'track' = 'new_device_req'
  for update;
  if not found then raise exception 'Equipment request not found'; end if;
  if coalesce(v_request.data->>'requestStatus', 'pending') not in ('pending', 'needs_review') then
    raise exception 'Only pending or returned-for-review requests can receive a decision';
  end if;
  if v_request.data->>'requesterUserId' = auth.uid()::text then
    raise exception 'You cannot decide your own equipment request';
  end if;

  v_requested := coalesce(nullif(v_request.data->>'qty', '')::numeric, 1);
  v_fulfilled := coalesce(nullif(v_request.data->>'fulfilledQty', '')::numeric, 0);
  if v_fulfilled > 0 then raise exception 'A request cannot be decided after a stock issue'; end if;

  if p_decision in ('approve_full', 'approve_partial', 'approve') then
    if p_decision = 'approve_full' then
      v_approved := v_requested;
    else
      v_approved := p_approved_quantity;
    end if;
    if v_approved is null or v_approved <= 0 or v_approved > v_requested
       or v_approved <> trunc(v_approved) then
      raise exception 'Approved quantity must be a positive whole number not exceeding the requested quantity';
    end if;
    if p_decision = 'approve_partial' and v_approved >= v_requested then
      raise exception 'Partial approval quantity must be less than the requested quantity';
    end if;
    if v_approved = v_requested then v_action := 'اعتماد كامل الكمية';
    else v_action := 'اعتماد جزء من الكمية'; end if;
  elsif p_decision = 'reject' then
    if nullif(btrim(coalesce(p_notes, '')), '') is null then
      raise exception 'A reason is required when rejecting an equipment request';
    end if;
    v_action := 'رفض طلب الاحتياج';
  else
    if nullif(btrim(coalesce(p_notes, '')), '') is null then
      raise exception 'A note is required when returning an equipment request for review';
    end if;
    v_action := 'إعادة الطلب للمراجعة واستكمال البيانات';
  end if;

  select coalesce(data->>'name', username) into v_actor
  from public.hd_profiles where id = auth.uid();

  v_new_data := v_request.data - array[
    'approvedBy', 'approvedByUserId', 'approvedAt', 'approvalNotes',
    'rejectedBy', 'rejectedByUserId', 'rejectedAt', 'rejectionNotes',
    'reviewRequestedBy', 'reviewRequestedByUserId', 'reviewRequestedAt', 'reviewNotes'
  ]::text[];

  if p_decision in ('approve_full', 'approve_partial', 'approve') then
    v_new_data := v_new_data || jsonb_build_object(
      'requestStatus', 'approved', 'approvedQty', v_approved,
      'approvedBy', coalesce(v_actor, ''), 'approvedByUserId', auth.uid(),
      'approvedAt', now(), 'approvalNotes', coalesce(p_notes, '')
    );
  elsif p_decision = 'reject' then
    v_new_data := v_new_data || jsonb_build_object(
      'requestStatus', 'rejected', 'approvedQty', 0,
      'rejectedBy', coalesce(v_actor, ''), 'rejectedByUserId', auth.uid(),
      'rejectedAt', now(), 'rejectionNotes', btrim(p_notes)
    );
  else
    v_new_data := v_new_data || jsonb_build_object(
      'requestStatus', 'needs_review', 'approvedQty', 0,
      'reviewRequestedBy', coalesce(v_actor, ''), 'reviewRequestedByUserId', auth.uid(),
      'reviewRequestedAt', now(), 'reviewNotes', btrim(p_notes)
    );
  end if;

  v_new_data := v_new_data || jsonb_build_object(
    'history',
    coalesce(v_request.data->'history', '[]'::jsonb)
    || jsonb_build_array(jsonb_build_object(
      'at', now(), 'actor', coalesce(v_actor, ''), 'actorUserId', auth.uid(),
      'action', v_action, 'decision', p_decision,
      'approvedQty', v_approved, 'notes', coalesce(p_notes, '')
    ))
  );

  -- The BEFORE UPDATE guard accepts protected request changes only through this RPC context.
  perform set_config('app.equipment_request_rpc', 'approve', true);

  update public.hd_records
  set data = v_new_data, updated_by = auth.uid()
  where collection = 'tickets' and id = p_request_id;

  -- Preserve the existing warehouse notification after approval only.
  if v_new_data->>'requestStatus' = 'approved' then
    select id into v_storekeeper_id
    from public.hd_profiles
    where data->>'role' = 'storekeeper'
    order by created_at
    limit 1;

    if v_storekeeper_id is not null then
      insert into public.app_notifications
        (recipient_id, notification_type, title, message, item_id, metadata)
      values
        (v_storekeeper_id, 'equipment_request_ready',
         'طلب جهاز معتمد وجاهز للصرف',
         'تم اعتماد طلب الجهاز رقم ' || p_request_id || '، ويمكنك الآن تنفيذ الصرف للكمية المعتمدة.',
         p_request_id,
         jsonb_build_object('ticket_id', p_request_id, 'approved_quantity', v_approved, 'stage', 'warehouse_issue'));
    end if;
  end if;

  return jsonb_build_object(
    'success', true, 'request_id', p_request_id,
    'decision', p_decision, 'request_status', v_new_data->>'requestStatus',
    'approved_quantity', v_approved
  );
end;
$function$;

-- Preserve compatibility with older clients while enforcing the same admin-only rule.
create or replace function public.approve_equipment_request(
  p_request_id text,
  p_approved_quantity numeric,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null or not public.hd_has_perm('admin_panel') then
    raise exception 'Only the system administrator may approve equipment requests';
  end if;
  return public.decide_equipment_request(p_request_id, 'approve', p_approved_quantity, p_notes);
end;
$function$;

revoke all on function public.decide_equipment_request(text, text, numeric, text) from public, anon;
revoke all on function public.approve_equipment_request(text, numeric, text) from public, anon;
grant execute on function public.decide_equipment_request(text, text, numeric, text) to authenticated;
grant execute on function public.approve_equipment_request(text, numeric, text) to authenticated;
