import type { ConfirmedSchedulePatch, GridBookingRow } from '../types';

export function applyConfirmedSchedulePatch(
  current: GridBookingRow[],
  currentDate: string,
  patch: ConfirmedSchedulePatch,
): GridBookingRow[] {
  const removeSet = new Set<string>();
  if (patch.date === currentDate && patch.removeIds?.length) {
    for (const id of patch.removeIds) removeSet.add(id);
  }
  if (patch.previousDate === currentDate && patch.previousDate !== patch.date && patch.upsert?.length) {
    for (const row of patch.upsert) removeSet.add(row.id);
  }

  let next = removeSet.size > 0 ? current.filter((row) => !removeSet.has(row.id)) : current;

  if (patch.date !== currentDate) return next;

  if (patch.markEndedIds?.length) {
    const endedSet = new Set(patch.markEndedIds);
    next = next.map((row) => (endedSet.has(row.id) ? { ...row, state: 'Ended' as const } : row));
  }

  if (patch.updateFields?.length) {
    const updatesById = new Map(patch.updateFields.map((item) => [item.id, item]));
    next = next.map((row) => {
      const update = updatesById.get(row.id);
      if (!update) return row;
      return {
        ...row,
        ...(update.state !== undefined ? { state: update.state } : {}),
        ...(update.end_time !== undefined ? { end_time: update.end_time } : {}),
      };
    });
  }

  if (patch.upsert?.length) {
    const upsertById = new Map(patch.upsert.map((row) => [row.id, row]));
    const overlapsConfirmed = (row: GridBookingRow) =>
      patch.upsert!.some(
        (confirmed) =>
          confirmed.room_id === row.room_id &&
          row.start_time < confirmed.end_time &&
          row.end_time > confirmed.start_time,
      );
    const seen = new Set<string>();
    const updated: GridBookingRow[] = [];
    for (const row of next) {
      const replacement = upsertById.get(row.id);
      if (replacement) {
        seen.add(row.id);
        updated.push(replacement);
        continue;
      }
      // Postgres exclusion constraints guarantee no other row still occupies a confirmed room/time slot.
      if (overlapsConfirmed(row)) continue;
      updated.push(row);
    }
    for (const row of patch.upsert) {
      if (!seen.has(row.id)) updated.push(row);
    }
    next = updated;
  }

  return next;
}
