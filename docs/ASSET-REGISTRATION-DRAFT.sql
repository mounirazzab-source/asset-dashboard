-- DESIGN DRAFT ONLY — DO NOT RUN AGAINST PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- Adds facility-scoped asset registration. Does not alter user permissions or assignments.

create or replace function public.hd_can_write(c text, d jsonb)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select public.hd_is_staff()
    and case c
      when 'facilities' then public.hd_has_perm('admin_panel')
      when 'departments' then public.hd_has_perm('admin_panel')
      when 'apps' then public.hd_has_perm('apps_manage')
      when 'assets' then
        (public.hd_has_perm('assets_manage') or public.hd_is_facility_manager())
        and (
          public.hd_has_perm('admin_panel')
          or d->>'facilityId' = any (public.hd_my_facilities())
        )
      when 'inventory' then public.hd_has_perm('admin_panel')
      when 'inventory_movements' then false
      else true
    end
    and (
      not public.hd_is_facility_manager()
      or d->>'facilityId' is null
      or d->>'facilityId' = any (public.hd_my_facilities())
    );
$function$;


-- Prevent direct client INSERT/UPSERT into assets. Asset creation must use
-- hd_create_asset(), which validates and stamps the facility/user fields.
drop policy if exists rec_insert on public.hd_records;
create policy rec_insert
on public.hd_records
for insert
to authenticated
with check (
  case
    when collection in ('inventory', 'assets') then false
    else public.hd_can_write(collection, data)
  end
);

drop policy if exists rec_select on public.hd_records;
create policy rec_select
on public.hd_records
for select
to authenticated
using (
  public.hd_is_staff()
  and case
    when public.hd_has_perm('admin_panel') then true
    when collection in ('inventory', 'inventory_movements') then public.hd_is_warehouse_operator()
    when collection = 'assets' then
      (public.hd_has_perm('assets_manage') or public.hd_is_facility_manager())
      and data->>'facilityId' = any (public.hd_my_facilities())
    when collection in ('facilities', 'departments', 'apps') then true
    when public.hd_is_facility_manager() then data->>'facilityId' = any (public.hd_my_facilities())
    else true
  end
);

