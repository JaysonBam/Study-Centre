-- Atomic booking reclaim + save and atomic single/group booking extensions.
-- All functions run as SECURITY INVOKER with explicit unexpired access checks
-- so existing RLS policies, triggers, and exclusion constraints stay enforced.

create or replace function public.save_booking_with_reclaim(
  p_booking_id integer,
  p_room_id integer,
  p_course_id integer,
  p_course_name text,
  p_booking_day date,
  p_start_time time,
  p_end_time time,
  p_student_numbers text,
  p_borrowed_items text[],
  p_booked_by text,
  p_state text,
  p_reclaim_ids integer[],
  p_reclaim_now timestamp,
  p_expected jsonb default null
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_booking_id integer;
begin
  if not public.check_user_has_access() then
    raise exception 'Access expired or inactive. Contact Access Control staff.' using errcode = '42501';
  end if;

  if p_end_time <= p_start_time then
    raise exception 'Invalid booking time.' using errcode = '23514';
  end if;

  if p_reclaim_ids is not null and cardinality(p_reclaim_ids) > 0 then
    if p_reclaim_now is null or p_booking_day <> p_reclaim_now::date then
      raise exception 'Late reservations can only be reclaimed on the current day.' using errcode = '23P01';
    end if;

    delete from public.bookings
    where id = any(p_reclaim_ids)
      and (p_booking_id is null or id <> p_booking_id)
      and state = 'Reserved'
      and room_id = p_room_id
      and booking_day = p_booking_day
      and (booking_day + start_time) + interval '10 minutes' < p_reclaim_now
      and tsrange((booking_day + start_time), (booking_day + end_time))
          && tsrange((p_booking_day + p_start_time), (p_booking_day + p_end_time));
  end if;

  if p_booking_id is null then
    insert into public.bookings (
      room_id, course_id, course_name, booking_day, start_time, end_time,
      student_numbers, borrowed_items, booked_by, state
    )
    values (
      p_room_id, p_course_id, p_course_name, p_booking_day, p_start_time, p_end_time,
      p_student_numbers, coalesce(p_borrowed_items, '{}'::text[]), p_booked_by, p_state
    )
    returning id into v_booking_id;
  else
    update public.bookings
    set room_id = p_room_id,
        course_id = p_course_id,
        course_name = p_course_name,
        booking_day = p_booking_day,
        start_time = p_start_time,
        end_time = p_end_time,
        student_numbers = p_student_numbers,
        borrowed_items = coalesce(p_borrowed_items, '{}'::text[]),
        booked_by = p_booked_by,
        state = p_state
    where id = p_booking_id and to_jsonb(bookings) = p_expected
    returning id into v_booking_id;

    if not found then
      raise exception 'Booking changed. Reopen it before trying again.' using errcode = 'P0002';
    end if;
  end if;

  return v_booking_id;
end;
$$;
revoke all on function public.save_booking_with_reclaim(
  integer, integer, integer, text, date, time, time, text, text[], text, text, integer[], timestamp, jsonb
) from public;
grant execute on function public.save_booking_with_reclaim(
  integer, integer, integer, text, date, time, time, text, text[], text, text, integer[], timestamp, jsonb
) to authenticated;

create or replace function public.extend_booking(
  p_booking_id integer,
  p_room_id integer,
  p_course_id integer,
  p_course_name text,
  p_booking_day date,
  p_start_time time,
  p_end_time time,
  p_extended_end_time time,
  p_student_numbers text,
  p_borrowed_items text[],
  p_booked_by text,
  p_expected jsonb,
  p_reclaim_ids integer[] default null,
  p_reclaim_now timestamp default null
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_new_id integer;
begin
  if not public.check_user_has_access() then
    raise exception 'Access expired or inactive. Contact Access Control staff.' using errcode = '42501';
  end if;

  if p_end_time <= p_start_time or p_extended_end_time <= p_end_time then
    raise exception 'Invalid booking time.' using errcode = '23514';
  end if;

  if p_reclaim_ids is not null and cardinality(p_reclaim_ids) > 0 then
    if p_reclaim_now is null or p_booking_day <> p_reclaim_now::date then
      raise exception 'Late reservations can only be reclaimed on the current day.' using errcode = '23P01';
    end if;

    delete from public.bookings
    where id = any(p_reclaim_ids)
      and id <> p_booking_id
      and state = 'Reserved'
      and room_id = p_room_id
      and booking_day = p_booking_day
      and (booking_day + start_time) + interval '10 minutes' < p_reclaim_now
      and tsrange((booking_day + start_time), (booking_day + end_time))
          && tsrange((p_booking_day + p_start_time), (p_booking_day + p_extended_end_time));
  end if;

  update public.bookings
  set room_id = p_room_id,
      course_id = p_course_id,
      course_name = p_course_name,
      booking_day = p_booking_day,
      start_time = p_start_time,
      end_time = p_end_time,
      student_numbers = p_student_numbers,
      borrowed_items = coalesce(p_borrowed_items, '{}'::text[]),
      booked_by = p_booked_by,
      state = 'Ended'
  where id = p_booking_id
    and to_jsonb(bookings) = p_expected;

  if not found then
    raise exception 'Booking changed or no longer exists. Reopen it before extending.' using errcode = 'P0002';
  end if;

  insert into public.bookings (
    room_id, course_id, course_name, booking_day, start_time, end_time,
    student_numbers, borrowed_items, booked_by, state
  )
  values (
    p_room_id, p_course_id, p_course_name, p_booking_day, p_end_time, p_extended_end_time,
    p_student_numbers, coalesce(p_borrowed_items, '{}'::text[]), p_booked_by, 'Active'
  )
  returning id into v_new_id;

  return v_new_id;
end;
$$;
revoke all on function public.extend_booking(
  integer, integer, integer, text, date, time, time, time, text, text[], text, jsonb, integer[], timestamp
) from public;
grant execute on function public.extend_booking(
  integer, integer, integer, text, date, time, time, time, text, text[], text, jsonb, integer[], timestamp
) to authenticated;

create or replace function public.extend_booking_group(
  p_bulk_booking_id text,
  p_new_bulk_booking_id text,
  p_end_time time,
  p_extended_end_time time,
  p_booked_by text,
  p_course_id integer,
  p_course_name text,
  p_student_numbers text
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_base_parts text[];
  v_row_parts text[];
  v_next_students text;
  v_row record;
begin
  if not public.check_user_has_access() then
    raise exception 'Access expired or inactive. Contact Access Control staff.' using errcode = '42501';
  end if;

  if p_extended_end_time <= p_end_time then
    raise exception 'Invalid booking time.' using errcode = '23514';
  end if;

  if p_student_numbers is not null and p_student_numbers like 'bulk booking -%' then
    v_base_parts := string_to_array(p_student_numbers, ' - ');
  end if;

  for v_row in
    select *
    from public.bookings
    where bulk_booking_id = p_bulk_booking_id
    order by id
    for update
  loop
    update public.bookings
    set state = 'Ended',
        end_time = p_end_time
    where id = v_row.id;

    v_next_students := v_row.student_numbers;
    if v_base_parts is not null and array_length(v_base_parts, 1) = 3 then
      v_next_students := 'bulk booking - ' || p_new_bulk_booking_id || ' - ' || v_base_parts[3];
    elsif v_row.student_numbers is not null and v_row.student_numbers like 'bulk booking -%' then
      v_row_parts := string_to_array(v_row.student_numbers, ' - ');
      if array_length(v_row_parts, 1) = 3 then
        v_next_students := 'bulk booking - ' || p_new_bulk_booking_id || ' - ' || v_row_parts[3];
      end if;
    end if;

    insert into public.bookings (
      room_id, course_id, course_name, booking_day, start_time, end_time,
      student_numbers, borrowed_items, booked_by, bulk_booking_id, state
    )
    values (
      v_row.room_id, p_course_id, p_course_name, v_row.booking_day, p_end_time, p_extended_end_time,
      v_next_students, v_row.borrowed_items, p_booked_by, p_new_bulk_booking_id, 'Active'
    );

    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'This group no longer exists. Reopen the booking.' using errcode = 'P0002';
  end if;

  return v_count;
end;
$$;
revoke all on function public.extend_booking_group(
  text, text, time, time, text, integer, text, text
) from public;
grant execute on function public.extend_booking_group(
  text, text, time, time, text, integer, text, text
) to authenticated;
