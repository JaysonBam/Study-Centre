-- Run on a disposable local Printing database before and after
-- 20261228120000_optimize_printing_hot_queries.sql.
-- Compare execution time, buffers, and scan plans for Collection Desk board/search,
-- yearly hidden Gmail threads, active project cache validation, and the global queue.
begin;

insert into public.projects (
  id, "priorityNumber", "studentName", "studentNumber", email, course, lecturer,
  state, archived, "printLabel", "receiptNumber", "needsPayment", "moduleOrLecturerPays",
  "createdAt"
)
select
  'F' || lpad(n::text, 5, '0'),
  n,
  case when n in (9880, 9970) then 'Fixture Target' else 'Fixture Student ' || n end,
  lpad((10000000 + n)::text, 8, '0'),
  'fixture-' || n || '@example.com',
  'MPR 310',
  'Fixture Lecturer',
  (case
    when n <= 9800 then 'CLOSED'
    when n <= 9880 then 'READY_FOR_COLLECTION'
    when n <= 9920 then 'PARTIALLY_COLLECTED'
    when n <= 9960 then 'IN_PRODUCTION'
    else 'QUOTE'
  end)::public.project_state,
  (n <= 6000),
  case when n > 9800 then 'B' || (n - 9800) else null end,
  case when n <= 9900 then 'RCP-' || n else null end,
  true,
  false,
  to_char(timestamptz '2022-01-01T00:00:00Z' + (n * interval '1 hour'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
from generate_series(1, 10000) n;

insert into public.parts ("projectId", "partNumber", "partName", "printStatus", "primaryEstimatedWeight")
select
  'F' || lpad(n::text, 5, '0'),
  k,
  'Plate ' || k,
  (case
    when n <= 9800 then 'COLLECTED'
    when n <= 9920 then 'PRINTED'
    when n <= 9960 then (case when k = 1 then 'PRINTING' else 'READY' end)
    else 'DRAFT'
  end)::public.part_status,
  45.5
from generate_series(1, 10000) n
cross join generate_series(1, 2) k;

insert into public.project_cost_snapshots (
  project_id, snapshot_version, status, total_cost, generated_by_technician, line_summary
)
select
  'F' || lpad(n::text, 5, '0'),
  v,
  case when v = 2 then 'ISSUED' else 'SUPERSEDED' end,
  120.00,
  'Fixture Technician',
  '[{"part_number":1,"total_cost":120}]'::jsonb
from generate_series(1, 10000) n
cross join generate_series(1, 2) v;

insert into public.print_runs (part_id, project_id, machine_name, started_by, started_at, outcome)
select
  p.id,
  p."projectId",
  'Fixture Printer',
  'Fixture Technician',
  timestamptz '2024-01-01T00:00:00Z' + (row_number() over () * interval '1 minute'),
  'PRINTED'
from public.parts p;

alter table public.gmail_hidden_threads disable trigger check_hidden_gmail_thread;
insert into public.gmail_hidden_threads (gmail_account_email, gmail_thread_id, hidden_by_email, hidden_at)
select
  'fixture-staff@example.com',
  'fixture-thread-' || lpad(n::text, 5, '0'),
  'fixture-staff@example.com',
  case
    when n <= 9800 then timestamptz '2022-01-01T00:00:00Z' + (n * interval '2 hours')
    else timestamptz '2026-02-01T00:00:00Z' + ((n - 9800) * interval '1 hour')
  end
from generate_series(1, 10000) n;
alter table public.gmail_hidden_threads enable trigger check_hidden_gmail_thread;

analyze public.projects;
analyze public.parts;
analyze public.project_cost_snapshots;
analyze public.print_runs;
analyze public.gmail_hidden_threads;

-- Collection Desk /board query.
explain (analyze, buffers)
select id, "priorityNumber", "studentName", "studentNumber", email, course, lecturer, state,
  "printLabel", "receiptNumber", "needsPayment", "moduleOrLecturerPays",
  "paymentOverrideNote", "createdAt"
from public.projects
where archived = false
  and state in ('IN_PRODUCTION', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED')
order by "createdAt" desc;

-- Collection Desk /search query.
explain (analyze, buffers)
select id, "priorityNumber", "studentName", "studentNumber", email, course, lecturer, state,
  "printLabel", "receiptNumber", "needsPayment", "moduleOrLecturerPays",
  "paymentOverrideNote", "createdAt"
from public.projects
where archived = false
  and state not in ('CLOSED', 'CANCELLED')
  and (
    id ilike '%target%'
    or "studentName" ilike '%target%'
    or "studentNumber" ilike '%target%'
    or "printLabel" ilike '%target%'
  )
order by "createdAt" desc
limit 25;

-- Active project read cache validation RPC.
explain (analyze, buffers)
select * from public.read_active_project_cache('{}'::jsonb);

-- Global print queue RPC.
explain (analyze, buffers)
select * from public.get_global_queue();

-- Yearly hidden Gmail threads read under RLS.
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000099","email":"fixture-staff@example.com","role":"authenticated"}',
  true
);
explain (analyze, buffers)
select gmail_thread_id, gmail_account_email
from public.gmail_hidden_threads
where hidden_at >= '2026-01-01T00:00:00Z'
order by gmail_thread_id
limit 1000 offset 0;

rollback;
