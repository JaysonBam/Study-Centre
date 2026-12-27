-- Speed up day-based availability/schedule/report reads, bulk group lookups, and RLS profile checks.
create index if not exists idx_bookings_booking_day_room_id
  on public.bookings (booking_day, room_id);

create index if not exists idx_bookings_bulk_booking_id
  on public.bookings (bulk_booking_id)
  where bulk_booking_id is not null;

create index if not exists idx_profiles_id
  on public.profiles (id)
  where id is not null;
