export type CachedTestingClock = {
  enabled: boolean;
  date?: string;
  time?: string;
};

export type CachedOpeningHours = {
  start: string;
  end: string;
};

export function formatLocalDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function sortScheduleRooms<T extends { name: string }>(rooms: T[]): T[] {
  const roomRegex = /^Room\s*(\d+)$/i;
  const numericRooms: Array<{ room: T; num: number }> = [];
  const otherRooms: T[] = [];
  for (const room of rooms) {
    const match = room.name.match(roomRegex);
    if (match?.[1]) {
      numericRooms.push({ room, num: parseInt(match[1], 10) });
    } else {
      otherRooms.push(room);
    }
  }
  numericRooms.sort((a, b) => a.num - b.num);
  otherRooms.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return [...numericRooms.map((item) => item.room), ...otherRooms];
}

export function parseOpeningHoursValue(raw: unknown): CachedOpeningHours {
  const val = raw as { start?: string; open?: string; end?: string; close?: string } | null | undefined;
  return {
    start: val?.start ?? val?.open ?? '06:00',
    end: val?.end ?? val?.close ?? '21:00',
  };
}

export function resolveTestingClockDate(clock: CachedTestingClock | null, fallback = new Date()): Date {
  if (clock?.enabled) {
    const datePart = clock.date ?? formatLocalDay(fallback);
    const timePart = clock.time ?? '00:00';
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm] = timePart.split(':').map(Number);
    if (!Number.isNaN(y) && !Number.isNaN(m) && !Number.isNaN(d)) {
      return new Date(y, (m ?? 1) - 1, d, hh ?? 0, mm ?? 0, 0);
    }
  }
  return fallback;
}

export function createInFlightDeduplicator() {
  const map = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
      const existing = map.get(key) as Promise<T> | undefined;
      if (existing) return existing;
      const promise = fetcher().finally(() => {
        if (map.get(key) === promise) {
          map.delete(key);
        }
      });
      map.set(key, promise);
      return promise;
    },
    get<T>(key: string): Promise<T> | undefined {
      return map.get(key) as Promise<T> | undefined;
    },
    clear() {
      map.clear();
    },
  };
}
