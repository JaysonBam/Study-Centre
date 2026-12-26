import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';
import { listBookableRooms } from './rooms';
import { listCourseChoices } from './courses';
import { getOperationHours, getTestingClock } from './settings';
import {
  createInFlightDeduplicator,
  parseOpeningHoursValue,
  resolveTestingClockDate,
  sortScheduleRooms,
  type CachedOpeningHours,
  type CachedTestingClock,
} from './readCacheHelpers';

export type { CachedOpeningHours, CachedTestingClock };
export { resolveTestingClockDate };

export type CachedRoom = {
  id: string;
  name: string;
  borrowable_items?: string[] | null;
  is_available?: boolean | null;
  dynamic_labels?: string[] | null;
  max_people?: number | null;
  min_people?: number | null;
};

export type CachedCourse = {
  id: number | string;
  name: string;
};

export type ScheduleMetaSnapshot = {
  rooms: CachedRoom[];
  courses: CachedCourse[];
  openingHours: CachedOpeningHours;
  testingClock: CachedTestingClock | null;
};

export type CachedBookingRow = {
  id: string | number;
  room_id: string | number;
  booking_day: string;
  start_time: string;
  end_time: string;
  booked_by?: string;
  student_numbers?: string | null;
  course_id?: number | null;
  course_name?: string | null;
  courses?: { id: number; name: string; color_hex?: string } | null;
  state?: 'Active' | 'Reserved' | 'Ended';
  bulk_booking_id?: string | null;
  borrowed_items?: string[] | null;
};

const inFlight = createInFlightDeduplicator();

// Only share reads that are still in progress. Every later visit gets fresh server data.
export function loadScheduleMeta() {
  return inFlight.run('meta', async () => {
    const [roomsRes, coursesRes, settingsRes] = await Promise.all([
      listBookableRooms(),
      listCourseChoices(),
      apiResult(
        supabase.from('settings').select('key, value').in('key', ['operation_hours', 'testing_clock']),
      ),
    ]);

    if (settingsRes.error) return { data: null, error: settingsRes.error };
    if (roomsRes.error) {
      return { data: null, error: roomsRes.error };
    }
    if (coursesRes.error) {
      return { data: null, error: coursesRes.error };
    }

    const rawRooms = (roomsRes.data || []) as Array<CachedRoom & { id: string | number }>;
    const rooms = sortScheduleRooms(
      rawRooms
        .filter((room) => room.is_available !== false)
        .map((room) => ({ ...room, id: String(room.id) })),
    );
    const courses = (coursesRes.data || []) as CachedCourse[];

    let openingHours: CachedOpeningHours = { start: '06:00', end: '21:00' };
    let testingClock: CachedTestingClock | null = null;
    if (!settingsRes.error && Array.isArray(settingsRes.data)) {
      for (const row of settingsRes.data as Array<{ key?: string; value?: unknown }>) {
        if (row.key === 'operation_hours') {
          openingHours = parseOpeningHoursValue(row.value);
        } else if (row.key === 'testing_clock') {
          testingClock = (row.value as CachedTestingClock) ?? null;
        }
      }
    }

    const snapshot: ScheduleMetaSnapshot = {
      rooms,
      courses,
      openingHours,
      testingClock,
    };

    return { data: snapshot, error: null };
  });
}

export function getCoalescedTestingClock(): Promise<CachedTestingClock | null> {
  const pending = inFlight.get<Awaited<ReturnType<typeof loadScheduleMeta>>>('meta');
  if (pending) return pending.then((result) => result.data?.testingClock ?? null);
  return inFlight.run('setting:testing_clock', async () => {
    const { data, error } = await getTestingClock();
    if (error) console.warn('getTestingClock error', error);
    return (data?.value as CachedTestingClock) ?? null;
  });
}

export function getCoalescedOperationHours(): Promise<CachedOpeningHours> {
  return inFlight.run('setting:operation_hours', async () => {
    const { data } = await getOperationHours();
    return parseOpeningHoursValue(data?.value);
  });
}

export function clearReadCache() {
  inFlight.clear();
}
