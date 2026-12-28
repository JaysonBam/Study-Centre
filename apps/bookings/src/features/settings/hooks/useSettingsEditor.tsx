import {
  getRequiredOperationHours,
  getSaturdayHours,
  getRequiredTestingClock,
  saveSetting,
} from '@/api/settings';
import { listCourses, deleteCourses, updateCourse, createCourses } from '@/api/courses';
import { listRooms, writeRoom, createRooms } from '@/api/rooms';
import { isBookingDate, isBookingTime } from '@/shared/lib/bookingEntry';
import { useState, useEffect, useRef, useCallback } from 'react';
import { Typography } from '@mui/material';
import { useLayout } from '@/shared/context/LayoutContext';
import { RoomRow, CourseRow } from '../model/settingsEditorModel';

export function useSettingsEditor() {
  const { setHeaderContent } = useLayout();

  const savedRooms = useRef(new Map<number, RoomRow>());
  const savedCourses = useRef(new Map<number, CourseRow>());
  const savedSettings = useRef(new Map<string, string>());
  const originalSettings = useRef(new Map<string, unknown>());
  const [ready, setReady] = useState(false);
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
    const loaded = await Promise.all([
      fetchRooms(isCancelled),
      fetchCourses(isCancelled),
      fetchSettings(isCancelled),
    ]);
    if (!isCancelled()) setReady(loaded.every(Boolean));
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
    savedRooms.current = new Map(rows.map((row) => [row.id, row]));
    setRooms(rows);

    const borrowMap: Record<number, string> = {};
    rows.forEach((r) => {
      borrowMap[r.id] = (r.borrowable_items ?? []).join(', ');
    });
    setBorrowableInputs(borrowMap);
    return true;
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
    const rows = ((data ?? []) as CourseRow[]).sort((a, b) => a.name.localeCompare(b.name));
    savedCourses.current = new Map(rows.map((row) => [row.id, row]));
    setCourses(rows);
    return true;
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
      return;
    }
    const hours = hoursResult.data?.value;
    const sat = satResult.data?.value;
    const test = testResult.data?.value;
    const operation = { start: hours?.start || opStart, end: hours?.end || opEnd };
    const saturday = {
      enabled: sat?.enabled === true,
      start: sat?.start || satStart,
      end: sat?.end || satEnd,
    };
    const testing = {
      enabled: test?.enabled === true,
      date: test?.date || testingDate,
      time: test?.time || testingTime,
    };
    savedSettings.current = new Map([
      ['operation_hours', JSON.stringify(operation)],
      ['saturday_hours', JSON.stringify(saturday)],
      ['testing_clock', JSON.stringify(testing)],
    ]);
    setOpStart(operation.start);
    setOpEnd(operation.end);
    setSatEnabled(saturday.enabled);
    setSatStart(saturday.start);
    setSatEnd(saturday.end);
    setTestingEnabled(testing.enabled);
    setTestingDate(testing.date);
    setTestingTime(testing.time);
    originalSettings.current = new Map([
      ['operation_hours', hours],
      ['saturday_hours', sat],
      ['testing_clock', test],
    ]);
    return true;
  }

  async function createCourse(name: string, color_hex?: string) {
    const tempId = -Date.now() - Math.floor(Math.random() * 1000);
    setCourses((s) => [...s, { id: tempId, name, color_hex: color_hex ?? null }]);
  }

  async function deleteCourse(id: number) {
    setCourses((s) => s.filter((c) => c.id !== id));
    if (id > 0) setDeletedCourseIds((s) => [...s, id]);
  }

  const deleteRoom = useCallback((id: number) => {
    setRooms((s) => s.filter((r) => r.id !== id));
    setBorrowableInputs((s) => {
      const copy = { ...s };
      delete copy[id];
      return copy;
    });
    if (id > 0) setDeletedRoomIds((s) => [...s, id]);
  }, []);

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
    if (!ready || savingAll) return;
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

      for (const id of deletedRoomIds) {
        const { name, max_people, min_people, borrowable_items, is_available, dynamic_labels } =
          savedRooms.current.get(id)!;
        const { data, error } = await writeRoom(id, {
          name,
          max_people,
          min_people,
          borrowable_items,
          is_available,
          dynamic_labels,
        });
        if (error || data?.id !== id)
          throw new Error(
            'Could not delete room "' + name + '". Check for changes or permissions and reload.',
          );
        savedRooms.current.delete(id);
        setDeletedRoomIds((current) => current.filter((other) => other !== id));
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
          const previous = savedRooms.current.get(row.id)!;
          const changes: Record<string, unknown> = {};
          const expected: Record<string, unknown> = {};
          for (const key of ['name', 'max_people', 'min_people', 'is_available'] as const) {
            if (previous[key] !== row[key]) {
              expected[key] = previous[key];
              changes[key] = row[key];
            }
          }
          if (borrowableInputs[row.id] !== (previous.borrowable_items ?? []).join(', ')) {
            expected.borrowable_items = previous.borrowable_items;
            changes.borrowable_items = parseBorrowable(row);
          }
          if (!Object.keys(changes).length) return;
          const { data, error } = await writeRoom(row.id, expected, changes);
          if (error || data?.id !== row.id)
            throw new Error(
              'Could not update room "' + row.name + '". Check for changes or permissions and reload.',
            );
          savedRooms.current.set(row.id, { ...previous, ...changes });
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
        if (
          createdRows.length !== newRooms.length ||
          createdRows.some((row) => !(row.id > 0) || savedRooms.current.has(row.id)) ||
          new Set(createdRows.map((row) => row.id)).size !== createdRows.length
        ) {
          throw new Error('Could not create all new rooms.');
        }
        const tempToCreated = new Map<number, RoomRow>(
          newRooms.map((row, index) => [row.id, createdRows[index]]),
        );
        for (const saved of createdRows) savedRooms.current.set(saved.id, saved);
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
          const previous = savedCourses.current.get(course.id)!;
          if (previous.name === course.name && previous.color_hex === course.color_hex) return;
          const { data: updated, error } = await updateCourse(course, previous);
          if (error) throw error;
          if (updated?.length !== 1 || updated[0].id !== course.id) {
            throw new Error(`Could not update course "${course.name}".`);
          }
          savedCourses.current.set(course.id, course);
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
        if (
          createdRows.length !== newCourses.length ||
          createdRows.some((row) => !(row.id > 0) || savedCourses.current.has(row.id)) ||
          new Set(createdRows.map((row) => row.id)).size !== createdRows.length
        ) {
          throw new Error('Could not create all new courses.');
        }
        const tempToCreated = new Map<number, CourseRow>(
          newCourses.map((row, index) => [row.id, createdRows[index]]),
        );
        for (const saved of createdRows) savedCourses.current.set(saved.id, saved);
        setCourses((current) =>
          current.map((row) => {
            const saved = tempToCreated.get(row.id);
            return saved ? { ...row, id: saved.id } : row;
          }),
        );
      }

      for (const [key, value] of Object.entries({
        operation_hours: { start: opStart, end: opEnd },
        saturday_hours: { enabled: satEnabled, start: satStart, end: satEnd },
        testing_clock: { enabled: testingEnabled, date: testingDate, time: testingTime },
      })) {
        const serialized = JSON.stringify(value);
        if (savedSettings.current.get(key) === serialized) continue;
        const { data, error } = await saveSetting(key, value, originalSettings.current.get(key));
        if (error?.code === 'PGRST116' || error?.code === '23505')
          throw new Error('Settings changed at another desk. Reload before saving.');
        if (error) throw error;
        if (data?.key !== key) throw new Error('Could not save ' + key);
        originalSettings.current.set(key, value);
        savedSettings.current.set(key, serialized);
      }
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
    ready,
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
    createRoom,
    saveAllRooms,
  };
}
