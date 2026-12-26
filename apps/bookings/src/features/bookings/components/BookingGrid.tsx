import { listScheduleBookings, subscribeToBookings } from '@/api/bookings';
import type { CachedBookingRow } from '@/api/readCache';
import React, { useMemo, useEffect, useState, useRef, useCallback } from 'react';
import { format, addMinutes } from 'date-fns';
import BookingCell, { type GridBookingView } from './BookingCell';
import { getBookingSoftState } from '../model/helpers';
import { useNow } from '../context/NowContext';
import { CircularProgress, Box, Table, TableBody, TableRow, TableHead } from '@mui/material';
import { StyledTableContainer, StyledHeaderCell, StyledCornerCell, StyledTimeCell } from './styles';

interface Room {
  id: string;
  name: string;
  capacity?: number | null;
  is_available?: boolean | null;
  dynamic_labels?: string[] | null;
}

interface BookingGridProps {
  selectedDate: Date;
  rooms: Room[];

  openingHours?: { start: string; end: string };
  onCellClick: (roomId: string, timeSlotIso: string) => void;
  onBookingClick: (bookingId: string) => void;
  onQuickAction?: (bookingId: string, action: 'activate' | 'end', source?: 'quick' | 'double_tap') => void;
  onStatusCountsChange?: (late: number, overdue: number) => void;
  onBookingsChange?: (bookings: GridBookingView[]) => void;
  highlightedBookingId?: string | null;
  refreshTrigger?: number;
  showToast?: (title: string, description: string, severity?: 'success' | 'error' | 'info') => void;
}

type CellSlotEntry =
  | {
      kind: 'start';
      booking: GridBookingView;
      rowSpan: number;
      bgColor: string;
      textColor: string;
      softState: 'late' | 'overdue' | null;
    }
  | { kind: 'spanned' };

const defaultHours = { start: '06:00', end: '21:00' };
const textColorCache = new Map<string, string>();
function getTextColor(hex: string): string {
  const cached = textColorCache.get(hex);
  if (cached) return cached;
  let result = 'white';
  try {
    const h = hex.replace('#', '');
    const r = parseInt(h.substring(0, 2), 16) / 255;
    const g = parseInt(h.substring(2, 4), 16) / 255;
    const b = parseInt(h.substring(4, 6), 16) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    result = lum > 0.6 ? 'black' : 'white';
  } catch {
    result = 'white';
  }
  textColorCache.set(hex, result);
  return result;
}

function mapScheduleRows(rows: CachedBookingRow[]): GridBookingView[] {
  return rows.map((b) => {
    const rawStart = (b.start_time || '').slice(0, 8);
    const rawEnd = (b.end_time || '').slice(0, 8);
    return {
      id: String(b.id),
      room_id: String(b.room_id),
      start_time: `${b.booking_day}T${rawStart}`,
      end_time: `${b.booking_day}T${rawEnd}`,
      raw_start_time: rawStart,
      raw_end_time: rawEnd,
      booked_by: b.booked_by,
      student_numbers: b.student_numbers ?? null,
      course_id: b.course_id ?? null,
      course_name: b.course_name ?? null,
      course: b.courses ?? null,
      state: b.state,
      booking_day: b.booking_day,
      bulk_booking_id: b.bulk_booking_id,
      borrowed_items: b.borrowed_items ?? [],
    };
  });
}

function timeStringToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export const BookingGrid: React.FC<BookingGridProps> = ({
  selectedDate,
  rooms,
  openingHours: openingHoursProp,
  onCellClick,
  onBookingClick,
  onQuickAction,
  onStatusCountsChange,
  onBookingsChange,
  highlightedBookingId,
  refreshTrigger = 0,
  showToast = () => {},
}) => {
  const dateStr = format(selectedDate, 'yyyy-MM-dd');

  const openingHours = openingHoursProp ?? defaultHours;
  const [bookings, setBookings] = useState<GridBookingView[]>([]);
  const [loadedDay, setLoadedDay] = useState<string | null>(null);
  const [failedDay, setFailedDay] = useState<string | null>(null);

  const { currentTime } = useNow();

  const headerCellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const timeCellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const activeHoverRef = useRef<{
    roomEl: HTMLTableCellElement | null;
    timeEl: HTMLTableCellElement | null;
  }>({
    roomEl: null,
    timeEl: null,
  });

  const handleCellHover = useCallback((roomId: string | null, slotIso: string | null) => {
    const prev = activeHoverRef.current;
    const nextRoomEl = roomId ? (headerCellRefs.current.get(roomId) ?? null) : null;
    const nextTimeEl = slotIso ? (timeCellRefs.current.get(slotIso) ?? null) : null;

    if (prev.roomEl && prev.roomEl !== nextRoomEl) {
      prev.roomEl.removeAttribute('data-hovered');
    }
    if (prev.timeEl && prev.timeEl !== nextTimeEl) {
      prev.timeEl.removeAttribute('data-hovered');
    }
    if (nextRoomEl && nextRoomEl !== prev.roomEl) {
      nextRoomEl.setAttribute('data-hovered', 'true');
    }
    if (nextTimeEl && nextTimeEl !== prev.timeEl) {
      nextTimeEl.setAttribute('data-hovered', 'true');
    }
    activeHoverRef.current = { roomEl: nextRoomEl, timeEl: nextTimeEl };
  }, []);

  const fetchSeqRef = useRef(0);
  const fetchBookings = useCallback(
    async (targetDate: string) => {
      const seq = ++fetchSeqRef.current;
      try {
        const { data, error } = await listScheduleBookings(targetDate);
        if (seq !== fetchSeqRef.current) return;
        if (error) throw error;
        setBookings(mapScheduleRows(data ?? []));
        setLoadedDay(targetDate);
        setFailedDay(null);
      } catch {
        if (seq !== fetchSeqRef.current) return;
        setFailedDay(targetDate);
        showToast('Error', 'Failed to refresh bookings', 'error');
      }
    },
    [showToast],
  );

  useEffect(() => {
    void fetchBookings(dateStr);
    return () => {
      fetchSeqRef.current++;
    };
  }, [dateStr, refreshTrigger, fetchBookings]);

  useEffect(() => {
    onBookingsChange?.(bookings);
  }, [bookings, onBookingsChange]);

  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeToBookings(dateStr, () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void fetchBookings(dateStr);
      }, 150);
    });

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [dateStr, fetchBookings]);

  const timeSlots = useMemo(() => {
    const [sh, sm] = openingHours.start.split(':').map(Number);
    const [eh, em] = openingHours.end.split(':').map(Number);
    const [year, month, day] = dateStr.split('-').map(Number);
    const start = new Date(year, month - 1, day, sh, sm, 0, 0);
    const end = new Date(year, month - 1, day, eh, em, 0, 0);
    if (end <= start) end.setDate(end.getDate() + 1);

    const slots: Array<{ date: Date; iso: string; label: string; startMs: number; endMs: number }> = [];
    let cur = new Date(start);
    while (cur < end) {
      const next = addMinutes(cur, 30);
      slots.push({
        date: new Date(cur),
        iso: cur.toISOString(),
        label: format(cur, 'HH:mm'),
        startMs: cur.getTime(),
        endMs: next.getTime(),
      });
      cur = next;
    }
    return slots;
  }, [dateStr, openingHours]);

  // Pre-index bookings into O(1) cell lookup map + compute status counts in a single pass.
  const { cellMap, lateCount, overdueCount } = useMemo(() => {
    const map = new Map<string, CellSlotEntry>();
    let late = 0;
    let overdue = 0;

    if (timeSlots.length === 0) {
      return { cellMap: map, lateCount: 0, overdueCount: 0 };
    }

    const firstSlotMins = timeStringToMinutes(openingHours.start);
    const slotCount = timeSlots.length;

    for (const booking of bookings) {
      const softState = currentTime ? getBookingSoftState(booking, currentTime) : null;
      if (softState === 'late') late++;
      else if (softState === 'overdue') overdue++;

      const startTimeStr = booking.raw_start_time ?? booking.start_time.split('T')[1] ?? '00:00';
      const endTimeStr = booking.raw_end_time ?? booking.end_time.split('T')[1] ?? '00:00';
      const startMins = timeStringToMinutes(startTimeStr);
      const endMins = timeStringToMinutes(endTimeStr);

      const startIndex = Math.round((startMins - firstSlotMins) / 30);
      if (startIndex < 0 || startIndex >= slotCount) continue;

      const durationMinutes = Math.max(30, endMins - startMins);
      const rowSpan = Math.max(1, Math.min(slotCount - startIndex, Math.floor(durationMinutes / 30)));
      const bgColor = booking.course?.color_hex ?? booking.color ?? '#64748b';
      const textColor = getTextColor(bgColor);

      const startKey = `${booking.room_id}|${startIndex}`;
      if (!map.has(startKey)) {
        map.set(startKey, {
          kind: 'start',
          booking,
          rowSpan,
          bgColor,
          textColor,
          softState,
        });
        for (let offset = 1; offset < rowSpan; offset++) {
          const spanKey = `${booking.room_id}|${startIndex + offset}`;
          if (!map.has(spanKey)) {
            map.set(spanKey, { kind: 'spanned' });
          }
        }
      }
    }

    return { cellMap: map, lateCount: late, overdueCount: overdue };
  }, [bookings, timeSlots, openingHours.start, currentTime]);

  useEffect(() => {
    onStatusCountsChange?.(lateCount, overdueCount);
  }, [lateCount, overdueCount, onStatusCountsChange]);

  const currentTimeMs = currentTime ? currentTime.getTime() : null;

  const handleTableBodyClick = useCallback(
    (event: React.MouseEvent<HTMLTableSectionElement>) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      const roomId = target.dataset.roomId;
      const slotIso = target.dataset.slotIso;
      if (roomId && slotIso) onCellClick(roomId, slotIso);
    },
    [onCellClick],
  );

  const handleTableBodyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      const roomId = target.dataset.roomId;
      const slotIso = target.dataset.slotIso;
      if (roomId && slotIso) {
        event.preventDefault();
        onCellClick(roomId, slotIso);
      }
    },
    [onCellClick],
  );

  const handleTableBodyMouseOver = useCallback(
    (event: React.MouseEvent<HTMLTableSectionElement>) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLTableCellElement>(
        'td.booking-empty-cell',
      );
      if (!target) return;
      const roomId = target.dataset.roomId ?? null;
      const slotIso = target.dataset.slotIso ?? null;
      handleCellHover(roomId, slotIso);
    },
    [handleCellHover],
  );

  const handleTableBodyMouseLeave = useCallback(() => {
    handleCellHover(null, null);
  }, [handleCellHover]);

  if (failedDay === dateStr)
    return (
      <Box role="alert">
        Failed to load bookings. <button onClick={() => void fetchBookings(dateStr)}>Retry</button>
      </Box>
    );
  if (loadedDay !== dateStr || !openingHoursProp) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
        <CircularProgress />
      </Box>
    );
  }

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
          onClick={handleTableBodyClick}
          onKeyDown={handleTableBodyKeyDown}
          onMouseOver={handleTableBodyMouseOver}
          onMouseLeave={handleTableBodyMouseLeave}
        >
          {timeSlots.map((slot, slotIdx) => {
            const isCurrentRow =
              currentTimeMs !== null ? slot.startMs <= currentTimeMs && currentTimeMs < slot.endMs : false;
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
                  const entry = cellMap.get(`${room.id}|${slotIdx}`);
                  if (entry?.kind === 'spanned') {
                    return null;
                  }
                  if (entry?.kind === 'start') {
                    return (
                      <BookingCell
                        key={`${room.id}-${slot.iso}`}
                        booking={entry.booking}
                        roomId={room.id}
                        slotIso={slot.iso}
                        rowSpan={entry.rowSpan}
                        bgColor={entry.bgColor}
                        textColor={entry.textColor}
                        softState={entry.softState}
                        onBookingClick={onBookingClick}
                        onQuickAction={onQuickAction}
                        onCellHover={handleCellHover}
                        isHighlighted={entry.booking.id === highlightedBookingId}
                      />
                    );
                  }
                  return (
                    <td
                      key={`${room.id}-${slot.iso}`}
                      className="booking-empty-cell"
                      role="button"
                      aria-label={`Book ${room.name} at ${slot.label}`}
                      tabIndex={0}
                      data-room-id={room.id}
                      data-slot-iso={slot.iso}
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

export default BookingGrid;