create or replace function public.hd_create_asset(p_asset_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_facility_id text := nullif(btrim(p_asset_data->>'facilityId'), '');
  v_department_id text := nullif(btrim(p_asset_data->>'departmentId'), '');
  v_type text := nullif(btrim(p_asset_data->>'type'), '');
  v_brand text := nullif(btrim(p_asset_data->>'brand'), '');
  v_model text := nullif(btrim(p_asset_data->>'model'), '');
  v_status text := coalesce(nullif(btrim(p_asset_data->>'status'), ''), 'يعمل');
  v_barcode text;
  v_data jsonb;
  v_now timestamptz := pg_catalog.now();
begin
  if auth.uid() is null or not public.hd_is_staff() then
    raise exception 'Authenticated staff account required' using errcode = '42501';
  end if;
  if not public.hd_has_perm('assets_manage') then
    raise exception 'Asset management permission required' using errcode = '42501';
  end if;
  if p_asset_data is null or pg_catalog.jsonb_typeof(p_asset_data) is distinct from 'object' then
    raise exception 'Asset data must be a JSON object' using errcode = '22023';
  end if;
  if v_facility_id is null then
    raise exception 'Facility is required' using errcode = '22023';
  end if;
  if not (public.hd_has_perm('admin_panel') or v_facility_id = any (public.hd_my_facilities())) then
    raise exception 'You may register assets only in your assigned facilities' using errcode = '42501';
  end if;
  if not exists (select 1 from public.hd_records f where f.collection='facilities' and f.id=v_facility_id) then
    raise exception 'Facility does not exist' using errcode = '22023';
  end if;
  if v_department_id is not null and not exists (
    select 1 from public.hd_records d where d.collection='departments' and d.id=v_department_id
  ) then
    raise exception 'Department does not exist' using errcode = '22023';
  end if;
  if v_type is null or v_brand is null or v_model is null then
    raise exception 'Device type, manufacturer and model are required' using errcode = '22023';
  end if;
  if pg_catalog.length(v_type)>100 or pg_catalog.length(v_brand)>100 or pg_catalog.length(v_model)>160
     or pg_catalog.length(coalesce(p_asset_data->>'serialNumber',''))>150
     or pg_catalog.length(coalesce(p_asset_data->>'processor',''))>150
     or pg_catalog.length(coalesce(p_asset_data->>'ram',''))>80
     or pg_catalog.length(coalesce(p_asset_data->>'storage',''))>80
     or pg_catalog.length(coalesce(p_asset_data->>'operatingSystem',''))>120
     or pg_catalog.length(coalesce(p_asset_data->>'ipAddress',''))>45
     or pg_catalog.length(coalesce(p_asset_data->>'macAddress',''))>32
     or pg_catalog.length(coalesce(p_asset_data->>'building',''))>120
     or pg_catalog.length(coalesce(p_asset_data->>'floor',''))>50
     or pg_catalog.length(coalesce(p_asset_data->>'room',''))>100
     or pg_catalog.length(coalesce(p_asset_data->>'locationDetails',''))>300
     or pg_catalog.length(coalesce(p_asset_data->>'notes',''))>1000 then
    raise exception 'One or more asset fields exceed the allowed length' using errcode = '22023';
  end if;
  if coalesce(btrim(p_asset_data->>'building'),'')=''
     and coalesce(btrim(p_asset_data->>'floor'),'')=''
     and coalesce(btrim(p_asset_data->>'room'),'')=''
     and coalesce(btrim(p_asset_data->>'locationDetails'),'')='' then
    raise exception 'At least one internal location field is required' using errcode = '22023';
  end if;
  if v_status not in ('يعمل','يحتاج صيانة','خارج الخدمة','احتياطي') then
    raise exception 'Invalid asset status' using errcode = '22023';
  end if;

  v_barcode := 'AST-SUZ-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-',''),1,10));
  v_data := pg_catalog.jsonb_build_object(
    'barcode',v_barcode,'type',v_type,'brand',v_brand,'model',v_model,
    'serialNumber',nullif(btrim(p_asset_data->>'serialNumber'),''),
    'processor',nullif(btrim(p_asset_data->>'processor'),''),
    'ram',nullif(btrim(p_asset_data->>'ram'),''),
    'storage',nullif(btrim(p_asset_data->>'storage'),''),
    'operatingSystem',nullif(btrim(p_asset_data->>'operatingSystem'),''),
    'ipAddress',nullif(btrim(p_asset_data->>'ipAddress'),''),
    'macAddress',nullif(btrim(p_asset_data->>'macAddress'),''),
    'facilityId',v_facility_id,'departmentId',v_department_id,
    'building',nullif(btrim(p_asset_data->>'building'),''),
    'floor',nullif(btrim(p_asset_data->>'floor'),''),
    'room',nullif(btrim(p_asset_data->>'room'),''),
    'locationDetails',nullif(btrim(p_asset_data->>'locationDetails'),''),
    'status',v_status,
    'purchaseDate',nullif(btrim(p_asset_data->>'purchaseDate'),''),
    'warrantyEnd',nullif(btrim(p_asset_data->>'warrantyEnd'),''),
    'notes',nullif(btrim(p_asset_data->>'notes'),''),
    'createdAt',v_now,'createdByUserId',auth.uid()::text
  );
  insert into public.hd_records(collection,id,data,updated_by)
  values ('assets',v_barcode,v_data,auth.uid());
  return v_data;
end;
$function$;

revoke all on function public.hd_create_asset(jsonb) from public;
revoke all on function public.hd_create_asset(jsonb) from anon;
grant execute on function public.hd_create_asset(jsonb) to authenticated;

-- Validation matrix before production:
-- * assets_manage + assigned facility: create succeeds.
-- * unassigned facility or missing permission: denied.
-- * admin_panel: can create in any existing facility.
-- * asset SELECT/UPDATE/DELETE remain facility-scoped for non-admin users.
-- * department validation uses the existing global catalogue; no facility mapping exists.
-- * server generates barcode and uses it as hd_records.id.
