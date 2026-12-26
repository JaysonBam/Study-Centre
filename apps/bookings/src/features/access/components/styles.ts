import { Theme } from '@mui/material/styles';

export const styles = (theme: Theme) => ({
  root: {
    padding: theme.spacing(3),
    [theme.breakpoints.down('sm')]: {
      padding: theme.spacing(2),
    },
  },
  tableContainer: {
    marginTop: theme.spacing(3),
    borderRadius: theme.shape.borderRadius,
    border: `1px solid ${theme.palette.divider}`,
    overflow: 'hidden',
    [theme.breakpoints.down('sm')]: {
      marginTop: theme.spacing(2),
    },
  },
  userCell: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(2),
  },
  avatar: {
    width: 40,
    height: 40,
    border: `2px solid ${theme.palette.background.paper}`,
    boxShadow: theme.shadows[1],
  },
  statusChip: {
    fontWeight: 600,
    fontSize: '0.75rem',
  },
  actionButton: {
    marginLeft: theme.spacing(1),
  },
  permissionToggle: {
    '& .MuiSwitch-switchBase.Mui-checked': {
      color: theme.palette.primary.main,
    },
  },
  modalContent: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    width: 400,
    maxWidth: '90%',
    bgcolor: 'background.paper',
    boxShadow: 24,
    p: 4,
    borderRadius: 2,
    outline: 'none',
  },
});
