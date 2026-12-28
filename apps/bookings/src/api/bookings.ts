import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';

export const listScheduleBookings = (bookingDay: string) =>
  apiResult(
    supabase
      .from('bookings')
      .select(`*, courses(id, name, color_hex), borrowed_items`)
      .eq('booking_day', bookingDay),
  );

export const getBookingGroup = (bulkBookingId: string) =>
  apiResult(supabase.from('bookings').select('*').eq('bulk_booking_id', bulkBookingId));

export const listAvailabilityBookings = (bookingDay: string) =>
  apiResult(
    supabase
      .from('bookings')
      .select('id, room_id, start_time, end_time, state, booking_day')
      .eq('booking_day', bookingDay),
  );

export const listConflictSlots = (bookingDay: string) =>
  apiResult(
    supabase.from('bookings').select('id, room_id, start_time, end_time').eq('booking_day', bookingDay),
  );

export async function createBookings(records: Record<string, unknown> | Record<string, unknown>[]) {
  const result = await apiResult(supabase.from('bookings').insert(records).select('id'));
  if (
    !result.error &&
    (result.data?.length !== (Array.isArray(records) ? records.length : 1) ||
      result.data.some((row) => !row.id))
  ) {
    return { data: null, error: { message: 'Booking creation was not confirmed. Refresh the schedule.' } };
  }
  return result;
}

export const updateBookingGroup = (bulkBookingId: string, updates: Record<string, unknown>) =>
  apiResult(supabase.from('bookings').update(updates).eq('bulk_booking_id', bulkBookingId).select('id'));

export const findEarlierBookings = (startTime: string, bookingDay: string, roomId: string | number) =>
  apiResult(
    supabase
      .from('bookings')
      .select('id, start_time, end_time, state')
      .eq('room_id', roomId)
      .eq('booking_day', bookingDay)
      .lt('start_time', startTime)
      .neq('state', 'Ended'),
  );

export const endEarlierBookings = (
  startTime: string,
  bookingDay: string,
  roomId: string | number,
  updates: Record<string, unknown>,
) =>
  apiResult(
    supabase
      .from('bookings')
      .update(updates)
      .eq('room_id', roomId)
      .eq('booking_day', bookingDay)
      .lt('start_time', startTime)
      .neq('state', 'Ended')
      .select('id, end_time'),
  );

async function changeBooking(id: string | number, updates?: Record<string, unknown>) {
  const query = updates ? supabase.from('bookings').update(updates) : supabase.from('bookings').delete();
  const result = await apiResult(query.eq('id', id).select('id').single());
  if (result.error?.code === 'PGRST116' || (!result.error && String(result.data?.id) !== String(id))) {
    return { data: null, error: { message: 'Booking changed or unavailable. Refresh the schedule.' } };
  }
  return result;
}

export const deleteBooking = (id: string | number) => changeBooking(id);
export const updateBooking = (id: string | number, updates: Record<string, unknown>) =>
  changeBooking(id, updates);

export const saveBookingWithReclaim = (parameters: Record<string, unknown>) =>
  apiResult(supabase.rpc('save_booking_with_reclaim', parameters));

export const extendBooking = (parameters: Record<string, unknown>) =>
  apiResult(supabase.rpc('extend_booking', parameters));

export const extendBookingGroup = (parameters: Record<string, unknown>) =>
  apiResult(supabase.rpc('extend_booking_group', parameters));

export const deleteBookingGroup = (bulkBookingId: string) =>
  apiResult(supabase.from('bookings').delete().eq('bulk_booking_id', bulkBookingId).select('id'));

export const searchBookingsForDate = (bookingDay: string) =>
  apiResult(
    supabase
      .from('bookings')
      .select(
        `
        id,
        room_id,
        start_time,
        end_time,
        state,
        student_numbers,
        booked_by,
        booking_day,
        rooms (
          name
        )
      `,
      )
      .eq('booking_day', bookingDay),
  );

export const getBooking = (id: string | number) =>
  apiResult(supabase.from('bookings').select('*').eq('id', id).single());

export const getBookingHandover = (id: string | number) =>
  apiResult(
    supabase
      .from('bookings')
      .select('start_time, end_time, booking_day, borrowed_items, bulk_booking_id, room_id, rooms(name)')
      .eq('id', id)
      .single(),
  );

export function confirmedGroup(
  expected: { id: number | string }[],
  actual: { id: number | string }[] | null,
) {
  if (!expected.length || !actual || actual.length !== expected.length) return false;
  const ids = new Set(actual.map((row) => String(row.id)));
  return ids.size === expected.length && expected.every((row) => ids.has(String(row.id)));
}

export async function updateBookingGroupState(
  bulkBookingId: string,
  bookingId: string,
  updates: Record<string, unknown>,
) {
  const { data: group, error } = await getBookingGroup(bulkBookingId);
  if (error) throw error;
  if (!group?.some((row) => String(row.id) === bookingId)) throw new Error('Booking group changed.');
  const result = await updateBookingGroup(bulkBookingId, updates);
  if (result.error) throw result.error;
  if (!confirmedGroup(group, result.data)) throw new Error('Could not confirm the entire group.');
}

export function subscribeToBookings(date: string, onChange: () => void, onSubscribed?: () => void) {
  const channel = supabase.channel(`bookings_realtime_${date}_${Date.now()}`);
  channel
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, (payload) => {
      if ((payload.new && 'booking_day' in payload.new && payload.new.booking_day === date) || payload.old)
        onChange();
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onSubscribed?.();
    });
  return () => {
    void channel.unsubscribe();
  };
}
