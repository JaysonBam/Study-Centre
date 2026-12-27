import type { RoomBooking } from './model/roomRecommendations';

export interface GridBookingRow {
  id: string;
  room_id: string;
  booking_day?: string;
  start_time: string;
  end_time: string;
  booked_by?: string;
  student_numbers?: string | null;
  course_id?: number | null;
  course_name?: string | null;
  course?: { id: number; name: string; color_hex?: string | null } | null;
  state?: 'Active' | 'Reserved' | 'Ended';
  borrowed_items?: string[];
}

export interface ConfirmedSchedulePatchInput {
  date: string;
  previousDate?: string;
  upsert?: GridBookingRow[];
  removeIds?: string[];
  markEndedIds?: string[];
  updateFields?: Array<{
    id: string;
    state?: 'Active' | 'Reserved' | 'Ended';
    end_time?: string;
  }>;
}

export interface ConfirmedSchedulePatch extends ConfirmedSchedulePatchInput {
  seq: number;
}

export interface BookingPanelProps {
  open: boolean;
  onClose: () => void;
  prefill?: {
    roomId?: string;
    timeSlot?: string;
    booking?: any;
    bookingId?: string;
    loadingBooking?: boolean;
    initialDayBookings?: { date: string; bookings: RoomBooking[] } | null;
  } | null;
  defaultStaffName?: string;
  openingHours?: { start: string; end: string };
  showToast?: (title: string, description: string, severity?: 'success' | 'error' | 'info') => void;
  onBookingUpdate?: (staffName?: string, patch?: ConfirmedSchedulePatchInput) => void;
  rooms: any[];
  courses: any[];
  creationStartTime?: number | null;
}
