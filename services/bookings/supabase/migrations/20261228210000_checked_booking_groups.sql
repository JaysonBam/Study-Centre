-- Compare the rows shown at confirmation under the same locks as the write.
create function public.change_booking_group(
  p_group text, p_expected jsonb, p_action text, p_changes jsonb
) returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_current jsonb;
  v_expected jsonb;
  v_ids integer[];
  v_count integer;
begin
  if not public.check_user_has_access() then
    raise exception 'Access expired or inactive.' using errcode = '42501';
  end if;

  select jsonb_agg(to_jsonb(b) order by b.id), array_agg(b.id order by b.id)
    into v_current, v_ids
  from (
    -- A null group targets just the displayed booking, including "This Only" on a group.
    select * from public.bookings
    where bulk_booking_id = p_group
       or (p_group is null and id = (p_expected->0->>'id')::integer)
    order by id for update
  ) b;
  select jsonb_agg(row_data order by (row_data->>'id')::integer)
    into v_expected from jsonb_array_elements(p_expected) row_data;
  if v_current is null or v_current is distinct from v_expected then
    if p_group is null then raise exception 'Booking changed. Reopen it before trying again.'; end if;
    raise exception 'Booking group changed. Reopen the booking before trying again.';
  end if;

  if p_action = 'delete' then
    delete from public.bookings where id = any(v_ids);
    get diagnostics v_count = row_count;
  elsif p_action = 'update' then
    update public.bookings b set
      (room_id, borrowed_items, booking_day, start_time, end_time, state, course_id, course_name, booked_by, student_numbers) =
      (select r.room_id, r.borrowed_items, r.booking_day, r.start_time, r.end_time, r.state, r.course_id, r.course_name, r.booked_by, r.student_numbers
       from jsonb_populate_record(b, p_changes) r)
    where b.id = any(v_ids);
    get diagnostics v_count = row_count;
  elsif p_action = 'extend' and p_group is not null then
    v_count := public.extend_booking_group(
      p_group, p_changes->>'p_new_bulk_booking_id', (p_changes->>'p_end_time')::time,
      (p_changes->>'p_extended_end_time')::time, p_changes->>'p_booked_by',
      (p_changes->>'p_course_id')::integer, p_changes->>'p_course_name', p_changes->>'p_student_numbers'
    );
  else
    raise exception 'Unknown booking group operation.';
  end if;

  if v_count is distinct from cardinality(v_ids) then
    if p_group is null then raise exception 'Booking changed. Reopen it before trying again.'; end if;
    raise exception 'Booking group changed. Reopen the booking before trying again.';
  end if;
  return (select jsonb_agg(jsonb_build_object('id', id)) from unnest(v_ids) id);
end;
$$;

revoke all on function public.change_booking_group(text, jsonb, text, jsonb) from public;
grant execute on function public.change_booking_group(text, jsonb, text, jsonb) to authenticated;
