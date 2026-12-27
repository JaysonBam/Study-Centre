import { subscribeToBookings, listScheduleBookings } from '@/api/bookings';
import { getOperationHours } from '@/api/settings';
import { listRooms } from '@/api/rooms';
import { sortRoomsForSchedule } from '@/api/scheduleBootstrap';
import React, { useMemo, useEffect, useState, useCallback, useRef } from 'react';
import { format, addMinutes } from 'date-fns';
import BookingCell from './BookingCell';
import { getBookingSoftState } from '../model/helpers';
import { applyConfirmedSchedulePatch } from '../model/schedulePatch';
import type { ConfirmedSchedulePatch, GridBookingRow } from '../types';
import { useNow } from '../context/NowContext';
import { CircularProgress, Box, Table, TableBody, TableRow, TableHead } from '@mui/material';
import { StyledTableContainer, StyledHeaderCell, StyledCornerCell, StyledTimeCell } from './styles';

interface Room {
  id: string;
  name: string;
  dynamic_labels?: string[] | null;
}

interface BookingGridProps {
  selectedDate: Date;
  rooms?: Room[];
  bookings?: GridBookingRow[];
  openingHours?: { start: string; end: string };
  scheduleReady?: boolean;
  initialBookingsPending?: boolean;
  initialBookings?: { date: string; rows: GridBookingRow[] } | null;
  onCellClick: (roomId: string, timeSlotIso: string) => void;
  onBookingClick: (bookingId: string) => void;
  onQuickAction?: (bookingId: string, action: 'activate' | 'end', source?: 'quick' | 'double_tap') => void;
  onStatusCountsChange?: (late: number, overdue: number) => void;
  onBookingsChange?: (bookings: GridBookingRow[]) => void;
  highlightedBookingId?: string | null;
  confirmedPatch?: ConfirmedSchedulePatch | null;
  refreshTrigger?: number;
  showToast?: (title: string, description: string, severity?: 'success' | 'error' | 'info') => void;
}

const defaultRooms: Room[] = [
  { id: 'r1', name: 'Room 1' },
  { id: 'r2', name: 'Room 2' },
  { id: 'r3', name: 'Room 3' },
];

export function mapScheduleBookingRows(rows: unknown[]): GridBookingRow[] {
  return rows.map((raw) => {
    const b = raw as Record<string, unknown>;
    const bookingDay = String(b.booking_day ?? '');
    const startRaw = String(b.start_time ?? '');
    const endRaw = String(b.end_time ?? '');
    const startIso = startRaw.includes('T') ? startRaw : `${bookingDay}T${startRaw.slice(0, 8)}`;
    const endIso = endRaw.includes('T') ? endRaw : `${bookingDay}T${endRaw.slice(0, 8)}`;
    return {
      id: String(b.id),
      room_id: String(b.room_id),
      booking_day: bookingDay,
      start_time: startIso,
      end_time: endIso,
      booked_by: typeof b.booked_by === 'string' ? b.booked_by : undefined,
      student_numbers: typeof b.student_numbers === 'string' ? b.student_numbers : null,
      course_id: typeof b.course_id === 'number' ? b.course_id : null,
      course_name: typeof b.course_name === 'string' ? b.course_name : null,
      course: (b.courses as GridBookingRow['course']) ?? null,
      state: b.state as GridBookingRow['state'],
      borrowed_items: Array.isArray(b.borrowed_items) ? (b.borrowed_items as string[]) : [],
    };
  });
}

type CellSlotEntry = { booking: GridBookingRow; isStart: boolean };

