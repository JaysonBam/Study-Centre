import { listScheduleBookings } from './bookings';
import { listCourseChoices } from './courses';
import { listBookableRooms } from './rooms';
import { getScheduleSettings } from './settings';

export interface OpeningHoursValue {
  start: string;
  end: string;
}

export interface TestingClockValue {
  enabled: boolean;
  date?: string;
  time?: string;
}

export interface ScheduleRoom {
  id: string;
  name: string;
  borrowable_items?: string[] | null;
  is_available?: boolean | null;
  dynamic_labels?: string[] | null;
  max_people?: number | null;
  min_people?: number | null;
}

export interface ScheduleCourse {
  id: number | string;
  name: string;
  color_hex?: string | null;
}

export interface ScheduleMeta {
  rooms: ScheduleRoom[];
  courses: ScheduleCourse[];
  openingHours: OpeningHoursValue;
  testingClock: TestingClockValue | null;
  initialDate: Date;
  initialDay: string;
}

export interface ScheduleBootstrapHandle {
  metaPromise: Promise<{ data: ScheduleMeta | null; error: unknown }>;
  bookingsPromise: Promise<{
    date: string;
    data: unknown[] | null;
    error: unknown;
  } | null>;
}

const DEFAULT_HOURS: OpeningHoursValue = { start: '06:00', end: '21:00' };

export function parseOpeningHours(value: unknown): OpeningHoursValue {
  if (!value || typeof value !== 'object') return DEFAULT_HOURS;
  const raw = value as { start?: unknown; end?: unknown; open?: unknown; close?: unknown };
  const start =
    typeof raw.start === 'string' && raw.start
      ? raw.start
      : typeof raw.open === 'string' && raw.open
        ? raw.open
        : DEFAULT_HOURS.start;
  const end =
    typeof raw.end === 'string' && raw.end
      ? raw.end
      : typeof raw.close === 'string' && raw.close
        ? raw.close
        : DEFAULT_HOURS.end;
  return { start, end };
}

export function resolveClockDate(clock: TestingClockValue | null): Date {
  if (clock?.enabled) {
    const datePart = clock.date ?? new Date().toISOString().slice(0, 10);
    const timePart = clock.time ?? '00:00';
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm] = timePart.split(':').map(Number);
    if (!Number.isNaN(y) && !Number.isNaN(m) && !Number.isNaN(d)) {
      return new Date(y, (m ?? 1) - 1, d, Number.isNaN(hh) ? 0 : hh, Number.isNaN(mm) ? 0 : mm, 0);
    }
  }
  return new Date();
}

function formatLocalDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function sortRoomsForSchedule<T extends { name: string }>(rooms: T[]): T[] {
  const roomRegex = /^Room\s*(\d+)$/i;
  const numericRooms = rooms
    .map((room) => ({ room, match: (room.name.match(roomRegex) || [])[1] }))
    .filter((entry): entry is { room: T; match: string } => Boolean(entry.match))
    .map((entry) => ({ room: entry.room, num: parseInt(entry.match, 10) }))
    .sort((a, b) => a.num - b.num)
    .map((entry) => entry.room);
  const otherRooms = rooms
    .filter((room) => !roomRegex.test(room.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return [...numericRooms, ...otherRooms];
}

// Ephemeral in-flight handoff only; never persisted so reloads and revisits always read fresh server state.
let activeBootstrap: ScheduleBootstrapHandle | null = null;
let activeClockPromise: Promise<Date | null> | null = null;
let generation = 0;

function createBootstrapHandle(): ScheduleBootstrapHandle {
  const token = ++generation;
  const roomsPromise = listBookableRooms();
  const coursesPromise = listCourseChoices();
  const settingsPromise = getScheduleSettings();

  const settingsResolved = settingsPromise.then((settingsRes) => {
    let openingHours = DEFAULT_HOURS;
    let testingClock: TestingClockValue | null = null;
    if (!settingsRes.error && Array.isArray(settingsRes.data)) {
      for (const row of settingsRes.data as Array<{ key?: string; value?: unknown }>) {
        if (row.key === 'operation_hours') openingHours = parseOpeningHours(row.value);
        else if (row.key === 'testing_clock') testingClock = (row.value as TestingClockValue) ?? null;
      }
    }
    const initialDate = resolveClockDate(testingClock);
    return {
      error: settingsRes.error,
      openingHours,
      testingClock,
      initialDate,
      initialDay: formatLocalDay(initialDate),
    };
  });

  activeClockPromise = settingsResolved.then((resolved) =>
    token === generation ? resolved.initialDate : null,
  );

  const bookingsPromise = settingsResolved.then(async (resolved) => {
    if (token !== generation || resolved.error) return null;
    const { data, error } = await listScheduleBookings(resolved.initialDay);
    if (token !== generation) return null;
    return { date: resolved.initialDay, data: (data as unknown[] | null) ?? null, error };
  });

  const metaPromise = Promise.all([roomsPromise, coursesPromise, settingsResolved]).then(
    ([roomsRes, coursesRes, resolved]) => {
      if (resolved.error) return { data: null, error: resolved.error };
      if (roomsRes.error) return { data: null, error: roomsRes.error };
      if (coursesRes.error) return { data: null, error: coursesRes.error };
      const rawRooms = (roomsRes.data ?? []) as Array<ScheduleRoom & { id: string | number }>;
      const rooms = sortRoomsForSchedule(
        rawRooms
          .filter((room) => room.is_available !== false)
          .map((room) => ({ ...room, id: String(room.id) })),
      );
      const courses = (coursesRes.data ?? []) as ScheduleCourse[];
      return {
        data: {
          rooms,
          courses,
          openingHours: resolved.openingHours,
          testingClock: resolved.testingClock,
          initialDate: resolved.initialDate,
          initialDay: resolved.initialDay,
        },
        error: null,
      };
    },
  );

  return { metaPromise, bookingsPromise };
}

export function prefetchScheduleBootstrap(): ScheduleBootstrapHandle {
  if (!activeBootstrap) {
    activeBootstrap = createBootstrapHandle();
  }
  return activeBootstrap;
}

export function consumeScheduleBootstrap(): ScheduleBootstrapHandle {
  const handle = activeBootstrap ?? createBootstrapHandle();
  activeBootstrap = null;
  return handle;
}

export function consumeBootstrappedClock(): Promise<Date | null> | null {
  const promise = activeClockPromise;
  activeClockPromise = null;
  return promise;
}

export function clearScheduleBootstrap(): void {
  generation += 1;
  activeBootstrap = null;
  activeClockPromise = null;
}
