export interface BookingPanelRoom {
  id: string | number;
  name: string;
  max_people?: number | null;
  min_people?: number | null;
  borrowable_items?: string[] | null;
  is_available?: boolean | null;
  dynamic_labels?: unknown[] | null;
}

export interface BookingPanelCourse {
  id: string | number;
  name: string;
  color_hex?: string | null;
}

export interface BookingPanelProps {
  open: boolean;
  onClose: () => void;
  prefill?: { roomId?: string; timeSlot?: string; booking?: any } | null;
  defaultStaffName?: string;
  showToast?: (title: string, description: string, severity?: 'success' | 'error' | 'info') => void;
  onBookingUpdate?: (staffName?: string) => void;
  rooms: BookingPanelRoom[];
  courses: BookingPanelCourse[];
  creationStartTime?: number | null;
}
