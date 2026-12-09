-- Enforce whole-unit quantities at the database boundary for equipment issues.
-- This is additive and does not execute against the production database by itself.

create or replace function public.disburse_equipment_request(
  p_request_id text,
  p_stock_item_id text,
  p_quantity numeric,
  p_idempotency_key text,
  p_recipient_name text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request public.hd_records%rowtype;
  v_stock public.hd_records%rowtype;
  v_prior public.hd_records%rowtype;
  v_approved numeric;
  v_fulfilled numeric;
  v_stock_before numeric;
  v_stock_after numeric;
  v_actor text;
  v_facility text;
  v_stock_id text;
  v_movement jsonb;
begin
  if auth.uid() is null or not public.hd_is_warehouse_operator() then
    raise exception 'Not authorized to issue stock';
  end if;
  if p_quantity is null or p_quantity <= 0 or p_quantity <> trunc(p_quantity) then
    raise exception 'Issue quantity must be a positive whole number';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) < 8
     or length(p_idempotency_key) > 120 then
    raise exception 'A valid idempotency key (8-120 characters) is required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key,0));

  select * into v_prior
  from public.hd_records
  where collection='inventory_movements' and id=p_idempotency_key;
  if found then
    if v_prior.data->>'requestId' <> p_request_id
       or (v_prior.data->>'quantity')::numeric <> p_quantity
       or (
         nullif(trim(p_stock_item_id), '') is not null
         and v_prior.data->>'itemId' <> nullif(trim(p_stock_item_id), '')
       ) then
      raise exception 'Idempotency key was already used for a different issue';
    end if;
    return jsonb_build_object('success',true,'replayed',true,'movement',v_prior.data);
  end if;

  select * into v_request
  from public.hd_records
  where collection='tickets' and id=p_request_id
    and data->>'track'='new_device_req'
  for update;
  if not found then raise exception 'Equipment request not found'; end if;

  if coalesce(v_request.data->>'requestStatus','pending')
     not in ('approved','partially_fulfilled') then
    raise exception 'Technical approval is required before issue';
  end if;

  v_approved := coalesce(nullif(v_request.data->>'approvedQty','')::numeric,0);
  v_fulfilled := coalesce(nullif(v_request.data->>'fulfilledQty','')::numeric,0);
  if v_approved <> trunc(v_approved) or v_fulfilled <> trunc(v_fulfilled) then
    raise exception 'Approved and fulfilled quantities must be whole numbers';
  end if;
  if p_quantity > (v_approved-v_fulfilled) then
    raise exception 'Issue quantity exceeds the approved remaining quantity';
  end if;

  v_stock_id := coalesce(nullif(trim(p_stock_item_id),''), nullif(v_request.data->>'itemId',''));
  if v_stock_id is null then raise exception 'Select the matching stock item'; end if;

  select * into v_stock
  from public.hd_records
  where collection='inventory' and id=v_stock_id
  for update;
  if not found then raise exception 'Selected stock item not found'; end if;

  v_stock_before := coalesce(nullif(v_stock.data->>'qty','')::numeric,0);
  if v_stock_before < p_quantity then raise exception 'Insufficient stock balance'; end if;
  v_stock_after := v_stock_before-p_quantity;

  select coalesce(data->>'name',username)
  into v_actor from public.hd_profiles where id=auth.uid();

  v_facility := v_request.data->>'facilityId';
  v_movement := jsonb_build_object(
    'id',p_idempotency_key,'movementType','issue','requestId',p_request_id,
    'itemId',v_stock.id,'itemCode',coalesce(v_stock.data->>'code',v_stock.id),
    'itemName',v_stock.data->>'name','requestedItemName',coalesce(v_request.data->>'itemName',v_request.data->>'itemId',''),
    'facilityId',v_facility,'quantity',p_quantity,
    'quantityBefore',v_stock_before,'quantityAfter',v_stock_after,
    'recipientName',coalesce(p_recipient_name,''),'performedBy',auth.uid(),
    'performedByName',coalesce(v_actor,''),'performedAt',now(),
    'idempotencyKey',p_idempotency_key,'notes',coalesce(p_notes,'')
  );

  perform set_config('app.equipment_request_rpc','disburse',true);

  update public.hd_records
  set data=jsonb_set(data,'{qty}',to_jsonb(v_stock_after),true),
      updated_by=auth.uid()
  where collection='inventory' and id=v_stock.id;

  insert into public.hd_records(collection,id,data,updated_by)
  values('inventory_movements',p_idempotency_key,v_movement,auth.uid());

  v_fulfilled := v_fulfilled+p_quantity;

  update public.hd_records
  set data = data
    || jsonb_build_object(
      'itemId',v_stock.id,
      'itemName',v_stock.data->>'name',
      'fulfilledQty',v_fulfilled,
      'requestStatus',case when v_fulfilled >= v_approved
        then 'fulfilled' else 'partially_fulfilled' end
    )
    || jsonb_build_object(
      'history',
      coalesce(data->'history','[]'::jsonb)
      || jsonb_build_array(jsonb_build_object(
        'at',now(),'actor',coalesce(v_actor,''),
        'action','صرف كمية من طلب الاحتياج','quantity',p_quantity,
        'movementId',p_idempotency_key,
        'quantityRemaining',greatest(v_approved-v_fulfilled,0)
      ))
    ),
    updated_by=auth.uid()
  where collection='tickets' and id=p_request_id;

  return jsonb_build_object(
    'success',true,'replayed',false,'request_id',p_request_id,
    'issued_quantity',p_quantity,'fulfilled_quantity',v_fulfilled,
    'approved_remaining',greatest(v_approved-v_fulfilled,0),
    'stock_before',v_stock_before,'stock_after',v_stock_after,
    'movement_id',p_idempotency_key,'stock_item_id',v_stock.id
  );
end;
$function$;

revoke all on function public.disburse_equipment_request(text, text, numeric, text, text, text) from public, anon;
grant execute on function public.disburse_equipment_request(text, text, numeric, text, text, text) to authenticated;
