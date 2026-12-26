import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { BookingGrid } from './BookingGrid';
import { Snackbar, Alert } from '@mui/material';
import { StyledPageContainer, StyledContentContainer, StyledGridContainer } from './styles';
import { useBookingSchedule } from '../hooks/useBookingSchedule';

const loadBookingPanel = () => import('./BookingPanel').then((mod) => ({ default: mod.BookingPanel }));
const loadSearchPanel = () => import('./SearchPanel').then((mod) => ({ default: mod.SearchPanel }));

const LazyBookingPanel = lazy(loadBookingPanel);
const LazySearchPanel = lazy(loadSearchPanel);

export function BookingsContent() {
  const {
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
    isSearchOpen,
    setIsSearchOpen,
    highlightedBookingId,
    refreshGridTrigger,
    setRefreshGridTrigger,
    creationStartTime,
    setCreationStartTime,
    rooms,
    courses,
    openingHours,
    scheduleBookings,
    setScheduleBookings,
    handleBookingSelect,
    handleCellClick,
    handleBookingClick,
    handleQuickAction,
  } = useBookingSchedule();

  const [hasOpenedSearch, setHasOpenedSearch] = useState(false);

  useEffect(() => {
    if (isSearchOpen) setHasOpenedSearch(true);
  }, [isSearchOpen]);

  // Preload modal and search chunks after initial paint so first interaction is immediate.
  useEffect(() => {
    const prefetch = () => {
      void loadBookingPanel().catch(() => {});
      void loadSearchPanel().catch(() => {});
    };
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const idleId = (
        window as Window & { requestIdleCallback: (cb: () => void) => number }
      ).requestIdleCallback(prefetch);
      return () => {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(idleId);
      };
    }
    const timer = setTimeout(prefetch, 200);
    return () => clearTimeout(timer);
  }, []);

  const handleCloseSearch = useCallback(() => {
    setIsSearchOpen(false);
    setInitialSearchFilter(null);
  }, [setIsSearchOpen, setInitialSearchFilter]);

  const handleClosePanel = useCallback(() => {
    setPanelOpen(false);
    setPanelData(null);
    setCreationStartTime(null);
  }, [setPanelOpen, setPanelData, setCreationStartTime]);

  const handleBookingUpdate = useCallback(
    (staffName?: string) => {
      if (staffName !== undefined) setCurrentUser(staffName);
      setRefreshGridTrigger((prev) => prev + 1);
    },
    [setCurrentUser, setRefreshGridTrigger],
  );

  return (
    <StyledPageContainer>
      <StyledContentContainer>
        <StyledGridContainer>
          <BookingGrid
            selectedDate={selectedDate}
            rooms={rooms}
            openingHours={openingHours}
            onCellClick={handleCellClick}
            onBookingClick={handleBookingClick}
            onQuickAction={handleQuickAction}
            onStatusCountsChange={handleStatusCountsChange}
            onBookingsChange={setScheduleBookings}
            highlightedBookingId={highlightedBookingId}
            refreshTrigger={refreshGridTrigger}
            showToast={showToast}
          />
        </StyledGridContainer>
        {(isSearchOpen || hasOpenedSearch) && (
          <Suspense fallback={null}>
            <LazySearchPanel
              isOpen={isSearchOpen}
              onClose={handleCloseSearch}
              selectedDate={selectedDate}
              onBookingSelect={handleBookingSelect}
              showToast={showToast}
              initialFilter={initialSearchFilter}
              scheduleBookings={scheduleBookings}
              rooms={rooms}
            />
          </Suspense>
        )}
      </StyledContentContainer>

      {panelOpen && (
        <Suspense fallback={null}>
          <LazyBookingPanel
            key={
              panelData?.booking?.id
                ? `edit-${panelData.booking.id}`
                : `new-${panelData?.roomId || ''}-${panelData?.timeSlot || ''}`
            }
            open={panelOpen}
            onClose={handleClosePanel}
            prefill={panelData}
            defaultStaffName={currentUser}
            showToast={showToast}
            onBookingUpdate={handleBookingUpdate}
            rooms={rooms}
            courses={courses}
            creationStartTime={creationStartTime}
          />
        </Suspense>
      )}
      <Snackbar open={snackbarOpen} autoHideDuration={6000} onClose={handleSnackbarClose}>
        <Alert onClose={handleSnackbarClose} severity={snackbarSeverity} sx={{ width: '100%' }}>
          {snackbarMessage}
        </Alert>
      </Snackbar>
    </StyledPageContainer>
  );
}
