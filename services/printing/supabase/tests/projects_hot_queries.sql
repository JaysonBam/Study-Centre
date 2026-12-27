-- Run on a disposable local Printing database before and after the migration.
-- Compare execution time, buffers, and scan plans for active projects and Gmail lookups.
begin;

insert into public.projects (id, "studentName", "studentNumber", "createdAt", state, "gmailThreadId", "gmailAccountEmail")
select
  'fixture-' || lpad(n::text, 4, '0'),
  'Fixture Student',
  lpad((10000000 + n)::text, 8, '0'),
  case when n > 3850 then '2026-06-01T10:00:00Z' else '2024-05-01T10:00:00Z' end,
  case when n <= 3920 then 'CLOSED' else 'IN_PRODUCTION' end::public.project_state,
  case when n > 3800 then 'thread-' || n else null end,
  case when n > 3800 then 'printing@example.com' else null end
from generate_series(1, 4000) n;

analyze public.projects;

-- Dashboard / active project cache filter.
explain (analyze, buffers)
select id, state, "priorityNumber"
from public.projects
where state not in ('CLOSED', 'CANCELLED', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED');

-- Shared Gmail inbox metadata query.
explain (analyze, buffers)
select id, "priorityNumber", "studentName", "studentNumber", email, "createdAt", "gmailThreadId", "gmailAccountEmail"
from public.projects
where "gmailThreadId" is not null or "createdAt" >= '2025-12-30T22:00:00.000Z'
order by id;

-- Trigger guard preventing linked Gmail threads from being hidden.
explain (analyze, buffers)
select 1
from public.projects
where "gmailThreadId" = 'thread-3990'
  and lower(btrim("gmailAccountEmail")) = 'printing@example.com';

rollback;
