-- Run on a disposable local Bookings database before and after the migration.
-- Compare execution time, buffers, and scan plans for availability, schedule, and group lookups.
begin;

insert into public.rooms (name, max_people, min_people, is_available)
select 'Fixture Room ' || n, 6, case when n <= 8 then 2 when n <= 16 then 4 else 6 end, true
from generate_series(1, 20) n;

insert into public.courses (name, color_hex)
select 'Fixture Course ' || n, '#336699'
from generate_series(1, 10) n;

insert into public.bookings (room_id, course_id, booking_day, start_time, end_time, booked_by, bulk_booking_id, state)
select
  r.id,
  c.id,
  date '2026-01-01' + d,
  time '08:00' + (s * interval '2 hours'),
  time '09:00' + (s * interval '2 hours'),
  'fixture@example.com',
  case when s = 0 and r.rn <= 3 then 'fixture-bulk-' || d else null end,
  'Reserved'
from generate_series(0, 199) d
cross join (
  select id, row_number() over (order by id) as rn
  from public.rooms
  where name like 'Fixture Room %'
) r
cross join lateral (
  select id
  from public.courses
  where name = 'Fixture Course ' || (((d + r.rn) % 10) + 1)
  limit 1
) c
cross join generate_series(0, 3) s;

analyze public.bookings;

-- Public availability (slots-available-) day + room query.
explain (analyze, buffers)
select room_id, start_time, end_time, state
from public.bookings
where booking_day = '2026-06-15'
  and room_id in (select id from public.rooms where name like 'Fixture Room %');

-- Staff daily schedule load.
explain (analyze, buffers)
select *
from public.bookings
where booking_day = '2026-06-15';

-- Bulk booking group lookup.
explain (analyze, buffers)
select *
from public.bookings
where bulk_booking_id = 'fixture-bulk-150';

rollback;
