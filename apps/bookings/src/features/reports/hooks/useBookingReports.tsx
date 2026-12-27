import { listCourseNames } from '@/api/courses';
import { listRoomNames } from '@/api/rooms';
import { getBookingReportPage } from '@/api/reports';
import { useState, useEffect } from 'react';
import type { WorkSheet } from 'xlsx';
import { Typography } from '@mui/material';
import { useLayout } from '@/shared/context/LayoutContext';
import { format } from 'date-fns';

export function useBookingReports() {
  const { setHeaderContent } = useLayout();

  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const now = new Date();
    return format(now, 'yyyy-MM');
  });

  const [loading, setLoading] = useState(false);

  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>(
    {
      open: false,
      message: '',
      severity: 'success',
    },
  );

  useEffect(() => {
    setHeaderContent(
      <Typography variant="h6" component="div" sx={{ flexGrow: 1, fontWeight: 600 }}>
        Analytics & Reports
      </Typography>,
    );
    const preloadTimer = window.setTimeout(() => {
      void import('xlsx').catch(() => {});
    }, 0);
    return () => {
      window.clearTimeout(preloadTimer);
      setHeaderContent(null);
    };
  }, [setHeaderContent]);

  const handleCloseSnackbar = () => setSnackbar({ ...snackbar, open: false });

  const showMessage = (message: string, severity: 'success' | 'error') => {
    setSnackbar({ open: true, message, severity });
  };

  const handleGenerateReports = async () => {
    if (!selectedMonth) {
      showMessage('Please select a month first.', 'error');
      return;
    }

    setLoading(true);
    try {
      const [year, month] = selectedMonth.split('-');
      const startDate = `${selectedMonth}-01`;
      const endD = new Date(parseInt(year), parseInt(month), 0);
      const endDate = format(endD, 'yyyy-MM-dd');

      const loadBookings = async () => {
        const pageSize = 1000;
        const page = async (offset: number, limit = pageSize) => {
          const { data, error, count } = await getBookingReportPage(
            offset,
            offset + limit - 1,
            endDate,
            startDate,
          );
          if (error) throw error;
          if (!data) throw new Error('Missing booking report page');
          return { data, count };
        };
        const { data: rows, count } = await page(0);
        if (count === null) throw new Error('Missing booking report count');
        // Match the server page cap and bound concurrent reads for larger months.
        const size = rows.length;
        while (rows.length < count && size > 0) {
          const offset = rows.length;
          const pages: Awaited<ReturnType<typeof page>>[] = await Promise.all([
            page(offset, size),
            ...(offset + size < count ? [page(offset + size, size)] : []),
          ]);
          for (const result of pages) {
            if (result.count !== count || result.data.length !== Math.min(size, count - rows.length))
              throw new Error('Bookings changed during export. Please retry.');
            rows.push(...result.data);
          }
        }
        if (rows.length !== count) throw new Error('Incomplete booking report. Please retry.');
        if (rows.some((row, index) => index > 0 && row.id <= rows[index - 1].id))
          throw new Error('Bookings changed during export. Please retry.');
        return rows;
      };
      const [bookings, { data: rooms, error: roomsError }, { data: courses, error: coursesError }, XLSX] =
        await Promise.all([loadBookings(), listRoomNames(), listCourseNames(), import('xlsx')]);

      if (bookings.length === 0) {
        showMessage('No bookings found for the selected month.', 'error');
        return;
      }

      if (roomsError) throw roomsError;
      if (coursesError) throw coursesError;

      const roomMap = new Map(rooms?.map((r) => [r.id, r.name]));
      const courseMap = new Map(courses?.map((c) => [c.id, c.name]));

      // Database times are local clock values. Avoid parsing six dates per row across the three sheets.
      const seconds = (time: string) => {
        const [hours, minutes, seconds = 0] = time.split(':').map(Number);
        return hours * 3600 + minutes * 60 + seconds;
      };
      const calculateDuration = (start: string, end: string) =>
        Math.trunc((seconds(end) - seconds(start)) / 60) / 60;

      const sanitizeExcel = (str: string) => {
        if (!str) return '';
        return str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
      };

      const groupedBookings = new Map<string, any[]>();

      bookings?.forEach((booking) => {
        // Merge multi-room records that belong to the same bulk timeslot.
        const key = booking.bulk_booking_id
          ? `${booking.bulk_booking_id}_${booking.booking_day}_${booking.start_time}`
          : booking.id;

        if (!groupedBookings.has(key)) {
          groupedBookings.set(key, []);
        }
        groupedBookings.get(key)?.push(booking);
      });

      const rawData = Array.from(groupedBookings.values()).map((group) => {
        const mainBooking = group[0];
        const roomNames = group
          .map((b: any) => roomMap.get(b.room_id) || `Room ${b.room_id}`)
          .sort()
          .join(', ');

        const courseName =
          mainBooking.course_name ||
          (mainBooking.course_id ? courseMap.get(mainBooking.course_id) : 'N/A') ||
          'N/A';

        const duration = calculateDuration(mainBooking.start_time, mainBooking.end_time);

        let studentCount = 0;
        const bulkMatch = mainBooking.student_numbers?.match(/^bulk booking - [0-9a-fA-F-]+ - (\d+)$/);

        if (bulkMatch && mainBooking.bulk_booking_id) {
          studentCount = parseInt(bulkMatch[1], 10);
        } else {
          const sn = mainBooking.student_numbers || '';
          if (!sn.startsWith('bulk booking -')) {
            studentCount = sn.split('\n').filter((l: string) => l.trim()).length;
          }
        }

        const [y, m, d] = (mainBooking.booking_day || '').split('-').map((n: string) => parseInt(n, 10));
        const bookingDate = y && m && d ? new Date(y, m - 1, d) : new Date(0);

        const startTime = seconds(mainBooking.start_time) / 86400;
        const endTime = seconds(mainBooking.end_time) / 86400;

        return {
          Date: bookingDate,
          Room: sanitizeExcel(roomNames),
          Course: sanitizeExcel(courseName),
          'Start Time': startTime,
          'End Time': endTime,
          'Duration (Hours)': Number(duration.toFixed(2)),
          'Booked By': sanitizeExcel(mainBooking.booked_by),
          'Student Numbers': mainBooking.bulk_booking_id ? '' : sanitizeExcel(mainBooking.student_numbers),
          'Student Count': studentCount,
        };
      });

      const collator = new Intl.Collator();
      rawData.sort((a, b) => {
        const dateCompare = a.Date.getTime() - b.Date.getTime();
        if (dateCompare !== 0) return dateCompare;

        const roomCompare = collator.compare(a.Room, b.Room);
        if (roomCompare !== 0) return roomCompare;

        return a['Start Time'] - b['Start Time'];
      });

      const roomStats: Record<string, { bookings: number; hours: number }> = {};

      rooms?.forEach((room) => {
        roomStats[room.name] = { bookings: 0, hours: 0 };
      });

      bookings?.forEach((booking) => {
        const roomName = roomMap.get(booking.room_id);
        if (roomName) {
          const duration = calculateDuration(booking.start_time, booking.end_time);
          roomStats[roomName].bookings += 1;
          roomStats[roomName].hours += duration;
        }
      });

      const roomReport = Object.entries(roomStats)
        .map(([room, stats]) => ({
          Room: sanitizeExcel(room),
          'Total Bookings': stats.bookings,
          'Total Hours': Number(stats.hours.toFixed(2)),
        }))
        .sort((a, b) => collator.compare(a.Room, b.Room));

      const courseStats: Record<string, { bookings: number; hours: number }> = {};

      courses?.forEach((course) => {
        courseStats[course.name] = { bookings: 0, hours: 0 };
      });

      bookings?.forEach((booking) => {
        const courseName =
          booking.course_name || (booking.course_id ? courseMap.get(booking.course_id) : null);

        if (courseName) {
          if (!courseStats[courseName]) {
            courseStats[courseName] = { bookings: 0, hours: 0 };
          }
          const duration = calculateDuration(booking.start_time, booking.end_time);
          courseStats[courseName].bookings += 1;
          courseStats[courseName].hours += duration;
        }
      });

      const courseReport = Object.entries(courseStats)
        .map(([course, stats]) => ({
          Course: sanitizeExcel(course),
          'Total Bookings': stats.bookings,
          'Total Hours': Number(stats.hours.toFixed(2)),
        }))
        .sort((a, b) => collator.compare(a.Course, b.Course));

      const wb = XLSX.utils.book_new();
      const timeFmt = XLSX.SSF.get_table()[20] || 'h:mm'; // Use 24-hour Time format (ID 20)

      const rawHeaders = [
        'Date',
        'Room',
        'Course',
        'Start Time',
        'End Time',
        'Duration (Hours)',
        'Booked By',
        'Student Numbers',
        'Student Count',
      ];
      const rawWidths = rawHeaders.map((h) => h.length);
      const rawAoa: unknown[][] = new Array(rawData.length + 1);
      rawAoa[0] = rawHeaders;
      for (let i = 0; i < rawData.length; i++) {
        const row = rawData[i];
        const durStr = row['Duration (Hours)'].toString();
        const countStr = row['Student Count'].toString();
        const startStr = row['Start Time'].toString();
        const endStr = row['End Time'].toString();
        if (12 > rawWidths[0]) rawWidths[0] = 12;
        if (row.Room.length > rawWidths[1]) rawWidths[1] = row.Room.length;
        if (row.Course.length > rawWidths[2]) rawWidths[2] = row.Course.length;
        if (startStr.length > rawWidths[3]) rawWidths[3] = startStr.length;
        if (endStr.length > rawWidths[4]) rawWidths[4] = endStr.length;
        if (durStr.length > rawWidths[5]) rawWidths[5] = durStr.length;
        if (row['Booked By'].length > rawWidths[6]) rawWidths[6] = row['Booked By'].length;
        if (row['Student Numbers'].length > rawWidths[7]) rawWidths[7] = row['Student Numbers'].length;
        if (countStr.length > rawWidths[8]) rawWidths[8] = countStr.length;
        rawAoa[i + 1] = [
          { t: 'd', v: row.Date, z: 'dd/mm/yyyy' },
          { t: 's', v: row.Room, z: '@' },
          { t: 's', v: row.Course, z: '@' },
          { t: 'n', v: row['Start Time'], z: timeFmt },
          { t: 'n', v: row['End Time'], z: timeFmt },
          { t: 'n', v: row['Duration (Hours)'], z: '0.00' },
          { t: 's', v: row['Booked By'], z: '@' },
          { t: 's', v: row['Student Numbers'], z: '@' },
          { t: 'n', v: row['Student Count'], z: '0' },
        ];
      }
      const ws1: WorkSheet = XLSX.utils.aoa_to_sheet(rawAoa, { cellDates: true, dense: true });
      ws1['!cols'] = rawWidths.map((w) => ({ wch: w + 2 }));
      XLSX.utils.book_append_sheet(wb, ws1, 'Raw Data');

      const buildStatSheet = (
        labelHeader: string,
        rows: Array<{ label: string; totalBookings: number; totalHours: number }>,
      ): WorkSheet => {
        const headers = [labelHeader, 'Total Bookings', 'Total Hours'];
        const widths = headers.map((h) => h.length);
        const aoa: unknown[][] = new Array(rows.length + 1);
        aoa[0] = headers;
        for (let i = 0; i < rows.length; i++) {
          const item = rows[i];
          const countStr = item.totalBookings.toString();
          const hoursStr = item.totalHours.toString();
          if (item.label.length > widths[0]) widths[0] = item.label.length;
          if (countStr.length > widths[1]) widths[1] = countStr.length;
          if (hoursStr.length > widths[2]) widths[2] = hoursStr.length;
          aoa[i + 1] = [
            { t: 's', v: item.label, z: '@' },
            { t: 'n', v: item.totalBookings, z: '0' },
            { t: 'n', v: item.totalHours, z: '0.00' },
          ];
        }
        const ws: WorkSheet = XLSX.utils.aoa_to_sheet(aoa, { dense: true });
        ws['!cols'] = widths.map((w) => ({ wch: w + 2 }));
        return ws;
      };

      const ws2 = buildStatSheet(
        'Room',
        roomReport.map((item) => ({
          label: item.Room,
          totalBookings: item['Total Bookings'],
          totalHours: item['Total Hours'],
        })),
      );
      XLSX.utils.book_append_sheet(wb, ws2, 'Room Stats');

      const ws3 = buildStatSheet(
        'Course',
        courseReport.map((item) => ({
          label: item.Course,
          totalBookings: item['Total Bookings'],
          totalHours: item['Total Hours'],
        })),
      );
      XLSX.utils.book_append_sheet(wb, ws3, 'Course Stats');

      XLSX.writeFile(wb, `Booking_Report_${selectedMonth}.xlsx`);

      showMessage('Reports generated and downloaded successfully.', 'success');
    } catch (error: any) {
      console.error('Error generating reports:', error);
      showMessage(error.message || 'Failed to generate reports.', 'error');
    } finally {
      setLoading(false);
    }
  };
  return { selectedMonth, setSelectedMonth, loading, snackbar, handleCloseSnackbar, handleGenerateReports };
}
