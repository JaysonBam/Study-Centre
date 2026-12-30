import {
  getRequiredOperationHours,
  getSaturdayHours,
  getRequiredTestingClock,
  saveSetting,
} from '@/api/settings';
import { listCourses, deleteCourses, updateCourse, createCourses } from '@/api/courses';
import { listRooms, deleteRooms, updateRoom, createRooms } from '@/api/rooms';
import { isBookingDate, isBookingTime } from '@/shared/lib/bookingEntry';
import { useState, useEffect } from 'react';
import { Typography } from '@mui/material';
import { useLayout } from '@/shared/context/LayoutContext';
import { RoomRow, CourseRow } from '../model/settingsEditorModel';

export function useSettingsEditor() {
  const { setHeaderContent } = useLayout();

  const [savingAll, setSavingAll] = useState(false);

  const [loadingRooms, setLoadingRooms] = useState(false);

  const [loadingCourses, setLoadingCourses] = useState(false);

  const [rooms, setRooms] = useState<RoomRow[]>([]);

  const [courses, setCourses] = useState<CourseRow[]>([]);

  const [deletedRoomIds, setDeletedRoomIds] = useState<number[]>([]);

  const [deletedCourseIds, setDeletedCourseIds] = useState<number[]>([]);

  const [borrowableInputs, setBorrowableInputs] = useState<Record<number, string>>({});

  const [opStart, setOpStart] = useState('08:00');

  const [opEnd, setOpEnd] = useState('17:00');

  const [satEnabled, setSatEnabled] = useState(false);

  const [satStart, setSatStart] = useState('09:00');

  const [satEnd, setSatEnd] = useState('13:00');

  const [testingEnabled, setTestingEnabled] = useState(false);

  const [testingDate, setTestingDate] = useState(() => new Date().toISOString().slice(0, 10));

  const [testingTime, setTestingTime] = useState(() => new Date().toTimeString().slice(0, 5));

  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>(
    {
      open: false,
      message: '',
      severity: 'success',
    },
  );

  useEffect(() => {
    let cancelled = false;
    setHeaderContent(
      <Typography variant="h6" component="div" sx={{ flexGrow: 1, fontWeight: 600 }}>
        System Settings
      </Typography>,
    );
    void loadAll(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [setHeaderContent]);

  const handleCloseSnackbar = () => setSnackbar({ ...snackbar, open: false });

  async function loadAll(isCancelled: () => boolean = () => false) {
    await Promise.all([fetchRooms(isCancelled), fetchCourses(isCancelled), fetchSettings(isCancelled)]);
  }

  async function fetchRooms(isCancelled: () => boolean = () => false) {
    setLoadingRooms(true);
    const { data, error } = await listRooms();
    if (isCancelled()) return;
    setLoadingRooms(false);
    if (error) {
      setSnackbar({ open: true, message: 'Failed to load rooms: ' + error.message, severity: 'error' });
      return;
    }
    const rows = ((data ?? []) as RoomRow[]).sort((a, b) => a.name.localeCompare(b.name));
    setRooms(rows);

    const borrowMap: Record<number, string> = {};
    rows.forEach((r) => {
      borrowMap[r.id] = (r.borrowable_items ?? []).join(', ');
    });
    setBorrowableInputs(borrowMap);
  }

  async function fetchCourses(isCancelled: () => boolean = () => false) {
    setLoadingCourses(true);
    const { data, error } = await listCourses();
    if (isCancelled()) return;
    setLoadingCourses(false);
    if (error) {
      setSnackbar({ open: true, message: 'Failed to load courses: ' + error.message, severity: 'error' });
      return;
    }
    setCourses(((data ?? []) as CourseRow[]).sort((a, b) => a.name.localeCompare(b.name)));
  }

  async function fetchSettings(isCancelled: () => boolean = () => false) {
    const [hoursResult, satResult, testResult] = await Promise.all([
      getRequiredOperationHours(),
      getSaturdayHours(),
      getRequiredTestingClock(),
    ]);
    if (isCancelled()) return;

    const firstLoadError = [hoursResult.error, satResult.error, testResult.error].find(
      (err) => err && err.code !== 'PGRST116',
    );
    if (firstLoadError) {
      setSnackbar({
        open: true,
        message: 'Failed to load settings: ' + firstLoadError.message,
        severity: 'error',
      });
    }

    if (hoursResult.data?.value) {
      const v = hoursResult.data.value as any;
      if (v.start) setOpStart(v.start);
      if (v.end) setOpEnd(v.end);
    }

    if (satResult.data?.value) {
      const v = satResult.data.value as any;
      if (typeof v.enabled === 'boolean') setSatEnabled(!!v.enabled);
      if (v.start) setSatStart(v.start);
      if (v.end) setSatEnd(v.end);
    }

    if (testResult.data?.value) {
      const v = testResult.data.value as any;
      if (typeof v.enabled === 'boolean') setTestingEnabled(!!v.enabled);
      if (v.date) setTestingDate(v.date);
      if (v.time) setTestingTime(v.time);
    }
  }

  async function createCourse(name: string, color_hex?: string) {
    const tempId = -Date.now() - Math.floor(Math.random() * 1000);
    setCourses((s) => [...s, { id: tempId, name, color_hex: color_hex ?? null }]);
  }

  async function deleteCourse(id: number) {
    setCourses((s) => s.filter((c) => c.id !== id));
    if (id > 0) setDeletedCourseIds((s) => [...s, id]);
  }

  async function deleteRoom(id: number) {
    setRooms((s) => s.filter((r) => r.id !== id));
    setBorrowableInputs((s) => {
      const copy = { ...s };
      delete copy[id];
      return copy;
    });
    if (id > 0) setDeletedRoomIds((s) => [...s, id]);
  }

  function handleToggleRoomField(id: number, field: 'is_available', value: boolean) {
    setRooms((s) => s.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  }

  async function createRoom(payload: {
    name: string;
    max_people?: number | null;
    min_people?: number | null;
    borrowable_items?: string[] | null;
    dynamic_labels?: string[] | null;
    is_available?: boolean | null;
  }) {
    const tempId = -Date.now() - Math.floor(Math.random() * 1000);
    const newRoom: RoomRow = {
      id: tempId,
      name: payload.name,
      max_people: payload.max_people ?? null,
      min_people: payload.min_people ?? null,
      borrowable_items: payload.borrowable_items ?? null,
      dynamic_labels: payload.dynamic_labels ?? null,
      is_available: payload.is_available ?? null,
    };
    setRooms((s) => [...s, newRoom]);
    setBorrowableInputs((s) => ({ ...s, [newRoom.id]: (newRoom.borrowable_items ?? []).join(', ') }));
  }

  async function saveAllRooms() {
    if (
      !isBookingTime(opStart) ||
      !isBookingTime(opEnd) ||
      opEnd <= opStart ||
      (satEnabled && (!isBookingTime(satStart) || !isBookingTime(satEnd) || satEnd <= satStart)) ||
      (testingEnabled && (!isBookingDate(testingDate) || !isBookingTime(testingTime)))
    ) {
      setSnackbar({
        open: true,
        message:
          'Check the date and times. Use DD/MM/YYYY and HH:mm; closing time must be after opening time.',
        severity: 'error',
      });
      return;
    }
    setSavingAll(true);
    try {
      const parseBorrowable = (row: RoomRow) => {
        const rawBorrow = borrowableInputs[row.id];
        const parsedBorrow =
          rawBorrow !== undefined
            ? rawBorrow
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : (row.borrowable_items ?? null);
        return Array.isArray(parsedBorrow) ? (parsedBorrow.length ? parsedBorrow : null) : null;
      };

      if (deletedRoomIds.length) {
        const { data: deleted, error } = await deleteRooms(deletedRoomIds);
        if (error) throw error;
        const deletedIds = new Set((deleted ?? []).map((row) => row.id));
        const remainingRoomIds = deletedRoomIds.filter((id) => !deletedIds.has(id));
        setDeletedRoomIds(remainingRoomIds);
        if (remainingRoomIds.length > 0) {
          throw new Error('Could not delete one or more rooms. Check your permissions and try again.');
        }
      }

      if (deletedCourseIds.length) {
        const { data: deleted, error } = await deleteCourses(deletedCourseIds);
        if (error) throw error;
        const deletedIds = new Set((deleted ?? []).map((row) => row.id));
        const remainingCourseIds = deletedCourseIds.filter((id) => !deletedIds.has(id));
        setDeletedCourseIds(remainingCourseIds);
        if (remainingCourseIds.length > 0) {
          throw new Error('Could not delete one or more courses. Check your permissions and try again.');
        }
      }

      const newRooms = rooms.filter((r) => r.id < 0);
      const existingRooms = rooms.filter((r) => r.id > 0);

      const roomUpdateResults = await Promise.allSettled(
        existingRooms.map(async (row) => {
          const payload = {
            name: row.name,
            max_people: row.max_people ?? null,
            min_people: row.min_people ?? null,
            borrowable_items: parseBorrowable(row),
            is_available: row.is_available ?? null,
          };
          const { data: updated, error } = await updateRoom(row.id, payload);
          if (error) throw error;
          if (!updated?.length) {
            throw new Error(`Could not update room "${row.name}".`);
          }
        }),
      );
      const failedRoomUpdate = roomUpdateResults.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failedRoomUpdate) throw failedRoomUpdate.reason;

      if (newRooms.length) {
        const insertPayloads = newRooms.map((row) => ({
          name: row.name,
          max_people: row.max_people ?? null,
          min_people: row.min_people ?? null,
          borrowable_items: parseBorrowable(row),
          is_available: row.is_available ?? null,
          ...(row.dynamic_labels ? { dynamic_labels: row.dynamic_labels } : {}),
        }));
        const { data: created, error } = await createRooms(insertPayloads);
        if (error) throw error;
        const createdRows = (created ?? []) as RoomRow[];
        if (createdRows.length !== newRooms.length) {
          throw new Error('Could not create all new rooms.');
        }
        const tempToCreated = new Map<number, RoomRow>(
          newRooms.map((row, index) => [row.id, createdRows[index]]),
        );
        setRooms((current) =>
          current.map((row) => {
            const saved = tempToCreated.get(row.id);
            return saved ? { ...row, id: saved.id } : row;
          }),
        );
        setBorrowableInputs((current) => {
          const next = { ...current };
          for (const [tempId, saved] of tempToCreated) {
            if (tempId in next) {
              next[saved.id] = next[tempId];
              delete next[tempId];
            }
          }
          return next;
        });
      }

      const newCourses = courses.filter((c) => c.id < 0);
      const existingCourses = courses.filter((c) => c.id > 0);

      const courseUpdateResults = await Promise.allSettled(
        existingCourses.map(async (course) => {
          const { data: updated, error } = await updateCourse(course.id, {
            name: course.name,
            color_hex: course.color_hex ?? null,
          });
          if (error) throw error;
          if (!updated?.length) {
            throw new Error(`Could not update course "${course.name}".`);
          }
        }),
      );
      const failedCourseUpdate = courseUpdateResults.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failedCourseUpdate) throw failedCourseUpdate.reason;

      if (newCourses.length) {
        const { data: created, error } = await createCourses(
          newCourses.map((c) => ({ name: c.name, color_hex: c.color_hex ?? null })),
        );
        if (error) throw error;
        const createdRows = (created ?? []) as CourseRow[];
        if (createdRows.length !== newCourses.length) {
          throw new Error('Could not create all new courses.');
        }
        const tempToCreated = new Map<number, CourseRow>(
          newCourses.map((row, index) => [row.id, createdRows[index]]),
        );
        setCourses((current) =>
          current.map((row) => {
            const saved = tempToCreated.get(row.id);
            return saved ? { ...row, id: saved.id } : row;
          }),
        );
      }

      const hoursPayload = { start: opStart, end: opEnd };
      const { error: hoursError } = await saveSetting({ key: 'operation_hours', value: hoursPayload });
      if (hoursError) throw hoursError;

      const satPayload = { enabled: satEnabled, start: satStart, end: satEnd };
      const { error: satError } = await saveSetting({ key: 'saturday_hours', value: satPayload });
      if (satError) throw satError;

      const testingPayload = { enabled: testingEnabled, date: testingDate, time: testingTime };
      const { error: testingError } = await saveSetting({ key: 'testing_clock', value: testingPayload });
      if (testingError) throw testingError;

      await Promise.all([fetchRooms(), fetchCourses()]);
      setDeletedRoomIds([]);
      setDeletedCourseIds([]);
      setSnackbar({ open: true, message: 'All settings saved successfully', severity: 'success' });
    } catch (err: any) {
      setSnackbar({
        open: true,
        message: 'Error saving settings: ' + (err?.message || 'Unexpected error'),
        severity: 'error',
      });
    } finally {
      setSavingAll(false);
    }
  }
  return {
    savingAll,
    loadingRooms,
    loadingCourses,
    rooms,
    setRooms,
    courses,
    setCourses,
    borrowableInputs,
    setBorrowableInputs,
    opStart,
    setOpStart,
    opEnd,
    setOpEnd,
    satEnabled,
    setSatEnabled,
    satStart,
    setSatStart,
    satEnd,
    setSatEnd,
    testingEnabled,
    setTestingEnabled,
    testingDate,
    setTestingDate,
    testingTime,
    setTestingTime,
    snackbar,
    handleCloseSnackbar,
    createCourse,
    deleteCourse,
    deleteRoom,
    handleToggleRoomField,
    createRoom,
    saveAllRooms,
  };
}
