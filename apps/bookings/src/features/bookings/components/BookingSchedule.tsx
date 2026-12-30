import { format } from 'date-fns';
import { BookingGrid } from './BookingGrid';
import { BookingPanel } from './BookingPanel';
import { SearchPanel } from './SearchPanel';
import { Snackbar, Alert, Button, CircularProgress } from '@mui/material';
import { StyledPageContainer, StyledContentContainer, StyledGridContainer } from './styles';
import { useBookingSchedule } from '../hooks/useBookingSchedule';

export function BookingsContent() {
  const {
    selectedDate,
    currentUser,
    initialSearchFilter,
    setInitialSearchFilter,
    snackbarOpen,
    snackbarMessage,
    snackbarSeverity,
    showToast,
    handleStatusCountsChange,
    handleSnackbarClose,
    panelOpen,
    panelData,
    closeBookingPanel,
    isSearchOpen,
    setIsSearchOpen,
    highlightedBookingId,
    confirmedPatch,
    refreshGridTrigger,
    creationStartTime,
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
  } = useBookingSchedule();
  if (scheduleFailed)
    return (
      <Alert severity="error" action={<Button onClick={() => window.location.reload()}>Retry</Button>}>
        Could not load the schedule settings, rooms or courses.
      </Alert>
    );
  if (!scheduleReady || !openingHours) return <CircularProgress />;
  if (!rooms.length) return <Alert severity="info">No rooms are available.</Alert>;
  return (
    <StyledPageContainer>
      <StyledContentContainer>
        <StyledGridContainer>
          <BookingGrid
            selectedDate={selectedDate}
            rooms={rooms}
            openingHours={openingHours}
            key={format(selectedDate, 'yyyy-MM-dd')}
            initialBookingsPending={initialBookingsPending}
            initialBookings={initialBookings}
            onCellClick={handleCellClick}
            onBookingClick={handleBookingClick}
            onQuickAction={handleQuickAction}
            onStatusCountsChange={handleStatusCountsChange}
            onBookingsChange={setScheduleBookings}
            highlightedBookingId={highlightedBookingId}
            confirmedPatch={confirmedPatch}
            refreshTrigger={refreshGridTrigger}
          />
        </StyledGridContainer>
        <SearchPanel
          isOpen={isSearchOpen}
          onClose={() => {
            setIsSearchOpen(false);
            setInitialSearchFilter(null);
          }}
          selectedDate={selectedDate}
          scheduleBookings={scheduleBookings}
          rooms={rooms}
          onBookingSelect={handleBookingSelect}
          showToast={showToast}
          initialFilter={initialSearchFilter}
        />
      </StyledContentContainer>

      <BookingPanel
        key={
          panelOpen
            ? panelData?.loadingBooking
              ? `loading-${panelData.bookingId || ''}`
              : panelData?.booking?.id
                ? `edit-${panelData.booking.id}`
                : `new-${panelData?.roomId || ''}-${panelData?.timeSlot || ''}`
            : 'closed'
        }
        open={panelOpen}
        onClose={closeBookingPanel}
        prefill={panelData}
        defaultStaffName={currentUser}
        openingHours={openingHours}
        showToast={showToast}
        onBookingUpdate={handleBookingUpdate}
        rooms={rooms}
        courses={courses}
        creationStartTime={creationStartTime}
      />
      <Snackbar open={snackbarOpen} autoHideDuration={6000} onClose={handleSnackbarClose}>
        <Alert onClose={handleSnackbarClose} severity={snackbarSeverity} sx={{ width: '100%' }}>
          {snackbarMessage}
        </Alert>
      </Snackbar>
    </StyledPageContainer>
  );
}
