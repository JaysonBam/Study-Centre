import {
  getBooking,
  getBookingHandover,
  getBookingGroup,
  listAvailabilityBookings,
  deleteBooking,
  updateBooking,
  updateBookingGroupState,
} from '@/api/bookings';
import {
  consumeScheduleBootstrap,
  type OpeningHoursValue,
  type ScheduleCourse,
  type ScheduleRoom,
} from '@/api/scheduleBootstrap';
import { useState, useEffect, useRef, SyntheticEvent, useCallback } from 'react';
import { getTime } from '@/shared/lib/time';
import { TopToolbar } from '../components/TopToolbar';
import { mapScheduleBookingRows } from '../components/BookingGrid';
import { useConfirm } from '../context/ConfirmDialogContext';
import { useNow } from '../context/NowContext';
import { format, parseISO, differenceInMinutes, isSameDay } from 'date-fns';
import { useLayout } from '@/shared/context/LayoutContext';
import { logEvent } from '@/api/activity';
import type { ConfirmedSchedulePatch, ConfirmedSchedulePatchInput, GridBookingRow } from '../types';

export function useBookingSchedule() {
  const { confirm } = useConfirm();
  const { currentTime } = useNow();
  const { setHeaderContent } = useLayout();

  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const dateChosenRef = useRef(false);
  const selectDate = useCallback((date: Date) => {
    dateChosenRef.current = true;
    setInitialBookings(null);
    setSelectedDate(date);
  }, []);

  const [currentUser, setCurrentUser] = useState<string>('');
  const [statusCounts, setStatusCounts] = useState<{ late: number; overdue: number }>({
    late: 0,
    overdue: 0,
  });
  const [initialSearchFilter, setInitialSearchFilter] = useState<'late' | 'overdue' | null>(null);
  const [snackbarOpen, setSnackbarOpen] = useState(false);
  const [snackbarMessage, setSnackbarMessage] = useState('');
  const [snackbarSeverity, setSnackbarSeverity] = useState<'success' | 'error' | 'info'>('info');

  const showToast = useCallback(
    (title: string, description: string, severity: 'success' | 'error' | 'info' = 'success') => {
      setSnackbarMessage(`${title}: ${description}`);
      setSnackbarSeverity(severity);
      setSnackbarOpen(true);
    },
    [],
  );

  const handleStatusCountsChange = useCallback((late: number, overdue: number) => {
    setStatusCounts((prev) => {
      if (prev.late === late && prev.overdue === overdue) return prev;
      return { late, overdue };
    });
  }, []);

  const handleFilterClick = useCallback((filter: 'late' | 'overdue') => {
    setInitialSearchFilter(filter);
    setIsSearchOpen(true);
  }, []);

  const handleSnackbarClose = useCallback((_?: SyntheticEvent | Event, reason?: string) => {
    if (reason === 'clickaway') return;
    setSnackbarOpen(false);
  }, []);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelData, setPanelData] = useState<any>(null);
  const [scheduleFailed, setScheduleFailed] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [highlightedBookingId, setHighlightedBookingId] = useState<string | null>(null);
  const [refreshGridTrigger, setRefreshGridTrigger] = useState(0);
  const [confirmedPatch, setConfirmedPatch] = useState<ConfirmedSchedulePatch | null>(null);
  const patchSeqRef = useRef(0);
  const bookingClickSeqRef = useRef(0);
  const highlightTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [creationStartTime, setCreationStartTime] = useState<number | null>(null);

  const [rooms, setRooms] = useState<ScheduleRoom[]>([]);
  const [courses, setCourses] = useState<ScheduleCourse[]>([]);
  const [openingHours, setOpeningHours] = useState<OpeningHoursValue | undefined>(undefined);
  const [scheduleReady, setScheduleReady] = useState(false);
  const [initialBookingsPending, setInitialBookingsPending] = useState(true);
  const [initialBookings, setInitialBookings] = useState<{ date: string; rows: GridBookingRow[] } | null>(
    null,
  );
  const [scheduleBookings, setScheduleBookings] = useState<GridBookingRow[]>([]);

  const applyConfirmedPatch = useCallback((patch: ConfirmedSchedulePatchInput) => {
    const seq = ++patchSeqRef.current;
    setConfirmedPatch({ ...patch, seq });
  }, []);

  const handleBookingUpdate = useCallback(
    (staffName?: string, patch?: ConfirmedSchedulePatchInput) => {
      if (staffName !== undefined) setCurrentUser(staffName);
      if (patch) applyConfirmedPatch(patch);
      setRefreshGridTrigger((prev) => prev + 1);
    },
    [applyConfirmedPatch],
  );

  useEffect(() => {
    let active = true;
    const { metaPromise, bookingsPromise } = consumeScheduleBootstrap();

    void metaPromise
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data) {
          console.error('Failed to load initial data', error);
          setScheduleFailed(true);
          return;
        }
        setRooms(data.rooms);
        setCourses(data.courses);
        setOpeningHours(data.openingHours);
        if (!dateChosenRef.current) {
          setSelectedDate((prev) =>
            format(prev, 'yyyy-MM-dd') === data.initialDay ? prev : data.initialDate,
          );
        }
        setScheduleReady(true);
      })
      .catch((error) => {
        if (!active) return;
        console.error('Failed to load initial data', error);
        setScheduleFailed(true);
      });

    void bookingsPromise
      .then((result) => {
        if (!active) return;
        if (!dateChosenRef.current && result && !result.error && result.data) {
          setInitialBookings({ date: result.date, rows: mapScheduleBookingRows(result.data) });
        }
        setInitialBookingsPending(false);
      })
      .catch(() => {
        if (active) setInitialBookingsPending(false);
      });

    return () => {
      active = false;
    };
  }, [showToast]);

  const handleBookingSelect = useCallback((id: string) => {
    setHighlightedBookingId(id);
    if (highlightTimeoutRef.current) {
      clearTimeout(highlightTimeoutRef.current);
    }
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightedBookingId(null);
    }, 3000);
  }, []);

  const closeBookingPanel = useCallback(() => {
    bookingClickSeqRef.current += 1;
    setPanelOpen(false);
    setPanelData(null);
    setCreationStartTime(null);
  }, []);

  const handleBookClick = useCallback(() => {
    if (!scheduleReady || !openingHours || !rooms.length) return;
    const now = new Date(currentTime.getTime());
    const hours = openingHours;

    const [closeH, closeM] = hours.end.split(':').map(Number);
    const [openH, openM] = hours.start.split(':').map(Number);

    const mins = now.getMinutes();
    const rem = mins % 30;
    // Normalize to the nearest 30-minute slot used by the schedule grid.
    if (rem < 15) now.setMinutes(mins - rem);
    else now.setMinutes(mins + (30 - rem));
    now.setSeconds(0, 0);

    const nowH = now.getHours();
    const nowM = now.getMinutes();

    if (
      nowH > closeH ||
      (nowH === closeH && nowM >= closeM) ||
      nowH < openH ||
      (nowH === openH && nowM < openM)
    ) {
      now.setHours(openH);
      now.setMinutes(openM);
    }

    // Keep the day the user is viewing; the clock supplies only the default time.
    const bookingStart = new Date(selectedDate);
    bookingStart.setHours(now.getHours(), now.getMinutes(), 0, 0);
    setPanelData({ timeSlot: bookingStart.toISOString() });
    setCreationStartTime(Date.now());
    setPanelOpen(true);
  }, [selectedDate, scheduleReady, openingHours, currentTime, rooms.length]);

  const handleCellClick = useCallback((roomId: string, timeSlotIso: string) => {
    setPanelData({ roomId, timeSlot: timeSlotIso });
    setCreationStartTime(Date.now());
    setPanelOpen(true);
  }, []);

  const handleBookingClick = useCallback(
    (bookingId: string) => {
      const seq = ++bookingClickSeqRef.current;
      const dayStr = format(selectedDate, 'yyyy-MM-dd');
      setPanelData({ bookingId, loadingBooking: true });
      setPanelOpen(true);

      void Promise.all([getBooking(bookingId), listAvailabilityBookings(dayStr)])
        .then(([bookingRes, availabilityRes]) => {
          if (seq !== bookingClickSeqRef.current) return;
          if (bookingRes.error || !bookingRes.data) {
            console.error('Error fetching booking', bookingRes.error);
            showToast('Error', 'Could not load full booking details', 'error');
            closeBookingPanel();
            return;
          }
          const initialDayBookings =
            !availabilityRes.error && availabilityRes.data
              ? { date: dayStr, bookings: availabilityRes.data }
              : null;
          setPanelData({ booking: bookingRes.data, initialDayBookings });
        })
        .catch((e) => {
          if (seq !== bookingClickSeqRef.current) return;
          console.error('Failed to load booking', e);
          showToast('Error', 'Failed to load booking details', 'error');
          closeBookingPanel();
        });
    },
    [selectedDate, showToast, closeBookingPanel],
  );

  const handleQuickAction = useCallback(
    async (bookingId: string, action: 'activate' | 'end', source?: 'quick' | 'double_tap') => {
      const logType = source === 'double_tap' ? 'double_tap' : 'quick';
      try {
        const [{ data: booking, error: fetchError }, exactNow] = await Promise.all([
          getBookingHandover(bookingId),
          getTime(),
        ]);

        if (fetchError || !booking) throw fetchError || new Error('Booking not found');

        const { rooms: room, ...snapshot } = booking;
        const roomName = (room as any)?.name || `Room ${booking.room_id}`;
        const startTime = format(parseISO(`${booking.booking_day}T${booking.start_time}`), 'HH:mm');
        const endTime = format(parseISO(`${booking.booking_day}T${booking.end_time}`), 'HH:mm');

        const now = new Date(exactNow.getTime());
        const m = now.getMinutes();
        const roundedM = Math.round(m / 30) * 30;
        now.setMinutes(roundedM);
        now.setSeconds(0);
        now.setMilliseconds(0);

        const bookingStart = parseISO(`${booking.booking_day}T${booking.start_time}`);
        const bookingEnd = parseISO(`${booking.booking_day}T${booking.end_time}`);

        if (action === 'activate') {
          const confirmed = await confirm({
            title: 'Start Booking',
            description: `Start ${startTime} - ${endTime} booking for ${roomName}?`,
            confirmText: 'Start',
            cancelText: 'Cancel',
          });
          if (!confirmed) return;
        } else if (action === 'end') {
          let warningMessage: string | undefined;

          if (now < bookingEnd) {
            if (now <= bookingStart) {
              warningMessage =
                'Booking has not started or has not been active long enough and will be permanently deleted.';
            } else {
              const newEndTime = format(now, 'HH:mm');
              warningMessage = `Booking is ending early and will be adjusted to ${startTime} - ${newEndTime}.`;
            }
          }

          const confirmed = await confirm({
            title: 'End Booking',
            description: `End booking ${startTime} - ${endTime} for ${roomName}?`,
            warning: warningMessage,
            confirmText: 'End',
            cancelText: 'Cancel',
          });
          if (!confirmed) return;
        }

        let scope = 'single';
        const group = booking.bulk_booking_id ? await getBookingGroup(booking.bulk_booking_id) : null;
        if (
          booking.bulk_booking_id &&
          (group?.error || !group?.data?.some((row) => String(row.id) === bookingId))
        )
          throw new Error('Booking group changed.');
        if (booking.bulk_booking_id) {
          // Bulk bookings require explicit scope selection.
          const result = await confirm({
            title: action === 'activate' ? 'Activate Booking' : 'End Booking',
            description: `This booking is part of a bulk group.`,
            cancelText: 'Cancel',
            actions: [
              {
                label: `${action === 'activate' ? 'Activate' : 'End'} This Only`,
                value: 'single',
                variant: 'outlined',
              },
              {
                label: `${action === 'activate' ? 'Activate' : 'End'} Entire Group`,
                value: 'group',
                variant: 'contained',
              },
            ],
          });
          if (!result) return;
          scope = result;
        }

        const newState = action === 'activate' ? 'Active' : 'Ended';

        if (action === 'end') {
          if (scope === 'single') {
            if (booking?.borrowed_items && booking.borrowed_items.length > 0) {
              const lowercasedItems = booking.borrowed_items.map((item: string) => item.toLowerCase());
              const itemsList = lowercasedItems.join(', ');
              const lastIndex = itemsList.lastIndexOf(', ');
              const formattedList =
                lastIndex !== -1
                  ? itemsList.substring(0, lastIndex) + ' and ' + itemsList.substring(lastIndex + 2)
                  : itemsList;

              const verb = lowercasedItems.length === 1 ? 'Is' : 'Are';
              const returned = await confirm({
                title: 'Confirm Return',
                description: `${verb} ${formattedList} returned?`,
                confirmText: 'Yes',
                cancelText: 'No',
              });
              if (!returned) return;
            }

            if (now < bookingEnd) {
              // End-before-start deletes; mid-session end truncates end_time.
              if (now <= bookingStart) {
                const { error } = await deleteBooking(snapshot);
                if (error) throw error;
                applyConfirmedPatch({ date: booking.booking_day, removeIds: [String(bookingId)] });
                setRefreshGridTrigger((prev) => prev + 1);
                showToast('Deleted', 'Booking deleted (ended before start time)', 'info');
                return;
              } else {
                const newEndTime = format(now, 'HH:mm:ss');
                const { error } = await updateBooking(snapshot, { state: newState, end_time: newEndTime });
                if (error) throw error;
                applyConfirmedPatch({
                  date: booking.booking_day,
                  updateFields: [
                    {
                      id: String(bookingId),
                      state: newState,
                      end_time: `${booking.booking_day}T${newEndTime}`,
                    },
                  ],
                });
                setRefreshGridTrigger((prev) => prev + 1);

                await logEvent('state_change', {
                  type: logType,
                  state: 'active_to_ended',
                  time: isSameDay(exactNow, bookingEnd) ? differenceInMinutes(exactNow, bookingEnd) : 1000,
                });

                showToast('Success', `Booking ended early at ${format(now, 'HH:mm')}`, 'success');
                return;
              }
            } else {
              const { error } = await updateBooking(snapshot, { state: newState });
              if (error) throw error;
              applyConfirmedPatch({
                date: booking.booking_day,
                updateFields: [{ id: String(bookingId), state: newState }],
              });
              setRefreshGridTrigger((prev) => prev + 1);

              await logEvent('state_change', {
                type: logType,
                state: 'active_to_ended',
                time: isSameDay(exactNow, bookingEnd) ? differenceInMinutes(exactNow, bookingEnd) : 1000,
              });

              showToast('Success', 'Booking ended', 'success');
              return;
            }
          } else {
            // Group end only updates state, not individual timings.
            await updateBookingGroupState(booking.bulk_booking_id, group?.data ?? [], { state: newState });
            setRefreshGridTrigger((prev) => prev + 1);

            await logEvent('state_change', {
              type: logType,
              state: 'active_to_ended',
              time: isSameDay(exactNow, bookingEnd) ? differenceInMinutes(exactNow, bookingEnd) : 1000,
            });

            showToast('Success', `Group ended`, 'success');
            return;
          }
        }

        if (scope === 'group') {
          await updateBookingGroupState(booking.bulk_booking_id, group?.data ?? [], { state: newState });
          setRefreshGridTrigger((prev) => prev + 1);

          await logEvent('state_change', {
            type: logType,
            state: 'reserved_to_active',
            time: isSameDay(exactNow, bookingStart) ? differenceInMinutes(exactNow, bookingStart) : 1000,
          });

          showToast('Success', `Group ${newState.toLowerCase()}`, 'success');
        } else {
          const { error } = await updateBooking(snapshot, { state: newState });
          if (error) throw error;
          applyConfirmedPatch({
            date: booking.booking_day,
            updateFields: [{ id: String(bookingId), state: newState }],
          });
          setRefreshGridTrigger((prev) => prev + 1);

          await logEvent('state_change', {
            type: logType,
            state: 'reserved_to_active',
            time: isSameDay(exactNow, bookingStart) ? differenceInMinutes(exactNow, bookingStart) : 1000,
          });
          showToast('Success', `Booking ${newState.toLowerCase()}`, 'success');
        }
      } catch (err: any) {
        console.error('Quick action failed', err);
        setRefreshGridTrigger((prev) => prev + 1);
        showToast('Error', 'Could not confirm the update. Check the refreshed schedule.', 'error');
      }
    },
    [confirm, applyConfirmedPatch, showToast],
  );

  useEffect(() => {
    setHeaderContent(
      <TopToolbar
        selectedDate={selectedDate}
        onDateChange={selectDate}
        onBookClick={handleBookClick}
        bookOpening={!scheduleReady && !scheduleFailed}
        bookDisabled={!scheduleReady || !rooms.length}
        onSearchClick={() => {
          setInitialSearchFilter(null);
          setIsSearchOpen((prev) => !prev);
        }}
        currentUser={currentUser}
        onUserChange={setCurrentUser}
        lateCount={statusCounts.late}
        overdueCount={statusCounts.overdue}
        onFilterClick={handleFilterClick}
      />,
    );
    return () => setHeaderContent(null);
  }, [
    selectedDate,
    selectDate,
    currentUser,
    setHeaderContent,
    handleBookClick,
    scheduleReady,
    scheduleFailed,
    rooms.length,
    statusCounts,
    handleFilterClick,
  ]);

  return {
    selectedDate,
    currentUser,
    setCurrentUser,
    initialSearchFilter,
    setInitialSearchFilter,
    snackbarOpen,
    snackbarMessage,
    snackbarSeverity,
    showToast,
    handleStatusCountsChange,
    handleSnackbarClose,
    panelOpen,
    setPanelOpen,
    panelData,
    setPanelData,
    closeBookingPanel,
    isSearchOpen,
    setIsSearchOpen,
    highlightedBookingId,
    confirmedPatch,
    refreshGridTrigger,
    setRefreshGridTrigger,
    creationStartTime,
    setCreationStartTime,
    rooms,
    courses,
    openingHours,
    scheduleReady,
    scheduleFailed,
    initialBookingsPending,
    initialBookings,
    scheduleBookings,
    setScheduleBookings,
    handleBookingSelect,
    handleCellClick,
    handleBookingClick,
    handleQuickAction,
    handleBookingUpdate,
  };
}
