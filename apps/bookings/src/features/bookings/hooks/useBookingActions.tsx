import {
  confirmedGroup,
  changeBookingGroup,
  listConflictSlots,
  createBookings,
  endEarlierBookings,
  deleteBooking,
  updateBooking,
  saveBookingWithReclaim,
  extendBooking,
} from '@/api/bookings';
import { useMemo } from 'react';
import { format, parseISO, addMinutes, eachDayOfInterval, differenceInMinutes, isSameDay } from 'date-fns';
import { getRoomAvailability, isReclaimableReservation } from '../model/roomRecommendations';
import { getTime } from '@/shared/lib/time';
import {
  displayBookingDate,
  validateSchedule,
  validateBulkRanges,
  timeMinutes,
} from '@/shared/lib/bookingEntry';
import { isLoggingEnabled, logEvent } from '@/api/activity';
import type { BookingPanelProps, ConfirmedSchedulePatchInput, GridBookingRow } from '../types';
import type { BookingDraft } from './useBookingDraft';

export function useBookingActions(
  {
    onClose,
    prefill = null,
    defaultStaffName = '',
    showToast = () => {},
    onBookingUpdate,
    rooms,
    courses,
    creationStartTime,
  }: BookingPanelProps,
  draft: BookingDraft,
) {
  const {
    confirm,
    currentTime,
    setLoading,
    setSaveError,
    roomId,
    setRoomId,
    startDate,
    setStartDate,
    startClock,
    setStartClock,
    duration,
    setDuration,
    staffName,
    setStaffName,
    isNameManuallyTyped,
    studentNumbers,
    setStudentNumbers,
    totalStudents,
    isBulkCount,
    selectedCourseId,
    setSelectedCourseId,
    otherCourseName,
    setOtherCourseName,
    selectedExtension,
    setSelectedState,
    setBorrowableItems,
    selectedBorrowed,
    setSelectedBorrowed,
    availabilityReady,
    dayBookings,
    setErrors,
    clearFieldError,
    showFieldErrors,
    isBulkEdit,
    bulkGroupBookings,
    groupReady,
    isBulkBooking,
    setIsBulkBooking,
    bulkDates,
    setBulkDates,
    bulkTimes,
    setBulkTimes,
    bulkRoomIds,
    setBulkRoomIds,
    isSmartSelecting,
    setIsSmartSelecting,
    setRankedRooms,
    currentRankIndex,
    setCurrentRankIndex,
    openingHours,
    hoursReady,
    roomRequest,
  } = draft;
  const mapDatabaseError = (error: any): string => {
    if (!error) return 'An unexpected error occurred';
    if (error.code === '23P01') return 'This time slot is already booked.';
    if (error.code === '23514') return 'Invalid booking time.';
    if (error.code === '23503') return 'Invalid room or course.';
    return error.message || 'Unable to complete the operation.';
  };

  const handleBulkGroupUpdate = async (state: 'Active' | 'Reserved' | 'Ended') => {
    if (!prefill?.booking?.bulk_booking_id) return;
    setLoading(true);
    try {
      const extensionMins = selectedExtension ? parseInt(selectedExtension, 10) : 0;

      const group = bulkGroupBookings;
      if (!group?.length) throw new Error('This group no longer exists. Reopen the booking.');
      const { data: targetBookings, error: targetError } = await listConflictSlots(startDate);
      if (targetError) throw targetError;
      const groupIds = new Set(group.map((booking) => String(booking.id)));
      const groupRooms = new Set(group.map((booking) => String(booking.room_id)));
      const startMins = timeMinutes(startClock);
      const endMins = startMins + Number(duration) + extensionMins;
      if (endMins > timeMinutes(openingHours.end))
        throw new Error(`The booking must end by ${openingHours.end}.`);
      if (
        extensionMins &&
        (startDate !== prefill.booking.booking_day ||
          startClock !== prefill.booking.start_time.slice(0, 5) ||
          Number(duration) !==
            differenceInMinutes(
              parseISO(`${prefill.booking.booking_day}T${prefill.booking.end_time}`),
              parseISO(`${prefill.booking.booking_day}T${prefill.booking.start_time}`),
            ))
      ) {
        throw new Error('Save date or time changes before extending the group.');
      }
      const conflict = targetBookings?.find(
        (booking) =>
          !groupIds.has(String(booking.id)) &&
          groupRooms.has(String(booking.room_id)) &&
          startMins < timeMinutes(booking.end_time.slice(0, 5)) &&
          endMins > timeMinutes(booking.start_time.slice(0, 5)),
      );
      if (conflict) {
        const room = rooms.find((room) => String(room.id) === String(conflict.room_id));
        showFieldErrors({
          startClock: `${room?.name || 'A room in this group'} is already booked during this time. Choose another time.`,
        });
        return;
      }
      const basePayload: any = {
        booked_by: staffName,
      };

      let studentNumbersPayload = null; // Default to null if not set

      if (isBulkCount && totalStudents) {
        let uuid = prefill?.booking?.bulk_booking_id;
        if (uuid) {
          studentNumbersPayload = `bulk booking - ${uuid} - ${totalStudents}`;
        } else {
          studentNumbersPayload = studentNumbers;
        }
      } else if (isBulkCount && !totalStudents) {
        studentNumbersPayload = null;
      } else {
        studentNumbersPayload = studentNumbers;
      }

      if (isBulkCount) {
        basePayload.student_numbers = studentNumbersPayload;
      } else if (studentNumbers) {
        basePayload.student_numbers = studentNumbers;
      }

      if (selectedCourseId && selectedCourseId !== 'other') {
        basePayload.course_id = parseInt(selectedCourseId, 10);
        basePayload.course_name = null;
      } else if (selectedCourseId === 'other') {
        basePayload.course_id = null;
        basePayload.course_name = otherCourseName || null;
      } else {
        basePayload.course_id = null;
        basePayload.course_name = null;
      }

      if (extensionMins > 0) {
        // Extension atomically ends the current group segment and creates a new active segment.
        const start = parseISO(`${startDate}T${startClock}`);
        const originalDuration = parseInt(duration, 10);
        const end = addMinutes(start, originalDuration);
        const extendedEnd = addMinutes(end, extensionMins);

        const newClumpId = crypto.randomUUID();

        const { data: extended, error: extendError } = await changeBookingGroup(
          prefill.booking.bulk_booking_id,
          group,
          'extend',
          {
            p_new_bulk_booking_id: newClumpId,
            p_end_time: format(end, 'HH:mm:ss'),
            p_extended_end_time: format(extendedEnd, 'HH:mm:ss'),
            p_booked_by: staffName,
            p_course_id: basePayload.course_id,
            p_course_name: basePayload.course_name,
            p_student_numbers: basePayload.student_numbers ?? null,
          },
        );

        if (extendError) throw extendError;

        if (!confirmedGroup(group, extended)) {
          onBookingUpdate?.();
          throw new Error('Could not confirm the entire extension. Check the refreshed schedule.');
        }
        showToast('Extended Group', `Extended ${group.length} bookings`, 'success');
      } else {
        const end = addMinutes(parseISO(`${startDate}T${startClock}`), Number(duration));
        const updatePayload = {
          ...basePayload,
          booking_day: startDate,
          start_time: `${startClock}:00`,
          end_time: format(end, 'HH:mm:ss'),
          state,
        };

        const { data: updated, error } = await changeBookingGroup(
          prefill.booking.bulk_booking_id,
          group,
          'update',
          updatePayload,
        );
        if (error) throw error;
        if (!confirmedGroup(group, updated) || !updated) {
          onBookingUpdate?.();
          throw new Error('Could not confirm the entire group. Check the refreshed schedule.');
        }
        showToast(
          'Updated Group',
          `Updated ${updated.length} bookings for ${displayBookingDate(startDate)}, ${startClock}–${format(end, 'HH:mm')}`,
          'success',
        );
      }

      resetFormToDefaults();
      onBookingUpdate?.(staffName !== prefill?.booking?.booked_by ? staffName : undefined);
      onClose();
    } catch (err: any) {
      setSaveError(mapDatabaseError(err));
    } finally {
      setLoading(false);
    }
  };

  const analyzeChanges = () => {
    if (!prefill?.booking) return { isSharedChange: false, isIndividualChange: false, isExtension: false };

    const currentStartClock = startClock;
    const currentDuration = duration;
    const originalStart = prefill.booking.start_time.slice(0, 5);
    const s = parseISO(`${prefill.booking.booking_day}T${prefill.booking.start_time}`);
    const e = parseISO(`${prefill.booking.booking_day}T${prefill.booking.end_time}`);
    const originalDur = Math.round((e.getTime() - s.getTime()) / 60000);

    const isTimeChanged =
      startDate !== prefill.booking.booking_day ||
      currentStartClock !== originalStart ||
      parseInt(currentDuration) !== originalDur;

    const originalCourseId = prefill.booking.course_id ? String(prefill.booking.course_id) : '';
    const originalCourseName = prefill.booking.course_name ? prefill.booking.course_name : '';

    let isCourseChanged = false;
    if (selectedCourseId !== 'other') {
      isCourseChanged = selectedCourseId !== originalCourseId;
    } else {
      isCourseChanged = otherCourseName !== originalCourseName;
    }

    let isCountChanged = false;
    if (isBulkCount) {
      const raw = prefill.booking.student_numbers || '';
      const match = raw.match(/^bulk booking - [0-9a-fA-F-]+ - (\d+)$/);
      const originalCount = match ? match[1] : '';
      isCountChanged = totalStudents !== originalCount;
    }

    const isSharedChange = isTimeChanged || isCourseChanged || isCountChanged;

    const isRoomChanged = prefill.booking.room_id !== parseInt(roomId, 10);

    const isExtension = !!selectedExtension;

    return { isSharedChange, isIndividualChange: isRoomChanged, isExtension };
  };

  const validateDetails = () => {
    const length = Number(duration) + Number(selectedExtension || 0);
    const next = validateSchedule(startDate, startClock, String(length), openingHours);
    if (!roomId) next.roomId = 'Select a room.';
    if (!staffName.trim()) next.staffName = 'Enter the staff name.';
    if (!selectedCourseId) next.selectedCourseId = 'Select a course.';
    if (selectedCourseId === 'other' && !otherCourseName.trim())
      next.otherCourseName = 'Enter a course name.';
    if (isBulkCount && totalStudents && (!/^\d+$/.test(totalStudents) || Number(totalStudents) <= 0))
      next.totalStudents = 'Enter a positive whole number.';
    showFieldErrors(next);
    if (Object.keys(next).length) return false;
    if (!hoursReady) {
      setSaveError('Opening hours have not loaded. Reopen the form and try again.');
      return false;
    }
    return true;
  };

  const handleSave = async (state: 'Active' | 'Reserved' | 'Ended') => {
    setSaveError('');
    if (isBulkBooking) {
      await handleBulkSave(state);
      return;
    }

    if (!validateDetails()) return;
    if (isBulkEdit && !groupReady) {
      setSaveError('The bulk group has not loaded. Reopen the booking to try again.');
      return;
    }
    let updateScope = 'single';
    if (isBulkEdit) {
      const { isSharedChange, isIndividualChange, isExtension } = analyzeChanges();

      if (isSharedChange && isIndividualChange) {
        showToast(
          'Conflict',
          'Cannot change Room (Individual) and Time/Course/Count (Group) at the same time.',
          'error',
        );
        return;
      }

      const actions: any[] = [];

      if (isIndividualChange) {
        actions.push({ label: 'Update This Only', value: 'single', variant: 'contained' });
      } else if (isSharedChange) {
        actions.push({ label: 'Update Entire Group', value: 'group', variant: 'contained' });
      } else if (isExtension) {
        actions.push({ label: 'Extend This Only', value: 'single', variant: 'outlined' });
        actions.push({ label: 'Extend Entire Group', value: 'group', variant: 'contained' });
      } else {
        actions.push({ label: 'Update This Only', value: 'single', variant: 'outlined' });
        actions.push({ label: 'Update Entire Group', value: 'group', variant: 'contained' });
      }

      const result = await confirm({
        title: isExtension ? 'Extend Bulk Group' : 'Update Bulk Group',
        description: isSharedChange
          ? `Changes to date, time, course, or student count apply to all ${bulkGroupBookings.length} bookings. New schedule: ${displayBookingDate(startDate)}, ${startClock}–${format(addMinutes(parseISO(`${startDate}T${startClock}`), Number(duration)), 'HH:mm')}.`
          : isIndividualChange
            ? 'Room changes can only represent this individual booking.'
            : `This booking is part of a bulk group (${bulkGroupBookings.length} bookings).`,
        cancelText: 'Cancel',
        actions: actions,
      });
      if (!result) return;
      updateScope = result;
    }

    if (updateScope === 'group') {
      const { isIndividualChange } = analyzeChanges();
      if (isIndividualChange) {
        showToast('Error', 'Cannot apply room change to entire group.', 'error');
        return;
      }
      await handleBulkGroupUpdate(state);
      return;
    }

    const dur = Number(duration);
    const parseTime = (time: string) => timeMinutes(time.slice(0, 5));
    const bookingStartMins = parseTime(startClock);
    const bookingEndMins = bookingStartMins + dur;
    if (!availabilityReady) {
      showToast('Unavailable', 'Availability has not loaded for this date. Please try again.', 'info');
      return;
    }
    const bookingsToDelete: number[] = [];
    if (!isBulkBooking) {
      const hasCollision = dayBookings.some((b) => {
        if (String(b.room_id) !== String(roomId)) return false;
        if (prefill?.booking && String(b.id) === String(prefill.booking.id)) return false;

        const bStart = parseTime(b.start_time);
        const bEnd = parseTime(b.end_time);

        const overlaps = bookingStartMins < bEnd && bookingEndMins > bStart;

        if (overlaps) {
          if (isReclaimableReservation(b, roomRequest)) {
            // Late bookings can be reclaimed atomically inside the save transaction.
            const candidateId = Number(b.id);
            if (!bookingsToDelete.includes(candidateId)) {
              bookingsToDelete.push(candidateId);
            }
            return false;
          }
          return true; // Hard collision
        }
        return false;
      });

      if (hasCollision) {
        showToast('Unavailable', 'This time slot is already booked.', 'error');
        return;
      }

      if (bookingsToDelete.length > 0) {
        const ok = await confirm({
          title: 'Overwrite Late Booking?',
          description: 'This room will delete the late booking. Do you wanna proceed?',
          confirmText: 'Yes',
          cancelText: 'No',
        });
        if (!ok) return;
      }
    }

    const borrowed = Object.keys(selectedBorrowed).filter((k) => selectedBorrowed[k]);

    if (state === 'Ended' && borrowed.length > 0) {
      const lowercasedItems = borrowed.map((item) => item.toLowerCase());
      const itemsList = lowercasedItems.join(', ');
      const returned = await confirm({
        title: 'Confirm Return',
        description: `Are ${itemsList} returned?`,
        confirmText: 'Yes',
        cancelText: 'No',
      });
      if (!returned) return;
    }

    setLoading(true);
    try {
      const start = parseISO(`${startDate}T${startClock}`);

      const extensionMins = selectedExtension ? parseInt(selectedExtension, 10) : 0;

      const originalDuration = parseInt(duration, 10);
      let end = addMinutes(start, originalDuration);

      const extendedEnd = addMinutes(end, extensionMins);

      if (state === 'Ended' && extensionMins === 0) {
        const now = await getTime();
        const m = now.getMinutes();
        const roundedM = Math.round(m / 30) * 30;
        now.setMinutes(roundedM);
        now.setSeconds(0);
        now.setMilliseconds(0);

        if (now < end) {
          if (now <= start) {
            if (prefill?.booking) {
              const { error } = await deleteBooking(prefill.booking);
              if (error) throw error;
              showToast('Deleted', 'Booking deleted.', 'info');
            } else {
              showToast('Not Saved', 'Booking would end before start time.', 'info');
            }
            resetFormToDefaults();
            onBookingUpdate?.(
              undefined,
              prefill?.booking
                ? { date: prefill.booking.booking_day, removeIds: [String(prefill.booking.id)] }
                : undefined,
            );
            onClose();
            return;
          } else {
            end = now;
          }
        }
      } else if (!prefill?.booking && extensionMins > 0) {
        end = extendedEnd;
      }

      const booking_day = startDate;
      const reclaimNow = bookingsToDelete.length > 0 ? format(await getTime(), 'yyyy-MM-dd HH:mm:ss') : null;

      const basePayload: any = {
        room_id: parseInt(roomId, 10),
        booking_day,
        student_numbers: studentNumbers || null,
        borrowed_items: borrowed,
        booked_by: staffName,
      };

      if (selectedCourseId && selectedCourseId !== 'other') {
        basePayload.course_id = parseInt(selectedCourseId, 10);
        basePayload.course_name = null;
      } else if (selectedCourseId === 'other') {
        basePayload.course_id = null;
        basePayload.course_name = otherCourseName || null;
      } else {
        basePayload.course_id = null;
        basePayload.course_name = null;
      }

      const matchedCourse =
        basePayload.course_id != null
          ? (courses.find((c) => Number(c.id) === Number(basePayload.course_id)) ?? null)
          : null;
      const buildConfirmedRow = (
        id: string | number,
        rowStart: string,
        rowEnd: string,
        rowState: 'Active' | 'Reserved' | 'Ended',
      ): GridBookingRow => ({
        id: String(id),
        room_id: String(basePayload.room_id),
        booking_day,
        start_time: `${booking_day}T${rowStart}`,
        end_time: `${booking_day}T${rowEnd}`,
        booked_by: basePayload.booked_by,
        student_numbers: basePayload.student_numbers,
        course_id: basePayload.course_id,
        course_name: basePayload.course_name,
        course: matchedCourse
          ? {
              id: Number(matchedCourse.id),
              name: String(matchedCourse.name),
              color_hex: matchedCourse.color_hex ?? null,
            }
          : null,
        state: rowState,
        borrowed_items: basePayload.borrowed_items,
      });

      const startStr = format(start, 'HH:mm:ss');
      const endStr = format(end, 'HH:mm:ss');
      const extendedEndStr = format(extendedEnd, 'HH:mm:ss');
      const updatedStaffName = staffName !== prefill?.booking?.booked_by ? staffName : undefined;

      if (prefill?.booking) {
        const previousDate =
          prefill.booking.booking_day && prefill.booking.booking_day !== booking_day
            ? String(prefill.booking.booking_day)
            : undefined;
        if (extensionMins > 0) {
          // Atomically end the existing booking and create the new active extension.
          const { data: newBookingId, error: extendError } = await extendBooking({
            p_expected: prefill.booking,
            p_booking_id: Number(prefill.booking.id),
            p_room_id: basePayload.room_id,
            p_course_id: basePayload.course_id,
            p_course_name: basePayload.course_name,
            p_booking_day: booking_day,
            p_start_time: startStr,
            p_end_time: endStr,
            p_extended_end_time: extendedEndStr,
            p_student_numbers: basePayload.student_numbers,
            p_borrowed_items: basePayload.borrowed_items,
            p_booked_by: basePayload.booked_by,
            p_reclaim_ids: bookingsToDelete.length > 0 ? bookingsToDelete : null,
            p_reclaim_now: reclaimNow,
          });
          if (extendError) throw extendError;
          if (!newBookingId) {
            onBookingUpdate?.();
            throw new Error('Extension unconfirmed. Check the refreshed schedule.');
          }
          // Omit unconfirmed reclaim candidate removals; background reconciliation syncs deleted rows.
          const confirmedPatch: ConfirmedSchedulePatchInput | undefined = {
            date: booking_day,
            previousDate,
            upsert: [
              buildConfirmedRow(prefill.booking.id, startStr, endStr, 'Ended'),
              buildConfirmedRow(newBookingId, endStr, extendedEndStr, 'Active'),
            ],
          };
          onBookingUpdate?.(updatedStaffName, confirmedPatch);
          showToast('Extended', 'Booking extended (new session created)', 'success');

          if (isLoggingEnabled()) {
            const bEnd = end;
            void getTime().then((exactNow) => {
              void logEvent('state_change', {
                type: 'extended',
                state: 'active_to_ended',
                time: isSameDay(exactNow, bEnd) ? differenceInMinutes(exactNow, bEnd) : 1000,
              });
            });
            void logEvent('booking_create', {
              type: 'extension',
              rank: null,
              name_entered: isNameManuallyTyped ? 'manual' : 'auto',
              state: 'active',
              time: creationStartTime ? (Date.now() - creationStartTime) / 1000 : 0,
            });
          }
        } else {
          let confirmedPatch: ConfirmedSchedulePatchInput;
          if (bookingsToDelete.length > 0) {
            const { data: savedId, error } = await saveBookingWithReclaim({
              p_booking_id: Number(prefill.booking.id),
              p_expected: prefill.booking,
              p_room_id: basePayload.room_id,
              p_course_id: basePayload.course_id,
              p_course_name: basePayload.course_name,
              p_booking_day: booking_day,
              p_start_time: startStr,
              p_end_time: endStr,
              p_student_numbers: basePayload.student_numbers,
              p_borrowed_items: basePayload.borrowed_items,
              p_booked_by: basePayload.booked_by,
              p_state: state,
              p_reclaim_ids: bookingsToDelete,
              p_reclaim_now: reclaimNow,
            });
            if (error) throw error;
            if (savedId !== Number(prefill.booking.id)) {
              onBookingUpdate?.();
              throw new Error('Update unconfirmed. Check the refreshed schedule.');
            }
            // Omit unconfirmed reclaim candidate removals; background reconciliation syncs deleted rows.
            confirmedPatch = {
              date: booking_day,
              previousDate,
              upsert: [buildConfirmedRow(savedId, startStr, endStr, state)],
            };
          } else {
            const payload = {
              ...basePayload,
              start_time: startStr,
              end_time: endStr,
              state,
            };
            const { data: updatedRow, error } = await updateBooking(prefill.booking, payload);
            if (error) throw error;
            confirmedPatch = {
              date: booking_day,
              previousDate,
              upsert: [buildConfirmedRow(updatedRow?.id ?? prefill.booking.id, startStr, endStr, state)],
            };
          }
          onBookingUpdate?.(updatedStaffName, confirmedPatch);
          showToast('Updated', 'Booking updated', 'success');

          if (state !== prefill.booking.state && isLoggingEnabled()) {
            const prevBooking = prefill.booking;
            void getTime().then((exactNow) => {
              let timeDiff = 0;
              let targetState: 'reserved_to_active' | 'active_to_ended' | null = null;

              if (prevBooking.state === 'Reserved' && state === 'Active') {
                const bStart = parseISO(`${prevBooking.booking_day}T${prevBooking.start_time}`);
                timeDiff = isSameDay(exactNow, bStart) ? differenceInMinutes(exactNow, bStart) : 1000;
                targetState = 'reserved_to_active';
              } else if (prevBooking.state === 'Active' && state === 'Ended') {
                const bEnd = parseISO(`${prevBooking.booking_day}T${prevBooking.end_time}`);
                timeDiff = isSameDay(exactNow, bEnd) ? differenceInMinutes(exactNow, bEnd) : 1000;
                targetState = 'active_to_ended';
              }

              if (targetState) {
                void logEvent('state_change', {
                  type: 'manual',
                  state: targetState,
                  time: timeDiff,
                });
              }
            });
          }
        }
      } else {
        let confirmedPatch: ConfirmedSchedulePatchInput | undefined;
        if (bookingsToDelete.length > 0) {
          const { data: savedId, error } = await saveBookingWithReclaim({
            p_booking_id: null,
            p_room_id: basePayload.room_id,
            p_course_id: basePayload.course_id,
            p_course_name: basePayload.course_name,
            p_booking_day: booking_day,
            p_start_time: startStr,
            p_end_time: endStr,
            p_student_numbers: basePayload.student_numbers,
            p_borrowed_items: basePayload.borrowed_items,
            p_booked_by: basePayload.booked_by,
            p_state: state,
            p_reclaim_ids: bookingsToDelete,
            p_reclaim_now: reclaimNow,
          });
          if (error) throw error;
          // Omit unconfirmed reclaim candidate removals; background reconciliation syncs deleted rows.
          if (!savedId) {
            onBookingUpdate?.();
            throw new Error('Booking unconfirmed. Check the refreshed schedule.');
          } else {
            confirmedPatch = {
              date: booking_day,
              upsert: [buildConfirmedRow(savedId, startStr, endStr, state)],
            };
          }
        } else {
          const payload = {
            ...basePayload,
            start_time: startStr,
            end_time: endStr,
            state,
          };
          const { data: createdRows, error } = await createBookings(payload);
          if (error) throw error;
          if (createdRows?.[0]?.id != null) {
            confirmedPatch = {
              date: booking_day,
              upsert: [buildConfirmedRow(createdRows[0].id, startStr, endStr, state)],
            };
          }
        }
        onBookingUpdate?.(updatedStaffName, confirmedPatch);
        showToast('Saved', 'Booking created', 'success');

        if (isLoggingEnabled()) {
          void logEvent('booking_create', {
            type: isSmartSelecting ? 'smart' : 'manual',
            rank: isSmartSelecting ? currentRankIndex + 1 : null,
            name_entered: isNameManuallyTyped ? 'manual' : 'auto',
            state: (state as string).toLowerCase() as any,
            time: creationStartTime ? (Date.now() - creationStartTime) / 1000 : 0,
          });
        }
      }

      if (state === 'Active') {
        const { data: autoEndedBookings, error: _autoEndError } = await endEarlierBookings(
          startStr,
          startDate,
          roomId,
          { state: 'Ended' },
        );

        if (_autoEndError || !Array.isArray(autoEndedBookings)) {
          showToast('Booking saved', 'Earlier bookings could not be ended. Check the schedule.', 'error');
        } else if (autoEndedBookings && autoEndedBookings.length > 0) {
          const endedIds = autoEndedBookings.map((b) => String(b.id));
          onBookingUpdate?.(undefined, { date: booking_day, markEndedIds: endedIds });
          if (isLoggingEnabled()) {
            void getTime().then((exactNow) => {
              for (const b of autoEndedBookings) {
                const bEnd = parseISO(`${startDate}T${b.end_time}`);
                const diffMins = isSameDay(exactNow, bEnd) ? differenceInMinutes(exactNow, bEnd) : 1000;
                void logEvent('state_change', {
                  type: 'auto',
                  state: 'active_to_ended',
                  time: diffMins,
                });
              }
            });
          }
        }
      }

      resetFormToDefaults();
      onClose();
    } catch (err: any) {
      setSaveError(mapDatabaseError(err));
    } finally {
      setLoading(false);
    }
  };

  const addBulkDate = () =>
    setBulkDates((previous) => [...previous, { id: crypto.randomUUID(), start: '', end: '' }]);

  const addBulkTime = () =>
    setBulkTimes((previous) => [...previous, { id: crypto.randomUUID(), start: '', end: '' }]);

  const updateBulkDate = (id: string, field: 'start' | 'end', value: string) =>
    setBulkDates((previous) => previous.map((row) => (row.id === id ? { ...row, [field]: value } : row)));

  const updateBulkTime = (id: string, field: 'start' | 'end', value: string) =>
    setBulkTimes((previous) => previous.map((row) => (row.id === id ? { ...row, [field]: value } : row)));

  const removeRange = (kind: 'date' | 'time', id: string, index: number) => {
    const rows = kind === 'date' ? bulkDates : bulkTimes;
    const next = rows.filter((row) => row.id !== id);
    (kind === 'date' ? setBulkDates : setBulkTimes)(next);
    const focusId = next[Math.min(index, next.length - 1)]?.id;
    requestAnimationFrame(() =>
      document.getElementById(focusId ? `${focusId}-start` : `add-${kind}-range`)?.focus(),
    );
  };

  const rangeErrors = validateBulkRanges(bulkDates, bulkTimes, openingHours);

  const toggleBulkRoom = (rId: string) => {
    clearFieldError('bulkRooms');
    setBulkRoomIds((prev) => (prev.includes(rId) ? prev.filter((id) => id !== rId) : [...prev, rId]));
  };

  const handleBulkSave = async (state: 'Active' | 'Reserved' | 'Ended') => {
    const newErrors = validateBulkRanges(bulkDates, bulkTimes, openingHours);
    if (!bulkDates.length) newErrors.bulkDates = 'Add at least one date range.';
    if (!bulkTimes.length) newErrors.bulkTimes = 'Add at least one time range.';
    if (!bulkRoomIds.length) newErrors.bulkRooms = 'Select at least one room.';
    if (!staffName.trim()) newErrors.staffName = 'Enter the staff name.';
    if (!selectedCourseId) newErrors.selectedCourseId = 'Select a course.';
    if (selectedCourseId === 'other' && !otherCourseName.trim())
      newErrors.otherCourseName = 'Enter a course name.';
    showFieldErrors(newErrors);
    if (Object.keys(newErrors).length) {
      showToast('Check the form', 'Correct the highlighted fields. Every range must be complete.', 'error');
      return;
    }
    if (!hoursReady) {
      setSaveError('Opening hours have not loaded. Reopen the form and try again.');
      return;
    }

    setLoading(true);
    try {
      const bookingsToInsert: any[] = [];
      for (const dateRange of bulkDates) {
        const startD = parseISO(dateRange.start);
        const endD = parseISO(dateRange.end);
        const days = eachDayOfInterval({ start: startD, end: endD });
        for (const day of days) {
          const dayStr = format(day, 'yyyy-MM-dd');
          for (const timeRange of bulkTimes) {
            const tStart = timeRange.start;
            const tEnd = timeRange.end;

            const clumpId = crypto.randomUUID();

            for (const rId of bulkRoomIds) {
              const payload: any = {
                room_id: parseInt(rId, 10),
                start_time: tStart + ':00',
                end_time: tEnd + ':00',
                booking_day: dayStr,
                student_numbers: null,
                borrowed_items: [],
                booked_by: staffName,
                state: state,
                bulk_booking_id: clumpId,
              };
              if (selectedCourseId && selectedCourseId !== 'other') {
                payload.course_id = parseInt(selectedCourseId, 10);
                payload.course_name = null;
              } else if (selectedCourseId === 'other') {
                payload.course_id = null;
                payload.course_name = otherCourseName || null;
              } else {
                payload.course_id = null;
                payload.course_name = null;
              }
              bookingsToInsert.push(payload);
            }
          }
        }
      }
      if (bookingsToInsert.length === 0) {
        showToast('No bookings', 'Check ranges', 'info');
        return;
      }
      const { error } = await createBookings(bookingsToInsert);
      if (error) throw error;
      showToast('Saved', `${bookingsToInsert.length} bookings created`, 'success');
      resetFormToDefaults();
      onBookingUpdate?.(staffName !== prefill?.booking?.booked_by ? staffName : undefined);
      onClose();
    } catch (err: any) {
      console.error(err);
      setSaveError(mapDatabaseError(err));
    } finally {
      setLoading(false);
    }
  };

  const resetFormToDefaults = () => {
    setRoomId('');
    setStartDate(() => format(new Date(), 'yyyy-MM-dd'));
    const nowInit = new Date();
    nowInit.setMinutes(Math.round(nowInit.getMinutes() / 30) * 30);
    setStartClock(format(nowInit, 'HH:mm'));
    setDuration('30');
    setStaffName(defaultStaffName);
    setStudentNumbers('');
    setSelectedCourseId('');
    setOtherCourseName('');
    setSelectedBorrowed({});
    setBorrowableItems([]);
    setSelectedState('Active');
    setIsBulkBooking(false);
    setBulkDates([{ id: crypto.randomUUID(), start: '', end: '' }]);
    setBulkTimes([{ id: crypto.randomUUID(), start: '', end: '' }]);
    setBulkRoomIds([]);
    setIsSmartSelecting(false);
    setRankedRooms([]);
    setCurrentRankIndex(0);
    setErrors({});
    setSaveError('');
  };

  const handleDelete = async () => {
    if (!prefill?.booking?.id) return;
    const isGroup = prefill.booking.bulk_booking_id;
    if (isGroup && !groupReady) {
      setSaveError('Wait for the group to load or reopen this booking.');
      return;
    }

    let scope = 'single';
    if (isGroup) {
      const result = await confirm({
        title: 'Delete Booking',
        description: `This booking is part of a bulk group (${bulkGroupBookings.length} bookings).`,
        cancelText: 'Cancel',
        actions: [
          { label: 'Delete This Only', value: 'single', variant: 'outlined', color: 'error' },
          { label: 'Delete Entire Group', value: 'group', variant: 'contained', color: 'error' },
        ],
      });
      if (!result) return;
      scope = result;
    } else {
      const ok = await confirm({
        title: 'Delete Booking',
        description: 'Delete this booking?',
        confirmText: 'Delete',
        cancelText: 'Cancel',
      });
      if (!ok) return;
    }

    setLoading(true);
    try {
      let deletedIds: string[] = [];
      if (scope === 'group') {
        const { data, error } = await changeBookingGroup(
          prefill.booking.bulk_booking_id,
          bulkGroupBookings,
          'delete',
        );
        if (error) throw error;
        if (!data || !confirmedGroup(bulkGroupBookings, data)) {
          onBookingUpdate?.();
          setSaveError(
            'Could not confirm the entire group deletion. Check the refreshed schedule before retrying.',
          );
          return;
        }
        deletedIds = data.map((row: { id: string | number }) => String(row.id));
      } else {
        const { error } = await deleteBooking(prefill.booking);
        if (error) throw error;
        deletedIds = [String(prefill.booking.id)];
      }
      showToast('Deleted', 'Booking deleted', 'info');
      onBookingUpdate?.(
        undefined,
        deletedIds.length > 0 ? { date: prefill.booking.booking_day, removeIds: deletedIds } : undefined,
      );
      onClose();
    } catch (err: any) {
      showToast('Delete failed', err?.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const roomStatusById = useMemo(() => {
    const map = new Map<string, { color: string; text: string } | null>();
    if (!availabilityReady || !hoursReady || !startClock || !startDate) return map;
    const byRoom = new Map<string, typeof dayBookings>();
    for (const booking of dayBookings) {
      const key = String(booking.room_id);
      const list = byRoom.get(key);
      if (list) list.push(booking);
      else byRoom.set(key, [booking]);
    }
    const describe = (minutes: number) =>
      minutes < 60 ? minutes + ' minutes' : Math.floor(minutes / 60) + ' hr+';
    for (const room of rooms) {
      const rId = String(room.id);
      const status = getRoomAvailability(rId, byRoom.get(rId) ?? [], roomRequest);
      if (status.occupied) {
        map.set(rId, {
          color: status.reserved ? 'warning.light' : 'error.main',
          text: status.reserved ? 'Reserved' : 'Occupied',
        });
      } else if (status.minutesAvailable === 0) {
        map.set(rId, { color: 'text.secondary', text: 'Outside opening hours' });
      } else if (status.lateMinutes) {
        map.set(rId, { color: 'warning.main', text: describe(status.lateMinutes) + ' late' });
      } else if (status.overdueMinutes) {
        map.set(rId, { color: 'error.main', text: 'Overdue ' + describe(status.overdueMinutes) });
      } else if (status.minutesAvailable <= 120) {
        const h = Math.floor(status.minutesAvailable / 60);
        const m = status.minutesAvailable % 60;
        map.set(rId, {
          color: 'text.primary',
          text: 'Available for ' + (h ? h + ' hr' : '') + (h && m ? ' ' : '') + (m ? m + ' min' : ''),
        });
      } else {
        map.set(rId, null);
      }
    }
    return map;
  }, [availabilityReady, hoursReady, startClock, startDate, dayBookings, rooms, roomRequest]);

  const getRoomStatus = (rId: string) => roomStatusById.get(rId) ?? null;

  const shouldHighlightReserve = useMemo(() => {
    if (!startDate || !startClock) return false;
    try {
      const selectedTime = parseISO(`${startDate}T${startClock}`);
      const roundedCurrent = new Date(currentTime);
      roundedCurrent.setMinutes(Math.round(roundedCurrent.getMinutes() / 30) * 30);
      roundedCurrent.setSeconds(0);
      return roundedCurrent < selectedTime;
    } catch (e) {
      return false;
    }
  }, [currentTime, startDate, startClock]);

  const helpDescription =
    'Dates use day/month/year (DD/MM/YYYY), for example 16/12/2026. Times use 24-hour HH:mm in 30-minute intervals, for example 08:00 or 08:30.' +
    (isBulkBooking
      ? ' Date ranges include both the first and last day. Each time range applies to every selected day and room.'
      : '');
  return {
    handleSave,
    addBulkDate,
    addBulkTime,
    updateBulkDate,
    updateBulkTime,
    removeRange,
    rangeErrors,
    toggleBulkRoom,
    handleDelete,
    getRoomStatus,
    shouldHighlightReserve,
    helpDescription,
  };
}
