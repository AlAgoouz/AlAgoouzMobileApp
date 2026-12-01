begin;

alter table bon_erp_private.owner_config enable row level security;

create function bon_erp_private.history_archive(p_kind text, p_before bigint default null, p_limit integer default 40)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not bon_erp_private.is_master(auth.uid()) then
    raise exception 'USER_PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('audit', 'cost') or p_limit is null or p_limit < 1 or p_limit > 100
     or (p_before is not null and p_before < 1) then
    raise exception 'INVALID_ARCHIVE_FILTER';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'sequence', row.sequence, 'archivedAt', row.archived_at, 'entry', row.entry
    ) order by row.sequence desc)
    from (
      select data.sequence, data.archived_at, data.entry
      from bon_erp_private.erp_history_archive data
      where data.store_id = 'main_store' and data.kind = p_kind and (p_before is null or data.sequence < p_before)
      order by data.sequence desc
      limit p_limit
    ) row
  ), '[]'::jsonb);
end
$$;

create or replace function public.bon_erp_history_archive(p_kind text, p_before bigint default null, p_limit integer default 40)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select bon_erp_private.history_archive(p_kind, p_before, p_limit)
$$;

revoke all on function
  bon_erp_private.history_archive(text, bigint, integer),
  public.bon_erp_history_archive(text, bigint, integer)
from public, anon, authenticated;

grant execute on function
  bon_erp_private.history_archive(text, bigint, integer),
  public.bon_erp_history_archive(text, bigint, integer)
to authenticated;

create index if not exists import_jobs_queue_id_idx
  on bon_erp_private.import_jobs(queue_id)
  where queue_id is not null;

create index if not exists cashier_sync_queue_import_job_id_idx
  on public.cashier_sync_queue(import_job_id)
  where import_job_id is not null;

commit;
