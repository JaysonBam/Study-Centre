-- Optimize hot Printing queries without overlapping PR #14 (idx_parts_project_id)
-- or PR #20 (idx_projects_active_id, idx_projects_gmail_thread_account, idx_projects_created_at).
--
-- Rollout note: Standard CREATE INDEX IF NOT EXISTS runs inside the migration transaction
-- and briefly holds a SHARE lock (reads continue, writes pause for the index build).
-- For larger production tables, operators may pre-create the same index names CONCURRENTLY
-- before applying this migration.

-- 1. Collection Desk board & live search (bookings-collection /board and /search) filter
--    archived = false and exclude CLOSED/CANCELLED, ordered by "createdAt" DESC.
create index if not exists idx_projects_open_unarchived_created_at
  on public.projects ("createdAt" desc)
  where archived = false and state not in ('CLOSED', 'CANCELLED');

-- 2. Yearly hidden Gmail thread reads (getHiddenGmailThreads) filter by RLS account email
--    plus hidden_at >= year_start and return (gmail_account_email, gmail_thread_id).
create index if not exists idx_gmail_hidden_threads_account_hidden_at_thread
  on public.gmail_hidden_threads (gmail_account_email, hidden_at, gmail_thread_id);

-- 3. Active print queue parts (global_queue_parts / get_global_queue) exclude COLLECTED
--    and PRINTED historical parts (~98% of rows over time).
create index if not exists idx_parts_open_queue_status
  on public.parts ("projectId")
  where "printStatus" in ('DRAFT', 'VERIFIED', 'READY', 'PRINTING', 'FAILED', 'POST_PROCESSING');

-- 4. Filter active project child tables with = ANY(active_ids) so PostgreSQL uses Bitmap Index
--    Scans when indexes exist (avoiding full-table scans over historical parts, snapshots, and
--    print runs) without regressing to repeated sequential scans if an index is absent.
--    Project only the seven quote snapshot fields consumed by HexForge.
create or replace function public.read_active_project_cache(known_versions jsonb default '{}'::jsonb)
returns table(project_id text, version text, project_data jsonb)
language sql stable security invoker
set search_path = public
as $$
  with active as materialized (
    select * from public.projects
    where state not in ('CLOSED', 'CANCELLED', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED')
  ), part_data as (
    select p."projectId" as id, jsonb_agg(to_jsonb(p) order by p."partNumber", p.id) as rows
    from public.parts p
    where p."projectId" = any(array(select id from active))
    group by p."projectId"
  ), quote_data as (
    select
      q.project_id as id,
      jsonb_agg(
        jsonb_build_object(
          'project_id', q.project_id,
          'snapshot_version', q.snapshot_version,
          'status', q.status,
          'currency', q.currency,
          'total_cost', q.total_cost,
          'generated_at', q.generated_at,
          'line_summary', q.line_summary
        )
        order by q.snapshot_version
      ) as rows
    from public.project_cost_snapshots q
    where q.project_id = any(array(select id from active))
    group by q.project_id
  ), run_data as (
    select r.project_id as id, jsonb_agg(to_jsonb(r) order by r.started_at desc, r.id) as rows
    from public.print_runs r
    where r.project_id = any(array(select id from active))
    group by r.project_id
  ), snapshots as materialized (
    select a.id, jsonb_build_object(
      'project', to_jsonb(a),
      'parts', coalesce(p.rows, '[]'::jsonb),
      'snapshots', coalesce(q.rows, '[]'::jsonb),
      'print_runs', coalesce(r.rows, '[]'::jsonb)
    ) as data
    from active a
    left join part_data p on p.id = a.id
    left join quote_data q on q.id = a.id
    left join run_data r on r.id = a.id
  ), versions as materialized (
    select id, data, md5(data::text) as fingerprint from snapshots
  )
  select id, fingerprint,
    case when known_versions ->> id = fingerprint then null else data end
  from versions order by id;
$$;

revoke all on function public.read_active_project_cache(jsonb) from public, anon;
grant execute on function public.read_active_project_cache(jsonb) to authenticated, service_role;

-- 5. Resolve latest print run per active queue part via indexed LATERAL lookup on
--    idx_print_runs_part_id instead of DISTINCT ON across every historical print_run.
--    Keep security_invoker = true to preserve underlying table RLS.
create or replace view public.global_queue_parts
with (security_invoker = true) as
select
  p.id as project_id,
  p."priorityNumber" as priority_number,
  case
    when p."createdAt" is null or p."createdAt" = '' then timezone('utc'::text, now())
    else p."createdAt"::timestamptz
  end as project_created_at,
  p."studentName" as student_name,
  p."studentNumber" as student_number,
  p.state as project_state,
  prt.id as part_id,
  prt."partNumber" as part_number,
  prt."partName" as part_name,
  prt."printStatus" as part_status,
  prt."printerName" as part_printer_name,
  case
    when prt."printStatus" in ('DRAFT', 'VERIFIED') then 'PENDING_VERIFICATION'
    when prt."printStatus" = 'READY' then 'READY_TO_PRINT'
    when prt."printStatus" = 'PRINTING' then 'ACTIVE_PRINTS'
    when prt."printStatus" in ('FAILED', 'POST_PROCESSING') then 'FAILED_OR_POST_PROCESSING'
    else null
  end as queue_bucket,
  lr.latest_run_id,
  lr.latest_machine_id,
  lr.latest_machine_name,
  lr.latest_started_by,
  lr.latest_started_at,
  lr.latest_ended_by,
  lr.latest_finished_at,
  lr.latest_failed_at,
  lr.latest_failure_reason,
  lr.latest_outcome
from public.parts prt
join public.projects p
  on p.id = prt."projectId"
left join lateral (
  select
    pr.id as latest_run_id,
    pr.machine_id as latest_machine_id,
    pr.machine_name as latest_machine_name,
    pr.started_by as latest_started_by,
    pr.started_at as latest_started_at,
    pr.ended_by as latest_ended_by,
    pr.finished_at as latest_finished_at,
    pr.failed_at as latest_failed_at,
    pr.failure_reason as latest_failure_reason,
    pr.outcome as latest_outcome
  from public.print_runs pr
  where pr.part_id = prt.id
  order by pr.started_at desc, pr.id desc
  limit 1
) lr on true
where p.archived = false
  and p.state <> 'CANCELLED'
  and prt."printStatus" in ('DRAFT', 'VERIFIED', 'READY', 'PRINTING', 'FAILED', 'POST_PROCESSING');
