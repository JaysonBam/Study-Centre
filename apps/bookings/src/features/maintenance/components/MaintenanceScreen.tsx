import { listRoomMaintenance, writeRoom } from '@/api/rooms';
import { memo, useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Snackbar,
  Alert,
  Grid,
  Container,
  Skeleton,
  Paper,
  Button,
  Chip,
  Card,
  CardContent,
  CircularProgress,
} from '@mui/material';
import { useLayout } from '@/shared/context/LayoutContext';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';

interface Room {
  id: number;
  name: string;
  dynamic_labels: string[] | null;
}

const MAINTENANCE_ISSUES = [
  { label: 'Lights', emoji: '💡', color: 'warning' as const },
  { label: 'Plugs', emoji: '🔌', color: 'error' as const },
  { label: 'Screen', emoji: '🖥️', color: 'info' as const },
];

export default function MaintenancePage() {
  const { setHeaderContent } = useLayout();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);

  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>(
    {
      open: false,
      message: '',
      severity: 'success',
    },
  );

  const handleCloseSnackbar = () => setSnackbar({ ...snackbar, open: false });

  const showMessage = (message: string, severity: 'success' | 'error') => {
    setSnackbar({ open: true, message, severity });
  };

  useEffect(() => {
    setHeaderContent(
      <Typography variant="h6" component="div" sx={{ flexGrow: 1, fontWeight: 600 }}>
        Room Maintenance
      </Typography>,
    );
    return () => setHeaderContent(null);
  }, [setHeaderContent]);

  useEffect(() => {
    fetchRooms();
  }, []);

  const fetchRooms = async () => {
    try {
      const { data, error } = await listRoomMaintenance();

      if (error) throw error;
      setRooms(data || []);
    } catch (error) {
      console.error('Error fetching rooms:', error);
      showMessage('Failed to load rooms', 'error');
    } finally {
      setLoading(false);
    }
  };

  const onSaved = useCallback((room: Room) => {
    setRooms((current) => current.map((r) => (r.id === room.id ? room : r)));
  }, []);
  const onFailure = useCallback(() => {
    setSnackbar({
      open: true,
      severity: 'error',
      message: 'Room update failed. Reload to check for changes.',
    });
  }, []);

  const totalRooms = rooms.length;
  const roomsWithIssues = rooms.filter((r) => r.dynamic_labels && r.dynamic_labels.length > 0).length;
  const totalIssues = rooms.reduce((acc, r) => acc + (r.dynamic_labels?.length || 0), 0);

  if (loading) {
    return (
      <Container maxWidth="xl" sx={{ pt: 2 }}>
        <Skeleton variant="rectangular" height={100} sx={{ mb: 4, borderRadius: 2 }} />
        <Skeleton variant="rectangular" height={400} sx={{ borderRadius: 2 }} />
      </Container>
    );
  }

  return (
    <Box sx={{ bgcolor: 'background.default', minHeight: '100%', pb: { xs: 8, md: 12 } }}>
      <Container maxWidth="xl" sx={{ px: { xs: 1, md: 3 }, pt: { xs: 2, md: 3 } }}>
        <Grid container spacing={{ xs: 2, md: 3 }} sx={{ mb: { xs: 2, md: 4 } }}>
          <Grid item xs={12} md={4}>
            <Card
              variant="outlined"
              sx={{ p: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
            >
              <Box>
                <Typography
                  color="text.secondary"
                  variant="caption"
                  fontWeight="bold"
                  textTransform="uppercase"
                >
                  Total Rooms
                </Typography>
                <Typography variant="h5" fontWeight="bold">
                  {totalRooms}
                </Typography>
              </Box>
              <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
                <Typography variant="h4">🏢</Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={12} md={4}>
            <Card
              variant="outlined"
              sx={{
                p: 1.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                bgcolor: roomsWithIssues > 0 ? 'warning.lighter' : 'success.lighter',
                borderColor: roomsWithIssues > 0 ? 'warning.light' : 'success.light',
              }}
            >
              <Box>
                <Typography
                  color={roomsWithIssues > 0 ? 'warning.dark' : 'success.dark'}
                  variant="caption"
                  fontWeight="bold"
                  textTransform="uppercase"
                >
                  Needs Attention
                </Typography>
                <Typography
                  variant="h5"
                  fontWeight="bold"
                  color={roomsWithIssues > 0 ? 'warning.main' : 'success.main'}
                >
                  {roomsWithIssues}
                </Typography>
              </Box>
              <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
                {roomsWithIssues > 0 ? (
                  <WarningAmberIcon sx={{ fontSize: 32, color: 'warning.main' }} />
                ) : (
                  <CheckCircleIcon sx={{ fontSize: 32, color: 'success.main' }} />
                )}
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={12} md={4}>
            <Card
              variant="outlined"
              sx={{ p: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
            >
              <Box>
                <Typography
                  color="text.secondary"
                  variant="caption"
                  fontWeight="bold"
                  textTransform="uppercase"
                >
                  Total Issues
                </Typography>
                <Typography variant="h5" fontWeight="bold">
                  {totalIssues}
                </Typography>
              </Box>
              <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
                <Typography variant="h4">🚩</Typography>
              </CardContent>
            </Card>
          </Grid>
        </Grid>

        <Grid container spacing={2}>
          {rooms.map((room) => (
            <MaintenanceRoom key={room.id} room={room} onSaved={onSaved} onFailure={onFailure} />
          ))}
        </Grid>
      </Container>

      <Snackbar open={snackbar.open} autoHideDuration={6000} onClose={handleCloseSnackbar}>
        <Alert onClose={handleCloseSnackbar} severity={snackbar.severity} sx={{ width: '100%' }}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

const MaintenanceRoom = memo(function MaintenanceRoom({
  room,
  onSaved,
  onFailure,
}: {
  room: Room;
  onSaved: (room: Room) => void;
  onFailure: () => void;
}) {
  const [savingIssue, setSavingIssue] = useState<string | null>(null);
  const saving = savingIssue !== null;
  const toggleIssue = async (issueLabel: string, issueEmoji: string) => {
    if (saving) return;
    const fullLabel = `${issueLabel} ${issueEmoji}`;
    const currentLabels = room.dynamic_labels || [];
    const hasIssue = currentLabels.includes(fullLabel);

    let newLabels: string[];
    if (hasIssue) {
      newLabels = currentLabels.filter((l) => l !== fullLabel);
    } else {
      newLabels = [...currentLabels, fullLabel];
    }

    setSavingIssue(issueLabel);
    try {
      const { data, error } = await writeRoom(
        room.id,
        { dynamic_labels: room.dynamic_labels },
        { dynamic_labels: newLabels },
      );
      if (error || data?.id !== room.id) onFailure();
      else onSaved({ ...room, dynamic_labels: newLabels });
    } catch {
      onFailure();
    } finally {
      setSavingIssue(null);
    }
  };

  const hasIssues = room.dynamic_labels && room.dynamic_labels.length > 0;
  return (
    <Grid item xs={12} md={6} xl={4} key={room.id}>
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          px: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          transition: 'box-shadow 0.2s',
          '&:hover': { boxShadow: 2 },
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Typography variant="body1" fontWeight="bold">
            {room.name}
          </Typography>
          {hasIssues ? (
            <Chip
              label="Review"
              color="warning"
              size="small"
              variant="outlined"
              icon={<WarningAmberIcon sx={{ fontSize: '1rem !important' }} />}
              sx={{ height: 24, px: 0.5 }}
            />
          ) : (
            <Chip
              label="OK"
              color="success"
              size="small"
              variant="outlined"
              icon={<CheckCircleIcon sx={{ fontSize: '1rem !important' }} />}
              sx={{ height: 24, px: 0.5 }}
            />
          )}
        </Box>

        <Box sx={{ display: 'flex', gap: 1 }}>
          {MAINTENANCE_ISSUES.map((issue) => {
            const fullLabel = `${issue.label} ${issue.emoji}`;
            const isChecked = room.dynamic_labels?.includes(fullLabel) || false;

            return (
              <Button
                key={issue.label}
                disabled={saving}
                variant={isChecked ? 'contained' : 'outlined'}
                color={isChecked ? issue.color : 'inherit'}
                onClick={() => toggleIssue(issue.label, issue.emoji)}
                sx={{
                  minWidth: 36,
                  height: 36,
                  borderRadius: 1,
                  p: 0,
                  color: isChecked ? 'white' : 'text.disabled',
                  borderColor: isChecked ? 'transparent' : 'divider',
                  '&:hover': {
                    borderColor: isChecked ? 'transparent' : 'text.primary',
                  },
                }}
                title={issue.label}
              >
                <Typography
                  sx={{
                    fontSize: '1.1rem',
                    lineHeight: 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    filter: isChecked ? 'none' : 'grayscale(100%) opacity(0.5)',
                  }}
                >
                  {savingIssue === issue.label ? <CircularProgress size={16} color="inherit" /> : issue.emoji}
                </Typography>
              </Button>
            );
          })}
        </Box>
      </Paper>
    </Grid>
  );
});