export const BookingGrid: React.FC<BookingGridProps> = ({
  selectedDate,
  rooms: roomsProp,
  bookings: bookingsProp,
  openingHours: openingHoursProp,
  scheduleReady = true,
  initialBookingsPending = false,
  initialBookings = null,
  onCellClick,
  onBookingClick,
  onQuickAction,
  onStatusCountsChange,
  onBookingsChange,
  highlightedBookingId,
  confirmedPatch = null,
  refreshTrigger = 0,
  showToast = () => {},
}) => {
  const dateStr = format(selectedDate, 'yyyy-MM-dd');
  const [rooms, setRooms] = useState<Room[]>(roomsProp && roomsProp.length > 0 ? roomsProp : defaultRooms);
  const [openingHours, setOpeningHours] = useState<{ start: string; end: string }>(
    openingHoursProp ?? { start: '06:00', end: '21:00' },
  );
  const [loading, setLoading] = useState(true);
  const [bookings, setBookings] = useState<GridBookingRow[]>([]);
  const [appliedPatchSeq, setAppliedPatchSeq] = useState(0);
  const { currentTime } = useNow();

  const fetchSeqRef = useRef(0);
  const consumedInitialDayRef = useRef<string | null>(null);
  const needsInitialReconcileRef = useRef<string | null>(null);
  const subscribedDayRef = useRef<string | null>(null);
  const headerCellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());

  // Apply server-confirmed mutations before paint so the dialog closes and the grid updates in one frame.
  if (confirmedPatch && confirmedPatch.seq !== appliedPatchSeq) {
    setAppliedPatchSeq(confirmedPatch.seq);
    setBookings((current) => applyConfirmedSchedulePatch(current, dateStr, confirmedPatch));
  }
  const timeCellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const activeHoverRef = useRef<{
    roomEl: HTMLTableCellElement | null;
    timeEl: HTMLTableCellElement | null;
  }>({ roomEl: null, timeEl: null });

  const handleCellHover = useCallback((roomId: string | null, slotIso: string | null) => {
    const prev = activeHoverRef.current;
    const nextRoomEl = roomId ? (headerCellRefs.current.get(roomId) ?? null) : null;
    const nextTimeEl = slotIso ? (timeCellRefs.current.get(slotIso) ?? null) : null;
    if (prev.roomEl && prev.roomEl !== nextRoomEl) prev.roomEl.removeAttribute('data-hovered');
    if (prev.timeEl && prev.timeEl !== nextTimeEl) prev.timeEl.removeAttribute('data-hovered');
    if (nextRoomEl && nextRoomEl !== prev.roomEl) nextRoomEl.setAttribute('data-hovered', 'true');
    if (nextTimeEl && nextTimeEl !== prev.timeEl) nextTimeEl.setAttribute('data-hovered', 'true');
    activeHoverRef.current = { roomEl: nextRoomEl, timeEl: nextTimeEl };
  }, []);

  useEffect(() => {
    if (roomsProp && roomsProp.length > 0) setRooms(roomsProp);
  }, [roomsProp]);

  useEffect(() => {
    if (openingHoursProp) setOpeningHours(openingHoursProp);
  }, [openingHoursProp]);

  useEffect(() => {
    if (!scheduleReady) return;
    if (roomsProp && roomsProp.length > 0 && openingHoursProp) return;
    let active = true;
    const load = async () => {
      try {
        const [{ data: roomsData, error: roomsErr }, { data: hoursData }] = await Promise.all([
          roomsProp && roomsProp.length > 0 ? Promise.resolve({ data: null, error: null }) : listRooms(),
          openingHoursProp ? Promise.resolve({ data: null }) : getOperationHours(),
        ]);
        if (!active) return;
        if (roomsErr) {
          showToast('Error', 'Failed to load rooms', 'error');
        } else if (roomsData) {
          const fetched = (roomsData as Array<Record<string, unknown>>)
            .filter((r) => r.is_available !== false)
            .map((r) => ({
              id: String(r.id),
              name: String(r.name ?? ''),
              dynamic_labels: (r.dynamic_labels as string[] | null | undefined) ?? null,
            }));
          setRooms(sortRoomsForSchedule(fetched));
        }
        if (hoursData && hoursData.value) {
          const val = hoursData.value as Record<string, string | undefined>;
          setOpeningHours({
            start: val.start ?? val.open ?? '06:00',
            end: val.end ?? val.close ?? '21:00',
          });
        }
      } catch {
        if (active) showToast('Error', 'Failed to load grid configuration', 'error');
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [scheduleReady, roomsProp, openingHoursProp, showToast]);

  const fetchBookings = useCallback(
    async (targetDate: string) => {
      const seq = ++fetchSeqRef.current;
      if (needsInitialReconcileRef.current === targetDate) {
        needsInitialReconcileRef.current = null;
      }
      try {
        const { data: bookingsData, error: bookingsErr } = await listScheduleBookings(targetDate);
        if (seq !== fetchSeqRef.current) return;
        if (bookingsErr) {
          showToast('Error', 'Failed to load bookings', 'error');
          setLoading(false);
          return;
        }
        if (bookingsData) {
          setBookings(mapScheduleBookingRows(bookingsData));
        }
        setLoading(false);
      } catch {
        if (seq !== fetchSeqRef.current) return;
        showToast('Error', 'Failed to refresh bookings', 'error');
        setLoading(false);
      }
    },
    [showToast],
  );

  // Invalidate any older in-flight read as soon as a server-confirmed mutation arrives.
  useEffect(() => {
    if (!confirmedPatch) return;
    fetchSeqRef.current += 1;
  }, [confirmedPatch]);

  useEffect(() => {
    if (bookingsProp && bookingsProp.length > 0) {
      setBookings(bookingsProp);
      setLoading(false);
      return;
    }
    if (!scheduleReady) return;
    if (refreshTrigger === 0 && initialBookingsPending) return;
    if (
      refreshTrigger === 0 &&
      initialBookings &&
      initialBookings.date === dateStr &&
      consumedInitialDayRef.current !== dateStr
    ) {
      consumedInitialDayRef.current = dateStr;
      fetchSeqRef.current += 1;
      setBookings(initialBookings.rows);
      setLoading(false);
      if (subscribedDayRef.current === dateStr) {
        void fetchBookings(dateStr);
      } else {
        needsInitialReconcileRef.current = dateStr;
      }
      return;
    }
    void fetchBookings(dateStr);
  }, [
    dateStr,
    bookingsProp,
    scheduleReady,
    initialBookingsPending,
    initialBookings,
    refreshTrigger,
    fetchBookings,
  ]);

  useEffect(() => {
    onBookingsChange?.(bookings);
  }, [bookings, onBookingsChange]);

  useEffect(() => {
    if (!onStatusCountsChange) return;

    let l = 0;
    let o = 0;
    if (bookings && currentTime) {
      bookings.forEach((b) => {
        const s = getBookingSoftState(b, currentTime);
        if (s === 'late') l++;
        if (s === 'overdue') o++;
      });
    }
    onStatusCountsChange(l, o);
  }, [bookings, currentTime, onStatusCountsChange]);

  useEffect(() => {
    if ((bookingsProp && bookingsProp.length > 0) || !scheduleReady) return;

    const unsubscribe = subscribeToBookings(
      dateStr,
      () => {
        void fetchBookings(dateStr);
      },
      () => {
        subscribedDayRef.current = dateStr;
        if (needsInitialReconcileRef.current === dateStr) {
          void fetchBookings(dateStr);
        }
      },
    );
    return () => {
      if (subscribedDayRef.current === dateStr) subscribedDayRef.current = null;
      unsubscribe();
    };
  }, [dateStr, bookingsProp, scheduleReady, fetchBookings]);

  const timeSlots = useMemo(() => {
    const [sh, sm] = openingHours.start.split(':').map(Number);
    const [eh, em] = openingHours.end.split(':').map(Number);
    const start = new Date(selectedDate);
    start.setHours(sh, sm, 0, 0);
    const end = new Date(selectedDate);
    end.setHours(eh, em, 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);

    const slots: Array<{ date: Date; ms: number; iso: string; label: string; hour: number; min: number }> =
      [];
    let cur = new Date(start);
    while (cur < end) {
      const d = new Date(cur);
      slots.push({
        date: d,
        ms: d.getTime(),
        iso: d.toISOString(),
        label: format(d, 'HH:mm'),
        hour: d.getHours(),
        min: d.getMinutes(),
      });
      cur = addMinutes(cur, 30);
    }
    return slots;
  }, [selectedDate, openingHours]);

  // Pre-index bookings into O(1) cell lookup map; empty slots render as lightweight delegated <td>s.
  const bookingCellMap = useMemo(() => {
    const map = new Map<string, CellSlotEntry>();
    if (timeSlots.length === 0 || bookings.length === 0) return map;
    for (const b of bookings) {
      const startDate = new Date(b.start_time);
      const endDate = new Date(b.end_time);
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();
      if (Number.isNaN(startMs) || Number.isNaN(endMs)) continue;
      const startHour = startDate.getHours();
      const startMin = startDate.getMinutes();
      for (let i = 0; i < timeSlots.length; i++) {
        const slot = timeSlots[i];
        if (slot.ms >= startMs && slot.ms < endMs) {
          const key = `${b.room_id}|${slot.ms}`;
          if (!map.has(key)) {
            map.set(key, { booking: b, isStart: startHour === slot.hour && startMin === slot.min });
          }
        }
      }
    }
    return map;
  }, [bookings, timeSlots]);

  const handleBodyClick = useCallback(
    (event: React.MouseEvent<HTMLTableSectionElement>) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      const rId = target.dataset.roomId;
      const slotIso = target.dataset.slotIso;
      if (rId && slotIso) onCellClick(rId, slotIso);
    },
    [onCellClick],
  );

  const handleBodyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      event.preventDefault();
      const rId = target.dataset.roomId;
      const slotIso = target.dataset.slotIso;
      if (rId && slotIso) onCellClick(rId, slotIso);
    },
    [onCellClick],
  );

  const handleBodyMouseOver = useCallback(
    (event: React.MouseEvent<HTMLTableSectionElement>) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      handleCellHover(target.dataset.roomId ?? null, target.dataset.slotIso ?? null);
    },
    [handleCellHover],
  );

  const handleBodyMouseLeave = useCallback(() => {
    handleCellHover(null, null);
  }, [handleCellHover]);

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
        <CircularProgress />
      </Box>
    );
  }

  const currentMs = currentTime ? currentTime.getTime() : null;

  return (
    <StyledTableContainer>
      <Table stickyHeader padding="none" sx={{ minWidth: 'max-content' }}>
        <TableHead>
          <TableRow>
            <StyledCornerCell></StyledCornerCell>
            {rooms.map((r) => (
              <StyledHeaderCell
                key={r.id}
                ref={(el: HTMLTableCellElement | null) => {
                  if (el) headerCellRefs.current.set(r.id, el);
                  else headerCellRefs.current.delete(r.id);
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                  }}
                >
                  <div style={{ fontWeight: 'bold' }}>{r.name}</div>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 'normal',
                      marginTop: '2px',
                      minHeight: '1.2em',
                      display: 'flex',
                      gap: 4,
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    {r.dynamic_labels && r.dynamic_labels.length > 0
                      ? r.dynamic_labels.map((l, idx) => (
                          <span
                            key={idx}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              position: 'relative',
                              marginRight: 2,
                            }}
                          >
                            <span
                              style={{
                                position: 'absolute',
                                left: '50%',
                                top: '50%',
                                transform: 'translate(-50%, -50%)',
                                width: 18,
                                height: 18,
                                borderRadius: '50%',
                                background: '#b0b3b8',
                                zIndex: 0,
                              }}
                            />
                            <span style={{ position: 'relative', zIndex: 1, color: '#222' }}>
                              {l.split(' ').pop()}
                            </span>
                          </span>
                        ))
                      : '\u00A0'}
                  </div>
                </div>
              </StyledHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody
          onClick={handleBodyClick}
          onKeyDown={handleBodyKeyDown}
          onMouseOver={handleBodyMouseOver}
          onMouseLeave={handleBodyMouseLeave}
        >
          {timeSlots.map((slot) => {
            const isCurrentRow =
              currentMs !== null ? slot.ms <= currentMs && currentMs < slot.ms + 30 * 60_000 : false;
            return (
              <TableRow key={slot.iso} data-current-row={isCurrentRow ? 'true' : undefined}>
                <StyledTimeCell
                  ref={(el: HTMLTableCellElement | null) => {
                    if (el) timeCellRefs.current.set(slot.iso, el);
                    else timeCellRefs.current.delete(slot.iso);
                  }}
                  data-current-row={isCurrentRow ? 'true' : undefined}
                >
                  {slot.label}
                </StyledTimeCell>
                {rooms.map((room) => {
                  const entry = bookingCellMap.get(`${room.id}|${slot.ms}`);
                  if (!entry) {
                    return (
                      <td
                        key={`${room.id}-${slot.iso}`}
                        className="booking-empty-cell"
                        data-room-id={room.id}
                        data-slot-iso={slot.iso}
                        role="button"
                        tabIndex={0}
                      />
                    );
                  }
                  if (!entry.isStart) return null;
                  return (
                    <BookingCell
                      key={`${room.id}-${slot.iso}`}
                      booking={entry.booking}
                      roomId={room.id}
                      timeSlot={slot.date}
                      timeSlotIso={slot.iso}
                      onCellClick={onCellClick}
                      onBookingClick={onBookingClick}
                      onQuickAction={onQuickAction}
                      onCellHover={handleCellHover}
                      isCurrentRow={isCurrentRow}
                      isHighlighted={entry.booking.id === highlightedBookingId}
                    />
                  );
                })}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </StyledTableContainer>
  );
};
