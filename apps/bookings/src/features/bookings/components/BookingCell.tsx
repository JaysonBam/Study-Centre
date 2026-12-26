import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Button, Box, Typography } from '@mui/material';
import BuildIcon from '@mui/icons-material/Build';
import { StyledBookingCell } from './styles';

export interface GridBookingView {
  id: string;
  room_id: string;
  start_time: string;
  end_time: string;
  raw_start_time?: string;
  raw_end_time?: string;
  title?: string;
  color?: string;
  state?: 'Active' | 'Reserved' | 'Ended';
  booked_by?: string;
  student_numbers?: string | null;
  course_id?: number | null;
  course_name?: string | null;
  course?: {
    id: number;
    name: string;
    color_hex?: string | null;
  } | null;
  borrowed_items?: string[];
  booking_day?: string;
  bulk_booking_id?: string | null;
}

interface BookingCellProps {
  booking: GridBookingView;
  roomId: string;
  slotIso: string;
  rowSpan?: number;
  bgColor?: string;
  textColor?: string;
  softState?: 'late' | 'overdue' | null;
  onBookingClick: (bookingId: string) => void;
  onQuickAction?: (bookingId: string, action: 'activate' | 'end', source?: 'quick' | 'double_tap') => void;
  onCellHover?: (roomId: string | null, slotIso: string | null) => void;
  isHighlighted?: boolean;
}

const getStatusDotColor = (state?: string, softState?: 'late' | 'overdue' | null) => {
  if (softState === 'late') return 'orange';
  if (softState === 'overdue') return 'red';

  switch (state) {
    case 'Active':
      return 'green';
    case 'Reserved':
      return 'yellow';
    case 'Ended':
      return 'gray';
    default:
      return 'gray';
  }
};

export const BookingCell: React.FC<BookingCellProps> = React.memo(
  ({
    booking,
    roomId,
    slotIso,
    rowSpan = 1,
    bgColor = '#64748b',
    textColor = 'white',
    softState = null,
    onBookingClick,
    onQuickAction,
    onCellHover,
    isHighlighted,
  }) => {
    const [showQuickAction, setShowQuickAction] = useState(false);
    const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const clickTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const cellRef = useRef<HTMLTableCellElement>(null);

    useEffect(() => {
      if (isHighlighted && cellRef.current) {
        cellRef.current.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      }
    }, [isHighlighted]);

    useEffect(() => {
      return () => {
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        if (clickTimeoutRef.current) clearTimeout(clickTimeoutRef.current);
      };
    }, []);

    const handleMouseEnter = useCallback(() => {
      onCellHover?.(roomId, slotIso);
      if (booking.state === 'Ended') return;
      hoverTimeoutRef.current = setTimeout(() => {
        setShowQuickAction(true);
      }, 1000);
    }, [onCellHover, roomId, slotIso, booking]);

    const handleMouseLeave = useCallback(() => {
      onCellHover?.(null, null);
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
        hoverTimeoutRef.current = null;
      }
      setShowQuickAction(false);
    }, [onCellHover]);

    const handleQuickActionClick = useCallback(
      (e: React.MouseEvent, action: 'activate' | 'end') => {
        e.stopPropagation();
        if (!onQuickAction) return;
        onQuickAction(booking.id, action, 'quick');
        setShowQuickAction(false);
      },
      [booking, onQuickAction],
    );

    const handleCellTap = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();

        if (clickTimeoutRef.current) {
          clearTimeout(clickTimeoutRef.current);
          clickTimeoutRef.current = null;

          if (booking.state === 'Reserved') {
            onQuickAction?.(booking.id, 'activate', 'double_tap');
          } else if (booking.state === 'Active') {
            onQuickAction?.(booking.id, 'end', 'double_tap');
          }
        } else {
          clickTimeoutRef.current = setTimeout(() => {
            clickTimeoutRef.current = null;
            onBookingClick(booking.id);
          }, 250);
        }
      },
      [booking, onBookingClick, onQuickAction],
    );

    return (
      <StyledBookingCell
        ref={cellRef}
        rowSpan={rowSpan}
        bgColor={bgColor}
        textColor={textColor}
        isHighlighted={isHighlighted}
        state={booking.state}
        onClick={handleCellTap}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <Box sx={{ position: 'relative', width: '100%', height: '100%', p: 1 }}>
          <Box
            sx={{
              position: 'absolute',
              top: 4,
              right: 4,
              width: 8,
              height: 8,
              borderRadius: '50%',
              backgroundColor: getStatusDotColor(booking.state, softState),
              boxShadow: 1,
            }}
          />
          {booking.borrowed_items && booking.borrowed_items.length > 0 && (
            <Box sx={{ position: 'absolute', bottom: 4, right: 4, zIndex: 3, color: textColor }}>
              <BuildIcon fontSize="medium" sx={{ fontSize: 22 }} titleAccess="Items borrowed" />
            </Box>
          )}
          <Typography variant="caption" fontWeight="bold" display="block" noWrap>
            {booking.course?.name ?? booking.course_name ?? 'Course'}
          </Typography>
          <Typography variant="caption" display="block" sx={{ opacity: 0.9 }}>
            {booking.booked_by}
          </Typography>

          {showQuickAction && onQuickAction && booking.state !== 'Ended' && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                bgcolor: 'rgba(255,255,255,0.1)',
                backdropFilter: 'blur(1px)',
                zIndex: 2,
                borderRadius: 1,
              }}
            >
              <Button
                size="small"
                variant="contained"
                color={booking.state === 'Reserved' ? 'success' : 'error'}
                onClick={(e) => handleQuickActionClick(e, booking.state === 'Reserved' ? 'activate' : 'end')}
                sx={{
                  fontSize: '0.8rem',
                  minWidth: '70px',
                  p: '4px 12px',
                  fontWeight: 'bold',
                  boxShadow: 3,
                }}
              >
                {booking.state === 'Reserved' ? 'Start' : 'End'}
              </Button>
            </Box>
          )}
        </Box>
      </StyledBookingCell>
    );
  },
);

BookingCell.displayName = 'BookingCell';

export default BookingCell;
