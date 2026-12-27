import { supabase } from './_internal/supabase';

export const getBookingReportPage = async (from: number, to: number, endDate: string, startDate: string) =>
  supabase
    .from('bookings')
    .select(
      'id,room_id,course_id,course_name,start_time,end_time,booking_day,student_numbers,booked_by,bulk_booking_id',
      from === 0 ? { count: 'exact' } : {},
    )
    .gte('booking_day', startDate)
    .lte('booking_day', endDate)
    .range(from, to)
    .order('booking_day', { ascending: true })
    .order('id');
