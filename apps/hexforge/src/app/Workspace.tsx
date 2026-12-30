import { ProjectProvider } from '@/features/projects/context/ProjectContext';
import { SettingsProvider } from '@/features/settings/context/SettingsContext';
import { StaffSessionProvider } from '@/features/auth/context/StaffSessionContext';
import { LocalHelperProvider } from '@/features/local-files/context/LocalHelperContext';
import { Layout } from './layout/Layout';

export default function Workspace() {
  return (
    <LocalHelperProvider>
      <ProjectProvider>
        <SettingsProvider>
          <StaffSessionProvider>
            <Layout />
          </StaffSessionProvider>
        </SettingsProvider>
      </ProjectProvider>
    </LocalHelperProvider>
  );
}
