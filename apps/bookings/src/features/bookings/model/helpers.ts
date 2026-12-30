export function getBookingSoftState(booking: any, now: Date): 'late' | 'overdue' | null {
  if (!booking) return null;

  const start = new Date(booking.start_time);
  const end = new Date(booking.end_time);

  if (booking.state === 'Reserved') {
    const lateThreshold = new Date(start.getTime() + 10 * 60000);
    if (now > lateThreshold) {
      return 'late';
    }
  }

  if (booking.state === 'Active') {
    if (now > end) {
      return 'overdue';
    }
  }

  return null;
}
