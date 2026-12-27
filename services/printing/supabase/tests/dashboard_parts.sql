-- Run on a disposable local Printing database before and after the migration.
-- Compare execution time, buffers and the inner parts scan (80 loops).
begin;

insert into public.projects (id, "studentName", "studentNumber", "createdAt", state)
select 'fixture-' || n, 'Fixture', '00000000', '2026-01-01T00:00:00Z',
  case when n <= 3920 then 'CLOSED' else 'IN_PRODUCTION' end::public.project_state
from generate_series(1, 4000) n;

insert into public.parts ("projectId", "partNumber", "partName", "printStatus")
select 'fixture-' || n, k, 'Plate ' || k,
  case when n <= 3920 then 'COLLECTED' when k = 1 then 'PRINTING' else 'READY' end::public.part_status
from generate_series(1, 4000) n cross join generate_series(1, 4) k;

analyze public.projects;
analyze public.parts;

-- Queries
-- Model the embedded parts!parts_projectId_fkey(printStatus) dashboard read.
explain (analyze, buffers)
select p.id, p.state, p."priorityNumber", p."studentName", p."studentNumber",
  p.email, p.course, p.lecturer, p."createdAt", p."printLabel", summary.parts
from public.projects p
left join lateral (
  select json_agg(json_build_object('printStatus', part."printStatus")) as parts
  from public.parts part where part."projectId" = p.id
) summary on true
where p.state not in ('CLOSED', 'CANCELLED', 'READY_FOR_COLLECTION', 'PARTIALLY_COLLECTED');

explain (analyze, buffers)
select * from public.parts where "projectId" = 'fixture-4000';

explain (analyze, buffers)
select * from public.parts where "projectId" = 'fixture-missing';

rollback;
