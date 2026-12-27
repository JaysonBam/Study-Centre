import { invokePublicRpc } from './_internal/supabase';
import type { PublicProjectDto } from './types';

export const getPublicProject = (projectCode: string) =>
  invokePublicRpc<PublicProjectDto | PublicProjectDto[]>('get_public_project_status', {
    project_code: projectCode,
  });
