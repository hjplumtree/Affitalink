-- Rename the existing table in place to preserve rows, RLS, and grants.
begin;

alter table public.coupon_snapshots rename to offer_snapshots;
alter index public.coupon_snapshots_workspace_updated_idx rename to offer_snapshots_workspace_updated_idx;
alter index public.coupon_snapshots_connector_idx rename to offer_snapshots_connector_idx;
alter index public.coupon_snapshots_active_dates_idx rename to offer_snapshots_active_dates_idx;

-- Recreate the RPC to rename its named argument and update its table reference.
drop function public.save_sync_result(jsonb, jsonb, jsonb);

create function public.save_sync_result(
  connector_update jsonb,
  sync_run jsonb,
  offers jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if jsonb_typeof(connector_update) <> 'object'
    or jsonb_typeof(sync_run) <> 'object'
    or jsonb_typeof(offers) <> 'array' then
    raise exception 'invalid sync result';
  end if;

  if not exists (
    select 1 from public.connectors existing
    where existing.id = sync_run ->> 'connector_id'
      and existing.workspace_id = sync_run ->> 'workspace_id'
      and existing.network = sync_run ->> 'network'
  ) then
    raise exception 'connector does not belong to this workspace';
  end if;

  if exists (
    select 1 from jsonb_array_elements(offers) offer
    where offer ->> 'workspace_id' is distinct from sync_run ->> 'workspace_id'
      or offer ->> 'connector_id' is distinct from sync_run ->> 'connector_id'
      or offer ->> 'network' is distinct from sync_run ->> 'network'
  ) then
    raise exception 'offer does not belong to this sync';
  end if;

  insert into public.offer_snapshots (
    id, workspace_id, connector_id, network, logical_key, source_offer_id, merchant_id,
    merchant_name, title, description, terms, coupon_code, destination_url,
    source_url, starts_at, ends_at, raw_json, status, last_seen_at, updated_at
  )
  select offer.id, offer.workspace_id, offer.connector_id, offer.network,
    offer.logical_key, offer.source_offer_id, offer.merchant_id, offer.merchant_name, offer.title,
    coalesce(offer.description, ''), coalesce(offer.terms, ''),
    coalesce(offer.coupon_code, ''), coalesce(offer.destination_url, ''),
    coalesce(offer.source_url, ''), offer.starts_at, offer.ends_at,
    coalesce(offer.raw_json, '{}'::jsonb), coalesce(offer.status, 'active'),
    offer.last_seen_at, offer.updated_at
  from jsonb_to_recordset(offers) as offer(
    id text, workspace_id text, connector_id text, network text, logical_key text, source_offer_id text,
    merchant_id text, merchant_name text, title text, description text, terms text,
    coupon_code text, destination_url text, source_url text, starts_at timestamptz,
    ends_at timestamptz, raw_json jsonb, status text, last_seen_at timestamptz,
    updated_at timestamptz
  )
  on conflict (connector_id, logical_key) do update set
    source_offer_id = excluded.source_offer_id,
    merchant_id = excluded.merchant_id,
    merchant_name = excluded.merchant_name,
    title = excluded.title,
    description = excluded.description,
    terms = excluded.terms,
    coupon_code = excluded.coupon_code,
    destination_url = excluded.destination_url,
    source_url = excluded.source_url,
    starts_at = excluded.starts_at,
    ends_at = excluded.ends_at,
    raw_json = excluded.raw_json,
    status = excluded.status,
    last_seen_at = excluded.last_seen_at,
    updated_at = excluded.updated_at;

  insert into public.sync_runs (
    id, workspace_id, connector_id, network, status, fetched_count,
    normalized_count, partial_failures_json, excluded_json, requested_from, requested_to,
    created_at, completed_at
  ) values (
    sync_run ->> 'id', sync_run ->> 'workspace_id', sync_run ->> 'connector_id',
    sync_run ->> 'network', sync_run ->> 'status',
    (sync_run ->> 'fetched_count')::integer,
    (sync_run ->> 'normalized_count')::integer,
    coalesce(sync_run -> 'partial_failures_json', '[]'::jsonb),
    coalesce(sync_run -> 'excluded_json', '[]'::jsonb),
    nullif(sync_run ->> 'requested_from', '')::date,
    nullif(sync_run ->> 'requested_to', '')::date,
    (sync_run ->> 'created_at')::timestamptz,
    (sync_run ->> 'completed_at')::timestamptz
  );

  update public.connectors existing set
    status = connector_update ->> 'status',
    sync_status = connector_update ->> 'sync_status',
    last_sync_at = nullif(connector_update ->> 'last_sync_at', '')::timestamptz,
    last_successful_sync_at = nullif(connector_update ->> 'last_successful_sync_at', '')::timestamptz,
    last_error_json = nullif(connector_update -> 'last_error_json', 'null'::jsonb)
  where existing.id = sync_run ->> 'connector_id';
end;
$$;

revoke execute on function public.save_sync_result(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_sync_result(jsonb, jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
