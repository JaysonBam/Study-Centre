import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInFlightDeduplicator,
  parseOpeningHoursValue,
  resolveTestingClockDate,
  sortScheduleRooms,
} from './readCacheHelpers';

test('sortScheduleRooms orders numeric Room N entries numerically before other rooms', () => {
  const input = [
    { name: 'Room 10' },
    { name: 'Boardroom B' },
    { name: 'Room 2' },
    { name: 'Room 1' },
    { name: 'Alpha' },
  ];
  assert.deepEqual(
    sortScheduleRooms(input).map((r) => r.name),
    ['Room 1', 'Room 2', 'Room 10', 'Alpha', 'Boardroom B'],
  );
});

test('parseOpeningHoursValue supports start/end, open/close, and defaults', () => {
  assert.deepEqual(parseOpeningHoursValue({ start: '07:00', end: '20:00' }), {
    start: '07:00',
    end: '20:00',
  });
  assert.deepEqual(parseOpeningHoursValue({ open: '08:00', close: '18:00' }), {
    start: '08:00',
    end: '18:00',
  });
  assert.deepEqual(parseOpeningHoursValue(null), { start: '06:00', end: '21:00' });
});

test('resolveTestingClockDate returns testing timestamp when enabled and fallback when disabled', () => {
  const fallback = new Date(2026, 0, 15, 9, 30, 0);
  const enabled = resolveTestingClockDate({ enabled: true, date: '2026-10-02', time: '14:15' }, fallback);
  assert.equal(enabled.getFullYear(), 2026);
  assert.equal(enabled.getMonth(), 9);
  assert.equal(enabled.getDate(), 2);
  assert.equal(enabled.getHours(), 14);
  assert.equal(enabled.getMinutes(), 15);

  const disabled = resolveTestingClockDate({ enabled: false, date: '2026-10-02', time: '14:15' }, fallback);
  assert.equal(disabled, fallback);
});

test('createInFlightDeduplicator coalesces concurrent calls and clears after settlement', async () => {
  const deduper = createInFlightDeduplicator();
  let calls = 0;
  let release!: (value: string) => void;
  const fetcher = () => {
    calls += 1;
    return new Promise<string>((resolve) => {
      release = resolve;
    });
  };

  const first = deduper.run('key-1', fetcher);
  const second = deduper.run('key-1', fetcher);
  assert.equal(first, second);
  assert.equal(calls, 1);

  release('ok');
  assert.deepEqual(await Promise.all([first, second]), ['ok', 'ok']);

  const third = deduper.run('key-1', async () => {
    calls += 1;
    return 'fresh';
  });
  assert.equal(await third, 'fresh');
  assert.equal(calls, 2);
});
