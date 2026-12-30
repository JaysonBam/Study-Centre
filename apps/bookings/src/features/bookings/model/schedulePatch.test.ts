import assert from 'node:assert/strict';
import test from 'node:test';
import { applyConfirmedSchedulePatch } from './schedulePatch.ts';
import type { GridBookingRow } from '../types.ts';

const row = (id: string, overrides: Partial<GridBookingRow> = {}): GridBookingRow => ({
  id,
  room_id: '1',
  booking_day: '2026-12-15',
  start_time: '2026-12-15T10:00:00',
  end_time: '2026-12-15T11:00:00',
  booked_by: 'Staff A',
  state: 'Reserved',
  ...overrides,
});

test('confirmed create appends a booking only on its matching day', () => {
  const created = row('10', { start_time: '2026-12-15T15:00:00', end_time: '2026-12-15T15:30:00' });
  const sameDay = applyConfirmedSchedulePatch([row('1')], '2026-12-15', {
    seq: 1,
    date: '2026-12-15',
    upsert: [created],
  });
  assert.deepEqual(
    sameDay.map((b) => b.id),
    ['1', '10'],
  );

  const otherDay = applyConfirmedSchedulePatch([row('1')], '2026-12-16', {
    seq: 1,
    date: '2026-12-15',
    upsert: [created],
  });
  assert.deepEqual(
    otherDay.map((b) => b.id),
    ['1'],
  );
});

test('confirmed update moving a booking to another day removes it from the previous day', () => {
  const moved = row('5', {
    booking_day: '2026-12-16',
    start_time: '2026-12-16T10:00:00',
    end_time: '2026-12-16T11:00:00',
  });
  const oldDay = applyConfirmedSchedulePatch([row('1'), row('5')], '2026-12-15', {
    seq: 2,
    date: '2026-12-16',
    previousDate: '2026-12-15',
    upsert: [moved],
  });
  assert.deepEqual(
    oldDay.map((b) => b.id),
    ['1'],
  );

  const newDay = applyConfirmedSchedulePatch([], '2026-12-16', {
    seq: 2,
    date: '2026-12-16',
    previousDate: '2026-12-15',
    upsert: [moved],
  });
  assert.deepEqual(
    newDay.map((b) => b.id),
    ['5'],
  );
});

test('confirmed extend ends the original segment, adds the extension, and removes reclaimed rows', () => {
  const initial = [
    row('2', { state: 'Active', start_time: '2026-12-15T10:00:00', end_time: '2026-12-15T10:30:00' }),
    row('3', { state: 'Reserved', start_time: '2026-12-15T10:30:00', end_time: '2026-12-15T11:00:00' }),
  ];
  const next = applyConfirmedSchedulePatch(initial, '2026-12-15', {
    seq: 3,
    date: '2026-12-15',
    removeIds: ['3'],
    upsert: [
      row('2', { state: 'Ended', start_time: '2026-12-15T10:00:00', end_time: '2026-12-15T10:30:00' }),
      row('99', { state: 'Active', start_time: '2026-12-15T10:30:00', end_time: '2026-12-15T11:00:00' }),
    ],
  });
  assert.deepEqual(
    next.map((b) => ({ id: b.id, state: b.state, end: b.end_time })),
    [
      { id: '2', state: 'Ended', end: '2026-12-15T10:30:00' },
      { id: '99', state: 'Active', end: '2026-12-15T11:00:00' },
    ],
  );
});

test('confirmed auto-end and quick-action field updates preserve untouched bookings', () => {
  const initial = [
    row('1', { state: 'Active' }),
    row('2', { state: 'Reserved' }),
    row('3', { state: 'Active' }),
  ];
  const next = applyConfirmedSchedulePatch(initial, '2026-12-15', {
    seq: 4,
    date: '2026-12-15',
    markEndedIds: ['1'],
    updateFields: [{ id: '2', state: 'Active', end_time: '2026-12-15T10:30:00' }],
  });
  assert.equal(next[0].state, 'Ended');
  assert.equal(next[1].state, 'Active');
  assert.equal(next[1].end_time, '2026-12-15T10:30:00');
  assert.equal(next[2].state, 'Active');
});

test('confirmed reclaim replacement clears stale same-room overlap while preserving adjacent and other-room bookings', () => {
  const initial = [
    row('1', { room_id: '1', start_time: '2026-12-15T09:00:00', end_time: '2026-12-15T10:00:00' }),
    row('2', { room_id: '1', start_time: '2026-12-15T10:00:00', end_time: '2026-12-15T11:00:00' }),
    row('3', { room_id: '2', start_time: '2026-12-15T10:00:00', end_time: '2026-12-15T11:00:00' }),
  ];
  const next = applyConfirmedSchedulePatch(initial, '2026-12-15', {
    seq: 5,
    date: '2026-12-15',
    upsert: [
      row('42', {
        room_id: '1',
        start_time: '2026-12-15T10:30:00',
        end_time: '2026-12-15T11:00:00',
        booked_by: 'Confirmed replacement',
      }),
    ],
  });
  assert.deepEqual(
    next.map((b) => b.id),
    ['1', '3', '42'],
  );
});
